import * as THREE from 'three';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { CHUNK_COUNT, EndlessTube, TUBE_RADIUS } from './tube';
import {
  BASE_SPEED,
  PlayerController,
  PLAYER_MAX_ANGLE,
  getSpeedAtDistance,
  shortestAngleDiff,
} from './player';

export type DenticleKind = 'forward' | 'backward';

export interface DenticleInstance {
  active: boolean;
  chunkIndex: number;
  kind: DenticleKind;
  poolIndex: number;
  s: number;
  angle: number;
  halfLength: number;
  halfAngle: number;
  height: number;
  triggered: boolean;
}

export interface DenticleCollisionResult {
  crashed: boolean;
  launched: boolean;
  rampHeight: number;
}

const SLOTS_PER_KIND_PER_CHUNK = 2;
const MAX_PER_KIND = CHUNK_COUNT * SLOTS_PER_KIND_PER_CHUNK;

// Normalized denticle.stl extents: X ~ [-0.89, +0.89], Y ~ [-0.05, 1.0], Z ~ [-0.90, +0.90]
const FWD_SCALE = new THREE.Vector3(1.65, 1.15, 1.05);
const BWD_SCALE = new THREE.Vector3(1.35, 1.25, 0.95);
export const DENTICLE_LAUNCH_VEL = 10.6; // m/s upward launch off forward denticle crest

const _pos = new THREE.Vector3();
const _normal = new THREE.Vector3();
const _tangent = new THREE.Vector3();
const _wallRight = new THREE.Vector3();
const _negTangent = new THREE.Vector3();
const _negRight = new THREE.Vector3();
const _basis = new THREE.Matrix4();
const _scaleMat = new THREE.Matrix4();
const _mat = new THREE.Matrix4();
const _hiddenMat = new THREE.Matrix4().makeScale(0, 0, 0);

/**
 * Fallback wedge geometry matching the normalized real_shark_denticle_v1.stl
 * dimensions (used synchronously until denticle.stl finishes loading, or in headless tests).
 */
function createFallbackDenticleGeometry(): THREE.BufferGeometry {
  // Streamwise X in [-0.89, +0.89], Y in [0, 1.0], Z in [-0.90, +0.90]
  const vertices = new Float32Array([
    // Bottom base
    -0.89, 0, -0.5,
    0.75, 0, -0.6,
    0.75, 0, 0.6,
    -0.89, 0, 0.5,
    // Raised overhanging trailing ridge
    0.89, 1.0, 0.0,
    0.45, 0.95, -0.82,
    0.45, 0.95, 0.82,
  ]);
  const indices = [
    // Top sloped ramp
    0, 3, 6, 0, 6, 5,
    5, 6, 4,
    // Left flank
    0, 5, 1, 1, 5, 4,
    // Right flank
    3, 2, 6, 2, 4, 6,
    // Rear overhang
    1, 4, 2,
    // Bottom
    0, 1, 2, 0, 2, 3,
  ];
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(vertices, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

export class DenticleManager {
  public readonly group = new THREE.Group();
  public readonly maxInstances = MAX_PER_KIND * 2;

  private readonly forwardMesh: THREE.InstancedMesh;
  private readonly backwardMesh: THREE.InstancedMesh;
  private readonly items: DenticleInstance[] = [];
  private readonly collisionResult: DenticleCollisionResult = {
    crashed: false,
    launched: false,
    rampHeight: 0,
  };

  private rngState = 1337;

  constructor(tube: EndlessTube) {
    const fallbackGeo = createFallbackDenticleGeometry();

    const forwardMat = new THREE.MeshStandardMaterial({
      color: 0x1bf2d8,
      emissive: 0x056a72,
      emissiveIntensity: 0.6,
      roughness: 0.22,
      metalness: 0.25,
    });

    const backwardMat = new THREE.MeshStandardMaterial({
      color: 0xff3b2f,
      emissive: 0x7c1008,
      emissiveIntensity: 0.65,
      roughness: 0.26,
      metalness: 0.28,
    });

    this.forwardMesh = new THREE.InstancedMesh(fallbackGeo, forwardMat, MAX_PER_KIND);
    this.backwardMesh = new THREE.InstancedMesh(fallbackGeo, backwardMat, MAX_PER_KIND);
    this.forwardMesh.frustumCulled = false;
    this.backwardMesh.frustumCulled = false;

    this.group.add(this.forwardMesh, this.backwardMesh);

    // Pre-allocate fixed slot pool (no per-frame allocations)
    for (let c = 0; c < CHUNK_COUNT; c++) {
      for (let i = 0; i < SLOTS_PER_KIND_PER_CHUNK; i++) {
        this.items.push({
          active: false,
          chunkIndex: c,
          kind: 'forward',
          poolIndex: c * SLOTS_PER_KIND_PER_CHUNK + i,
          s: 0,
          angle: 0,
          halfLength: 0.89 * FWD_SCALE.x,
          halfAngle: (0.85 * FWD_SCALE.z) / TUBE_RADIUS,
          height: FWD_SCALE.y,
          triggered: false,
        });
        this.items.push({
          active: false,
          chunkIndex: c,
          kind: 'backward',
          poolIndex: c * SLOTS_PER_KIND_PER_CHUNK + i,
          s: 0,
          angle: 0,
          halfLength: 0.89 * BWD_SCALE.x,
          halfAngle: (0.78 * BWD_SCALE.z) / TUBE_RADIUS,
          height: BWD_SCALE.y,
          triggered: false,
        });
      }
    }

    this.reset(tube);
  }

  /**
   * Loads the adapted real shark denticle STL (from data/cad_masters/real_shark_denticle_v1.stl)
   * and swaps it onto both forward and backward InstancedMeshes.
   */
  public async loadRealDenticleModel(url = '/models/denticle.stl'): Promise<void> {
    const loader = new STLLoader();
    try {
      const geo = await loader.loadAsync(url);
      geo.computeVertexNormals();
      const oldGeo = this.forwardMesh.geometry;
      this.forwardMesh.geometry = geo;
      this.backwardMesh.geometry = geo;
      oldGeo.dispose();
    } catch (err) {
      console.warn('Could not load denticle.stl, keeping fallback geometry:', err);
    }
  }

  private rand(): number {
    // Fast deterministic mulberry32-like step
    this.rngState = (this.rngState * 1664525 + 1013904223) >>> 0;
    return this.rngState / 4294967296;
  }

  public reset(tube: EndlessTube, seed?: number): void {
    this.rngState =
      seed !== undefined ? seed >>> 0 : ((Math.random() * 0xffffffff) >>> 0) || 1;
    for (let i = 0; i < MAX_PER_KIND; i++) {
      this.forwardMesh.setMatrixAt(i, _hiddenMat);
      this.backwardMesh.setMatrixAt(i, _hiddenMat);
    }
    const chunks = tube.getActiveChunksInfo();
    for (const ch of chunks) {
      this.populateChunk(ch.chunkIndex, ch.sStart, ch.sEnd, tube);
    }
    this.forwardMesh.instanceMatrix.needsUpdate = true;
    this.backwardMesh.instanceMatrix.needsUpdate = true;
  }

  public populateChunk(
    chunkIndex: number,
    sStart: number,
    sEnd: number,
    tube: EndlessTube
  ): void {
    const chunkLen = sEnd - sStart;
    const isIntroGrace = sStart < 20;

    // Collect slots belonging to this chunk
    const fwdSlots: DenticleInstance[] = [];
    const bwdSlots: DenticleInstance[] = [];
    for (let i = 0; i < this.items.length; i++) {
      const item = this.items[i];
      if (item.chunkIndex === chunkIndex) {
        item.active = false;
        item.triggered = false;
        if (item.kind === 'forward') fwdSlots.push(item);
        else bwdSlots.push(item);
      }
    }

    // Clear matrices for this chunk first
    for (const slot of fwdSlots) {
      this.forwardMesh.setMatrixAt(slot.poolIndex, _hiddenMat);
    }
    for (const slot of bwdSlots) {
      this.backwardMesh.setMatrixAt(slot.poolIndex, _hiddenMat);
    }

    // Spatial density decreases smoothly as player speed increases so reaction
    // spacing stays comfortable and opens up at high speeds
    const expectedSpeed = getSpeedAtDistance(sStart);
    const speedDensityFactor = Math.pow(BASE_SPEED / expectedSpeed, 1.35);

    // Place at most 1 forward ramp per chunk (sparser at higher speed)
    const fwdChance = 0.56 * speedDensityFactor;
    const fwdCount = isIntroGrace ? 1 : this.rand() < fwdChance ? 1 : 0;
    for (let i = 0; i < fwdCount && i < fwdSlots.length; i++) {
      const slot = fwdSlots[i];
      const frac = isIntroGrace ? 0.68 : 0.22 + this.rand() * 0.35;
      slot.s = sStart + frac * chunkLen;
      slot.angle = isIntroGrace ? 0.0 : (this.rand() * 2 - 1) * 1.05;
      slot.active = true;
      this.writeInstanceMatrix(slot, tube);
    }

    // Place backward hazards scaled inversely by speed, while still covering
    // the entire playable arc including high outer side walls
    if (!isIntroGrace) {
      const expectedHazards = 1.08 * speedDensityFactor;
      const whole = Math.floor(expectedHazards);
      const fracProb = expectedHazards - whole;
      const bwdCount = Math.min(
        bwdSlots.length,
        whole + (this.rand() < fracProb ? 1 : 0)
      );
      const maxHazardAngle = PLAYER_MAX_ANGLE - 0.06;

      for (let i = 0; i < bwdCount; i++) {
        const slot = bwdSlots[i];
        const laneCenter = (i + 0.3 + this.rand() * 0.45) / bwdCount;
        slot.s = sStart + laneCenter * chunkLen;

        // ~45% explicitly patrol the high outer side walls (0.88..maxHazardAngle)
        if (this.rand() < 0.45) {
          const side = this.rand() < 0.5 ? -1 : 1;
          slot.angle = side * (0.88 + this.rand() * (maxHazardAngle - 0.88));
        } else {
          slot.angle = (this.rand() * 2 - 1) * 0.9;
        }

        // Avoid overlapping an existing forward ramp in the exact same spot
        let overlapsFwd = false;
        for (const f of fwdSlots) {
          if (
            f.active &&
            Math.abs(f.s - slot.s) < 4.5 &&
            Math.abs(f.angle - slot.angle) < 0.45
          ) {
            overlapsFwd = true;
            break;
          }
        }
        if (overlapsFwd) {
          slot.angle =
            slot.angle >= 0
              ? Math.max(-maxHazardAngle, slot.angle - 0.78)
              : Math.min(maxHazardAngle, slot.angle + 0.78);
        }

        slot.active = true;
        this.writeInstanceMatrix(slot, tube);
      }
    }

    this.forwardMesh.instanceMatrix.needsUpdate = true;
    this.backwardMesh.instanceMatrix.needsUpdate = true;
  }

  private writeInstanceMatrix(item: DenticleInstance, tube: EndlessTube): void {
    tube.getWallTransform(
      item.s,
      item.angle,
      0,
      _pos,
      _normal,
      _tangent,
      _wallRight
    );

    if (item.kind === 'forward') {
      // Forward denticle: +X = +tangent (ramp rises along travel), +Y = inwardNormal, +Z = wallRight
      _basis.makeBasis(_tangent, _normal, _wallRight);
      _scaleMat.makeScale(FWD_SCALE.x, FWD_SCALE.y, FWD_SCALE.z);
    } else {
      // Backward denticle: rotated 180 deg around inwardNormal (+Y)
      _negTangent.copy(_tangent).negate();
      _negRight.copy(_wallRight).negate();
      _basis.makeBasis(_negTangent, _normal, _negRight);
      _scaleMat.makeScale(BWD_SCALE.x, BWD_SCALE.y, BWD_SCALE.z);
    }

    _mat.copy(_basis).multiply(_scaleMat);
    _mat.setPosition(_pos);

    if (item.kind === 'forward') {
      this.forwardMesh.setMatrixAt(item.poolIndex, _mat);
    } else {
      this.backwardMesh.setMatrixAt(item.poolIndex, _mat);
    }
  }

  public checkCollisions(player: PlayerController): DenticleCollisionResult {
    this.collisionResult.crashed = false;
    this.collisionResult.launched = false;
    this.collisionResult.rampHeight = 0;

    // 4-substep swept path from (prevT, prevAngle, prevHeight) -> (t, angle, height)
    // Prevents tunneling through denticles during fast 360° loops or top-speed runs
    const t0 = player.prevT;
    const t1 = player.t;
    const a0 = player.prevAngle;
    const dAng = shortestAngleDiff(player.angle, a0);
    const h0 = player.prevHeight;
    const h1 = player.height;
    const steps = 4;

    for (let sIdx = 1; sIdx <= steps; sIdx++) {
      const alpha = sIdx / steps;
      const pt = t0 + (t1 - t0) * alpha;
      const pa = a0 + dAng * alpha;
      const ph = h0 + (h1 - h0) * alpha;

      for (let i = 0; i < this.items.length; i++) {
        const d = this.items[i];
        if (!d.active) continue;

        const dt = pt - d.s;
        if (Math.abs(dt) > d.halfLength + 0.45) continue;

        const da = Math.abs(shortestAngleDiff(pa, d.angle));
        if (da > d.halfAngle + 0.08) continue;

        if (d.kind === 'forward') {
          // Don't launch off a forward ramp mid-loop
          if (player.isLooping) continue;
          const u = THREE.MathUtils.clamp(
            (dt + d.halfLength) / (2 * d.halfLength),
            0,
            1
          );
          const surfaceH = Math.max(0.18, u * d.height);
          if (ph <= surfaceH + 0.42) {
            const launchV = u >= 0.42 ? DENTICLE_LAUNCH_VEL : 0;
            const didLaunch = player.applyRamp(surfaceH, launchV);
            if (didLaunch && !d.triggered) {
              d.triggered = true;
              this.collisionResult.launched = true;
              this.collisionResult.rampHeight = surfaceH;
            }
          }
        } else {
          // Backward hazard: sharp overhanging tip catches player if below tip height
          // Active during loops too — committing to a loop blindly is genuinely risky!
          if (ph < d.height * 0.92) {
            this.collisionResult.crashed = true;
            return this.collisionResult;
          }
        }
      }
    }

    return this.collisionResult;
  }

  /** Helper for tests and coin placement to inspect active denticles. */
  public getActiveDenticles(): DenticleInstance[] {
    return this.items.filter((d) => d.active);
  }

  public getChunkDenticles(chunkIndex: number): DenticleInstance[] {
    return this.items.filter((d) => d.active && d.chunkIndex === chunkIndex);
  }

  public findFirstByKind(kind: DenticleKind): DenticleInstance | undefined {
    return this.items.find((d) => d.active && d.kind === kind);
  }
}
