# APP_GUARDRAILS.md — Whole-App Structural Protection Contract

## 1. Additive-Only & Surgical Modification Policy
- **NEVER rewrite entire working files or components** when adding a feature or fixing a bug. Apply minimal, surgical diffs only to the specific component, hook, or function requested.
- **DO NOT rename, delete, or restructure** existing routes, portal roles, sidebar navigation trees, `localStorage` keys, IndexedDB store names, or Firestore collection paths unless explicitly instructed.
- **DO NOT touch unrelated portals or modules.** If a task is for the ICT Teacher Portal, do not alter Admin, Finance, Bursar, Headteacher, Parent, or Student views (and vice versa).
- **Preserve all existing props, TypeScript interfaces, and exports** so downstream components never break.

## 2. Core App Architecture & Data Integrity (Must Remain Intact)
- **Local-First Hydration:** All portals and menus hydrate immediately from local state / `localStorage` / IndexedDB on mount with zero blocking loading spinners and zero active `onSnapshot` listeners.
- **Firestore Sync & Quota Protection:**
  - Keep the listener-removal / 5-minute sync cooldown + manual "Sync Now" architecture intact.
  - Keep `memoryLocalCache()`, single-flight sync mutex, and remote-echo hash guards (`isApplyingRemoteRef`, `lastSyncedHashes`) intact.
  - Keep delta-only writes, single-document `settings/general` sync, even-segment Firestore paths, `firestoreSanitize`, anti-wipe guards, and cascading deletes with deletion tombstones intact.
  - Never push raw binary media `Blob`s into Firestore documents.
- **Clean-Slate Factual Data Policy:** Never re-introduce hardcoded mock/sample arrays, seed students, seed hardware assets, or placeholder media items. Empty states default to `[]`.

## 3. Portal & Role Boundaries (Must Remain Intact)
- **Staff Login & Session Routing:** Preserve authentication/session security gates and staff login dashboard redirects.
- **Standard Teachers Portal vs. ICT Teacher Portal:**
  - "Digital Hub" MUST remain visible and functional in BOTH the standard Teachers Portal and the ICT Teacher Portal.
  - "ICT Lab Management" and "Lab Timetable & Schedules" MUST remain scoped exclusively to the ICT Teacher Portal (never shown in the regular Teachers Portal).
  - "Assessments & Exams" MUST remain accessible to teachers.
  - "Tools & Resources" MUST remain removed from the ICT Teacher Portal.
  - Keep Lab Timetable & Schedules strictly separate from the academic Class Timetable.

## 4. Protected Module Features (Must Remain Intact)
- **ICT Lab Management:** Genuine ICT hardware filtering ("TOTAL ICT ASSETS" with dynamic counts), empty `"TAG:"` removal, clean responsive table status column fit, sequential batch device creation, safe scoped "Clear ICT Local Data" reset, and clean sidebar-driven dashboard (no duplicate quick-link/schedule cards).
- **Digital Hub & Media Library:** Offline-first IndexedDB `Blob` storage, fresh `URL.createObjectURL(blob)` playback on reload with clean revocation on close/unmount, admin password gate on "Upload Media" (with non-clipped responsive button layout), and unified cascading deletes across IndexedDB, `localStorage`, UI state, and deletion tombstones.
- **Finance, Exams & UI Fixes:** Keep the school crest SVG, fee row download fix, local-first menu hydration, delete modal fix, and streamlined exam type creation intact.

## 5. Mandatory Post-Change Verification
- Skip any Supabase test runner.
- Always run `npm run build` after any change and confirm zero TypeScript or Vite bundling errors before finishing.
