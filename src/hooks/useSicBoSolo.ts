import { useCallback, useEffect, useRef, useState } from 'react';
import type { PhysicsPoseSnapshot, RoomSnapshot, ServerMessage } from '../game/multiplayerTypes';
import { SOLO_PLAYER_ID, SOLO_ROOM_ID, SoloSession } from '../game/soloSession';
import type { ShakerPhase } from '../three/shakerPhysics';
import type { ConnectionStatus } from './useSicBoMultiplayer';

interface UseSicBoSoloOptions {
  onPoseUpdate: (phase: ShakerPhase, pose: PhysicsPoseSnapshot) => void;
  onRoundSettled?: (room: RoomSnapshot, yourSeat: number | null) => void;
}

/**
 * Drop-in replacement for useSicBoMultiplayer with the same return shape, backed by a local
 * SoloSession instead of a WebSocket. Selected at build time (VITE_MODE / --mode solo).
 */
export function useSicBoSolo({ onPoseUpdate, onRoundSettled }: UseSicBoSoloOptions) {
  const [status] = useState<ConnectionStatus>('connected');
  const [yourSeat, setYourSeat] = useState<number | null>(null);
  const [room, setRoom] = useState<RoomSnapshot | null>(null);
  const [phase, setPhase] = useState<ShakerPhase>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const sessionRef = useRef<SoloSession | null>(null);
  const phaseRef = useRef<ShakerPhase>('idle');
  const callbacksRef = useRef({ onPoseUpdate, onRoundSettled });
  callbacksRef.current = { onPoseUpdate, onRoundSettled };

  useEffect(() => {
    let errorTimer: number | null = null;
    const syncPhase = (next: ShakerPhase) => {
      if (phaseRef.current !== next) {
        phaseRef.current = next;
        setPhase(next);
      }
    };

    const handle = (msg: ServerMessage) => {
      switch (msg.type) {
        case 'welcome':
          setYourSeat(msg.yourSeat);
          setRoom(msg.room);
          syncPhase(msg.room.phase);
          callbacksRef.current.onPoseUpdate(msg.room.phase, msg.room.pose);
          break;
        case 'room:state':
          setRoom(msg.room);
          syncPhase(msg.room.phase);
          if (msg.room.phase === 'idle' || msg.room.phase === 'settled') {
            callbacksRef.current.onPoseUpdate(msg.room.phase, msg.room.pose);
          }
          break;
        case 'physics:pose':
          syncPhase(msg.phase);
          callbacksRef.current.onPoseUpdate(msg.phase, msg.pose);
          break;
        case 'round:settled':
          setRoom(msg.room);
          syncPhase('settled');
          callbacksRef.current.onPoseUpdate('settled', msg.room.pose);
          callbacksRef.current.onRoundSettled?.(msg.room, 0);
          break;
        case 'error':
          setErrorMsg(msg.message);
          if (errorTimer) window.clearTimeout(errorTimer);
          errorTimer = window.setTimeout(() => setErrorMsg(null), 3500);
          break;
      }
    };

    let store: Storage | null = null;
    try {
      store = window.localStorage;
    } catch {
      store = null;
    }
    const session = new SoloSession(handle, store);
    sessionRef.current = session;

    return () => {
      if (errorTimer) window.clearTimeout(errorTimer);
      session.dispose();
      sessionRef.current = null;
    };
  }, []);

  const send = useCallback((msg: Parameters<SoloSession['send']>[0]) => {
    sessionRef.current?.send(msg);
  }, []);

  return {
    status,
    roomId: SOLO_ROOM_ID,
    playerId: SOLO_PLAYER_ID as string | null,
    yourSeat,
    room,
    phase,
    errorMsg,
    switchRoom: (_roomId: string) => {},
    renamePlayer: (_name: string) => {},
    claimSeat: (_seatIndex: number) => {},
    resetBalance: (() => sessionRef.current?.resetBalance()) as (() => void) | null,
    rebuy: () => send({ type: 'player:rebuy' }),
    placeBet: (betId: string, chip: number) => send({ type: 'bet:place', betId, chip }),
    removeBet: (betId: string, chip: number) => send({ type: 'bet:remove', betId, chip }),
    undoBet: () => send({ type: 'bet:undo' }),
    clearBets: () => send({ type: 'bet:clear' }),
    rebet: () => send({ type: 'bet:rebet' }),
    doubleBets: () => send({ type: 'bet:double' }),
    beginHoldShake: () => send({ type: 'shake:hold_start' }),
    endHoldShake: () => send({ type: 'shake:hold_end' }),
    quickShake: () => send({ type: 'shake:quick' }),
  };
}
