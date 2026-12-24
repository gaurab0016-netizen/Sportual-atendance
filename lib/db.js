import { neon } from '@neondatabase/serverless';

export const FIELDS = [
  { key: 'BENS', label: "Ben's Field", capCol: 'cap_bens' },
  { key: 'MIDDLE', label: 'Middle Field', capCol: 'cap_middle' },
  { key: 'TENNIS', label: 'Near Tennis Court Field', capCol: 'cap_tennis' }
];

export const FIELD_KEYS = new Set(FIELDS.map((f) => f.key));

export function fieldLabel(key) {
  const found = FIELDS.find((f) => f.key === key);
  return found ? found.label : 'Not Selected';
}

export function getSql() {
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL environment variable is missing.');
  }
  return neon(process.env.DATABASE_URL);
}

export function json(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(data));
}

export async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string' && req.body.trim()) {
    return JSON.parse(req.body);
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  return raw ? JSON.parse(raw) : {};
}

export function getQuery(req) {
  const host = req.headers.host || 'localhost';
  return new URL(req.url, `http://${host}`).searchParams;
}

export function normalizeName(name) {
  return String(name || '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, 60);
}

export function nameKey(name) {
  return normalizeName(name).toLowerCase();
}

export function cleanRosterLines(rawText) {
  const seen = new Set();
  const out = [];
  for (const line of String(rawText || '').split(/\r?\n/)) {
    let s = line.trim();
    if (!s) continue;
    // Strip leading numbering or bullet symbols from pasted AI/screenshot lists
    s = s.replace(/^(?:\d+[.)\-:\s]+|[•*\-–—]+\s*)/, '').trim();
    // Strip trailing status notes in parens if pasted carelessly (keep normal names intact)
    s = normalizeName(s);
    if (s.length < 2) continue;
    const key = nameKey(s);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ sportualName: s, nameNorm: key });
  }
  return out;
}

export function parseNullableCap(value) {
  if (value === null || value === undefined || value === '' || value === 'none') {
    return null;
  }
  const n = Math.floor(Number(value));
  if (!Number.isFinite(n) || n < 1 || n > 200) {
    return undefined;
  }
  return n;
}

export function formatLocalTime(isoTs, timeZone) {
  if (!isoTs) return '';
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: timeZone || 'America/New_York',
      hour: 'numeric',
      minute: '2-digit',
      second: '2-digit',
      hour12: true
    }).format(new Date(isoTs));
  } catch {
    return new Date(isoTs).toISOString();
  }
}

export function suggestExpectedMatch(checkinName, unmatchedExpected) {
  const cNorm = nameKey(checkinName);
  const cTokens = cNorm.split(' ').filter(Boolean);
  if (!cTokens.length) return null;

  let best = null;
  let bestScore = 0;

  for (const exp of unmatchedExpected) {
    const eNorm = exp.nameNorm;
    const eTokens = eNorm.split(' ').filter(Boolean);
    let score = 0;

    if (eNorm === cNorm) {
      score = 100;
    } else if (eTokens[0] === cTokens[0]) {
      score = 75;
      if (cTokens.length > 1 && eTokens.length > 1 && eTokens[eTokens.length - 1].startsWith(cTokens[cTokens.length - 1])) {
        score = 92;
      }
    } else if (cTokens.length === 1 && eTokens.some((t) => t.startsWith(cTokens[0]) && cTokens[0].length >= 3)) {
      score = 65;
    } else if (eNorm.includes(cNorm) && cNorm.length >= 3) {
      score = 60;
    } else if (cNorm.includes(eNorm) && eNorm.length >= 3) {
      score = 55;
    }

    if (score > bestScore) {
      bestScore = score;
      best = exp;
    }
  }

  return bestScore >= 55 ? { expectedId: best.id, sportualName: best.sportualName, score: bestScore } : null;
}
