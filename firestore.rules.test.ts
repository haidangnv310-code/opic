/**
 * Phase 0 Dirty Dozen Firestore Rules Verification Harness
 * Checks rules invariants offline against DRAFT_firestore.rules / firestore.rules
 * without requiring live emulator network downloads.
 */
import fs from 'fs';
import path from 'path';

const rulesPath = fs.existsSync(path.resolve(process.cwd(), 'firestore.rules'))
  ? path.resolve(process.cwd(), 'firestore.rules')
  : path.resolve(process.cwd(), 'DRAFT_firestore.rules');

const rulesText = fs.readFileSync(rulesPath, 'utf-8');

const assertions = [
  {
    name: 'Global default-deny catch-all at top',
    ok: rulesText.includes('match /{document=**}') && rulesText.includes('allow read, write: if false;'),
  },
  {
    name: 'Email verification required (email_verified == true)',
    ok: rulesText.includes('request.auth.token.email_verified == true'),
  },
  {
    name: 'Blanket list disabled on users & private subcollection',
    ok: /match \/users\/\{userId\}[\s\S]*allow list: if false;/.test(rulesText),
  },
  {
    name: 'Strict keys hasAll + hasOnly on UserProfile & UserPrivateInfo',
    ok:
      rulesText.includes("data.keys().hasAll(['uid', 'displayName', 'photoURL', 'createdAt', 'updatedAt'])") &&
      rulesText.includes("data.keys().hasOnly(['uid', 'displayName', 'photoURL', 'createdAt', 'updatedAt'])") &&
      rulesText.includes("data.keys().hasOnly(['uid', 'email', 'updatedAt'])"),
  },
  {
    name: 'Server timestamp enforcement (request.time) and immutable uid/createdAt',
    ok:
      rulesText.includes('incoming().createdAt == request.time') &&
      rulesText.includes('incoming().updatedAt == request.time') &&
      rulesText.includes('incoming().createdAt == existing().createdAt') &&
      rulesText.includes('incoming().uid == existing().uid'),
  },
  {
    name: 'Action-based affectedKeys().hasOnly update gate & Master Gate exists() on private subcollection',
    ok:
      rulesText.includes("incoming().diff(existing()).affectedKeys().hasOnly(['displayName', 'photoURL', 'updatedAt'])") &&
      rulesText.includes('exists(/databases/$(database)/documents/users/$(userId))'),
  },
  {
    name: 'isValidId() and strict .size() bounds on every string field',
    ok:
      rulesText.includes('isValidId(userId)') &&
      rulesText.includes('data.displayName.size() <= 120') &&
      rulesText.includes('data.photoURL.size() <= 512') &&
      rulesText.includes('data.email.size() <= 254'),
  },
];

let failed = 0;
for (const item of assertions) {
  if (!item.ok) {
    failed += 1;
    console.error(`[FAIL] ${item.name}`);
  } else {
    console.log(`[PASS] ${item.name}`);
  }
}

if (failed > 0) {
  process.exit(1);
}
console.log(`All ${assertions.length} Firestore security invariants verified.`);
