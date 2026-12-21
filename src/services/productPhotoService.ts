import { ProductItem } from '../types';

/**
 * Foto produk disimpan sebagai data URL JPEG terkompresi di field opsional
 * `imageUrl` pada dokumen katalog Firestore yang sudah ada
 * (yupos_catalog/{uid}/{businessType}/products, satu dokumen berisi seluruh
 * katalog). Firebase Storage belum terkonfigurasi di YUPOS, jadi foto harus
 * kecil: dokumen Firestore berbatas 1 MiB untuk SELURUH katalog.
 *
 * Karena itu foto diperkecil di perangkat sebelum disimpan (sisi terpanjang
 * maks 360 px, WebP (cadangan JPEG)) dan ditolak bila hasil kompresi masih terlalu besar,
 * agar satu foto tidak menggagalkan penyimpanan produk lain.
 */

/** Sisi terpanjang foto setelah diperkecil (px). */
export const PRODUCT_PHOTO_MAX_DIMENSION = 360;
/** Target ukuran hasil kompresi; kualitas diturunkan bertahap sampai tercapai. */
export const PRODUCT_PHOTO_TARGET_BYTES = 60 * 1024;
/** Batas keras hasil kompresi; di atas ini foto ditolak. */
export const PRODUCT_PHOTO_MAX_BYTES = 80 * 1024;
/** Batas ukuran file asal yang diterima untuk diproses. */
export const PRODUCT_PHOTO_MAX_SOURCE_BYTES = 15 * 1024 * 1024;
/**
 * Perkiraan batas aman dokumen katalog (batas Firestore 1 MiB). Bila total
 * katalog melewati ini, simpan produk dengan foto baru ditahan dan kasir
 * diminta menghapus foto lain terlebih dahulu.
 */
export const CATALOG_SAFE_BYTES = 950 * 1024;
/** Ambang peringatan halus di UI sebelum katalog mendekati batas. */
export const CATALOG_WARN_BYTES = 650 * 1024;

export interface CompressedProductPhoto {
  dataUrl: string;
  /** Perkiraan ukuran data URL dalam byte (yang tersimpan di dokumen). */
  bytes: number;
  width: number;
  height: number;
}

/** Perkiraan byte sebuah data URL sebagaimana tersimpan sebagai string. */
export function dataUrlBytes(dataUrl: string | undefined | null): number {
  return dataUrl ? dataUrl.length : 0;
}

/** Perkiraan total byte dokumen katalog (seluruh produk termasuk foto). */
export function estimateCatalogBytes(products: ProductItem[]): number {
  try {
    return JSON.stringify(products).length;
  } catch {
    return 0;
  }
}

/** Total byte foto seluruh produk dalam katalog. */
export function totalProductPhotoBytes(products: ProductItem[]): number {
  return products.reduce((sum, product) => sum + dataUrlBytes(product.imageUrl), 0);
}

export function formatPhotoSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  return `${Math.round(bytes / 1024)} KB`;
}

const loadImage = async (file: File): Promise<{ source: CanvasImageSource; width: number; height: number; close: () => void }> => {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
    } catch {
      // Lanjut ke jalur <img> di bawah (mis. format yang tidak didukung bitmap).
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error('decode'));
      element.src = url;
    });
    return { source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => URL.revokeObjectURL(url) };
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
};

/**
 * Validasi lalu kompres foto produk menjadi data URL WebP/JPEG kecil (Base64).
 * Melempar Error dengan pesan Bahasa Indonesia yang siap ditampilkan.
 */
export async function compressProductPhoto(file: File): Promise<CompressedProductPhoto> {
  if (!file || !file.type.startsWith('image/')) {
    throw new Error('File yang dipilih bukan gambar. Pilih foto berformat JPG, PNG, atau WebP.');
  }
  if (file.size > PRODUCT_PHOTO_MAX_SOURCE_BYTES) {
    throw new Error('Ukuran foto asal melebihi 15 MB. Pilih foto yang lebih kecil, lalu coba lagi.');
  }

  let loaded: Awaited<ReturnType<typeof loadImage>>;
  try {
    loaded = await loadImage(file);
  } catch {
    throw new Error('Foto belum dapat dibaca di perangkat ini. Gunakan foto berformat JPG atau PNG, lalu coba lagi.');
  }

  try {
    if (!loaded.width || !loaded.height) {
      throw new Error('Foto belum dapat dibaca di perangkat ini. Gunakan foto berformat JPG atau PNG, lalu coba lagi.');
    }

    // Turunkan dimensi/kualitas bertahap sampai target ukuran tercapai.
    // WebP lebih ringan dari JPEG pada kualitas setara; perangkat yang tidak
    // mendukung encode WebP otomatis jatuh ke JPEG (toDataURL mengembalikan
    // PNG bila format tidak didukung, jadi hasilnya diperiksa dulu).
    const attempts: Array<{ dimension: number; quality: number; type: 'image/webp' | 'image/jpeg' }> = [
      { dimension: PRODUCT_PHOTO_MAX_DIMENSION, quality: 0.8, type: 'image/webp' },
      { dimension: PRODUCT_PHOTO_MAX_DIMENSION, quality: 0.68, type: 'image/webp' },
      { dimension: 320, quality: 0.62, type: 'image/webp' },
      { dimension: PRODUCT_PHOTO_MAX_DIMENSION, quality: 0.72, type: 'image/jpeg' },
      { dimension: 320, quality: 0.6, type: 'image/jpeg' },
      { dimension: 280, quality: 0.55, type: 'image/jpeg' },
    ];

    let best: CompressedProductPhoto | null = null;
    for (const attempt of attempts) {
      const scale = Math.min(1, attempt.dimension / Math.max(loaded.width, loaded.height));
      const width = Math.max(1, Math.round(loaded.width * scale));
      const height = Math.max(1, Math.round(loaded.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Foto belum dapat diproses di perangkat ini. Coba lagi beberapa saat.');
      // Latar putih agar PNG transparan tidak menjadi hitam saat jadi JPEG.
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, width, height);
      context.drawImage(loaded.source, 0, 0, width, height);
      let dataUrl = canvas.toDataURL(attempt.type, attempt.quality);
      if (!dataUrl.startsWith(`data:${attempt.type}`)) {
        dataUrl = canvas.toDataURL('image/jpeg', attempt.quality);
      }
      best = { dataUrl, bytes: dataUrlBytes(dataUrl), width, height };
      if (best.bytes <= PRODUCT_PHOTO_TARGET_BYTES) break;
    }

    if (!best || best.bytes > PRODUCT_PHOTO_MAX_BYTES) {
      throw new Error('Foto masih terlalu besar setelah diperkecil. Pilih foto lain yang lebih sederhana, lalu coba lagi.');
    }
    return best;
  } finally {
    loaded.close();
  }
}
