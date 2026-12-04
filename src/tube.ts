import * as THREE from 'three';

export const TUBE_RADIUS = 5.0;
export const RING_SPACING = 2.0;
export const CHUNK_RINGS = 12;
export const CHUNK_LENGTH = CHUNK_RINGS * RING_SPACING; // 24 m
export const CHUNK_COUNT = 10; // 240 m total active tube
export const RADIAL_SEGMENTS = 28;

const CONTROL_STEP = 16.0; // meters between spline control points
const CONTROL_WINDOW = 24; // rolling control points in CatmullRomCurve3
const RING_BUFFER_SIZE = (CHUNK_COUNT + 4) * CHUNK_RINGS + 8;

export interface TubeFrame {
  position: THREE.Vector3;
  tangent: THREE.Vector3;
  up: THREE.Vector3;
  right: THREE.Vector3;
  lateralCurvature: number;
}

export function createTubeFrame(): TubeFrame {
  return {
    position: new THREE.Vector3(),
    tangent: new THREE.Vector3(0, 0, -1),
    up: new THREE.Vector3(0, 1, 0),
    right: new THREE.Vector3(1, 0, 0),
    lateralCurvature: 0,
  };
}

interface RingStation {
  ringIndex: number;
  s: number;
  position: THREE.Vector3;
  tangent: THREE.Vector3;
  up: THREE.Vector3;
  right: THREE.Vector3;
  lateralCurvature: number;
}

interface TubeChunk {
  chunkIndex: number;
  sStart: number;
  sEnd: number;
  ringStart: number;
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
}

export type ChunkRecycleCallback = (
  chunkIndex: number,
  sStart: number,
  sEnd: number
) => void;

const _worldUp = new THREE.Vector3(0, 1, 0);
const _quat = new THREE.Quaternion();
const _vA = new THREE.Vector3();
const _vB = new THREE.Vector3();
const _wallDir = new THREE.Vector3();
const _frameScratch = createTubeFrame();

function createTubeTexture(): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Translucent aquatic tint with subtle longitudinal flow lines & hoop ribs
  const grad = ctx.createLinearGradient(0, 0, 0, 256);
  grad.addColorStop(0, 'rgba(20, 155, 220, 0.24)');
  grad.addColorStop(0.5, 'rgba(65, 210, 255, 0.16)');
  grad.addColorStop(1, 'rgba(20, 155, 220, 0.24)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);

  // Structural translucent hoop seams (gives strong sense of speed)
  ctx.fillStyle = 'rgba(180, 245, 255, 0.36)';
  ctx.fillRect(0, 0, 256, 7);
  ctx.fillRect(0, 126, 256, 4);

  // Subtle longitudinal acrylic ribs
  ctx.fillStyle = 'rgba(140, 230, 255, 0.14)';
  for (let x = 0; x < 256; x += 32) {
    ctx.fillRect(x, 0, 2, 256);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(1, 3);
  return tex;
}

export class EndlessTube {
  public readonly group = new THREE.Group();
  private readonly chunks: TubeChunk[] = [];
  private readonly ringBuffer: RingStation[] = [];
  private readonly onChunkRecycled?: ChunkRecycleCallback;

  // Rolling CatmullRom spline state
  private controlPoints: THREE.Vector3[] = [];
  private controlStartIndex = 0; // global index of controlPoints[0]
  private nextControlIndex = 0;
  private cursorPos = new THREE.Vector3(0, 0, 0);
  private curve!: THREE.CatmullRomCurve3;

  private minRingIndex = 0;
  private maxRingIndex = -1;
  private nextChunkRingStart = 0;
  private oldestChunkSlot = 0;

  // Last generated parallel-transport state
  private lastTangent = new THREE.Vector3(0, 0, -1);
  private lastUp = new THREE.Vector3(0, 1, 0);

  // Per-run randomized curve phases
  private yawPhaseA = 0;
  private yawPhaseB = 1.1;
  private yawPhaseC = 0;
  private pitchPhase = 0;
  private yawMirror = 1;

  constructor(onChunkRecycled?: ChunkRecycleCallback) {
    this.onChunkRecycled = onChunkRecycled;

    for (let i = 0; i < RING_BUFFER_SIZE; i++) {
      this.ringBuffer.push({
        ringIndex: -1,
        s: 0,
        position: new THREE.Vector3(),
        tangent: new THREE.Vector3(0, 0, -1),
        up: new THREE.Vector3(0, 1, 0),
        right: new THREE.Vector3(1, 0, 0),
        lateralCurvature: 0,
      });
    }

    const tubeTex = createTubeTexture();
    const material = new THREE.MeshStandardMaterial({
      color: 0x56d8ff,
      emissive: 0x062a42,
      emissiveIntensity: 0.45,
      ...(tubeTex ? { map: tubeTex } : {}),
      roughness: 0.18,
      metalness: 0.08,
      transparent: true,
      opacity: 0.34,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    for (let c = 0; c < CHUNK_COUNT; c++) {
      const geometry = this.allocateChunkGeometry();
      const mesh = new THREE.Mesh(geometry, material);
      mesh.frustumCulled = false;
      this.group.add(mesh);
      this.chunks.push({
        chunkIndex: c,
        sStart: 0,
        sEnd: 0,
        ringStart: 0,
        mesh,
        geometry,
      });
    }

    this.reset();
  }

  public reset(seed?: number): void {
    const s =
      seed !== undefined ? seed >>> 0 : ((Math.random() * 0xffffffff) >>> 0) || 1;
    let rng = s;
    const nextRand = (): number => {
      rng = (rng * 1664525 + 1013904223) >>> 0;
      return rng / 4294967296;
    };

    this.yawPhaseA = nextRand() * Math.PI * 2;
    this.yawPhaseB = nextRand() * Math.PI * 2;
    this.yawPhaseC = nextRand() * Math.PI * 2;
    this.pitchPhase = nextRand() * Math.PI * 2;
    this.yawMirror = nextRand() < 0.5 ? -1 : 1;

    this.controlPoints = [];
    this.controlStartIndex = 0;
    this.nextControlIndex = 0;
    this.cursorPos.set(0, 0, 0);
    this.minRingIndex = 0;
    this.maxRingIndex = -1;
    this.nextChunkRingStart = 0;
    this.oldestChunkSlot = 0;
    this.lastTangent.set(0, 0, -1);
    this.lastUp.set(0, 1, 0);

    for (let i = 0; i < CONTROL_WINDOW; i++) {
      this.pushNextControlPoint();
    }
    this.rebuildCurve();

    const totalInitialRings = CHUNK_COUNT * CHUNK_RINGS + 2;
    this.ensureRingsUpTo(totalInitialRings);

    for (let c = 0; c < CHUNK_COUNT; c++) {
      const ringStart = c * CHUNK_RINGS;
      this.populateChunk(this.chunks[c], ringStart, false);
    }
    this.nextChunkRingStart = CHUNK_COUNT * CHUNK_RINGS;
    this.oldestChunkSlot = 0;
  }

  private allocateChunkGeometry(): THREE.BufferGeometry {
    const vertCount = (CHUNK_RINGS + 1) * (RADIAL_SEGMENTS + 1);
    const positions = new Float32Array(vertCount * 3);
    const normals = new Float32Array(vertCount * 3);
    const uvs = new Float32Array(vertCount * 2);

    let uvPtr = 0;
    for (let r = 0; r <= CHUNK_RINGS; r++) {
      const v = r / CHUNK_RINGS;
      for (let seg = 0; seg <= RADIAL_SEGMENTS; seg++) {
        uvs[uvPtr++] = seg / RADIAL_SEGMENTS;
        uvs[uvPtr++] = v;
      }
    }

    const quadCount = CHUNK_RINGS * RADIAL_SEGMENTS;
    const indices = new Uint16Array(quadCount * 6);
    let ptr = 0;
    const stride = RADIAL_SEGMENTS + 1;
    for (let r = 0; r < CHUNK_RINGS; r++) {
      for (let seg = 0; seg < RADIAL_SEGMENTS; seg++) {
        const a = r * stride + seg;
        const b = a + 1;
        const c = a + stride;
        const d = c + 1;
        // Wound to face inward toward tube center: (c - a) x (b - a) = tangent x right = +up (inward)
        indices[ptr++] = a;
        indices[ptr++] = c;
        indices[ptr++] = b;
        indices[ptr++] = b;
        indices[ptr++] = c;
        indices[ptr++] = d;
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    return geometry;
  }

  private pushNextControlPoint(): void {
    const idx = this.nextControlIndex++;
    if (idx === 0) {
      this.controlPoints.push(this.cursorPos.clone());
      return;
    }

    // First 3 segments straight so player starts cleanly aligned
    const ramp = Math.min(1, Math.max(0, (idx - 2) / 4));
    const yaw =
      this.yawMirror *
      ramp *
      (Math.sin(idx * 0.27 + this.yawPhaseA) * 0.58 +
        Math.sin(idx * 0.13 + this.yawPhaseB) * 0.36 +
        Math.cos(idx * 0.41 + this.yawPhaseC) * 0.18);
    const pitch = -0.15 + ramp * Math.sin(idx * 0.21 + this.pitchPhase) * 0.09;

    const cosP = Math.cos(pitch);
    const dx = Math.sin(yaw) * cosP * CONTROL_STEP;
    const dy = Math.sin(pitch) * CONTROL_STEP;
    const dz = -Math.cos(yaw) * cosP * CONTROL_STEP;

    this.cursorPos.set(
      this.cursorPos.x + dx,
      this.cursorPos.y + dy,
      this.cursorPos.z + dz
    );
    this.controlPoints.push(this.cursorPos.clone());
  }

  private rebuildCurve(): void {
    this.curve = new THREE.CatmullRomCurve3(this.controlPoints, false, 'centripetal', 0.5);
  }

  private ensureRingsUpTo(targetRingIndex: number): void {
    while (this.maxRingIndex < targetRingIndex) {
      const nextIdx = this.maxRingIndex + 1;
      const s = nextIdx * RING_SPACING;

      // Map s to control point window parameter
      let cpCoord = s / CONTROL_STEP - this.controlStartIndex;
      while (cpCoord > this.controlPoints.length - 4) {
        this.controlPoints.shift();
        this.controlStartIndex++;
        this.pushNextControlPoint();
        this.rebuildCurve();
        cpCoord = s / CONTROL_STEP - this.controlStartIndex;
      }

      const u = THREE.MathUtils.clamp(
        cpCoord / (this.controlPoints.length - 1),
        0,
        1
      );

      const station = this.ringBuffer[nextIdx % RING_BUFFER_SIZE];
      station.ringIndex = nextIdx;
      station.s = s;
      this.curve.getPoint(u, station.position);
      this.curve.getTangent(u, station.tangent).normalize();

      if (nextIdx === 0) {
        station.up.copy(_worldUp);
        // Orthogonalize up to tangent
        station.up
          .addScaledVector(station.tangent, -station.up.dot(station.tangent))
          .normalize();
        station.right.crossVectors(station.tangent, station.up).normalize();
        station.lateralCurvature = 0;
      } else {
        // Parallel transport previous up vector from lastTangent -> station.tangent
        _quat.setFromUnitVectors(this.lastTangent, station.tangent);
        station.up.copy(this.lastUp).applyQuaternion(_quat);

        // Gentle roll-stabilization toward projected worldUp so bottom stays down
        _vA
          .copy(_worldUp)
          .addScaledVector(station.tangent, -_worldUp.dot(station.tangent));
        if (_vA.lengthSq() > 1e-5) {
          _vA.normalize();
          station.up.lerp(_vA, 0.15).normalize();
        }
        // Re-orthogonalize strictly
        station.up
          .addScaledVector(station.tangent, -station.up.dot(station.tangent))
          .normalize();
        station.right.crossVectors(station.tangent, station.up).normalize();

        // Lateral curvature: dT/ds dotted with right (+ means curving right)
        _vB.subVectors(station.tangent, this.lastTangent).divideScalar(RING_SPACING);
        station.lateralCurvature = _vB.dot(station.right);
      }

      this.lastTangent.copy(station.tangent);
      this.lastUp.copy(station.up);
      this.maxRingIndex = nextIdx;
      this.minRingIndex = Math.max(0, this.maxRingIndex - RING_BUFFER_SIZE + 2);
    }
  }

  private getStation(ringIndex: number): RingStation {
    const clamped = THREE.MathUtils.clamp(
      ringIndex,
      this.minRingIndex,
      this.maxRingIndex
    );
    return this.ringBuffer[clamped % RING_BUFFER_SIZE];
  }

  private populateChunk(
    chunk: TubeChunk,
    ringStart: number,
    notify: boolean
  ): void {
    this.ensureRingsUpTo(ringStart + CHUNK_RINGS + 1);

    chunk.ringStart = ringStart;
    chunk.sStart = ringStart * RING_SPACING;
    chunk.sEnd = (ringStart + CHUNK_RINGS) * RING_SPACING;

    const posAttr = chunk.geometry.getAttribute('position') as THREE.BufferAttribute;
    const normAttr = chunk.geometry.getAttribute('normal') as THREE.BufferAttribute;
    const posArr = posAttr.array as Float32Array;
    const normArr = normAttr.array as Float32Array;

    let ptr = 0;
    for (let r = 0; r <= CHUNK_RINGS; r++) {
      const st = this.getStation(ringStart + r);
      for (let seg = 0; seg <= RADIAL_SEGMENTS; seg++) {
        const theta = (seg / RADIAL_SEGMENTS) * Math.PI * 2;
        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);

        // Outward radial direction from centerline (theta = 0 is bottom -up)
        const wx = -cosT * st.up.x + sinT * st.right.x;
        const wy = -cosT * st.up.y + sinT * st.right.y;
        const wz = -cosT * st.up.z + sinT * st.right.z;

        posArr[ptr] = st.position.x + wx * TUBE_RADIUS;
        posArr[ptr + 1] = st.position.y + wy * TUBE_RADIUS;
        posArr[ptr + 2] = st.position.z + wz * TUBE_RADIUS;

        // Inward normal
        normArr[ptr] = -wx;
        normArr[ptr + 1] = -wy;
        normArr[ptr + 2] = -wz;
        ptr += 3;
      }
    }

    posAttr.needsUpdate = true;
    normAttr.needsUpdate = true;

    if (notify && this.onChunkRecycled) {
      this.onChunkRecycled(chunk.chunkIndex, chunk.sStart, chunk.sEnd);
    }
  }

  public update(playerT: number): void {
    // Keep ~1 full chunk behind the player, recycle oldest chunk ahead
    const recycleThreshold = CHUNK_LENGTH * 0.8;
    while (playerT > this.chunks[this.oldestChunkSlot].sEnd + recycleThreshold) {
      const chunk = this.chunks[this.oldestChunkSlot];
      this.populateChunk(chunk, this.nextChunkRingStart, true);
      this.nextChunkRingStart += CHUNK_RINGS;
      this.oldestChunkSlot = (this.oldestChunkSlot + 1) % CHUNK_COUNT;
    }
  }

  public sampleFrame(s: number, out: TubeFrame): TubeFrame {
    const floatIdx = s / RING_SPACING;
    const idx0 = Math.floor(floatIdx);
    const alpha = THREE.MathUtils.clamp(floatIdx - idx0, 0, 1);

    if (idx0 + 1 > this.maxRingIndex) {
      this.ensureRingsUpTo(idx0 + 2);
    }

    const s0 = this.getStation(idx0);
    const s1 = this.getStation(idx0 + 1);

    out.position.lerpVectors(s0.position, s1.position, alpha);
    out.tangent.lerpVectors(s0.tangent, s1.tangent, alpha).normalize();
    out.up.lerpVectors(s0.up, s1.up, alpha);
    out.up.addScaledVector(out.tangent, -out.up.dot(out.tangent)).normalize();
    out.right.crossVectors(out.tangent, out.up).normalize();
    out.lateralCurvature = THREE.MathUtils.lerp(
      s0.lateralCurvature,
      s1.lateralCurvature,
      alpha
    );
    return out;
  }

  /**
   * Computes world position and inward normal on/above the inner wall.
   * angle = 0 is bottom (-up); angle > 0 climbs the right wall (+right).
   */
  public getWallTransform(
    s: number,
    angle: number,
    height: number,
    outPos: THREE.Vector3,
    outInwardNormal: THREE.Vector3,
    outTangent?: THREE.Vector3,
    outWallRight?: THREE.Vector3
  ): void {
    this.sampleFrame(s, _frameScratch);
    const cosA = Math.cos(angle);
    const sinA = Math.sin(angle);

    _wallDir
      .set(0, 0, 0)
      .addScaledVector(_frameScratch.up, -cosA)
      .addScaledVector(_frameScratch.right, sinA);

    outInwardNormal.copy(_wallDir).negate();
    outPos
      .copy(_frameScratch.position)
      .addScaledVector(_wallDir, TUBE_RADIUS - height);

    if (outTangent) {
      outTangent.copy(_frameScratch.tangent);
    }
    if (outWallRight) {
      outWallRight
        .set(0, 0, 0)
        .addScaledVector(_frameScratch.up, sinA)
        .addScaledVector(_frameScratch.right, cosA);
    }
  }

  /**
   * Extracts lightweight combined trimesh vertices and indices for the current
   * and next tube segments around `sCenter` (for Rapier static trimesh collider).
   */
  public getColliderMeshData(sCenter: number): {
    vertices: Float32Array;
    indices: Uint32Array;
  } {
    const selected: TubeChunk[] = [];
    for (let i = 0; i < this.chunks.length; i++) {
      const ch = this.chunks[i];
      if (ch.sEnd >= sCenter - 10 && ch.sStart <= sCenter + CHUNK_LENGTH * 3.8) {
        selected.push(ch);
      }
    }
    if (selected.length === 0) {
      selected.push(this.chunks[this.oldestChunkSlot]);
    }

    let totalVerts = 0;
    let totalIndices = 0;
    for (const ch of selected) {
      totalVerts += ch.geometry.getAttribute('position').count;
      totalIndices += ch.geometry.getIndex()!.count;
    }

    const vertices = new Float32Array(totalVerts * 3);
    const indices = new Uint32Array(totalIndices);

    let vOffset = 0;
    let iOffset = 0;
    for (const ch of selected) {
      const posArr = ch.geometry.getAttribute('position').array as Float32Array;
      const idxArr = ch.geometry.getIndex()!.array as Uint16Array;

      vertices.set(posArr, vOffset * 3);
      for (let k = 0; k < idxArr.length; k++) {
        indices[iOffset + k] = idxArr[k] + vOffset;
      }

      vOffset += ch.geometry.getAttribute('position').count;
      iOffset += idxArr.length;
    }

    return { vertices, indices };
  }

  public getActiveChunksInfo(): Array<{ chunkIndex: number; sStart: number; sEnd: number }> {
    return this.chunks.map((c) => ({
      chunkIndex: c.chunkIndex,
      sStart: c.sStart,
      sEnd: c.sEnd,
    }));
  }
}
