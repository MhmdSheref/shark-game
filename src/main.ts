import './style.css';
import * as THREE from 'three';
import { EndlessTube, createTubeFrame, TUBE_RADIUS } from './tube';
import { PlayerController } from './player';
import { DenticleManager } from './denticles';
import { CoinManager } from './coins';
import { Controls } from './controls';
import { HUD } from './hud';
import { initRapier, RagdollSystem } from './ragdoll';
import { WaterSystem } from './water';
import { SplashParticles } from './particles';
import { ProceduralAudio } from './audio';

type GameState = 'PLAYING' | 'CRASHED';

const CRASH_CAMERA_DURATION = 2.5; // seconds tracking ragdoll before showing Restart
const LOOP_BASE_POINTS = 350;
const LOOP_STREAK_STEP = 150; // +350, +500, +650, ... for consecutive loops in a run

// Module-level scratch objects (zero per-frame allocations)
const _frame = createTubeFrame();
const _camTargetPos = new THREE.Vector3();
const _camLookAt = new THREE.Vector3();
const _camCurrentLook = new THREE.Vector3();
const _camUp = new THREE.Vector3(0, 1, 0);
const _targetCamUp = new THREE.Vector3(0, 1, 0);
const _rollQuat = new THREE.Quaternion();
const _wallRight = new THREE.Vector3();
const _ragdollTorso = new THREE.Vector3();
const _shakeOffset = new THREE.Vector3();
const _ringBasis = new THREE.Matrix4();
const _rimNormalColor = new THREE.Color(0x32f0e4);
const _rimLoopColor = new THREE.Color(0xffdc52);

function getBaseFovForViewport(): number {
  const aspect = window.innerWidth / Math.max(1, window.innerHeight);
  // Narrower vertical FOV on portrait mobile avoids tunnel fisheye and makes
  // upcoming denticles & coins noticeably larger and easier to read ahead
  if (aspect < 1.0) {
    const t = THREE.MathUtils.clamp((aspect - 0.45) / 0.55, 0, 1);
    return THREE.MathUtils.lerp(55, 62, t);
  }
  return 62;
}

async function bootstrap(): Promise<void> {
  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
  const hudRoot = document.getElementById('hud-root') as HTMLElement;

  // 1. Renderer (mobile-first pixel ratio cap)
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.15;

  // 2. Scene & Lighting
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x041524);
  scene.fog = new THREE.FogExp2(0x041524, 0.0066);

  const camera = new THREE.PerspectiveCamera(
    getBaseFovForViewport(),
    window.innerWidth / window.innerHeight,
    0.15,
    240
  );

  const hemiLight = new THREE.HemisphereLight(0x88e8ff, 0x07263f, 1.35);
  scene.add(hemiLight);

  const dirLight = new THREE.DirectionalLight(0xe4faff, 1.35);
  dirLight.position.set(18, 32, 14);
  scene.add(dirLight);

  const rimLight = new THREE.PointLight(0x32f0e4, 18, 30, 1.6);
  scene.add(rimLight);

  // 3. Game Systems
  let denticles!: DenticleManager;
  let coins!: CoinManager;
  let water!: WaterSystem;

  const tube = new EndlessTube((chunkIndex, sStart, sEnd) => {
    if (denticles) denticles.populateChunk(chunkIndex, sStart, sEnd, tube);
    if (coins && denticles) coins.populateChunk(chunkIndex, sStart, sEnd, tube, denticles);
    if (water) water.populateChunk(chunkIndex, sStart, tube);
  });
  scene.add(tube.group);

  water = new WaterSystem(tube);
  scene.add(water.group);

  denticles = new DenticleManager(tube);
  scene.add(denticles.group);

  coins = new CoinManager(tube, denticles);
  scene.add(coins.mesh);

  const player = new PlayerController();
  player.reset(tube);
  scene.add(player.mesh);
  scene.add(player.shadowGroup);

  const particles = new SplashParticles();
  scene.add(particles.mesh);

  // Pre-allocated 3D energy shockwave ring for 360° loop completion celebration
  const shockwaveGeo = new THREE.TorusGeometry(1.0, 0.08, 10, 32);
  const shockwaveMat = new THREE.MeshBasicMaterial({
    color: 0xffdf59,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const shockwaveRing = new THREE.Mesh(shockwaveGeo, shockwaveMat);
  shockwaveRing.visible = false;
  shockwaveRing.renderOrder = 5;
  scene.add(shockwaveRing);

  const ragdoll = new RagdollSystem();
  scene.add(ragdoll.group);

  const audio = new ProceduralAudio();
  let controls!: Controls;

  // 4. Initialize Rapier WASM + load adapted real shark denticle STL before starting loop
  const denticleUrl = `${import.meta.env.BASE_URL}models/denticle.stl`;
  await Promise.all([
    initRapier(),
    denticles.loadRealDenticleModel(denticleUrl),
  ]);

  // 5. State Machine
  let state: GameState = 'PLAYING';
  let crashElapsed = 0;
  let restartShown = false;
  let shakeIntensity = 0;
  let landingRecoil = 0;
  let jumpFovBoost = 0;
  let loopGlowTimer = 0;
  let shockwaveTimer = 0;
  let sprayCooldown = 0;
  let loopTrailCooldown = 0;
  let coinsCollected = 0;
  let coinBonusScore = 0;
  let loopsCompleted = 0;
  let loopBonusScore = 0;

  const getCurrentScore = (): number =>
    Math.floor(player.t) + coinBonusScore + loopBonusScore;

  const snapCameraToPlayer = (): void => {
    tube.sampleFrame(player.t, _frame);
    _camTargetPos
      .copy(_frame.position)
      .addScaledVector(_frame.tangent, -7.8)
      .addScaledVector(_frame.up, 0.8);
    camera.position.copy(_camTargetPos);

    _camCurrentLook
      .copy(_frame.position)
      .addScaledVector(_frame.tangent, 19.0)
      .addScaledVector(_frame.up, -1.2);
    camera.up.copy(_frame.up);
    camera.lookAt(_camCurrentLook);
  };

  const restartGame = (): void => {
    audio.unlock();
    ragdoll.clear();
    tube.reset();
    denticles.reset(tube);
    coins.reset(tube, denticles);
    water.reset(tube);
    particles.clear();
    player.reset(tube);
    controls.reset();
    hud.hideRestart();

    state = 'PLAYING';
    crashElapsed = 0;
    restartShown = false;
    shakeIntensity = 0;
    landingRecoil = 0;
    jumpFovBoost = 0;
    loopGlowTimer = 0;
    shockwaveTimer = 0;
    shockwaveRing.visible = false;
    rimLight.color.copy(_rimNormalColor);
    rimLight.intensity = 18;
    coinsCollected = 0;
    coinBonusScore = 0;
    loopsCompleted = 0;
    loopBonusScore = 0;
    snapCameraToPlayer();
  };

  const hud = new HUD(hudRoot, restartGame, () => {
    audio.unlock();
    return audio.toggleMute();
  });
  controls = new Controls(canvas, hud.steerPadEl, () => {
    audio.unlock();
    hud.dismissHint();
  });
  snapCameraToPlayer();

  // 6. Resize Handler
  const handleResize = (): void => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.fov = getBaseFovForViewport();
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setSize(window.innerWidth, window.innerHeight);
  };
  window.addEventListener('resize', handleResize);

  // 7. Main Game Loop (clamped dt)
  let lastTime = performance.now();

  const triggerCrash = (): void => {
    state = 'CRASHED';
    crashElapsed = 0;
    restartShown = false;
    shakeIntensity = 0.72;

    player.setVisible(false);
    hud.setSteerPadVisible(false);
    hud.setActiveSteer(0);
    ragdoll.spawn(player, tube);
    particles.emitBurst(player.worldPos, player.inwardNormal, player.tangent, 48, 1.35);
    audio.playCrash();
  };

  const tick = (now: number): void => {
    requestAnimationFrame(tick);

    const dt = Math.min(Math.max((now - lastTime) / 1000, 0.001), 0.05);
    lastTime = now;

    if (state === 'PLAYING') {
      const steer = controls.getSteer(dt);
      hud.setActiveSteer(steer);
      const stepEvents = player.update(dt, steer, tube);
      tube.update(player.t);

      // Sample current spline frame for water slosh, particles, and camera
      tube.sampleFrame(player.t, _frame);

      // Dynamic point-of-no-return 360° loop commit, trail, & celebration feedback
      if (stepEvents.startedLoop) {
        audio.playLoopStart();
        particles.emitBurst(
          player.worldPos,
          player.inwardNormal,
          player.tangent,
          24,
          1.1,
          'loop'
        );
      }

      if (player.isLooping) {
        loopTrailCooldown -= dt;
        if (loopTrailCooldown <= 0) {
          loopTrailCooldown = 0.02;
          particles.emitLoopTrail(
            player.worldPos,
            player.inwardNormal,
            player.tangent
          );
        }
      }

      if (stepEvents.completedLoop) {
        loopsCompleted++;
        const earned = LOOP_BASE_POINTS + (loopsCompleted - 1) * LOOP_STREAK_STEP;
        loopBonusScore += earned;
        landingRecoil = 0.55;
        loopGlowTimer = 0.9;
        shockwaveTimer = 0.55;

        // Spawn expanding 3D golden-cyan shockwave ring around the tube exit
        shockwaveRing.visible = true;
        shockwaveRing.position.copy(_frame.position);
        _ringBasis.makeBasis(_frame.right, _frame.up, _frame.tangent);
        shockwaveRing.quaternion.setFromRotationMatrix(_ringBasis);
        shockwaveRing.scale.set(0.6, 0.6, 0.6);
        shockwaveMat.opacity = 0.95;

        audio.playLoopBonus(loopsCompleted);
        particles.emitBurst(
          player.worldPos,
          player.inwardNormal,
          player.tangent,
          72,
          1.45,
          'loop'
        );
        const label =
          loopsCompleted > 1
            ? `360° LOOP x${loopsCompleted} +${earned}!`
            : `360° LOOP +${earned}!`;
        hud.flashLoopCelebration(label);
      }

      // Check coin pickups (surface + jump-only aerial coins)
      const coinHit = coins.checkCollections(player);
      if (coinHit.collectedCount > 0) {
        coinsCollected += coinHit.collectedCount;
        coinBonusScore += coinHit.pointsEarned;
        const isAerial = coinHit.aerialCollected > 0;
        audio.playCoin(isAerial);
        particles.emitBurst(
          coinHit.lastCollectedPos,
          player.inwardNormal,
          player.tangent,
          14,
          0.7,
          isAerial ? 'aerial' : 'coin'
        );
        hud.popScore(true);
        hud.flashBanner(
          isAerial
            ? `AIR COIN +${coinHit.pointsEarned}!`
            : `COIN +${coinHit.pointsEarned}`
        );
      }

      // Check denticle interactions
      const col = denticles.checkCollisions(player);
      if (col.crashed) {
        triggerCrash();
      } else {
        if (col.launched) {
          jumpFovBoost = 4.5;
          particles.emitBurst(
            player.worldPos,
            player.inwardNormal,
            player.tangent,
            34,
            1.15
          );
          audio.playJump();
          hud.flashAirLaunch();
        }

        if (stepEvents.justLanded) {
          landingRecoil = THREE.MathUtils.clamp(
            stepEvents.landingImpactSpeed / 14.0,
            0.25,
            0.75
          );
          particles.emitBurst(
            player.worldPos,
            player.inwardNormal,
            player.tangent,
            28,
            1.0
          );
          audio.playLanding(stepEvents.landingImpactSpeed);
        }

        // Decay transient dynamic camera effects
        jumpFovBoost = Math.max(0, jumpFovBoost - dt * 6.5);
        landingRecoil = Math.max(0, landingRecoil - dt * 3.8);

        // Continuous carving spray when leaning hard on the wet wall
        sprayCooldown -= dt;
        if (stepEvents.carvingIntensity > 0.28 && sprayCooldown <= 0) {
          sprayCooldown = 0.032;
          _wallRight.crossVectors(player.tangent, player.inwardNormal).normalize();
          particles.emitCarveSpray(
            player.worldPos,
            player.inwardNormal,
            player.tangent,
            _wallRight,
            player.angularVel,
            stepEvents.carvingIntensity
          );
        }

        // Mobile-optimized tighter FOV: clearer look-ahead without tunnel fisheye
        const loopFovBoost = player.isLooping
          ? Math.sin(player.loopProgress * Math.PI) * 7.5
          : 0;
        const speedFov =
          getBaseFovForViewport() +
          THREE.MathUtils.clamp((player.speed - 24) * 0.28, 0, 6.5) +
          jumpFovBoost +
          loopFovBoost;
        if (Math.abs(camera.fov - speedFov) > 0.05) {
          camera.fov = THREE.MathUtils.lerp(camera.fov, speedFov, 1 - Math.exp(-8 * dt));
          camera.updateProjectionMatrix();
        }

        const camFollowLerp = 1 - Math.exp(-6.0 * dt);
        const lateralFollow = Math.sin(player.angle) * (TUBE_RADIUS * 0.18);
        // Slightly higher over-the-surfer eyeline looking further down the curving tube
        // so upcoming denticles & coins are clearly visible ahead on mobile screens
        const jumpCameraDip = player.grounded ? 0 : -Math.min(0.45, player.height * 0.12);
        const verticalFollow =
          -Math.cos(player.angle) * (TUBE_RADIUS * 0.14) +
          player.height * 0.22 +
          jumpCameraDip -
          landingRecoil * 0.34;
        const clampedCamUp = THREE.MathUtils.clamp(verticalFollow + 1.5, -1.6, 2.25);

        _camTargetPos
          .copy(_frame.position)
          .addScaledVector(_frame.tangent, player.isLooping ? -8.5 : -7.8)
          .addScaledVector(_frame.right, lateralFollow)
          .addScaledVector(_frame.up, clampedCamUp);

        camera.position.lerp(_camTargetPos, camFollowLerp);

        _camLookAt
          .copy(_frame.position)
          .addScaledVector(_frame.tangent, 19.0)
          .addScaledVector(_frame.right, lateralFollow * 0.42)
          .addScaledVector(
            _frame.up,
            verticalFollow * 0.35 + (player.grounded ? -0.95 : player.height * 0.14 - 0.35)
          );

        _camCurrentLook.lerp(_camLookAt, camFollowLerp);

        // Keep horizon rock-steady during normal steering (no wobble/shake);
        // apply smooth cinematic G-force roll ONLY during an actual 360° loop
        const camRoll = player.isLooping
          ? -player.loopDir * Math.sin(player.loopProgress * Math.PI) * 0.42
          : 0;
        _rollQuat.setFromAxisAngle(_frame.tangent, camRoll);
        _targetCamUp.copy(_frame.up).applyQuaternion(_rollQuat).normalize();
        _camUp.lerp(_targetCamUp, 1 - Math.exp(-6.5 * dt)).normalize();

        camera.up.copy(_camUp);
        camera.lookAt(_camCurrentLook);

        rimLight.position
          .copy(player.worldPos)
          .addScaledVector(player.inwardNormal, 2.2)
          .addScaledVector(player.tangent, 3.0);

        // Animate dynamic loop rim-light surge & expanding shockwave halo
        if (loopGlowTimer > 0) {
          loopGlowTimer = Math.max(0, loopGlowTimer - dt);
          const gFrac = loopGlowTimer / 0.9;
          rimLight.color.lerpColors(_rimNormalColor, _rimLoopColor, gFrac);
          rimLight.intensity = 18 + gFrac * 44;
        } else if (player.isLooping) {
          rimLight.color.copy(_rimNormalColor);
          rimLight.intensity = 18 + Math.sin(player.loopProgress * Math.PI) * 32;
        } else {
          rimLight.color.copy(_rimNormalColor);
          rimLight.intensity = 18;
        }

        if (shockwaveTimer > 0) {
          shockwaveTimer = Math.max(0, shockwaveTimer - dt);
          const sProg = 1.0 - shockwaveTimer / 0.55;
          const ringRadius = 0.8 + sProg * (TUBE_RADIUS * 1.05);
          shockwaveRing.scale.set(ringRadius, ringRadius, 1.0);
          shockwaveRing.position.addScaledVector(_frame.tangent, player.speed * dt * 0.55);
          shockwaveMat.opacity = (1.0 - sProg) * 0.9;
          if (shockwaveTimer <= 0) {
            shockwaveRing.visible = false;
          }
        }

        water.update(dt, _frame.lateralCurvature);
        water.updateLoopCues(dt, player.t, player.canLoop, tube);
        audio.update(player.speed, player.angularVel, player.grounded, true);
        hud.update(
          player.t,
          player.speed,
          getCurrentScore(),
          coinsCollected,
          player.canLoop,
          dt
        );
      }
    } else {
      // CRASHED state: simulate Rapier ragdoll & track torso for 2.5s
      crashElapsed += dt;
      ragdoll.update(dt);
      water.update(dt, _frame.lateralCurvature);
      water.updateLoopCues(dt, player.t, false, tube);
      audio.update(0, 0, false, false);

      if (ragdoll.getTorsoPosition(_ragdollTorso)) {
        const trackLerp = 1 - Math.exp(-5.0 * dt);
        _camTargetPos
          .copy(_ragdollTorso)
          .addScaledVector(_frame.tangent, -6.4)
          .addScaledVector(_frame.up, 1.9);

        camera.position.lerp(_camTargetPos, trackLerp);
        _camCurrentLook.lerp(_ragdollTorso, 1 - Math.exp(-9.0 * dt));

        // Impact camera shake decay
        if (shakeIntensity > 0.005) {
          shakeIntensity *= Math.exp(-4.2 * dt);
          _shakeOffset.set(
            (Math.random() - 0.5) * shakeIntensity,
            (Math.random() - 0.5) * shakeIntensity,
            (Math.random() - 0.5) * shakeIntensity
          );
          camera.position.add(_shakeOffset);
        }

        camera.lookAt(_camCurrentLook);
        rimLight.position.copy(_ragdollTorso).addScaledVector(_frame.up, 2.5);
      }

      if (!restartShown && crashElapsed >= CRASH_CAMERA_DURATION) {
        restartShown = true;
        hud.showRestart(
          player.t,
          coinsCollected,
          coinBonusScore,
          loopsCompleted,
          getCurrentScore()
        );
      }
    }

    coins.update(dt);
    particles.update(dt);
    renderer.render(scene, camera);
  };

  requestAnimationFrame(tick);
}

void bootstrap();
