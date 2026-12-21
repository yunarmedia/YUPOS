import React, { useEffect, useState } from 'react';
import { CheckCircle2, RefreshCw, Rocket, Sparkles, X } from 'lucide-react';

const YUPOS_RELEASE_VERSION = '2.3.9';
const YUPOS_BUILD_ID = import.meta.env.VITE_BUILD_ID || YUPOS_RELEASE_VERSION;
const YUPOS_BUILD_KEY = 'yupos_last_seen_build';

// Hanya berisi perubahan pada release ini. Fitur dari release sebelumnya tidak diulang.
const CHANGELOG = [
  'Biaya tambahan: Kasir dapat menambahkan biaya lain ke Transaksi, misalnya topping, ukuran lebih besar, tambahan item, atau biaya layanan, beserta nominalnya.',
  'Kategori item: kategori dapat ditambahkan sendiri, misalnya Minuman, Makanan Ringan, Hidangan Penutup, dan Topping.',
  'Struk: nama item, catatan, alamat, dan teks panjang kini otomatis pindah ke baris berikutnya agar tidak terpotong.',
  'Tata letak Struk: nama usaha, alamat, nomor telepon, pesan penutup, dan tulisan Powered by YUPOS tetap rata tengah, meskipun teksnya panjang.',
  'Printer Struk: karakter yang tidak didukung, seperti tanda • dan tanda kutip khusus, kini otomatis diganti dengan karakter yang dapat dicetak.',
];

async function hardRefreshYupos() {
  try {
    localStorage.setItem(YUPOS_BUILD_KEY, YUPOS_BUILD_ID);
    if ('serviceWorker' in navigator) {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(registrations.map((registration) => registration.unregister()));
    }
    if ('caches' in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map((key) => caches.delete(key)));
    }
  } catch (error) { console.warn('YUPOS hard refresh cleanup warning:', error); }
  finally {
    const url = new URL(window.location.href);
    url.searchParams.set('yupos_refresh', Date.now().toString());
    window.location.replace(url.toString());
  }
}

export const UpdateNotice: React.FC = () => {
  const [visible, setVisible] = useState(false); const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    const lastSeenBuild = localStorage.getItem(YUPOS_BUILD_KEY);
    if (lastSeenBuild !== YUPOS_BUILD_ID) setVisible(true);
  }, []);

  const dismiss = () => {
    localStorage.setItem(YUPOS_BUILD_KEY, YUPOS_BUILD_ID);
    setVisible(false);
  };

  const refresh = async () => { if (refreshing) return; setRefreshing(true); await hardRefreshYupos(); };
  if (!visible) return null;

  return (
    <div className="yupos-update-overlay" role="presentation">
      <div className="yupos-update-card" role="dialog" aria-modal="true" aria-labelledby="yupos-update-title">
        <div className="yupos-update-hero">
          <div className="yupos-update-rocket" aria-hidden="true"><Rocket className="w-8 h-8" strokeWidth={2.4} /></div>
          <div className="yupos-update-spark spark-one"><Sparkles className="w-4 h-4" /></div><div className="yupos-update-spark spark-two"><Sparkles className="w-3 h-3" /></div>
          <div className="yupos-update-orbit orbit-one" /><div className="yupos-update-orbit orbit-two" /><div className="yupos-update-wave wave-one" /><div className="yupos-update-wave wave-two" />
        </div>
        <button type="button" className="yupos-update-close" onClick={dismiss} aria-label="Tutup informasi pembaruan"><X className="w-4 h-4" /></button>
        <div className="yupos-update-body">
          <div className="yupos-update-heading-row"><div><div className="yupos-update-eyebrow">Pembaruan Aplikasi</div><h2 id="yupos-update-title" className="yupos-update-title">YUPOS Telah Diperbarui</h2></div><span className="yupos-update-version">V{YUPOS_RELEASE_VERSION}</span></div>
          <p className="yupos-update-description">Berikut perubahan pada versi ini. Perubahan dari versi sebelumnya tidak ditampilkan lagi.</p>
          <div className="yupos-update-list">{CHANGELOG.map((item,index)=><div className="yupos-update-item" key={item}><span className="yupos-update-number">{index+1}</span><span>{item}</span></div>)}</div>
          <button type="button" onClick={refresh} disabled={refreshing} className="yupos-update-refresh"><RefreshCw className={`w-5 h-5 ${refreshing?'animate-spin':''}`} /><span>{refreshing?'Memuat ulang...':'Muat Ulang'}</span></button>
          <div className="yupos-update-note"><CheckCircle2 className="w-4 h-4" /><span>Muat ulang akan membersihkan data sementara aplikasi dan membuka versi YUPOS terbaru.</span></div>
        </div>
      </div>
    </div>
  );
};
