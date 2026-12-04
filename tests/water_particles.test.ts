import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { EndlessTube } from '../src/tube';
import { WaterSystem } from '../src/water';
import { SplashParticles } from '../src/particles';

describe('WaterSystem', () => {
  it('sloshes only from tube curvature and stays independent of player steering', () => {
    const tube = new EndlessTube();
    const water = new WaterSystem(tube);

    expect(water.sloshAngle).toBe(0);

    // Straight tube (curvature = 0): water should stay centered regardless of time/speed
    for (let i = 0; i < 30; i++) {
      water.update(1 / 60, 0);
    }
    expect(Math.abs(water.sloshAngle)).toBeLessThan(0.01);

    // Curved tube: water banks naturally due to tube lateral curvature
    for (let i = 0; i < 40; i++) {
      water.update(1 / 60, 0.03);
    }
    expect(Math.abs(water.sloshAngle)).toBeGreaterThan(0.08);

    // Return to straight tube: spring-damper settles toward 0
    for (let i = 0; i < 180; i++) {
      water.update(1 / 60, 0);
    }
    expect(Math.abs(water.sloshAngle)).toBeLessThan(0.03);
  });

  it('shows flashing 3D side-edge arrows only when loop is ready', () => {
    const tube = new EndlessTube();
    const water = new WaterSystem(tube);

    expect(water.loopArrowsVisible).toBe(false);

    water.updateLoopCues(1 / 60, 180, true, tube);
    expect(water.loopArrowsVisible).toBe(true);

    water.updateLoopCues(1 / 60, 185, false, tube);
    expect(water.loopArrowsVisible).toBe(false);
  });
});

describe('SplashParticles', () => {
  it('emits into fixed pool and expires droplets cleanly', () => {
    const particles = new SplashParticles();
    const pos = new THREE.Vector3(0, 0, 0);
    const normal = new THREE.Vector3(0, 1, 0);
    const tangent = new THREE.Vector3(0, 0, -1);

    particles.emitBurst(pos, normal, tangent, 25, 1.0);
    expect(particles.activeCount).toBe(25);

    // Advance past max lifetime
    for (let i = 0; i < 90; i++) {
      particles.update(1 / 60);
    }
    expect(particles.activeCount).toBe(0);
  });
});
