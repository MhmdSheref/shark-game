import { describe, it, expect } from 'vitest';
import { computePadSteer } from '../src/controls';

describe('computePadSteer (arrow buttons + slide-between touch)', () => {
  const padRect = { left: 20, right: 370, width: 350 };

  it('returns -1 on left arrow zone and +1 on right arrow zone', () => {
    expect(computePadSteer(60, padRect)).toBe(-1);
    expect(computePadSteer(330, padRect)).toBe(1);
  });

  it('transitions smoothly when sliding continuously between the two arrows', () => {
    const center = (padRect.left + padRect.right) / 2; // 195
    expect(computePadSteer(center, padRect)).toBeCloseTo(0, 2);

    const midLeft = computePadSteer(center - 45, padRect);
    const midRight = computePadSteer(center + 45, padRect);
    expect(midLeft).toBeLessThan(-0.2);
    expect(midLeft).toBeGreaterThan(-1);
    expect(midRight).toBeGreaterThan(0.2);
    expect(midRight).toBeLessThan(1);
  });
});
