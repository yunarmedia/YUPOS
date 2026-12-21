import React, { useId } from 'react';

/**
 * Logo YUPOS — concept B: huruf Y ruang-negatif di dalam struk kasir
 * bergerigi (geometri dari concept-b-symbol.svg, viewBox 256).
 *
 * Varian warna mengikuti konteks latar, dipilih lewat prop `darkText`
 * yang sudah ada (API pemanggil tidak berubah):
 * - Latar gelap (sidebar, panel login, splash): struk gradasi kuning,
 *   Y navy — kontras maksimum di atas gradasi biru brand.
 * - Latar terang (header form login): struk gradasi biru brand
 *   (#1D4ED8 → #172554), Y gradasi kuning.
 * Struknya sendiri adalah mark-nya, jadi tidak ada tile tambahan yang
 * mengecilkan simbol di ukuran kecil.
 */

// Batas geometri asli: x 44–212, y 30–212 (tengah 128,121).
export const YUPOS_RECEIPT_PATH =
  'M64 30h128a20 20 0 0 1 20 20v146l-14 16-14-16-14 16-14-16-14 16-14-16-14 16-14-16-14 16-14-16-14 16-14-16V50a20 20 0 0 1 20-20Z';
export const YUPOS_Y_PATH = 'M76 64l36 46v56h32v-56l36-46h-32l-20 25-20-25Z';

export type YuposMarkVariant = 'onDark' | 'onLight';

interface YuposMarkProps {
  size?: number;
  variant?: YuposMarkVariant;
  className?: string;
  /** Kelas animasi opsional untuk lapisan struk / huruf Y (dipakai splash). */
  receiptClassName?: string;
  yClassName?: string;
}

export const YuposMark: React.FC<YuposMarkProps> = ({
  size = 56,
  variant = 'onDark',
  className = '',
  receiptClassName = '',
  yClassName = '',
}) => {
  const uid = useId().replace(/[^a-zA-Z0-9]/g, '');
  const receiptGradientId = `yupos-receipt-${uid}`;
  const yGradientId = `yupos-y-${uid}`;
  const sheenGradientId = `yupos-sheen-${uid}`;
  const onDark = variant === 'onDark';

  return (
    <svg
      viewBox="29 22 198 198"
      width={size}
      height={size}
      className={className}
      role="img"
      aria-label="YUPOS"
      xmlns="http://www.w3.org/2000/svg"
    >
      <defs>
        <linearGradient id={receiptGradientId} x1="0" y1="0" x2="1" y2="1">
          {onDark ? (
            <>
              <stop offset="0" stopColor="#fde047" />
              <stop offset="0.55" stopColor="#facc15" />
              <stop offset="1" stopColor="#f59e0b" />
            </>
          ) : (
            <>
              <stop offset="0" stopColor="#2563eb" />
              <stop offset="0.55" stopColor="#1d4ed8" />
              <stop offset="1" stopColor="#172554" />
            </>
          )}
        </linearGradient>
        <linearGradient id={yGradientId} x1="0" y1="0" x2="0" y2="1">
          {onDark ? (
            <>
              <stop offset="0" stopColor="#1e3a8a" />
              <stop offset="1" stopColor="#172554" />
            </>
          ) : (
            <>
              <stop offset="0" stopColor="#fde047" />
              <stop offset="1" stopColor="#f59e0b" />
            </>
          )}
        </linearGradient>
        <linearGradient id={sheenGradientId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#ffffff" stopOpacity="0.28" />
          <stop offset="0.45" stopColor="#ffffff" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path className={receiptClassName} d={YUPOS_RECEIPT_PATH} fill={`url(#${receiptGradientId})`} />
      <path d={YUPOS_RECEIPT_PATH} fill={`url(#${sheenGradientId})`} aria-hidden="true" />
      <path className={yClassName} d={YUPOS_Y_PATH} fill={`url(#${yGradientId})`} />
    </svg>
  );
};

interface YuposLogoProps {
  size?: number;
  showWordmark?: boolean;
  darkText?: boolean;
  className?: string;
}

export const YuposLogo: React.FC<YuposLogoProps> = ({
  size = 56,
  showWordmark = false,
  darkText = false,
  className = '',
}) => (
  <div className={`flex items-center gap-3 ${className}`}>
    <div
      className="shrink-0"
      style={{
        width: size,
        height: size,
        filter: darkText
          ? 'drop-shadow(0 6px 14px rgba(29, 78, 216, 0.35))'
          : 'drop-shadow(0 6px 14px rgba(2, 6, 23, 0.35))',
      }}
    >
      <YuposMark size={size} variant={darkText ? 'onLight' : 'onDark'} />
    </div>
    {showWordmark && (
      <div className="min-w-0 leading-none">
        <div className={`text-2xl font-black tracking-[-0.04em] ${darkText ? 'text-slate-950' : 'text-white'}`}>
          YUPOS<span className="text-yellow-400">.</span>
        </div>
        <div className={`mt-1 text-[10px] font-bold tracking-[0.12em] uppercase ${darkText ? 'text-slate-500' : 'text-yellow-200/80'}`}>
          One Pos For Everything
        </div>
      </div>
    )}
  </div>
);
