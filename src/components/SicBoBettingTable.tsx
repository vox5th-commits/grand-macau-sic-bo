import React from 'react';
import { DOMINO_PAIRS, SUM_ODDS } from '../game/sicboRules';
import { MiniDieFaceSvg, PlacedChipBadge } from './CasinoVisuals';

export interface OtherSeatBetMarker {
  seatIndex: number;
  color: string;
  name: string;
  amount: number;
}

interface SicBoBettingTableProps {
  bets: Record<string, number>;
  otherSeatBets?: Record<string, OtherSeatBetMarker[]>;
  winningBetIds: ReadonlySet<string>;
  disabled: boolean;
  onPlaceBet: (betId: string) => void;
  onRemoveBet: (betId: string, e: React.MouseEvent) => void;
}

export function SicBoBettingTable({
  bets,
  otherSeatBets,
  winningBetIds,
  disabled,
  onPlaceBet,
  onRemoveBet,
}: SicBoBettingTableProps) {
  const cellClasses = (betId: string, extra = '') => {
    const isWin = winningBetIds.has(betId);
    const hasBet = (bets[betId] ?? 0) > 0;
    return [
      'relative group flex flex-col items-center justify-center rounded-md border transition-colors duration-150 select-none touch-manipulation focus-visible:outline-2 focus-visible:outline-[#f5d061] focus-visible:z-10',
      disabled ? 'cursor-not-allowed' : 'cursor-pointer hover:bg-[#195e48]/85 active:bg-[#1e7157]',
      isWin
        ? 'bg-[#d4af37]/30 border-[#f5d061] shadow-[inset_0_0_16px_rgba(245,208,97,0.45)] z-10'
        : hasBet
          ? 'bg-[#14503d]/95 border-[#d4af37]/80'
          : 'bg-[#0a2b20]/95 border-[#d4af37]/30',
      extra,
    ].join(' ');
  };

  const renderChip = (betId: string) => {
    const amt = bets[betId];
    const others = otherSeatBets?.[betId];
    return (
      <>
        {amt ? (
          <div className="absolute -top-1 -right-0.5 z-20">
            <PlacedChipBadge amount={amt} />
          </div>
        ) : null}
        {others && others.length > 0 ? (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute bottom-0.5 left-0.5 z-20 flex items-center gap-0.5"
          >
            {others.slice(0, 4).map((o) => (
              <span
                key={o.seatIndex}
                title={`${o.name}: $${o.amount}`}
                className="w-1.5 h-1.5 rounded-full border border-black/70"
                style={{ backgroundColor: o.color }}
              />
            ))}
            {others.length > 4 && (
              <span className="text-[8px] font-mono-num font-bold text-[#d5e0da]">
                +{others.length - 4}
              </span>
            )}
          </div>
        ) : null}
      </>
    );
  };

  return (
    <div className="w-full max-w-[960px] mx-auto space-y-1 sm:space-y-2.5 pb-0.5">
      {/* SECTION 1: BIG / SMALL / ODD / EVEN — 4-up on phones to save a row */}
      <div className="grid grid-cols-4 sm:grid-cols-2 gap-1 sm:gap-2">
        <button
          type="button"
          disabled={disabled}
          data-bet-id="small"
          aria-label="Bet on Small 4 to 10 (1 to 1)"
          onClick={() => onPlaceBet('small')}
          onContextMenu={(e) => onRemoveBet('small', e)}
          className={cellClasses('small', 'min-h-11 sm:min-h-[64px] py-1 px-0.5 sm:py-2 sm:px-3')}
        >
          {renderChip('small')}
          <span className="font-display text-[11px] sm:text-xl font-bold tracking-wide text-[#f5f0e6] leading-tight">
            <span className="sm:hidden">小 SMALL</span>
            <span className="hidden sm:inline">SMALL · 小</span>
          </span>
          <span className="text-[9px] sm:text-xs font-mono-num text-[#d4af37] mt-0.5 whitespace-nowrap">
            <span className="sm:hidden">4–10 1:1</span>
            <span className="hidden sm:inline">4–10 · 1:1 (트리플 제외)</span>
          </span>
        </button>

        <button
          type="button"
          disabled={disabled}
          data-bet-id="big"
          aria-label="Bet on Big 11 to 17 (1 to 1)"
          onClick={() => onPlaceBet('big')}
          onContextMenu={(e) => onRemoveBet('big', e)}
          className={cellClasses('big', 'min-h-11 sm:min-h-[64px] py-1 px-0.5 sm:py-2 sm:px-3')}
        >
          {renderChip('big')}
          <span className="font-display text-[11px] sm:text-xl font-bold tracking-wide text-[#f5f0e6] leading-tight">
            <span className="sm:hidden">大 BIG</span>
            <span className="hidden sm:inline">BIG · 大</span>
          </span>
          <span className="text-[9px] sm:text-xs font-mono-num text-[#d4af37] mt-0.5 whitespace-nowrap">
            <span className="sm:hidden">11–17 1:1</span>
            <span className="hidden sm:inline">11–17 · 1:1 (트리플 제외)</span>
          </span>
        </button>

        <button
          type="button"
          disabled={disabled}
          data-bet-id="odd"
          aria-label="Bet on Odd (1 to 1)"
          onClick={() => onPlaceBet('odd')}
          onContextMenu={(e) => onRemoveBet('odd', e)}
          className={cellClasses(
            'odd',
            'min-h-11 sm:min-h-[48px] py-1 px-0.5 sm:py-1.5 sm:px-3 sm:flex-row sm:gap-2.5',
          )}
        >
          {renderChip('odd')}
          <span className="font-display text-[11px] sm:text-base font-bold text-[#f5f0e6] leading-tight">
            <span className="sm:hidden">單 홀</span>
            <span className="hidden sm:inline">ODD · 單 (홀)</span>
          </span>
          <span className="text-[9px] sm:text-xs font-mono-num text-[#d4af37]">1:1</span>
        </button>

        <button
          type="button"
          disabled={disabled}
          data-bet-id="even"
          aria-label="Bet on Even (1 to 1)"
          onClick={() => onPlaceBet('even')}
          onContextMenu={(e) => onRemoveBet('even', e)}
          className={cellClasses(
            'even',
            'min-h-11 sm:min-h-[48px] py-1 px-0.5 sm:py-1.5 sm:px-3 sm:flex-row sm:gap-2.5',
          )}
        >
          {renderChip('even')}
          <span className="font-display text-[11px] sm:text-base font-bold text-[#f5f0e6] leading-tight">
            <span className="sm:hidden">雙 짝</span>
            <span className="hidden sm:inline">EVEN · 雙 (짝)</span>
          </span>
          <span className="text-[9px] sm:text-xs font-mono-num text-[#d4af37]">1:1</span>
        </button>
      </div>

      {/* SECTION 2: TRIPLES */}
      <div className="rounded-md sm:rounded-lg border border-[#d4af37]/25 bg-[#072118] p-1 sm:p-2 space-y-1 sm:space-y-1.5">
        <div className="flex items-center justify-between px-0.5 sm:px-1">
          <span className="text-[10px] sm:text-[11px] font-semibold tracking-wider text-[#d4af37]">
            TRIPLE · 圍骰
          </span>
          <span className="text-[9px] sm:text-[11px] font-mono-num text-[#9cb0a6]">
            전면 30:1 · 지정 180:1
          </span>
        </div>

        <button
          type="button"
          disabled={disabled}
          data-bet-id="any_triple"
          aria-label="Bet on Any Triple (30 to 1)"
          onClick={() => onPlaceBet('any_triple')}
          onContextMenu={(e) => onRemoveBet('any_triple', e)}
          className={cellClasses('any_triple', 'w-full min-h-10 sm:min-h-[44px] py-1 px-2 sm:px-3 flex-row gap-2 sm:gap-3')}
        >
          {renderChip('any_triple')}
          <span className="font-display text-xs sm:text-sm font-bold tracking-wider text-[#f5f0e6]">
            ANY TRIPLE · 全圍
          </span>
          <span className="text-[11px] sm:text-xs font-mono-num font-bold text-[#f5d061]">30:1</span>
        </button>

        <div className="grid grid-cols-6 gap-1 sm:gap-1.5">
          {[1, 2, 3, 4, 5, 6].map((n) => {
            const id = `triple_${n}`;
            return (
              <button
                key={id}
                type="button"
                disabled={disabled}
                data-bet-id={id}
                aria-label={`Bet on Triple ${n} (180 to 1)`}
                onClick={() => onPlaceBet(id)}
                onContextMenu={(e) => onRemoveBet(id, e)}
                className={cellClasses(id, 'min-h-11 sm:min-h-[54px] py-1 px-0.5 gap-0.5')}
              >
                {renderChip(id)}
                <div className="flex items-center justify-center gap-px sm:gap-1">
                  <span className="contents sm:hidden">
                    <MiniDieFaceSvg value={n} size={14} />
                    <MiniDieFaceSvg value={n} size={14} />
                    <MiniDieFaceSvg value={n} size={14} />
                  </span>
                  <span className="hidden sm:contents">
                    <MiniDieFaceSvg value={n} size={22} />
                    <MiniDieFaceSvg value={n} size={22} />
                    <MiniDieFaceSvg value={n} size={22} />
                  </span>
                </div>
                <span className="text-[8px] sm:text-[10px] font-mono-num font-semibold text-[#d4af37]">
                  180:1
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* SECTION 3: SPECIFIC DOUBLES 1–6 */}
      <div className="rounded-md sm:rounded-lg border border-[#d4af37]/25 bg-[#072118] p-1 sm:p-2 space-y-1 sm:space-y-1.5">
        <div className="flex items-center justify-between px-0.5 sm:px-1">
          <span className="text-[10px] sm:text-[11px] font-semibold tracking-wider text-[#d4af37]">
            DOUBLE · 對子
          </span>
          <span className="text-[9px] sm:text-[11px] font-mono-num text-[#9cb0a6]">10:1</span>
        </div>
        <div className="grid grid-cols-6 gap-1 sm:gap-1.5">
          {[1, 2, 3, 4, 5, 6].map((n) => {
            const id = `double_${n}`;
            return (
              <button
                key={id}
                type="button"
                disabled={disabled}
                data-bet-id={id}
                aria-label={`Bet on Double ${n} (10 to 1)`}
                onClick={() => onPlaceBet(id)}
                onContextMenu={(e) => onRemoveBet(id, e)}
                className={cellClasses(id, 'min-h-11 sm:min-h-[50px] py-1 px-0.5 sm:px-2 sm:flex-row sm:gap-1.5')}
              >
                {renderChip(id)}
                <div className="flex items-center justify-center gap-px sm:gap-1.5">
                  <span className="contents sm:hidden">
                    <MiniDieFaceSvg value={n} size={16} />
                    <MiniDieFaceSvg value={n} size={16} />
                  </span>
                  <span className="hidden sm:contents">
                    <MiniDieFaceSvg value={n} size={24} />
                    <MiniDieFaceSvg value={n} size={24} />
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* SECTION 4: TOTAL SUMS 4–17 */}
      <div className="rounded-md sm:rounded-lg border border-[#d4af37]/25 bg-[#072118] p-1 sm:p-2 space-y-1 sm:space-y-1.5">
        <div className="flex items-center justify-between px-0.5 sm:px-1">
          <span className="text-[10px] sm:text-[11px] font-semibold tracking-wider text-[#d4af37]">
            TOTAL SUM · 합계
          </span>
          <span className="text-[9px] sm:text-[11px] font-mono-num text-[#9cb0a6]">6:1 – 60:1</span>
        </div>
        <div className="grid grid-cols-7 lg:grid-cols-14 gap-1 sm:gap-1.5">
          {Array.from({ length: 14 }, (_, idx) => idx + 4).map((total) => {
            const id = `sum_${total}`;
            const odds = SUM_ODDS[total];
            return (
              <button
                key={id}
                type="button"
                disabled={disabled}
                data-bet-id={id}
                aria-label={`Bet on Total ${total} (${odds} to 1)`}
                onClick={() => onPlaceBet(id)}
                onContextMenu={(e) => onRemoveBet(id, e)}
                className={cellClasses(id, 'min-h-11 sm:min-h-[50px] py-1')}
              >
                {renderChip(id)}
                <span className="font-display text-sm sm:text-base font-bold text-[#f5f0e6] leading-none">
                  {total}
                </span>
                <span className="text-[8px] sm:text-[10px] font-mono-num text-[#d4af37] mt-0.5 sm:mt-1">
                  {odds}:1
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* SECTION 5: DOMINO TWO-DICE COMBINATIONS */}
      <div className="rounded-md sm:rounded-lg border border-[#d4af37]/25 bg-[#072118] p-1 sm:p-2 space-y-1 sm:space-y-1.5">
        <div className="flex items-center justify-between px-0.5 sm:px-1">
          <span className="text-[10px] sm:text-[11px] font-semibold tracking-wider text-[#d4af37]">
            COMBINATION · 2개 조합
          </span>
          <span className="text-[9px] sm:text-[11px] font-mono-num text-[#9cb0a6]">6:1</span>
        </div>
        <div className="grid grid-cols-5 gap-1 sm:gap-1.5">
          {DOMINO_PAIRS.map(([a, b]) => {
            const id = `pair_${a}_${b}`;
            return (
              <button
                key={id}
                type="button"
                disabled={disabled}
                data-bet-id={id}
                aria-label={`Bet on Combo ${a} and ${b} (6 to 1)`}
                onClick={() => onPlaceBet(id)}
                onContextMenu={(e) => onRemoveBet(id, e)}
                className={cellClasses(id, 'min-h-11 sm:min-h-[50px] py-1 px-0.5 sm:px-2 sm:flex-row sm:gap-2')}
              >
                {renderChip(id)}
                <div className="flex items-center justify-center gap-px sm:gap-1">
                  <span className="contents sm:hidden">
                    <MiniDieFaceSvg value={a} size={16} />
                    <MiniDieFaceSvg value={b} size={16} />
                  </span>
                  <span className="hidden sm:contents">
                    <MiniDieFaceSvg value={a} size={25} />
                    <MiniDieFaceSvg value={b} size={25} />
                  </span>
                </div>
                <span className="text-[8px] sm:text-[10px] font-mono-num text-[#d4af37]">6:1</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* SECTION 6: SINGLE DIE NUMBERS 1–6 */}
      <div className="rounded-md sm:rounded-lg border border-[#d4af37]/25 bg-[#072118] p-1 sm:p-2 space-y-1 sm:space-y-1.5">
        <div className="flex items-center justify-between px-0.5 sm:px-1">
          <span className="text-[10px] sm:text-[11px] font-semibold tracking-wider text-[#d4af37]">
            SINGLE DIE · 단일 번호
          </span>
          <span className="text-[9px] sm:text-[11px] font-mono-num text-[#9cb0a6]">
            1개 1:1 · 2개 2:1 · 3개 3:1
          </span>
        </div>
        <div className="grid grid-cols-6 gap-1 sm:gap-1.5">
          {[1, 2, 3, 4, 5, 6].map((n) => {
            const id = `single_${n}`;
            return (
              <button
                key={id}
                type="button"
                disabled={disabled}
                data-bet-id={id}
                aria-label={`Bet on Single ${n} (1:1, 2:1, or 3:1)`}
                onClick={() => onPlaceBet(id)}
                onContextMenu={(e) => onRemoveBet(id, e)}
                className={cellClasses(id, 'min-h-11 sm:min-h-[52px] py-1 px-0.5 sm:px-2 sm:flex-row sm:gap-2')}
              >
                {renderChip(id)}
                <span className="contents sm:hidden"><MiniDieFaceSvg value={n} size={20} /></span>
                <span className="hidden sm:contents"><MiniDieFaceSvg value={n} size={28} /></span>
                <span className="text-[10px] sm:text-xs font-semibold text-[#f5f0e6]">#{n}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
