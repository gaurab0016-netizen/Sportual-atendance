import { getSql, json, readBody, normalizeName, nameKey } from '../lib/db.js';
import { getOrCreateDeviceHash } from '../lib/auth.js';
import { verifyQrToken, verifyShortCode } from '../lib/tokens.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });

  try {
    const sql = getSql();
    const body = await readBody(req);
    const sessionId = String(body.sessionId || '').trim();
    const displayName = normalizeName(body.name);
    const submittedToken = String(body.token || '').trim();
    const submittedCode = String(body.code || '').trim();

    if (!sessionId) return json(res, 400, { error: 'Missing session ID.' });
    if (displayName.length < 2) {
      return json(res, 400, { error: 'Enter your name as shown on Sportual (at least 2 characters).' });
    }

    const [session] = await sql`
      SELECT
        id, status, qr_secret, rotate_seconds, token_version,
        short_code, short_code_enabled, timezone, grace_minutes,
        TO_CHAR(kickoff_time, 'HH24:MI') AS kickoff_time
      FROM sessions
      WHERE id = ${sessionId}
    `;
    if (!session) return json(res, 404, { error: 'Session not found.' });
    if (session.status !== 'OPEN') {
      return json(res, 403, { error: `Check-in is ${session.status.toLowerCase()} for this session.` });
    }

    let source = null;
    if (submittedToken && verifyQrToken(session, submittedToken)) {
      source = 'QR';
    } else if (submittedCode && verifyShortCode(session, submittedCode)) {
      source = 'CODE';
    } else {
      return json(res, 403, {
        error: submittedToken
          ? 'QR code expired or invalid. Rescan the live QR at the field.'
          : 'Invalid or disabled backup code.'
      });
    }

    const deviceHash = getOrCreateDeviceHash(req, res);
    const normName = nameKey(displayName);

    // Auto-match exact Sportual sign-up name if the organizer already uploaded the list
    const [matchedExpected] = await sql`
      SELECT er.id, er.sportual_name
      FROM expected_roster er
      LEFT JOIN checkins c ON c.expected_id = er.id AND c.removed = FALSE
      WHERE er.session_id = ${sessionId}
        AND er.name_norm = ${normName}
        AND c.id IS NULL
      LIMIT 1
    `;

    const finalDisplayName = matchedExpected ? matchedExpected.sportual_name : displayName;
    const expectedId = matchedExpected ? Number(matchedExpected.id) : null;

    const inserted = await sql`
      WITH calc AS (
        SELECT
          s.id,
          NOW() AS now_ts,
          ((s.session_date + s.kickoff_time) AT TIME ZONE s.timezone) AS kickoff_ts,
          ((s.session_date + s.kickoff_time) AT TIME ZONE s.timezone) + make_interval(mins => s.grace_minutes) AS deadline_ts
        FROM sessions s
        WHERE s.id = ${sessionId} AND s.status = 'OPEN'
      )
      INSERT INTO checkins (
        session_id, display_name, name_norm, expected_id, field_choice,
        is_late, minutes_late, source, device_hash, checked_in_at
      )
      SELECT
        calc.id,
        ${finalDisplayName},
        ${normName},
        ${expectedId},
        NULL,
        (calc.now_ts > calc.deadline_ts),
        CASE
          WHEN calc.now_ts > calc.deadline_ts
          THEN GREATEST(1, CEIL(EXTRACT(EPOCH FROM (calc.now_ts - calc.kickoff_ts)) / 60.0)::int)
          ELSE 0
        END,
        ${source},
        ${deviceHash},
        calc.now_ts
      FROM calc
      RETURNING id, session_id, display_name, field_choice, is_late, minutes_late, checked_in_at
    `;

    if (inserted.length === 0) {
      return json(res, 403, { error: 'Check-in just closed. Ask Ben to add you manually.' });
    }

    if (expectedId) {
      await sql`
        UPDATE expected_roster
        SET roster_status = 'VERIFIED'
        WHERE id = ${expectedId} AND session_id = ${sessionId}
      `;
    }

    const row = inserted[0];
    return json(res, 201, {
      ok: true,
      checkin: {
        id: Number(row.id),
        name: row.display_name,
        fieldChoice: row.field_choice,
        isLate: Boolean(row.is_late),
        minutesLate: Number(row.minutes_late || 0),
        checkedInAt: row.checked_in_at
      },
      message: row.is_late
        ? `Checked in — you're late (+${row.minutes_late}m after kickoff). Now pick your field!`
        : `Checked in, ${row.display_name}! On time — now pick your field.`
    });
  } catch (err) {
    if (err && err.code === '23505') {
      if (String(err.constraint || err.message || '').includes('device')) {
        return json(res, 409, {
          error: 'This phone already checked someone in this week. Ask Ben for manual override.'
        });
      }
      return json(res, 409, {
        error: 'That name is already checked in for this week.'
      });
    }
    console.error('checkin error:', err);
    return json(res, 500, { error: 'Check-in failed. Try again.' });
  }
}
