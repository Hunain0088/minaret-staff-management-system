import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import argon2 from 'argon2';
import { env } from '../env.js';

export const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');
export const randomToken = () => randomBytes(32).toString('base64url');
export function safeEqual(a: string, b: string) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** One of the settings recommended by OWASP. Heavier ones made 500 people wait when they all signed in at the same minute. */
const ARGON = { type: argon2.argon2id, memoryCost: 47_104, timeCost: 1, parallelism: 1 } as const;
/** Made with other settings by an earlier version: replaced at the next sign-in. */
export const outdatedHash = (hash: string) => argon2.needsRehash(hash, ARGON);
/** Each check needs 46 MB. When everybody signs in at once they take turns, so that a small server does not run out of memory. */
let free = 2; const waiting: (() => void)[] = [];
async function inTurn<T>(f: () => Promise<T>): Promise<T> {
  if (free > 0) free--; else await new Promise<void>((go) => { waiting.push(go); });
  try { return await f(); } finally { const next = waiting.shift(); if (next) next(); else free++; }
}
export const hashPassword = (p: string) => inTurn(() => argon2.hash(p, ARGON));
export const verifyPassword = (hash: string, p: string) => inTurn(() => argon2.verify(hash, p)).catch(() => false);
/** Verified when the Employee ID does not exist, so both cases take the same time. */
export const dummyHash = hashPassword(randomToken());

// No look-alike characters: these are read aloud or copied from paper.
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
const pick = (set: string, n: number) => Array.from({ length: n }, () => set[randomInt(set.length)]).join('');
export const temporaryPassword = () => `${pick(ALPHABET, 5)}-${pick(ALPHABET, 5)}-${pick('23456789', 4)}`;
export const verificationCode = () => pick('ABCDEFGHJKMNPQRSTUVWXYZ23456789', 6);

const appKey = Buffer.from(env.APP_ENCRYPTION_KEY, 'base64');
export function encrypt(text: string) {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', appKey, iv);
  const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}
export function decrypt(data: string) {
  const b = Buffer.from(data, 'base64');
  const d = createDecipheriv('aes-256-gcm', appKey, b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}

// TOTP (RFC 6238, SHA-1, 30 s, 6 digits). Works without internet access.
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const newTotpSecret = () => Array.from(randomBytes(32), (b) => B32[b & 31]).join('');
export function totpAt(secret: string, counter: number) {
  const bits = [...secret].map((c) => B32.indexOf(c).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac('sha1', key).update(msg).digest();
  return String((h.readUInt32BE(h[19] & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
/** Returns the matched time step, or null. A step at or before lastCounter is rejected so a code works once. */
export function verifyTotp(secret: string, code: string, lastCounter: number | null, at = Date.now()) {
  const step = Math.floor(at / 30_000);
  for (const c of [step, step - 1, step + 1])
    if (safeEqual(totpAt(secret, c), code) && (lastCounter === null || c > lastCounter)) return c;
  return null;
}
