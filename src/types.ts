export type BusinessType =
  | 'barbershop'
  | 'salon'
  | 'fnb'
  | 'retail'
  | 'laundry'
  | 'workshop'
  | 'custom';

export type ItemType = 'service' | 'product';

export interface BusinessCategoryPreset {
  id: BusinessType;
  name: string;
  tagline: string;
  icon: string;
  identifierLabel: string;
  defaultStaffRoles: string[];
  defaultCategories: string[];
  defaultItems: ProductItem[];
  defaultPaymentMethods: string[];
}

export interface ProductItem {
  id: string;
  name: string;
  category: string;
  price: number;
  type: ItemType;
  reqStaffRole: string;
  available: boolean;
  stock?: number;
  /** Harga modal (cost price) per unit. Opsional — produk lama tanpa modal tetap tampil normal. */
  costPrice?: number;
  /**
   * Foto produk sebagai data URL JPEG terkompresi (maks ~480 px, lihat
   * productPhotoService). Opsional — produk lama tanpa foto tetap tampil
   * dengan ikon seperti sebelumnya. Ikut tersimpan di dokumen katalog
   * Firestore yang sama, sehingga tersinkron antarperangkat.
   */
  imageUrl?: string;
  sku?: string;
  deleted?: boolean;
  businessType?: BusinessType;
  merchantId?: string;
}

export interface CartItem extends ProductItem {
  qty: number;
  note?: string;
  assignedTo?: string;
}

export type OrderStatus = 'selesai' | 'pending' | 'batal';

export interface Order {
  id: string;
  date: string;
  time: string;
  timestamp: number;
  customer: string;
  customerPhone?: string;
  customerCode?: string;
  customerIsMember?: boolean;
  items: CartItem[];
  subtotal: number;
  discount: number;
  discountType: 'Rp' | '%';
  discountValue: number;
  ppn?: number;
  ppnRate?: number;
  total: number;
  status: OrderStatus;
  payment: string;
  /** Uang tunai yang diterima dari customer (hanya transaksi Cash selesai). */
  cashReceived?: number;
  /** Kembalian yang diberikan ke customer = cashReceived - total (hanya Cash selesai). */
  changeAmount?: number;
  shift: string;
  cashierName: string;
  businessType?: BusinessType;
  merchantId?: string;
}

export interface MembershipVisit {
  id: string;
  date: string;
  time: string;
  amount: number;
  orderId?: string;
  services: string[];
  staff: string[];
}

/** Universal membership reward configuration. */
export type MembershipRewardType = 'percentage' | 'fixed' | 'freeItem' | 'custom';

export interface MembershipReward {
  id: string;
  name: string;
  type: MembershipRewardType;
  requiredVisits: number;
  value?: number;
  itemId?: string;
  itemName?: string;
  description?: string;
  active: boolean;
}

export interface MembershipRedemption {
  id: string;
  rewardId?: string;
  type: MembershipRewardType | string;
  rewardName?: string;
  date: string;
  visitCount: number;
}

export interface Customer {
  id: string;
  merchantId?: string;
  name: string;
  phone: string;
  customerCode: string;
  visitCount: number;
  isMember: boolean;
  memberSince?: string;
  totalSpent: number;
  lastVisit: string;
  notes?: string;
  createdAt?: number;
  visitHistory?: MembershipVisit[];
  membershipVisits?: MembershipVisit[];
  membershipRedemptions?: MembershipRedemption[];
}

export interface Expense {
  id: number | string;
  date: string;
  timestamp: number;
  payment: 'KAS TUNAI' | 'KAS NON PPN' | 'BANK / TRANSFER' | 'HUTANG USAHA' | string;
  category: string;
  name: string;
  amount: number;
  photo?: string;
  businessType?: BusinessType;
  merchantId?: string;
}

export interface PortalPins {
  admin?: string;
  pos?: string;
  customers?: string;
  revenue?: string;
  extract?: string;
  expenses?: string;
  inventory?: string;
  staff?: string;
  printer?: string;
  settings?: string;
  history?: string;
  historyDeletePin?: string;
  historyEditPin?: string;
  historyCancelPin?: string;
  productEditPin?: string;
  productDeletePin?: string;
  customerEditPin?: string;
  customerDeletePin?: string;
  expenseEditPin?: string;
  expenseDeletePin?: string;
  customPaymentPin?: string;
  /** PIN untuk membuka laporan penjualan per item di halaman Omzet. Kosong = laporan langsung terlihat. */
  itemSalesPin?: string;
}

export interface StoreSettings {
  businessType: BusinessType;
  customBusinessTypeName?: string;
  storeName: string;
  storeAddress: string;
  storePhone: string;
  footer: string;
  logoBase64: string;
  shift1Name: string;
  shift2Name: string;
  shift1Start?: string;
  shift1End?: string;
  shift2Start?: string;
  shift2End?: string;
  activeShift: '1' | '2';
  manualOverride: boolean;
  portalPins: PortalPins;
  btAutoPrint: boolean;
  printerPaperWidth?: '58mm' | '80mm';
  ppnEnabled?: boolean;
  ppnRate?: number;
  categories: string[];
  staffRoles: string[];
  staffList: Record<string, string[]>;
  customPaymentMethods?: string[];
  membershipRewards?: MembershipReward[];
}

export interface MerchantUser {
  uid: string;
  email: string | null;
  displayName: string | null;
}

export type MerchantLicenseStatus = 'active' | 'suspended' | 'pending';

export interface MerchantProfile {
  uid: string;
  businessName: string;
  businessType: BusinessType;
  businessTypeCustom?: string;
  address?: string;
  phone?: string;
  licenseStatus: MerchantLicenseStatus;
  createdAt?: unknown;
  updatedAt?: unknown;
}
