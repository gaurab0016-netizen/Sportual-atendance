import { getSql, json, readBody, FIELD_KEYS, fieldLabel } from '../lib/db.js';
import { getExistingDeviceHash } from '../lib/auth.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });

  try {
    const sql = getSql();
    const body = await readBody(req);
    const sessionId = String(body.sessionId || '').trim();
    const field = String(body.field || '').trim().toUpperCase();

    if (!sessionId) return json(res, 400, { error: 'Missing sessionId.' });
    if (!FIELD_KEYS.has(field)) {
      return json(res, 400, { error: 'Choose Ben\'s Field, Middle Field, or Near Tennis Court Field.' });
    }

    const deviceHash = getExistingDeviceHash(req);
    if (!deviceHash) {
      return json(res, 401, { error: 'Please check in via the QR code first.' });
    }

    const [mine] = await sql`
      SELECT id, display_name
      FROM checkins
      WHERE session_id = ${sessionId}
        AND device_hash = ${deviceHash}
        AND removed = FALSE
      LIMIT 1
    `;
    if (!mine) {
      return json(res, 404, { error: 'You are not checked in for this session yet.' });
    }

    const [sessCheck] = await sql`SELECT status FROM sessions WHERE id = ${sessionId}`;
    if (!sessCheck) return json(res, 404, { error: 'Session not found.' });
    if (sessCheck.status === 'ENDED') {
      return json(res, 403, { error: 'Session has ended. Ask Ben to change your field.' });
    }

    const [, updated] = await sql.transaction((txn) => [
      txn`SELECT id FROM sessions WHERE id = ${sessionId} FOR UPDATE`,
      txn`
        WITH cap_info AS (
          SELECT
            CASE ${field}::text
              WHEN 'BENS' THEN cap_bens
              WHEN 'MIDDLE' THEN cap_middle
              WHEN 'TENNIS' THEN cap_tennis
            END AS max_cap
          FROM sessions
          WHERE id = ${sessionId}
        ),
        cur AS (
          SELECT COUNT(*)::int AS cnt
          FROM checkins
          WHERE session_id = ${sessionId}
            AND removed = FALSE
            AND field_choice = ${field}
            AND id <> ${mine.id}
        )
        UPDATE checkins
        SET field_choice = ${field},
            field_selected_at = NOW()
        WHERE id = ${mine.id}
          AND removed = FALSE
          AND (
            (SELECT max_cap FROM cap_info) IS NULL
            OR (SELECT cnt FROM cur) < (SELECT max_cap FROM cap_info)
          )
        RETURNING id, field_choice, field_selected_at
      `
    ]);

    if (!updated || updated.length === 0) {
      return json(res, 409, {
        error: `${fieldLabel(field)} is full right now. Pick another field or ask Ben to raise/remove the cap.`
      });
    }

    return json(res, 200, {
      ok: true,
      fieldChoice: updated[0].field_choice,
      fieldLabel: fieldLabel(updated[0].field_choice),
      fieldSelectedAt: updated[0].field_selected_at,
      message: `Locked in for ${fieldLabel(updated[0].field_choice)}!`
    });
  } catch (err) {
    console.error('field error:', err);
    return json(res, 500, { error: 'Could not save field selection.' });
  }
}
