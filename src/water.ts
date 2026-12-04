import * as THREE from 'three';
import {
  CHUNK_COUNT,
  CHUNK_RINGS,
  EndlessTube,
  RING_SPACING,
  TUBE_RADIUS,
  createTubeFrame,
} from './tube';

const WATER_ARC_SEGMENTS = 14;
const WATER_HALF_ARC = 1.05; // ~60 degrees on each side of bottom
const WATER_RADIUS = TUBE_RADIUS - 0.12;

const SLOSH_STIFFNESS = 22.0;
const SLOSH_DAMPING = 5.4;
const MAX_SLOSH = 0.62;

const LOOP_ARROW_PAIRS = 6;
const LOOP_ARROW_COUNT = LOOP_ARROW_PAIRS * 2;
const LOOP_ARROW_SPACING = 8.5;

const _frame = createTubeFrame();
const _arrowPos = new THREE.Vector3();
const _arrowNormal = new THREE.Vector3();
const _arrowTangent = new THREE.Vector3();
const _arrowRight = new THREE.Vector3();
const _arrowAxisX = new THREE.Vector3();
const _arrowAxisZ = new THREE.Vector3();
const _arrowBasis = new THREE.Matrix4();
const _arrowQuat = new THREE.Quaternion();
const _arrowScale = new THREE.Vector3();
const _arrowMat = new THREE.Matrix4();
const _arrowColor = new THREE.Color();
const _cyanGlow = new THREE.Color(0x4ef7ff);
const _goldGlow = new THREE.Color(0xffe159);

/**
 * Crisp double-chevron arrow lying flat in XZ plane (Y=0) pointing toward +X
 * (mapped to UP the inner tube wall toward the ceiling on both left & right edges).
 */
function createChevronArrowGeometry(): THREE.BufferGeometry {
  const verts: number[] = [];
  const indices: number[] = [];

  const addChevron = (xOffset: number): void => {
    const base = verts.length / 3;
    const tipX = xOffset + 0.55;
    const midX = xOffset + 0.2;
    const tailX = xOffset - 0.15;
    const tailInnerX = xOffset - 0.5;
    const halfW = 0.56;
    const innerW = 0.3;

    // 6 vertices forming a thick V-chevron pointing toward +X
    verts.push(
      tipX, 0, 0,           // 0: outer tip
      tailX, 0, -halfW,     // 1: left outer wing
      tailInnerX, 0, -innerW, // 2: left inner wing
      midX, 0, 0,           // 3: inner notch
      tailInnerX, 0, innerW,  // 4: right inner wing
      tailX, 0, halfW       // 5: right outer wing
    );

    // Left blade + right blade
    indices.push(
      base + 0, base + 1, base + 3,
      base + 1, base + 2, base + 3,
      base + 0, base + 3, base + 5,
      base + 3, base + 4, base + 5
    );
  };

  addChevron(-0.42);
  addChevron(0.32);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

const WATER_VERTEX_SHADER = /* glsl */ `
  attribute vec3 aUp;
  attribute vec3 aRight;

  uniform float uTime;
  uniform float uSloshAngle;
  uniform float uHalfArc;
  uniform float uWaterRadius;

  varying vec2 vUv;
  varying vec3 vNormalW;
  varying vec3 vWorldPos;
  varying float vRipple;

  void main() {
    vUv = uv;
    float edgeT = uv.x * 2.0 - 1.0; // -1..+1 across water arc
    float theta = edgeT * uHalfArc + uSloshAngle;

    vec3 radial = -cos(theta) * aUp + sin(theta) * aRight;
    vec3 inwardNormal = -radial;

    // Lightweight animated flowing surface wave
    float wave1 = sin(uv.y * 0.55 - uTime * 9.5 + edgeT * 4.2) * 0.05;
    float wave2 = cos(uv.y * 1.15 - uTime * 13.0 - edgeT * 6.5) * 0.025;
    float ripple = wave1 + wave2;
    vRipple = ripple;

    vec3 worldPos = position + radial * (uWaterRadius - ripple);
    vWorldPos = worldPos;
    vNormalW = normalize(inwardNormal + aRight * (wave2 * 2.2));

    gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
  }
`;

const WATER_FRAGMENT_SHADER = /* glsl */ `
  uniform float uTime;

  varying vec2 vUv;
  varying vec3 vNormalW;
  varying vec3 vWorldPos;
  varying float vRipple;

  void main() {
    vec3 V = normalize(cameraPosition - vWorldPos);
    vec3 N = normalize(vNormalW);

    // Flowing caustic/ripple stripes
    float flow1 = sin(vUv.y * 1.35 - uTime * 16.0 + sin(vUv.x * 14.0) * 0.9);
    float flow2 = cos(vUv.y * 2.4 - uTime * 22.0 - vUv.x * 18.0);
    float pattern = 0.5 + 0.25 * flow1 + 0.25 * flow2;

    // Deep aqua center to vibrant turquoise shallows
    float edgeDist = abs(vUv.x * 2.0 - 1.0);
    vec3 deepColor = vec3(0.02, 0.34, 0.58);
    vec3 shallowColor = vec3(0.08, 0.78, 0.92);
    vec3 baseColor = mix(deepColor, shallowColor, smoothstep(0.1, 0.9, edgeDist));

    // Specular / Fresnel highlight
    float fresnel = pow(1.0 - max(dot(N, V), 0.0), 2.4);
    vec3 color = baseColor + vec3(0.22, 0.72, 0.85) * (pattern * 0.28 + fresnel * 0.58);

    // Animated white foam along both edges + crest streaks
    float foamNoise = sin(vUv.y * 3.1 - uTime * 19.0) * 0.08 + cos(vUv.y * 5.7 - uTime * 24.0) * 0.05;
    float edgeFoam = smoothstep(0.76, 0.97, edgeDist + foamNoise);
    float crestFoam = smoothstep(0.86, 0.99, pattern + vRipple * 3.0) * 0.38;
    float foam = clamp(edgeFoam + crestFoam, 0.0, 1.0);

    color = mix(color, vec3(0.92, 0.98, 1.0), foam);

    // Match scene exponential fog so the far water horizon fades seamlessly into the tube
    float dist = length(cameraPosition - vWorldPos);
    float fogFactor = 1.0 - exp(-pow(dist * 0.0066, 2.0));
    color = mix(color, vec3(0.016, 0.082, 0.141), clamp(fogFactor, 0.0, 1.0));

    // Soft feathered alpha at extreme edges and far horizon
    float alpha = mix(0.68, 0.92, foam) * (1.0 - smoothstep(0.95, 1.0, edgeDist) * 0.5) * (1.0 - fogFactor * 0.85);
    gl_FragColor = vec4(color, alpha);
  }
`;

interface WaterChunk {
  chunkIndex: number;
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
}

export class WaterSystem {
  public readonly group = new THREE.Group();
  public sloshAngle = 0;

  private sloshVel = 0;
  private cueTime = 0;
  private readonly chunks: WaterChunk[] = [];
  private readonly material: THREE.ShaderMaterial;
  private readonly loopArrowsMesh: THREE.InstancedMesh;
  private readonly loopArrowsMat: THREE.MeshBasicMaterial;

  constructor(tube: EndlessTube) {
    this.material = new THREE.ShaderMaterial({
      vertexShader: WATER_VERTEX_SHADER,
      fragmentShader: WATER_FRAGMENT_SHADER,
      uniforms: {
        uTime: { value: 0 },
        uSloshAngle: { value: 0 },
        uHalfArc: { value: WATER_HALF_ARC },
        uWaterRadius: { value: WATER_RADIUS },
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });

    for (let c = 0; c < CHUNK_COUNT; c++) {
      const geometry = this.allocateChunkGeometry();
      const mesh = new THREE.Mesh(geometry, this.material);
      mesh.frustumCulled = false;
      mesh.renderOrder = 2;
      this.group.add(mesh);
      this.chunks.push({ chunkIndex: c, mesh, geometry });
    }

    // Flashing 3D chevron arrows along both water edges signaling LOOP READY
    const arrowGeo = createChevronArrowGeometry();
    this.loopArrowsMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.loopArrowsMesh = new THREE.InstancedMesh(
      arrowGeo,
      this.loopArrowsMat,
      LOOP_ARROW_COUNT
    );
    this.loopArrowsMesh.frustumCulled = false;
    this.loopArrowsMesh.visible = false;
    this.loopArrowsMesh.renderOrder = 4;
    for (let i = 0; i < LOOP_ARROW_COUNT; i++) {
      this.loopArrowsMesh.setColorAt(i, _cyanGlow);
    }
    this.group.add(this.loopArrowsMesh);

    this.reset(tube);
  }

  public get loopArrowsVisible(): boolean {
    return this.loopArrowsMesh.visible;
  }

  private allocateChunkGeometry(): THREE.BufferGeometry {
    const vertCount = (CHUNK_RINGS + 1) * (WATER_ARC_SEGMENTS + 1);
    const centers = new Float32Array(vertCount * 3);
    const ups = new Float32Array(vertCount * 3);
    const rights = new Float32Array(vertCount * 3);
    const uvs = new Float32Array(vertCount * 2);

    const quadCount = CHUNK_RINGS * WATER_ARC_SEGMENTS;
    const indices = new Uint16Array(quadCount * 6);
    const stride = WATER_ARC_SEGMENTS + 1;
    let ptr = 0;
    for (let r = 0; r < CHUNK_RINGS; r++) {
      for (let seg = 0; seg < WATER_ARC_SEGMENTS; seg++) {
        const a = r * stride + seg;
        const b = a + 1;
        const c = a + stride;
        const d = c + 1;
        indices[ptr++] = a;
        indices[ptr++] = b;
        indices[ptr++] = c;
        indices[ptr++] = b;
        indices[ptr++] = d;
        indices[ptr++] = c;
      }
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(centers, 3));
    geometry.setAttribute('aUp', new THREE.BufferAttribute(ups, 3));
    geometry.setAttribute('aRight', new THREE.BufferAttribute(rights, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
    return geometry;
  }

  public reset(tube: EndlessTube): void {
    this.sloshAngle = 0;
    this.sloshVel = 0;
    this.cueTime = 0;
    this.loopArrowsMesh.visible = false;
    this.material.uniforms.uSloshAngle.value = 0;
    const chunks = tube.getActiveChunksInfo();
    for (const ch of chunks) {
      this.populateChunk(ch.chunkIndex, ch.sStart, tube);
    }
  }

  public populateChunk(chunkIndex: number, sStart: number, tube: EndlessTube): void {
    const ch = this.chunks[chunkIndex];
    if (!ch) return;

    const posAttr = ch.geometry.getAttribute('position') as THREE.BufferAttribute;
    const upAttr = ch.geometry.getAttribute('aUp') as THREE.BufferAttribute;
    const rightAttr = ch.geometry.getAttribute('aRight') as THREE.BufferAttribute;
    const uvAttr = ch.geometry.getAttribute('uv') as THREE.BufferAttribute;

    const posArr = posAttr.array as Float32Array;
    const upArr = upAttr.array as Float32Array;
    const rightArr = rightAttr.array as Float32Array;
    const uvArr = uvAttr.array as Float32Array;

    let vPtr = 0;
    let uvPtr = 0;
    for (let r = 0; r <= CHUNK_RINGS; r++) {
      const s = sStart + r * RING_SPACING;
      tube.sampleFrame(s, _frame);
      for (let seg = 0; seg <= WATER_ARC_SEGMENTS; seg++) {
        posArr[vPtr] = _frame.position.x;
        posArr[vPtr + 1] = _frame.position.y;
        posArr[vPtr + 2] = _frame.position.z;

        upArr[vPtr] = _frame.up.x;
        upArr[vPtr + 1] = _frame.up.y;
        upArr[vPtr + 2] = _frame.up.z;

        rightArr[vPtr] = _frame.right.x;
        rightArr[vPtr + 1] = _frame.right.y;
        rightArr[vPtr + 2] = _frame.right.z;
        vPtr += 3;

        uvArr[uvPtr++] = seg / WATER_ARC_SEGMENTS;
        uvArr[uvPtr++] = s;
      }
    }

    posAttr.needsUpdate = true;
    upAttr.needsUpdate = true;
    rightAttr.needsUpdate = true;
    uvAttr.needsUpdate = true;
  }

  public update(dt: number, lateralCurvature: number): void {
    // Independent river physics: water banks naturally up the outside of curves
    // from centrifugal force and flows at a steady pace independent of player steering
    const targetSlosh = THREE.MathUtils.clamp(
      -lateralCurvature * 14.0,
      -MAX_SLOSH,
      MAX_SLOSH
    );

    const accel = (targetSlosh - this.sloshAngle) * SLOSH_STIFFNESS - this.sloshVel * SLOSH_DAMPING;
    this.sloshVel += accel * dt;
    this.sloshAngle = THREE.MathUtils.clamp(
      this.sloshAngle + this.sloshVel * dt,
      -MAX_SLOSH,
      MAX_SLOSH
    );

    this.material.uniforms.uSloshAngle.value = this.sloshAngle;
    this.material.uniforms.uTime.value += dt * 1.45;
  }

  /**
   * Animates flashing 3D chevron arrows along both edges of the water arc when
   * the player is fast enough and off cooldown to pull off a 360° loop.
   */
  public updateLoopCues(
    dt: number,
    playerT: number,
    canLoop: boolean,
    tube: EndlessTube
  ): void {
    if (!canLoop) {
      this.loopArrowsMesh.visible = false;
      return;
    }

    this.cueTime += dt;
    this.loopArrowsMesh.visible = true;

    // Pulse overall brightness with a crisp arcade flash cadence
    const masterPulse = 0.65 + 0.35 * Math.sin(this.cueTime * 11.0);
    this.loopArrowsMat.opacity = masterPulse;

    const baseS = Math.floor(playerT / LOOP_ARROW_SPACING) * LOOP_ARROW_SPACING + 9.0;
    let idx = 0;

    for (let i = 0; i < LOOP_ARROW_PAIRS; i++) {
      const s = baseS + i * LOOP_ARROW_SPACING;
      const wave = 0.5 + 0.5 * Math.sin(this.cueTime * 10.5 - i * 1.15);
      const scale = 0.88 + wave * 0.36;
      _arrowColor.lerpColors(_cyanGlow, _goldGlow, wave);

      for (let side = -1; side <= 1; side += 2) {
        const edgeAngle = side * (WATER_HALF_ARC + 0.08) + this.sloshAngle;
        tube.getWallTransform(
          s,
          edgeAngle,
          0.19,
          _arrowPos,
          _arrowNormal,
          _arrowTangent,
          _arrowRight
        );

        // +X of chevron points UP the tube wall toward the ceiling on both sides
        if (side > 0) {
          _arrowAxisX.copy(_arrowRight);
          _arrowAxisZ.copy(_arrowTangent).negate();
        } else {
          _arrowAxisX.copy(_arrowRight).negate();
          _arrowAxisZ.copy(_arrowTangent);
        }

        _arrowBasis.makeBasis(_arrowAxisX, _arrowNormal, _arrowAxisZ);
        _arrowQuat.setFromRotationMatrix(_arrowBasis);
        _arrowScale.set(scale, 1, scale);
        _arrowMat.compose(_arrowPos, _arrowQuat, _arrowScale);

        this.loopArrowsMesh.setMatrixAt(idx, _arrowMat);
        this.loopArrowsMesh.setColorAt(idx, _arrowColor);
        idx++;
      }
    }

    this.loopArrowsMesh.instanceMatrix.needsUpdate = true;
    if (this.loopArrowsMesh.instanceColor) {
      this.loopArrowsMesh.instanceColor.needsUpdate = true;
    }
  }
}
