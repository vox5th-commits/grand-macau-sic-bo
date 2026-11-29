import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COLLISION_COOLDOWN, COLLISION_IMPACT_THRESHOLD, DIE_HALF, DIE_SIZE, DOME_INNER_RADIUS, QUICK_SHAKE_DURATION, SETTLE_TIMEOUT, SicBoPhysicsWorld, resolveRestLayout, type CollisionKind } from './shakerPhysics';
import { readDiceTopFace } from '../game/diceOrientation';
import type { DiceRoll } from '../game/sicboRules';

const DT = 1 / 60;

function upAlignment(q: { x: number; y: number; z: number; w: number }): number {
  // 1.0 means the reported top face points exactly at world +Y.
  return readDiceTopFace(q).upAlignment;
}

function assertFlatAndConsistent(world: SicBoPhysicsWorld, faces: DiceRoll): void {
  world.diceBodies.forEach((b, i) => {
    assert.ok(upAlignment(b.quaternion) > 0.999, `die ${i} not flat: ${upAlignment(b.quaternion)}`);
    const read = readDiceTopFace(b.quaternion);
    assert.equal(read.isFlat, true);
    assert.equal(read.face, faces[i], `die ${i}: reported ${faces[i]} but pose shows ${read.face}`);
    assert.ok(Math.abs(b.position.y - DIE_HALF) < 1e-6, `die ${i} not resting on pad (y=${b.position.y})`);
  });
  // No interpenetration between flat dice (centres at least one die width apart).
  for (let a = 0; a < 3; a++) {
    for (let c = a + 1; c < 3; c++) {
      const pa = world.diceBodies[a].position;
      const pc = world.diceBodies[c].position;
      assert.ok(Math.hypot(pa.x - pc.x, pa.z - pc.z) >= DIE_SIZE - 1e-6, `dice ${a}/${c} overlap`);
    }
  }
}

test('settle timeout seats cocked dice flat on the nearest face BEFORE the result is read', () => {
  let faces: DiceRoll | null = null;
  const world = new SicBoPhysicsWorld({ onSettled: (f) => (faces = f) });
  world.startShake(0.05);
  for (let i = 0; i < 6; i++) world.step(DT);

  // Force the timeout branch: dice cocked ~30-40° (one leaning on another), still moving.
  const tilts: Array<[number, number, number]> = [
    [0.55, 0.2, 0.1],
    [-0.62, 1.1, 0.3],
    [0.2, -0.4, 0.68],
  ];
  world.diceBodies.forEach((b, i) => {
    b.quaternion.setFromEuler(...tilts[i]);
    b.position.set((i - 1) * (DIE_SIZE + 0.06), DIE_HALF + 0.12, 0.02 * i);
    b.velocity.set(0.4, 0, 0);
  });
  const w = world as unknown as { phase: string; settleElapsed: number };
  w.phase = 'settling';
  w.settleElapsed = SETTLE_TIMEOUT + 0.05;

  const expected = world.diceBodies.map((b) => readDiceTopFace(b.quaternion, 0).face);

  for (let i = 0; i < 60 && !faces; i++) world.step(DT);
  assert.ok(faces, 'did not settle within 1 s of the timeout');
  assert.equal(world.phase, 'settled');
  assert.deepEqual(faces, expected, 'snapped to a face other than the nearest one');
  assertFlatAndConsistent(world, faces!);
});

test('full shakes always end flat, separated, and with faces matching the pose', () => {
  for (let round = 0; round < 12; round++) {
    let faces: DiceRoll | null = null;
    const world = new SicBoPhysicsWorld({ onSettled: (f) => (faces = f) });
    world.startShake(1.9);
    let t = 0;
    while (!faces && t < 9) {
      world.step(DT);
      t += DT;
    }
    assert.ok(faces, `round ${round} never settled`);
    assert.ok(t < 1.9 + SETTLE_TIMEOUT + 0.6, `round ${round} took ${t.toFixed(2)} s`);
    assertFlatAndConsistent(world, faces!);
    world.diceBodies.forEach((b) => assert.ok(Math.hypot(b.position.x, b.position.z) < DOME_INNER_RADIUS - DIE_HALF));
  }
});

test('resolveRestLayout separates coincident dice and keeps them inside the dome', () => {
  const out = resolveRestLayout(
    [
      [0, 0],
      [0, 0],
      [5, 0],
    ],
    [0, 0.7, 0.3],
  );
  assert.ok(Math.hypot(out[0][0] - out[1][0], out[0][1] - out[1][1]) >= DIE_SIZE);
  assert.ok(Math.hypot(out[2][0], out[2][1]) < DOME_INNER_RADIUS - DIE_HALF);
});

test('hold-shake release fades the motor then settles flat (no slam kick)', () => {
  for (let round = 0; round < 8; round++) {
    let faces: DiceRoll | null = null;
    const world = new SicBoPhysicsWorld({ onSettled: (f) => (faces = f) });
    world.beginHoldShake();
    for (let i = 0; i < 90; i++) world.step(DT); // 1.5 s hold
    assert.equal(world.phase, 'shaking');
    world.releaseHoldShake(1.15);

    let tAfter = 0;
    let stillMovingAt06 = false;
    while (!faces && tAfter < SETTLE_TIMEOUT + 1) {
      world.step(DT);
      tAfter += DT;
      if (tAfter >= 0.6 && !stillMovingAt06) {
        stillMovingAt06 = (world.phase as string) !== 'settled';
      }
    }
    assert.ok(faces, `round ${round} never settled`);
    assert.ok(stillMovingAt06, `round ${round} settled instantly after release`);
    assert.ok(tAfter >= 1.0, `round ${round} settled too fast (${tAfter.toFixed(2)} s)`);
    assert.ok(tAfter <= SETTLE_TIMEOUT + 0.5, `round ${round} took ${tAfter.toFixed(2)} s`);
    assertFlatAndConsistent(world, faces!);
    world.diceBodies.forEach((b) =>
      assert.ok(Math.hypot(b.position.x, b.position.z) < DOME_INNER_RADIUS - DIE_HALF),
    );
  }
});

test('quick roll shakes then settles in about 6–7 seconds without a slam', () => {
  for (let round = 0; round < 8; round++) {
    let faces: DiceRoll | null = null;
    const world = new SicBoPhysicsWorld({ onSettled: (f) => (faces = f) });
    world.startShake();
    let t = 0;
    let stillRollingAt5s = false;
    while (!faces && t < QUICK_SHAKE_DURATION + SETTLE_TIMEOUT + 1) {
      world.step(DT);
      t += DT;
      if (t >= 5.0 && !stillRollingAt5s) stillRollingAt5s = (world.phase as string) !== 'settled';
    }
    assert.ok(faces, `round ${round} never settled`);
    assert.ok(stillRollingAt5s, `round ${round} stopped too early`);
    assert.ok(t >= 5.5, `round ${round} settled too fast (${t.toFixed(2)} s)`);
    assert.ok(t <= 10.0, `round ${round} took ${t.toFixed(2)} s`);
    assert.equal(world.lastSettleWasTimeout, false, `round ${round} hit the settle timeout`);
    assertFlatAndConsistent(world, faces!);
  }
});

test('collision events are thresholded, cooldown-filtered, and drainable', () => {
  const kinds: CollisionKind[] = ['die-die', 'die-plate', 'die-glass'];
  const collected: Array<{ t: number; kind: CollisionKind; die: number; other?: number; impact: number }> = [];
  const last: Record<CollisionKind, number[]> = {
    'die-die': [-Infinity, -Infinity, -Infinity],
    'die-plate': [-Infinity, -Infinity, -Infinity],
    'die-glass': [-Infinity, -Infinity, -Infinity],
  };

  let faces: DiceRoll | null = null;
  const world = new SicBoPhysicsWorld({ onSettled: (f) => (faces = f) });
  world.startShake();
  let t = 0;
  while (!faces && t < QUICK_SHAKE_DURATION + SETTLE_TIMEOUT + 1) {
    world.step(DT);
    t += DT;
    for (const ev of world.drainCollisions()) {
      assert.ok(kinds.includes(ev.kind), `unexpected kind ${ev.kind}`);
      assert.ok(ev.die >= 0 && ev.die <= 2);
      assert.ok(ev.impact + 1e-9 >= COLLISION_IMPACT_THRESHOLD[ev.kind], `${ev.kind} impact ${ev.impact} below threshold`);
      // Events are timestamped at substep resolution; we only observe them at 1/60 drain points,
      // so allow one frame of slack when checking the cooldown.
      const slack = COLLISION_COOLDOWN - DT - 1e-6;
      assert.ok(t - last[ev.kind][ev.die] >= slack, `${ev.kind} die ${ev.die} cooldown violated (dt=${(t - last[ev.kind][ev.die]).toFixed(4)})`);
      last[ev.kind][ev.die] = t;
      if (ev.kind === 'die-die') {
        assert.ok(ev.other != null && ev.other !== ev.die);
        assert.ok(t - last[ev.kind][ev.other!] >= slack, `${ev.kind} other ${ev.other} cooldown violated`);
        last[ev.kind][ev.other!] = t;
      } else {
        assert.equal(ev.other, undefined);
      }
      collected.push({ t, ...ev });
    }
  }

  assert.ok(faces, 'round never settled');
  const glass = collected.filter((e) => e.kind === 'die-glass');
  const plate = collected.filter((e) => e.kind === 'die-plate');
  const dice = collected.filter((e) => e.kind === 'die-die');
  assert.ok(plate.length > 0, 'expected some die-plate events');
  assert.ok(dice.length > 0, 'expected some die-die events');
  // Glass contacts are real but should stay far below the raw per-corner/substep chatter (~80+).
  assert.ok(glass.length < 50, `glass events too chatty: ${glass.length}`);
  assert.deepEqual(world.drainCollisions(), []);
});
