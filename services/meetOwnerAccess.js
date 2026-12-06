const crypto = require('crypto');
const { nowIso } = require('../utils/date');

const OWNER_PIN_LENGTH = 8;
const CHALLENGE_TTL_MS = 15 * 60 * 1000;
const LOCK_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 8;

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

function isValidEmail(value) {
  const email = normalizeEmail(value);
  return email.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function pinSecret() {
  const configured =
    process.env.SSM_MEET_OWNER_PIN_SECRET ||
    process.env.SSM_DESKTOP_PIN_SECRET ||
    process.env.SSM_SSO_SECRET ||
    process.env.SSO_SHARED_SECRET;
  if (!configured && process.env.NODE_ENV === 'production') {
    throw new Error('Configure SSM_MEET_OWNER_PIN_SECRET before enabling meet PIN access.');
  }
  return String(configured || 'ssm-meet-owner-pin-local-dev-secret');
}

function generateOwnerPin() {
  return String(crypto.randomInt(0, 10 ** OWNER_PIN_LENGTH)).padStart(OWNER_PIN_LENGTH, '0');
}

function hashOwnerPin(pin, email) {
  const normalized = String(pin || '').replace(/\D/g, '');
  if (!new RegExp(`^\\d{${OWNER_PIN_LENGTH}}$`).test(normalized)) {
    throw new Error(`Meet PIN must be ${OWNER_PIN_LENGTH} digits.`);
  }
  return crypto.createHmac('sha256', pinSecret())
    .update(`${normalizeEmail(email)}:${normalized}`)
    .digest('hex');
}

function safeEqualHex(left, right) {
  const a = Buffer.from(String(left || ''), 'hex');
  const b = Buffer.from(String(right || ''), 'hex');
  return a.length > 0 && a.length === b.length && crypto.timingSafeEqual(a, b);
}

function pinMatches(pin, email, expectedHash) {
  try { return safeEqualHex(hashOwnerPin(pin, email), expectedHash); }
  catch (_) { return false; }
}

function ownerAccounts(db) {
  if (!Array.isArray(db.meetOwners)) db.meetOwners = [];
  return db.meetOwners;
}

function findOwner(db, email) {
  const key = normalizeEmail(email);
  return ownerAccounts(db).find(row => normalizeEmail(row.email) === key) || null;
}

function startOwnerChallenge(db, email, pin, at = new Date(), { replaceExisting = false } = {}) {
  const key = normalizeEmail(email);
  if (!isValidEmail(key)) throw new Error('Enter a valid email address.');
  if (findOwner(db, key) && !replaceExisting) throw new Error('A meet account already exists for this email.');
  if (!Array.isArray(db.meetOwnerChallenges)) db.meetOwnerChallenges = [];
  const previous = db.meetOwnerChallenges.find(row => normalizeEmail(row.email) === key);
  if (previous && at.getTime() - new Date(previous.createdAt).getTime() < 60 * 1000) {
    throw new Error('A PIN was just sent. Wait a minute before requesting another.');
  }
  db.meetOwnerChallenges = db.meetOwnerChallenges.filter(row => normalizeEmail(row.email) !== key);
  const challenge = {
    id: `moc_${crypto.randomBytes(12).toString('hex')}`,
    email: key,
    pinHash: hashOwnerPin(pin, key),
    attempts: 0,
    createdAt: at.toISOString(),
    expiresAt: new Date(at.getTime() + CHALLENGE_TTL_MS).toISOString(),
  };
  db.meetOwnerChallenges.push(challenge);
  return challenge;
}

function verifyOwnerChallenge(db, email, pin, at = new Date()) {
  const key = normalizeEmail(email);
  const challenge = (db.meetOwnerChallenges || []).find(row => normalizeEmail(row.email) === key);
  if (!challenge) return { ok: false, reason: 'No active PIN was sent. Request a new one.' };
  if (new Date(challenge.expiresAt).getTime() <= at.getTime()) {
    db.meetOwnerChallenges = db.meetOwnerChallenges.filter(row => row !== challenge);
    return { ok: false, reason: 'That PIN expired. Request a new one.' };
  }
  if (Number(challenge.attempts || 0) >= MAX_ATTEMPTS) {
    return { ok: false, reason: 'Too many attempts. Request a new PIN.' };
  }
  const matches = pinMatches(pin, key, challenge.pinHash);
  challenge.attempts = Number(challenge.attempts || 0) + 1;
  if (!matches) return { ok: false, reason: 'That PIN is not correct.' };
  db.meetOwnerChallenges = db.meetOwnerChallenges.filter(row => row !== challenge);
  let owner = findOwner(db, key);
  if (owner) {
    owner.pinHash = challenge.pinHash;
    owner.failedAttempts = 0;
    owner.lockedUntil = '';
    owner.updatedAt = nowIso();
    db.sessions = (db.sessions || []).filter(session =>
      !(session.meetOwner && normalizeEmail(session.meetOwner.email) === key));
  } else {
    owner = {
      email: key,
      pinHash: challenge.pinHash,
      failedAttempts: 0,
      lockedUntil: '',
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    ownerAccounts(db).push(owner);
  }
  return { ok: true, owner };
}

function verifyOwnerPin(db, email, pin, at = new Date()) {
  const owner = findOwner(db, email);
  if (!owner) return { ok: false, reason: 'No meet account found for that email.' };
  const lockedUntil = new Date(owner.lockedUntil || '').getTime();
  if (Number.isFinite(lockedUntil) && lockedUntil > at.getTime()) {
    return { ok: false, reason: 'Too many attempts. Try again later.' };
  }
  const matches = pinMatches(pin, owner.email, owner.pinHash);
  if (!matches) {
    owner.failedAttempts = Number(owner.failedAttempts || 0) + 1;
    if (owner.failedAttempts >= MAX_ATTEMPTS) {
      owner.failedAttempts = 0;
      owner.lockedUntil = new Date(at.getTime() + LOCK_MS).toISOString();
    }
    owner.updatedAt = nowIso();
    return { ok: false, reason: owner.lockedUntil ? 'Too many attempts. Try again later.' : 'That PIN is not correct.' };
  }
  owner.failedAttempts = 0;
  owner.lockedUntil = '';
  owner.updatedAt = nowIso();
  return { ok: true, owner };
}

module.exports = {
  OWNER_PIN_LENGTH,
  CHALLENGE_TTL_MS,
  MAX_ATTEMPTS,
  normalizeEmail,
  isValidEmail,
  generateOwnerPin,
  hashOwnerPin,
  findOwner,
  startOwnerChallenge,
  verifyOwnerChallenge,
  verifyOwnerPin,
};
