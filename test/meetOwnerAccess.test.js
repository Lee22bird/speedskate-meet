const test = require('node:test');
const assert = require('node:assert/strict');
const {
  OWNER_PIN_LENGTH,
  normalizeEmail,
  isValidEmail,
  generateOwnerPin,
  hashOwnerPin,
  findOwner,
  startOwnerChallenge,
  verifyOwnerChallenge,
  verifyOwnerPin,
} = require('../services/meetOwnerAccess');

test('normalizes and validates organizer email addresses', () => {
  assert.equal(normalizeEmail('  Coach@Example.COM '), 'coach@example.com');
  assert.equal(isValidEmail('coach@example.com'), true);
  assert.equal(isValidEmail('not-an-email'), false);
});

test('owner PINs are fixed-length and stored only as email-bound hashes', () => {
  const pin = generateOwnerPin();
  assert.match(pin, new RegExp(`^\\d{${OWNER_PIN_LENGTH}}$`));
  assert.notEqual(hashOwnerPin(pin, 'a@example.com', 'salt'), hashOwnerPin(pin, 'b@example.com', 'salt'));
  assert.notEqual(hashOwnerPin(pin, 'a@example.com', 'salt-one'), hashOwnerPin(pin, 'a@example.com', 'salt-two'));
});

test('email challenge creates an account only after the correct PIN', () => {
  const db = {};
  const at = new Date('2026-12-06T12:00:00Z');
  const pin = '12345678';
  startOwnerChallenge(db, 'Coach@Example.com', pin, at);
  assert.equal(findOwner(db, 'coach@example.com'), null);
  assert.equal(verifyOwnerChallenge(db, 'coach@example.com', '00000000', at).ok, false);
  const verified = verifyOwnerChallenge(db, 'coach@example.com', pin, at);
  assert.equal(verified.ok, true);
  assert.equal(verified.owner.email, 'coach@example.com');
  assert.notEqual(verified.owner.pinHash, pin);
  assert.equal(verifyOwnerPin(db, 'coach@example.com', pin, at).ok, true);
});

test('expired or exhausted email challenges cannot be used', () => {
  const db = {};
  const at = new Date('2026-12-06T12:00:00Z');
  startOwnerChallenge(db, 'coach@example.com', '12345678', at);
  assert.equal(verifyOwnerChallenge(db, 'coach@example.com', '12345678', new Date(at.getTime() + 16 * 60 * 1000)).ok, false);

  startOwnerChallenge(db, 'coach@example.com', '12345678', at);
  for (let i = 0; i < 8; i++) verifyOwnerChallenge(db, 'coach@example.com', '00000000', at);
  assert.equal(verifyOwnerChallenge(db, 'coach@example.com', '12345678', at).ok, false);
});

test('owner PIN sign-in locks after repeated failures and can recover by email', () => {
  const db = {};
  const at = new Date('2026-12-06T12:00:00Z');
  startOwnerChallenge(db, 'coach@example.com', '12345678', at);
  verifyOwnerChallenge(db, 'coach@example.com', '12345678', at);
  db.sessions = [{ token: 'old-session', meetOwner: { email: 'coach@example.com', meetId: '1' } }];
  for (let i = 0; i < 8; i++) verifyOwnerPin(db, 'coach@example.com', '00000000', at);
  assert.equal(verifyOwnerPin(db, 'coach@example.com', '12345678', at).ok, false);

  const recoveredAt = new Date(at.getTime() + 16 * 60 * 1000 + 1000);
  startOwnerChallenge(db, 'coach@example.com', '87654321', recoveredAt, { replaceExisting: true });
  assert.equal(verifyOwnerChallenge(db, 'coach@example.com', '87654321', recoveredAt).ok, true);
  assert.equal(db.sessions.length, 0, 'PIN recovery signs out prior organizer sessions');
  assert.equal(verifyOwnerPin(db, 'coach@example.com', '87654321', recoveredAt).ok, true);
});
