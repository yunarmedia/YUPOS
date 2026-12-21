import { doc, getDoc, setDoc } from 'firebase/firestore';
import { db } from '../config/firebase';
import { BusinessType, Order } from '../types';
import { clearOrdersSyncError, readOrdersFromFirestore, readOrderTombstones, recordOrdersSyncError, writeOrderChunks } from './storageService';
import { filterTombstonedOrders } from './orderChunks';
import { markPendingSync } from './pendingSync';

type JsonRecord = Record<string, unknown>;

const hydrationInFlight = new Map<string, Promise<boolean>>();

function readLocal<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function writeLocal(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (error) {
    console.warn('Merchant local cache write failed:', error);
  }
}

function isMeaningful(value: unknown): boolean {
  if (typeof value === 'string') return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (value && typeof value === 'object') return Object.keys(value as object).length > 0;
  return value !== undefined && value !== null;
}

function settingsRichness(settings: JsonRecord): number {
  const keys = [
    'storeName',
    'storeAddress',
    'storePhone',
    'footer',
    'logoBase64',
    'customBusinessTypeName',
    'categories',
    'staffRoles',
    'staffList',
    'customPaymentMethods',
    'membershipRewards',
    'shift1Name',
    'shift2Name',
    'shift1Start',
    'shift1End',
    'shift2Start',
    'shift2End',
    'portalPins',
  ];
  return keys.reduce((score, key) => score + (isMeaningful(settings[key]) ? 1 : 0), 0);
}

function cloudUpdatedAt(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (value && typeof value === 'object' && 'toMillis' in value && typeof (value as { toMillis?: unknown }).toMillis === 'function') {
    try { return Number((value as { toMillis: () => number }).toMillis()) || 0; } catch { return 0; }
  }
  return 0;
}

function localUpdatedAt(merchantId: string): number {
  try {
    const raw = localStorage.getItem(`yupos_${merchantId}_settings_meta`);
    const parsed = raw ? JSON.parse(raw) : null;
    const value = Number(parsed?.updatedAt);
    return Number.isFinite(value) ? value : 0;
  } catch {
    return 0;
  }
}

function mergeSettings(local: JsonRecord, cloud: JsonRecord, merchantId: string): { settings: JsonRecord; preferLocal: boolean } {
  const localTimestamp = localUpdatedAt(merchantId);
  const cloudTimestamp = cloudUpdatedAt(cloud.updatedAt);

  // Normal operation is timestamp-authoritative. A local timestamp newer than
  // the cloud snapshot means the merchant changed data after that snapshot.
  if (localTimestamp > 0 && localTimestamp > cloudTimestamp) {
    return { settings: { ...cloud, ...local }, preferLocal: true };
  }

  // Backward compatibility for snapshots created before settings metadata was
  // introduced: retain the old recovery rule only when no local timestamp exists.
  if (localTimestamp === 0 && settingsRichness(local) > settingsRichness(cloud)) {
    return { settings: { ...cloud, ...local }, preferLocal: true };
  }

  const merged: JsonRecord = { ...local };
  for (const [key, cloudValue] of Object.entries(cloud)) {
    if (key === 'updatedAt' || key === 'merchantId') continue;
    const localValue = local[key];
    if (isMeaningful(cloudValue) || !isMeaningful(localValue)) {
      merged[key] = cloudValue;
    }
  }

  return { settings: merged, preferLocal: false };
}

/**
 * Gabungkan daftar lokal dan cloud berdasarkan ID.
 *
 * Sebelumnya hydrate bersifat cloud-menang: bila cloud tidak kosong,
 * daftar lokal langsung ditimpa cloud — transaksi yang dibuat saat
 * offline (hanya ada di lokal) bisa hilang saat aplikasi dibuka ulang.
 * Sekarang item yang hanya ada di lokal dipertahankan, item yang hanya
 * ada di cloud ikut masuk, dan untuk ID yang sama field cloud menjadi
 * acuan (field lokal yang tidak ada di cloud tetap dipertahankan).
 * Item tanpa ID dipertahankan apa adanya supaya tidak ada data yang
 * terbuang diam-diam. `hasLocalOnly` menandakan hasil gabungan memuat
 * item yang belum ada di cloud, sehingga pemanggil bisa menulisnya
 * kembali (repair) ke Firestore.
 */
export function mergeCloudList(
  local: unknown[],
  cloud: unknown[] | null,
): { value: unknown[] | null; hasLocalOnly: boolean } {
  const localList = Array.isArray(local) ? local : [];
  const cloudList = Array.isArray(cloud) ? cloud : null;

  if (!cloudList) {
    return { value: localList.length ? localList : null, hasLocalOnly: localList.length > 0 };
  }
  if (cloudList.length === 0 && localList.length > 0) {
    return { value: localList, hasLocalOnly: true };
  }

  const idOf = (item: unknown): string | null => {
    if (!item || typeof item !== 'object') return null;
    const raw = (item as { id?: unknown }).id;
    if (raw === undefined || raw === null) return null;
    const text = String(raw).trim();
    return text ? text : null;
  };

  const byId = new Map<string, unknown>();
  for (const item of cloudList) {
    const id = idOf(item);
    if (id) byId.set(id, item);
  }

  const merged: unknown[] = [...cloudList];
  let hasLocalOnly = false;

  for (const item of localList) {
    const id = idOf(item);
    if (!id) {
      merged.push(item);
      hasLocalOnly = true;
      continue;
    }
    const existing = byId.get(id);
    if (!existing) {
      byId.set(id, item);
      merged.push(item);
      hasLocalOnly = true;
    } else if (item && typeof item === 'object' && existing && typeof existing === 'object') {
      const index = merged.indexOf(existing);
      if (index >= 0) merged[index] = { ...item, ...existing };
    }
  }

  return { value: merged.length ? merged : null, hasLocalOnly };
}

/**
 * Restore merchant data from Firestore while also repairing Firestore from a
 * richer merchant-local cache. This is deliberately bidirectional because old
 * YUPOS builds could leave a partially initialized/default cloud document.
 *
 * Firebase Auth UID remains the tenant boundary; localStorage is only a cache.
 */
export async function hydrateMerchantDataFromFirebase(uid: string): Promise<boolean> {
  const merchantId = String(uid || '').trim();
  if (!merchantId) return false;

  const existing = hydrationInFlight.get(merchantId);
  if (existing) return existing;

  const operation = (async (): Promise<boolean> => {
    try {
    const settingsRef = doc(db, 'yupos_config', merchantId, 'settings', 'data');
    const settingsSnap = await getDoc(settingsRef);

    const localSettings = readLocal<JsonRecord>(`yupos_${merchantId}_settings`, {});
    const cloudSettings = settingsSnap.exists() ? (settingsSnap.data() || {}) : {};
    const mergedResult = mergeSettings(localSettings, cloudSettings, merchantId);

    const localBusinessType = String(localSettings.businessType || '').trim();
    const cloudBusinessType = String(cloudSettings.businessType || '').trim();
    const localTimestamp = localUpdatedAt(merchantId);
    const cloudTimestamp = cloudUpdatedAt(cloudSettings.updatedAt);

    // If the local cache has no persistence metadata (legacy YUPOS versions)
    // and already contains business data, do not let a stale/default cloud
    // businessType redirect the app into an empty namespace.
    const hasLocalBusinessData = localBusinessType
      ? ['products', 'orders', 'expenses', 'pettyCash'].some((dataType) => {
          try {
            const key = `yupos_${merchantId}_${localBusinessType}_${dataType}`;
            return localStorage.getItem(key) !== null;
          } catch {
            return false;
          }
        })
      : false;

    let businessType = String(mergedResult.settings.businessType || localBusinessType || cloudBusinessType || 'custom');

    if (
      localTimestamp === 0 &&
      hasLocalBusinessData &&
      localBusinessType &&
      cloudBusinessType &&
      cloudBusinessType !== localBusinessType
    ) {
      businessType = localBusinessType;
    }

    const mergedSettings: JsonRecord = {
      ...mergedResult.settings,
      businessType,
    };

    // If local contains the authoritative snapshot, repair Firestore with the
    // complete normalized document. Never use merge here: stale fields from a
    // previous schema must not survive a settings repair.
    const repairSettings =
      Object.keys(localSettings).length > 0 &&
      (!settingsSnap.exists() || mergedResult.preferLocal || localTimestamp > cloudTimestamp);

    if (repairSettings) {
      const repairUpdatedAt = Math.max(localTimestamp, Date.now());
      await setDoc(
        settingsRef,
        {
          ...mergedSettings,
          merchantId,
          updatedAt: repairUpdatedAt,
        },
      );

      try {
        localStorage.setItem(
          `yupos_${merchantId}_settings_meta`,
          JSON.stringify({ updatedAt: repairUpdatedAt }),
        );
      } catch (error) {
        console.warn('Merchant settings metadata repair failed:', error);
      }
    }

    writeLocal(`yupos_${merchantId}_settings`, mergedSettings);
    writeLocal('yupos_settings', mergedSettings);

    // Orders dibaca dari dokumen legacy + chunk per bulan yang digabung;
    // dokumen tunggal lama berhenti terupdate begitu melewati 1 MiB.
    // Kegagalan membaca orders tidak boleh menggagalkan hydrate data
    // lain (pengeluaran, modal, produk) dan harus tercatat agar kasir
    // diberi tahu — sebelumnya satu kegagalan membuat semuanya diam.
    const cloudOrders = await readOrdersFromFirestore(merchantId, businessType as BusinessType).catch((error) => {
      console.error('Merchant orders cloud read failed:', error);
      recordOrdersSyncError(merchantId, error);
      return null;
    });

    const [productsSnap, expensesSnap, pettyCashSnap, customersSnap] = await Promise.all([
      getDoc(doc(db, 'yupos_catalog', merchantId, businessType, 'products')),
      getDoc(doc(db, 'yupos_finances', merchantId, businessType, 'expenses')),
      getDoc(doc(db, 'yupos_finances', merchantId, businessType, 'pettyCash')),
      getDoc(doc(db, 'yupos_crm', merchantId, 'customers', 'data')),
    ]);

    const chooseList = <T,>(localKey: string, cloudValue: unknown): { value: T[] | null; repair: boolean } => {
      const local = readLocal<T[]>(localKey, []);
      const cloud = Array.isArray(cloudValue) ? (cloudValue as T[]) : null;

      // Gabung, bukan timpa: item lokal yang belum naik ke cloud (mis. dibuat
      // saat offline) harus dipertahankan, lalu ditulis kembali ke Firestore.
      const merged = mergeCloudList(local as unknown[], cloud as unknown[] | null);
      return { value: (merged.value as T[] | null) ?? null, repair: merged.hasLocalOnly };
    };

    const productsKey = `yupos_${merchantId}_${businessType}_products`;
    const ordersKey = `yupos_${merchantId}_${businessType}_orders`;
    const expensesKey = `yupos_${merchantId}_${businessType}_expenses`;
    const customersKey = `yupos_${merchantId}_customers`;

    const products = chooseList<unknown>(productsKey, productsSnap.exists() ? productsSnap.data()?.items : null);

    // Order yang dihapus permanen di perangkat lain (tombstone) harus
    // ikut terhapus dari cache lokal perangkat ini, bukan dipertahankan
    // lalu ditulis kembali ke cloud oleh repair.
    const tombstones = await readOrderTombstones(merchantId, businessType as BusinessType).catch(() => []);
    const localOrders = filterTombstonedOrders(readLocal<Order[]>(ordersKey, []), tombstones);
    const mergedOrders = mergeCloudList(localOrders as unknown[], cloudOrders as unknown[] | null);
    const orders = { value: (mergedOrders.value as unknown[] | null) ?? null, repair: mergedOrders.hasLocalOnly };
    const expenses = chooseList<unknown>(expensesKey, expensesSnap.exists() ? expensesSnap.data()?.list : null);
    const customers = chooseList<unknown>(customersKey, customersSnap.exists() ? customersSnap.data()?.list : null);

    if (products.value) {
      writeLocal(productsKey, products.value);
      if (products.repair) {
        await setDoc(
          doc(db, 'yupos_catalog', merchantId, businessType, 'products'),
          { items: products.value, merchantId, businessType, updatedAt: Date.now() },
          { merge: true },
        );
      }
    }

    if (orders.value || tombstones.length > 0) {
      writeLocal(ordersKey, orders.value || []);
      if (orders.repair && orders.value) {
        // Tulis kembali sebagai chunk per bulan (sekalian migrasi data
        // lokal yang belum pernah sampai ke cloud), lalu tandai pending
        // agar flush berikutnya memverifikasi pengakuan server.
        // Kegagalan di sini dicatat dan tidak memblokir data lain.
        try {
          await writeOrderChunks(merchantId, businessType as BusinessType, orders.value as Order[], { force: true });
          clearOrdersSyncError(merchantId);
        } catch (error) {
          console.error('Merchant orders cloud repair failed:', error);
          recordOrdersSyncError(merchantId, error);
        }
        markPendingSync(merchantId, 'orders');
      }
    }

    if (expenses.value) {
      writeLocal(expensesKey, expenses.value);
      if (expenses.repair) {
        await setDoc(
          doc(db, 'yupos_finances', merchantId, businessType, 'expenses'),
          { list: expenses.value, merchantId, businessType, updatedAt: Date.now() },
          { merge: true },
        );
      }
    }

    if (customers.value) {
      writeLocal(customersKey, customers.value);
      if (customers.repair) {
        await setDoc(
          doc(db, 'yupos_crm', merchantId, 'customers', 'data'),
          { list: customers.value, merchantId, updatedAt: Date.now() },
          { merge: true },
        );
      }
    }

    const pettyKey = `yupos_${merchantId}_${businessType}_pettyCash`;
    const localPettyRaw = localStorage.getItem(pettyKey);
    const cloudPetty = pettyCashSnap.exists() ? pettyCashSnap.data()?.amount : undefined;
    const localPetty = localPettyRaw === null ? undefined : Number(localPettyRaw);

    if (Number.isFinite(Number(cloudPetty))) {
      writeLocal(pettyKey, Number(cloudPetty));
    } else if (Number.isFinite(localPetty)) {
      writeLocal(pettyKey, localPetty);
      await setDoc(
        doc(db, 'yupos_finances', merchantId, businessType, 'pettyCash'),
        { amount: Number(localPetty), merchantId, businessType, updatedAt: Date.now() },
        { merge: true },
      );
    }

      return true;
    } catch (error) {
      console.error('Merchant cloud hydration/repair failed:', error);
      return false;
    }
  })();

  hydrationInFlight.set(merchantId, operation);
  void operation.finally(() => {
    if (hydrationInFlight.get(merchantId) === operation) hydrationInFlight.delete(merchantId);
  });
  return operation;
}
