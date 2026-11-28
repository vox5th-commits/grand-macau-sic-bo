import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Dices,
  Eye,
  EyeOff,
  HelpCircle,
  LayoutGrid,
  RefreshCw,
  RotateCcw,
  Trash2,
  Undo2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { CasinoAudioEngine } from './audio/casinoAudio';
import { CasinoChipSvg, MiniDieFaceSvg } from './components/CasinoVisuals';
import { RulesModal } from './components/RulesModal';
import { SeatStrip } from './components/SeatStrip';
import {
  SicBoBettingTable,
  type OtherSeatBetMarker,
} from './components/SicBoBettingTable';
import {
  SicBoDomeCanvas,
  type CameraPreset,
  type SicBoDomeHandle,
} from './components/SicBoDomeCanvas';
import type { PhysicsPoseSnapshot, RoomSnapshot } from './game/multiplayerTypes';
import { CHIP_DENOMINATIONS, type ChipValue } from './game/sicboRules';
import { useSicBoMultiplayer } from './hooks/useSicBoMultiplayer';
import { useSicBoSolo } from './hooks/useSicBoSolo';
import type { ShakerPhase } from './three/shakerPhysics';


type ActiveView = 'shaker' | 'table';

/** True on short landscape phones where the betting tab keeps a side-by-side dome. */
function useLandscapeBettingSplit(): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia('(orientation: landscape) and (max-height: 520px)');
    const apply = () => setOn(mq.matches);
    apply();
    mq.addEventListener('change', apply);
    return () => mq.removeEventListener('change', apply);
  }, []);
  return on;
}

const INITIAL_BANKROLL = 10000;

export default function App() {
  const domeRef = useRef<SicBoDomeHandle | null>(null);
  const audio = useMemo(() => new CasinoAudioEngine(), []);

  const [activeView, setActiveView] = useState<ActiveView>('shaker');
  const landscapeSplit = useLandscapeBettingSplit();
  const canvasSuspended = activeView === 'table' && !landscapeSplit;
  const [selectedChip, setSelectedChip] = useState<ChipValue>(100);
  const [isHoldingShake, setIsHoldingShake] = useState<boolean>(false);
  const [cameraPreset, setCameraPreset] = useState<CameraPreset>('table');
  const [coverMode, setCoverMode] = useState<boolean>(false);
  const [muted, setMuted] = useState<boolean>(false);
  const [rulesOpen, setRulesOpen] = useState<boolean>(false);

  const holdingRef = useRef(false);

  const handlePoseUpdate = useCallback((nextPhase: ShakerPhase, pose: PhysicsPoseSnapshot) => {
    domeRef.current?.applyRemotePose(nextPhase, pose);
  }, []);

  const handleRoundSettled = useCallback(
    (settledRoom: RoomSnapshot, settledYourSeat: number | null) => {
      if (settledYourSeat === null) return;
      const myPayout = settledRoom.lastSettlement?.seatPayouts.find(
        (p) => p.seatIndex === settledYourSeat,
      );
      if (myPayout && myPayout.totalReturn > 0) {
        audio.playWinChime(myPayout.netProfit >= 500);
      }
    },
    [audio],
  );

  // Build-time switch (vite --mode solo): the constant condition keeps hook order stable.
  // Solo runs the same room/physics locally; multiplayer talks to the WebSocket server.
  const mp = __SOLO__
    ? useSicBoSolo({ onPoseUpdate: handlePoseUpdate, onRoundSettled: handleRoundSettled })
    : useSicBoMultiplayer({ onPoseUpdate: handlePoseUpdate, onRoundSettled: handleRoundSettled });
  const resetBalance = mp.resetBalance;

  const room = mp.room;
  const phase = mp.phase;
  const isRolling = phase === 'shaking' || phase === 'settling';

  const mySeatObj = useMemo(() => {
    if (!room || mp.yourSeat === null) return null;
    return room.seats[mp.yourSeat] ?? null;
  }, [mp.yourSeat, room]);

  const bankroll = mySeatObj ? mySeatObj.bankroll : INITIAL_BANKROLL;
  const bets = useMemo(() => mySeatObj?.bets ?? {}, [mySeatObj]);
  const totalBet = useMemo(
    () => Object.values(bets).reduce((sum, amt) => sum + amt, 0),
    [bets],
  );
  const betCount = useMemo(
    () => Object.values(bets).filter((v) => v > 0).length,
    [bets],
  );

  const otherSeatBets = useMemo(() => {
    const map: Record<string, OtherSeatBetMarker[]> = {};
    if (!room) return map;
    for (const s of room.seats) {
      if (!s.occupied || s.seatIndex === mp.yourSeat) continue;
      for (const [betId, amount] of Object.entries(s.bets)) {
        if (amount <= 0) continue;
        if (!map[betId]) map[betId] = [];
        map[betId].push({
          seatIndex: s.seatIndex,
          color: s.color,
          name: s.name,
          amount,
        });
      }
    }
    return map;
  }, [mp.yourSeat, room]);

  const activeShakerName = useMemo(() => {
    if (!room || room.activeShakerSeat === null) return null;
    return room.seats[room.activeShakerSeat]?.name ?? null;
  }, [room]);

  const otherPlayerShaking =
    room !== null &&
    room.activeShakerSeat !== null &&
    room.activeShakerSeat !== mp.yourSeat;

  const isSpectator = room !== null && mp.yourSeat === null;

  const lastSettlement = room?.lastSettlement ?? null;
  const mySettlementPayout = useMemo(() => {
    if (!lastSettlement || mp.yourSeat === null) return null;
    return lastSettlement.seatPayouts.find((p) => p.seatIndex === mp.yourSeat) ?? null;
  }, [lastSettlement, mp.yourSeat]);

  const winningBetIds = useMemo(
    () => new Set(lastSettlement?.winningBetIds ?? []),
    [lastSettlement],
  );

  const rollHistory = room?.rollHistory ?? [];
  const canUndo = Boolean(mySeatObj?.canUndo);
  const rebetCost = mySeatObj?.rebetCost ?? 0;
  const canRebet =
    !isRolling && !isSpectator && rebetCost > 0 && bankroll + totalBet >= rebetCost;

  useEffect(() => {
    document.body.dataset.state = phase;
  }, [phase]);

  useEffect(() => {
    audio.preloadRaw();
    const unlockOnce = () => {
      audio.unlock();
    };
    window.addEventListener('pointerdown', unlockOnce, { once: true, passive: true });
    window.addEventListener('keydown', unlockOnce, { once: true });
    return () => {
      window.removeEventListener('pointerdown', unlockOnce);
      window.removeEventListener('keydown', unlockOnce);
      audio.dispose();
    };
  }, [audio]);

  const handlePlaceBet = useCallback(
    (betId: string) => {
      if (isRolling || isSpectator) return;
      audio.unlock();
      if (bankroll < selectedChip) return;
      audio.playChipClick();
      mp.placeBet(betId, selectedChip);
    },
    [audio, bankroll, isRolling, isSpectator, mp, selectedChip],
  );

  const handleRemoveBet = useCallback(
    (betId: string, e: React.MouseEvent) => {
      e.preventDefault();
      if (isRolling || isSpectator) return;
      const current = bets[betId] ?? 0;
      if (current <= 0) return;
      audio.playChipClick();
      mp.removeBet(betId, selectedChip);
    },
    [audio, bets, isRolling, isSpectator, mp, selectedChip],
  );

  const handleUndo = useCallback(() => {
    if (isRolling || isSpectator || !canUndo) return;
    audio.playChipClick();
    mp.undoBet();
  }, [audio, canUndo, isRolling, isSpectator, mp]);

  const handleClearBets = useCallback(() => {
    if (isRolling || isSpectator || totalBet === 0) return;
    audio.playChipClick();
    mp.clearBets();
  }, [audio, isRolling, isSpectator, mp, totalBet]);

  const handleRebet = useCallback(() => {
    if (!canRebet) return;
    audio.playChipClick();
    mp.rebet();
  }, [audio, canRebet, mp]);

  const handleDoubleBets = useCallback(() => {
    if (isRolling || isSpectator || totalBet === 0 || bankroll < totalBet) return;
    audio.playChipClick();
    mp.doubleBets();
  }, [audio, bankroll, isRolling, isSpectator, mp, totalBet]);

  const handleRebuy = useCallback(() => {
    if (isRolling || isSpectator) return;
    audio.playChipClick();
    mp.rebuy();
  }, [audio, isRolling, isSpectator, mp]);

  const handleQuickRoll = useCallback(() => {
    if (isRolling || isSpectator || otherPlayerShaking) return;
    audio.unlock();
    setActiveView('shaker');
    mp.quickShake();
  }, [audio, isRolling, isSpectator, mp, otherPlayerShaking]);

  const handleBeginHoldShake = useCallback(() => {
    if (isRolling || isSpectator || otherPlayerShaking || holdingRef.current) return;
    audio.unlock();
    holdingRef.current = true;
    setIsHoldingShake(true);
    mp.beginHoldShake();
  }, [audio, isRolling, isSpectator, mp, otherPlayerShaking]);

  const handleEndHoldShake = useCallback(() => {
    if (!holdingRef.current) return;
    holdingRef.current = false;
    setIsHoldingShake(false);
    mp.endHoldShake();
  }, [mp]);

  // Global release safety so releasing pointer outside button or losing focus stops hold
  useEffect(() => {
    const onGlobalRelease = () => {
      if (holdingRef.current) {
        handleEndHoldShake();
      }
    };
    window.addEventListener('pointerup', onGlobalRelease);
    window.addEventListener('pointercancel', onGlobalRelease);
    window.addEventListener('blur', onGlobalRelease);
    return () => {
      window.removeEventListener('pointerup', onGlobalRelease);
      window.removeEventListener('pointercancel', onGlobalRelease);
      window.removeEventListener('blur', onGlobalRelease);
    };
  }, [handleEndHoldShake]);

  const toggleMute = useCallback(() => {
    setMuted((prev) => {
      const next = !prev;
      audio.setMuted(next);
      return next;
    });
  }, [audio]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (rulesOpen) return;
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.code === 'Space') {
        e.preventDefault();
        if (!e.repeat && activeView === 'shaker') {
          handleBeginHoldShake();
        }
      } else if (e.key === 'm' || e.key === 'M') {
        toggleMute();
      } else if (e.key === '1') {
        setCameraPreset('table');
      } else if (e.key === '2') {
        setCameraPreset('closeup');
      } else if (e.key === '3') {
        setCameraPreset('overhead');
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space' && holdingRef.current) {
        e.preventDefault();
        handleEndHoldShake();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [activeView, handleBeginHoldShake, handleEndHoldShake, rulesOpen, toggleMute]);

  return (
    <div className="h-dvh w-screen flex flex-col bg-[#06120d] text-[#f5f0e6] overflow-hidden">
      {/* TOP CASINO HEADER */}
      <header className="shrink-0 h-10 sm:h-12 px-2 sm:px-5 flex items-center justify-between gap-1.5 sm:gap-2 border-b border-[#d4af37]/25 bg-[#081510] safe-t safe-x">
        <div className="flex items-center gap-2 min-w-0">
          <h1 className="font-display text-xs sm:text-base font-bold tracking-wider text-[#f5d061] whitespace-nowrap truncate">
            <span className="sm:hidden">{__SOLO__ ? 'SIC BO' : 'MACAU SIC BO'}</span>
            <span className="hidden sm:inline">GRAND MACAU SIC BO</span>
          </h1>
          {__SOLO__ && (
            <span
              data-testid="solo-badge"
              className="shrink-0 rounded border border-[#d4af37]/50 bg-[#0d261c] px-1.5 py-0.5 text-[9px] font-bold tracking-widest text-[#f5d061]"
            >
              SOLO
            </span>
          )}
          <span className="hidden md:inline text-xs text-[#9cb0a6] whitespace-nowrap">
            · 8인 실시간 다이사이
          </span>
        </div>

        {/* Live Tabular Metrics */}
        <div className="flex items-center gap-3 sm:gap-5 shrink-0">
          <div className="flex items-baseline gap-1">
            <span className="hidden sm:inline text-[10px] uppercase tracking-wider text-[#9cb0a6]">
              Bankroll
            </span>
            <span
              data-testid="bankroll-value"
              className="font-mono-num text-sm sm:text-base font-bold text-[#f5f0e6]"
            >
              {isSpectator ? '관전 중' : `$${bankroll.toLocaleString()}`}
            </span>
            {!isSpectator && bankroll < 500 && !isRolling && (
              <button
                type="button"
                onClick={handleRebuy}
                className="ml-1 px-2 py-0.5 text-[10px] font-semibold rounded bg-[#d4af37] text-[#08120e] hover:bg-[#eab308] transition-colors whitespace-nowrap"
              >
                +$5K
              </button>
            )}
          </div>

          <div className="flex items-baseline gap-1">
            <span className="text-[10px] uppercase tracking-wider text-[#9cb0a6]">Bet</span>
            <span
              data-testid="total-bet-value"
              className="font-mono-num text-xs sm:text-sm font-semibold text-[#f5d061]"
            >
              ${totalBet.toLocaleString()}
            </span>
          </div>
        </div>

        {/* Audio & Rules */}
        <div className="flex items-center gap-1.5 shrink-0">
          {resetBalance && (
            <button
              type="button"
              data-testid="solo-reset-btn"
              disabled={isRolling}
              onClick={() => {
                if (window.confirm('잔액을 $10,000으로 초기화할까요? (진행 중인 베팅도 취소됩니다)')) {
                  resetBalance();
                }
              }}
              aria-label="잔액 초기화"
              title="잔액 $10,000으로 초기화"
              className="min-h-10 min-w-10 inline-flex items-center justify-center rounded border border-white/15 bg-[#0d2219] text-[#d5e0da] hover:text-white hover:border-[#d4af37]/50 disabled:opacity-40 transition-colors"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
          )}
          <button
            type="button"
            onClick={toggleMute}
            aria-label={muted ? 'Unmute sound' : 'Mute sound'}
            className="min-h-10 min-w-10 inline-flex items-center justify-center rounded border border-white/15 bg-[#0d2219] text-[#d5e0da] hover:text-white hover:border-[#d4af37]/50 transition-colors"
          >
            {muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
          </button>

          <button
            type="button"
            onClick={() => setRulesOpen(true)}
            aria-label="Open Sic Bo rules and payouts"
            className="min-h-10 min-w-10 inline-flex items-center justify-center rounded border border-white/15 bg-[#0d2219] text-[#d5e0da] hover:text-white hover:border-[#d4af37]/50 transition-colors"
          >
            <HelpCircle className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* REAL-TIME 8-PLAYER SEAT STRIP */}
      {room && !__SOLO__ && (
        <SeatStrip
          roomId={mp.roomId}
          seats={room.seats}
          yourSeat={mp.yourSeat}
          activeShakerSeat={room.activeShakerSeat}
          spectatorCount={room.spectatorCount}
          isRolling={isRolling}
          onClaimSeat={mp.claimSeat}
          onRename={mp.renamePlayer}
          onSwitchRoom={mp.switchRoom}
        />
      )}

      {/* SCREEN MODE SWITCHER (SEPARATE SHAKER & BETTING TABLE VIEWS) */}
      <nav
        aria-label="Game Views"
        className="shrink-0 px-2 sm:px-3 py-0.5 sm:py-1.5 bg-[#05100b] border-b border-[#d4af37]/20 flex items-center justify-center gap-2 safe-x"
      >
        <div className="w-full max-w-[460px] grid grid-cols-2 gap-1 p-0.5 sm:p-1 rounded-lg bg-[#091c15] border border-[#d4af37]/25">
          <button
            type="button"
            data-testid="tab-shaker"
            onClick={() => setActiveView('shaker')}
            className={`min-h-10 sm:min-h-[40px] flex items-center justify-center gap-1.5 sm:gap-2 rounded-md text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap ${
              activeView === 'shaker'
                ? 'bg-[#d4af37] text-[#08120e] shadow-sm'
                : 'text-[#c3d1ca] hover:text-white hover:bg-white/5'
            }`}
          >
            <Dices className="w-4 h-4 shrink-0" />
            <span>3D 쉐이커</span>
          </button>

          <button
            type="button"
            data-testid="tab-betting"
            disabled={isRolling}
            onClick={() => setActiveView('table')}
            className={`min-h-10 sm:min-h-[40px] flex items-center justify-center gap-1.5 sm:gap-2 rounded-md text-xs sm:text-sm font-semibold transition-colors whitespace-nowrap disabled:opacity-50 ${
              activeView === 'table'
                ? 'bg-[#d4af37] text-[#08120e] shadow-sm'
                : 'text-[#c3d1ca] hover:text-white hover:bg-white/5'
            }`}
          >
            <LayoutGrid className="w-4 h-4 shrink-0" />
            <span>
              베팅 테이블{totalBet > 0 ? ` · $${totalBet.toLocaleString()}` : ''}
            </span>
          </button>
        </div>
      </nav>

      {/* Transient error notice if room action rejected */}
      {mp.errorMsg && (
        <div
          role="alert"
          className="shrink-0 bg-[#4c1d1d] border-b border-[#f87171]/40 px-3 py-1.5 text-center text-xs text-[#fecaca]"
        >
          {mp.errorMsg}
        </div>
      )}

      {/* MAIN WORKSPACE: 3D SHAKER KEPT MOUNTED + SEPARATE BETTING TABLE OVERLAY */}
      <div className="stage-stack relative flex-1 min-h-0 flex flex-col overflow-hidden">
        {/* VIEW 1: 3D dome stays mounted. Full-size in shaker view. Hidden on the
            portrait betting tab (landscape phones keep a side-by-side preview). */}
        <main
          aria-hidden={activeView !== 'shaker' && !landscapeSplit}
          data-testid="stage-dome"
          className={
            activeView === 'shaker'
              ? 'relative flex-1 min-h-0 w-full overflow-hidden'
              : 'stage-dome-compact stage-dome-hidden-portrait relative w-full overflow-hidden md:absolute md:inset-0 md:h-auto md:min-h-0 md:max-h-none md:opacity-0 md:pointer-events-none'
          }
        >
          <SicBoDomeCanvas
            ref={domeRef}
            cameraPreset={cameraPreset}
            coverMode={coverMode}
            remoteSynced
            suspended={canvasSuspended}
            audio={audio}
            onPhaseChange={() => {}}
            onSettled={() => {}}
          />

          {/* Camera & Cover Floating Controls (Top-Left) */}
          <div className={`absolute top-1.5 left-1.5 sm:top-2.5 sm:left-2.5 z-10 flex flex-wrap items-center gap-1 ${activeView !== 'shaker' ? 'max-md:hidden' : ''}`}>
            <div className="flex items-center bg-[#06140f]/90 rounded-md p-0.5 border border-[#d4af37]/30">
              {(['table', 'closeup', 'overhead'] as const).map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => {
                    setCameraPreset(preset);
                    domeRef.current?.setCameraPreset(preset);
                  }}
                  className={`px-2.5 py-1.5 text-[11px] font-medium rounded transition-colors whitespace-nowrap ${
                    cameraPreset === preset
                      ? 'bg-[#d4af37] text-[#08120e] font-semibold'
                      : 'text-[#b6c5bd] hover:text-white'
                  }`}
                >
                  {preset === 'closeup' ? '확대' : preset === 'overhead' ? '위' : '기본'}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setCoverMode((c) => !c)}
              aria-label={coverMode ? 'Switch to clear dome' : 'Switch to pro cover'}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md text-[11px] font-medium border transition-colors whitespace-nowrap ${
                coverMode
                  ? 'border-[#d4af37] bg-[#0d241b]/95 text-[#f5d061]'
                  : 'border-[#d4af37]/30 bg-[#06140f]/90 text-[#d5e0da] hover:border-[#d4af37]/60'
              }`}
            >
              {coverMode ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
              <span>{coverMode ? '가림막' : '투명 돔'}</span>
            </button>
          </div>

          {/* Settled Result Card (Top-Right) */}
          {lastSettlement && phase === 'settled' && (
            <div
              data-testid="settled-result-card"
              className="pointer-events-none absolute top-2.5 right-2.5 z-10 rounded-md border border-[#d4af37]/55 bg-[#07140f]/95 px-3 py-2 shadow-xl"
            >
              <div className="flex items-center gap-2">
                <div className="flex items-center gap-1">
                  <MiniDieFaceSvg value={lastSettlement.dice[0]} size={24} />
                  <MiniDieFaceSvg value={lastSettlement.dice[1]} size={24} />
                  <MiniDieFaceSvg value={lastSettlement.dice[2]} size={24} />
                </div>
                <div className="border-l border-white/15 pl-2 leading-tight">
                  <div className="flex items-baseline gap-1.5">
                    <span
                      data-testid="settled-total"
                      className="font-mono-num text-base font-bold text-[#f5f0e6]"
                    >
                      {lastSettlement.total}
                    </span>
                    <span className="text-[11px] font-bold tracking-wide text-[#f5d061]">
                      {lastSettlement.classification}
                    </span>
                  </div>
                  <div
                    className={`font-mono-num text-[11px] font-semibold ${
                      mySettlementPayout && mySettlementPayout.totalReturn > 0
                        ? 'text-[#4ade80]'
                        : 'text-[#9cb0a6]'
                    }`}
                  >
                    {mySettlementPayout
                      ? mySettlementPayout.totalReturn > 0
                        ? `당첨 +$${mySettlementPayout.totalReturn.toLocaleString()}`
                        : '미당첨'
                      : '프리 롤'}
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Recent Roll Strip */}
          {rollHistory.length > 0 && (
            <aside
              aria-label="Recent roll history"
              className="pointer-events-none absolute bottom-2.5 left-2.5 right-2.5 z-10 flex items-center gap-1.5 overflow-x-auto casino-scroll"
            >
              {rollHistory.slice(0, 6).map((item, idx) => (
                <div
                  key={`${item.timestamp}-${idx}`}
                  className={`shrink-0 flex items-center gap-1.5 rounded border px-2 py-1 text-[11px] bg-[#07140f]/90 ${
                    idx === 0 ? 'border-[#d4af37]/60' : 'border-white/15 opacity-75'
                  }`}
                >
                  <MiniDieFaceSvg value={item.dice[0]} size={16} />
                  <MiniDieFaceSvg value={item.dice[1]} size={16} />
                  <MiniDieFaceSvg value={item.dice[2]} size={16} />
                  <span className="font-mono-num font-bold text-[#f5f0e6]">{item.total}</span>
                  <span
                    className={`text-[10px] font-bold ${
                      item.classification === 'TRIPLE'
                        ? 'text-[#f5d061]'
                        : item.classification === 'BIG'
                          ? 'text-[#f87171]'
                          : 'text-[#60a5fa]'
                    }`}
                  >
                    {item.classification}
                  </span>
                </div>
              ))}
            </aside>
          )}
        </main>

        {/* SHAKER VIEW BOTTOM THUMB CONTROL BAR */}
        {activeView === 'shaker' && (
          <footer className="shrink-0 border-t border-[#d4af37]/35 bg-[#071710] px-2 sm:px-3 py-1.5 sm:py-2.5 space-y-1.5 sm:space-y-2 safe-x safe-b">
            <div className="max-w-[680px] mx-auto flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <span className="text-[#9cb0a6] truncate">
                  {isSpectator
                    ? '관전 모드 · 상단 빈 좌석을 누르면 착석합니다'
                    : totalBet > 0
                      ? `현재 베팅 ${betCount}곳 · $${totalBet.toLocaleString()}`
                      : '베팅 없이 바로 주사위 테스트 가능'}
                </span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {canRebet && totalBet === 0 && (
                  <button
                    type="button"
                    onClick={handleRebet}
                    className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-[#d4af37]/40 bg-[#0d261c] text-xs font-medium text-[#f5d061] hover:bg-[#143729] transition-colors whitespace-nowrap"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>재베팅</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={isRolling}
                  onClick={() => setActiveView('table')}
                  className="px-3 py-1.5 rounded border border-white/20 bg-[#0d261c] text-xs font-semibold text-[#f5f0e6] hover:border-[#d4af37]/60 disabled:opacity-45 transition-colors whitespace-nowrap"
                >
                  베팅 테이블
                </button>
              </div>
            </div>

            <div className="max-w-[680px] mx-auto">
              <button
                type="button"
                data-testid="shake-roll-btn"
                disabled={
                  mp.status !== 'connected' ||
                  isSpectator ||
                  otherPlayerShaking ||
                  phase === 'settling'
                }
                onPointerDown={handleBeginHoldShake}
                onPointerUp={handleEndHoldShake}
                onPointerCancel={handleEndHoldShake}
                className={`w-full min-h-[52px] rounded-lg font-display text-sm sm:text-base font-bold tracking-wider transition-colors select-none touch-none ${
                  isHoldingShake
                    ? 'bg-[#facc15] text-[#08120e] shadow-[0_0_24px_rgba(250,204,21,0.55)]'
                    : phase === 'settling' || otherPlayerShaking || isSpectator || mp.status !== 'connected'
                      ? 'bg-[#5c4f24] text-[#d6ccb2] cursor-not-allowed'
                      : 'bg-[#d4af37] text-[#08120e] hover:bg-[#eab308] active:bg-[#facc15] shadow-[0_4px_18px_rgba(212,175,55,0.35)]'
                }`}
              >
                {mp.status !== 'connected'
                  ? '테이블 서버 연결 중...'
                  : isSpectator
                    ? '빈 좌석 선택 후 플레이 가능'
                    : isHoldingShake
                      ? '회전 중... 손을 떼면 멈춥니다'
                      : otherPlayerShaking
                        ? `${activeShakerName || '다른 플레이어'}님이 흔드는 중...`
                        : phase === 'shaking'
                          ? 'SHAKING...'
                          : phase === 'settling'
                            ? '주사위 안착 중...'
                            : 'SHAKE DICE · 누르고 있으면 계속 회전'}
              </button>
            </div>
          </footer>
        )}

        {/* VIEW 2: DEDICATED SEPARATE BETTING TABLE SCREEN */}
        {activeView === 'table' && (
          <section
            aria-label="Dedicated Sic Bo Betting Table"
            className="stage-table-panel relative flex-1 min-h-0 z-20 flex flex-col bg-[#06150f] md:absolute md:inset-0"
          >
            {lastSettlement && (
              <div
                data-testid="bet-tab-last-result"
                className="shrink-0 flex items-center justify-center gap-1.5 px-2 py-0.5 border-b border-[#d4af37]/25 bg-[#07140f] safe-x"
              >
                <MiniDieFaceSvg value={lastSettlement.dice[0]} size={16} />
                <MiniDieFaceSvg value={lastSettlement.dice[1]} size={16} />
                <MiniDieFaceSvg value={lastSettlement.dice[2]} size={16} />
                <span className="font-mono-num text-xs font-bold text-[#f5f0e6]">
                  {lastSettlement.total}
                </span>
                <span className="text-[10px] font-bold tracking-wide text-[#f5d061]">
                  {lastSettlement.classification}
                </span>
                {mySettlementPayout && (
                  <span
                    className={`font-mono-num text-[10px] font-semibold ${
                      mySettlementPayout.totalReturn > 0 ? 'text-[#4ade80]' : 'text-[#9cb0a6]'
                    }`}
                  >
                    {mySettlementPayout.totalReturn > 0
                      ? `+$${mySettlementPayout.totalReturn.toLocaleString()}`
                      : '미당첨'}
                  </span>
                )}
              </div>
            )}
            <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden casino-scroll px-1.5 sm:px-5 pt-0.5 sm:pt-2.5 pb-1 sm:pb-3">
              <SicBoBettingTable
                bets={bets}
                otherSeatBets={otherSeatBets}
                winningBetIds={winningBetIds}
                disabled={isRolling || isSpectator}
                onPlaceBet={handlePlaceBet}
                onRemoveBet={handleRemoveBet}
              />
            </div>

            {/* Pinned Mobile-Optimized Chip Rack & Actions */}
            <div className="shrink-0 border-t border-[#d4af37]/35 bg-[#071710] px-1.5 sm:px-3 py-1 sm:py-2.5 space-y-1 sm:space-y-2 safe-x safe-b">
              <div className="max-w-[960px] mx-auto flex items-center gap-1 sm:gap-2">
                {/* Chips */}
                <div
                  className="flex-1 min-w-0 flex items-center justify-between sm:justify-start sm:gap-2"
                  role="radiogroup"
                  aria-label="Chip denominations"
                >
                  {CHIP_DENOMINATIONS.map((chip) => {
                    const active = selectedChip === chip;
                    return (
                      <button
                        key={chip}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        aria-label={`Select $${chip} chip`}
                        disabled={isRolling || isSpectator}
                        onClick={() => {
                          audio.unlock();
                          audio.playChipClick();
                          setSelectedChip(chip);
                        }}
                        className={`relative rounded-full p-0.5 min-w-10 min-h-10 flex items-center justify-center transition-transform duration-150 ${
                          active
                            ? '-translate-y-0.5 sm:-translate-y-1 ring-2 ring-[#f5d061] shadow-[0_6px_14px_rgba(212,175,55,0.35)]'
                            : 'opacity-80 hover:opacity-100'
                        }`}
                      >
                        <span className="sm:hidden">
                          <CasinoChipSvg value={chip} size={40} />
                        </span>
                        <span className="hidden sm:inline">
                          <CasinoChipSvg value={chip} size={38} />
                        </span>
                      </button>
                    );
                  })}
                </div>

                {/* Bet Edit Tools */}
                <div className="flex items-center gap-0.5 sm:gap-1.5 shrink-0">
                  <button
                    type="button"
                    disabled={isRolling || isSpectator || !canUndo}
                    onClick={handleUndo}
                    aria-label="취소"
                    className="min-h-10 min-w-10 sm:min-h-[38px] sm:min-w-0 sm:px-2.5 inline-flex items-center justify-center gap-1 rounded border border-white/15 bg-[#0c241b] text-xs font-medium text-[#e4ece8] hover:border-[#d4af37]/50 disabled:opacity-40 transition-colors whitespace-nowrap"
                  >
                    <Undo2 className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                    <span className="hidden sm:inline">취소</span>
                  </button>

                  <button
                    type="button"
                    disabled={isRolling || isSpectator || totalBet === 0}
                    onClick={handleClearBets}
                    aria-label="비우기"
                    className="min-h-10 min-w-10 sm:min-h-[38px] sm:min-w-0 sm:px-2.5 inline-flex items-center justify-center gap-1 rounded border border-white/15 bg-[#0c241b] text-xs font-medium text-[#e4ece8] hover:border-[#d4af37]/50 disabled:opacity-40 transition-colors whitespace-nowrap"
                  >
                    <Trash2 className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                    <span className="hidden sm:inline">비우기</span>
                  </button>

                  <button
                    type="button"
                    disabled={!canRebet}
                    onClick={handleRebet}
                    aria-label="재베팅"
                    className="min-h-10 min-w-10 sm:min-h-[38px] sm:min-w-0 sm:px-2.5 inline-flex items-center justify-center gap-1 rounded border border-white/15 bg-[#0c241b] text-xs font-medium text-[#e4ece8] hover:border-[#d4af37]/50 disabled:opacity-40 transition-colors whitespace-nowrap"
                  >
                    <RotateCcw className="w-4 h-4 sm:w-3.5 sm:h-3.5" />
                    <span className="hidden sm:inline">재베팅</span>
                  </button>

                  <button
                    type="button"
                    disabled={isRolling || isSpectator || totalBet === 0 || bankroll < totalBet}
                    onClick={handleDoubleBets}
                    aria-label="베팅 2배"
                    className="min-h-10 min-w-10 sm:min-h-[38px] sm:min-w-0 sm:px-2.5 inline-flex items-center justify-center rounded border border-white/15 bg-[#0c241b] text-xs font-mono-num font-bold text-[#f5d061] hover:border-[#d4af37]/50 disabled:opacity-40 transition-colors whitespace-nowrap"
                  >
                    2×
                  </button>
                </div>
              </div>

              {/* Action Row: Back to Shaker or Roll Immediately */}
              <div className="max-w-[960px] mx-auto grid grid-cols-2 gap-1.5 sm:gap-2">
                <button
                  type="button"
                  onClick={() => setActiveView('shaker')}
                  className="min-h-11 sm:min-h-[46px] px-2 rounded-lg border border-[#d4af37]/50 bg-[#0d261c] text-xs sm:text-sm font-semibold text-[#f5f0e6] hover:bg-[#143729] transition-colors whitespace-nowrap"
                >
                  <span className="sm:hidden">쉐이커로</span>
                  <span className="hidden sm:inline">쉐이커 화면으로 (직접 흔들기)</span>
                </button>

                <button
                  type="button"
                  data-testid="table-roll-btn"
                  disabled={
                    mp.status !== 'connected' ||
                    isRolling ||
                    isSpectator ||
                    otherPlayerShaking
                  }
                  onClick={handleQuickRoll}
                  className="min-h-11 sm:min-h-[46px] px-2 rounded-lg font-display text-xs sm:text-sm font-bold tracking-wider bg-[#d4af37] text-[#08120e] hover:bg-[#eab308] active:bg-[#ca8a04] disabled:opacity-60 shadow-[0_4px_16px_rgba(212,175,55,0.35)] transition-colors whitespace-nowrap"
                >
                  {totalBet > 0 ? (
                    <>
                      <span className="sm:hidden">굴리기 (${totalBet.toLocaleString()})</span>
                      <span className="hidden sm:inline">
                        베팅 완료 · 바로 굴리기 (${totalBet.toLocaleString()})
                      </span>
                    </>
                  ) : (
                    '바로 굴리기'
                  )}
                </button>
              </div>
            </div>
          </section>
        )}
      </div>

      <RulesModal open={rulesOpen} onClose={() => setRulesOpen(false)} />
    </div>
  );
}
