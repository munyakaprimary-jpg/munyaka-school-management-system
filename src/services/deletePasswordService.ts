import { verifyActiveAdminPassword } from '@/services/adminCredentials';

/**
 * Delete-confirmation password helpers.
 *
 * The canonical source is the password configured in
 * Security & Authentication, read dynamically via
 * `verifyActiveAdminPassword()` at verification time — never a stale
 * snapshot or hardcoded fallback when a password has been configured.
 */
export const getActiveDeletePassword = (): string => {
  try {
    const rawSec = localStorage.getItem('security_auth_settings') ||
                   localStorage.getItem('system_settings') ||
                   localStorage.getItem('munyaka_security_settings');
    if (rawSec) {
      const parsed = JSON.parse(rawSec);
      const pass = parsed.deleteAdminPassword || parsed.adminPassword || parsed.adminPin;
      if (pass) return String(pass).trim();
    }
  } catch {}

  const legacy = localStorage.getItem('munyaka_admin_password') ||
                 localStorage.getItem('admin_pin') ||
                 localStorage.getItem('adminPassword') ||
                 localStorage.getItem('munyaka_admin_pass');
  if (legacy) return String(legacy).trim();

  return 'munyaka';
};

export const verifyDeleteAdminPassword = (inputPass: string): boolean => {
  return verifyActiveAdminPassword(inputPass);
};
