import {
  randomBytes, scryptSync, timingSafeEqual, createHmac,
} from 'node:crypto';

const KEY_LENGTH = 64;
const SESSION_DAYS = 30;

export function hashPassword(password) {
  const salt = randomBytes(16).toString('hex');
  const hash = scryptSync(String(password), Buffer.from(salt, 'hex'), KEY_LENGTH).toString('hex');
  return { salt, passwordHash: hash };
}

export function verifyPassword(password, user) {
  if (!user || !user.salt || !user.passwordHash) {
    burnPasswordWork(password);
    return false;
  }
  try {
    const candidate = scryptSync(String(password), Buffer.from(user.salt, 'hex'), KEY_LENGTH);
    const stored = Buffer.from(user.passwordHash, 'hex');
    return candidate.length === stored.length && timingSafeEqual(candidate, stored);
  } catch {
    return false;
  }
}

function burnPasswordWork(password) {
  try {
    scryptSync(String(password || ''), Buffer.alloc(16), KEY_LENGTH);
  } catch {
    // ignore
  }
}

export function newSessionSecret() {
  return randomBytes(32).toString('hex');
}

export function newSessionExpiry() {
  return Date.now() + SESSION_DAYS * 24 * 60 * 60 * 1000;
}

export function signSession(secret, { userId, tokenVersion, expires }) {
  const payload = `${userId}.${tokenVersion}.${expires}`;
  const signature = createHmac('sha256', secret).update(payload).digest('base64url');
  return `${payload}.${signature}`;
}

export function verifySession(secret, value) {
  if (!secret || !value) return null;
  const parts = String(value).split('.');
  if (parts.length !== 4) return null;
  const [userId, tokenVersion, expires, signature] = parts;
  const expiresNum = Number(expires);
  if (!userId || !Number.isFinite(expiresNum) || expiresNum < Date.now()) return null;
  const expected = createHmac('sha256', secret).update(`${userId}.${tokenVersion}.${expires}`).digest('base64url');
  try {
    const a = Buffer.from(signature);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  } catch {
    return null;
  }
  return { userId, tokenVersion: Number(tokenVersion), expires: expiresNum };
}

export function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (!key) continue;
    let value = part.slice(idx + 1).trim();
    try {
      value = decodeURIComponent(value);
    } catch {
      // keep raw
    }
    out[key] = value;
  }
  return out;
}

export function sessionCookieValue(req, secret, user) {
  const expires = newSessionExpiry();
  const value = signSession(secret, {
    userId: user.id,
    tokenVersion: user.tokenVersion,
    expires,
  });
  const secure = Boolean(req.socket.encrypted)
    || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() === 'https';
  const maxAge = Math.floor((expires - Date.now()) / 1000);
  return `dmg_session=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
}

export function clearSessionCookie(req) {
  const secure = Boolean(req.socket.encrypted)
    || String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase() === 'https';
  return `dmg_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;
}

export { SESSION_DAYS };
