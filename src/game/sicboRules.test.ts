import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { computeNearestFlatQuaternion, readDiceTopFace } from './diceOrientation';
import { evaluateRound, BET_CATALOG } from './sicboRules';

test('BET_CATALOG covers all 50 standard Macau Sic Bo bet zones', () => {
  // 2 (big/small) + 2 (odd/even) + 1 (any_triple) + 6 (triple) + 6 (double)
  // + 14 (sum 4..17) + 15 (pairs) + 6 (single) = 52 zones
  assert.equal(BET_CATALOG.length, 52);
});

test('Big, Small, Odd, Even all lose on any Triple', () => {
  const settlement = evaluateRound([4, 4, 4], {
    big: 100,
    small: 100,
    odd: 100,
    even: 100,
    any_triple: 10,
    triple_4: 10,
    double_4: 10,
    sum_12: 10,
    single_4: 100,
  });

  assert.equal(settlement.isTriple, true);
  assert.equal(settlement.classification, 'TRIPLE');
  assert.equal(settlement.winningBetIds.includes('big'), false);
  assert.equal(settlement.winningBetIds.includes('small'), false);
  assert.equal(settlement.winningBetIds.includes('odd'), false);
  assert.equal(settlement.winningBetIds.includes('even'), false);

  assert.equal(settlement.winningBetIds.includes('any_triple'), true);
  assert.equal(settlement.winningBetIds.includes('triple_4'), true);
  assert.equal(settlement.winningBetIds.includes('double_4'), true);
  assert.equal(settlement.winningBetIds.includes('sum_12'), true);

  assert.equal(settlement.totalReturn, 2700);
});

test('Small/Big/Odd/Even and Domino Pair payouts work on normal rolls', () => {
  const settlement = evaluateRound([1, 2, 5], {
    small: 100,
    big: 100,
    even: 50,
    odd: 50,
    sum_8: 25,
    pair_1_2: 25,
    pair_2_5: 25,
    single_1: 100,
  });

  assert.equal(settlement.total, 8);
  assert.equal(settlement.classification, 'SMALL');
  assert.equal(settlement.totalStake, 475);
  assert.equal(settlement.totalReturn, 200 + 100 + 225 + 175 + 175 + 200);
  assert.equal(settlement.netProfit, 1075 - 475);
});

test('Single die pays 1:1 for 1 match, 2:1 for 2 matches, 3:1 for 3 matches', () => {
  const s1 = evaluateRound([2, 3, 6], { single_6: 100 });
  assert.equal(s1.totalReturn, 200);

  const s2 = evaluateRound([6, 3, 6], { single_6: 100 });
  assert.equal(s2.totalReturn, 300);

  const s3 = evaluateRound([6, 6, 6], { single_6: 100 });
  assert.equal(s3.totalReturn, 400);
});

test('readDiceTopFace accurately decodes all 6 faces under arbitrary Y-yaw rotations', () => {
  const expectedRotations: Array<{ face: 1 | 2 | 3 | 4 | 5 | 6; euler: THREE.Euler }> = [
    { face: 1, euler: new THREE.Euler(0, 0, 0) },                  // +Y up
    { face: 6, euler: new THREE.Euler(Math.PI, 0, 0) },            // -Y up
    { face: 2, euler: new THREE.Euler(-Math.PI / 2, 0, 0) },       // +Z up
    { face: 5, euler: new THREE.Euler(Math.PI / 2, 0, 0) },        // -Z up
    { face: 3, euler: new THREE.Euler(0, 0, Math.PI / 2) },        // +X up
    { face: 4, euler: new THREE.Euler(0, 0, -Math.PI / 2) },       // -X up
  ];

  const yawQuat = new THREE.Quaternion();
  const faceQuat = new THREE.Quaternion();
  const combined = new THREE.Quaternion();

  for (const { face, euler } of expectedRotations) {
    for (const yaw of [0, 0.7, 1.9, 3.8, 5.4]) {
      yawQuat.setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw);
      faceQuat.setFromEuler(euler);
      combined.multiplyQuaternions(yawQuat, faceQuat);

      const reading = readDiceTopFace(combined);
      assert.equal(reading.face, face, `Expected face ${face} at yaw ${yaw}`);
      assert.equal(reading.isFlat, true);
      assert.ok(reading.upAlignment > 0.999);
    }
  }
});

test('readDiceTopFace flags tilted/cocked orientations as not flat and computeNearestFlatQuaternion flattens cleanly', () => {
  const tilted = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.35, 1.1, 0.25));
  const reading = readDiceTopFace(tilted);
  assert.equal(reading.isFlat, false);
  assert.ok(reading.upAlignment < 0.95);

  const flattened = computeNearestFlatQuaternion(tilted);
  const flatReading = readDiceTopFace(flattened);
  assert.equal(flatReading.isFlat, true);
  assert.equal(flatReading.face, reading.face);
  assert.ok(flatReading.upAlignment > 0.999);
});

test('SicBoPhysicsWorld keeps all 3 dice inside the transparent dome and settles cleanly', async () => {
  const { SicBoPhysicsWorld, DOME_INNER_RADIUS } = await import('../three/shakerPhysics');
  let settledRoll: [number, number, number] | null = null;
  const sim = new SicBoPhysicsWorld({
    onSettled: (dice) => {
      settledRoll = dice;
    },
  });

  sim.startShake(1.4);
  let maxHeightObserved = 0;

  // Simulate up to 16 seconds at 60Hz (quick roll is shake + natural pad bounce ≈ 6–7 s)
  for (let frame = 0; frame < 960; frame++) {
    sim.step(1 / 60);
    for (const b of sim.diceBodies) {
      const r = Math.hypot(b.position.x, b.position.z);
      assert.ok(r <= DOME_INNER_RADIUS + 0.05, `Die escaped radial dome: r=${r}`);
      assert.ok(b.position.y >= -0.05, `Die tunneled below plate: y=${b.position.y}`);
      if (b.position.y > maxHeightObserved) maxHeightObserved = b.position.y;
    }
    if (sim.phase === 'settled') break;
  }

  assert.ok(maxHeightObserved > 0.35, `Dice should bounce cleanly during shake (maxY=${maxHeightObserved})`);
  assert.equal(sim.phase, 'settled');
  assert.ok(Math.abs(sim.plateY) < 0.01);
  const roll = settledRoll as [number, number, number] | null;
  assert.ok(roll !== null, 'onSettled callback should fire');
  for (const f of roll) {
    assert.ok(f >= 1 && f <= 6);
  }
});

test('SicBoPhysicsWorld continuous hold-to-shake runs until released then settles', async () => {
  const { SicBoPhysicsWorld } = await import('../three/shakerPhysics');
  let settledRoll: [number, number, number] | null = null;
  const sim = new SicBoPhysicsWorld({
    onSettled: (dice) => {
      settledRoll = dice;
    },
  });

  sim.beginHoldShake();
  for (let i = 0; i < 210; i++) {
    sim.step(1 / 60);
  }
  assert.equal(sim.phase, 'shaking');

  sim.releaseHoldShake();
  let settledAt = -1;
  for (let i = 0; i < 720; i++) {
    sim.step(1 / 60);
    if ((sim.phase as string) === 'settled') {
      settledAt = i / 60;
      break;
    }
  }
  assert.equal(sim.phase as string, 'settled');
  assert.ok(settledRoll !== null);
  assert.ok(settledAt >= 1.8, `settled too fast after release (${settledAt} s)`);
});
