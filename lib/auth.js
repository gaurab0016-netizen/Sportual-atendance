import crypto from 'node:crypto';

const ADMIN_COOKIE = 'sa_admin';
const DEVICE_COOKIE = 'sa_device';

function getSessionSecret() {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 16) {
    throw new Error('SESSION_SECRET environment variable must be set (16+ chars).');
  }
  return secret;
}

export function sha256Hex(value) {
  return crypto.createHash('sha256').update(String(value)).digest('hex');
}

export function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function hmacSign(payload) {
  return crypto
    .createHmac('sha256', getSessionSecret())
    .update(payload)
    .digest('base64url');
}

export function parseCookies(req) {
  const header = req.headers.cookie || '';
  const out = {};
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

function isSecureReq(req) {
  const proto = String(req.headers['x-forwarded-proto'] || '').toLowerCase();
  if (proto.includes('https')) return true;
  const host = String(req.headers.host || '');
  return !/^(localhost|127\.0\.0\.1)(:|$)/i.test(host);
}

function serializeCookie(req, name, value, maxAgeSec) {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSec}`
  ];
  if (isSecureReq(req)) parts.push('Secure');
  return parts.join('; ');
}

export function verifyOrganizerPin(pin) {
  const expected = process.env.ORGANIZER_PIN;
  if (!expected) {
    throw new Error('ORGANIZER_PIN environment variable is missing.');
  }
  return typeof pin === 'string' && pin.length > 0 && safeEqual(pin, expected);
}

export function issueAdminCookie(req, res) {
  const maxAge = 60 * 60 * 24 * 7; // 7 days
  const exp = Math.floor(Date.now() / 1000) + maxAge;
  const payload = `admin.${exp}`;
  const token = `${payload}.${hmacSign(payload)}`;
  res.setHeader('Set-Cookie', serializeCookie(req, ADMIN_COOKIE, token, maxAge));
}

export function clearAdminCookie(req, res) {
  res.setHeader('Set-Cookie', serializeCookie(req, ADMIN_COOKIE, '', 0));
}

export function isAdminRequest(req) {
  try {
    const token = parseCookies(req)[ADMIN_COOKIE];
    if (!token) return false;
    const parts = token.split('.');
    if (parts.length !== 3 || parts[0] !== 'admin') return false;
    const exp = Number(parts[1]);
    if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
    const payload = `${parts[0]}.${parts[1]}`;
    return safeEqual(parts[2], hmacSign(payload));
  } catch {
    return false;
  }
}

export function getDeviceId(req) {
  try {
    const raw = parseCookies(req)[DEVICE_COOKIE];
    if (!raw) return null;
    const dot = raw.indexOf('.');
    if (dot === -1) return null;
    const id = raw.slice(0, dot);
    const sig = raw.slice(dot + 1);
    if (!id || !sig || !safeEqual(sig, hmacSign(`dev.${id}`))) return null;
    return id;
  } catch {
    return null;
  }
}

export function getOrCreateDeviceHash(req, res) {
  let id = getDeviceId(req);
  if (!id) {
    id = crypto.randomBytes(18).toString('base64url');
    const sig = hmacSign(`dev.${id}`);
    res.setHeader(
      'Set-Cookie',
      serializeCookie(req, DEVICE_COOKIE, `${id}.${sig}`, 60 * 60 * 24 * 365)
    );
  }
  return sha256Hex(id);
}

export function getExistingDeviceHash(req) {
  const id = getDeviceId(req);
  return id ? sha256Hex(id) : null;
}
