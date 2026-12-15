import { db } from "../config/firebase";
import { doc, setDoc } from "firebase/firestore";
import { getActiveSchoolId } from "./firestoreSync";
import { sanitizeDocument } from "@/utils/firestoreSanitize";
import { pullDocument, canPull, isQuotaError } from "./centralizedPull";

export interface ActiveLicensePayload {
  schoolId: string;
  status: string;
  expiresAt: string;
  monthlyPaymentDueDate: string;
  daysRemaining: number;
  activeSeats: number;
  feePerSeat: number;
  monthlyLicenseFeePerSeat: number;
  billingDueDayOfMonth: number;
  gracePeriodDays: number;
  isLocked?: boolean;
  lastSyncedAt: string;
  [key: string]: any;
}

const LOCAL_STORAGE_LICENSE_KEY = "munyaka_active_license_payload_v1";

/**
 * Read cached active license payload synchronously from localStorage.
 * Ensures app boot never hangs on "Loading Munyaka Portal...".
 */
export function getActiveLicenseSync(): ActiveLicensePayload {
  try {
    const stored = localStorage.getItem(LOCAL_STORAGE_LICENSE_KEY);
    const monthlyPaymentDueDate = localStorage.getItem('monthlyPaymentDueDate') || localStorage.getItem('munyaka_billing_due_date') || localStorage.getItem('munyaka_payment_due_date') || (stored ? JSON.parse(stored).monthlyPaymentDueDate : null) || '2026-11-30';
    const monthlyLicenseFeePerSeat = Number(localStorage.getItem('monthlyLicenseFeePerSeat') || localStorage.getItem('munyaka_fee_per_seat') || (stored ? (JSON.parse(stored).monthlyLicenseFeePerSeat ?? JSON.parse(stored).feePerSeat) : null) || 150);
    const activeSeats = Number(localStorage.getItem('munyaka_active_seats') || (stored ? (JSON.parse(stored).activeSeats ?? JSON.parse(stored).totalSeats) : null) || 480);
    const billingDueDayOfMonth = Number(localStorage.getItem('billingDueDayOfMonth') || localStorage.getItem('munyaka_billing_due_day') || (stored ? JSON.parse(stored).billingDueDayOfMonth : null) || 5);
    const gracePeriodDays = Number(localStorage.getItem('gracePeriodDays') || localStorage.getItem('munyaka_billing_grace_period') || (stored ? JSON.parse(stored).gracePeriodDays : null) || 7);
    const status = localStorage.getItem('munyaka_billing_status') || (stored ? JSON.parse(stored).status : null) || 'ACTIVE';
    const isLocked = localStorage.getItem('isTeacherAppLocked') === 'true' || (stored ? Boolean(JSON.parse(stored).isLocked) : false);

    // Compute days remaining from monthlyPaymentDueDate
    let dueDateObj: Date;
    if (monthlyPaymentDueDate.includes('/')) {
      const parts = monthlyPaymentDueDate.split('/');
      if (parts.length === 3) {
        if (parts[0].length === 4) {
          dueDateObj = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
        } else {
          // DD/MM/YYYY
          dueDateObj = new Date(Number(parts[2]), Number(parts[1]) - 1, Number(parts[0]));
        }
      } else {
        dueDateObj = new Date(monthlyPaymentDueDate);
      }
    } else {
      dueDateObj = new Date(monthlyPaymentDueDate);
    }

    if (isNaN(dueDateObj.getTime())) dueDateObj = new Date(2026, 10, 30);
    const now = new Date();
    const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const dueMidnight = new Date(dueDateObj.getFullYear(), dueDateObj.getMonth(), dueDateObj.getDate());
    const daysRemaining = Math.ceil((dueMidnight.getTime() - todayMidnight.getTime()) / (1000 * 60 * 60 * 24));
    const computedStatus = daysRemaining < 0 ? 'EXPIRED' : (daysRemaining <= gracePeriodDays ? 'DUE' : status);

    const parsed = stored ? JSON.parse(stored) : {};
    return {
      ...parsed,
      schoolId: getActiveSchoolId(),
      status: computedStatus,
      monthlyPaymentDueDate,
      expiresAt: monthlyPaymentDueDate,
      monthlyLicenseFeePerSeat,
      feePerSeat: monthlyLicenseFeePerSeat,
      activeSeats,
      billingDueDayOfMonth,
      gracePeriodDays,
      daysRemaining,
      isLocked,
      lastSyncedAt: new Date().toISOString()
    };
  } catch (e) {
    console.error("Error reading active license sync from localStorage:", e);
  }

  // Fallback defaults
  const status = localStorage.getItem('munyaka_billing_status') || 'ACTIVE';
  const monthlyPaymentDueDate = localStorage.getItem('monthlyPaymentDueDate') || localStorage.getItem('munyaka_billing_due_date') || localStorage.getItem('munyaka_payment_due_date') || '2026-11-30';
  const activeSeats = Number(localStorage.getItem('munyaka_active_seats') || '480');
  const monthlyLicenseFeePerSeat = Number(localStorage.getItem('monthlyLicenseFeePerSeat') || localStorage.getItem('munyaka_fee_per_seat') || '150');
  const billingDueDayOfMonth = Number(localStorage.getItem('billingDueDayOfMonth') || localStorage.getItem('munyaka_billing_due_day') || '5');
  const gracePeriodDays = Number(localStorage.getItem('gracePeriodDays') || localStorage.getItem('munyaka_billing_grace_period') || '7');
  const isLocked = localStorage.getItem('isTeacherAppLocked') === 'true';

  // Compute days remaining from monthlyPaymentDueDate
  let dueDateObj: Date;
  if (monthlyPaymentDueDate.includes('/')) {
    const parts = monthlyPaymentDueDate.split('/');
    if (parts.length === 3) {
      // DD/MM/YYYY or YYYY/MM/DD
      if (parts[0].length === 4) {
        dueDateObj = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
      } else {
        dueDateObj = new Date(Number(parts[2]), Number(parts[1]) - 1, Number(parts[0]));
      }
    } else {
      dueDateObj = new Date(monthlyPaymentDueDate);
    }
  } else {
    dueDateObj = new Date(monthlyPaymentDueDate);
  }

  if (isNaN(dueDateObj.getTime())) dueDateObj = new Date(2026, 10, 30);
  const now = new Date();
  const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const dueMidnight = new Date(dueDateObj.getFullYear(), dueDateObj.getMonth(), dueDateObj.getDate());
  const daysRemaining = Math.ceil((dueMidnight.getTime() - todayMidnight.getTime()) / (1000 * 60 * 60 * 24));
}

/**
 * Save and sync subscription active_license state to Firestore and localStorage
 */
export async function saveActiveLicenseState(payload: Partial<ActiveLicensePayload>): Promise<void> {
  const schoolId = getActiveSchoolId();
  const current = getActiveLicenseSync();

  const monthlyPaymentDueDate = payload.monthlyPaymentDueDate || payload.expiresAt || payload.dueDate || current.monthlyPaymentDueDate || current.expiresAt;
  const monthlyLicenseFeePerSeat = payload.monthlyLicenseFeePerSeat ?? payload.feePerSeat ?? current.monthlyLicenseFeePerSeat ?? current.feePerSeat;
  const activeSeats = payload.activeSeats ?? current.activeSeats;
  const billingDueDayOfMonth = payload.billingDueDayOfMonth ?? current.billingDueDayOfMonth;
  const gracePeriodDays = payload.gracePeriodDays ?? current.gracePeriodDays;
  const status = payload.status || current.status;
  const isLocked = payload.isLocked ?? current.isLocked;

  // Compute days remaining from monthlyPaymentDueDate
  let dueDateObj: Date;
  if (monthlyPaymentDueDate.includes('/')) {
    const parts = monthlyPaymentDueDate.split('/');
    if (parts.length === 3) {
      if (parts[0].length === 4) {
        dueDateObj = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
      } else {
        dueDateObj = new Date(Number(parts[2]), Number(parts[1]) - 1, Number(parts[0]));
      }
    } else {
      dueDateObj = new Date(monthlyPaymentDueDate);
    }
  } else {
    dueDateObj = new Date(monthlyPaymentDueDate);
  }

  if (isNaN(dueDateObj.getTime())) dueDateObj = new Date(2026, 11, 29);
  const now = new Date();
  const todayMidnight = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const dueMidnight = new Date(dueDateObj.getFullYear(), dueDateObj.getMonth(), dueDateObj.getDate());
  const daysRemaining = Math.ceil((dueMidnight.getTime() - todayMidnight.getTime()) / (1000 * 60 * 60 * 24));

  const enhanced: ActiveLicensePayload = {
    ...current,
    ...payload,
    schoolId,
    monthlyPaymentDueDate,
    expiresAt: monthlyPaymentDueDate,
    daysRemaining,
    activeSeats,
    monthlyLicenseFeePerSeat,
    feePerSeat: monthlyLicenseFeePerSeat,
    billingDueDayOfMonth,
    gracePeriodDays,
    status,
    isLocked,
    lastSyncedAt: new Date().toISOString()
  };

  // 1. Immediate localStorage caching & event dispatch
  try {
    localStorage.setItem(LOCAL_STORAGE_LICENSE_KEY, JSON.stringify(enhanced));
    localStorage.setItem('monthlyPaymentDueDate', monthlyPaymentDueDate);
    localStorage.setItem('munyaka_billing_due_date', monthlyPaymentDueDate);
    localStorage.setItem('munyaka_payment_due_date', monthlyPaymentDueDate);
    localStorage.setItem('school_license_expiry', monthlyPaymentDueDate);
    localStorage.setItem('monthlyLicenseFeePerSeat', String(monthlyLicenseFeePerSeat));
    localStorage.setItem('munyaka_fee_per_seat', String(monthlyLicenseFeePerSeat));
    localStorage.setItem('billingDueDayOfMonth', String(billingDueDayOfMonth));
    localStorage.setItem('gracePeriodDays', String(gracePeriodDays));
    localStorage.setItem('munyaka_billing_status', status);
    localStorage.setItem('munyaka_payment_status', status);
    localStorage.setItem('munyaka_active_seats', String(activeSeats));
    if (isLocked !== undefined) {
      localStorage.setItem('isTeacherAppLocked', String(isLocked));
    }

    window.dispatchEvent(new CustomEvent('munyaka_license_updated', { detail: enhanced }));
    window.dispatchEvent(new Event('storage'));
    window.dispatchEvent(new Event('billing_invoices_updated'));
    window.dispatchEvent(new Event('fee_per_seat_updated'));
  } catch (e) {
    console.error("Error caching active license in localStorage:", e);
  }

  // 2. Persist to Firestore across all subscription paths with merge: true
  try {
    const mainRef = doc(db, "schools", schoolId, "subscriptions", "active_license");
    const mirrorRef1 = doc(db, "schools", schoolId, "system_settings", "active_license");
    const mirrorRef2 = doc(db, "schools", schoolId, "subscription", "main");
    const legacyGlobalRef = doc(db, "system_settings", "active_license");

    const cleanEnhanced = sanitizeDocument(enhanced, `schools/${schoolId}/subscriptions/active_license`);
    await Promise.all([
      setDoc(mainRef, cleanEnhanced, { merge: true }),
      setDoc(mirrorRef1, cleanEnhanced, { merge: true }),
      setDoc(mirrorRef2, cleanEnhanced, { merge: true }),
      setDoc(legacyGlobalRef, cleanEnhanced, { merge: true }).catch(() => {})
    ]);
  } catch (e) {
    console.error("Error saving active license state to Firestore:", e);
  }
}

/**
 * Subscribe to schools/munyaka-primary-js/subscriptions/active_license.
 *
 * READ-BUDGET: no continuous `onSnapshot` listener. The document is
 * read through the centralized pull (`getDoc`, strict 5-minute
 * cooldown) on subscribe; a manual "Sync Now" re-reads it via
 * `pullDocumentGoverned({ force: true })`. Quota errors fail silently
 * to the localStorage copy. The localStorage merge + event fan-out
 * below is unchanged.
 */
export function subscribeActiveLicense(onUpdate: (payload: ActiveLicensePayload) => void): () => void {
  const schoolId = getActiveSchoolId();

  try {
    onUpdate(getActiveLicenseSync());
  } catch (e) {}

  let cancelled = false;

  const applyRemote = (rawData: Record<string, any> | null) => {
    if (!rawData) return;
    const data = rawData as ActiveLicensePayload;
    try {
      const current = getActiveLicenseSync();
      const merged: ActiveLicensePayload = { ...current, ...data };
      localStorage.setItem(LOCAL_STORAGE_LICENSE_KEY, JSON.stringify(merged));

      const dueDate = merged.monthlyPaymentDueDate || merged.expiresAt;
      if (dueDate) {
        localStorage.setItem('monthlyPaymentDueDate', dueDate);
        localStorage.setItem('munyaka_billing_due_date', dueDate);
        localStorage.setItem('school_license_expiry', dueDate);
      }
      const fee = merged.monthlyLicenseFeePerSeat ?? merged.feePerSeat;
      if (fee !== undefined) {
        localStorage.setItem('monthlyLicenseFeePerSeat', String(fee));
        localStorage.setItem('munyaka_fee_per_seat', String(fee));
      }
      if (merged.status) localStorage.setItem('munyaka_billing_status', merged.status);
      if (merged.activeSeats !== undefined) localStorage.setItem('munyaka_active_seats', String(merged.activeSeats));
      if (merged.isLocked !== undefined) localStorage.setItem('isTeacherAppLocked', String(merged.isLocked));

      window.dispatchEvent(new CustomEvent('munyaka_license_updated', { detail: merged }));
      window.dispatchEvent(new Event('storage'));
      window.dispatchEvent(new Event('billing_invoices_updated'));
      window.dispatchEvent(new Event('fee_per_seat_updated'));
      onUpdate(merged);
    } catch (e) {
      onUpdate(data);
    }
  };

  // Centralized pull (getDoc) governed by the strict 5-minute cooldown.
  (async () => {
    if (!canPull()) return;
    try {
      const data = await pullDocument(
        `schools/${schoolId}/subscriptions/active_license`,
      );
      if (!cancelled) applyRemote(data);
    } catch (err: any) {
      if (!isQuotaError(err)) {
        console.warn("Firestore active_license pull warning:", err?.message || err);
      }
    }
  })();

  const handleStorage = () => {
    onUpdate(getActiveLicenseSync());
  };

  window.addEventListener('storage', handleStorage);
  window.addEventListener('munyaka_license_updated', handleStorage as EventListener);

  return () => {
    cancelled = true;
    window.removeEventListener('storage', handleStorage);
    window.removeEventListener('munyaka_license_updated', handleStorage as EventListener);
  };
}
