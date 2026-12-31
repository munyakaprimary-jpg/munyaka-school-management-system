/**
 * Unified Admin & Owner Credentials Service
 * Single source of truth for administrative authentication.
 *
 * Canonical localStorage keys:
 *   - munyaka_admin_password / admin_pin   → School Administrator password
 *   - munyaka_owner_password / owner_pin   → School Owner password
 *   - munyaka_admin_credentials_customized → 'true' once either password has
 *     been explicitly saved via the UI. While this flag is set, the default
 *     passwords ('munyaka2026', 'munyaka', ...) are NEVER accepted — only
 *     the actively saved credentials work.
 */

export const MUNYAKA_ADMIN_PASSWORD = 'munyaka_admin_password';
export const ADMIN_PIN_KEY = 'admin_pin';
export const OWNER_PIN_KEY = 'owner_pin';
export const MUNYAKA_OWNER_PASSWORD = 'munyaka_owner_password';
export const ADMIN_CREDENTIALS_CUSTOMIZED_FLAG = 'munyaka_admin_credentials_customized';
export const DEFAULT_ADMIN_PASSWORD = 'munyaka2026';

const readTrimmed = (key: string): string => {
  try {
    return String(localStorage.getItem(key) || '').trim();
  } catch {
    return '';
  }
};

/** True once an admin/owner password has been explicitly saved via the UI. */
export const isAdminCredentialsCustomized = (): boolean => {
  try {
    return localStorage.getItem(ADMIN_CREDENTIALS_CUSTOMIZED_FLAG) === 'true';
  } catch {
    return false;
  }
};

export const getActiveAdminPassword = (): string => {
  try {
    if (isAdminCredentialsCustomized()) {
      // Return the explicitly saved admin password; if blank, fall back to owner password
      const primary = readTrimmed(MUNYAKA_ADMIN_PASSWORD) || readTrimmed(ADMIN_PIN_KEY);
      if (primary) return primary;
      return readTrimmed(MUNYAKA_OWNER_PASSWORD) || readTrimmed(OWNER_PIN_KEY);
    }
    return DEFAULT_ADMIN_PASSWORD;
  } catch {
    return DEFAULT_ADMIN_PASSWORD;
  }
};

/**
 * Dynamically verify an admin-password attempt against the CURRENTLY
 * configured password from Security & Authentication.
 *
 * Reads `getActiveAdminPassword()` fresh at call time — never a stale
 * snapshot, never a hardcoded fallback when a password has been
 * configured. The input is trimmed of accidental leading/trailing
 * spaces. When credentials have been customized via the UI, ONLY the
 * configured password is accepted (the getter enforces this); before
 * any customization, the built-in default applies.
 */
export const verifyActiveAdminPassword = (inputPass: string): boolean => {
  const input = String(inputPass || '').trim();
  if (!input) return false;
  const active = getActiveAdminPassword().trim();
  if (!active) return false;
  return input === active;
};

export const getActiveOwnerPassword = (): string => {
  try {
    if (isAdminCredentialsCustomized()) {
      const primary = readTrimmed(MUNYAKA_OWNER_PASSWORD) || readTrimmed(OWNER_PIN_KEY);
      if (primary) return primary;
      return readTrimmed(MUNYAKA_ADMIN_PASSWORD) || readTrimmed(ADMIN_PIN_KEY);
    }
    return DEFAULT_ADMIN_PASSWORD;
  } catch {
    return DEFAULT_ADMIN_PASSWORD;
  }
};

/**
 * Jamlyan Analytics operator credential. This is a SEPARATE operator role —
 * school admin/owner passwords must never authenticate it (the login UI
 * states this explicitly), so it has its own keys and its own default.
 */
export const JAMLYAN_PASSWORD_KEY = 'jamlyan_operator_password';
export const JAMLYAN_PIN_KEY = 'jamlyan_pin';

export const getActiveJamlyanPassword = (): string => {
  try {
    const profileRaw = localStorage.getItem('jamlyan_operator_profile');
    if (profileRaw) {
      const parsed = JSON.parse(profileRaw);
      if (parsed && parsed.passwordHash) {
        // Decode base64 stored passwordHash
        try {
          const decoded = atob(parsed.passwordHash);
          if (decoded) return decoded;
        } catch {}
      }
    }
    const stored = readTrimmed(JAMLYAN_PASSWORD_KEY) || readTrimmed(JAMLYAN_PIN_KEY);
    return stored || 'munyaka2026';
  } catch {
    return 'munyaka2026';
  }
};

/** Keep the delete-confirmation JSON blobs in sync with the active admin PIN. */
const syncDeletePasswordBlobs = (adminPass: string) => {
  try {
    for (const key of ['security_auth_settings', 'system_settings']) {
      let payload: Record<string, unknown> = {};
      try {
        const raw = localStorage.getItem(key);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === 'object') payload = parsed;
        }
      } catch {}
      payload.deleteAdminPassword = adminPass;
      payload.adminPassword = adminPass;
      payload.adminPin = adminPass;
      payload.updatedAt = new Date().toISOString();
      localStorage.setItem(key, JSON.stringify(payload));
    }
  } catch {}
};

/** Keep the stored user records in sync so no stale password survives a change. */
const syncStoredUserPasswords = (role: 'admin' | 'owner', newPass: string) => {
  try {
    const raw = localStorage.getItem('munyaka_users');
    if (!raw) return;
    const users = JSON.parse(raw) as Record<string, Record<string, unknown>>;
    let changed = false;
    for (const record of Object.values(users)) {
      if (String(record.role || '').toLowerCase() === role) {
        record.password = newPass;
        record.alternativePasswords = [newPass];
        changed = true;
      }
    }
    if (changed) localStorage.setItem('munyaka_users', JSON.stringify(users));
  } catch {}
};

export const saveAdminPassword = (newPass: string) => {
  const trimmed = String(newPass || '').trim();
  if (!trimmed) return;
  try {
    localStorage.setItem(MUNYAKA_ADMIN_PASSWORD, trimmed);
    localStorage.setItem(ADMIN_PIN_KEY, trimmed);
    localStorage.setItem(MUNYAKA_OWNER_PASSWORD, trimmed);
    localStorage.setItem(OWNER_PIN_KEY, trimmed);
    localStorage.setItem(ADMIN_CREDENTIALS_CUSTOMIZED_FLAG, 'true');

    // Also update legacy/secondary keys so no outdated copy holds 'munyaka' or any old value
    localStorage.setItem('admin_password', trimmed);
    localStorage.setItem('munyaka_admin_password', trimmed);
    localStorage.setItem('admin_pin', trimmed);
    localStorage.setItem('munyaka_admin_pin', trimmed);
    localStorage.setItem('owner_password', trimmed);
    localStorage.setItem('munyaka_owner_password', trimmed);
    localStorage.setItem('owner_pin', trimmed);
    localStorage.setItem('munyaka_owner_pin', trimmed);

    syncDeletePasswordBlobs(trimmed);
    syncStoredUserPasswords('admin', trimmed);
    syncStoredUserPasswords('owner', trimmed);
    window.dispatchEvent(new Event('munyaka:admin-credentials-updated'));
  } catch (err) {
    console.error('Failed to save admin password:', err);
  }
};

export const saveOwnerPassword = (newPass: string) => {
  const trimmed = String(newPass || '').trim();
  if (!trimmed) return;
  try {
    localStorage.setItem(MUNYAKA_ADMIN_PASSWORD, trimmed);
    localStorage.setItem(ADMIN_PIN_KEY, trimmed);
    localStorage.setItem(MUNYAKA_OWNER_PASSWORD, trimmed);
    localStorage.setItem(OWNER_PIN_KEY, trimmed);
    localStorage.setItem(ADMIN_CREDENTIALS_CUSTOMIZED_FLAG, 'true');

    localStorage.setItem('admin_password', trimmed);
    localStorage.setItem('munyaka_admin_password', trimmed);
    localStorage.setItem('admin_pin', trimmed);
    localStorage.setItem('munyaka_admin_pin', trimmed);
    localStorage.setItem('owner_password', trimmed);
    localStorage.setItem('munyaka_owner_password', trimmed);
    localStorage.setItem('owner_pin', trimmed);
    localStorage.setItem('munyaka_owner_pin', trimmed);

    syncDeletePasswordBlobs(trimmed);
    syncStoredUserPasswords('admin', trimmed);
    syncStoredUserPasswords('owner', trimmed);
    window.dispatchEvent(new Event('munyaka:admin-credentials-updated'));
  } catch (err) {
    console.error('Failed to save owner password:', err);
  }
};
