import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import compression from 'compression';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { WebSocket, WebSocketServer } from 'ws';
import type { ClientMessage, ServerMessage } from './src/game/multiplayerTypes';
import { SicBoRoom } from './src/server/sicboRoom';

const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';
const MAX_ROOMS = 100;

interface ClientSession {
  playerId: string;
  roomId: string;
  ws: WebSocket;
}

function sanitizeRoomId(raw?: string): string {
  if (typeof raw !== 'string') return 'MACAU-VIP';
  const clean = raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '')
    .slice(0, 16);
  return clean || 'MACAU-VIP';
}

async function startServer() {
  const app = express();
  const server = http.createServer(app);
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: 4096,
  });

  const rooms = new Map<string, SicBoRoom>();
  const sessions = new Map<WebSocket, ClientSession>();
  const playerSockets = new Map<string, WebSocket>();

  function getOrCreateRoom(roomId: string): SicBoRoom | null {
    const existing = rooms.get(roomId);
    if (existing) return existing;
    if (rooms.size >= MAX_ROOMS) return null;

    const roomClients = new Set<string>();
    const room = new SicBoRoom(roomId, {
      sendToPlayer: (playerId, msg) => {
        const ws = playerSockets.get(playerId);
        if (ws && ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify(msg));
        }
      },
      broadcast: (msg) => {
        const payload = JSON.stringify(msg);
        for (const [ws, sess] of sessions.entries()) {
          if (sess.roomId === roomId && ws.readyState === WebSocket.OPEN) {
            ws.send(payload);
          }
        }
      },
    });
    void roomClients;
    rooms.set(roomId, room);
    return room;
  }

  function cleanupRoomIfEmpty(roomId: string): void {
    const room = rooms.get(roomId);
    if (room && room.isEmpty() && roomId !== 'MACAU-VIP') {
      room.dispose();
      rooms.delete(roomId);
    }
  }

  // Room and bankroll state lives only in memory (this Map). Nothing is written to disk;
  // a restart starts a fresh table. MACAU-VIP is kept even when empty.
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      rooms: rooms.size,
      players: sessions.size,
    });
  });

  wss.on('connection', (ws, req) => {
    const reqUrl = new URL(req.url || '/ws', `http://${req.headers.host || 'localhost'}`);
    const initialRoomId = sanitizeRoomId(reqUrl.searchParams.get('room') || undefined);
    const initialName = reqUrl.searchParams.get('name') || undefined;

    const playerId = crypto.randomUUID();
    const room = getOrCreateRoom(initialRoomId);
    if (!room) {
      const err: ServerMessage = { type: 'error', message: '서버 방 최대 개수에 도달했습니다.' };
      ws.send(JSON.stringify(err));
      ws.close();
      return;
    }

    sessions.set(ws, { playerId, roomId: initialRoomId, ws });
    playerSockets.set(playerId, ws);
    room.addPlayer(playerId, initialName);

    ws.on('message', (rawData) => {
      const session = sessions.get(ws);
      if (!session) return;

      let msg: ClientMessage;
      try {
        msg = JSON.parse(rawData.toString('utf8')) as ClientMessage;
      } catch {
        return;
      }
      if (!msg || typeof msg !== 'object' || typeof msg.type !== 'string') return;

      if (msg.type === 'join') {
        const nextRoomId = sanitizeRoomId(msg.roomId);
        if (nextRoomId !== session.roomId) {
          const prevRoom = rooms.get(session.roomId);
          prevRoom?.removePlayer(session.playerId);
          cleanupRoomIfEmpty(session.roomId);

          const nextRoom = getOrCreateRoom(nextRoomId);
          if (!nextRoom) {
            ws.send(JSON.stringify({ type: 'error', message: '방 생성 한도를 초과했습니다.' }));
            return;
          }
          session.roomId = nextRoomId;
          nextRoom.addPlayer(session.playerId, msg.name);
        } else if (typeof msg.name === 'string') {
          rooms.get(session.roomId)?.renamePlayer(session.playerId, msg.name);
        }
        return;
      }

      const activeRoom = rooms.get(session.roomId);
      if (!activeRoom) return;

      switch (msg.type) {
        case 'seat:claim':
          if (typeof msg.seatIndex === 'number') {
            activeRoom.claimSeat(session.playerId, msg.seatIndex);
          }
          break;
        case 'player:rename':
          if (typeof msg.name === 'string') {
            activeRoom.renamePlayer(session.playerId, msg.name);
          }
          break;
        case 'player:rebuy':
          activeRoom.rebuyPlayer(session.playerId);
          break;
        case 'bet:place':
          if (typeof msg.betId === 'string' && typeof msg.chip === 'number') {
            activeRoom.placeBet(session.playerId, msg.betId, msg.chip);
          }
          break;
        case 'bet:remove':
          if (typeof msg.betId === 'string' && typeof msg.chip === 'number') {
            activeRoom.removeBet(session.playerId, msg.betId, msg.chip);
          }
          break;
        case 'bet:undo':
          activeRoom.undoBet(session.playerId);
          break;
        case 'bet:clear':
          activeRoom.clearBets(session.playerId);
          break;
        case 'bet:rebet':
          activeRoom.rebet(session.playerId);
          break;
        case 'bet:double':
          activeRoom.doubleBets(session.playerId);
          break;
        case 'shake:hold_start':
          activeRoom.beginHoldShake(session.playerId);
          break;
        case 'shake:hold_end':
          activeRoom.endHoldShake(session.playerId);
          break;
        case 'shake:quick':
          activeRoom.quickShake(session.playerId);
          break;
      }
    });

    ws.on('close', () => {
      const session = sessions.get(ws);
      if (!session) return;
      sessions.delete(ws);
      playerSockets.delete(session.playerId);
      const roomObj = rooms.get(session.roomId);
      roomObj?.removePlayer(session.playerId);
      cleanupRoomIfEmpty(session.roomId);
    });
  });

  if (!IS_PROD) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      // Skip already-compressed media; gzip JS/CSS/HTML (cheap, helps the 1.2 MB bundle).
      app.use(
        compression({
          filter: (req, res) => {
            if (/\.(?:wav|mp3|hdr|png|jpe?g|webp|ico)$/i.test(req.path)) return false;
            return compression.filter(req, res);
          },
        }),
      );
      app.use(
        express.static(distDir, {
          fallthrough: true,
          setHeaders: (res, filePath) => {
            if (filePath.endsWith('.hdr')) res.type('application/octet-stream');
            if (filePath.endsWith('.wav')) res.type('audio/wav');
            // Hashed Vite assets can be cached; index.html must revalidate.
            if (filePath.includes(`${path.sep}assets${path.sep}`)) {
              res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
            }
          },
        }),
      );
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Grand Macau Sic Bo server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
