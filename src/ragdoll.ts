import * as THREE from 'three';
import RAPIER from '@dimforge/rapier3d-compat';
import { EndlessTube } from './tube';
import { PlayerController } from './player';

let rapierReady = false;

export async function initRapier(): Promise<void> {
  if (rapierReady) return;
  await RAPIER.init();
  rapierReady = true;
}

const FIXED_DT = 1 / 60;

interface RagdollPart {
  name: string;
  body: RAPIER.RigidBody;
  mesh: THREE.Mesh;
}

interface JointConstraint {
  parent: RAPIER.RigidBody;
  child: RAPIER.RigidBody;
  maxSwingRad: number;
  torqueScale: number;
}

const _offset = new THREE.Vector3();
const _worldPos = new THREE.Vector3();
const _initVel = new THREE.Vector3();
const _qParent = new THREE.Quaternion();
const _qChild = new THREE.Quaternion();
const _qRel = new THREE.Quaternion();
const _axis = new THREE.Vector3();

export class RagdollSystem {
  public readonly group = new THREE.Group();
  private world: RAPIER.World | null = null;
  private parts: RagdollPart[] = [];
  private joints: RAPIER.ImpulseJoint[] = [];
  private jointLimits: JointConstraint[] = [];
  private tubeCollider: RAPIER.Collider | null = null;
  private torsoBody: RAPIER.RigidBody | null = null;
  private accumulator = 0;

  private readonly suitMat: THREE.MeshStandardMaterial;
  private readonly sharkSkinMat: THREE.MeshStandardMaterial;
  private readonly accentMat: THREE.MeshStandardMaterial;
  private readonly headMat: THREE.MeshStandardMaterial;

  constructor() {
    this.suitMat = new THREE.MeshStandardMaterial({
      color: 0x102033,
      roughness: 0.5,
      metalness: 0.18,
    });
    this.sharkSkinMat = new THREE.MeshStandardMaterial({
      color: 0x315c7d,
      roughness: 0.38,
      metalness: 0.16,
    });
    this.accentMat = new THREE.MeshStandardMaterial({
      color: 0x2ef5e8,
      emissive: 0x0a6c75,
      emissiveIntensity: 0.6,
      roughness: 0.24,
      metalness: 0.35,
    });
    this.headMat = new THREE.MeshStandardMaterial({
      color: 0xff8c24,
      emissive: 0x702d00,
      emissiveIntensity: 0.55,
      roughness: 0.2,
      metalness: 0.6,
    });
  }

  public get isActive(): boolean {
    return this.parts.length > 0;
  }

  public get bodyCount(): number {
    return this.world ? this.world.bodies.len() : 0;
  }

  public get jointCount(): number {
    return this.joints.length;
  }

  public get hasTubeCollider(): boolean {
    return this.tubeCollider !== null;
  }

  private ensureWorld(): RAPIER.World {
    if (!this.world) {
      this.world = new RAPIER.World({ x: 0, y: -22.0, z: 0 });
      this.world.timestep = FIXED_DT;
    }
    return this.world;
  }

  public spawn(player: PlayerController, tube: EndlessTube): void {
    this.clear();
    const world = this.ensureWorld();
    this.accumulator = 0;

    // 1. Static trimesh collider spanning current + next ~3.8 tube chunks
    //    Group 1 (0x0001) collides with everything (0xFFFF)
    const meshData = tube.getColliderMeshData(player.t);
    const trimeshDesc = RAPIER.ColliderDesc.trimesh(
      meshData.vertices,
      meshData.indices
    )
      .setCollisionGroups(0x0001ffff)
      .setRestitution(0.35)
      .setFriction(0.18);
    this.tubeCollider = world.createCollider(trimeshDesc);

    // 2. Lift slightly inward from tube wall so limbs never penetrate trimesh on frame 0
    const basePos = player.worldPos
      .clone()
      .addScaledVector(player.inwardNormal, 0.55);
    const baseQuat = player.worldQuat;

    // Give ALL parts a uniform initial launch velocity so joints never violently stretch on spawn!
    const lateralChaos = (Math.random() - 0.5) * 4.5;
    _initVel
      .copy(player.worldVel)
      .addScaledVector(player.inwardNormal, 5.5)
      .addScaledVector(player.tangent, 2.5);
    _initVel.x += lateralChaos;

    const initAngVel = {
      x: 5.5 + (Math.random() - 0.5) * 3.0,
      y: (Math.random() - 0.5) * 4.0,
      z: (Math.random() - 0.5) * 4.5,
    };

    const createPart = (
      name: string,
      localOffset: [number, number, number],
      shape: 'capsule' | 'box' | 'ball',
      dims: [number, number, number],
      mass: number,
      mat: THREE.Material
    ): RAPIER.RigidBody => {
      _offset
        .set(localOffset[0], localOffset[1], localOffset[2])
        .applyQuaternion(baseQuat);
      _worldPos.copy(basePos).add(_offset);

      const rbDesc = RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(_worldPos.x, _worldPos.y, _worldPos.z)
        .setRotation({
          x: baseQuat.x,
          y: baseQuat.y,
          z: baseQuat.z,
          w: baseQuat.w,
        })
        .setLinvel(_initVel.x, _initVel.y, _initVel.z)
        .setAngvel(initAngVel)
        .setLinearDamping(0.18)
        .setAngularDamping(3.4)
        .setCcdEnabled(true);

      const body = world.createRigidBody(rbDesc);

      let colDesc: RAPIER.ColliderDesc;
      let geo: THREE.BufferGeometry;

      if (shape === 'ball') {
        const r = dims[0];
        colDesc = RAPIER.ColliderDesc.ball(r);
        geo = new THREE.SphereGeometry(r, 10, 10);
      } else if (shape === 'box') {
        const [hx, hy, hz] = dims;
        colDesc = RAPIER.ColliderDesc.cuboid(hx, hy, hz);
        geo = new THREE.BoxGeometry(hx * 2, hy * 2, hz * 2);
      } else {
        const [halfLen, r] = dims;
        colDesc = RAPIER.ColliderDesc.capsule(halfLen, r);
        geo = new THREE.CapsuleGeometry(r, halfLen * 2, 5, 8);
      }

      // Group 2 (0x0002) collides only with Group 1 (tube trimesh), preventing limb self-explosion
      colDesc
        .setCollisionGroups(0x00020001)
        .setMass(mass)
        .setRestitution(0.32)
        .setFriction(0.2);
      world.createCollider(colDesc, body);

      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.copy(_worldPos);
      mesh.quaternion.copy(baseQuat);
      this.group.add(mesh);

      this.parts.push({ name, body, mesh });
      return body;
    };

    const connectSpherical = (
      parent: RAPIER.RigidBody,
      child: RAPIER.RigidBody,
      anchorParent: [number, number, number],
      anchorChild: [number, number, number],
      maxSwingRad: number,
      childMass: number
    ): void => {
      const jointData = RAPIER.JointData.spherical(
        { x: anchorParent[0], y: anchorParent[1], z: anchorParent[2] },
        { x: anchorChild[0], y: anchorChild[1], z: anchorChild[2] }
      );
      const joint = world.createImpulseJoint(jointData, parent, child, true);
      joint.setContactsEnabled(false);
      this.joints.push(joint);
      // Scale angular limit torque smoothly to child mass so light forearms never jitter/explode
      this.jointLimits.push({
        parent,
        child,
        maxSwingRad,
        torqueScale: childMass * 0.08,
      });
    };

    // Core spine (spawn offsets match joint anchors exactly for zero frame-0 strain)
    const pelvis = createPart('pelvis', [0, 0.72, 0], 'box', [0.18, 0.11, 0.13], 10, this.suitMat);
    const torso = createPart('torso', [0, 1.08, 0], 'box', [0.21, 0.23, 0.14], 20, this.sharkSkinMat);
    const head = createPart('head', [0, 1.5, 0], 'ball', [0.17, 0, 0], 5, this.sharkSkinMat);
    this.torsoBody = torso;

    // Visual shark accessories mounted on torso, head, and pelvis
    const torsoPart = this.parts.find((p) => p.name === 'torso');
    if (torsoPart) {
      const fin = new THREE.Mesh(new THREE.ConeGeometry(0.11, 0.36, 4), this.accentMat);
      fin.position.set(0, 0.06, 0.22);
      fin.rotation.x = 1.05;
      torsoPart.mesh.add(fin);
    }
    const headPart = this.parts.find((p) => p.name === 'head');
    if (headPart) {
      const snout = new THREE.Mesh(new THREE.ConeGeometry(0.13, 0.34, 6), this.sharkSkinMat);
      snout.rotation.x = -Math.PI / 2;
      snout.position.set(0, 0.02, -0.2);
      headPart.mesh.add(snout);

      const shades = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.08, 0.12), this.headMat);
      shades.position.set(0, 0.05, -0.14);
      headPart.mesh.add(shades);
    }
    const pelvisPart = this.parts.find((p) => p.name === 'pelvis');
    if (pelvisPart) {
      const tail = new THREE.Mesh(new THREE.ConeGeometry(0.1, 0.55, 6), this.sharkSkinMat);
      tail.rotation.x = Math.PI / 2;
      tail.position.set(0, 0, 0.32);
      pelvisPart.mesh.add(tail);
    }

    // Arms (L & R)
    const upperArmL = createPart('upperArmL', [-0.28, 1.11, 0], 'capsule', [0.12, 0.075, 0], 3.2, this.sharkSkinMat);
    const lowerArmL = createPart('lowerArmL', [-0.28, 0.81, 0], 'capsule', [0.11, 0.065, 0], 2.4, this.sharkSkinMat);
    const upperArmR = createPart('upperArmR', [0.28, 1.11, 0], 'capsule', [0.12, 0.075, 0], 3.2, this.sharkSkinMat);
    const lowerArmR = createPart('lowerArmR', [0.28, 0.81, 0], 'capsule', [0.11, 0.065, 0], 2.4, this.sharkSkinMat);

    // Legs (L & R)
    const upperLegL = createPart('upperLegL', [-0.13, 0.44, 0], 'capsule', [0.15, 0.095, 0], 7.0, this.suitMat);
    const lowerLegL = createPart('lowerLegL', [-0.13, 0.1, 0], 'capsule', [0.14, 0.08, 0], 4.8, this.sharkSkinMat);
    const upperLegR = createPart('upperLegR', [0.13, 0.44, 0], 'capsule', [0.15, 0.095, 0], 7.0, this.suitMat);
    const lowerLegR = createPart('lowerLegR', [0.13, 0.1, 0], 'capsule', [0.14, 0.08, 0], 4.8, this.sharkSkinMat);

    // 10 Spherical joints with exact matching anchors & gentle mass-scaled limits
    connectSpherical(pelvis, torso, [0, 0.12, 0], [0, -0.24, 0], 0.55, 20);
    connectSpherical(torso, head, [0, 0.25, 0], [0, -0.17, 0], 0.65, 5);

    connectSpherical(torso, upperArmL, [-0.28, 0.18, 0], [0, 0.15, 0], 1.35, 3.2);
    connectSpherical(upperArmL, lowerArmL, [0, -0.16, 0], [0, 0.14, 0], 1.15, 2.4);
    connectSpherical(torso, upperArmR, [0.28, 0.18, 0], [0, 0.15, 0], 1.35, 3.2);
    connectSpherical(upperArmR, lowerArmR, [0, -0.16, 0], [0, 0.14, 0], 1.15, 2.4);

    connectSpherical(pelvis, upperLegL, [-0.13, -0.1, 0], [0, 0.18, 0], 1.1, 7.0);
    connectSpherical(upperLegL, lowerLegL, [0, -0.18, 0], [0, 0.16, 0], 1.05, 4.8);
    connectSpherical(pelvis, upperLegR, [0.13, -0.1, 0], [0, 0.18, 0], 1.1, 7.0);
    connectSpherical(upperLegR, lowerLegR, [0, -0.18, 0], [0, 0.16, 0], 1.05, 4.8);
  }

  private stepFixed(): void {
    if (!this.world) return;

    // Gentle, inertia-safe angular swing limit restoring torque (never explodes limbs)
    for (let i = 0; i < this.jointLimits.length; i++) {
      const jl = this.jointLimits[i];
      const rp = jl.parent.rotation();
      const rc = jl.child.rotation();
      _qParent.set(rp.x, rp.y, rp.z, rp.w);
      _qChild.set(rc.x, rc.y, rc.z, rc.w);

      _qRel.copy(_qParent).invert().multiply(_qChild);
      const wClamped = THREE.MathUtils.clamp(Math.abs(_qRel.w), 0, 1);
      const angle = 2 * Math.acos(wClamped);

      if (angle > jl.maxSwingRad) {
        const excess = Math.min(1.0, angle - jl.maxSwingRad);
        const sinHalf = Math.sqrt(Math.max(1e-6, 1 - wClamped * wClamped));
        const sign = _qRel.w < 0 ? -1 : 1;
        _axis
          .set(_qRel.x * sign, _qRel.y * sign, _qRel.z * sign)
          .divideScalar(sinHalf)
          .applyQuaternion(_qParent);

        const torqueMag = -excess * jl.torqueScale * FIXED_DT;
        jl.child.applyTorqueImpulse(
          {
            x: _axis.x * torqueMag,
            y: _axis.y * torqueMag,
            z: _axis.z * torqueMag,
          },
          true
        );
      }
    }

    this.world.step();

    // Clamp extreme angular velocities so limbs never glitch/spin wildly
    for (let i = 0; i < this.parts.length; i++) {
      const b = this.parts[i].body;
      const av = b.angvel();
      const magSq = av.x * av.x + av.y * av.y + av.z * av.z;
      const maxAv = 14.0;
      if (magSq > maxAv * maxAv) {
        const s = maxAv / Math.sqrt(magSq);
        b.setAngvel({ x: av.x * s, y: av.y * s, z: av.z * s }, true);
      }
    }
  }

  public update(dt: number): void {
    if (!this.world || this.parts.length === 0) return;

    this.accumulator = Math.min(this.accumulator + dt, FIXED_DT * 4);
    while (this.accumulator >= FIXED_DT) {
      this.stepFixed();
      this.accumulator -= FIXED_DT;
    }

    // Sync Three.js meshes to Rapier dynamic bodies
    for (let i = 0; i < this.parts.length; i++) {
      const part = this.parts[i];
      const t = part.body.translation();
      const r = part.body.rotation();
      part.mesh.position.set(t.x, t.y, t.z);
      part.mesh.quaternion.set(r.x, r.y, r.z, r.w);
    }
  }

  public getTorsoPosition(out: THREE.Vector3): boolean {
    if (!this.torsoBody) return false;
    const t = this.torsoBody.translation();
    out.set(t.x, t.y, t.z);
    return true;
  }

  /** Helper for tests: max distance any limb strays from torso (detects joint explosion). */
  public getMaxLimbDistanceFromTorso(): number {
    if (!this.torsoBody) return 0;
    const tt = this.torsoBody.translation();
    let maxD = 0;
    for (const p of this.parts) {
      const pt = p.body.translation();
      const dx = pt.x - tt.x;
      const dy = pt.y - tt.y;
      const dz = pt.z - tt.z;
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d > maxD) maxD = d;
    }
    return maxD;
  }

  public clear(): void {
    if (this.world) {
      for (const j of this.joints) {
        this.world.removeImpulseJoint(j, true);
      }
      for (const p of this.parts) {
        this.world.removeRigidBody(p.body);
        p.mesh.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            obj.geometry.dispose();
          }
        });
        this.group.remove(p.mesh);
      }
      if (this.tubeCollider) {
        this.world.removeCollider(this.tubeCollider, false);
        this.tubeCollider = null;
      }
    }
    this.joints = [];
    this.jointLimits = [];
    this.parts = [];
    this.torsoBody = null;
    this.accumulator = 0;
  }
}
