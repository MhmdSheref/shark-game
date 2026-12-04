import { describe, it, expect } from 'vitest';
import { EndlessTube } from '../src/tube';
import { PlayerController, PLAYER_MAX_ANGLE } from '../src/player';
import { DenticleManager } from '../src/denticles';

describe('DenticleManager', () => {
  it('ramps and launches the player on a forward denticle', () => {
    const tube = new EndlessTube();
    const denticles = new DenticleManager(tube);
    const player = new PlayerController();
    player.reset(tube);

    const fwd = denticles.findFirstByKind('forward');
    expect(fwd).toBeDefined();

    // Place player squarely on the forward denticle at low height
    player.t = fwd!.s;
    player.angle = fwd!.angle;
    player.height = 0.05;
    player.verticalVel = 0;

    const result = denticles.checkCollisions(player);
    expect(result.crashed).toBe(false);
    expect(result.launched).toBe(true);
    expect(player.verticalVel).toBeGreaterThan(8);
    expect(player.height).toBeGreaterThan(0.1);
  });

  it('triggers crash on a backward denticle when low, and clears it when jumping over', () => {
    const tube = new EndlessTube();
    const denticles = new DenticleManager(tube);
    const player = new PlayerController();
    player.reset(tube);

    const bwd = denticles.findFirstByKind('backward');
    expect(bwd).toBeDefined();

    // High jump clears the backward denticle safely
    player.t = bwd!.s;
    player.angle = bwd!.angle;
    player.height = bwd!.height + 0.5;
    const clearResult = denticles.checkCollisions(player);
    expect(clearResult.crashed).toBe(false);

    // Low height hits the backward denticle and triggers crash
    player.height = bwd!.height * 0.4;
    const hitResult = denticles.checkCollisions(player);
    expect(hitResult.crashed).toBe(true);

    // After completing a full 360-degree loop (angle shifted by +2*PI), collision still works cleanly
    player.angle = bwd!.angle + Math.PI * 2;
    player.prevT = player.t;
    player.prevAngle = player.angle;
    const wrappedHitResult = denticles.checkCollisions(player);
    expect(wrappedHitResult.crashed).toBe(true);

    // Swept collision prevents tunneling when whipping across a denticle in a fast loop frame
    player.prevT = bwd!.s - 1.2;
    player.t = bwd!.s + 1.2;
    player.prevAngle = bwd!.angle - 0.55;
    player.angle = bwd!.angle + 0.55;
    player.prevHeight = 0;
    player.height = 0;
    const sweptHitResult = denticles.checkCollisions(player);
    expect(sweptHitResult.crashed).toBe(true);
  });

  it('keeps denticle density moderate and covers outer side walls so side-riding is not safe', () => {
    const tube = new EndlessTube();
    tube.reset(100);
    const denticles = new DenticleManager(tube);
    denticles.reset(tube, 1337);

    // Populate a large stretch to inspect distribution
    const allBackwardAngles: number[] = [];
    let totalActive = 0;
    for (let c = 0; c < 10; c++) {
      denticles.populateChunk(c, c * 24, (c + 1) * 24, tube);
    }
    for (const d of denticles.getActiveDenticles()) {
      totalActive++;
      if (d.kind === 'backward') {
        allBackwardAngles.push(d.angle);
      }
    }

    // Decreased frequency: fewer than 26 total denticles across 240m (~10 chunks)
    expect(totalActive).toBeLessThanOrEqual(26);
    expect(totalActive).toBeGreaterThanOrEqual(8);

    // Side-wall coverage: backward denticles reach high up both side walls (near PLAYER_MAX_ANGLE)
    const maxAbsAngle = Math.max(...allBackwardAngles.map((a) => Math.abs(a)));
    expect(maxAbsAngle).toBeGreaterThan(PLAYER_MAX_ANGLE - 0.3);
  });

  it('decreases spatial denticle density as player speed increases', () => {
    const tube = new EndlessTube();
    const denticles = new DenticleManager(tube);

    // Sample 40 chunks at low speed (s = 24..984 -> wait: 24..264m is ~25-32 m/s)
    let slowCount = 0;
    for (let rep = 0; rep < 4; rep++) {
      for (let c = 0; c < 10; c++) {
        denticles.populateChunk(c, 24 + c * 24, 24 + (c + 1) * 24, tube);
      }
      slowCount += denticles.getActiveDenticles().length;
    }

    // Sample 40 chunks at high speed (s = 650..890m -> max speed 44 m/s)
    let fastCount = 0;
    for (let rep = 0; rep < 4; rep++) {
      for (let c = 0; c < 10; c++) {
        denticles.populateChunk(c, 650 + c * 24, 650 + (c + 1) * 24, tube);
      }
      fastCount += denticles.getActiveDenticles().length;
    }

    // Faster segments must be strictly less dense spatially than slower segments
    expect(fastCount).toBeLessThan(slowCount * 0.78);
    expect(fastCount).toBeGreaterThan(10);
  });

  it('uses a fixed instanced pool across chunk recycling', () => {
    const tube = new EndlessTube();
    const denticles = new DenticleManager(tube);
    const initialCount = denticles.maxInstances;

    denticles.populateChunk(0, 240, 264, tube);
    expect(denticles.maxInstances).toBe(initialCount);
  });
});
