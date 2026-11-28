import test from 'node:test';
import assert from 'node:assert/strict';
import type { ServerMessage } from '../game/multiplayerTypes';
import { SicBoRoom } from './sicboRoom';

function createTestHarness(roomId = 'TEST-ROOM') {
  const playerMessages = new Map<string, ServerMessage[]>();
  const broadcasts: ServerMessage[] = [];

  const room = new SicBoRoom(roomId, {
    sendToPlayer: (playerId, msg) => {
      const arr = playerMessages.get(playerId) ?? [];
      arr.push(msg);
      playerMessages.set(playerId, arr);
    },
    broadcast: (msg) => {
      broadcasts.push(msg);
    },
  });

  return { room, playerMessages, broadcasts };
}

test('SicBoRoom assigns up to 8 seats and places 9th player as spectator', () => {
  const { room } = createTestHarness();
  try {
    const seats: Array<number | null> = [];
    for (let i = 0; i < 8; i++) {
      seats.push(room.addPlayer(`p${i}`, `Player${i + 1}`));
    }
    assert.deepEqual(seats, [0, 1, 2, 3, 4, 5, 6, 7]);

    const ninth = room.addPlayer('p8', 'Spectator9');
    assert.equal(ninth, null);

    const snap = room.getSnapshot();
    assert.equal(snap.seats.filter((s) => s.occupied).length, 8);
    assert.equal(snap.spectatorCount, 1);

    // Removing seat 3 opens seat 3 for claiming
    room.removePlayer('p3');
    room.claimSeat('p8', 3);
    const snapAfter = room.getSnapshot();
    assert.equal(snapAfter.seats[3].playerId, 'p8');
    assert.equal(snapAfter.spectatorCount, 0);
  } finally {
    room.dispose();
  }
});

test('SicBoRoom validates simultaneous multi-seat bets, undo, double, and rebet', () => {
  const { room } = createTestHarness();
  try {
    room.addPlayer('alice', 'Alice');
    room.addPlayer('bob', 'Bob');

    room.placeBet('alice', 'small', 500);
    room.placeBet('alice', 'odd', 100);
    room.placeBet('bob', 'big', 1000);

    // Reject invalid bet or insufficient bankroll
    room.placeBet('alice', 'nonexistent_bet', 100);
    room.placeBet('alice', 'big', 50000);

    let snap = room.getSnapshot();
    assert.equal(snap.seats[0].bankroll, 9400);
    assert.equal(snap.seats[0].bets.small, 500);
    assert.equal(snap.seats[0].bets.odd, 100);
    assert.equal(snap.seats[0].canUndo, true);
    assert.equal(snap.seats[1].bankroll, 9000);
    assert.equal(snap.seats[1].bets.big, 1000);

    // Undo Alice's last bet (odd 100)
    room.undoBet('alice');
    snap = room.getSnapshot();
    assert.equal(snap.seats[0].bankroll, 9500);
    assert.equal(snap.seats[0].bets.odd, undefined);

    // Double Alice's bet (small 500 -> 1000)
    room.doubleBets('alice');
    snap = room.getSnapshot();
    assert.equal(snap.seats[0].bankroll, 9000);
    assert.equal(snap.seats[0].bets.small, 1000);

    // Clear Bob's bet restores bankroll
    room.clearBets('bob');
    snap = room.getSnapshot();
    assert.equal(snap.seats[1].bankroll, 10000);
    assert.deepEqual(snap.seats[1].bets, {});
  } finally {
    room.dispose();
  }
});

test('SicBoRoom runs hold-to-shake physics, broadcasts poses, and settles all 8 seats consistently', async () => {
  const { room, broadcasts } = createTestHarness();
  try {
    room.addPlayer('alice', 'Alice');
    room.addPlayer('bob', 'Bob');

    room.placeBet('alice', 'small', 100);
    room.placeBet('alice', 'big', 100);
    room.placeBet('bob', 'any_triple', 25);
    room.placeBet('bob', 'any_triple', 25);

    room.beginHoldShake('alice');
    assert.equal(room.getSnapshot().phase, 'shaking');
    assert.equal(room.getSnapshot().activeShakerSeat, 0);

    // Wait 250ms while holding, then release
    await new Promise((r) => setTimeout(r, 250));
    room.endHoldShake('alice');

    // Wait for server physics simulation to settle (up to 10s; slam bounce can take 2–4 s)
    const deadline = Date.now() + 18000;
    while (Date.now() < deadline && room.getSnapshot().phase !== 'settled') {
      await new Promise((r) => setTimeout(r, 60));
    }

    const finalSnap = room.getSnapshot();
    assert.equal(finalSnap.phase, 'settled');
    assert.equal(finalSnap.activeShakerSeat, null);
    assert.ok(finalSnap.lastSettlement !== null);
    assert.equal(finalSnap.rollHistory.length, 1);

    const poseFrames = broadcasts.filter((m) => m.type === 'physics:pose');
    const settledMsgs = broadcasts.filter((m) => m.type === 'round:settled');
    assert.ok(poseFrames.length >= 5, `Expected streamed physics poses, got ${poseFrames.length}`);
    assert.equal(settledMsgs.length, 1);

    // Check bankroll conservation: if non-triple, Alice won either small or big (100*2=200 return on 200 stake -> 10000)
    const isTriple = finalSnap.lastSettlement.isTriple;
    if (!isTriple) {
      assert.equal(finalSnap.seats[0].bankroll, 10000);
      assert.equal(finalSnap.seats[1].bankroll, 9950);
    } else {
      assert.equal(finalSnap.seats[0].bankroll, 9800);
      assert.equal(finalSnap.seats[1].bankroll, 9950 + 50 * 31);
    }
    assert.equal(finalSnap.seats[0].rebetCost, 200);
  } finally {
    room.dispose();
  }
});

test('SicBoRoom auto-releases hold-shake if active shaker disconnects mid-hold', async () => {
  const { room } = createTestHarness();
  try {
    room.addPlayer('alice', 'Alice');
    room.addPlayer('bob', 'Bob');

    room.beginHoldShake('alice');
    assert.equal(room.getSnapshot().phase, 'shaking');

    // Disconnect Alice mid-hold
    room.removePlayer('alice');

    // Room must not deadlock: should settle automatically within ~10s
    const deadline = Date.now() + 18000;
    while (Date.now() < deadline && room.getSnapshot().phase !== 'settled') {
      await new Promise((r) => setTimeout(r, 60));
    }

    const snap = room.getSnapshot();
    assert.equal(snap.phase, 'settled');
    assert.equal(snap.activeShakerSeat, null);
    assert.equal(snap.seats[0].occupied, false);
    assert.equal(snap.seats[1].occupied, true);
  } finally {
    room.dispose();
  }
});
