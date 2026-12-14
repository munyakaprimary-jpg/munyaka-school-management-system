# Munyaka Legacy LAN Server (Retired)

> **Status: retired.** The Munyaka web app no longer uses a LAN server.
> Sync runs exclusively over Firestore (header **Pull** / **Sync (N)**),
> with Teacher QR / `.json` sync packages as the zero-internet offline
> backup path. The frontend clears any leftover `lan_server_url` /
> `munyaka_lan_server_url` keys on boot so no stale LAN URL can resurrect
> polling.

This folder is kept only for historical reference. The device heartbeat
endpoints (`POST /api/devices/heartbeat`, `GET /api/admin/devices`) have
been removed from `index.js`.

## What remains in `index.js`

- Central DB dump/sync helpers (`/api/central-db/*`)
- Health checks (`/api/ping`, `/api/health`)
- Network info (`/api/network-info`)
- Legacy user/auth endpoints (`/api/users`, `/api/auth/login`,
  `/api/auth/change-password`)

None of these are called by the current frontend. Do not wire new UI to
this server — use Firestore sync or Teacher Sync Packages instead.
