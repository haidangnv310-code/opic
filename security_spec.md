# Security Specification — OPIc Lab Firestore Rules

## 1. Data Invariants
1. Global Default Deny: All unspecified paths under `/databases/{database}/documents` are denied by default.
2. Owner-Only User Profile (`/users/{userId}`):
   - Only signed-in users with `request.auth.token.email_verified == true` and `request.auth.uid == userId` may `get`, `create`, or `update` their own profile document.
   - Blanket `list` on `/users` is strictly denied (`allow list: if false`).
   - PII Isolation: `email`, `phone`, `address` MUST NEVER appear on `/users/{userId}`; `email` lives strictly in `/users/{userId}/private/profile`.
   - Temporal & Identity Immutability: `uid` and `createdAt` are immutable on update; `createdAt == request.time` on create; `updatedAt == request.time` on create and update.
   - Authoritative Quotas: Account exam/grading quotas are enforced exclusively by the Express backend using server-verified Firebase ID tokens (`verifyIdToken`) and durable atomic server storage (`quota_state.json`), NEVER writable by clients via Firestore.
3. Private Subcollection (`/users/{userId}/private/{docId}`):
   - Enforces the Master Gate (`exists(/databases/$(database)/documents/users/$(userId))`) and restricts `docId` strictly to `'profile'` (`isValidId(docId)`).
   - Restricts `read`, `create`, and `update` exclusively to `isOwner(userId)` with `email_verified == true`.
   - `allow list, delete: if false`.
4. String Size & ID Hygiene:
   - All path IDs validated with `isValidId(id)` (`^[a-zA-Z0-9_-]+$`, `<= 128`).
   - Every string field enforces strict `.size()` bounds.

## 2. The "Dirty Dozen" Attack Payloads (Expected: PERMISSION_DENIED)
1. **Unauthenticated Read/Write**: `get /users/u1` with `auth = null`.
2. **Unverified Email**: `create /users/u1` with `auth = { uid: 'u1', token: { email_verified: false } }`.
3. **Cross-User Profile Read**: `get /users/u2` as `auth = { uid: 'u1', token: { email_verified: true } }`.
4. **Cross-User Profile Write (Identity Spoofing)**: `create /users/u2` as `u1` with `{ uid: 'u1', ... }`.
5. **UID Field Tampering**: `create /users/u1` as `u1` with `{ uid: 'u2', ... }`.
6. **Shadow/Ghost Field Injection (Admin Escalation)**: `create /users/u1` as `u1` with `{ ..., isAdmin: true, role: 'admin', maxExams: 999 }`.
7. **PII Leak in Public Profile**: `create /users/u1` as `u1` with `{ ..., email: 'u1@example.com' }`.
8. **Forged Client Timestamp**: `create /users/u1` as `u1` with `createdAt = '2020-01-01T00:00:00Z'`.
9. **Immutable Field Overwrite on Update**: `update /users/u1` modifying `createdAt` or `uid`.
10. **Oversized DisplayName Resource Poisoning**: `update /users/u1` with `displayName` of 5,000 characters (`> 120`).
11. **Collection Enumeration (`list /users`)**: Signed-in user querying `/users` collection to scrape user list.
12. **Orphaned Private Info Write**: `create /users/u1/private/profile` before `/users/u1` exists (Master Gate failure), or arbitrary subcollection `/users/u1/quota/limits`.
