import { collection, doc, getDoc, getDocFromServer, getDocs, setDoc, waitForPendingWrites } from 'firebase/firestore';
import { Order, Expense, ProductItem, StoreSettings, BusinessType } from '../types';
import { auth, db } from '../config/firebase';
import { loadCustomers, syncCustomersToFirebase } from './customerService';
import { clearPendingSync, markPendingSync, readPendingSyncs } from './pendingSync';
import { buildOrderChunkDocs, filterTombstonedOrders, hashOrderChunk, isOrderChunkDocId, LEGACY_ORDERS_DOC_ID, mergeOrderLists, mergeOrderTombstones, ORDERS_INDEX_DOC_ID, ORDERS_TOMBSTONES_DOC_ID, OrderTombstone, recentOrderChunkDocIds } from './orderChunks';

export const defaultSettings: StoreSettings = {
  businessType: 'custom', customBusinessTypeName: '', storeName: '', storeAddress: '', storePhone: '', footer: '', logoBase64: '',
  shift1Name: '', shift2Name: '', shift1Start: '10:00', shift1End: '13:00', shift2Start: '13:00', shift2End: '22:00', activeShift: '1', manualOverride: false,
  portalPins: {
    admin: '', pos: '', customers: '', revenue: '', extract: '', expenses: '',
    inventory: '', staff: '', printer: '', settings: '', history: '',
    historyDeletePin: '', historyEditPin: '', historyCancelPin: '',
    productEditPin: '', productDeletePin: '', customerEditPin: '',
    customerDeletePin: '', expenseEditPin: '', expenseDeletePin: '',
    customPaymentPin: '', itemSalesPin: '',
  },
  btAutoPrint: false, ppnEnabled: false, ppnRate: 11, categories: [], staffRoles: [], staffList: {},
};

function requireMerchantId(merchantId: string): string {
  const id = String(merchantId || '').trim();
  if (!id || id === 'default' || id === 'merchant_default') throw new Error('Merchant authentication is required before accessing merchant data.');
  const authUid = auth.currentUser?.uid?.trim();
  if (!authUid || authUid !== id) throw new Error('Merchant identity does not match the authenticated Firebase user.');
  return id;
}

function sanitizeFirestoreData<T>(value: T): T {
  if (value === undefined) return undefined as T;
  if (Array.isArray(value)) return value.map(item => sanitizeFirestoreData(item)).filter(item => item !== undefined) as T;
  if (value !== null && typeof value === 'object' && !(value instanceof Date)) {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (item !== undefined) output[key] = sanitizeFirestoreData(item);
    }
    return output as T;
  }
  return value;
}

function canonicalizeForComparison(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeForComparison);
  if (value !== null && typeof value === 'object') {
    return Object.keys(value as Record<string, unknown>)
      .sort()
      .reduce<Record<string, unknown>>((result, key) => {
        result[key] = canonicalizeForComparison((value as Record<string, unknown>)[key]);
        return result;
      }, {});
  }
  return value;
}

function valuesMatchForFirestoreVerification(left: unknown, right: unknown): boolean {
  return JSON.stringify(canonicalizeForComparison(left)) === JSON.stringify(canonicalizeForComparison(right));
}

function mergeSettings(saved: StoreSettings): StoreSettings {
  // Firestore stores transport metadata alongside settings. Never let those
  // fields leak back into the StoreSettings object, otherwise server
  // verification compares { ...settings, merchantId, updatedAt } against the
  // submitted settings and falsely reports a mismatch after a successful save.
  const { merchantId: _merchantId, updatedAt: _updatedAt, ...settingsOnly } = saved as StoreSettings & {
    merchantId?: string;
    updatedAt?: number;
  };

  return {
    ...defaultSettings,
    ...settingsOnly,
    portalPins: {
      ...defaultSettings.portalPins,
      ...(settingsOnly.portalPins || {}),
    },
    categories: Array.isArray(settingsOnly.categories) ? settingsOnly.categories : [],
    staffRoles: Array.isArray(settingsOnly.staffRoles) ? settingsOnly.staffRoles : [],
    staffList: settingsOnly.staffList && typeof settingsOnly.staffList === 'object' ? settingsOnly.staffList : {},
  };
}

const syncQueues = new Map<string, Promise<boolean>>();

function enqueueSync(key: string, operation: () => Promise<boolean>): Promise<boolean> {
  const previous = syncQueues.get(key) || Promise.resolve(true);
  const next = previous.catch(() => false).then(operation);
  syncQueues.set(key, next);
  void next.finally(() => {
    if (syncQueues.get(key) === next) syncQueues.delete(key);
  });
  return next;
}

export function getMerchantStorageKey(merchantId: string, businessType: BusinessType | string, dataType: 'products' | 'orders' | 'expenses' | 'pettyCash' | 'settings'): string {
  const id = String(merchantId || '').trim();
  if (!id || id === 'default' || id === 'merchant_default') throw new Error('Invalid merchant storage key.');
  return dataType === 'settings' ? `yupos_${id}_settings` : `yupos_${id}_${businessType}_${dataType}`;
}

export function loadLocalData<T>(key: string, defaultValue: T): T { try { const raw = localStorage.getItem(key); return raw ? JSON.parse(raw) as T : defaultValue; } catch { return defaultValue; } }
export function saveLocalData<T>(key: string, value: T): void { try { localStorage.setItem(key, JSON.stringify(value)); } catch (err) { console.warn(`Local cache write failed for ${key}:`, err); } }

export async function hydrateMerchantDataFromFirebase(merchantId: string, businessType: BusinessType): Promise<boolean> {
  try {
    const id = requireMerchantId(merchantId);
    const settingsSnap = await getDoc(doc(db, 'yupos_config', id, 'settings', 'data'));
    const cloudSettings = settingsSnap.exists() ? mergeSettings(settingsSnap.data() as StoreSettings) : null;
    const resolvedBusinessType = (cloudSettings?.businessType || businessType) as BusinessType;

    if (cloudSettings) saveMerchantSettings(id, cloudSettings, true);

    const [productsSnap, cloudOrders, expensesSnap, pettyCashSnap] = await Promise.all([
      getDoc(doc(db, 'yupos_catalog', id, resolvedBusinessType, 'products')),
      readOrdersFromFirestore(id, resolvedBusinessType),
      getDoc(doc(db, 'yupos_finances', id, resolvedBusinessType, 'expenses')),
      getDoc(doc(db, 'yupos_finances', id, resolvedBusinessType, 'pettyCash')),
    ]);

    if (productsSnap.exists()) saveMerchantProducts(id, resolvedBusinessType, (productsSnap.data().items || []) as ProductItem[], true);
    if (cloudOrders) saveMerchantOrders(id, resolvedBusinessType, cloudOrders, true);
    if (expensesSnap.exists()) saveMerchantExpenses(id, resolvedBusinessType, (expensesSnap.data().list || []) as Expense[], true);
    if (pettyCashSnap.exists()) saveMerchantPettyCash(id, resolvedBusinessType, Number(pettyCashSnap.data().amount || 0), true);
    return Boolean(settingsSnap.exists() || productsSnap.exists() || cloudOrders || expensesSnap.exists() || pettyCashSnap.exists());
  } catch (err) { console.error('Firebase merchant hydration failed:', err); return false; }
}

function isLegacyDemoProduct(item: ProductItem): boolean { return /^(barber|salon|fnb|ret|ld|ws|cst)-/i.test(String(item.id || '').trim()); }
function createCollisionSafeOrderId(): string { const d = new Date(); const stamp = `${d.getFullYear()}${String(d.getMonth()+1).padStart(2,'0')}${String(d.getDate()).padStart(2,'0')}-${String(d.getHours()).padStart(2,'0')}${String(d.getMinutes()).padStart(2,'0')}${String(d.getSeconds()).padStart(2,'0')}`; const r = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID().replace(/-/g,'').slice(0,8).toUpperCase() : Math.random().toString(36).slice(2,10).toUpperCase(); return `ORD-${stamp}-${r}`; }
function normalizeOrderIds(orders: Order[]): Order[] { const used = new Set<string>(); return orders.map(order => { let id = String(order.id || '').trim(); if (!id || used.has(id)) { do id = createCollisionSafeOrderId(); while (used.has(id)); } used.add(id); return id === order.id ? order : { ...order, id }; }); }
function orderFingerprint(order: Order): string { return JSON.stringify({ timestamp: Number(order.timestamp || 0), date: order.date || '', time: order.time || '', total: Number(order.total || 0), customer: order.customer || '', customerCode: order.customerCode || '', payment: order.payment || '', items: order.items || [] }); }
function dedupeOrders(orders: Order[]): Order[] { const seen = new Set<string>(); return orders.filter(order => { const fp = orderFingerprint(order); if (seen.has(fp)) return false; seen.add(fp); return true; }); }

export function loadMerchantSettings(merchantId: string): StoreSettings { if (!merchantId) return { ...defaultSettings }; return mergeSettings(loadLocalData<StoreSettings>(getMerchantStorageKey(merchantId, 'default', 'settings'), defaultSettings)); }

export function saveMerchantSettings(merchantId: string, settings: StoreSettings, persistToCache = false): void {
  if (!merchantId || !persistToCache) return;
  saveLocalData(getMerchantStorageKey(merchantId, 'default', 'settings'), mergeSettings(settings));
}

const settingsMetaKey = (merchantId: string): string => `yupos_${merchantId}_settings_meta`;

function readSettingsMeta(merchantId: string): { updatedAt: number } {
  try {
    const raw = localStorage.getItem(settingsMetaKey(merchantId));
    const parsed = raw ? JSON.parse(raw) : null;
    const updatedAt = Number(parsed?.updatedAt);
    return Number.isFinite(updatedAt) ? { updatedAt } : { updatedAt: 0 };
  } catch {
    return { updatedAt: 0 };
  }
}

function writeSettingsMeta(merchantId: string, updatedAt: number): void {
  try {
    localStorage.setItem(settingsMetaKey(merchantId), JSON.stringify({ updatedAt }));
  } catch (error) {
    console.warn('Merchant settings metadata cache write failed:', error);
  }
}
export function loadMerchantProducts(merchantId: string, businessType: BusinessType): ProductItem[] { if (!merchantId) return []; return loadLocalData<ProductItem[]>(getMerchantStorageKey(merchantId, businessType, 'products'), []).filter(item => !isLegacyDemoProduct(item)).map(item => ({ ...item, businessType, merchantId })); }
export function saveMerchantProducts(merchantId: string, businessType: BusinessType, products: ProductItem[], persistToCache = false): void { if (!merchantId || !persistToCache) return; const id = String(merchantId).trim(); saveLocalData(getMerchantStorageKey(id, businessType, 'products'), products.map(p => ({ ...p, merchantId: id, businessType }))); }
export function loadMerchantOrders(merchantId: string, businessType: BusinessType): Order[] { if (!merchantId) return []; const parsed = loadLocalData<Order[]>(getMerchantStorageKey(merchantId, businessType, 'orders'), []); return normalizeOrderIds(dedupeOrders(parsed)).map(o => ({ ...o, merchantId, businessType })); }
export function saveMerchantOrders(merchantId: string, businessType: BusinessType, orders: Order[], persistToCache = false): void { if (!merchantId || !persistToCache) return; const id = String(merchantId).trim(); saveLocalData(getMerchantStorageKey(id, businessType, 'orders'), normalizeOrderIds(dedupeOrders(orders.map(o => ({ ...o, merchantId: id, businessType })) ))); }
export function loadMerchantExpenses(merchantId: string, businessType: BusinessType): Expense[] { if (!merchantId) return []; return loadLocalData<Expense[]>(getMerchantStorageKey(merchantId, businessType, 'expenses'), []).map(e => ({ ...e, merchantId, businessType })); }
export function saveMerchantExpenses(merchantId: string, businessType: BusinessType, expenses: Expense[], persistToCache = false): void { if (!merchantId || !persistToCache) return; const id = String(merchantId).trim(); saveLocalData(getMerchantStorageKey(id, businessType, 'expenses'), expenses.map(e => ({ ...e, merchantId: id, businessType }))); }
export function loadMerchantPettyCash(merchantId: string, businessType: BusinessType): number { if (!merchantId) return 0; return loadLocalData<number>(getMerchantStorageKey(merchantId, businessType, 'pettyCash'), 0); }
export function saveMerchantPettyCash(merchantId: string, businessType: BusinessType, amount: number, persistToCache = false): void { if (!merchantId || !persistToCache) return; saveLocalData(getMerchantStorageKey(merchantId, businessType, 'pettyCash'), Number(amount) || 0); }

export type SettingsSyncFailure = {
  code: string;
  message: string;
  stage: 'auth' | 'write' | 'verify' | 'unknown';
};

function reportSettingsSyncFailure(
  onError: ((failure: SettingsSyncFailure) => void) | undefined,
  error: any,
  stage: SettingsSyncFailure['stage']
): void {
  const failure = {
    code: String(error?.code || 'unknown'),
    message: String(error?.message || error || 'Unknown Firebase error'),
    stage,
  } as SettingsSyncFailure;

  console.error('YUPOS settings sync failed:', failure);

  try {
    onError?.(failure);
  } catch {
    // Diagnostic callbacks must never break persistence.
  }
}

export function syncConfigToFirebase(
  settings: StoreSettings,
  merchantId: string = '',
  onError?: (failure: SettingsSyncFailure) => void
): Promise<boolean> {
  return enqueueSync(`settings:${merchantId}`, async () => {
    try {
      const id = requireMerchantId(merchantId);
      const clean = mergeSettings(sanitizeFirestoreData(settings));
      const previousMeta = readSettingsMeta(id);
      const updatedAt = Math.max(Date.now(), previousMeta.updatedAt + 1);

      const settingsRef = doc(db, 'yupos_config', id, 'settings', 'data');
      const payload = sanitizeFirestoreData({
        ...clean,
        merchantId: id,
        updatedAt,
      });

      // Firebase is the commit point. Do not mutate the local cache until the
      // server has accepted and verified the complete settings snapshot.
      try {
        await setDoc(settingsRef, payload);
      } catch (writeError) {
        console.error('Firebase settings write failed:', writeError);
        reportSettingsSyncFailure(onError, writeError, 'write');
        markPendingSync(merchantId, 'settings');
        return false;
      }

      try {
        const verifiedSnap = await getDocFromServer(settingsRef);
        if (!verifiedSnap.exists()) {
          throw new Error('Firestore settings document was not readable after write.');
        }

        const verified = verifiedSnap.data() as Record<string, unknown>;
        const verifiedSettings = mergeSettings(verified as StoreSettings);

        if (!valuesMatchForFirestoreVerification(verifiedSettings, clean)) {
          throw new Error('Firestore settings verification failed: verified snapshot differs from submitted settings.');
        }

        if (String(verified.merchantId || '') !== id) {
          throw new Error('Firestore settings verification failed: merchantId mismatch.');
        }

        const verifiedUpdatedAt = Number(verified.updatedAt);
        writeSettingsMeta(id, Number.isFinite(verifiedUpdatedAt) ? verifiedUpdatedAt : updatedAt);
      } catch (verifyError: any) {
        const code = String(verifyError?.code || '');
        const message = String(verifyError?.message || verifyError || 'Unknown verification error');
        const transient =
          code === 'unavailable' ||
          code === 'deadline-exceeded' ||
          code === 'cancelled' ||
          /offline|network|internet|failed to fetch|transport/i.test(message);

        if (!transient) {
          console.error('Firebase settings server verification failed:', verifyError);
          reportSettingsSyncFailure(onError, verifyError, 'verify');
          markPendingSync(merchantId, 'settings');
          return false;
        }

        // A transient server-read failure does not invalidate a successful
        // Firestore write. The local cache can safely commit the exact payload.
        console.warn('Firebase settings server verification deferred:', verifyError);
      }

      saveMerchantSettings(id, clean, true);
      writeSettingsMeta(id, updatedAt);
      clearPendingSync(id, 'settings');
      return true;
    } catch (err) {
      console.error('Firebase config sync failed:', err);
      reportSettingsSyncFailure(onError, err, 'auth');
      markPendingSync(merchantId, 'settings');
      return false;
    }
  });
}

export function syncProductsToFirebase(products: ProductItem[], merchantId: string = '', businessType: BusinessType = 'barbershop'): Promise<boolean> {
  return enqueueSync(`products:${merchantId}:${businessType}`, async () => {
    try {
      const id = requireMerchantId(merchantId);
      const clean = products.map(p => ({ ...p, merchantId: id, businessType }));
      await setDoc(
        doc(db, 'yupos_catalog', id, businessType, 'products'),
        sanitizeFirestoreData({ items: clean, merchantId: id, businessType, updatedAt: Date.now() }),
        { merge: true },
      );
      saveMerchantProducts(id, businessType, clean, true);
      clearPendingSync(id, 'products');
      return true;
    } catch (err) {
      console.error('Firebase products sync failed:', err);
      markPendingSync(merchantId, 'products');
      return false;
    }
  });
}

/**
 * Catatan kegagalan sinkron orders terakhir, agar kasir bisa diberi tahu
 * (sebelumnya kegagalan hydrate/sinkron hanya masuk console dan omzet
 * tidak pernah sampai ke perangkat lain tanpa ada yang tahu).
 */
const ordersSyncErrorKey = (merchantId: string): string => `yupos_${merchantId}_orders_sync_error`;

export function recordOrdersSyncError(merchantId: string, error: unknown): void {
  try {
    // Pesan mentah dari server hanya masuk console di pemanggil; yang
    // disimpan untuk ditampilkan ke kasir adalah kalimat yang jelas.
    void error;
    const message = 'Transaksi belum tersinkron ke perangkat lain. Periksa koneksi internet, lalu buka kembali aplikasi. Data di perangkat ini tetap tersimpan.';
    localStorage.setItem(ordersSyncErrorKey(merchantId), JSON.stringify({ message, at: Date.now() }));
  } catch {
    // Abaikan: catatan error tidak boleh mengganggu kasir.
  }
}

export function readOrdersSyncError(merchantId: string): { message: string; at: number } | null {
  try {
    const raw = localStorage.getItem(ordersSyncErrorKey(merchantId));
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed.message === 'string' && Number.isFinite(Number(parsed.at))) {
      return { message: parsed.message, at: Number(parsed.at) };
    }
    return null;
  } catch {
    return null;
  }
}

export function clearOrdersSyncError(merchantId: string): void {
  try {
    localStorage.removeItem(ordersSyncErrorKey(merchantId));
  } catch {
    // Abaikan.
  }
}

const orderTombstonesKey = (merchantId: string, businessType: string): string =>
  `yupos_${merchantId}_${businessType}_orders_tombstones`;

function readLocalOrderTombstones(merchantId: string, businessType: string): OrderTombstone[] {
  try {
    const raw = localStorage.getItem(orderTombstonesKey(merchantId, businessType));
    const parsed = raw ? JSON.parse(raw) : null;
    return Array.isArray(parsed) ? parsed as OrderTombstone[] : [];
  } catch {
    return [];
  }
}

function writeLocalOrderTombstones(merchantId: string, businessType: string, tombstones: OrderTombstone[]): void {
  try {
    localStorage.setItem(orderTombstonesKey(merchantId, businessType), JSON.stringify(tombstones));
  } catch (error) {
    console.warn('Order tombstone cache write failed:', error);
  }
}

/**
 * Baca tombstone penghapusan order dari cloud, digabung dengan cache
 * lokal. Gagal baca (offline/ditolak) memakai cache lokal saja.
 */
export async function readOrderTombstones(merchantId: string, businessType: BusinessType): Promise<OrderTombstone[]> {
  const id = requireMerchantId(merchantId);
  const local = readLocalOrderTombstones(id, businessType);
  try {
    const snap = await getDoc(doc(db, 'yupos_transactions', id, businessType, ORDERS_TOMBSTONES_DOC_ID));
    const cloud = snap.exists() && Array.isArray(snap.data()?.list) ? snap.data()!.list as OrderTombstone[] : [];
    const merged = mergeOrderTombstones([...cloud, ...local], []);
    writeLocalOrderTombstones(id, businessType, merged);
    return merged;
  } catch (error) {
    console.warn('Order tombstones cloud read failed, using local cache:', error);
    return local;
  }
}

async function writeOrderTombstones(merchantId: string, businessType: BusinessType, tombstones: OrderTombstone[]): Promise<void> {
  writeLocalOrderTombstones(merchantId, businessType, tombstones);
  await setDoc(
    doc(db, 'yupos_transactions', merchantId, businessType, ORDERS_TOMBSTONES_DOC_ID),
    sanitizeFirestoreData({ list: tombstones, merchantId, businessType, updatedAt: Date.now() }),
    { merge: true },
  );
}

/**
 * Baca seluruh orders dari cloud: dokumen legacy `orders` digabung
 * dengan dokumen chunk per bulan (`orders-YYYY-MM`, dst.) berdasarkan
 * ID, chunk menang untuk ID yang sama. Mengembalikan null bila belum
 * ada dokumen orders sama sekali di cloud.
 *
 * Chunk diambil per dokumen berdasarkan dokumen index `orders_index`,
 * BUKAN query list satu subkoleksi: rules Firestore live bisa saja
 * hanya mengizinkan `get` per dokumen, dan query list yang ditolak
 * membuat seluruh hydrate gagal diam-diam (omzet tetap kosong di
 * perangkat lain). Bila index belum ada (chunk ditulis versi sebelum
 * index), dicoba query list; bila itu pun ditolak, dokumen chunk
 * bulan-bulan terakhir di-probe satu per satu.
 */
export async function readOrdersFromFirestore(merchantId: string, businessType: BusinessType): Promise<Order[] | null> {
  const id = requireMerchantId(merchantId);
  const ordersCollection = ['yupos_transactions', id, businessType] as const;

  const [legacySnap, indexSnap, tombstones] = await Promise.all([
    getDoc(doc(db, ...ordersCollection, LEGACY_ORDERS_DOC_ID)),
    getDoc(doc(db, ...ordersCollection, ORDERS_INDEX_DOC_ID)).catch(() => null),
    readOrderTombstones(id, businessType),
  ]);
  const legacyList = legacySnap.exists() && Array.isArray(legacySnap.data()?.list)
    ? legacySnap.data()!.list as unknown[]
    : null;

  const readChunkLists = async (docIds: string[]): Promise<unknown[][]> => {
    const snaps = await Promise.all(docIds.map((docId) =>
      getDoc(doc(db, ...ordersCollection, docId)).catch(() => null),
    ));
    const lists: unknown[][] = [];
    for (const snap of snaps) {
      if (snap?.exists() && Array.isArray(snap.data()?.list)) lists.push(snap.data()!.list as unknown[]);
    }
    return lists;
  };

  const indexedIds = indexSnap?.exists() && Array.isArray(indexSnap.data()?.chunkDocIds)
    ? (indexSnap.data()!.chunkDocIds as unknown[]).filter(
        (docId): docId is string => typeof docId === 'string' && docId.startsWith('orders-'),
      )
    : [];

  let chunkLists: unknown[][] = [];
  if (indexedIds.length > 0) {
    chunkLists = await readChunkLists(indexedIds);
  } else {
    try {
      const snapshot = await getDocs(collection(db, ...ordersCollection));
      snapshot.forEach((docSnap) => {
        if (docSnap.id === LEGACY_ORDERS_DOC_ID || !isOrderChunkDocId(docSnap.id)) return;
        const list = docSnap.data()?.list;
        if (Array.isArray(list)) chunkLists.push(list);
      });
    } catch (error) {
      // Query list ditolak (mis. rules hanya mengizinkan get per dokumen):
      // probe dokumen chunk bulan-bulan terakhir satu per satu.
      console.warn('Orders list query failed, probing chunk documents:', error);
      chunkLists = await readChunkLists(recentOrderChunkDocIds());
    }
  }

  if (legacyList === null && chunkLists.length === 0) return null;
  // Order yang sudah dihapus permanen di perangkat lain tidak boleh
  // muncul lagi dari dokumen legacy/chunk lama.
  return filterTombstonedOrders(
    mergeOrderLists([legacyList || [], ...chunkLists]) as Order[],
    tombstones,
  );
}

const orderChunkHashesKey = (merchantId: string, businessType: string): string =>
  `yupos_${merchantId}_${businessType}_orders_chunk_hashes`;

function readOrderChunkHashes(merchantId: string, businessType: string): Record<string, string> {
  try {
    const raw = localStorage.getItem(orderChunkHashesKey(merchantId, businessType));
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' ? parsed as Record<string, string> : {};
  } catch {
    return {};
  }
}

function writeOrderChunkHashes(merchantId: string, businessType: string, hashes: Record<string, string>): void {
  try {
    localStorage.setItem(orderChunkHashesKey(merchantId, businessType), JSON.stringify(hashes));
  } catch (error) {
    console.warn('Order chunk hash cache write failed:', error);
  }
}

/**
 * Tulis orders ke cloud sebagai dokumen per bulan. Hanya bulan yang
 * isinya berubah (hash berbeda) yang ditulis, kecuali `force`.
 * Chunk lama yang sudah tidak ada isinya dikosongkan agar tidak
 * menghidupkan kembali order yang sudah dihapus di perangkat baru.
 * Mengembalikan hash terbaru untuk disimpan SETELAH server mengakui
 * penulisan; pemanggil yang bertanggung jawab menyimpannya.
 */
export async function writeOrderChunks(
  merchantId: string,
  businessType: BusinessType,
  orders: Order[],
  options: { force?: boolean } = {},
): Promise<{ hashes: Record<string, string>; writtenDocIds: string[] }> {
  const id = requireMerchantId(merchantId);
  const docs = buildOrderChunkDocs(orders);
  const previousHashes = readOrderChunkHashes(id, businessType);
  const nextHashes: Record<string, string> = {};
  const writes: Promise<void>[] = [];
  const writtenDocIds: string[] = [];

  for (const [docId, list] of docs.entries()) {
    const hash = hashOrderChunk(list);
    nextHashes[docId] = hash;
    if (!options.force && previousHashes[docId] === hash) continue;
    writtenDocIds.push(docId);
    writes.push(setDoc(
      doc(db, 'yupos_transactions', id, businessType, docId),
      sanitizeFirestoreData({ list, merchantId: id, businessType, updatedAt: Date.now() }),
      { merge: true },
    ));
  }

  // Chunk yang sebelumnya ada tetapi sekarang kosong: kosongkan isinya
  // di cloud supaya perangkat lain tidak membaca data basi.
  for (const docId of Object.keys(previousHashes)) {
    if (docs.has(docId)) continue;
    writtenDocIds.push(docId);
    writes.push(setDoc(
      doc(db, 'yupos_transactions', id, businessType, docId),
      sanitizeFirestoreData({ list: [], merchantId: id, businessType, updatedAt: Date.now() }),
      { merge: true },
    ));
  }

  // Index chunk agar perangkat lain bisa membaca chunk per dokumen
  // tanpa query list subkoleksi (yang bisa ditolak rules live).
  if (writtenDocIds.length > 0 || options.force) {
    writes.push(setDoc(
      doc(db, 'yupos_transactions', id, businessType, ORDERS_INDEX_DOC_ID),
      sanitizeFirestoreData({ chunkDocIds: [...docs.keys()], merchantId: id, businessType, updatedAt: Date.now() }),
      { merge: true },
    ));
  }

  await Promise.all(writes);
  return { hashes: nextHashes, writtenDocIds };
}

export type OrdersSyncOptions = {
  /** Tulis ulang semua chunk walau hash sama (retry/migrasi). */
  force?: boolean;
  /**
   * Dipanggil bila transaksi sudah tersimpan di perangkat tetapi belum
   * diakui server (offline atau ditolak), agar kasir diberi tahu —
   * sebelumnya kegagalan ini diam-diam dan omzet tidak pernah sampai
   * ke perangkat lain.
   */
  onWarning?: (message: string) => void;
};

export function syncOrdersToFirebase(
  orders: Order[],
  merchantId: string = '',
  businessType: BusinessType = 'barbershop',
  options: OrdersSyncOptions = {},
): Promise<boolean> {
  return enqueueSync(`orders:${merchantId}:${businessType}`, async () => {
    try {
      const id = requireMerchantId(merchantId);
      const previousOrders = loadMerchantOrders(id, businessType);
      const previousIds = new Set(previousOrders.map((o) => String(o.id)));
      let normalized = normalizeOrderIds(dedupeOrders(orders.map(o => ({ ...o, merchantId: id, businessType }))));
      const incomingIds = new Set(normalized.map((o) => String(o.id)));

      // Penghapusan permanen menyebar lewat tombstone: ID yang hilang
      // dari daftar dibanding cache lokal dicatat sebagai terhapus,
      // agar perangkat lain ikut menghapusnya (sebelumnya salinan
      // lokal perangkat lain selalu mempertahankan/menghidupkannya).
      const removedIds = [...previousIds].filter((orderId) => !incomingIds.has(orderId));
      const localTombstones = readLocalOrderTombstones(id, businessType);
      const tombstonedIds = new Set(localTombstones.map((item) => String(item.id)));
      // Salinan basi order yang sudah dihapus di perangkat lain tidak
      // boleh ditulis kembali; order tombstone yang sengaja dimasukkan
      // lagi (mis. restore backup) justru mengangkat tombstone-nya.
      const staleIds = normalized
        .map((o) => String(o.id))
        .filter((orderId) => tombstonedIds.has(orderId) && previousIds.has(orderId));
      const reAddedIds = normalized
        .map((o) => String(o.id))
        .filter((orderId) => tombstonedIds.has(orderId) && !previousIds.has(orderId));
      if (staleIds.length > 0) {
        const stale = new Set(staleIds);
        normalized = normalized.filter((o) => !stale.has(String(o.id)));
      }
      if (removedIds.length > 0 || reAddedIds.length > 0) {
        try {
          const cloudTombstones = await readOrderTombstones(id, businessType);
          const reAdded = new Set(reAddedIds);
          const nextTombstones = mergeOrderTombstones(
            cloudTombstones.filter((item) => !reAdded.has(String(item.id))),
            removedIds,
          );
          await writeOrderTombstones(id, businessType, nextTombstones);
        } catch (error) {
          console.error('Firebase order tombstones sync failed:', error);
          recordOrdersSyncError(id, error);
        }
      }

      const { hashes, writtenDocIds } = await writeOrderChunks(id, businessType, normalized, { force: options.force });
      saveMerchantOrders(id, businessType, normalized, true);

      if (writtenDocIds.length === 0) {
        clearPendingSync(id, 'orders');
        return true;
      }

      // Dengan cache persisten, setDoc selesai begitu masuk antrean
      // lokal — server bisa saja menolaknya belakangan (mis. dokumen
      // kegedean) tanpa error apa pun di kasir. Tunggu pengakuan
      // server di latar belakang: penjualan tidak diblokir, tetapi
      // hash chunk hanya disimpan dan penanda pending hanya dihapus
      // setelah server benar-benar menerima. Bila gagal/timeout,
      // penanda pending memastikan dicoba ulang dan kasir diperingatkan.
      markPendingSync(id, 'orders');
      void waitForPendingWrites(db).then(
        () => {
          writeOrderChunkHashes(id, businessType, hashes);
          clearPendingSync(id, 'orders');
          clearOrdersSyncError(id);
        },
        (error) => {
          console.error('Firebase orders server acknowledgement failed:', error);
          recordOrdersSyncError(id, error);
          options.onWarning?.('Transaksi tersimpan di perangkat ini, tetapi belum terkirim ke perangkat lain. Periksa koneksi internet. Pengiriman akan dicoba ulang otomatis.');
        },
      );

      return true;
    } catch (err) {
      console.error('Firebase orders sync failed:', err);
      recordOrdersSyncError(merchantId, err);
      markPendingSync(merchantId, 'orders');
      return false;
    }
  });
}

export function syncExpensesToFirebase(expenses: Expense[], merchantId: string = '', businessType: BusinessType = 'barbershop'): Promise<boolean> {
  return enqueueSync(`expenses:${merchantId}:${businessType}`, async () => {
    try {
      const id = requireMerchantId(merchantId);
      const clean = expenses.map(e => ({ ...e, merchantId: id, businessType }));
      await setDoc(
        doc(db, 'yupos_finances', id, businessType, 'expenses'),
        sanitizeFirestoreData({ list: clean, merchantId: id, businessType, updatedAt: Date.now() }),
        { merge: true },
      );
      saveMerchantExpenses(id, businessType, clean, true);
      clearPendingSync(id, 'expenses');
      return true;
    } catch (err) {
      console.error('Firebase expenses sync failed:', err);
      markPendingSync(merchantId, 'expenses');
      return false;
    }
  });
}

export function syncPettyCashToFirebase(amount: number, merchantId: string = '', businessType: BusinessType = 'barbershop'): Promise<boolean> {
  return enqueueSync(`pettyCash:${merchantId}:${businessType}`, async () => {
    try {
      const id = requireMerchantId(merchantId);
      const cleanAmount = Number(amount) || 0;
      await setDoc(
        doc(db, 'yupos_finances', id, businessType, 'pettyCash'),
        sanitizeFirestoreData({ amount: cleanAmount, merchantId: id, businessType, updatedAt: Date.now() }),
        { merge: true },
      );
      saveMerchantPettyCash(id, businessType, cleanAmount, true);
      clearPendingSync(id, 'pettyCash');
      return true;
    } catch (err) {
      console.error('Firebase petty cash sync failed:', err);
      markPendingSync(merchantId, 'pettyCash');
      return false;
    }
  });
}

/**
 * Coba ulang semua sinkronisasi yang sebelumnya gagal (mis. saat offline).
 *
 * Dipanggil saat aplikasi dibuka setelah hydrate dan saat browser kembali
 * online. Setiap koleksi dikirim ulang dari data lokal terbaru memakai
 * fungsi sync yang sama — penulisannya memakai setDoc whole-list dengan
 * dedupe/normalisasi ID, jadi retry bersifat idempotent dan tidak
 * menduplikasi data. Bila perangkat masih offline, tidak ada yang
 * dilakukan dan penanda tetap tersimpan untuk percobaan berikutnya.
 * Mengembalikan true hanya bila tidak ada lagi penanda yang tersisa.
 */
export async function flushPendingSyncs(merchantId: string, businessType: BusinessType): Promise<boolean> {
  const id = String(merchantId || '').trim();
  if (!id || id === 'default' || id === 'merchant_default') return false;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;

  const pending = readPendingSyncs(id);
  if (pending.length === 0) return true;

  const results = await Promise.allSettled(
    pending.map(async (kind) => {
      switch (kind) {
        case 'settings':
          return syncConfigToFirebase(loadMerchantSettings(id), id);
        case 'products':
          return syncProductsToFirebase(loadMerchantProducts(id, businessType), id, businessType);
        case 'orders':
          // Force: penanda pending berarti kiriman sebelumnya belum diakui
          // server, jadi semua chunk ditulis ulang walau hash sama.
          return syncOrdersToFirebase(loadMerchantOrders(id, businessType), id, businessType, { force: true });
        case 'expenses':
          return syncExpensesToFirebase(loadMerchantExpenses(id, businessType), id, businessType);
        case 'pettyCash':
          return syncPettyCashToFirebase(loadMerchantPettyCash(id, businessType), id, businessType);
        case 'customers':
          return syncCustomersToFirebase(id, loadCustomers(id));
        default:
          return true;
      }
    }),
  );

  return results.every((result) => result.status === 'fulfilled' && result.value === true);
}
