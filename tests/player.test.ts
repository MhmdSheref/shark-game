import { describe, it, expect } from 'vitest';
import { EndlessTube } from '../src/tube';
import { PlayerController, LOOP_MIN_SPEED } from '../src/player';

describe('PlayerController', () => {
  it('advances along the spline, steers smoothly, and pulls strongly back from edges to center', () => {
    const tube = new EndlessTube();
    const player = new PlayerController();
    player.reset(tube);

    // Steer right up the wall
    for (let i = 0; i < 35; i++) {
      player.update(1 / 60, 1.0, tube);
    }
    const climbedAngle = player.angle;
    expect(player.t).toBeGreaterThan(5);
    expect(climbedAngle).toBeGreaterThan(0.6);
    expect(player.worldVel.length()).toBeGreaterThan(15);

    // Release steering: strong wall gravity should ramp the player swiftly back toward center
    for (let i = 0; i < 35; i++) {
      player.update(1 / 60, 0, tube);
    }
    expect(Math.abs(player.angle)).toBeLessThan(climbedAngle * 0.45);
  });

  it('launches upward with verticalVel, animates landing compression, and lands under gravity', () => {
    const tube = new EndlessTube();
    const player = new PlayerController();
    player.reset(tube);

    player.launch(10.5);
    expect(player.grounded).toBe(false);
    expect(player.verticalVel).toBeGreaterThanOrEqual(10.5);

    let maxH = 0;
    let landed = false;
    for (let i = 0; i < 180; i++) {
      const ev = player.update(1 / 60, 0, tube);
      if (player.height > maxH) maxH = player.height;
      if (ev.justLanded) {
        landed = true;
        break;
      }
    }

    expect(maxH).toBeGreaterThan(1.0);
    expect(landed).toBe(true);
    expect(player.height).toBe(0);
    expect(player.grounded).toBe(true);
  });

  it('provides responsive air steering while airborne', () => {
    const tube = new EndlessTube();
    const player = new PlayerController();
    player.reset(tube);

    player.launch(12.5);
    for (let i = 0; i < 30; i++) {
      player.update(1 / 60, 1.0, tube);
    }

    expect(player.grounded).toBe(false);
    expect(player.angle).toBeGreaterThan(0.5);
  });

  it('projects a jump shadow directly underneath the player on the inner wall while airborne', () => {
    const tube = new EndlessTube();
    const player = new PlayerController();
    player.reset(tube);

    expect(player.jumpShadowRingVisible).toBe(false);

    player.launch(10.6);
    for (let i = 0; i < 15; i++) {
      player.update(1 / 60, 0, tube);
    }

    expect(player.jumpShadowRingVisible).toBe(true);
    const diff = player.worldPos.clone().sub(player.shadowPosition);
    const forwardOffset = Math.abs(diff.dot(player.tangent));
    expect(forwardOffset).toBeLessThan(0.25);

    for (let i = 0; i < 120; i++) {
      const ev = player.update(1 / 60, 0, tube);
      if (ev.justLanded) break;
    }

    expect(player.grounded).toBe(true);
    expect(player.jumpShadowRingVisible).toBe(false);
  });

  it('blocks looping below LOOP_MIN_SPEED with smooth speed-scaled wall climb, executes dynamic loop above it, and prevents spamming', () => {
    const tube = new EndlessTube();
    const player = new PlayerController();
    player.reset(tube);

    // 1. At starting speed (24 m/s < LOOP_MIN_SPEED), holding right smoothly stalls
    //    below the rim (no hard bounce) and cannot complete a 360 loop
    expect(player.speed).toBeLessThan(LOOP_MIN_SPEED);
    let earlyLoop = false;
    let slowPeakAngle = 0;
    for (let i = 0; i < 90; i++) {
      const ev = player.update(1 / 60, 1.0, tube);
      if (player.angle > slowPeakAngle) slowPeakAngle = player.angle;
      if (ev.completedLoop) earlyLoop = true;
    }
    expect(earlyLoop).toBe(false);
    expect(slowPeakAngle).toBeGreaterThan(0.75);
    expect(slowPeakAngle).toBeLessThan(1.22);

    // 2. At higher speed (still < LOOP_MIN_SPEED), player can scale noticeably higher up the wall
    player.reset(tube);
    player.t = 110; // ~28.6 m/s
    let midPeakAngle = 0;
    for (let i = 0; i < 90; i++) {
      player.update(1 / 60, 1.0, tube);
      if (player.angle > midPeakAngle) midPeakAngle = player.angle;
    }
    expect(midPeakAngle).toBeGreaterThan(slowPeakAngle + 0.08);

    // 3. Advance to loop speed (>= LOOP_MIN_SPEED) and verify unabortable dynamic loop + anti-spam
    player.reset(tube);
    player.t = 260;
    player.update(1 / 60, 0, tube);
    expect(player.speed).toBeGreaterThanOrEqual(LOOP_MIN_SPEED);

    let firstLoopFrame = -1;
    let peakAngVel = 0;
    let rimEntryAngVel = 0;
    let secondLoopWhileHolding = false;
    let committedAndUnabortable = false;

    for (let i = 0; i < 180; i++) {
      // Once committed to a loop, try slamming opposite steering (-1) to verify point-of-no-return!
      const input = player.isLooping && firstLoopFrame === -1 ? -1.0 : 1.0;
      if (player.isLooping) committedAndUnabortable = true;
      const ev = player.update(1 / 60, input, tube);
      if (!player.isLooping && firstLoopFrame === -1 && player.angle >= 0.95) {
        rimEntryAngVel = Math.max(rimEntryAngVel, player.angularVel);
      }
      if (Math.abs(player.angularVel) > peakAngVel) {
        peakAngVel = Math.abs(player.angularVel);
      }
      if (ev.completedLoop) {
        if (firstLoopFrame === -1) {
          firstLoopFrame = i;
        } else {
          secondLoopWhileHolding = true;
        }
      }
    }

    // Should slide briskly up onto the edge without bogging down before triggering the loop
    expect(rimEntryAngVel).toBeGreaterThan(2.3);
    // Fast dynamic whip loop completes quickly even under opposite steer (point of no return!)
    expect(committedAndUnabortable).toBe(true);
    expect(firstLoopFrame).toBeGreaterThan(0);
    expect(firstLoopFrame).toBeLessThan(85);
    expect(peakAngVel).toBeGreaterThan(6.0);
    // Cannot spam a second loop immediately by just holding steer down
    expect(secondLoopWhileHolding).toBe(false);
  });

  it('grants a strong speed boost and carries unstable sloshing momentum after completing a loop', () => {
    const tube = new EndlessTube();
    const player = new PlayerController();
    player.reset(tube);
    player.t = 260;
    player.update(1 / 60, 0, tube);
    const preLoopSpeed = player.speed;

    // Hold right until loop completes
    let completed = false;
    for (let i = 0; i < 120; i++) {
      const ev = player.update(1 / 60, 1.0, tube);
      if (ev.completedLoop) {
        completed = true;
        break;
      }
    }
    expect(completed).toBe(true);

    // Loop should make the player move noticeably faster
    expect(player.speed).toBeGreaterThan(preLoopSpeed + 5.5);

    // Release steering: carryover momentum should swing player up the wall and slosh back across center
    let maxPosAngle = 0;
    let minNegAngle = 0;
    for (let i = 0; i < 90; i++) {
      player.update(1 / 60, 0, tube);
      if (player.angle > maxPosAngle) maxPosAngle = player.angle;
      if (player.angle < minNegAngle) minNegAngle = player.angle;
    }

    expect(maxPosAngle).toBeGreaterThan(0.55);
    expect(minNegAngle).toBeLessThan(-0.15);
  });

  it('resets cleanly to starting state', () => {
    const tube = new EndlessTube();
    const player = new PlayerController();
    player.launch(8);
    player.update(0.1, 1, tube);
    player.reset(tube);

    expect(player.t).toBe(0);
    expect(player.angle).toBe(0);
    expect(player.height).toBe(0);
    expect(player.verticalVel).toBe(0);
    expect(player.grounded).toBe(true);
  });
});
