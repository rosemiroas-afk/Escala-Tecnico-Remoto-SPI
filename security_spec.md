# Security Specification — Escala Técnico Remoto SPI (Firebase Firestore)

## 1. Data Invariants
1. **Verified Identity**: All database access requires Firebase Auth (`request.auth != null && request.auth.token.email_verified == true`).
2. **Admin Authority**: Only verified `rosemiro.a.s@gmail.com` (or UID present in `/admins/{uid}`) holds administrative privileges to manage technicians, team schedules, time-bank imports, app user PIN resets, and `gestorAccess`.
3. **Private Leadership Isolation**: `/gestoresProfiles/{gestorId}` and `/gestoresSchedules/{scheduleId}` are strictly restricted to `isGestor()` (verified Rosemiro admin OR verified William email configured in `/gestorAccess/config`). Technicians can never read, list, create, update, or delete leadership records.
4. **Medical & PII Isolation**: `/atestados/{atestadoId}` (medical certificates) and `/appUsers/{userId}` (PINs) may only be read by `isAdmin()` or the document owner (`createdByUid == request.auth.uid` / `authUid == request.auth.uid`).
5. **Request Ownership & Integrity**: Non-admin users can only create `offRequests` with `createdByUid == request.auth.uid` and `status == 'pendente'`, and cannot self-approve requests.
6. **Strict Schema & Bounds**: Every write validates required/allowed keys (`hasAll` + `hasOnly` on create, `affectedKeys().hasOnly(...)` on update), types, regex IDs (`^[a-zA-Z0-9_\-]+$`), string length limits, bounded `days` maps (`<= 35`), bounded `notes` arrays (`<= 20`), and server timestamps (`request.time`).
7. **Immutable Fields**: `createdByUid`, `createdAt`, `id`, `technicianId`, `gestorId`, and `monthKey` cannot be altered after creation.

## 2. "Dirty Dozen" Adversarial Payloads (Must Return `PERMISSION_DENIED`)
1. **Unauthenticated read on `/schedules`**: `{ auth: null, op: "list", path: "schedules" }`
2. **Unverified admin email spoof on `/gestoresSchedules`**: `{ auth: { email: "rosemiro.a.s@gmail.com", email_verified: false }, op: "get", path: "gestoresSchedules/2026-12_gestor-rosemiro" }`
3. **Technician reading private leadership schedule**: `{ auth: { uid: "tech-1", email: "tech@example.com", email_verified: true }, op: "get", path: "gestoresSchedules/2026-12_gestor-william" }`
4. **Technician listing `/gestorAccess`**: `{ auth: { uid: "tech-1", email: "tech@example.com", email_verified: true }, op: "list", path: "gestorAccess" }`
5. **Technician reading another technician's medical certificate (`/atestados`)**: `{ auth: { uid: "tech-2", email: "t2@example.com", email_verified: true }, op: "get", path: "atestados/att-tech-1" }`
6. **Self-approval of `offRequests` on create**: `{ auth: { uid: "tech-1", email_verified: true }, op: "create", path: "offRequests/req-1", data: { id: "req-1", technicianId: "tech-1", date: "2026-12-20", reasonCategory: "pessoal", notes: ["x"], priority: "alta", status: "aprovado", createdByUid: "tech-1" } }`
7. **Shadow field injection on `technicians`**: `{ auth: admin, op: "create", path: "technicians/t1", data: { id: "t1", name: "Test", ddd: 13, active: true, isAdmin: true } }`
8. **ID poisoning (1KB+ document ID) on `schedules`**: `{ auth: admin, op: "create", path: "schedules/" + "a".repeat(200), data: {} }`
9. **Identity spoofing (`createdByUid` mismatch) on `offRequests`**: `{ auth: { uid: "tech-1", email_verified: true }, op: "create", path: "offRequests/req-2", data: { id: "req-2", technicianId: "tech-1", date: "2026-12-21", reasonCategory: "pessoal", notes: [], priority: "alta", status: "pendente", createdByUid: "other-uid" } }`
10. **Client-forged `updatedAt` timestamp on `schedules`**: `{ auth: admin, op: "create", path: "schedules/2026-12_t1", data: { id: "2026-12_t1", technicianId: "t1", monthKey: "2026-12", regime: "5x2", days: {}, updatedAt: "2020-01-01T00:00:00Z" } }`
11. **Oversized `fileData` (>750KB) on `atestados`**: `{ auth: { uid: "tech-1", email_verified: true }, op: "create", path: "atestados/att-big", data: { fileData: "A".repeat(800000) } }`
12. **Privilege escalation on `appUsers` PIN/role update by non-admin**: `{ auth: { uid: "tech-1", email_verified: true }, op: "update", path: "appUsers/tech-1", data: { role: "admin" } }`
