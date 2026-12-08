/**
 * Penanda sinkronisasi tertunda (offline retry).
 *
 * YUPOS menulis data ke Firestore setiap kali merchant menyimpan
 * transaksi/produk/pengeluaran. Bila penulisan itu gagal — misalnya
 * perangkat sedang offline — datanya hanya tersisa di localStorage dan
 * tidak pernah dicoba lagi. Modul ini mencatat kegagalan tersebut sebagai
 * penanda di localStorage supaya bisa dicoba ulang saat perangkat kembali
 * online atau saat aplikasi dibuka.
 *
 * Satu penanda per merchant, berisi daftar koleksi yang tertunda.
 * Penanda dihapus oleh fungsi sync yang bersangkutan begitu penulisannya
 * berhasil, jadi retry bersifat idempotent dan tidak menduplikasi data.
 */

export type PendingSyncKind =
  | 'settings'
  | 'products'
  | 'orders'
  | 'expenses'
  | 'pettyCash'
  | 'customers';

const ALL_KINDS: PendingSyncKind[] = [
  'settings',
  'products',
  'orders',
  'expenses',
  'pettyCash',
  'customers',
];

function pendingSyncKey(merchantId: string): string {
  return `yupos_${String(merchantId || '').trim()}_pending_sync`;
}

function isUsableMerchantId(merchantId: string): boolean {
  const id = String(merchantId || '').trim();
  return Boolean(id) && id !== 'default' && id !== 'merchant_default';
}

export function readPendingSyncs(merchantId: string): PendingSyncKind[] {
  if (!isUsableMerchantId(merchantId)) return [];
  try {
    const raw = localStorage.getItem(pendingSyncKey(merchantId));
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (kind): kind is PendingSyncKind =>
        typeof kind === 'string' && (ALL_KINDS as string[]).includes(kind),
    );
  } catch {
    return [];
  }
}

export function markPendingSync(merchantId: string, kind: PendingSyncKind): void {
  if (!isUsableMerchantId(merchantId)) return;
  try {
    const pending = readPendingSyncs(merchantId);
    if (pending.includes(kind)) return;
    localStorage.setItem(
      pendingSyncKey(merchantId),
      JSON.stringify([...pending, kind]),
    );
  } catch (error) {
    console.warn('Pending sync marker write failed:', error);
  }
}

export function clearPendingSync(merchantId: string, kind: PendingSyncKind): void {
  if (!isUsableMerchantId(merchantId)) return;
  try {
    const pending = readPendingSyncs(merchantId).filter((item) => item !== kind);
    if (pending.length === 0) {
      localStorage.removeItem(pendingSyncKey(merchantId));
      return;
    }
    localStorage.setItem(pendingSyncKey(merchantId), JSON.stringify(pending));
  } catch (error) {
    console.warn('Pending sync marker clear failed:', error);
  }
}
