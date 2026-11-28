import React, { useState } from 'react';
import { Check, ChevronDown, DoorOpen, Pencil, Users } from 'lucide-react';
import type { SeatSnapshot } from '../game/multiplayerTypes';

interface SeatStripProps {
  roomId: string;
  seats: SeatSnapshot[];
  yourSeat: number | null;
  activeShakerSeat: number | null;
  spectatorCount: number;
  isRolling: boolean;
  onClaimSeat: (seatIndex: number) => void;
  onRename: (name: string) => void;
  onSwitchRoom: (roomId: string) => void;
}

export function SeatStrip({
  roomId,
  seats,
  yourSeat,
  activeShakerSeat,
  spectatorCount,
  isRolling,
  onClaimSeat,
  onRename,
  onSwitchRoom,
}: SeatStripProps) {
  const [editingName, setEditingName] = useState(false);
  const [nameDraft, setNameDraft] = useState('');
  const [editingRoom, setEditingRoom] = useState(false);
  const [roomDraft, setRoomDraft] = useState(roomId);
  const [seatsOpen, setSeatsOpen] = useState(false);

  const occupiedCount = seats.filter((s) => s.occupied).length;
  const yourSeatObj = yourSeat !== null ? seats[yourSeat] : null;

  const commitName = (e: React.FormEvent) => {
    e.preventDefault();
    if (nameDraft.trim()) {
      onRename(nameDraft.trim());
    }
    setEditingName(false);
  };

  const commitRoom = (e: React.FormEvent) => {
    e.preventDefault();
    if (roomDraft.trim()) {
      onSwitchRoom(roomDraft.trim());
    }
    setEditingRoom(false);
  };

  return (
    <section
      aria-label="8-Player Table Seats"
      className="shrink-0 bg-[#05110c] border-b border-[#d4af37]/20 px-2 sm:px-4 py-1 safe-x"
    >
      <div className="max-w-[1200px] mx-auto flex items-center gap-1.5 sm:gap-2">
        {/* Room & Active Players Summary */}
        <div className="shrink-0 flex items-center gap-1">
          {editingRoom ? (
            <form onSubmit={commitRoom} className="flex items-center gap-1">
              <label htmlFor="room-code-input" className="sr-only">
                Room code
              </label>
              <input
                id="room-code-input"
                type="text"
                value={roomDraft}
                onChange={(e) => setRoomDraft(e.target.value.toUpperCase())}
                maxLength={16}
                autoFocus
                className="w-24 h-7 px-2 rounded bg-[#0c241a] border border-[#d4af37] text-[11px] font-mono-num text-[#f5f0e6] uppercase outline-none"
              />
              <button
                type="submit"
                aria-label="Join room"
                className="h-7 px-2 rounded bg-[#d4af37] text-[#08120e] text-[11px] font-bold"
              >
                <Check className="w-3.5 h-3.5" />
              </button>
            </form>
          ) : (
            <button
              type="button"
              data-testid="room-badge-btn"
              onClick={() => {
                setRoomDraft(roomId);
                setEditingRoom(true);
              }}
              aria-label={`Current room ${roomId}, click to switch room`}
              className="h-7 inline-flex items-center gap-1.5 px-2 rounded border border-[#d4af37]/30 bg-[#0a2118] text-[11px] text-[#e4ece8] hover:border-[#d4af37]/70 transition-colors whitespace-nowrap"
            >
              <DoorOpen className="w-3 h-3 text-[#d4af37]" />
              <span className="font-mono-num font-semibold text-[#f5d061]">{roomId}</span>
              <span className="inline-flex items-center gap-0.5 text-[#9cb0a6]">
                <Users className="w-3 h-3" />
                {occupiedCount}/8
              </span>
              {spectatorCount > 0 && (
                <span className="text-[10px] text-[#9cb0a6]">+{spectatorCount}</span>
              )}
            </button>
          )}
        </div>

        {/* Mobile compact: your seat + expand toggle. Full rail always on sm+ or when expanded. */}
        <button
          type="button"
          data-testid="seat-strip-toggle"
          onClick={() => setSeatsOpen((v) => !v)}
          aria-expanded={seatsOpen}
          aria-label={seatsOpen ? '좌석 목록 접기' : '좌석 목록 펼치기'}
          className="sm:hidden shrink-0 h-8 min-w-8 inline-flex items-center gap-1 px-1.5 rounded border border-[#d4af37]/30 bg-[#0a2118] text-[11px] text-[#e4ece8]"
        >
          {yourSeatObj ? (
            <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: yourSeatObj.color }} />
          ) : null}
          <span className="font-mono-num text-[#f5d061]">{occupiedCount}/8</span>
          <ChevronDown className={`w-3.5 h-3.5 text-[#9cb0a6] transition-transform ${seatsOpen ? 'rotate-180' : ''}`} />
        </button>

        {/* 8-Seat Horizontal Rail */}
        <div
          data-testid="seat-strip"
          className={`flex-1 min-w-0 items-center gap-1 sm:gap-1.5 overflow-x-auto casino-scroll py-0.5 ${
            seatsOpen ? 'flex' : 'hidden sm:flex'
          }`}
        >
          {seats.map((seat) => {
            const isYou = seat.seatIndex === yourSeat;
            const isShakingNow = seat.seatIndex === activeShakerSeat;
            const totalSeatBet = Object.values(seat.bets).reduce((s, v) => s + v, 0);

            if (isYou && editingName) {
              return (
                <form
                  key={seat.seatIndex}
                  onSubmit={commitName}
                  className="shrink-0 flex items-center gap-1 h-7 px-1.5 rounded border border-[#f5d061] bg-[#0f2b20]"
                >
                  <label htmlFor="player-name-input" className="sr-only">
                    Your nickname
                  </label>
                  <input
                    id="player-name-input"
                    type="text"
                    value={nameDraft}
                    onChange={(e) => setNameDraft(e.target.value)}
                    maxLength={14}
                    autoFocus
                    className="w-20 bg-transparent text-[11px] text-[#f5f0e6] outline-none"
                  />
                  <button
                    type="submit"
                    aria-label="Save nickname"
                    className="text-[#f5d061] hover:text-white"
                  >
                    <Check className="w-3.5 h-3.5" />
                  </button>
                </form>
              );
            }

            if (!seat.occupied) {
              return (
                <button
                  key={seat.seatIndex}
                  type="button"
                  disabled={isRolling}
                  data-testid={`seat-btn-${seat.seatIndex}`}
                  onClick={() => onClaimSeat(seat.seatIndex)}
                  aria-label={`Claim empty seat ${seat.seatIndex + 1}`}
                  className="shrink-0 h-8 sm:h-7 px-2 rounded border border-dashed border-white/15 bg-[#081a13]/70 text-[11px] text-[#83998f] hover:border-[#d4af37]/60 hover:text-[#f5f0e6] disabled:opacity-45 transition-colors whitespace-nowrap"
                >
                  S{seat.seatIndex + 1} 빈 좌석
                </button>
              );
            }

            return (
              <button
                key={seat.seatIndex}
                type="button"
                data-testid={`seat-btn-${seat.seatIndex}`}
                onClick={() => {
                  if (isYou) {
                    setNameDraft(seat.name);
                    setEditingName(true);
                  }
                }}
                aria-label={
                  isYou
                    ? `Your seat ${seat.seatIndex + 1} (${seat.name}), click to edit nickname`
                    : `Seat ${seat.seatIndex + 1}: ${seat.name}`
                }
                className={`shrink-0 h-8 sm:h-7 px-2 rounded border flex items-center gap-1.5 text-[11px] transition-colors whitespace-nowrap ${
                  isShakingNow
                    ? 'border-[#facc15] bg-[#2a240c] text-[#fef08a]'
                    : isYou
                      ? 'border-[#f5d061]/80 bg-[#123628] text-[#f5f0e6]'
                      : 'border-white/15 bg-[#0a2118] text-[#d5e0da] cursor-default'
                }`}
              >
                <span
                  className="w-2 h-2 rounded-full shrink-0"
                  style={{ backgroundColor: seat.color }}
                />
                <span className="font-medium max-w-[78px] truncate">
                  {seat.name}
                </span>
                {isYou && <Pencil className="w-2.5 h-2.5 text-[#f5d061] shrink-0" />}
                {isShakingNow ? (
                  <span className="text-[10px] font-bold text-[#facc15]">흔드는 중</span>
                ) : totalSeatBet > 0 ? (
                  <span className="font-mono-num text-[10px] font-semibold text-[#f5d061]">
                    ${totalSeatBet >= 1000 ? `${(totalSeatBet / 1000).toFixed(1)}k` : totalSeatBet}
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
