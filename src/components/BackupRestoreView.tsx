import React, { useRef, useState } from 'react';
import { Archive, CheckCircle2, Database, Download, FileSpreadsheet, RefreshCcw, ShieldCheck, Upload } from 'lucide-react';
import { backupCounts, exportBin, exportSpreadsheet, parseBackupFile, restoreBackup, BackupPayload } from '../services/backupService';
import { migrationCounts, parseSqlitePosFile, restoreSqliteMigration, MigrationPayload } from '../services/posMigrationService';

interface Props { onShowToast: (msg: string, type: 'success' | 'error' | 'info' | 'warning') => void; }
type ImportPayload = { kind: 'yupos'; data: BackupPayload } | { kind: 'sqlite'; data: MigrationPayload };

export const BackupRestoreView: React.FC<Props> = ({ onShowToast }) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const [payload, setPayload] = useState<ImportPayload | null>(null);
  const [mode, setMode] = useState<'merge' | 'replace'>('merge');
  const [busy, setBusy] = useState(false);

  const chooseFile = async (file?: File) => {
    if (!file) return;
    setBusy(true);
    try {
      const name = file.name.toLowerCase();
      if (name.endsWith('.kasmdb') || name.endsWith('.sqlite') || name.endsWith('.sqlite3') || name.endsWith('.db')) {
        const parsed = await parseSqlitePosFile(file);
        setPayload({ kind: 'sqlite', data: parsed });
        onShowToast('Data dari aplikasi kasir lain terdeteksi dan siap dipindahkan.', 'success');
      } else {
        const parsed = await parseBackupFile(file);
        setPayload({ kind: 'yupos', data: parsed });
        onShowToast('File Backup terbaca dan siap dipulihkan.', 'success');
      }
    } catch (e) { onShowToast(e instanceof Error ? e.message : 'File belum dapat dibaca. Periksa format file, lalu coba lagi.', 'error'); }
    finally { setBusy(false); if (inputRef.current) inputRef.current.value = ''; }
  };

  const restore = async () => {
    if (!payload) return;
    const isSqlite = payload.kind === 'sqlite';
    if (mode === 'replace' && !window.confirm(isSqlite ? 'Mode Ganti akan mengganti data YUPOS dengan data hasil pemindahan. Lanjutkan?' : 'Mode Ganti akan mengganti data pada Akun Usaha ini dengan isi Backup. Lanjutkan?')) return;
    setBusy(true);
    try {
      if (isSqlite) await restoreSqliteMigration(payload.data, mode);
      else await restoreBackup(payload.data, mode);
      setPayload(null);
      onShowToast(isSqlite ? 'Data berhasil dipindahkan ke YUPOS.' : 'Data berhasil dipulihkan dan disinkronkan.', 'success');
      window.setTimeout(() => window.location.reload(), 500);
    } catch (e) { onShowToast(e instanceof Error ? e.message : 'Data belum berhasil dipulihkan. Periksa file dan koneksi Anda, lalu coba lagi.', 'error'); }
    finally { setBusy(false); }
  };

  const isSqlite = payload?.kind === 'sqlite';
  const counts = payload ? (isSqlite ? migrationCounts(payload.data) : backupCounts(payload.data)) : null;

  return <section className="bg-white rounded-3xl border border-slate-200 p-5 shadow-sm space-y-5">
    <div className="flex items-start gap-3"><div className="p-2.5 rounded-2xl bg-blue-50 text-blue-600"><Archive className="w-5 h-5" /></div><div><h3 className="font-black text-base text-slate-900">Backup & Pulihkan Data</h3><p className="text-xs text-slate-500 mt-1">Simpan Backup sebelum memperbarui aplikasi, atau pulihkan data dari Backup dan aplikasi kasir lain.</p></div></div>
    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
      <button type="button" onClick={() => { try { exportBin(); onShowToast('File Backup BIN berhasil dibuat.', 'success'); } catch (e) { onShowToast(e instanceof Error ? e.message : 'Backup belum berhasil dibuat. Coba lagi beberapa saat.', 'error'); } }} className="p-4 rounded-2xl border border-slate-200 hover:border-blue-300 hover:bg-blue-50 text-left flex items-center gap-3"><Download className="w-5 h-5 text-blue-600" /><span><b className="block text-xs">Unduh Backup BIN</b><small className="text-[11px] text-slate-500">Backup lengkap dalam format YUPOS.</small></span></button>
      <button type="button" onClick={() => { try { exportSpreadsheet(); onShowToast('File Excel Backup berhasil dibuat.', 'success'); } catch (e) { onShowToast(e instanceof Error ? e.message : 'File Excel belum berhasil dibuat. Coba lagi beberapa saat.', 'error'); } }} className="p-4 rounded-2xl border border-slate-200 hover:border-emerald-300 hover:bg-emerald-50 text-left flex items-center gap-3"><FileSpreadsheet className="w-5 h-5 text-emerald-600" /><span><b className="block text-xs">Ekspor Spreadsheet</b><small className="text-[11px] text-slate-500">File Excel berisi lembar Produk & Jasa, Transaksi, Pelanggan, dan data lain. Foto produk tidak disertakan di Excel; gunakan Backup .bin untuk salinan lengkap termasuk foto.</small></span></button>
    </div>
    <div className="p-4 rounded-2xl bg-slate-50 border border-dashed border-slate-300 space-y-3">
      <div className="flex items-center gap-2"><Upload className="w-4 h-4 text-slate-700" /><span className="text-xs font-black">Pulihkan atau Pindahkan Data</span></div>
      <input ref={inputRef} type="file" accept=".bin,.BIN,.xlsx,.XLSX,.xls,.XLS,.kasmdb,.KASMDB,.sqlite,.sqlite3,.db" onChange={(e) => void chooseFile(e.target.files?.[0])} className="block w-full text-xs" />
      <p className="text-[11px] text-slate-500">Mendukung Backup YUPOS (.bin/.xlsx) dan data aplikasi kasir tertentu (.kasmdb/.sqlite/.db). File dibaca langsung di perangkat ini.</p>
    </div>
    {payload && <div className="border border-blue-200 bg-blue-50/50 rounded-2xl p-4 space-y-4">
      <div className="flex items-center gap-2 text-blue-700"><CheckCircle2 className="w-4 h-4" /><span className="text-xs font-black">{isSqlite ? `Data aplikasi kasir lain terdeteksi: ${payload.data.source}` : 'Backup YUPOS terdeteksi'}</span></div>
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
        <div className="bg-white rounded-xl p-2 border border-blue-100"><b className="block text-sm">{counts?.products ?? 0}</b><span className="text-[10px] text-slate-500">Produk</span></div>
        <div className="bg-white rounded-xl p-2 border border-blue-100"><b className="block text-sm">{counts?.orders ?? 0}</b><span className="text-[10px] text-slate-500">Transaksi</span></div>
        <div className="bg-white rounded-xl p-2 border border-blue-100"><b className="block text-sm">{isSqlite ? counts?.expenses ?? 0 : counts?.expenses ?? 0}</b><span className="text-[10px] text-slate-500">Pengeluaran</span></div>
        <div className="bg-white rounded-xl p-2 border border-blue-100"><b className="block text-sm">{counts?.customers ?? 0}</b><span className="text-[10px] text-slate-500">Pelanggan</span></div>
        <div className="bg-white rounded-xl p-2 border border-blue-100"><b className="block text-sm">{isSqlite ? counts?.staff ?? 0 : 0}</b><span className="text-[10px] text-slate-500">Karyawan</span></div>
      </div>
      {isSqlite && payload.data.warnings.length > 0 && <div className="p-3 rounded-xl bg-amber-50 border border-amber-200"><p className="text-[10px] font-black text-amber-800 mb-1">Catatan pemindahan data</p><ul className="list-disc pl-4 space-y-0.5 text-[10px] text-amber-800">{payload.data.warnings.map((warning, index) => <li key={`${index}-${warning}`}>{warning}</li>)}</ul></div>}
      <div><label className="text-xs font-black block mb-2">Cara memulihkan data</label><div className="grid grid-cols-2 gap-2"><button type="button" onClick={() => setMode('merge')} className={`p-3 rounded-xl border text-left ${mode === 'merge' ? 'border-blue-600 bg-white' : 'border-slate-200 bg-slate-50'}`}><b className="text-xs">Gabungkan</b><span className="block text-[10px] text-slate-500 mt-1">Gabungkan data dari file dengan data YUPOS yang sudah ada, tanpa menghapusnya.</span></button><button type="button" onClick={() => setMode('replace')} className={`p-3 rounded-xl border text-left ${mode === 'replace' ? 'border-red-500 bg-white' : 'border-slate-200 bg-slate-50'}`}><b className="text-xs">Ganti</b><span className="block text-[10px] text-slate-500 mt-1">Ganti data YUPOS dengan isi file yang dipilih.</span></button></div></div>
      <button type="button" disabled={busy} onClick={() => void restore()} className="w-full py-3 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-black flex items-center justify-center gap-2"><RefreshCcw className="w-4 h-4" />{busy ? 'Memproses data...' : isSqlite ? 'Pindahkan Data ke YUPOS' : 'Pulihkan Data'}</button>
    </div>}
    <div className="flex items-start gap-2 p-3 rounded-xl bg-amber-50 border border-amber-200"><ShieldCheck className="w-4 h-4 text-amber-600 mt-0.5" /><p className="text-[11px] text-amber-800">Dari aplikasi kasir lain, hanya data yang dikenali YUPOS yang dipindahkan. PIN dan kata sandi aplikasi asal tidak ikut dipindahkan.</p></div>
  </section>;
};
