import { useEffect } from 'react';
import { useAuth } from '@/context/AuthContext';

/**
 * Session presence — Firestore/local only.
 *
 * The legacy LAN presence endpoint (`POST /api/presence/heartbeat`)
 * has been retired. Presence is now recorded locally (and via the
 * Firestore-backed session heartbeat used by the Connected Users
 * monitors); no LAN fetch is ever attempted.
 */
export function useSessionPresence() {
  const { user, isAuthenticated, logout } = useAuth();

  useEffect(() => {
    if (!isAuthenticated || !user) return;

    // Generate or get unique device identifier
    let deviceId = localStorage.getItem('munyaka_device_id');
    if (!deviceId) {
      deviceId = 'dev_' + Math.random().toString(36).substring(2, 15) + Math.random().toString(36).substring(2, 15);
      localStorage.setItem('munyaka_device_id', deviceId);
    }

    const getDeviceType = () => {
      const ua = navigator.userAgent || '';
      if (/android/i.test(ua)) return 'Android APK / Mobile';
      if (/iphone|ipad|ipod/i.test(ua)) return 'iOS Device';
      if (/windows|macintosh|linux/i.test(ua)) return 'Desktop Browser';
      return 'Web Browser';
    };

    const recordPresence = (status = 'online') => {
      try {
        const payload = {
          deviceId,
          userId: user.id || user.email || 'unknown',
          name: user.name || user.email || 'User',
          role: user.role || 'staff',
          deviceType: getDeviceType(),
          userAgent: navigator.userAgent.substring(0, 100),
          connectionSource: 'Firestore Cloud',
          currentRoute: window.location.hash || window.location.pathname || '/dashboard',
          lastSeenAt: new Date().toISOString(),
          status,
        };

        // Save to localStorage for local analytics sync (Firestore
        // presence is handled by the session heartbeat monitors).
        const activeSessions = JSON.parse(localStorage.getItem('munyaka_active_sessions_store') || '{}');
        activeSessions[deviceId] = payload;
        localStorage.setItem('munyaka_active_sessions_store', JSON.stringify(activeSessions));

        // Check for remote force-logout signal
        const forceLogoutFlag = localStorage.getItem('munyaka_force_logout_' + deviceId);
        if (forceLogoutFlag === 'true') {
          localStorage.removeItem('munyaka_force_logout_' + deviceId);
          logout();
          window.location.href = '/#/login';
        }
      } catch {
        // Silent catch for background presence
      }
    };

    // Record initial presence
    recordPresence('online');

    // Interval every 30 seconds
    const interval = setInterval(() => {
      recordPresence('online');
    }, 30000);

    const handleVisibility = () => {
      if (document.hidden) {
        recordPresence('idle');
      } else {
        recordPresence('online');
      }
    };

    const handleBeforeUnload = () => {
      recordPresence('offline');
    };

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('beforeunload', handleBeforeUnload);

    return () => {
      clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('beforeunload', handleBeforeUnload);
      recordPresence('offline');
    };
  }, [isAuthenticated, user, logout]);
}
