import {
  BET_MAP,
  CHIP_DENOMINATIONS,
  evaluateRound,
  type DiceRoll,
} from '../game/sicboRules';
import {
  MAX_SEATS,
  SEAT_COLORS,
  type CollisionEvent,
  type PhysicsPoseSnapshot,
  type RollHistoryEntry,
  type RoomSnapshot,
  type SeatPayoutSummary,
  type SeatSnapshot,
  type ServerMessage,
  type ServerSettlementSummary,
} from '../game/multiplayerTypes';
import { QUICK_SHAKE_DURATION, SicBoPhysicsWorld, type ShakerPhase } from '../three/shakerPhysics';

const INITIAL_BANKROLL = 10000;

interface InternalSeat {
  seatIndex: number;
  playerId: string | null;
  name: string;
  color: string;
  bankroll: number;
  bets: Record<string, number>;
  lastBets: Record<string, number>;
  betHistory: Array<{ betId: string; delta: number }>;
  lastReturn: number;
}

export interface RoomBroadcaster {
  sendToPlayer: (playerId: string, msg: ServerMessage) => void;
  broadcast: (msg: ServerMessage) => void;
}

export class SicBoRoom {
  public readonly roomId: string;
  private readonly broadcaster: RoomBroadcaster;
  private readonly seats: InternalSeat[];
  private readonly playerToSeat = new Map<string, number>();
  private readonly spectators = new Set<string>();
  private readonly playerNames = new Map<string, string>();
  private readonly physics: SicBoPhysicsWorld;

  private phase: ShakerPhase = 'idle';
  private activeShakerSeat: number | null = null;
  private rollHistory: RollHistoryEntry[] = [];
  private lastSettlement: ServerSettlementSummary | null = null;

  private simTimer: ReturnType<typeof setInterval> | null = null;
  private tickCounter = 0;
  private lateHits: CollisionEvent[] | undefined;

  constructor(roomId: string, broadcaster: RoomBroadcaster) {
    this.roomId = roomId;
    this.broadcaster = broadcaster;

    this.seats = Array.from({ length: MAX_SEATS }, (_, idx) => ({
      seatIndex: idx,
      playerId: null,
      name: `Seat ${idx + 1}`,
      color: SEAT_COLORS[idx],
      bankroll: INITIAL_BANKROLL,
      bets: {},
      lastBets: {},
      betHistory: [],
      lastReturn: 0,
    }));

    this.physics = new SicBoPhysicsWorld({
      onSettled: (dice) => this.handlePhysicsSettled(dice),
    });
  }

  public isEmpty(): boolean {
    return this.playerToSeat.size === 0 && this.spectators.size === 0;
  }

  public getPlayerCount(): number {
    return this.playerToSeat.size + this.spectators.size;
  }

  public addPlayer(playerId: string, requestedName?: string): number | null {
    const cleanName = this.sanitizeName(requestedName);
    let assignedSeat: number | null = null;

    // Auto-seat into first open seat (up to 8 players)
    const openSeat = this.seats.find((s) => s.playerId === null);
    if (openSeat) {
      openSeat.playerId = playerId;
      openSeat.name = cleanName || `Player ${openSeat.seatIndex + 1}`;
      openSeat.bankroll = INITIAL_BANKROLL;
      openSeat.bets = {};
      openSeat.lastBets = {};
      openSeat.betHistory = [];
      openSeat.lastReturn = 0;
      this.playerToSeat.set(playerId, openSeat.seatIndex);
      this.playerNames.set(playerId, openSeat.name);
      assignedSeat = openSeat.seatIndex;
    } else {
      this.spectators.add(playerId);
      this.playerNames.set(playerId, cleanName || 'Spectator');
    }

    this.broadcaster.sendToPlayer(playerId, {
      type: 'welcome',
      playerId,
      yourSeat: assignedSeat,
      room: this.getSnapshot(),
    });
    this.broadcastRoomState();
    return assignedSeat;
  }

  public removePlayer(playerId: string): void {
    const seatIdx = this.playerToSeat.get(playerId);
    if (seatIdx !== undefined) {
      // If this player was holding the shaker, release it immediately so room never deadlocks
      if (this.activeShakerSeat === seatIdx && this.phase === 'shaking') {
        this.physics.releaseHoldShake(0.9);
      }
      const seat = this.seats[seatIdx];
      seat.playerId = null;
      seat.name = `Seat ${seatIdx + 1}`;
      seat.bets = {};
      seat.lastBets = {};
      seat.betHistory = [];
      seat.lastReturn = 0;
      seat.bankroll = INITIAL_BANKROLL;
      this.playerToSeat.delete(playerId);
    }
    this.spectators.delete(playerId);
    this.playerNames.delete(playerId);
    this.broadcastRoomState();
  }

  public claimSeat(playerId: string, seatIndex: number): void {
    if (!Number.isInteger(seatIndex) || seatIndex < 0 || seatIndex >= MAX_SEATS) return;
    const target = this.seats[seatIndex];
    if (target.playerId !== null) {
      this.broadcaster.sendToPlayer(playerId, {
        type: 'error',
        message: '이미 다른 플레이어가 착석한 좌석입니다.',
      });
      return;
    }

    const prevIdx = this.playerToSeat.get(playerId);
    let carriedBankroll = INITIAL_BANKROLL;
    let carriedName = this.playerNames.get(playerId) || `Player ${seatIndex + 1}`;

    if (prevIdx !== undefined) {
      if (this.phase === 'shaking' || this.phase === 'settling') return;
      const prev = this.seats[prevIdx];
      const refund = Object.values(prev.bets).reduce((s, v) => s + v, 0);
      carriedBankroll = prev.bankroll + refund;
      carriedName = prev.name;

      prev.playerId = null;
      prev.name = `Seat ${prevIdx + 1}`;
      prev.bets = {};
      prev.lastBets = {};
      prev.betHistory = [];
      prev.lastReturn = 0;
      prev.bankroll = INITIAL_BANKROLL;
    } else {
      this.spectators.delete(playerId);
    }

    target.playerId = playerId;
    target.name = carriedName;
    target.bankroll = carriedBankroll;
    target.bets = {};
    target.lastBets = {};
    target.betHistory = [];
    target.lastReturn = 0;
    this.playerToSeat.set(playerId, seatIndex);

    this.broadcaster.sendToPlayer(playerId, {
      type: 'welcome',
      playerId,
      yourSeat: seatIndex,
      room: this.getSnapshot(),
    });
    this.broadcastRoomState();
  }

  public renamePlayer(playerId: string, name: string): void {
    const clean = this.sanitizeName(name);
    if (!clean) return;
    this.playerNames.set(playerId, clean);
    const seatIdx = this.playerToSeat.get(playerId);
    if (seatIdx !== undefined) {
      this.seats[seatIdx].name = clean;
      this.broadcastRoomState();
    }
  }

  public rebuyPlayer(playerId: string): void {
    if (this.isRolling()) return;
    const seat = this.getSeat(playerId);
    if (!seat) return;
    if (seat.bankroll >= 500) return;
    seat.bankroll += 5000;
    this.broadcastRoomState();
  }

  /**
   * Solo-mode helper (never called by the multiplayer server): restore a saved balance or
   * reset to the starting bankroll. Open bets are dropped; ignored while dice are rolling.
   */
  public setBankroll(playerId: string, amount: number): void {
    if (this.isRolling()) return;
    const seat = this.getSeat(playerId);
    if (!seat || !Number.isFinite(amount)) return;
    seat.bankroll = Math.max(0, Math.round(amount));
    seat.bets = {};
    seat.lastBets = {};
    seat.betHistory = [];
    seat.lastReturn = 0;
    this.broadcastRoomState();
  }

  public static readonly STARTING_BANKROLL = INITIAL_BANKROLL;

  public placeBet(playerId: string, betId: string, chip: number): void {
    if (this.isRolling()) return;
    if (!BET_MAP[betId]) return;
    if (!CHIP_DENOMINATIONS.includes(chip as (typeof CHIP_DENOMINATIONS)[number])) return;

    const seat = this.getSeat(playerId);
    if (!seat) return;
    if (seat.bankroll < chip) return;

    seat.bankroll -= chip;
    seat.bets[betId] = (seat.bets[betId] ?? 0) + chip;
    seat.betHistory.push({ betId, delta: chip });
    this.lastSettlement = null;
    this.broadcastRoomState();
  }

  public removeBet(playerId: string, betId: string, chip: number): void {
    if (this.isRolling()) return;
    if (!BET_MAP[betId]) return;
    if (!CHIP_DENOMINATIONS.includes(chip as (typeof CHIP_DENOMINATIONS)[number])) return;

    const seat = this.getSeat(playerId);
    if (!seat) return;
    const current = seat.bets[betId] ?? 0;
    if (current <= 0) return;

    const removeAmt = Math.min(current, chip);
    seat.bankroll += removeAmt;
    const remain = current - removeAmt;
    if (remain <= 0) delete seat.bets[betId];
    else seat.bets[betId] = remain;

    seat.betHistory.push({ betId, delta: -removeAmt });
    this.broadcastRoomState();
  }

  public undoBet(playerId: string): void {
    if (this.isRolling()) return;
    const seat = this.getSeat(playerId);
    if (!seat || seat.betHistory.length === 0) return;

    const last = seat.betHistory.pop()!;
    seat.bankroll += last.delta;
    const updated = (seat.bets[last.betId] ?? 0) - last.delta;
    if (updated <= 0) delete seat.bets[last.betId];
    else seat.bets[last.betId] = updated;
    this.broadcastRoomState();
  }

  public clearBets(playerId: string): void {
    if (this.isRolling()) return;
    const seat = this.getSeat(playerId);
    if (!seat) return;
    const total = Object.values(seat.bets).reduce((s, v) => s + v, 0);
    if (total <= 0) return;

    seat.bankroll += total;
    seat.bets = {};
    seat.betHistory = [];
    this.broadcastRoomState();
  }

  public rebet(playerId: string): void {
    if (this.isRolling()) return;
    const seat = this.getSeat(playerId);
    if (!seat) return;
    const needed = Object.values(seat.lastBets).reduce((s, v) => s + v, 0);
    if (needed <= 0) return;

    const currentTotal = Object.values(seat.bets).reduce((s, v) => s + v, 0);
    const available = seat.bankroll + currentTotal;
    if (available < needed) return;

    seat.bankroll = available - needed;
    seat.bets = { ...seat.lastBets };
    seat.betHistory = Object.entries(seat.lastBets).map(([betId, delta]) => ({
      betId,
      delta,
    }));
    this.lastSettlement = null;
    this.broadcastRoomState();
  }

  public doubleBets(playerId: string): void {
    if (this.isRolling()) return;
    const seat = this.getSeat(playerId);
    if (!seat) return;
    const currentTotal = Object.values(seat.bets).reduce((s, v) => s + v, 0);
    if (currentTotal <= 0 || seat.bankroll < currentTotal) return;

    seat.bankroll -= currentTotal;
    for (const [k, v] of Object.entries(seat.bets)) {
      seat.bets[k] = v * 2;
      seat.betHistory.push({ betId: k, delta: v });
    }
    this.broadcastRoomState();
  }

  public beginHoldShake(playerId: string): void {
    if (this.isRolling()) return;
    const seat = this.getSeat(playerId);
    if (!seat) return;

    this.snapshotRoundLastBets();
    this.lastSettlement = null;
    this.activeShakerSeat = seat.seatIndex;
    this.phase = 'shaking';
    this.physics.beginHoldShake();
    this.startPhysicsLoop();
    this.broadcastRoomState();
  }

  public endHoldShake(playerId: string): void {
    const seat = this.getSeat(playerId);
    if (!seat) return;
    if (this.phase !== 'shaking' || this.activeShakerSeat !== seat.seatIndex) return;
    this.physics.releaseHoldShake(1.15);
  }

  public quickShake(playerId: string): void {
    if (this.isRolling()) return;
    const seat = this.getSeat(playerId);
    if (!seat) return;

    this.snapshotRoundLastBets();
    this.lastSettlement = null;
    this.activeShakerSeat = seat.seatIndex;
    this.phase = 'shaking';
    this.physics.startShake(QUICK_SHAKE_DURATION);
    this.startPhysicsLoop();
    this.broadcastRoomState();
  }

  public getSnapshot(): RoomSnapshot {
    const seatSnapshots: SeatSnapshot[] = this.seats.map((s) => ({
      seatIndex: s.seatIndex,
      occupied: s.playerId !== null,
      playerId: s.playerId,
      name: s.name,
      color: s.color,
      bankroll: s.bankroll,
      bets: { ...s.bets },
      lastReturn: s.lastReturn,
      canUndo: s.betHistory.length > 0,
      rebetCost: Object.values(s.lastBets).reduce((sum, v) => sum + v, 0),
    }));

    return {
      roomId: this.roomId,
      phase: this.phase,
      activeShakerSeat: this.activeShakerSeat,
      spectatorCount: this.spectators.size,
      seats: seatSnapshots,
      rollHistory: this.rollHistory,
      lastSettlement: this.lastSettlement,
      pose: this.getPhysicsPose(),
    };
  }

  public dispose(): void {
    this.stopPhysicsLoop();
  }

  private getSeat(playerId: string): InternalSeat | null {
    const idx = this.playerToSeat.get(playerId);
    if (idx === undefined) return null;
    return this.seats[idx] ?? null;
  }

  private isRolling(): boolean {
    return this.phase === 'shaking' || this.phase === 'settling';
  }

  private sanitizeName(raw?: string): string {
    if (typeof raw !== 'string') return '';
    return raw.trim().replace(/[<>]/g, '').slice(0, 14);
  }

  private snapshotRoundLastBets(): void {
    for (const s of this.seats) {
      if (s.playerId && Object.keys(s.bets).length > 0) {
        s.lastBets = { ...s.bets };
      }
      s.lastReturn = 0;
    }
  }

  private startPhysicsLoop(): void {
    if (this.simTimer) return;
    this.tickCounter = 0;
    // Fixed-step accumulator: Node's setInterval drifts (≈17 ms, and longer under load), so
    // advance the simulation by wall-clock time in exact 1/60 s steps. Same step size as the
    // unit tests, so the authoritative result is reproducible.
    const STEP = 1 / 60;
    let last = performance.now();
    let acc = 0;
    this.simTimer = setInterval(() => {
      const now = performance.now();
      acc = Math.min(acc + (now - last) / 1000, STEP * 6); // cap catch-up after a stall
      last = now;

      let stepped = false;
      while (acc >= STEP && this.simTimer) {
        acc -= STEP;
        this.physics.step(STEP);
        this.tickCounter++;
        stepped = true;
        if (this.physics.phase === 'settled') break; // handlePhysicsSettled already ran
      }
      if (!stepped || !this.simTimer) return;

      if (this.physics.phase !== this.phase && this.physics.phase !== 'settled') {
        this.phase = this.physics.phase;
      }

      // Broadcast physics keyframes at ~30Hz for smooth multi-client interpolation
      if (this.tickCounter % 2 === 0 && (this.phase === 'shaking' || this.phase === 'settling')) {
        this.broadcaster.broadcast({
          type: 'physics:pose',
          phase: this.phase,
          pose: this.getPhysicsPose(true),
        });
      }
    }, 1000 / 120);
  }

  private stopPhysicsLoop(): void {
    if (this.simTimer) {
      clearInterval(this.simTimer);
      this.simTimer = null;
    }
  }

  private handlePhysicsSettled(dice: DiceRoll): void {
    this.stopPhysicsLoop();
    this.phase = 'settled';
    this.activeShakerSeat = null;
    this.lateHits = this.physics.drainCollisions();

    const baseEval = evaluateRound(dice, {});
    const seatPayouts: SeatPayoutSummary[] = [];

    for (const seat of this.seats) {
      if (!seat.playerId) continue;
      const totalStake = Object.values(seat.bets).reduce((s, v) => s + v, 0);
      if (totalStake > 0) {
        const res = evaluateRound(dice, seat.bets);
        seat.bankroll += res.totalReturn;
        seat.lastReturn = res.totalReturn;
        seat.bets = {};
        seat.betHistory = [];
        seatPayouts.push({
          seatIndex: seat.seatIndex,
          name: seat.name,
          totalStake: res.totalStake,
          totalReturn: res.totalReturn,
          netProfit: res.netProfit,
        });
      } else {
        seat.lastReturn = 0;
      }
    }

    this.rollHistory = [
      {
        dice: baseEval.dice,
        total: baseEval.total,
        classification: baseEval.classification,
        timestamp: Date.now(),
      },
      ...this.rollHistory.slice(0, 14),
    ];

    this.lastSettlement = {
      dice: baseEval.dice,
      total: baseEval.total,
      isTriple: baseEval.isTriple,
      classification: baseEval.classification,
      winningBetIds: baseEval.winningBetIds,
      seatPayouts,
    };

    this.broadcaster.broadcast({
      type: 'round:settled',
      room: this.getSnapshot(),
    });
    this.lateHits = undefined;
  }

  private getPhysicsPose(drainHits = false): PhysicsPoseSnapshot {
    const d = this.physics.diceBodies.map((b) => ({
      p: [
        Math.round(b.position.x * 1000) / 1000,
        Math.round(b.position.y * 1000) / 1000,
        Math.round(b.position.z * 1000) / 1000,
      ] as [number, number, number],
      q: [
        Math.round(b.quaternion.x * 10000) / 10000,
        Math.round(b.quaternion.y * 10000) / 10000,
        Math.round(b.quaternion.z * 10000) / 10000,
        Math.round(b.quaternion.w * 10000) / 10000,
      ] as [number, number, number, number],
    })) as PhysicsPoseSnapshot['dice'];

    let hits: CollisionEvent[] | undefined;
    if (drainHits) {
      hits = this.physics.drainCollisions();
    } else if (this.lateHits && this.lateHits.length > 0) {
      hits = this.lateHits;
    }

    return {
      plateX: Math.round(this.physics.plateX * 1000) / 1000,
      plateY: Math.round(this.physics.plateY * 1000) / 1000,
      plateZ: Math.round(this.physics.plateZ * 1000) / 1000,
      dice: d,
      ...(hits && hits.length > 0 ? { hits } : {}),
    };
  }

  private broadcastRoomState(): void {
    this.broadcaster.broadcast({
      type: 'room:state',
      room: this.getSnapshot(),
    });
  }
}
