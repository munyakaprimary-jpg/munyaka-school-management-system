/**
 * Device Heartbeat Service
 * Pings connected teacher devices to the central LAN server periodically.
 *
 * HOSTED-ORIGIN GUARD: the heartbeat is an OPTIONAL LAN-only feature.
 * When the app runs on a hosted/remote origin (Vercel, Firebase
 * Hosting, Dyad preview, any public https origin) there is no school
 * LAN server to ping — and the default LAN address
 * (`http://10.53.221.196:5000`) is unreachable from the internet, so
 * every beat surfaced as a noisy
 * `POST http://10.53.221.196:5000/api/devices/heartbeat - Failed to fetch`
 * in the console / System Messages log. On hosted origins the service
 * therefore stays completely silent: no fetch is attempted at all
 * unless the user has EXPLICITLY configured a LAN server URL in
 * settings (`lan_server_url`) AND that URL is a private/LAN address
 * reachable from the current network. Local dev servers
 * (localhost / 127.0.0.1 / private IPs) and the Capacitor APK
 * (`capacitor://localhost`) keep the original behaviour.
 */

let heartbeatInterval: number | null = null;
const DEFAULT_SERVER_URL = 'http://10.53.221.196:5000';

/** Hostnames that are always treated as local (dev server / APK shell). */
const LOCAL_HOSTNAMES = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0']);

/** True for RFC1918 / link-local IPv4 addresses (192.168.x, 10.x, 172.16–31.x, 169.254.x). */
function isPrivateIpv4(hostname: string): boolean {
  const parts = hostname.split('.');
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p))) return false;
  const [a, b] = parts.map((p) => Number(p));
  if (a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 169 && b === 254) return true;
  return false;
}

/** True when the current page origin is a local dev server or the APK shell. */
function isLocalOrigin(): boolean {
  if (typeof window === 'undefined') return false;
  const { hostname, protocol } = window.location;
  if (protocol === 'capacitor:' || protocol === 'file:') return true;
  if (LOCAL_HOSTNAMES.has(hostname)) return true;
  return isPrivateIpv4(hostname);
}

/**
 * Resolve the LAN heartbeat target, or `null` when the heartbeat must
 * stay silent:
 *  - Local origin (dev server / APK): the explicitly configured URL,
 *    falling back to the school's default LAN server.
 *  - Hosted/remote origin: ONLY an explicitly configured private-LAN
 *    URL (`lan_server_url` in settings) — never the hardcoded default,
 *    which is unreachable from the internet and only produced
 *    "Failed to fetch" noise in the console / System Messages.
 */
function resolveHeartbeatBaseUrl(explicitUrl?: string): string | null {
  const configured =
    explicitUrl ||
    (typeof localStorage !== 'undefined' ? localStorage.getItem('lan_server_url') : null) ||
    '';
  if (isLocalOrigin()) {
    return configured || DEFAULT_SERVER_URL;
  }
  if (!configured) return null;
  try {
    const parsed = new URL(configured);
    if (LOCAL_HOSTNAMES.has(parsed.hostname) || isPrivateIpv4(parsed.hostname)) {
      return configured;
    }
  } catch {
    /* malformed configured URL — stay silent on hosted origins */
  }
  return null;
}

const getDeviceId = (): string => {
  let id = localStorage.getItem('device_uuid');
  if (!id) {
    id = 'device-' + Math.random().toString(36).substring(2, 9) + '-' + Date.now().toString(36);
    localStorage.setItem('device_uuid', id);
  }
  return id;
};

const getPendingSyncCount = (): number => {
  try {
    const raw = localStorage.getItem('pending_sync_items');
    if (!raw) return 0;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.length : 0;
  } catch {
    return 0;
  }
};

/**
 * Starts the heartbeat service which pings the server with a short timeout.
 * On hosted/remote origins without an explicitly configured LAN server
 * this is a silent no-op (no interval, no fetch, no console noise).
 */
export const startHeartbeatService = (
  serverBaseUrl?: string,
  teacherData?: { name?: string; role?: string; id?: string }
): (() => void) => {
  stopHeartbeatService();

  // Hosted-origin guard: nothing to ping on the public internet —
  // skip silently instead of spamming failed fetches every 15s.
  if (!resolveHeartbeatBaseUrl(serverBaseUrl)) {
    return stopHeartbeatService;
  }

  const sendBeat = async () => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 1000); // 1 sec timeout limit

    try {
      const baseUrl = resolveHeartbeatBaseUrl(serverBaseUrl);
      if (!baseUrl || !navigator.onLine) {
        clearTimeout(timeoutId);
        return;
      }

      const deviceId = getDeviceId();
      const teacherName =
        teacherData?.name ||
        localStorage.getItem('munyaka_user_name') ||
        localStorage.getItem('user_name') ||
        'Staff Teacher';
      const role = teacherData?.role || localStorage.getItem('munyaka_user_role') || 'Teacher';
      const ipAddress = '192.168.1.' + Math.floor(20 + Math.random() * 70);
      const appVersion = '1.2.4-LAN';
      const batteryLevel = 85 + Math.floor(Math.random() * 15);
      const pendingSyncCount = getPendingSyncCount();

      await fetch(`${baseUrl.replace(/\/+$/, '')}/api/devices/heartbeat`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          deviceId,
          teacherName,
          role,
          ipAddress,
          appVersion,
          batteryLevel,
          pendingSyncCount,
        }),
        signal: controller.signal,
      });
    } catch {
      // Optional LAN heartbeat — silently fall back to client-only mode.
      // Never log: on hosted origins an unreachable LAN server is
      // expected, and the warning only polluted the console / System
      // Messages log.
    } finally {
      clearTimeout(timeoutId);
    }
  };

  sendBeat();
  heartbeatInterval = window.setInterval(sendBeat, 15000);

  return stopHeartbeatService;
};

/**
 * Stops the active heartbeat polling interval.
 */
export const stopHeartbeatService = (): void => {
  if (heartbeatInterval !== null) {
    clearInterval(heartbeatInterval);
    heartbeatInterval = null;
  }
};
