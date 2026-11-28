import React, { useEffect } from 'react';
import { X } from 'lucide-react';

interface RulesModalProps {
  open: boolean;
  onClose: () => void;
}

const PAYOUT_ROWS: ReadonlyArray<{
  bet: string;
  rule: string;
  payout: string;
}> = [
  { bet: 'Small (小) / Big (大)', rule: 'Sum 4–10 (Small) or 11–17 (Big). Loses on any Triple.', payout: '1 : 1' },
  { bet: 'Odd (單) / Even (雙)', rule: 'Odd or Even total sum. Loses on any Triple.', payout: '1 : 1' },
  { bet: 'Single Die (單骰 1–6)', rule: 'Chosen number appears on 1, 2, or 3 dice.', payout: '1:1 / 2:1 / 3:1' },
  { bet: 'Two-Dice Combo (牌九)', rule: 'Both chosen numbers appear among the 3 dice.', payout: '6 : 1' },
  { bet: 'Total Sum (點數 9–12)', rule: 'Exact sum equals 9, 10, 11, or 12.', payout: '6 : 1' },
  { bet: 'Total Sum (8 / 13)', rule: 'Exact sum equals 8 or 13.', payout: '8 : 1' },
  { bet: 'Total Sum (7 / 14)', rule: 'Exact sum equals 7 or 14.', payout: '12 : 1' },
  { bet: 'Total Sum (6 / 15)', rule: 'Exact sum equals 6 or 15.', payout: '18 : 1' },
  { bet: 'Total Sum (5 / 16)', rule: 'Exact sum equals 5 or 16.', payout: '30 : 1' },
  { bet: 'Total Sum (4 / 17)', rule: 'Exact sum equals 4 or 17.', payout: '60 : 1' },
  { bet: 'Specific Double (對子)', rule: 'At least two dice show the chosen number.', payout: '10 : 1' },
  { bet: 'Any Triple (全圍)', rule: 'All three dice show any identical number.', payout: '30 : 1' },
  { bet: 'Specific Triple (圍骰)', rule: 'All three dice show the exact chosen number.', payout: '180 : 1' },
];

export function RulesModal({ open, onClose }: RulesModalProps) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="sicbo-rules-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl rounded-lg border border-[#d4af37]/50 bg-[#0b1813] text-[#f5f0e6] shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 py-3.5 border-b border-[#d4af37]/25 bg-[#07120e]">
          <h2 id="sicbo-rules-title" className="font-display text-lg font-bold tracking-wide text-[#f5d061]">
            Macau Sic Bo · Rules &amp; Payouts
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close rules"
            className="p-1.5 rounded text-[#a7b9b0] hover:text-white hover:bg-white/10 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-5 max-h-[75vh] overflow-y-auto casino-scroll space-y-4">
          <p className="text-sm text-[#c7d3cd] leading-relaxed">
            Three precision dice are shaken physically inside the sealed glass dome using real-time rigid-body dynamics.
            Open the <strong className="text-[#f5d061]">Betting Table</strong> tab to place chips (right-click to remove), then return to the{' '}
            <strong className="text-[#f5d061]">3D Shaker</strong> and press and hold{' '}
            <strong className="text-[#f5d061]">SHAKE DICE</strong> (or hold <strong className="text-[#f5d061]">Space</strong>) to keep spinning as long as you hold!
          </p>

          <table className="w-full text-left border-collapse text-xs sm:text-sm">
            <thead>
              <tr className="border-b border-[#d4af37]/30 text-[#d4af37]">
                <th className="py-2 pr-3 font-semibold">Bet Type</th>
                <th className="py-2 pr-3 font-semibold">Winning Condition</th>
                <th className="py-2 text-right font-semibold">Payout</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-white/10">
              {PAYOUT_ROWS.map((row) => (
                <tr key={row.bet}>
                  <td className="py-2 pr-3 font-medium text-[#f5f0e6] whitespace-nowrap">{row.bet}</td>
                  <td className="py-2 pr-3 text-[#b6c5bd]">{row.rule}</td>
                  <td className="py-2 text-right font-mono-num font-bold text-[#f5d061] whitespace-nowrap">
                    {row.payout}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          <div className="pt-2 border-t border-white/10 flex flex-wrap gap-x-5 gap-y-1 text-xs text-[#9cb0a6]">
            <span>Hold Space / Button: Continuous Shake</span>
            <span>·</span>
            <span>1 / 2 / 3: Camera Angle</span>
            <span>·</span>
            <span>M: Mute</span>
            <span>·</span>
            <span>Drag 3D Dome: Orbit View</span>
          </div>
        </div>
      </div>
    </div>
  );
}
