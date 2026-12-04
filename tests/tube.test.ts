import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { EndlessTube, createTubeFrame, TUBE_RADIUS } from '../src/tube';

describe('EndlessTube', () => {
  it('samples orthonormal parallel-transport frames along the spline without flipping', () => {
    const tube = new EndlessTube();
    const prevUp = new THREE.Vector3();
    const frame = createTubeFrame();

    for (let s = 0; s <= 180; s += 2) {
      tube.sampleFrame(s, frame);
      expect(frame.tangent.length()).toBeCloseTo(1, 4);
      expect(frame.up.length()).toBeCloseTo(1, 4);
      expect(frame.right.length()).toBeCloseTo(1, 4);
      expect(Math.abs(frame.tangent.dot(frame.up))).toBeLessThan(1e-3);
      expect(Math.abs(frame.tangent.dot(frame.right))).toBeLessThan(1e-3);
      expect(Math.abs(frame.up.dot(frame.right))).toBeLessThan(1e-3);

      // Right-handed check: T x U = R
      const cross = new THREE.Vector3().crossVectors(frame.tangent, frame.up);
      expect(cross.dot(frame.right)).toBeCloseTo(1, 3);

      if (s > 0) {
        // No sudden 180-degree Frenet flip
        expect(frame.up.dot(prevUp)).toBeGreaterThan(0.9);
      }
      prevUp.copy(frame.up);
    }
  });

  it('recycles chunks seamlessly as player advances and keeps chunk count fixed', () => {
    const recycled: Array<{ chunkIndex: number; sStart: number; sEnd: number }> = [];
    const tube = new EndlessTube((chunkIndex, sStart, sEnd) => {
      recycled.push({ chunkIndex, sStart, sEnd });
    });

    const initialChunkCount = tube.group.children.length;
    expect(initialChunkCount).toBeGreaterThanOrEqual(8);

    // Advance far forward to trigger multiple recycles
    for (let t = 0; t <= 350; t += 10) {
      tube.update(t);
    }

    expect(recycled.length).toBeGreaterThan(5);
    expect(tube.group.children.length).toBe(initialChunkCount);

    // Should still sample valid frames at t = 350 and ahead
    const frame = createTubeFrame();
    tube.sampleFrame(350, frame);
    expect(Number.isFinite(frame.position.x)).toBe(true);
    expect(frame.tangent.length()).toBeCloseTo(1, 4);
  });

  it('computes inner wall world position at correct radius from centerline', () => {
    const tube = new EndlessTube();
    const frame = createTubeFrame();
    const wallPos = new THREE.Vector3();
    const wallNormal = new THREE.Vector3();

    tube.sampleFrame(20, frame);
    tube.getWallTransform(20, 0.5, 0, wallPos, wallNormal);

    const dist = wallPos.distanceTo(frame.position);
    expect(dist).toBeCloseTo(TUBE_RADIUS, 3);
    expect(wallNormal.length()).toBeCloseTo(1, 4);

    // Normal points inward toward centerline
    const toCenter = new THREE.Vector3().subVectors(frame.position, wallPos).normalize();
    expect(wallNormal.dot(toCenter)).toBeCloseTo(1, 3);
  });

  it('exports valid trimesh collider data around a crash position', () => {
    const tube = new EndlessTube();
    const data = tube.getColliderMeshData(30);
    expect(data.vertices.length).toBeGreaterThan(300);
    expect(data.indices.length).toBeGreaterThan(300);
    expect(data.vertices.length % 3).toBe(0);
    expect(data.indices.length % 3).toBe(0);
  });

  it('generates distinct procedural curves for different run seeds', () => {
    const tube = new EndlessTube();
    const f1 = createTubeFrame();
    const f2 = createTubeFrame();

    tube.reset(101);
    tube.sampleFrame(120, f1);

    tube.reset(202);
    tube.sampleFrame(120, f2);

    expect(f1.position.distanceTo(f2.position)).toBeGreaterThan(5.0);
  });
});
