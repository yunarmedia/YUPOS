import { Order, ProductItem } from '../types';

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
  /**
   * Harga modal per unit. Diambil dari snapshot item di order saat terjual;
   * bila order lama tidak menyimpannya, dipakai modal dari katalog produk
   * saat ini. undefined bila modal tidak diketahui (produk lama / jasa
   * tanpa modal / biaya tambahan) — laporan menampilkan '-'.
   */
  costPrice?: number;
  /** Total modal = costPrice * qty; undefined bila costPrice tidak diketahui. */
  totalCost?: number;
  /**
   * Sisa stok saat ini dari katalog produk. Hanya untuk barang bertipe
   * 'product' yang stoknya tercatat; undefined (tampil '-') untuk jasa,
   * produk tanpa stok tercatat, dan item yang sudah tidak ada di katalog.
   */
  remainingStock?: number;
}

/**
 * Agregasi item terjual dari daftar order.
 * Hanya order berstatus 'selesai' yang dihitung; order pending/batal diabaikan.
 * Dikelompokkan per item (kunci: id item, fallback nama item), diurutkan
 * qty terbanyak dulu, lalu totalRevenue terbesar.
 *
 * `products` (opsional) dipakai untuk melengkapi dua info dari katalog saat
 * ini: modal produk (bila snapshot order tidak menyimpannya) dan sisa stok.
 */
export function aggregateItemSales(orders: Order[], products?: ProductItem[]): ItemSalesRow[] {
  const byKey = new Map<string, ItemSalesRow>();
  const productById = new Map<string, ProductItem>();
  (products || []).forEach((p) => {
    if (p && p.id && !productById.has(p.id)) productById.set(p.id, p);
  });

  orders
    .filter((o) => o.status === 'selesai')
    .forEach((order) => {
      const seenInOrder = new Set<string>();
      (order.items || []).forEach((item) => {
        const key = item.id || item.name || 'unknown';
        const catalogProduct = productById.get(item.id);
        // Modal: snapshot saat terjual dulu; bila tidak ada, pakai katalog.
        const costPrice =
          item.costPrice !== undefined
            ? item.costPrice
            : catalogProduct?.costPrice;
        // Sisa stok hanya untuk barang yang stoknya tercatat di katalog.
        const remainingStock =
          catalogProduct?.type === 'product' && catalogProduct.stock !== undefined
            ? catalogProduct.stock
            : undefined;
        const existing = byKey.get(key);
        if (existing) {
          existing.qty += item.qty;
          existing.totalRevenue = existing.price * existing.qty;
          if (existing.costPrice === undefined) existing.costPrice = costPrice;
          existing.totalCost =
            existing.costPrice !== undefined
              ? existing.costPrice * existing.qty
              : undefined;
          if (existing.remainingStock === undefined) {
            existing.remainingStock = remainingStock;
          }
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
            costPrice,
            totalCost: costPrice !== undefined ? costPrice * item.qty : undefined,
            remainingStock,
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
 * Baris lama tidak diubah: `- Nama xQty : Rp total` lalu
 * `TOTAL ITEM TERJUAL: N item`. Modal & sisa stok ditambahkan sebagai
 * section baru di bawahnya, supaya format laporan lama tetap sama persis.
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
  lines.push('');
  lines.push('*MODAL & SISA STOK*');
  rows.forEach((r) => {
    const modal =
      r.costPrice !== undefined ? formatMoney(r.costPrice) : '-';
    const stock =
      r.remainingStock !== undefined ? `${r.remainingStock}` : '-';
    lines.push(`- ${r.name}: Modal ${modal} | Sisa Stok ${stock}`);
  });
  const totalCost = rows.reduce((sum, r) => sum + (r.totalCost || 0), 0);
  const hasCost = rows.some((r) => r.totalCost !== undefined);
  lines.push(
    `TOTAL MODAL: ${hasCost ? formatMoney(totalCost) : '-'}`,
  );
  return lines.join('\n');
}
