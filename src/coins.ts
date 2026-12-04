import * as THREE from 'three';
import { CHUNK_COUNT, EndlessTube } from './tube';
import {
  PLAYER_GRAVITY,
  PlayerController,
  getSpeedAtDistance,
  shortestAngleDiff,
} from './player';
import { DENTICLE_LAUNCH_VEL, DenticleManager } from './denticles';

export type CoinKind = 'surface' | 'aerial';

export const SURFACE_COIN_POINTS = 25;
export const AERIAL_COIN_POINTS = 50;

export interface CoinInstance {
  active: boolean;
  collected: boolean;
  chunkIndex: number;
  poolIndex: number;
  kind: CoinKind;
  s: number;
  angle: number;
  height: number;
  phase: number;
  worldPos: THREE.Vector3;
  baseQuat: THREE.Quaternion;
}

export interface CoinCollectionResult {
  collectedCount: number;
  aerialCollected: number;
  pointsEarned: number;
  lastCollectedPos: THREE.Vector3;
}

const COINS_PER_CHUNK = 4;
const MAX_COINS = CHUNK_COUNT * COINS_PER_CHUNK;

const SURFACE_COLOR = new THREE.Color(0xffd23f);
const AERIAL_COLOR = new THREE.Color(0x66fffa);

const _pos = new THREE.Vector3();
const _normal = new THREE.Vector3();
const _tangent = new THREE.Vector3();
const _wallRight = new THREE.Vector3();
const _basis = new THREE.Matrix4();
const _spinQuat = new THREE.Quaternion();
const _finalQuat = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _mat = new THREE.Matrix4();
const _yAxis = new THREE.Vector3(0, 1, 0);
const _hiddenMat = new THREE.Matrix4().makeScale(0, 0, 0);

export class CoinManager {
  public readonly mesh: THREE.InstancedMesh;
  public readonly maxInstances = MAX_COINS;

  private readonly items: CoinInstance[] = [];
  private readonly result: CoinCollectionResult = {
    collectedCount: 0,
    aerialCollected: 0,
    pointsEarned: 0,
    lastCollectedPos: new THREE.Vector3(),
  };

  private rngState = 4242;
  private spinTime = 0;

  constructor(tube: EndlessTube, denticles: DenticleManager) {
    // Faceted coin disc rotated upright so its flat face spins toward the player
    const geo = new THREE.CylinderGeometry(0.42, 0.42, 0.12, 14);
    geo.rotateX(Math.PI / 2);

    const mat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0x7a4f00,
      emissiveIntensity: 0.65,
      roughness: 0.2,
      metalness: 0.72,
    });

    this.mesh = new THREE.InstancedMesh(geo, mat, MAX_COINS);
    this.mesh.frustumCulled = false;

    for (let c = 0; c < CHUNK_COUNT; c++) {
      for (let i = 0; i < COINS_PER_CHUNK; i++) {
        this.items.push({
          active: false,
          collected: false,
          chunkIndex: c,
          poolIndex: c * COINS_PER_CHUNK + i,
          kind: 'surface',
          s: 0,
          angle: 0,
          height: 0.6,
          phase: (c * COINS_PER_CHUNK + i) * 0.45,
          worldPos: new THREE.Vector3(),
          baseQuat: new THREE.Quaternion(),
        });
      }
    }

    this.reset(tube, denticles);
  }

  private rand(): number {
    this.rngState = (this.rngState * 1664525 + 1013904223) >>> 0;
    return this.rngState / 4294967296;
  }

  public reset(tube: EndlessTube, denticles: DenticleManager, seed?: number): void {
    this.rngState =
      seed !== undefined ? seed >>> 0 : ((Math.random() * 0xffffffff) >>> 0) || 1;
    this.spinTime = 0;
    for (let i = 0; i < MAX_COINS; i++) {
      this.mesh.setMatrixAt(i, _hiddenMat);
    }
    const chunks = tube.getActiveChunksInfo();
    for (const ch of chunks) {
      this.populateChunk(ch.chunkIndex, ch.sStart, ch.sEnd, tube, denticles);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) {
      this.mesh.instanceColor.needsUpdate = true;
    }
  }

  public populateChunk(
    chunkIndex: number,
    sStart: number,
    sEnd: number,
    tube: EndlessTube,
    denticles: DenticleManager
  ): void {
    const chunkLen = sEnd - sStart;
    const chunkDenticles = denticles.getChunkDenticles(chunkIndex);
    const fwdRamp = chunkDenticles.find((d) => d.kind === 'forward');
    const hazards = chunkDenticles.filter((d) => d.kind === 'backward');

    const startSlot = chunkIndex * COINS_PER_CHUNK;
    let slotOffset = 0;

    // Reset all slots in this chunk
    for (let i = 0; i < COINS_PER_CHUNK; i++) {
      const item = this.items[startSlot + i];
      item.active = false;
      item.collected = false;
      this.mesh.setMatrixAt(item.poolIndex, _hiddenMat);
    }

    const placeCoin = (
      kind: CoinKind,
      s: number,
      angle: number,
      height: number
    ): void => {
      if (slotOffset >= COINS_PER_CHUNK) return;
      const item = this.items[startSlot + slotOffset++];
      item.active = true;
      item.collected = false;
      item.kind = kind;
      item.s = s;
      item.angle = THREE.MathUtils.clamp(angle, -1.22, 1.22);
      item.height = height;

      tube.getWallTransform(
        item.s,
        item.angle,
        item.height,
        _pos,
        _normal,
        _tangent,
        _wallRight
      );
      item.worldPos.copy(_pos);
      _basis.makeBasis(_wallRight, _normal, _tangent);
      item.baseQuat.setFromRotationMatrix(_basis);

      this.mesh.setColorAt(
        item.poolIndex,
        kind === 'aerial' ? AERIAL_COLOR : SURFACE_COLOR
      );
      this.writeCoinMatrix(item);
    };

    // 1. Aerial coin arc aligned to exact player ballistic jump trajectory off forward denticle
    if (fwdRamp) {
      const launchSpeed = getSpeedAtDistance(fwdRamp.s);
      // Player launches off the crest around ramp.s + 0.55 * halfLength at h0 ~ 0.85 * ramp.height
      const sRelease = fwdRamp.s + fwdRamp.halfLength * 0.55;
      const h0 = fwdRamp.height * 0.85;
      const v0 = DENTICLE_LAUNCH_VEL;
      const flightTimes = [0.22, 0.46, 0.70]; // rising, apex, descending
      // Keep intro jump dead-straight so first ramp cleanly introduces the arc
      const lateralDrift = sStart < 20 ? 0 : (this.rand() - 0.5) * 0.22;

      for (let k = 0; k < flightTimes.length; k++) {
        const dt = flightTimes[k];
        const s = sRelease + launchSpeed * dt;
        const playerH = h0 + v0 * dt - 0.5 * PLAYER_GRAVITY * dt * dt;
        // Center coin at the surfer's torso height (player.height + 0.55m),
        // keeping minimum height >= 2.15m so grounded players must jump to collect
        const coinH = Math.max(2.15, playerH + 0.55);
        const angle = fwdRamp.angle + lateralDrift * ((k + 1) / flightTimes.length);
        placeCoin('aerial', s, angle, coinH);
      }
    } else if (sStart < 20 || this.rand() < 0.58) {
      // 2. Restrained surface-level coin line on non-ramp chunks (~58% spawn chance)
      const surfaceCount = this.rand() < 0.5 ? 2 : 3;
      const baseAngle = (this.rand() * 2 - 1) * 0.88;
      const sweep = (this.rand() - 0.5) * 0.55;
      const startFrac = 0.2 + this.rand() * 0.2;

      for (let k = 0; k < surfaceCount; k++) {
        const s = sStart + startFrac * chunkLen + k * 4.2;
        if (s > sEnd - 1.5) break;
        let angle = baseAngle + sweep * (k / Math.max(1, surfaceCount - 1));

        // Keep surface coins clear of backward hazards
        for (const h of hazards) {
          if (Math.abs(h.s - s) < 3.0 && Math.abs(h.angle - angle) < 0.45) {
            angle = h.angle >= 0 ? h.angle - 0.65 : h.angle + 0.65;
          }
        }

        placeCoin('surface', s, angle, 0.6);
      }
    }

    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) {
      this.mesh.instanceColor.needsUpdate = true;
    }
  }

  private writeCoinMatrix(item: CoinInstance): void {
    const s = item.kind === 'aerial' ? 1.18 : 1.0;
    _spinQuat.setFromAxisAngle(_yAxis, this.spinTime * 3.2 + item.phase);
    _finalQuat.copy(item.baseQuat).multiply(_spinQuat);
    _scale.set(s, s, s);
    _mat.compose(item.worldPos, _finalQuat, _scale);
    this.mesh.setMatrixAt(item.poolIndex, _mat);
  }

  public update(dt: number): void {
    this.spinTime += dt;
    let dirty = false;
    for (let i = 0; i < this.items.length; i++) {
      const item = this.items[i];
      if (!item.active || item.collected) continue;
      this.writeCoinMatrix(item);
      dirty = true;
    }
    if (dirty) {
      this.mesh.instanceMatrix.needsUpdate = true;
    }
  }

  public checkCollections(player: PlayerController): CoinCollectionResult {
    this.result.collectedCount = 0;
    this.result.aerialCollected = 0;
    this.result.pointsEarned = 0;

    const pt = player.t;
    const pa = player.angle;
    // Surfer body center sits ~0.55m above the board/wall height
    const playerCenterH = player.height + 0.55;
    let dirty = false;

    for (let i = 0; i < this.items.length; i++) {
      const c = this.items[i];
      if (!c.active || c.collected) continue;

      const isAir = c.kind === 'aerial';
      const maxS = isAir ? 2.45 : 1.85;
      const maxAng = isAir ? 0.42 : 0.28;
      const maxH = isAir ? 1.35 : 0.95;

      if (Math.abs(pt - c.s) > maxS) continue;
      if (Math.abs(shortestAngleDiff(pa, c.angle)) > maxAng) continue;
      if (Math.abs(playerCenterH - c.height) > maxH) continue;

      c.collected = true;
      this.mesh.setMatrixAt(c.poolIndex, _hiddenMat);
      dirty = true;

      this.result.collectedCount++;
      this.result.lastCollectedPos.copy(c.worldPos);
      if (c.kind === 'aerial') {
        this.result.aerialCollected++;
        this.result.pointsEarned += AERIAL_COIN_POINTS;
      } else {
        this.result.pointsEarned += SURFACE_COIN_POINTS;
      }
    }

    if (dirty) {
      this.mesh.instanceMatrix.needsUpdate = true;
    }

    return this.result;
  }

  public getActiveCoins(): CoinInstance[] {
    return this.items.filter((c) => c.active && !c.collected);
  }

  public findFirstByKind(kind: CoinKind): CoinInstance | undefined {
    return this.items.find((c) => c.active && !c.collected && c.kind === kind);
  }
}
