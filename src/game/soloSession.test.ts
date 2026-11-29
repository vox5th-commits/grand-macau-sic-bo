import test from 'node:test';
import assert from 'node:assert/strict';
import { readDiceTopFace } from './diceOrientation';
import type { RoomSnapshot, ServerMessage } from './multiplayerTypes';
import { evaluateRound } from './sicboRules';
import { SOLO_STORAGE_KEY, SoloSession, type KeyValueStore } from './soloSession';

function memoryStore(initial: Record<string, string> = {}): KeyValueStore & { data: Record<string, string> } {
  const data = { ...initial };
  return {
    data,
    getItem: (k) => (k in data ? data[k] : null),
    setItem: (k, v) => {
      data[k] = v;
    },
    removeItem: (k) => {
      delete data[k];
    },
  };
}

function waitFor(msgs: ServerMessage[], type: ServerMessage['type'], timeoutMs = 18000): Promise<ServerMessage> {
  return new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = () => {
      const hit = msgs.find((m) => m.type === type);
      if (hit) return resolve(hit);
      if (Date.now() - t0 > timeoutMs) return reject(new Error(`timeout waiting for ${type}`));
      setTimeout(tick, 25);
    };
    tick();
  });
}

test('solo: welcome gives one seated player with the starting bankroll', () => {
  const msgs: ServerMessage[] = [];
  const s = new SoloSession((m) => msgs.push(m), memoryStore());
  try {
    const w = msgs.find((m) => m.type === 'welcome');
    assert.ok(w && w.type === 'welcome');
    assert.equal(w.yourSeat, 0);
    assert.equal(w.room.seats[0].bankroll, 10000);
  } finally {
    s.dispose();
  }
});

test('solo: full round plays locally, pays out per sicboRules, reads the flat face, and persists balance', { timeout: 20_000 }, async () => {
  const store = memoryStore();
  const msgs: ServerMessage[] = [];
  const s = new SoloSession((m) => msgs.push(m), store);
  try {
    s.send({ type: 'bet:place', betId: 'big', chip: 500 });
    s.send({ type: 'bet:place', betId: 'single_3', chip: 100 });
    assert.equal(store.data[SOLO_STORAGE_KEY], '10000', 'open bets are refundable, balance unchanged');

    s.send({ type: 'shake:quick' });
    const settled = (await waitFor(msgs, 'round:settled')) as Extract<ServerMessage, { type: 'round:settled' }>;
    const room: RoomSnapshot = settled.room;
    const result = room.lastSettlement;
    assert.ok(result, 'settlement summary present');

    // Result face reading is consistent with the final physical pose (flat on the pad).
    room.pose.dice.forEach((d, i) => {
      const read = readDiceTopFace({ x: d.q[0], y: d.q[1], z: d.q[2], w: d.q[3] });
      assert.equal(read.isFlat, true);
      assert.equal(read.face, result.dice[i]);
    });

    // Payout equals the shared rules engine.
    const expected = evaluateRound(result.dice, { big: 500, single_3: 100 });
    assert.equal(room.seats[0].bankroll, 10000 - 600 + expected.totalReturn);
    assert.equal(store.data[SOLO_STORAGE_KEY], String(room.seats[0].bankroll));
    assert.equal(room.seats[0].bets.big, undefined, 'bets cleared after settle');
  } finally {
    s.dispose();
  }
});

test('solo: balance survives a reload and the reset button restores $10,000', () => {
  const store = memoryStore({ [SOLO_STORAGE_KEY]: '7350' });
  const msgs: ServerMessage[] = [];
  const s = new SoloSession((m) => msgs.push(m), store);
  try {
    const last = [...msgs].reverse().find((m) => m.type === 'room:state' || m.type === 'welcome');
    assert.ok(last && (last.type === 'room:state' || last.type === 'welcome'));
    assert.equal(last.room.seats[0].bankroll, 7350);

    s.resetBalance();
    assert.equal(store.data[SOLO_STORAGE_KEY], '10000');
  } finally {
    s.dispose();
  }
});

test('solo: corrupt saved balance falls back to the starting bankroll', () => {
  const msgs: ServerMessage[] = [];
  const s = new SoloSession((m) => msgs.push(m), memoryStore({ [SOLO_STORAGE_KEY]: 'not-a-number' }));
  try {
    const w = msgs.find((m) => m.type === 'welcome');
    assert.ok(w && w.type === 'welcome');
    assert.equal(w.room.seats[0].bankroll, 10000);
  } finally {
    s.dispose();
  }
});
