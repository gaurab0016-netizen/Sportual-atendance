import { getSql, json, readBody, normalizeName, nameKey, FIELD_KEYS } from '../../lib/db.js';
import { isAdminRequest } from '../../lib/auth.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed' });
  if (!isAdminRequest(req)) return json(res, 401, { error: 'Admin login required.' });

  const sql = getSql();

  try {
    const body = await readBody(req);
    const sessionId = String(body.sessionId || '').trim();
    const action = String(body.action || '').trim();
    if (!sessionId) return json(res, 400, { error: 'Missing sessionId.' });

    if (action === 'add') {
      const displayName = normalizeName(body.name);
      if (displayName.length < 2) {
        return json(res, 400, { error: 'Enter a valid player name.' });
      }
      const fieldChoice =
        body.fieldChoice && FIELD_KEYS.has(String(body.fieldChoice).toUpperCase())
          ? String(body.fieldChoice).toUpperCase()
          : null;
      const isLate = Boolean(body.isLate);
      const minutesLate = isLate ? Math.max(1, Math.min(240, Math.floor(Number(body.minutesLate || 1)))) : 0;
      const note = normalizeName(body.note || 'Added by Ben (Admin)');
      const norm = nameKey(displayName);

      // Link to matching expected roster entry if available
      const [exp] = await sql`
        SELECT er.id, er.sportual_name
        FROM expected_roster er
        LEFT JOIN checkins c ON c.expected_id = er.id AND c.removed = FALSE
        WHERE er.session_id = ${sessionId} AND er.name_norm = ${norm} AND c.id IS NULL
        LIMIT 1
      `;
      const finalName = exp ? exp.sportual_name : displayName;
      const expectedId = exp ? Number(exp.id) : null;

      const [added] = await sql`
        INSERT INTO checkins (
          session_id, display_name, name_norm, expected_id, field_choice, field_selected_at,
          is_late, minutes_late, source, device_hash, note
        )
        VALUES (
          ${sessionId}, ${finalName}, ${norm}, ${expectedId}, ${fieldChoice},
          ${fieldChoice ? new Date().toISOString() : null},
          ${isLate}, ${minutesLate}, 'ADMIN', NULL, ${note}
        )
        RETURNING id, display_name, field_choice, is_late, minutes_late
      `;

      if (expectedId) {
        await sql`UPDATE expected_roster SET roster_status = 'VERIFIED' WHERE id = ${expectedId}`;
      }

      return json(res, 201, { ok: true, checkin: added });
    }

    if (action === 'update') {
      const checkinId = Number(body.checkinId);
      if (!Number.isInteger(checkinId) || checkinId <= 0) {
        return json(res, 400, { error: 'Invalid checkinId.' });
      }
      const [current] = await sql`
        SELECT * FROM checkins WHERE id = ${checkinId} AND session_id = ${sessionId} AND removed = FALSE
      `;
      if (!current) return json(res, 404, { error: 'Check-in entry not found.' });

      const displayName = body.name !== undefined ? normalizeName(body.name) : current.display_name;
      if (displayName.length < 2) return json(res, 400, { error: 'Name must be at least 2 characters.' });

      let fieldChoice = current.field_choice;
      if ('fieldChoice' in body) {
        if (!body.fieldChoice || body.fieldChoice === 'NONE') {
          fieldChoice = null;
        } else if (FIELD_KEYS.has(String(body.fieldChoice).toUpperCase())) {
          fieldChoice = String(body.fieldChoice).toUpperCase();
        } else {
          return json(res, 400, { error: 'Invalid field selection.' });
        }
      }

      const isLate = body.isLate !== undefined ? Boolean(body.isLate) : current.is_late;
      const minutesLate = isLate
        ? Math.max(1, Math.min(240, Math.floor(Number(body.minutesLate ?? (current.minutes_late || 1)))))
        : 0;
      const note = body.note !== undefined ? normalizeName(body.note) : current.note;
      const fieldSelectedAt =
        fieldChoice === current.field_choice
          ? (current.field_selected_at ? new Date(current.field_selected_at).toISOString() : null)
          : fieldChoice
          ? new Date().toISOString()
          : null;

      const [updated] = await sql`
        UPDATE checkins
        SET display_name = ${displayName},
            name_norm = ${nameKey(displayName)},
            field_choice = ${fieldChoice},
            field_selected_at = ${fieldSelectedAt},
            is_late = ${isLate},
            minutes_late = ${minutesLate},
            note = ${note}
        WHERE id = ${checkinId} AND session_id = ${sessionId}
        RETURNING id, display_name, field_choice, is_late, minutes_late, note
      `;
      return json(res, 200, { ok: true, checkin: updated });
    }

    if (action === 'remove') {
      const checkinId = Number(body.checkinId);
      if (!Number.isInteger(checkinId) || checkinId <= 0) {
        return json(res, 400, { error: 'Invalid checkinId.' });
      }
      const note = normalizeName(body.note || 'Removed by Ben (Admin)');
      const [removed] = await sql`
        UPDATE checkins
        SET removed = TRUE, expected_id = NULL, note = ${note}
        WHERE id = ${checkinId} AND session_id = ${sessionId} AND removed = FALSE
        RETURNING id, display_name
      `;
      if (!removed) return json(res, 404, { error: 'Active check-in not found.' });

      // Reset any expected_roster entries that no longer have a linked check-in back to PENDING
      await sql`
        UPDATE expected_roster er
        SET roster_status = 'PENDING'
        WHERE er.session_id = ${sessionId}
          AND er.roster_status = 'VERIFIED'
          AND NOT EXISTS (
            SELECT 1 FROM checkins c
            WHERE c.expected_id = er.id AND c.removed = FALSE
          )
      `;

      return json(res, 200, { ok: true, removed: removed.display_name });
    }

    return json(res, 400, { error: 'Unsupported override action.' });
  } catch (err) {
    if (err && err.code === '23505') {
      return json(res, 409, { error: 'That player name is already active in this session.' });
    }
    console.error('override error:', err);
    return json(res, 500, { error: 'Override action failed.' });
  }
}
