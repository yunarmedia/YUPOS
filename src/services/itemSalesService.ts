import { Order } from '../types';

/**
 * Satu baris rekap penjualan per menu/item.
 * totalRevenue adalah omzet kotor (harga satuan x qty) TANPA alokasi
 * diskon/PPN per item — diskon & PPN hanya tercatat di level order.
 */
export interface ItemSalesRow {
  itemId: string;
  name: string;
  category: string;
  type: string;
  price: number;
  qty: number;
  /** Omzet kotor item = price * qty (tanpa alokasi diskon/PPN). */
  totalRevenue: number;
  /** Jumlah transaksi (order) berbeda yang memuat item ini. */
  orderCount: number;
}

/**
 * Agregasi item terjual dari daftar order.
 * Hanya order berstatus 'selesai' yang dihitung; order pending/batal diabaikan.
 * Dikelompokkan per item (kunci: id item, fallback nama item), diurutkan
 * qty terbanyak dulu, lalu totalRevenue terbesar.
 */
export function aggregateItemSales(orders: Order[]): ItemSalesRow[] {
  const byKey = new Map<string, ItemSalesRow>();

  orders
    .filter((o) => o.status === 'selesai')
    .forEach((order) => {
      const seenInOrder = new Set<string>();
      (order.items || []).forEach((item) => {
        const key = item.id || item.name || 'unknown';
        const existing = byKey.get(key);
        if (existing) {
          existing.qty += item.qty;
          existing.totalRevenue = existing.price * existing.qty;
        } else {
          byKey.set(key, {
            itemId: item.id || '',
            name: item.name || 'Item tanpa nama',
            category: item.category || '-',
            type: item.type || 'product',
            price: item.price || 0,
            qty: item.qty,
            totalRevenue: (item.price || 0) * item.qty,
            orderCount: 0,
          });
        }
        // Hitung orderCount sekali per order per item (bukan per baris item).
        if (!seenInOrder.has(key)) {
          seenInOrder.add(key);
          const row = byKey.get(key);
          if (row) row.orderCount += 1;
        }
      });
    });

  return Array.from(byKey.values()).sort(
    (a, b) => b.qty - a.qty || b.totalRevenue - a.totalRevenue,
  );
}

/**
 * Teks rincian item terjual untuk laporan WA.
 * Format per baris: `- Nama xQty : Rp total` lalu `TOTAL ITEM TERJUAL: N item`.
 * Jika tidak ada penjualan: `- Belum ada item terjual`.
 */
export function buildItemSalesText(
  rows: ItemSalesRow[],
  formatMoney: (n: number) => string,
): string {
  if (rows.length === 0) return '- Belum ada item terjual';
  const lines = rows.map(
    (r) => `- ${r.name} x${r.qty} : ${formatMoney(r.totalRevenue)}`,
  );
  const totalQty = rows.reduce((sum, r) => sum + r.qty, 0);
  lines.push(`TOTAL ITEM TERJUAL: ${totalQty} item`);
  return lines.join('\n');
}
