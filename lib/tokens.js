import crypto from 'node:crypto';
import { safeEqual } from './auth.js';

const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function randomHex(bytes = 32) {
  return crypto.randomBytes(bytes).toString('hex');
}

export function generateShortCode() {
  let chars = '';
  for (let i = 0; i < 4; i++) {
    chars += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  }
  return `SA-${chars}`;
}

export function generateSessionId(sessionDate) {
  const suffix = crypto.randomBytes(2).toString('hex');
  return `s-${sessionDate}-${suffix}`;
}

export function isValidTimeZone(tz) {
  if (typeof tz !== 'string' || !tz.trim()) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz.trim() });
    return true;
  } catch {
    return false;
  }
}

function deriveBucketToken(session, bucket) {
  const msg = `${session.id}:${session.token_version}:${bucket}`;
  return crypto
    .createHmac('sha256', session.qr_secret)
    .update(msg)
    .digest('hex')
    .slice(0, 16);
}

export function getCurrentQrPayload(session, nowMs = Date.now()) {
  const rotateSeconds = Number(session.rotate_seconds || 0);
  if (rotateSeconds > 0) {
    const bucket = Math.floor(nowMs / (rotateSeconds * 1000));
    const expiresAtMs = (bucket + 1) * rotateSeconds * 1000;
    return {
      token: deriveBucketToken(session, bucket),
      rotateSeconds,
      expiresInSec: Math.max(1, Math.ceil((expiresAtMs - nowMs) / 1000)),
      tokenVersion: session.token_version
    };
  }
  return {
    token: deriveBucketToken(session, 'static'),
    rotateSeconds: 0,
    expiresInSec: null,
    tokenVersion: session.token_version
  };
}

export function verifyQrToken(session, submittedToken, nowMs = Date.now()) {
  if (typeof submittedToken !== 'string' || submittedToken.length !== 16) {
    return false;
  }
  const rotateSeconds = Number(session.rotate_seconds || 0);
  if (rotateSeconds > 0) {
    const currentBucket = Math.floor(nowMs / (rotateSeconds * 1000));
    const currOk = safeEqual(submittedToken, deriveBucketToken(session, currentBucket));
    const prevOk = safeEqual(submittedToken, deriveBucketToken(session, currentBucket - 1));
    return currOk || prevOk;
  }
  return safeEqual(submittedToken, deriveBucketToken(session, 'static'));
}

export function verifyShortCode(session, submittedCode) {
  if (!session.short_code_enabled || typeof submittedCode !== 'string') return false;
  const norm = (s) => s.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
  const cleanSubmitted = norm(submittedCode);
  const cleanExpected = norm(session.short_code);
  return cleanSubmitted.length > 0 && safeEqual(cleanSubmitted, cleanExpected);
}
