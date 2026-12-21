import React from 'react';
import { YuposMark } from './YuposLogo';

/**
 * Splash screen YUPOS — murni lapisan visual di atas proses boot
 * (auth check + hydrate + verifikasi lisensi di main.tsx/AuthBootstrap).
 * Animasi didefinisikan di premium-ui.css (.yupos-splash-*):
 * struk "tercetak" turun, huruf Y muncul, wordmark fade-slide per huruf,
 * bar loading gradasi biru-kuning. prefers-reduced-motion = statis.
 */
interface SplashScreenProps {
  /** true saat boot selesai: splash fade-out lalu di-unmount oleh main.tsx. */
  leaving?: boolean;
  /** Teks status di bawah bar loading. */
  statusText?: string;
}

const WORDMARK = ['Y', 'U', 'P', 'O', 'S'];

export const SplashScreen: React.FC<SplashScreenProps> = ({ leaving = false, statusText = 'Menyiapkan kasir…' }) => (
  <div
    className={`yupos-splash${leaving ? ' yupos-splash-leaving' : ''}`}
    role="status"
    aria-label="Memuat YUPOS"
  >
    <div className="yupos-splash-glow yupos-splash-glow-yellow" aria-hidden="true" />
    <div className="yupos-splash-glow yupos-splash-glow-blue" aria-hidden="true" />
    <div className="yupos-splash-dots" aria-hidden="true" />

    <div className="yupos-splash-center">
      <div className="yupos-splash-mark">
        <div className="yupos-splash-print">
          <YuposMark size={118} variant="onDark" yClassName="yupos-splash-y" />
        </div>
        <div className="yupos-splash-shadow" aria-hidden="true" />
      </div>

      <div className="yupos-splash-wordmark" aria-hidden="true">
        {WORDMARK.map((letter, index) => (
          <span
            key={letter + index}
            className="yupos-splash-letter"
            style={{ animationDelay: `${300 + index * 60}ms` }}
          >
            {letter}
          </span>
        ))}
        <span className="yupos-splash-letter yupos-splash-letter-dot" style={{ animationDelay: '620ms' }}>
          .
        </span>
      </div>
      <p className="yupos-splash-tagline">Satu POS untuk Semua</p>

      <div className="yupos-splash-bar" aria-hidden="true">
        <div className="yupos-splash-bar-fill" />
      </div>
      <p className="yupos-splash-status">{statusText}</p>
    </div>
  </div>
);
