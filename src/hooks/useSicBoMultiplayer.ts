import { useCallback, useEffect, useRef, useState } from 'react';
import type {
  ClientMessage,
  PhysicsPoseSnapshot,
  RoomSnapshot,
  ServerMessage,
} from '../game/multiplayerTypes';
import type { ShakerPhase } from '../three/shakerPhysics';

export type ConnectionStatus = 'connecting' | 'connected' | 'reconnecting';

interface UseSicBoMultiplayerOptions {
  onPoseUpdate: (phase: ShakerPhase, pose: PhysicsPoseSnapshot) => void;
  onRoundSettled?: (room: RoomSnapshot, yourSeat: number | null) => void;
}

const STORAGE_NAME_KEY = 'sicbo_player_name';

function getInitialRoomAndName(): { roomId: string; name: string } {
  if (typeof window === 'undefined') {
    return { roomId: 'MACAU-VIP', name: '' };
  }
  const params = new URLSearchParams(window.location.search);
  const roomId = (params.get('room') || 'MACAU-VIP')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 16) || 'MACAU-VIP';
  const storedName = window.localStorage.getItem(STORAGE_NAME_KEY) || '';
  const name = (params.get('name') || storedName).trim().slice(0, 14);
  return { roomId, name };
}

export function useSicBoMultiplayer({
  onPoseUpdate,
  onRoundSettled,
}: UseSicBoMultiplayerOptions) {
  const initial = useRef(getInitialRoomAndName());
  const [roomId, setRoomId] = useState<string>(initial.current.roomId);
  const [playerName, setPlayerName] = useState<string>(initial.current.name);
  const [status, setStatus] = useState<ConnectionStatus>('connecting');
  const [playerId, setPlayerId] = useState<string | null>(null);
  const [yourSeat, setYourSeat] = useState<number | null>(null);
  const [room, setRoom] = useState<RoomSnapshot | null>(null);
  const [phase, setPhase] = useState<ShakerPhase>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const yourSeatRef = useRef<number | null>(null);
  yourSeatRef.current = yourSeat;
  const phaseRef = useRef<ShakerPhase>('idle');

  const callbacksRef = useRef({ onPoseUpdate, onRoundSettled });
  callbacksRef.current = { onPoseUpdate, onRoundSettled };

  const roomIdRef = useRef(roomId);
  roomIdRef.current = roomId;
  const playerNameRef = useRef(playerName);
  playerNameRef.current = playerName;

  useEffect(() => {
    let closedByUnmount = false;
    let reconnectTimer: number | null = null;
    let errorTimer: number | null = null;
    let backoffMs = 900;

    const syncPhase = (nextPhase: ShakerPhase) => {
      if (phaseRef.current !== nextPhase) {
        phaseRef.current = nextPhase;
        setPhase(nextPhase);
      }
    };

    const connect = () => {
      if (closedByUnmount) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const qs = new URLSearchParams();
      qs.set('room', roomIdRef.current);
      if (playerNameRef.current) {
        qs.set('name', playerNameRef.current);
      }
      const wsUrl = `${proto}//${window.location.host}/ws?${qs.toString()}`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        backoffMs = 900;
        setStatus('connected');
      };

      ws.onmessage = (event) => {
        let msg: ServerMessage;
        try {
          msg = JSON.parse(event.data as string) as ServerMessage;
        } catch {
          return;
        }

        switch (msg.type) {
          case 'welcome':
            setPlayerId(msg.playerId);
            setYourSeat(msg.yourSeat);
            yourSeatRef.current = msg.yourSeat;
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
            // High-frequency path: apply straight to 3D canvas; only notify React on discrete phase transition
            syncPhase(msg.phase);
            callbacksRef.current.onPoseUpdate(msg.phase, msg.pose);
            break;
          case 'round:settled':
            setRoom(msg.room);
            syncPhase('settled');
            callbacksRef.current.onPoseUpdate('settled', msg.room.pose);
            callbacksRef.current.onRoundSettled?.(msg.room, yourSeatRef.current);
            break;
          case 'error':
            setErrorMsg(msg.message);
            if (errorTimer) window.clearTimeout(errorTimer);
            errorTimer = window.setTimeout(() => setErrorMsg(null), 3500);
            break;
        }
      };

      ws.onclose = () => {
        wsRef.current = null;
        if (closedByUnmount) return;
        setStatus('reconnecting');
        reconnectTimer = window.setTimeout(connect, backoffMs);
        backoffMs = Math.min(3500, Math.round(backoffMs * 1.5));
      };
    };

    connect();

    return () => {
      closedByUnmount = true;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (errorTimer) window.clearTimeout(errorTimer);
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, []);

  const send = useCallback((msg: ClientMessage) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(msg));
    }
  }, []);

  const switchRoom = useCallback(
    (nextRaw: string) => {
      const clean =
        nextRaw
          .trim()
          .toUpperCase()
          .replace(/[^A-Z0-9_-]/g, '')
          .slice(0, 16) || 'MACAU-VIP';
      setRoomId(clean);
      const url = new URL(window.location.href);
      url.searchParams.set('room', clean);
      window.history.replaceState({}, '', url.toString());
      send({ type: 'join', roomId: clean, name: playerNameRef.current || undefined });
    },
    [send],
  );

  const renamePlayer = useCallback(
    (nextName: string) => {
      const clean = nextName.trim().slice(0, 14);
      if (!clean) return;
      setPlayerName(clean);
      try {
        window.localStorage.setItem(STORAGE_NAME_KEY, clean);
      } catch {
        // ignore storage quota
      }
      send({ type: 'player:rename', name: clean });
    },
    [send],
  );

  return {
    status,
    roomId,
    playerId,
    yourSeat,
    room,
    phase,
    errorMsg,
    switchRoom,
    renamePlayer,
    /** Solo-only (balance reset); not available when playing on the shared server. */
    resetBalance: null as (() => void) | null,
    claimSeat: (seatIndex: number) => send({ type: 'seat:claim', seatIndex }),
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
