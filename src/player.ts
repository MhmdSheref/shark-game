import * as THREE from 'three';
import { EndlessTube, TUBE_RADIUS } from './tube';

export const PLAYER_MAX_ANGLE = 1.38; // Reference side-wall arc for hazard coverage
export const BASE_SPEED = 24.0; // m/s
export const MAX_SPEED = 46.0; // m/s
export const SPEED_ACCEL = 0.042; // m/s per meter traveled
export const LOOP_MIN_SPEED = 31.0; // m/s (~112 km/h) required to commit to a 360° loop
export const PLAYER_GRAVITY = 21.5; // m/s^2 inward pull toward tube wall
const MAX_HEIGHT = TUBE_RADIUS * 1.15;

export function getSpeedAtDistance(s: number): number {
  return Math.min(MAX_SPEED, BASE_SPEED + Math.max(0, s) * SPEED_ACCEL);
}

/** Shortest signed angular difference a - b wrapped into [-PI, +PI]. */
export function shortestAngleDiff(a: number, b: number): number {
  return Math.atan2(Math.sin(a - b), Math.cos(a - b));
}

const TWO_PI = Math.PI * 2;
const STEER_ACCEL = 14.5;
const STEER_DAMPING = 5.6;
const HOLD_RAMP_RATE = 0.55; // Progressive steepness while holding left/right
const MAX_HOLD_BOOST = 0.5; // Up to 1.5x turn rate on sustained hold
const WALL_GRAVITY_PULL = 8.5; // Base half-pipe pull toward center
const LOOP_RIM_ANGLE = 1.24; // Point-of-no-return rim angle (~71 deg)
const LOOP_COOLDOWN_SEC = 3.8; // Prevents mindless loop spamming

export interface PlayerStepEvents {
  justLanded: boolean;
  landingImpactSpeed: number;
  carvingIntensity: number; // 0..1
  startedLoop: boolean;
  completedLoop: boolean;
}

const _wallPos = new THREE.Vector3();
const _inwardNormal = new THREE.Vector3();
const _tangent = new THREE.Vector3();
const _wallRight = new THREE.Vector3();
const _basis = new THREE.Matrix4();
const _bankQuat = new THREE.Quaternion();
const _pitchQuat = new THREE.Quaternion();
const _yawQuat = new THREE.Quaternion();
const _zAxis = new THREE.Vector3(0, 0, 1);
const _xAxis = new THREE.Vector3(1, 0, 0);
const _yAxis = new THREE.Vector3(0, 1, 0);
const _negTangent = new THREE.Vector3();
const _shadowPos = new THREE.Vector3();
const _shadowNormal = new THREE.Vector3();
const _shadowTangent = new THREE.Vector3();
const _shadowRight = new THREE.Vector3();
const _shadowNegTangent = new THREE.Vector3();
const _shadowBasis = new THREE.Matrix4();

function createSoftShadowTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const grad = ctx.createRadialGradient(64, 64, 6, 64, 64, 60);
  grad.addColorStop(0, 'rgba(1, 10, 20, 0.88)');
  grad.addColorStop(0.55, 'rgba(2, 16, 30, 0.5)');
  grad.addColorStop(1, 'rgba(2, 16, 30, 0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 128, 128);

  return new THREE.CanvasTexture(canvas);
}

export class PlayerController {
  public readonly mesh = new THREE.Group();
  public readonly shadowGroup = new THREE.Group();
  private readonly bodyGroup = new THREE.Group();
  private boardGroup!: THREE.Group;
  private readonly upperBodyGroup = new THREE.Group();
  private tailPivot!: THREE.Group;
  private leftArmPivot!: THREE.Group;
  private rightArmPivot!: THREE.Group;

  // Tube-local state
  public t = 0;
  public prevT = 0;
  public speed = BASE_SPEED;
  public angle = 0;
  public prevAngle = 0;
  public angularVel = 0;
  public height = 0;
  public prevHeight = 0;
  public verticalVel = 0;
  public grounded = true;
  public airTime = 0;

  // Point-of-no-return 360° loop state
  public isLooping = false;
  public loopDir = 0;
  private loopStartAngle = 0;
  private loopCooldown = 0;
  private mustReleaseForLoop = false;
  private loopSpeedBoost = 0;
  private permanentLoopSpeed = 0;
  private loopInstability = 0;

  // Progressive hold steering, natural surf sway & dynamic jump squash-and-stretch
  private steerHoldTime = 0;
  private steerHoldDir = 0;
  private landingSquash = 0;
  private launchStretch = 0;
  private surfSwayPhase = 0;

  // World-space cached state (zero per-frame allocations)
  public readonly worldPos = new THREE.Vector3();
  public readonly worldQuat = new THREE.Quaternion();
  public readonly worldVel = new THREE.Vector3();
  public readonly inwardNormal = new THREE.Vector3(0, 1, 0);
  public readonly tangent = new THREE.Vector3(0, 0, -1);

  private readonly dropShadowMesh: THREE.Mesh;
  private readonly dropShadowMat: THREE.MeshBasicMaterial;
  private readonly jumpRingMesh: THREE.Mesh;
  private readonly jumpRingMat: THREE.MeshBasicMaterial;

  private readonly events: PlayerStepEvents = {
    justLanded: false,
    landingImpactSpeed: 0,
    carvingIntensity: 0,
    startedLoop: false,
    completedLoop: false,
  };

  constructor() {
    this.upperBodyGroup.position.set(0, 0.78, 0);
    this.bodyGroup.add(this.upperBodyGroup);
    this.mesh.add(this.bodyGroup);
    this.buildVisualMesh();

    const softTex = createSoftShadowTexture();

    // Bold dark drop shadow directly beneath the player on the inner wall
    const dropGeo = new THREE.PlaneGeometry(1.75, 2.5);
    dropGeo.rotateX(-Math.PI / 2);
    this.dropShadowMat = new THREE.MeshBasicMaterial({
      color: 0x000812,
      ...(softTex ? { map: softTex } : {}),
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    this.dropShadowMesh = new THREE.Mesh(dropGeo, this.dropShadowMat);
    this.dropShadowMesh.renderOrder = 3;
    this.shadowGroup.add(this.dropShadowMesh);

    // Subtle cyan ring around the shadow directly under the surfer while jumping
    const ringGeo = new THREE.RingGeometry(0.66, 0.84, 24);
    ringGeo.rotateX(-Math.PI / 2);
    this.jumpRingMat = new THREE.MeshBasicMaterial({
      color: 0x5ef7ff,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.jumpRingMesh = new THREE.Mesh(ringGeo, this.jumpRingMat);
    this.jumpRingMesh.visible = false;
    this.jumpRingMesh.renderOrder = 4;
    this.shadowGroup.add(this.jumpRingMesh);
  }

  public get jumpShadowRingVisible(): boolean {
    return this.jumpRingMesh.visible;
  }

  public get shadowPosition(): THREE.Vector3 {
    return this.dropShadowMesh.position;
  }

  public get canLoop(): boolean {
    return (
      !this.isLooping &&
      this.speed >= LOOP_MIN_SPEED &&
      this.loopCooldown <= 0 &&
      !this.mustReleaseForLoop
    );
  }

  public get loopProgress(): number {
    if (!this.isLooping) return 0;
    const total = TWO_PI - Math.abs(this.loopStartAngle);
    const done = Math.abs(this.angle - this.loopStartAngle);
    return THREE.MathUtils.clamp(done / Math.max(0.1, total), 0, 1);
  }

  private buildVisualMesh(): void {
    const sharkSkinMat = new THREE.MeshStandardMaterial({
      color: 0x315c7d,
      roughness: 0.38,
      metalness: 0.16,
    });
    const sharkDarkMat = new THREE.MeshStandardMaterial({
      color: 0x1d3b54,
      roughness: 0.42,
      metalness: 0.18,
    });
    const bellyMat = new THREE.MeshStandardMaterial({
      color: 0xdcf0ff,
      roughness: 0.45,
      metalness: 0.08,
    });
    const vestMat = new THREE.MeshStandardMaterial({
      color: 0x102033,
      roughness: 0.55,
      metalness: 0.15,
    });
    const cyanTrimMat = new THREE.MeshStandardMaterial({
      color: 0x2ef5e8,
      emissive: 0x0a6c75,
      emissiveIntensity: 0.65,
      roughness: 0.22,
      metalness: 0.35,
    });
    const orangeMat = new THREE.MeshStandardMaterial({
      color: 0xff8c24,
      emissive: 0x702d00,
      emissiveIntensity: 0.6,
      roughness: 0.18,
      metalness: 0.6,
    });
    const deckMat = new THREE.MeshStandardMaterial({
      color: 0xf2fbff,
      roughness: 0.16,
      metalness: 0.12,
    });
    const tractionMat = new THREE.MeshStandardMaterial({
      color: 0x0e2236,
      roughness: 0.72,
      metalness: 0.1,
    });
    const toothMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.2,
      metalness: 0.05,
    });

    // Helper for sculpted fin silhouettes (dorsal, caudal tail, & surfboard thruster fins)
    const makeFin = (
      points: Array<[number, number]>,
      thickness: number,
      mat: THREE.Material
    ): THREE.Mesh => {
      const shape = new THREE.Shape();
      shape.moveTo(points[0][0], points[0][1]);
      for (let i = 1; i < points.length; i++) {
        shape.lineTo(points[i][0], points[i][1]);
      }
      shape.closePath();
      const geo = new THREE.ExtrudeGeometry(shape, {
        depth: thickness,
        bevelEnabled: true,
        bevelSegments: 1,
        steps: 1,
        bevelSize: thickness * 0.28,
        bevelThickness: thickness * 0.28,
      });
      geo.translate(0, 0, -thickness * 0.5);
      // Rotate so shape X = backward (+Z), shape Y = up (+Y), depth = left/right (X)
      geo.rotateY(-Math.PI / 2);
      return new THREE.Mesh(geo, mat);
    };

    // === 1. SCULPTED SHORTBOARD SURFBOARD ===
    this.boardGroup = new THREE.Group();
    const boardGroup = this.boardGroup;

    // Sleek tapered surfboard outline extruded flat in XZ (pointed nose at -Z, swallow tail at +Z)
    const boardShape = new THREE.Shape();
    boardShape.moveTo(0, 0.96); // sharp nose
    boardShape.quadraticCurveTo(0.32, 0.52, 0.31, -0.05); // right rail
    boardShape.quadraticCurveTo(0.28, -0.58, 0.19, -0.84); // right tail corner
    boardShape.lineTo(0, -0.72); // swallow tail notch
    boardShape.lineTo(-0.19, -0.84); // left tail corner
    boardShape.quadraticCurveTo(-0.28, -0.58, -0.31, -0.05); // left rail
    boardShape.quadraticCurveTo(-0.32, 0.52, 0, 0.96);
    boardShape.closePath();

    const boardGeo = new THREE.ExtrudeGeometry(boardShape, {
      depth: 0.055,
      bevelEnabled: true,
      bevelSegments: 2,
      steps: 1,
      bevelSize: 0.02,
      bevelThickness: 0.02,
    });
    // Map shape +Y -> -Z (nose forward), depth -> +Y (board thickness)
    boardGeo.rotateX(-Math.PI / 2);
    const surfDeck = new THREE.Mesh(boardGeo, deckMat);
    surfDeck.position.set(0, 0.04, 0);
    boardGroup.add(surfDeck);

    // Glowing cyan center stringer & side racing stripes
    const stringer = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.015, 1.56), cyanTrimMat);
    stringer.position.set(0, 0.115, -0.06);
    boardGroup.add(stringer);

    const stripeL = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.014, 1.1), orangeMat);
    stripeL.position.set(-0.14, 0.114, -0.08);
    const stripeR = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.014, 1.1), orangeMat);
    stripeR.position.set(0.14, 0.114, -0.08);
    boardGroup.add(stripeL, stripeR);

    // Tail grip traction pad
    const tractionPad = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.018, 0.42), tractionMat);
    tractionPad.position.set(0, 0.116, 0.42);
    boardGroup.add(tractionPad);

    // Bottom thruster surf fins (center + twin side skegs)
    const centerSkeg = makeFin(
      [
        [-0.08, 0.0],
        [0.14, -0.11],
        [0.08, 0.0],
      ],
      0.022,
      cyanTrimMat
    );
    centerSkeg.position.set(0, 0.03, 0.58);
    boardGroup.add(centerSkeg);

    this.bodyGroup.add(boardGroup);

    // === 2. SURFER STANCE LEGS, BOARD-SHORTS & SHARK FEET ===
    const thighGeo = new THREE.CapsuleGeometry(0.115, 0.24, 5, 8);
    const calfGeo = new THREE.CapsuleGeometry(0.085, 0.24, 5, 8);
    const footGeo = new THREE.BoxGeometry(0.16, 0.075, 0.28);

    // Left (back) leg planted on tail traction pad
    const leftThigh = new THREE.Mesh(thighGeo, vestMat);
    leftThigh.position.set(-0.14, 0.52, 0.22);
    leftThigh.rotation.x = 0.42;
    leftThigh.rotation.z = 0.12;
    this.bodyGroup.add(leftThigh);

    const leftCalf = new THREE.Mesh(calfGeo, sharkSkinMat);
    leftCalf.position.set(-0.15, 0.28, 0.29);
    leftCalf.rotation.x = -0.25;
    this.bodyGroup.add(leftCalf);

    const leftFoot = new THREE.Mesh(footGeo, sharkSkinMat);
    leftFoot.position.set(-0.13, 0.145, 0.32);
    leftFoot.rotation.y = 0.65;
    this.bodyGroup.add(leftFoot);

    // Right (front) leg planted forward on center deck
    const rightThigh = new THREE.Mesh(thighGeo, vestMat);
    rightThigh.position.set(0.14, 0.52, -0.18);
    rightThigh.rotation.x = -0.38;
    rightThigh.rotation.z = -0.12;
    this.bodyGroup.add(rightThigh);

    const rightCalf = new THREE.Mesh(calfGeo, sharkSkinMat);
    rightCalf.position.set(0.14, 0.28, -0.25);
    rightCalf.rotation.x = 0.22;
    this.bodyGroup.add(rightCalf);

    const rightFoot = new THREE.Mesh(footGeo, sharkSkinMat);
    rightFoot.position.set(0.12, 0.145, -0.27);
    rightFoot.rotation.y = -0.45;
    this.bodyGroup.add(rightFoot);

    // Pelvis / board-shorts waist
    const pelvis = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.22, 0.32), vestMat);
    pelvis.position.set(0, 0.72, 0.0);
    this.bodyGroup.add(pelvis);

    const beltStripe = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.05, 0.34), cyanTrimMat);
    beltStripe.position.set(0, 0.79, 0.0);
    this.bodyGroup.add(beltStripe);

    // === 3. ANIMATED SHARK TAIL WITH CRESCENT CAUDAL FIN ===
    this.tailPivot = new THREE.Group();
    this.tailPivot.position.set(0, 0.74, 0.16);

    const tailBase = new THREE.Mesh(new THREE.ConeGeometry(0.13, 0.62, 8), sharkSkinMat);
    tailBase.rotation.x = Math.PI / 2 - 0.18;
    tailBase.position.set(0, -0.04, 0.28);
    this.tailPivot.add(tailBase);

    // Crescent caudal fin (tall swept upper lobe + lower lobe)
    const caudalFin = makeFin(
      [
        [0.0, 0.0],
        [0.44, 0.36],
        [0.24, 0.04],
        [0.34, -0.22],
        [-0.04, -0.06],
      ],
      0.045,
      sharkDarkMat
    );
    caudalFin.position.set(0, -0.09, 0.52);
    this.tailPivot.add(caudalFin);

    const caudalHighlight = makeFin(
      [
        [0.04, 0.02],
        [0.41, 0.33],
        [0.32, 0.24],
        [0.08, 0.0],
      ],
      0.052,
      cyanTrimMat
    );
    caudalHighlight.position.set(0, -0.09, 0.52);
    this.tailPivot.add(caudalHighlight);
    this.bodyGroup.add(this.tailPivot);

    // === 4. ATHLETIC HUMANOID SHARK TORSO, SKATE VEST & DORSAL FIN ===
    // Positioned relative to upperBodyGroup waist pivot (y = 0.78)
    const torsoGroup = new THREE.Group();
    torsoGroup.position.set(0, 0.28, -0.06);
    torsoGroup.rotation.x = -0.32; // forward skate crouch

    // Broad muscular upper torso
    const torsoCore = new THREE.Mesh(new THREE.CapsuleGeometry(0.24, 0.38, 6, 10), sharkSkinMat);
    torsoCore.scale.set(1.12, 1.0, 0.88);
    torsoGroup.add(torsoCore);

    // Pale shark belly
    const belly = new THREE.Mesh(new THREE.CapsuleGeometry(0.19, 0.34, 5, 8), bellyMat);
    belly.position.set(0, -0.02, -0.09);
    torsoGroup.add(belly);

    // Sleeveless street skater vest (left/right panels + back panel + neon stripes)
    const backVest = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.44, 0.16), vestMat);
    backVest.position.set(0, 0.02, 0.12);
    torsoGroup.add(backVest);

    const backStripe = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.07, 0.03), orangeMat);
    backStripe.position.set(0, -0.1, 0.21);
    torsoGroup.add(backStripe);

    const backTrimL = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.42, 0.18), cyanTrimMat);
    backTrimL.position.set(-0.22, 0.02, 0.12);
    const backTrimR = new THREE.Mesh(new THREE.BoxGeometry(0.045, 0.42, 0.18), cyanTrimMat);
    backTrimR.position.set(0.22, 0.02, 0.12);
    torsoGroup.add(backTrimL, backTrimR);

    // Iconic swept shark dorsal fin rising cleanly off the back!
    const dorsalFin = makeFin(
      [
        [-0.08, -0.14],
        [0.42, 0.28],
        [0.24, -0.18],
      ],
      0.065,
      sharkDarkMat
    );
    dorsalFin.position.set(0, 0.12, 0.24);
    torsoGroup.add(dorsalFin);

    const dorsalEdge = makeFin(
      [
        [-0.06, -0.12],
        [0.4, 0.26],
        [0.33, 0.19],
        [-0.02, -0.13],
      ],
      0.074,
      cyanTrimMat
    );
    dorsalEdge.position.set(0, 0.12, 0.24);
    torsoGroup.add(dorsalEdge);

    // Broad muscular shoulders
    const shoulderGeo = new THREE.SphereGeometry(0.145, 8, 8);
    const shoulderL = new THREE.Mesh(shoulderGeo, sharkSkinMat);
    shoulderL.position.set(-0.32, 0.18, 0.0);
    const shoulderR = new THREE.Mesh(shoulderGeo, sharkSkinMat);
    shoulderR.position.set(0.32, 0.18, 0.0);
    torsoGroup.add(shoulderL, shoulderR);

    this.upperBodyGroup.add(torsoGroup);

    // === 5. SCULPTED SHARK HEAD, SNOUT, JAW, GILLS & SKATE SHADES ===
    const headGroup = new THREE.Group();
    headGroup.position.set(0, 0.68, -0.22);
    headGroup.rotation.x = -0.14;

    // Cranium
    const cranium = new THREE.Mesh(new THREE.SphereGeometry(0.21, 10, 10), sharkSkinMat);
    cranium.scale.set(0.95, 0.9, 1.15);
    headGroup.add(cranium);

    // Elongated tapered shark snout facing forward (-Z)
    const snout = new THREE.Mesh(new THREE.ConeGeometry(0.175, 0.44, 8), sharkSkinMat);
    snout.rotation.x = -Math.PI / 2;
    snout.scale.set(1.05, 1.0, 0.72);
    snout.position.set(0, 0.03, -0.26);
    headGroup.add(snout);

    // Pale lower jaw + crisp tooth strip
    const jaw = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.08, 0.26), bellyMat);
    jaw.position.set(0, -0.09, -0.19);
    jaw.rotation.x = 0.12;
    headGroup.add(jaw);

    const teeth = new THREE.Mesh(new THREE.BoxGeometry(0.21, 0.035, 0.18), toothMat);
    teeth.position.set(0, -0.045, -0.22);
    headGroup.add(teeth);

    // Sporty wrap-around orange skate shades/visor
    const shades = new THREE.Mesh(new THREE.BoxGeometry(0.39, 0.095, 0.14), orangeMat);
    shades.position.set(0, 0.06, -0.18);
    headGroup.add(shades);

    // Subtle side gill slits
    const gillGeo = new THREE.BoxGeometry(0.025, 0.09, 0.025);
    for (const side of [-1, 1]) {
      for (let g = 0; g < 3; g++) {
        const gill = new THREE.Mesh(gillGeo, sharkDarkMat);
        gill.position.set(side * 0.19, -0.04, 0.02 + g * 0.045);
        headGroup.add(gill);
      }
    }

    // Small nape ridge merging head into back
    const headCrest = makeFin(
      [
        [-0.08, -0.04],
        [0.18, 0.11],
        [0.14, -0.05],
      ],
      0.04,
      sharkDarkMat
    );
    headCrest.position.set(0, 0.12, 0.08);
    headGroup.add(headCrest);

    this.upperBodyGroup.add(headGroup);

    // === 6. RELAXED, NATURAL SURFER ARMS (NO STIFF T-POSE!) ===
    // Right (front) arm leads forward & low toward board nose;
    // Left (back) arm hangs relaxed near hip/tail for authentic surfer balance.
    const buildFrontArm = (): THREE.Group => {
      const pivot = new THREE.Group();
      pivot.position.set(0.28, 0.42, -0.1);

      const upper = new THREE.Mesh(new THREE.CapsuleGeometry(0.08, 0.22, 5, 8), sharkSkinMat);
      upper.position.set(0.07, -0.13, -0.08);
      upper.rotation.z = 0.42;
      upper.rotation.x = 0.55;
      pivot.add(upper);

      const fore = new THREE.Mesh(new THREE.CapsuleGeometry(0.068, 0.22, 5, 8), sharkSkinMat);
      fore.position.set(0.11, -0.22, -0.27);
      fore.rotation.x = 1.15;
      fore.rotation.z = 0.18;
      pivot.add(fore);

      const wrist = new THREE.Mesh(new THREE.CylinderGeometry(0.072, 0.072, 0.065, 8), cyanTrimMat);
      wrist.position.set(0.12, -0.24, -0.37);
      wrist.rotation.x = 1.15;
      pivot.add(wrist);

      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.068, 8, 8), sharkSkinMat);
      hand.position.set(0.12, -0.25, -0.43);
      pivot.add(hand);
      return pivot;
    };

    const buildBackArm = (): THREE.Group => {
      const pivot = new THREE.Group();
      pivot.position.set(-0.28, 0.42, -0.06);

      const upper = new THREE.Mesh(new THREE.CapsuleGeometry(0.08, 0.22, 5, 8), sharkSkinMat);
      upper.position.set(-0.08, -0.14, 0.07);
      upper.rotation.z = -0.45;
      upper.rotation.x = -0.42;
      pivot.add(upper);

      const fore = new THREE.Mesh(new THREE.CapsuleGeometry(0.068, 0.22, 5, 8), sharkSkinMat);
      fore.position.set(-0.14, -0.26, 0.2);
      fore.rotation.x = -0.78;
      fore.rotation.z = -0.28;
      pivot.add(fore);

      const wrist = new THREE.Mesh(new THREE.CylinderGeometry(0.072, 0.072, 0.065, 8), cyanTrimMat);
      wrist.position.set(-0.17, -0.32, 0.28);
      wrist.rotation.x = -0.78;
      pivot.add(wrist);

      const hand = new THREE.Mesh(new THREE.SphereGeometry(0.068, 8, 8), sharkSkinMat);
      hand.position.set(-0.19, -0.35, 0.33);
      pivot.add(hand);
      return pivot;
    };

    this.leftArmPivot = buildBackArm();
    this.rightArmPivot = buildFrontArm();
    this.upperBodyGroup.add(this.leftArmPivot, this.rightArmPivot);
  }

  public reset(tube: EndlessTube): void {
    this.t = 0;
    this.prevT = 0;
    this.speed = BASE_SPEED;
    this.angle = 0;
    this.prevAngle = 0;
    this.angularVel = 0;
    this.height = 0;
    this.prevHeight = 0;
    this.verticalVel = 0;
    this.grounded = true;
    this.airTime = 0;
    this.isLooping = false;
    this.loopDir = 0;
    this.loopStartAngle = 0;
    this.loopCooldown = 0;
    this.mustReleaseForLoop = false;
    this.loopSpeedBoost = 0;
    this.permanentLoopSpeed = 0;
    this.loopInstability = 0;
    this.steerHoldTime = 0;
    this.steerHoldDir = 0;
    this.landingSquash = 0;
    this.launchStretch = 0;
    this.surfSwayPhase = 0;
    this.bodyGroup.position.set(0, 0, 0);
    this.bodyGroup.rotation.set(0, 0, 0);
    this.bodyGroup.scale.set(1, 1, 1);
    this.boardGroup.rotation.set(0, 0, 0);
    this.upperBodyGroup.position.set(0, 0.78, 0);
    this.upperBodyGroup.rotation.set(0, 0, 0);
    this.mesh.visible = true;
    this.shadowGroup.visible = true;
    this.syncWorldTransform(tube);
  }

  public setVisible(visible: boolean): void {
    this.mesh.visible = visible;
    this.shadowGroup.visible = visible;
  }

  public applyRamp(rampSurfaceHeight: number, launchVel: number): boolean {
    let launched = false;
    if (this.height < rampSurfaceHeight) {
      this.height = rampSurfaceHeight;
    }
    if (launchVel > 0 && this.verticalVel < launchVel) {
      this.verticalVel = launchVel;
      this.grounded = false;
      this.launchStretch = 1.0;
      launched = true;
    }
    return launched;
  }

  public launch(launchVel: number): void {
    this.verticalVel = Math.max(this.verticalVel, launchVel);
    this.grounded = false;
    this.launchStretch = 1.0;
  }

  public update(dt: number, steerInput: number, tube: EndlessTube): PlayerStepEvents {
    this.events.justLanded = false;
    this.events.landingImpactSpeed = 0;
    this.events.startedLoop = false;
    this.events.completedLoop = false;

    // Record previous frame state for continuous swept denticle collision
    this.prevT = this.t;
    this.prevAngle = this.angle;
    this.prevHeight = this.height;

    // 1. Advance forward speed (plus lasting speed surge & permanent bonus from 360° loops)
    if (this.loopSpeedBoost > 0) {
      this.loopSpeedBoost = Math.max(0, this.loopSpeedBoost - dt * 1.6);
    }
    if (this.loopCooldown > 0) {
      this.loopCooldown = Math.max(0, this.loopCooldown - dt);
    }
    if (this.loopInstability > 0) {
      this.loopInstability = Math.max(0, this.loopInstability - dt);
    }

    const baseSpeed = getSpeedAtDistance(this.t) + this.permanentLoopSpeed;
    const midLoopRush = this.isLooping ? this.loopProgress * 3.2 : 0;
    this.speed = baseSpeed + this.loopSpeedBoost + midLoopRush;
    this.t += this.speed * dt;

    const inputAbs = Math.abs(steerInput);
    const inputDir = inputAbs > 0.12 ? Math.sign(steerInput) : 0;

    // Must release or reverse steering briefly after a loop to re-arm (anti-spam)
    if (this.mustReleaseForLoop && (inputDir === 0 || inputDir !== this.loopDir)) {
      this.mustReleaseForLoop = false;
    }

    // 2. Angular dynamics: point-of-no-return 360° loop vs strong half-pipe carving
    if (this.isLooping) {
      // POINT OF NO RETURN: player steering is locked until the full 360° whip completes!
      // Fast, dynamic centrifugal surge over the ceiling and down the far wall
      const prog = this.loopProgress;
      const whipSpeed = 7.4 + Math.sin(prog * Math.PI) * 2.8;
      this.angularVel = this.loopDir * whipSpeed;
      this.angle += this.angularVel * dt;

      if (this.loopDir * this.angle >= TWO_PI - 0.1) {
        // Normalize angle cleanly back into [-PI, +PI] near the bottom trough,
        // carrying strong residual momentum so you slide & slosh unstable across the pipe!
        this.angle = shortestAngleDiff(this.angle, 0);
        this.angularVel = this.loopDir * 5.8;
        this.isLooping = false;
        this.loopCooldown = LOOP_COOLDOWN_SEC;
        this.mustReleaseForLoop = true;
        this.loopSpeedBoost = 7.5;
        this.permanentLoopSpeed = Math.min(8.0, this.permanentLoopSpeed + 1.5);
        this.speed =
          getSpeedAtDistance(this.t) + this.permanentLoopSpeed + this.loopSpeedBoost;
        this.loopInstability = 1.45;
        this.steerHoldTime = 0;
        this.landingSquash = 0.85;
        this.events.completedLoop = true;
      }
    } else {
      // Progressive hold steepness
      if (inputDir !== 0) {
        if (inputDir === this.steerHoldDir) {
          this.steerHoldTime = Math.min(1.5, this.steerHoldTime + dt);
        } else {
          this.steerHoldDir = inputDir;
          this.steerHoldTime = dt;
        }
      } else {
        this.steerHoldTime = Math.max(0, this.steerHoldTime - dt * 4.5);
        if (this.steerHoldTime === 0) {
          this.steerHoldDir = 0;
        }
      }

      const holdBoost = 1.0 + Math.min(MAX_HOLD_BOOST, this.steerHoldTime * HOLD_RAMP_RATE);
      const steerEffectiveness = this.grounded ? 1.0 : 0.92;
      // Right after exiting a loop, lighter hydroplaning damping lets momentum slosh back and forth
      const instabilityFrac = this.loopInstability / 1.45;
      const baseDamping = this.grounded ? STEER_DAMPING : STEER_DAMPING * 0.72;
      const damping = baseDamping * THREE.MathUtils.lerp(1.0, 0.24, instabilityFrac);

      // Smooth, steep rim resistance that grows cubically with distance from center
      // and eases as your speed approaches LOOP_MIN_SPEED — feels like gravity
      // overpowering your speed rather than slamming an invisible wall!
      // When LOOP READY and actively steering UP into the wall, drop climbing
      // resistance so you slide full speed straight onto the rim into the loop!
      const speedReadiness = THREE.MathUtils.clamp(
        (this.speed - BASE_SPEED) / (LOOP_MIN_SPEED - BASE_SPEED),
        0,
        1
      );
      const climbingIntoLoop =
        this.canLoop &&
        this.grounded &&
        inputDir !== 0 &&
        (Math.abs(this.angle) < 0.12 || inputDir === Math.sign(this.angle));

      const rimStiffness = climbingIntoLoop
        ? 0.55
        : this.canLoop
          ? 6.2
          : this.speed >= LOOP_MIN_SPEED
            ? 14.5 // On cooldown / waiting to release
            : THREE.MathUtils.lerp(18.0, 9.8, speedReadiness);

      const wallGravScale = !this.grounded ? 0.22 : climbingIntoLoop ? 0.42 : 1.0;
      const absAngle = Math.abs(this.angle);
      const cubicRimResistance = absAngle * absAngle * absAngle * rimStiffness;
      const gravityReturn =
        (-Math.sin(this.angle) * WALL_GRAVITY_PULL -
          Math.sign(this.angle) * cubicRimResistance) *
        wallGravScale;

      const targetAccel =
        steerInput * STEER_ACCEL * holdBoost * steerEffectiveness + gravityReturn;
      this.angularVel += (targetAccel - this.angularVel * damping) * dt;
      this.angle += this.angularVel * dt;

      // Check Point-of-No-Return 360° Loop Trigger:
      // Requires sufficient speed (>= LOOP_MIN_SPEED), grounded, off cooldown,
      // and committed climb past the upper rim
      if (
        this.grounded &&
        this.canLoop &&
        Math.abs(this.angle) >= LOOP_RIM_ANGLE &&
        inputDir === Math.sign(this.angle) &&
        this.steerHoldTime >= 0.15
      ) {
        this.isLooping = true;
        this.loopDir = Math.sign(this.angle);
        this.loopStartAngle = this.angle;
        this.angularVel = this.loopDir * 7.6;
        this.events.startedLoop = true;
      } else if (!this.isLooping) {
        // Soft far safety clamp only (normal cubic resistance balances well below this)
        const softMax = 1.48;
        if (this.angle > softMax) {
          this.angle = softMax;
          if (this.angularVel > 0) this.angularVel = 0;
        } else if (this.angle < -softMax) {
          this.angle = -softMax;
          if (this.angularVel < 0) this.angularVel = 0;
        }
      }
    }

    // 3. Vertical jump / gravity along inward normal
    const wasGrounded = this.grounded;
    if (!this.grounded || this.verticalVel > 0) {
      this.verticalVel -= PLAYER_GRAVITY * dt;
      this.height += this.verticalVel * dt;
      this.airTime += dt;

      if (this.height > MAX_HEIGHT) {
        this.height = MAX_HEIGHT;
        if (this.verticalVel > 0) this.verticalVel = 0;
      }

      if (this.height <= 0) {
        this.height = 0;
        if (!wasGrounded && this.verticalVel < -2.0) {
          this.events.justLanded = true;
          this.events.landingImpactSpeed = Math.abs(this.verticalVel);
          this.landingSquash = THREE.MathUtils.clamp(
            this.events.landingImpactSpeed / 13.0,
            0.35,
            1.0
          );
        }
        this.verticalVel = 0;
        this.grounded = true;
        this.airTime = 0;
      }
    } else {
      this.height = 0;
      this.airTime = 0;
    }

    // Decay squash & stretch animations smoothly and advance quick board-balance chatter
    this.landingSquash = Math.max(0, this.landingSquash - dt * 5.2);
    this.launchStretch = Math.max(0, this.launchStretch - dt * 4.2);
    this.surfSwayPhase += dt * (6.8 + this.speed * 0.14);

    this.events.carvingIntensity = this.grounded
      ? THREE.MathUtils.clamp(Math.abs(this.angularVel) / 2.2, 0, 1)
      : 0;

    this.syncWorldTransform(tube);
    return this.events;
  }

  private syncWorldTransform(tube: EndlessTube): void {
    tube.getWallTransform(
      this.t,
      this.angle,
      this.height,
      _wallPos,
      _inwardNormal,
      _tangent,
      _wallRight
    );

    this.worldPos.copy(_wallPos);
    this.inwardNormal.copy(_inwardNormal);
    this.tangent.copy(_tangent);

    // Orthonormal basis: X = wallRight, Y = inwardNormal, Z = -tangent (-Z is forward)
    _negTangent.copy(_tangent).negate();
    _basis.makeBasis(_wallRight, _inwardNormal, _negTangent);
    this.worldQuat.setFromRotationMatrix(_basis);

    // Dynamic banking roll, airborne nose-pop/pitch, and post-loop hydroplane fishtail yaw
    const instabilityFrac = this.loopInstability / 1.45;
    const bankAngle = this.isLooping
      ? -this.loopDir * 0.52
      : THREE.MathUtils.clamp(-this.angularVel * 0.22, -0.62, 0.62);
    const pitchAngle = this.grounded
      ? 0
      : THREE.MathUtils.clamp(this.verticalVel * 0.055, -0.45, 0.62);
    const skidYaw = this.grounded
      ? Math.sin(this.t * 0.7) * instabilityFrac * 0.26 -
        THREE.MathUtils.clamp(this.angularVel * 0.08 * instabilityFrac, -0.28, 0.28)
      : THREE.MathUtils.clamp(-this.angularVel * 0.16, -0.42, 0.42);

    _bankQuat.setFromAxisAngle(_zAxis, bankAngle);
    _pitchQuat.setFromAxisAngle(_xAxis, pitchAngle);
    _yawQuat.setFromAxisAngle(_yAxis, skidYaw);
    this.worldQuat.multiply(_bankQuat).multiply(_pitchQuat).multiply(_yawQuat);

    this.mesh.position.copy(this.worldPos);
    this.mesh.quaternion.copy(this.worldQuat);

    // Volume-preserving squash & stretch on jump launch and landing compression
    const stretchY = 1.0 + this.launchStretch * 0.16 - this.landingSquash * 0.24;
    const invXZ = 1.0 / Math.sqrt(Math.max(0.65, stretchY));
    this.bodyGroup.scale.set(invXZ, stretchY, invXZ);

    // Subtle water-chop vibration on the shortboard + cohesive waist-anchored torso lean
    // (zero waist shearing — body stays solidly connected and leans naturally into carves)
    const chopAmp = this.grounded && !this.isLooping ? 1.0 : 0.0;
    const chopA = Math.sin(this.surfSwayPhase * 1.35);
    const chopB = Math.cos(this.surfSwayPhase * 0.85);
    this.boardGroup.rotation.set(
      chopA * 0.028 * chopAmp,
      0,
      chopB * 0.04 * chopAmp
    );

    const carveLean = THREE.MathUtils.clamp(-this.angularVel * 0.1, -0.26, 0.26);
    this.upperBodyGroup.position.set(0, 0.78 + chopA * 0.014 * chopAmp, 0);
    this.upperBodyGroup.rotation.set(
      this.grounded ? -0.02 * Math.abs(this.angularVel) : 0.1,
      THREE.MathUtils.clamp(-this.angularVel * 0.07, -0.18, 0.18),
      carveLean
    );

    // Smooth swimming shark tail rudder + relaxed surfer arm micro-balance
    this.tailPivot.rotation.y =
      Math.sin(this.surfSwayPhase * 0.55) * 0.16 -
      THREE.MathUtils.clamp(this.angularVel * 0.14, -0.42, 0.42);
    this.tailPivot.rotation.x = this.grounded ? 0 : -0.18;

    const airArmLift = this.grounded ? 0 : 0.22;
    const armBalance = THREE.MathUtils.clamp(this.angularVel * 0.08, -0.2, 0.2);
    this.leftArmPivot.rotation.z = -airArmLift + armBalance;
    this.rightArmPivot.rotation.z = airArmLift + armBalance;
    this.rightArmPivot.rotation.x = this.grounded ? 0 : 0.18;

    // Compute world velocity vector (for seamless ragdoll & particle handoff)
    const radialRadius = TUBE_RADIUS - this.height;
    this.worldVel
      .copy(_tangent)
      .multiplyScalar(this.speed)
      .addScaledVector(_wallRight, this.angularVel * radialRadius)
      .addScaledVector(_inwardNormal, this.verticalVel);

    this.syncShadows(tube);
  }

  private syncShadows(tube: EndlessTube): void {
    // Project drop shadow directly underneath the surfer on the inner tube wall
    tube.getWallTransform(
      this.t,
      this.angle,
      0.16,
      _shadowPos,
      _shadowNormal,
      _shadowTangent,
      _shadowRight
    );
    _shadowNegTangent.copy(_shadowTangent).negate();
    _shadowBasis.makeBasis(_shadowRight, _shadowNormal, _shadowNegTangent);
    this.dropShadowMesh.position.copy(_shadowPos);
    this.dropShadowMesh.quaternion.setFromRotationMatrix(_shadowBasis);

    const hFrac = THREE.MathUtils.clamp(this.height / 4.0, 0, 1);
    const dropScale = THREE.MathUtils.lerp(0.95, 1.35, hFrac);
    this.dropShadowMesh.scale.set(dropScale, 1, dropScale);
    this.dropShadowMat.opacity = this.grounded
      ? 0.48
      : THREE.MathUtils.lerp(0.84, 0.62, hFrac);

    // Highlight ring right around the shadow underneath the surfer while airborne
    if (!this.grounded && this.height > 0.08) {
      this.jumpRingMesh.visible = true;
      this.jumpRingMesh.position
        .copy(_shadowPos)
        .addScaledVector(_shadowNormal, 0.02);
      this.jumpRingMesh.quaternion.copy(this.dropShadowMesh.quaternion);
      const ringScale = 0.8 + hFrac * 0.55;
      this.jumpRingMesh.scale.set(ringScale, 1, ringScale);
      this.jumpRingMat.opacity = THREE.MathUtils.lerp(0.82, 0.45, hFrac);
    } else {
      this.jumpRingMesh.visible = false;
    }
  }
}
