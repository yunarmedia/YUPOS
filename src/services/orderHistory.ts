import { Order } from '../types';

/**
 * Logika tampilan Riwayat Transaksi: urutan terbaru di atas dan filter
 * tanggal. Murni tampilan — data tersimpan dan sinkronisasi tidak diubah.
 */

export type HistoryDatePreset = 'all' | 'today' | 'yesterday' | 'last7' | 'month' | 'custom';

export interface HistoryDateRange {
  /** Tanggal awal inklusif format yyyy-mm-dd, kosong = tanpa batas awal. */
  from: string;
  /** Tanggal akhir inklusif format yyyy-mm-dd, kosong = tanpa batas akhir. */
  to: string;
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** Tanggal lokal perangkat format yyyy-mm-dd. */
export function toLocalDateKey(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

const addDays = (date: Date, days: number): Date => {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  next.setDate(next.getDate() + days);
  return next;
};

/** Rentang tanggal untuk pilihan cepat. `custom`/`all` tidak punya rentang bawaan. */
export function historyPresetRange(preset: HistoryDatePreset, now: Date = new Date()): HistoryDateRange {
  const today = toLocalDateKey(now);
  switch (preset) {
    case 'today':
      return { from: today, to: today };
    case 'yesterday': {
      const yesterday = toLocalDateKey(addDays(now, -1));
      return { from: yesterday, to: yesterday };
    }
    case 'last7':
      return { from: toLocalDateKey(addDays(now, -6)), to: today };
    case 'month': {
      const first = new Date(now.getFullYear(), now.getMonth(), 1);
      const last = new Date(now.getFullYear(), now.getMonth() + 1, 0);
      return { from: toLocalDateKey(first), to: toLocalDateKey(last) };
    }
    default:
      return { from: '', to: '' };
  }
}

/**
 * Normalisasi string tanggal pesanan ke yyyy-mm-dd. Menerima format yang
 * pernah dipakai YUPOS dan hasil impor: yyyy-mm-dd, dd-mm-yyyy, dd/mm/yyyy.
 * Mengembalikan '' bila tidak dikenali.
 */
export function normalizeOrderDateKey(raw: unknown): string {
  const text = String(raw ?? '').trim();
  let match = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (match) return `${match[1]}-${pad2(Number(match[2]))}-${pad2(Number(match[3]))}`;
  match = text.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (match) return `${match[3]}-${pad2(Number(match[2]))}-${pad2(Number(match[1]))}`;
  return '';
}

/**
 * Waktu transaksi sebenarnya (epoch ms) untuk pengurutan. Utamakan
 * `timestamp`; bila tidak ada/tidak valid (data lama atau hasil impor),
 * parse gabungan tanggal + jam secara aman. Jam menerima pemisah titik
 * (format id-ID, mis. "20.54") maupun titik dua, dengan detik opsional.
 * Mengembalikan 0 bila waktu tidak dapat ditentukan.
 */
export function orderTransactionTime(order: Pick<Order, 'timestamp' | 'date' | 'time'>): number {
  const ts = Number(order?.timestamp);
  if (Number.isFinite(ts) && ts > 0) return ts;

  const dateKey = normalizeOrderDateKey(order?.date);
  if (!dateKey) return 0;
  const [year, month, day] = dateKey.split('-').map(Number);

  let hour = 0;
  let minute = 0;
  let second = 0;
  const timeMatch = String(order?.time ?? '').trim().match(/(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?\s*(am|pm)?/i);
  if (timeMatch) {
    hour = Number(timeMatch[1]);
    minute = Number(timeMatch[2]);
    second = Number(timeMatch[3] || 0);
    const meridiem = (timeMatch[4] || '').toLowerCase();
    if (meridiem === 'pm' && hour < 12) hour += 12;
    if (meridiem === 'am' && hour === 12) hour = 0;
    if (hour > 23 || minute > 59 || second > 59) {
      hour = 0;
      minute = 0;
      second = 0;
    }
  }

  const parsed = new Date(year, month - 1, day, hour, minute, second).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Tanggal transaksi menurut waktu lokal perangkat (yyyy-mm-dd) untuk
 * filter tanggal. Diambil dari `timestamp` bila ada — kolom `date`
 * tersimpan dalam UTC sehingga pesanan dini hari bisa tercatat di tanggal
 * sebelumnya; tanggal lokal dari timestamp yang sesuai dengan yang dilihat
 * kasir. Tanpa timestamp, pakai kolom `date` yang dinormalisasi.
 */
export function orderLocalDateKey(order: Pick<Order, 'timestamp' | 'date' | 'time'>): string {
  const ts = Number(order?.timestamp);
  if (Number.isFinite(ts) && ts > 0) return toLocalDateKey(new Date(ts));
  return normalizeOrderDateKey(order?.date);
}

/** Apakah pesanan masuk rentang tanggal (inklusif, batas kosong = terbuka). */
export function orderMatchesDateRange(
  order: Pick<Order, 'timestamp' | 'date' | 'time'>,
  range: HistoryDateRange,
): boolean {
  const from = normalizeOrderDateKey(range.from);
  const to = normalizeOrderDateKey(range.to);
  if (!from && !to) return true;
  const key = orderLocalDateKey(order);
  if (!key) return false;
  const low = from && to && from > to ? to : from;
  const high = from && to && from > to ? from : to;
  if (low && key < low) return false;
  if (high && key > high) return false;
  return true;
}

/**
 * Urutkan pesanan terbaru paling atas untuk tampilan. Pesanan dengan waktu
 * sama (atau sama-sama tidak diketahui) mempertahankan urutan terbalik dari
 * data asal, karena pesanan baru hasil checkout ditambahkan di akhir daftar
 * sehingga harus tampil lebih dulu. Array asal tidak diubah.
 */
export function sortOrdersNewestFirst<T extends Pick<Order, 'timestamp' | 'date' | 'time'>>(orders: T[]): T[] {
  return orders
    .map((order, index) => ({ order, index, time: orderTransactionTime(order) }))
    .sort((a, b) => (b.time - a.time) || (b.index - a.index))
    .map((entry) => entry.order);
}
