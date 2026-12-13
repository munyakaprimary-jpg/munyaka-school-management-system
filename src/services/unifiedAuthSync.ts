import { normalizeStaffCredential } from '@/utils/staffCanonicalUtils';

export const syncUnifiedAuthRecord = async (record: any) => {
  try {
    // Unified Auth mirror: accessCode is the ONLY credential field.
    const normalized = normalizeStaffCredential(record);
    const list = JSON.parse(localStorage.getItem('munyaka_user_accounts') || '[]');
    const index = list.findIndex((u: any) => u.email === normalized.email || u.id === normalized.id || u.staffId === normalized.staffId);
    if (index >= 0) {
      list[index] = normalizeStaffCredential({ ...list[index], ...normalized });
    } else {
      list.push(normalized);
    }
    localStorage.setItem('munyaka_user_accounts', JSON.stringify(list));
  } catch (e) {
    console.error('syncUnifiedAuthRecord error', e);
  }
};

export const hydrateUnifiedAuthFromFirestore = async () => {
  try {
    return JSON.parse(localStorage.getItem('munyaka_user_accounts') || '[]');
  } catch (e) {
    return [];
  }
};
