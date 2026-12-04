import { describe, it, expect } from 'vitest';
import { EndlessTube } from '../src/tube';
import { PlayerController } from '../src/player';
import { DenticleManager } from '../src/denticles';
import { CoinManager } from '../src/coins';

describe('CoinManager', () => {
  it('spawns restrained coin density with both surface and jump-only aerial coins in a fixed pool', () => {
    const tube = new EndlessTube();
    tube.reset(100);
    const denticles = new DenticleManager(tube);
    denticles.reset(tube, 1337);
    const coins = new CoinManager(tube, denticles);
    coins.reset(tube, denticles, 4242);

    const surface = coins.findFirstByKind('surface');
    const aerial = coins.findFirstByKind('aerial');
    expect(surface).toBeDefined();
    expect(aerial).toBeDefined();
    expect(surface!.height).toBeLessThan(1.0);
    expect(aerial!.height).toBeGreaterThanOrEqual(1.8);

    // Restrained density: <= 25 total coins across 10 chunks (240 m)
    const activeCount = coins.getActiveCoins().length;
    expect(activeCount).toBeLessThanOrEqual(25);
    expect(activeCount).toBeGreaterThanOrEqual(8);

    const maxPool = coins.maxInstances;
    coins.populateChunk(0, 240, 264, tube, denticles);
    expect(coins.maxInstances).toBe(maxPool);
  });

  it('collects surface coins on the wall and requires jumping to collect aerial coins', () => {
    const tube = new EndlessTube();
    tube.reset(100);
    const denticles = new DenticleManager(tube);
    denticles.reset(tube, 1337);
    const coins = new CoinManager(tube, denticles);
    coins.reset(tube, denticles, 4242);
    const player = new PlayerController();
    player.reset(tube);

    const surface = coins.findFirstByKind('surface')!;
    player.t = surface.s;
    player.angle = surface.angle;
    player.height = 0;

    const surfaceHit = coins.checkCollections(player);
    expect(surfaceHit.collectedCount).toBeGreaterThanOrEqual(1);
    expect(surfaceHit.pointsEarned).toBeGreaterThan(0);

    // Aerial coin cannot be collected while grounded on the wall
    const aerial = coins.findFirstByKind('aerial')!;
    player.t = aerial.s;
    player.angle = aerial.angle;
    player.height = 0;
    const groundedMiss = coins.checkCollections(player);
    expect(groundedMiss.collectedCount).toBe(0);

    // Jumping up to the aerial coin height collects it for higher points
    player.height = aerial.height - 0.55;
    const airHit = coins.checkCollections(player);
    expect(airHit.collectedCount).toBeGreaterThanOrEqual(1);
    expect(airHit.aerialCollected).toBeGreaterThanOrEqual(1);
    expect(airHit.pointsEarned).toBeGreaterThanOrEqual(50);
  });

  it('has a forgiving aerial coin hitbox when slightly off-angle or off-height in mid-air', () => {
    const tube = new EndlessTube();
    tube.reset(100);
    const denticles = new DenticleManager(tube);
    denticles.reset(tube, 1337);
    const coins = new CoinManager(tube, denticles);
    coins.reset(tube, denticles, 4242);
    const player = new PlayerController();
    player.reset(tube);

    const aerial = coins.findFirstByKind('aerial')!;
    // Offset laterally by 0.34 rad and vertically by 1.1 m (would have missed old 0.26 / 0.9 hitbox)
    player.t = aerial.s - 2.1;
    player.angle = aerial.angle + 0.34;
    player.height = aerial.height - 0.55 - 1.1;

    const hit = coins.checkCollections(player);
    expect(hit.aerialCollected).toBeGreaterThanOrEqual(1);
  });

  it('aligns aerial coins accurately with the player ballistic jump curve off a forward denticle', () => {
    const tube = new EndlessTube();
    tube.reset(100);
    const denticles = new DenticleManager(tube);
    denticles.reset(tube, 1337);
    const coins = new CoinManager(tube, denticles);
    coins.reset(tube, denticles, 4242);
    const player = new PlayerController();
    player.reset(tube);

    // Ride straight onto the intro forward denticle (angle = 0) and fly through the jump
    const fwd = denticles.findFirstByKind('forward')!;
    player.t = fwd.s - fwd.halfLength - 0.5;
    player.angle = fwd.angle;

    let aerialCaught = 0;
    for (let i = 0; i < 110; i++) {
      player.update(1 / 60, 0, tube);
      denticles.checkCollisions(player);
      const hit = coins.checkCollections(player);
      aerialCaught += hit.aerialCollected;
    }

    // Natural jump arc off the ramp should pass cleanly through all 3 aerial coins
    expect(aerialCaught).toBeGreaterThanOrEqual(3);
  });
});
