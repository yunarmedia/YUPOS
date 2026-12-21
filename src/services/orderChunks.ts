import { Order } from '../types';

/**
 * Pemecahan riwayat transaksi (orders) untuk penyimpanan cloud.
 *
 * Sebelumnya SELURUH riwayat transaksi disimpan dalam satu dokumen
 * Firestore (`yupos_transactions/{uid}/{businessType}/orders`, field
 * `list`). Dokumen Firestore dibatasi 1 MiB: begitu riwayat melewati
 * batas itu, server menolak setiap penulisan orders, tetapi karena
 * cache persisten aktif penulisan terlihat berhasil di perangkat kasir
 * — transaksi tampak normal di tablet dan tidak pernah sampai ke
 * perangkat lain (pengeluaran/modal tetap sinkron karena dokumennya
 * kecil). Retry pun tidak pernah berhasil karena paketnya tetap sama.
 *
 * Sekarang orders dipecah menjadi dokumen per bulan
 * (`orders-YYYY-MM`), dan bulan yang sangat padat dipecah lagi menjadi
 * beberapa bagian (`orders-YYYY-MM-p2`, dst.) agar tidak ada dokumen
 * yang mendekati batas 1 MiB. Dokumen lama `orders` tetap dibaca dan
 * digabung berdasarkan ID, jadi data lama tidak hilang dan perangkat
 * yang belum update tidak merusak apa pun.
 */

/** Batas aman ukuran JSON satu dokumen chunk (jauh di bawah 1 MiB). */
export const ORDER_CHUNK_MAX_BYTES = 800_000;

export const LEGACY_ORDERS_DOC_ID = 'orders';

/**
 * Dokumen kecil berisi daftar ID dokumen chunk yang ada di cloud.
 * Pembaca mengambil chunk berdasarkan index ini (getDoc per dokumen),
 * jadi tidak bergantung pada query list satu subkoleksi — rules
 * Firestore live yang hanya mengizinkan `get` per dokumen (tanpa
 * `list`) membuat query list ditolak dan sinkron orders gagal diam-diam.
 */
export const ORDERS_INDEX_DOC_ID = 'orders_index';

/**
 * Dokumen berisi ID order yang sudah dihapus permanen (tombstone).
 * Tanpa ini, penghapusan tidak pernah menyebar ke perangkat lain:
 * gabungan lokal+cloud berdasarkan ID selalu mempertahankan salinan
 * lokal perangkat lain, bahkan menuliskannya kembali ke cloud.
 */
export const ORDERS_TOMBSTONES_DOC_ID = 'orders_tombstones';

export interface OrderTombstone {
  id: string;
  deletedAt: number;
}

/** Gabungkan tombstone, buang yang lebih tua dari setahun, batasi jumlah. */
export function mergeOrderTombstones(
  existing: OrderTombstone[],
  addedIds: string[],
  now: number = Date.now(),
): OrderTombstone[] {
  const byId = new Map<string, number>();
  for (const item of existing || []) {
    const id = String(item?.id || '').trim();
    const deletedAt = Number(item?.deletedAt || 0);
    if (id && Number.isFinite(deletedAt) && deletedAt > 0) {
      byId.set(id, Math.max(byId.get(id) || 0, deletedAt));
    }
  }
  for (const rawId of addedIds || []) {
    const id = String(rawId || '').trim();
    if (id) byId.set(id, Math.max(byId.get(id) || 0, now));
  }
  const cutoff = now - 365 * 24 * 60 * 60 * 1000;
  return [...byId.entries()]
    .filter(([, deletedAt]) => deletedAt >= cutoff)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10000)
    .map(([id, deletedAt]) => ({ id, deletedAt }));
}

/** Buang order yang ID-nya ada di daftar tombstone. */
export function filterTombstonedOrders<T extends { id?: unknown }>(
  orders: T[],
  tombstones: OrderTombstone[],
): T[] {
  if (!tombstones?.length) return orders || [];
  const deletedIds = new Set(tombstones.map((item) => String(item.id)));
  return (orders || []).filter((order) => !deletedIds.has(String(order?.id ?? '')));
}

export function isOrderChunkDocId(docId: string): boolean {
  return docId === LEGACY_ORDERS_DOC_ID || docId.startsWith('orders-');
}

/**
 * ID dokumen chunk yang mungkin ada untuk `monthsBack` bulan terakhir
 * (termasuk bulan berjalan dan bulan depan untuk jaga-jaga beda zona
 * waktu), masing-masing dengan varian pecahan -p2/-p3. Dipakai sebagai
 * fallback probing per dokumen bila index belum ada dan query list
 * ditolak rules.
 */
export function recentOrderChunkDocIds(monthsBack: number = 24, now: Date = new Date()): string[] {
  const ids: string[] = [];
  for (let offset = 1; offset >= -monthsBack; offset -= 1) {
    const d = new Date(now.getFullYear(), now.getMonth() + offset, 1);
    const month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    ids.push(`orders-${month}`, `orders-${month}-p2`, `orders-${month}-p3`);
  }
  return ids;
}

/** Kunci bulan 'YYYY-MM' dari tanggal order; fallback ke timestamp. */
export function orderMonthKey(order: Pick<Order, 'date' | 'timestamp'>): string {
  const date = String(order?.date || '').trim();
  if (/^\d{4}-\d{2}/.test(date)) return date.slice(0, 7);
  const ts = Number(order?.timestamp || 0);
  if (Number.isFinite(ts) && ts > 0) {
    const d = new Date(ts);
    if (!Number.isNaN(d.getTime())) {
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
    }
  }
  return 'unknown';
}

function jsonByteLength(value: unknown): number {
  const text = JSON.stringify(value) || '';
  // Perkiraan byte UTF-8 tanpa TextEncoder agar helper ini murni/sinkron.
  let bytes = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    bytes += code < 0x80 ? 1 : code < 0x800 ? 2 : 3;
  }
  return bytes;
}

/**
 * Kelompokkan orders menjadi dokumen chunk: Map<docId, Order[]>.
 * Urutan order di dalam bulan dipertahankan seperti daftar masukan.
 */
export function buildOrderChunkDocs(
  orders: Order[],
  maxBytes: number = ORDER_CHUNK_MAX_BYTES,
): Map<string, Order[]> {
  const byMonth = new Map<string, Order[]>();
  for (const order of orders || []) {
    const month = orderMonthKey(order);
    const list = byMonth.get(month) || [];
    list.push(order);
    byMonth.set(month, list);
  }

  const docs = new Map<string, Order[]>();
  for (const month of [...byMonth.keys()].sort()) {
    const monthOrders = byMonth.get(month) || [];
    let part = 1;
    let current: Order[] = [];
    let currentBytes = 2; // '[' + ']'

    const flush = () => {
      if (current.length === 0) return;
      const docId = part === 1 ? `orders-${month}` : `orders-${month}-p${part}`;
      docs.set(docId, current);
      part += 1;
      current = [];
      currentBytes = 2;
    };

    for (const order of monthOrders) {
      const orderBytes = jsonByteLength(order) + 1; // koma pemisah
      if (current.length > 0 && currentBytes + orderBytes > maxBytes) {
        flush();
      }
      current.push(order);
      currentBytes += orderBytes;
    }
    flush();
  }

  return docs;
}

/** Hash sederhana untuk deteksi perubahan isi chunk (bukan keamanan). */
export function hashOrderChunk(orders: Order[]): string {
  const text = JSON.stringify(orders || []);
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) >>> 0;
  }
  return `${text.length}:${hash.toString(36)}`;
}

/**
 * Gabungkan beberapa daftar order berdasarkan ID. Daftar yang datang
 * belakangan menang untuk ID yang sama (chunk bulanan lebih baru
 * daripada dokumen legacy), item tanpa ID dipertahankan apa adanya.
 */
export function mergeOrderLists(lists: unknown[][]): unknown[] {
  const byId = new Map<string, unknown>();
  const withoutId: unknown[] = [];

  for (const list of lists || []) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const rawId =
        item && typeof item === 'object' ? (item as { id?: unknown }).id : undefined;
      const id = rawId === undefined || rawId === null ? '' : String(rawId).trim();
      if (!id) {
        withoutId.push(item);
        continue;
      }
      const existing = byId.get(id);
      if (
        existing &&
        typeof existing === 'object' &&
        item &&
        typeof item === 'object'
      ) {
        byId.set(id, { ...existing, ...item });
      } else {
        byId.set(id, item);
      }
    }
  }

  return [...byId.values(), ...withoutId];
}
