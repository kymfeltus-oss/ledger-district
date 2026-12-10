// Authentication primitives for the platform: scrypt password hashes, RFC 6238 TOTP,
// opaque random tokens (only their SHA-256 is stored) and AES-256-GCM secret encryption.
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync = promisify(scrypt);
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export function validPassword(password) {
  return typeof password === 'string' && password.length >= 12 && password.length <= 256 && /\S/.test(password);
}

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scryptAsync(password.normalize('NFKC'), salt, 32, SCRYPT);
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64url'), key.toString('base64url')].join('$');
}

// Constant work for unknown accounts, so login timing does not reveal which emails exist.
const DUMMY = 'scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
export async function verifyPassword(password, stored) {
  const parts = (typeof stored === 'string' ? stored : DUMMY).split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt' || typeof password !== 'string') return false;
  const [, N, r, p, salt, hash] = parts;
  const expected = Buffer.from(hash, 'base64url');
  const actual = await scryptAsync(password.normalize('NFKC'), Buffer.from(salt, 'base64url'), expected.length,
    { N: Number(N), r: Number(r), p: Number(p), maxmem: SCRYPT.maxmem });
  return typeof stored === 'string' && timingSafeEqual(actual, expected);
}

export const token = () => randomBytes(32).toString('base64url');
export const tokenHash = (value) => createHash('sha256').update(String(value)).digest('hex');
export const validToken = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);

// ---- TOTP (RFC 6238, SHA-1, 30 s, 6 digits) ----
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32(buf) {
  let bits = 0, value = 0, out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}
export function fromBase32(text) {
  let bits = 0, value = 0; const out = [];
  for (const c of text.replace(/=+$/, '').toUpperCase()) {
    const i = B32.indexOf(c); if (i < 0) throw new Error('Invalid base32');
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}
export const newTotpSecret = () => base32(randomBytes(20));
export function totpAt(secret, step) {
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', fromBase32(secret)).update(counter).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
// Returns the matched time step (for replay prevention) or null.
export function verifyTotp(secret, code, now = Date.now()) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return null;
  const step = Math.floor(now / 30_000);
  for (const s of [step - 1, step, step + 1]) {
    if (timingSafeEqual(Buffer.from(totpAt(secret, s)), Buffer.from(code))) return s;
  }
  return null;
}
export function otpauthUri(secret, email) {
  return 'otpauth://totp/' + encodeURIComponent('Ledger District:' + email) + '?secret=' + secret + '&issuer=Ledger%20District&algorithm=SHA1&digits=6&period=30';
}

// ---- Secret encryption at rest (MFA seeds) ----
export function dataKey(env) {
  return /^[0-9a-f]{64}$/i.test(env.LD_PLATFORM_DATA_KEY ?? '') ? Buffer.from(env.LD_PLATFORM_DATA_KEY, 'hex') : null;
}
export function seal(key, plaintext, context) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv); c.setAAD(Buffer.from(context));
  const body = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
  return Buffer.concat([Buffer.from([1]), iv, c.getAuthTag(), body]).toString('base64');
}
export function open(key, sealed, context) {
  const b = Buffer.from(sealed, 'base64');
  if (b[0] !== 1) throw new Error('Unknown secret format');
  const d = createDecipheriv('aes-256-gcm', key, b.subarray(1, 13)); d.setAAD(Buffer.from(context)); d.setAuthTag(b.subarray(13, 29));
  return Buffer.concat([d.update(b.subarray(29)), d.final()]).toString('utf8');
}
