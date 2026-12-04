import * as THREE from 'three';

const MAX_PARTICLES = 280;
const GRAVITY = 24.0;

const _mat = new THREE.Matrix4();
const _pos = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _scale = new THREE.Vector3();
const _hiddenMat = new THREE.Matrix4().makeScale(0, 0, 0);
const _defaultColor = new THREE.Color(0xdffbff);
const _loopCyan = new THREE.Color(0x4ef7ff);
const _loopGold = new THREE.Color(0xffdc52);
const _coinGold = new THREE.Color(0xffd23f);

export class SplashParticles {
  public readonly mesh: THREE.InstancedMesh;

  private readonly px = new Float32Array(MAX_PARTICLES);
  private readonly py = new Float32Array(MAX_PARTICLES);
  private readonly pz = new Float32Array(MAX_PARTICLES);
  private readonly vx = new Float32Array(MAX_PARTICLES);
  private readonly vy = new Float32Array(MAX_PARTICLES);
  private readonly vz = new Float32Array(MAX_PARTICLES);
  private readonly life = new Float32Array(MAX_PARTICLES);
  private readonly maxLife = new Float32Array(MAX_PARTICLES);
  private readonly baseScale = new Float32Array(MAX_PARTICLES);

  private cursor = 0;
  private _activeCount = 0;

  constructor() {
    const geo = new THREE.IcosahedronGeometry(0.11, 0);
    const mat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.9,
    });

    this.mesh = new THREE.InstancedMesh(geo, mat, MAX_PARTICLES);
    this.mesh.frustumCulled = false;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.mesh.setColorAt(i, _defaultColor);
    }
    this.clear();
  }

  public get activeCount(): number {
    return this._activeCount;
  }

  public clear(): void {
    this.life.fill(0);
    this._activeCount = 0;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      this.mesh.setMatrixAt(i, _hiddenMat);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  private spawnOne(
    x: number,
    y: number,
    z: number,
    vx: number,
    vy: number,
    vz: number,
    lifetime: number,
    scale: number,
    color: THREE.Color = _defaultColor
  ): void {
    const idx = this.cursor;
    this.cursor = (this.cursor + 1) % MAX_PARTICLES;
    if (this.life[idx] <= 0) {
      this._activeCount++;
    }
    this.px[idx] = x;
    this.py[idx] = y;
    this.pz[idx] = z;
    this.vx[idx] = vx;
    this.vy[idx] = vy;
    this.vz[idx] = vz;
    this.life[idx] = lifetime;
    this.maxLife[idx] = lifetime;
    this.baseScale[idx] = scale;
    this.mesh.setColorAt(idx, color);
    if (this.mesh.instanceColor) {
      this.mesh.instanceColor.needsUpdate = true;
    }
  }

  public emitBurst(
    origin: THREE.Vector3,
    normal: THREE.Vector3,
    tangent: THREE.Vector3,
    count: number,
    speedScale = 1.0,
    tint: 'water' | 'coin' | 'aerial' | 'loop' = 'water'
  ): void {
    for (let i = 0; i < count; i++) {
      const spreadX = (Math.random() - 0.5) * 9.5 * speedScale;
      const spreadY = (Math.random() - 0.5) * 7.5 * speedScale;
      const spreadZ = (Math.random() - 0.5) * 9.5 * speedScale;
      const upSpeed = (4.5 + Math.random() * 7.5) * speedScale;
      const fwdSpeed = (6.0 + Math.random() * 9.0) * speedScale;

      let col = _defaultColor;
      if (tint === 'coin') col = _coinGold;
      else if (tint === 'aerial') col = _loopCyan;
      else if (tint === 'loop') col = i % 2 === 0 ? _loopGold : _loopCyan;

      this.spawnOne(
        origin.x + (Math.random() - 0.5) * 0.5,
        origin.y + (Math.random() - 0.5) * 0.5,
        origin.z + (Math.random() - 0.5) * 0.5,
        normal.x * upSpeed + tangent.x * fwdSpeed + spreadX,
        normal.y * upSpeed + tangent.y * fwdSpeed + spreadY,
        normal.z * upSpeed + tangent.z * fwdSpeed + spreadZ,
        tint === 'loop' ? 0.5 + Math.random() * 0.55 : 0.35 + Math.random() * 0.45,
        tint === 'loop' ? 0.95 + Math.random() * 1.15 : 0.7 + Math.random() * 1.0,
        col
      );
    }
  }

  public emitLoopTrail(
    origin: THREE.Vector3,
    normal: THREE.Vector3,
    tangent: THREE.Vector3
  ): void {
    for (let i = 0; i < 3; i++) {
      const col = i === 0 ? _loopGold : _loopCyan;
      this.spawnOne(
        origin.x + (Math.random() - 0.5) * 0.35,
        origin.y + (Math.random() - 0.5) * 0.35,
        origin.z + (Math.random() - 0.5) * 0.35,
        normal.x * (2.5 + Math.random() * 3.5) - tangent.x * 2.0 + (Math.random() - 0.5) * 3.0,
        normal.y * (2.5 + Math.random() * 3.5) - tangent.y * 2.0 + (Math.random() - 0.5) * 3.0,
        normal.z * (2.5 + Math.random() * 3.5) - tangent.z * 2.0 + (Math.random() - 0.5) * 3.0,
        0.38 + Math.random() * 0.25,
        0.85 + Math.random() * 0.65,
        col
      );
    }
  }

  public emitCarveSpray(
    origin: THREE.Vector3,
    normal: THREE.Vector3,
    tangent: THREE.Vector3,
    wallRight: THREE.Vector3,
    angularVel: number,
    intensity: number
  ): void {
    const count = intensity > 0.65 ? 3 : 1;
    const sprayDir = angularVel >= 0 ? -1 : 1;
    for (let i = 0; i < count; i++) {
      const sideSpeed = sprayDir * (3.5 + Math.random() * 5.0) * intensity;
      const upSpeed = (2.5 + Math.random() * 4.0) * intensity;
      const fwdSpeed = 4.0 + Math.random() * 5.0;

      this.spawnOne(
        origin.x,
        origin.y,
        origin.z,
        normal.x * upSpeed + wallRight.x * sideSpeed + tangent.x * fwdSpeed,
        normal.y * upSpeed + wallRight.y * sideSpeed + tangent.y * fwdSpeed,
        normal.z * upSpeed + wallRight.z * sideSpeed + tangent.z * fwdSpeed,
        0.22 + Math.random() * 0.28,
        0.55 + Math.random() * 0.6
      );
    }
  }

  public update(dt: number): void {
    if (this._activeCount === 0) return;

    let alive = 0;
    for (let i = 0; i < MAX_PARTICLES; i++) {
      const rem = this.life[i];
      if (rem <= 0) continue;

      const nextLife = rem - dt;
      if (nextLife <= 0) {
        this.life[i] = 0;
        this.mesh.setMatrixAt(i, _hiddenMat);
        continue;
      }

      this.life[i] = nextLife;
      alive++;

      this.vy[i] -= GRAVITY * dt;
      this.px[i] += this.vx[i] * dt;
      this.py[i] += this.vy[i] * dt;
      this.pz[i] += this.vz[i] * dt;

      const s = this.baseScale[i] * (nextLife / this.maxLife[i]);
      _pos.set(this.px[i], this.py[i], this.pz[i]);
      _scale.set(s, s, s);
      _mat.compose(_pos, _quat, _scale);
      this.mesh.setMatrixAt(i, _mat);
    }

    this._activeCount = alive;
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}
