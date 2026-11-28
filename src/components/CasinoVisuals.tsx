import React from 'react';
import type { ChipValue } from '../game/sicboRules';

const PIP_COORDS: Record<number, ReadonlyArray<[number, number]>> = {
  1: [[50, 50]],
  2: [
    [28, 28],
    [72, 72],
  ],
  3: [
    [26, 26],
    [50, 50],
    [74, 74],
  ],
  4: [
    [28, 28],
    [72, 28],
    [28, 72],
    [72, 72],
  ],
  5: [
    [26, 26],
    [74, 26],
    [50, 50],
    [26, 74],
    [74, 74],
  ],
  6: [
    [29, 24],
    [71, 24],
    [29, 50],
    [71, 50],
    [29, 76],
    [71, 76],
  ],
};

const DIE_FACE_DATA_URL_CACHE = new Map<number, string>();

function getDieFaceDataUrl(value: number): string | null {
  if (typeof document === 'undefined') return null;
  const face = value >= 1 && value <= 6 ? value : 1;
  const cached = DIE_FACE_DATA_URL_CACHE.get(face);
  if (cached) return cached;

  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Rounded ivory die face with soft bevel
  const pad = 5;
  const r = 22;
  const w = size - pad * 2;
  const h = size - pad * 2;

  ctx.beginPath();
  ctx.roundRect(pad, pad, w, h, r);
  const grad = ctx.createRadialGradient(size * 0.36, size * 0.32, 8, size * 0.5, size * 0.5, size * 0.72);
  grad.addColorStop(0, '#ffffff');
  grad.addColorStop(0.72, '#f7f1e3');
  grad.addColorStop(1, '#e4d8bf');
  ctx.fillStyle = grad;
  ctx.fill();

  ctx.lineWidth = 5;
  ctx.strokeStyle = '#b4a68b';
  ctx.stroke();

  // Inner specular rim
  ctx.beginPath();
  ctx.roundRect(pad + 3, pad + 3, w - 6, h - 6, r - 3);
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.75)';
  ctx.stroke();

  // High-contrast drilled pips
  const pips = PIP_COORDS[face] ?? PIP_COORDS[1];
  const isRed = face === 1 || face === 4;
  const pipRadius = face === 1 ? 20.5 : 14.5;

  for (const [px, py] of pips) {
    const cx = (px / 100) * size;
    const cy = (py / 100) * size;

    // Subtle upper rim bevel highlight
    ctx.beginPath();
    ctx.arc(cx, cy + 1.2, pipRadius + 1.2, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.65)';
    ctx.fill();

    // Crisp recessed pip fill
    ctx.beginPath();
    ctx.arc(cx, cy, pipRadius, 0, Math.PI * 2);
    ctx.fillStyle = isRed ? '#c81e1e' : '#0b101b';
    ctx.fill();

    // Inner depth shading
    const pipGrad = ctx.createRadialGradient(
      cx - pipRadius * 0.25,
      cy - pipRadius * 0.25,
      pipRadius * 0.15,
      cx,
      cy,
      pipRadius,
    );
    pipGrad.addColorStop(0, 'rgba(0, 0, 0, 0.28)');
    pipGrad.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = pipGrad;
    ctx.fill();
  }

  const url = canvas.toDataURL('image/png');
  DIE_FACE_DATA_URL_CACHE.set(face, url);
  return url;
}

export function MiniDieFaceSvg({
  value,
  size = 24,
  className = '',
}: {
  value: number;
  size?: number;
  className?: string;
}) {
  const face = value >= 1 && value <= 6 ? value : 1;
  const dataUrl = getDieFaceDataUrl(face);

  if (dataUrl) {
    return (
      <img
        src={dataUrl}
        width={size}
        height={size}
        alt=""
        aria-hidden="true"
        data-die-face={face}
        draggable={false}
        style={{ width: size, height: size }}
        className={`shrink-0 select-none pointer-events-none block ${className}`}
      />
    );
  }

  const pips = PIP_COORDS[face] ?? PIP_COORDS[1];
  const isRed = face === 1 || face === 4;
  const r = face === 1 ? 16 : 12;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 100 100"
      aria-hidden="true"
      data-die-face={face}
      className={`shrink-0 ${className}`}
    >
      <rect
        x="4"
        y="4"
        width="92"
        height="92"
        rx="18"
        fill="#ffffff"
        stroke="#b8ad96"
        strokeWidth="5"
      />
      {pips.map(([cx, cy], idx) => (
        <circle
          key={idx}
          cx={cx}
          cy={cy}
          r={r}
          fill={isRed ? '#cc1f1f' : '#090d16'}
        />
      ))}
    </svg>
  );
}

const CHIP_STYLES: Record<
  ChipValue,
  { fill: string; accent: string; ring: string; text: string; label: string }
> = {
  5: {
    fill: '#b91c1c',
    accent: '#fef2f2',
    ring: '#fca5a5',
    text: '#ffffff',
    label: '$5',
  },
  25: {
    fill: '#15803d',
    accent: '#ecfdf5',
    ring: '#86efac',
    text: '#ffffff',
    label: '$25',
  },
  100: {
    fill: '#18181b',
    accent: '#d4af37',
    ring: '#fde68a',
    text: '#fef3c7',
    label: '$100',
  },
  500: {
    fill: '#1d4ed8',
    accent: '#eff6ff',
    ring: '#93c5fd',
    text: '#ffffff',
    label: '$500',
  },
  1000: {
    fill: '#92400e',
    accent: '#fef3c7',
    ring: '#fbbf24',
    text: '#fef3c7',
    label: '$1K',
  },
};

export function CasinoChipSvg({
  value,
  size = 44,
}: {
  value: ChipValue;
  size?: number;
}) {
  const style = CHIP_STYLES[value];
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      aria-hidden="true"
      className="shrink-0"
    >
      <circle cx="32" cy="32" r="30" fill={style.fill} stroke="#0a0a0a" strokeWidth="2" />
      {/* Clay edge spots */}
      {[0, 45, 90, 135, 180, 225, 270, 315].map((deg) => (
        <rect
          key={deg}
          x="29"
          y="2"
          width="6"
          height="6"
          rx="1"
          fill={style.accent}
          transform={`rotate(${deg} 32 32)`}
        />
      ))}
      <circle
        cx="32"
        cy="32"
        r="21"
        fill="none"
        stroke={style.ring}
        strokeWidth="1.5"
        strokeDasharray="4 3"
      />
      <circle cx="32" cy="32" r="17" fill="rgba(0,0,0,0.28)" />
      <text
        x="32"
        y="36"
        textAnchor="middle"
        fill={style.text}
        fontSize={value >= 1000 ? '11.5' : value >= 100 ? '11.5' : '13'}
        fontWeight="700"
        fontFamily="JetBrains Mono, monospace"
      >
        {style.label}
      </text>
    </svg>
  );
}

export function formatChipAmount(amount: number): string {
  if (amount >= 1000) {
    const k = amount / 1000;
    return Number.isInteger(k) ? `$${k}K` : `$${k.toFixed(1)}K`;
  }
  return `$${amount}`;
}

export function PlacedChipBadge({ amount }: { amount: number }) {
  const color =
    amount >= 1000
      ? 'bg-[#92400e] border-[#fbbf24] text-[#fef3c7]'
      : amount >= 500
        ? 'bg-[#1d4ed8] border-[#93c5fd] text-white'
        : amount >= 100
          ? 'bg-[#18181b] border-[#d4af37] text-[#fef3c7]'
          : amount >= 25
            ? 'bg-[#15803d] border-[#86efac] text-white'
            : 'bg-[#b91c1c] border-[#fca5a5] text-white';

  return (
    <span
      className={`pointer-events-none inline-flex items-center justify-center rounded-full border px-1.5 min-w-[22px] h-[18px] text-[9px] font-mono-num font-bold shadow-[0_2px_6px_rgba(0,0,0,0.75)] ${color}`}
    >
      {formatChipAmount(amount)}
    </span>
  );
}
