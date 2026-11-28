/**
 * Serverless single-player session.
 *
 * Runs the very same authoritative SicBoRoom (cannon-es physics, flat-snap settle,
 * readDiceTopFace result reading, payouts) that the multiplayer server uses, but locally in
 * the browser with one seat. Messages the room "sends" are handed straight to the UI as if
 * they had arrived over the WebSocket, so rendering, sounds and the betting table are
 * identical in both builds. The balance is persisted in localStorage.
 */
import type { ClientMessage, ServerMessage } from './multiplayerTypes';
import { SicBoRoom } from '../server/sicboRoom';

export interface KeyValueStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export const SOLO_STORAGE_KEY = 'sicbo_solo_bankroll_v1';
export const SOLO_PLAYER_ID = 'solo-player';
export const SOLO_ROOM_ID = 'SOLO';

export class SoloSession {
  public readonly room: SicBoRoom;
  private readonly store: KeyValueStore | null;
  private readonly onMessage: (msg: ServerMessage) => void;
  private ready = false;
  private disposed = false;

  constructor(
    onMessage: (msg: ServerMessage) => void,
    store: KeyValueStore | null = null,
    name = 'Player',
  ) {
    this.onMessage = onMessage;
    this.store = store;

    const deliver = (msg: ServerMessage) => {
      if (this.disposed) return;
      this.persist(msg);
      this.onMessage(msg);
    };
    this.room = new SicBoRoom(SOLO_ROOM_ID, { sendToPlayer: (_id, msg) => deliver(msg), broadcast: deliver });

    this.room.addPlayer(SOLO_PLAYER_ID, name);
    const saved = this.loadSavedBankroll();
    if (saved !== null) this.room.setBankroll(SOLO_PLAYER_ID, saved);
    this.ready = true;
  }

  private loadSavedBankroll(): number | null {
    try {
      const raw = this.store?.getItem(SOLO_STORAGE_KEY);
      if (raw === null || raw === undefined) return null;
      const n = Number(raw);
      return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
    } catch {
      return null;
    }
  }

  /**
   * Persist balance after every state change. While the dice roll the stake is already
   * deducted (it is "at risk"); otherwise open bets are refundable so they count too.
   */
  private persist(msg: ServerMessage): void {
    if (!this.ready || !this.store) return;
    if (msg.type !== 'room:state' && msg.type !== 'round:settled') return;
    const seat = msg.room.seats[0];
    if (!seat || !seat.occupied) return;
    const stake = Object.values(seat.bets).reduce((s, v) => s + v, 0);
    const rolling = msg.room.phase === 'shaking' || msg.room.phase === 'settling';
    const value = rolling ? seat.bankroll : seat.bankroll + stake;
    try {
      this.store.setItem(SOLO_STORAGE_KEY, String(value));
    } catch {
      // storage full / disabled: play on without persistence
    }
  }

  /** Same message vocabulary as the WebSocket client; multiplayer-only messages are ignored. */
  public send(msg: ClientMessage): void {
    if (this.disposed) return;
    const id = SOLO_PLAYER_ID;
    switch (msg.type) {
      case 'bet:place':
        this.room.placeBet(id, msg.betId, msg.chip);
        break;
      case 'bet:remove':
        this.room.removeBet(id, msg.betId, msg.chip);
        break;
      case 'bet:undo':
        this.room.undoBet(id);
        break;
      case 'bet:clear':
        this.room.clearBets(id);
        break;
      case 'bet:rebet':
        this.room.rebet(id);
        break;
      case 'bet:double':
        this.room.doubleBets(id);
        break;
      case 'player:rebuy':
        this.room.rebuyPlayer(id);
        break;
      case 'shake:hold_start':
        this.room.beginHoldShake(id);
        break;
      case 'shake:hold_end':
        this.room.endHoldShake(id);
        break;
      case 'shake:quick':
        this.room.quickShake(id);
        break;
      default:
        break; // seat:claim, join, player:rename — no-ops in solo
    }
  }

  /** Reset the balance to the starting bankroll (drops open bets). Ignored mid-roll. */
  public resetBalance(): void {
    this.room.setBankroll(SOLO_PLAYER_ID, SicBoRoom.STARTING_BANKROLL);
  }

  public dispose(): void {
    this.disposed = true;
    this.room.dispose();
  }
}
