import { CartItem, Order, OrderStatus, ProductItem } from '../types';

/**
 * Satu penyesuaian stok untuk satu produk katalog.
 * delta bernilai negatif saat stok berkurang (terjual), positif saat stok
 * dikembalikan (order selesai dibatalkan/dihapus atau diedit jadi pending).
 */
export interface StockAdjustment {
  productId: string;
  delta: number;
}

function completedQtyByProduct(order: Order | null): Map<string, number> {
  const qtyById = new Map<string, number>();
  if (!order || order.status !== 'selesai') return qtyById;
  (order.items || []).forEach((item) => {
    // Hanya barang fisik yang punya stok; jasa dan biaya tambahan tidak dihitung.
    if (item.type !== 'product') return;
    qtyById.set(item.id, (qtyById.get(item.id) || 0) + item.qty);
  });
  return qtyById;
}

/**
 * Hitung penyesuaian stok saat sebuah order disimpan/dibatalkan/dihapus.
 *
 * Aturan:
 * - Hanya transaksi selesai yang mengurangi stok; pending/batal tidak.
 * - Order baru selesai: stok berkurang sejumlah qty terjual.
 * - Edit order: yang dihitung hanya SELISIH qty (baru - lama), jadi tidak
 *   pernah mengurangi dua kali. Edit selesai -> pending mengembalikan stok.
 * - Batal/hapus order selesai: stok dikembalikan sejumlah qty yang dulu terjual.
 * - Item yang tidak ada di katalog (mis. biaya tambahan) atau jasa dilewati.
 *
 * `prevOrder` = versi order sebelum perubahan (null bila order baru).
 * `nextItems`/`nextStatus` = isi dan status order sesudah perubahan.
 */
export function computeStockAdjustments(
  prevOrder: Order | null,
  nextItems: CartItem[],
  nextStatus: OrderStatus,
): StockAdjustment[] {
  const prevQty = completedQtyByProduct(prevOrder);
  const nextQty = new Map<string, number>();
  if (nextStatus === 'selesai') {
    (nextItems || []).forEach((item) => {
      if (item.type !== 'product') return;
      nextQty.set(item.id, (nextQty.get(item.id) || 0) + item.qty);
    });
  }

  const adjustments: StockAdjustment[] = [];
  const allIds = new Set([...prevQty.keys(), ...nextQty.keys()]);
  allIds.forEach((productId) => {
    // Stok berkurang sejumlah qty yang baru terjual dikurangi qty yang
    // dulu sudah mengurangi stok (0 bila order sebelumnya bukan selesai).
    const delta = (prevQty.get(productId) || 0) - (nextQty.get(productId) || 0);
    if (delta !== 0) adjustments.push({ productId, delta });
  });
  return adjustments;
}

/**
 * Terapkan penyesuaian stok ke daftar produk katalog.
 * Hanya produk bertipe 'product' yang punya stok tercatat yang diubah;
 * stok tidak pernah turun di bawah 0. Mengembalikan array produk baru
 * (array lama tidak diubah) — atau array yang sama bila tidak ada perubahan.
 */
export function applyStockAdjustments(
  products: ProductItem[],
  adjustments: StockAdjustment[],
): ProductItem[] {
  if (adjustments.length === 0) return products;
  const deltaById = new Map(adjustments.map((a) => [a.productId, a.delta]));
  let changed = false;
  const updated = products.map((p) => {
    const delta = deltaById.get(p.id);
    if (delta === undefined || delta === 0) return p;
    // Jasa tidak punya stok; produk tanpa stok tercatat juga tidak disentuh.
    if (p.type !== 'product' || p.stock === undefined) return p;
    const nextStock = Math.max(0, p.stock + delta);
    if (nextStock === p.stock) return p;
    changed = true;
    return { ...p, stock: nextStock };
  });
  return changed ? updated : products;
}
