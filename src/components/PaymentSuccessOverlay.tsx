import React, { useEffect } from 'react';

export interface PaymentSuccessInfo {
  method: string;
  itemCount: number;
  total: number;
  changeAmount?: number;
}

interface PaymentSuccessOverlayProps {
  info: PaymentSuccessInfo;
  onClose: () => void;
}

const formatRp = (num: number) =>
  new Intl.NumberFormat('id-ID', { style: 'currency', currency: 'IDR', minimumFractionDigits: 0 }).format(num);

/**
 * Overlay "Pembayaran Berhasil": kartu pop membal, lingkaran hijau
 * berdenyut, centang SVG tergambar. Hilang otomatis ±1,8 detik atau
 * diketuk untuk tutup — tidak memblokir transaksi berikutnya.
 * Animasi didefinisikan di premium-ui.css (hormati prefers-reduced-motion).
 */
export const PaymentSuccessOverlay: React.FC<PaymentSuccessOverlayProps> = ({ info, onClose }) => {
  useEffect(() => {
    const timer = window.setTimeout(onClose, 1800);
    return () => window.clearTimeout(timer);
  }, [onClose]);

  const methodLabel =
    info.method === 'Cash' ? 'Tunai' : info.method === 'QRIS' ? 'QRIS / Transfer' : info.method === 'Shopeefood' ? 'ShopeeFood' : info.method === 'Gofood' ? 'GoFood' : info.method === 'Grabfood' ? 'GrabFood' : info.method;

  return (
    <div
      className="yupos-success-overlay"
      role="status"
      aria-live="polite"
      onClick={onClose}
    >
      <div className="yupos-success-card">
        <div className="yupos-success-check" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
            <path d="M20 6 9 17l-5-5" />
          </svg>
        </div>
        <h3 className="text-[22px] font-extrabold tracking-tight text-slate-900">Pembayaran Berhasil</h3>
        <p className="mt-1.5 text-sm font-medium text-slate-500">
          {methodLabel} · {info.itemCount} item
        </p>
        <div className="mt-3.5 text-[30px] font-extrabold tracking-tight text-emerald-600">
          {formatRp(info.total)}
        </div>
        {info.changeAmount != null && info.changeAmount > 0 && (
          <p className="mt-1 text-[13.5px] font-semibold text-slate-600">
            Kembalian: {formatRp(info.changeAmount)}
          </p>
        )}
      </div>
    </div>
  );
};
