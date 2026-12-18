import crypto from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt);

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // ohne I, O, 0, 1

export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

/** Klassen-Code, z. B. "K7M-4PQ" (6 Zeichen, gut lesbar, 32^6 Möglichkeiten). */
export function generateClassCode() {
  const bytes = crypto.randomBytes(6);
  let out = '';
  for (let i = 0; i < 6; i++) out += ALPHABET[bytes[i] % ALPHABET.length];
  return out;
}

export const formatCode = (code) => `${code.slice(0, 3)}-${code.slice(3)}`;

/** Nimmt Eingaben wie "k7m 4pq" oder "K7M-4PQ" an. Gibt null bei ungültiger Form zurück. */
export function normalizeCode(input) {
  const c = String(input ?? '').toUpperCase().replace(/[\s-]/g, '');
  return /^[A-HJ-NP-Z2-9]{6}$/.test(c) ? c : null;
}

export const generateKey = () => 'lk_' + crypto.randomBytes(24).toString('base64url');
export const generateReceipt = () => 'rc_' + crypto.randomBytes(18).toString('base64url');

/** Einfacher Fixed-Window-Limiter im Speicher, ausreichend für eine Einzelinstanz. */
export function createLimiter() {
  const hits = new Map();
  return function check(bucket, ip, max, windowMs) {
    const now = Date.now();
    const key = `${bucket}|${ip}`;
    let h = hits.get(key);
    if (!h || h.reset <= now) {
      h = { count: 0, reset: now + windowMs };
      hits.set(key, h);
    }
    h.count++;
    if (hits.size > 5000) for (const [k, v] of hits) if (v.reset <= now) hits.delete(k);
    return h.count <= max ? 0 : Math.ceil((h.reset - now) / 1000);
  };
}

// ---- Passwörter (scrypt) und Tokens ----
export async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(pw, salt, 64);
  return `scrypt1$${salt.toString('base64')}$${hash.toString('base64')}`;
}

const DUMMY = `scrypt1$${Buffer.alloc(16).toString('base64')}$${Buffer.alloc(64).toString('base64')}`;

/** Prüft ein Passwort. Mit hash=null wird trotzdem gerechnet, damit die Antwortzeit nichts verrät. */
export async function verifyPassword(pw, stored) {
  const [tag, saltB64, hashB64] = (stored || DUMMY).split('$');
  if (tag !== 'scrypt1') return false;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = await scrypt(pw, Buffer.from(saltB64, 'base64'), expected.length);
  return crypto.timingSafeEqual(actual, expected) && !!stored;
}

export const newToken = () => crypto.randomBytes(32).toString('base64url');
