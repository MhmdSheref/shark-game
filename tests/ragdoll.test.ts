import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { EndlessTube, TUBE_RADIUS } from '../src/tube';
import { PlayerController } from '../src/player';
import { initRapier, RagdollSystem } from '../src/ragdoll';

describe('RagdollSystem', () => {
  it('spawns articulated ragdoll, collides with tube trimesh, and cleans up on clear()', async () => {
    await initRapier();

    const tube = new EndlessTube();
    const player = new PlayerController();
    player.reset(tube);
    // Move player forward a bit so we're well inside the tube
    for (let i = 0; i < 20; i++) {
      player.update(1 / 60, 0, tube);
    }

    const ragdoll = new RagdollSystem();
    ragdoll.spawn(player, tube);

    expect(ragdoll.isActive).toBe(true);
    expect(ragdoll.bodyCount).toBeGreaterThanOrEqual(10);
    expect(ragdoll.jointCount).toBeGreaterThanOrEqual(9);
    expect(ragdoll.hasTubeCollider).toBe(true);

    const startTorso = new THREE.Vector3();
    ragdoll.getTorsoPosition(startTorso);

    // Step physics for 1.5 seconds and verify limbs stay cohesive (zero joint explosions/glitching)
    let peakSpread = 0;
    for (let i = 0; i < 90; i++) {
      ragdoll.update(1 / 60);
      const spread = ragdoll.getMaxLimbDistanceFromTorso();
      if (spread > peakSpread) peakSpread = spread;
    }

    const endTorso = new THREE.Vector3();
    ragdoll.getTorsoPosition(endTorso);

    // Ragdoll should have traveled significantly forward
    expect(endTorso.distanceTo(startTorso)).toBeGreaterThan(5.0);
    // Limbs must stay anatomically connected to torso without glitching/stretching apart
    expect(peakSpread).toBeLessThan(1.85);

    // Should NOT have fallen straight down into the abyss (tube trimesh holds it)
    expect(endTorso.y).toBeGreaterThan(startTorso.y - TUBE_RADIUS * 3.0);

    // Cleanup on restart
    ragdoll.clear();
    expect(ragdoll.isActive).toBe(false);
    expect(ragdoll.bodyCount).toBe(0);
    expect(ragdoll.hasTubeCollider).toBe(false);
    expect(ragdoll.group.children.length).toBe(0);
  });
});
