import type { DiceRoll } from './sicboRules';
import type { CollisionEvent, ShakerPhase } from '../three/shakerPhysics';

export type { CollisionEvent };

export const MAX_SEATS = 8;

export const SEAT_COLORS: ReadonlyArray<string> = [
  '#f5d061', // Seat 1: Gold
  '#ef4444', // Seat 2: Crimson
  '#34d399', // Seat 3: Emerald
  '#60a5fa', // Seat 4: Sapphire
  '#fb923c', // Seat 5: Amber
  '#2dd4bf', // Seat 6: Teal
  '#f472b6', // Seat 7: Rose
  '#cbd5e1', // Seat 8: Platinum
];

export interface DieTransform {
  p: [number, number, number];
  q: [number, number, number, number];
}

export interface PhysicsPoseSnapshot {
  plateX?: number;
  plateY: number;
  plateZ?: number;
  dice: [DieTransform, DieTransform, DieTransform];
  /** Filtered collision events since the previous pose (30 Hz multi / same path in solo). */
  hits?: CollisionEvent[];
}

export interface SeatSnapshot {
  seatIndex: number;
  occupied: boolean;
  playerId: string | null;
  name: string;
  color: string;
  bankroll: number;
  bets: Record<string, number>;
  lastReturn: number;
  canUndo: boolean;
  rebetCost: number;
}

export interface RollHistoryEntry {
  dice: DiceRoll;
  total: number;
  classification: 'SMALL' | 'BIG' | 'TRIPLE';
  timestamp: number;
}

export interface SeatPayoutSummary {
  seatIndex: number;
  name: string;
  totalStake: number;
  totalReturn: number;
  netProfit: number;
}

export interface ServerSettlementSummary {
  dice: DiceRoll;
  total: number;
  isTriple: boolean;
  classification: 'SMALL' | 'BIG' | 'TRIPLE';
  winningBetIds: string[];
  seatPayouts: SeatPayoutSummary[];
}

export interface RoomSnapshot {
  roomId: string;
  phase: ShakerPhase;
  activeShakerSeat: number | null;
  spectatorCount: number;
  seats: SeatSnapshot[];
  rollHistory: RollHistoryEntry[];
  lastSettlement: ServerSettlementSummary | null;
  pose: PhysicsPoseSnapshot;
}

export type ClientMessage =
  | { type: 'join'; roomId?: string; name?: string }
  | { type: 'seat:claim'; seatIndex: number }
  | { type: 'player:rename'; name: string }
  | { type: 'player:rebuy' }
  | { type: 'bet:place'; betId: string; chip: number }
  | { type: 'bet:remove'; betId: string; chip: number }
  | { type: 'bet:undo' }
  | { type: 'bet:clear' }
  | { type: 'bet:rebet' }
  | { type: 'bet:double' }
  | { type: 'shake:hold_start' }
  | { type: 'shake:hold_end' }
  | { type: 'shake:quick' };

export type ServerMessage =
  | { type: 'welcome'; playerId: string; yourSeat: number | null; room: RoomSnapshot }
  | { type: 'room:state'; room: RoomSnapshot }
  | { type: 'physics:pose'; phase: ShakerPhase; pose: PhysicsPoseSnapshot }
  | { type: 'round:settled'; room: RoomSnapshot }
  | { type: 'error'; message: string };
