import { getSql, json, readBody, cleanRosterLines } from '../../lib/db.js';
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

    const [sess] = await sql`SELECT id FROM sessions WHERE id = ${sessionId}`;
    if (!sess) return json(res, 404, { error: 'Session not found.' });

    // 1. Upload pasted Sportual names (from AI screenshot extraction) & auto-match existing check-ins
    if (action === 'upload') {
      const entries = cleanRosterLines(body.namesText || '');
      if (!entries.length) {
        return json(res, 400, { error: 'Paste at least one player name (one per line).' });
      }

      let addedCount = 0;
      for (const item of entries) {
        const resIns = await sql`
          INSERT INTO expected_roster (session_id, sportual_name, name_norm, roster_status)
          VALUES (${sessionId}, ${item.sportualName}, ${item.nameNorm}, 'PENDING')
          ON CONFLICT (session_id, name_norm) DO NOTHING
          RETURNING id
        `;
        if (resIns.length > 0) addedCount += 1;
      }

      // Auto-link any exact normalized name matches between checkins and expected_roster
      const matched = await sql`
        UPDATE checkins c
        SET expected_id = er.id,
            display_name = er.sportual_name
        FROM expected_roster er
        WHERE c.session_id = ${sessionId}
          AND er.session_id = ${sessionId}
          AND c.removed = FALSE
          AND c.expected_id IS NULL
          AND c.name_norm = er.name_norm
          AND NOT EXISTS (
            SELECT 1 FROM checkins c2
            WHERE c2.session_id = ${sessionId}
              AND c2.expected_id = er.id
              AND c2.removed = FALSE
          )
        RETURNING er.id AS expected_id
      `;

      if (matched.length > 0) {
        await sql`
          UPDATE expected_roster er
          SET roster_status = 'VERIFIED'
          WHERE er.session_id = ${sessionId}
            AND EXISTS (
              SELECT 1 FROM checkins c
              WHERE c.expected_id = er.id AND c.removed = FALSE
            )
        `;
      }

      return json(res, 200, {
        ok: true,
        parsed: entries.length,
        addedCount,
        autoMatched: matched.length,
        message: `Added ${addedCount} name${addedCount === 1 ? '' : 's'} (${matched.length} auto-verified with check-ins).`
      });
    }

    // 2. Link a partial/first-name check-in (e.g. "Alex") to an expected Sportual sign-up (e.g. "Alex Rivera")
    if (action === 'link') {
      const checkinId = Number(body.checkinId);
      const expectedId = Number(body.expectedId);
      if (!Number.isInteger(checkinId) || !Number.isInteger(expectedId)) {
        return json(res, 400, { error: 'Invalid checkinId or expectedId.' });
      }

      const [exp] = await sql`
        SELECT id, sportual_name, name_norm
        FROM expected_roster
        WHERE id = ${expectedId} AND session_id = ${sessionId}
      `;
      if (!exp) return json(res, 404, { error: 'Expected roster player not found.' });

      const [ck] = await sql`
        SELECT id, display_name
        FROM checkins
        WHERE id = ${checkinId} AND session_id = ${sessionId} AND removed = FALSE
      `;
      if (!ck) return json(res, 404, { error: 'Check-in not found.' });

      // Ensure no other active check-in already uses that canonical name or expected_id
      const [conflict] = await sql`
        SELECT id FROM checkins
        WHERE session_id = ${sessionId}
          AND removed = FALSE
          AND id <> ${checkinId}
          AND (expected_id = ${expectedId} OR name_norm = ${exp.name_norm})
        LIMIT 1
      `;
      if (conflict) {
        return json(res, 409, { error: `${exp.sportual_name} is already linked to another active check-in.` });
      }

      await sql`
        UPDATE checkins
        SET expected_id = ${expectedId},
            display_name = ${exp.sportual_name},
            name_norm = ${exp.name_norm},
            note = CASE
              WHEN note = '' AND display_name <> ${exp.sportual_name}
              THEN 'Verified from: ' || display_name
              ELSE note
            END
        WHERE id = ${checkinId} AND session_id = ${sessionId}
      `;

      await sql`
        UPDATE expected_roster
        SET roster_status = 'VERIFIED'
        WHERE id = ${expectedId} AND session_id = ${sessionId}
      `;

      return json(res, 200, {
        ok: true,
        message: `Verified "${ck.display_name}" as ${exp.sportual_name}.`
      });
    }

    // 3. Mark a missing expected player as Present (dead phone / missed QR scan)
    if (action === 'mark_present') {
      const expectedId = Number(body.expectedId);
      const isLate = Boolean(body.isLate);
      const minutesLate = isLate ? Math.max(1, Math.min(240, Math.floor(Number(body.minutesLate || 5)))) : 0;

      const [exp] = await sql`
        SELECT id, sportual_name, name_norm
        FROM expected_roster
        WHERE id = ${expectedId} AND session_id = ${sessionId}
      `;
      if (!exp) return json(res, 404, { error: 'Expected player not found.' });

      await sql`
        INSERT INTO checkins (
          session_id, display_name, name_norm, expected_id, field_choice,
          is_late, minutes_late, source, device_hash, note
        )
        VALUES (
          ${sessionId}, ${exp.sportual_name}, ${exp.name_norm}, ${exp.id}, NULL,
          ${isLate}, ${minutesLate}, 'ADMIN', NULL, 'Verified present by Ben'
        )
      `;

      await sql`
        UPDATE expected_roster
        SET roster_status = 'VERIFIED'
        WHERE id = ${exp.id} AND session_id = ${sessionId}
      `;

      return json(res, 200, { ok: true, message: `${exp.sportual_name} marked present.` });
    }

    // 4. Update single expected player status (NO_SHOW, EXCUSED, PENDING)
    if (action === 'set_status') {
      const expectedId = Number(body.expectedId);
      const status = String(body.status || '').toUpperCase();
      if (!['PENDING', 'NO_SHOW', 'EXCUSED'].includes(status)) {
        return json(res, 400, { error: 'Status must be PENDING, NO_SHOW, or EXCUSED.' });
      }
      const [updated] = await sql`
        UPDATE expected_roster
        SET roster_status = ${status}
        WHERE id = ${expectedId}
          AND session_id = ${sessionId}
          AND roster_status <> 'VERIFIED'
        RETURNING id, sportual_name, roster_status
      `;
      if (!updated) return json(res, 404, { error: 'Player not found or already verified present.' });
      return json(res, 200, { ok: true, message: `${updated.sportual_name} set to ${status}.` });
    }

    // 5. Finalize verification: mark ALL remaining PENDING sign-ups as NO_SHOW & update DB
    if (action === 'finalize_noshows') {
      const updated = await sql`
        UPDATE expected_roster
        SET roster_status = 'NO_SHOW'
        WHERE session_id = ${sessionId} AND roster_status = 'PENDING'
        RETURNING id
      `;
      await sql`UPDATE sessions SET verified_at = NOW() WHERE id = ${sessionId}`;
      return json(res, 200, {
        ok: true,
        markedNoShow: updated.length,
        message: `Verification saved — ${updated.length} unchecked sign-up${updated.length === 1 ? '' : 's'} marked NO-SHOW.`
      });
    }

    // 6. Remove a mistaken name from expected roster
    if (action === 'delete_expected') {
      const expectedId = Number(body.expectedId);
      await sql`
        DELETE FROM expected_roster
        WHERE id = ${expectedId} AND session_id = ${sessionId}
      `;
      return json(res, 200, { ok: true, message: 'Removed from expected sign-up list.' });
    }

    return json(res, 400, { error: 'Unsupported roster action.' });
  } catch (err) {
    if (err && err.code === '23505') {
      return json(res, 409, { error: 'That player is already checked in for this session.' });
    }
    console.error('roster error:', err);
    return json(res, 500, { error: 'Roster verification action failed.' });
  }
}
