import { getSql, json, readBody, parseNullableCap } from '../../lib/db.js';
import { isAdminRequest } from '../../lib/auth.js';
import { randomHex, generateShortCode, generateSessionId, isValidTimeZone } from '../../lib/tokens.js';

export default async function handler(req, res) {
  if (!isAdminRequest(req)) return json(res, 401, { error: 'Admin login required.' });
  const sql = getSql();

  if (req.method === 'POST') {
    try {
      const body = await readBody(req);
      const title = String(body.title || 'Saturday Pickup Soccer').trim().slice(0, 80);
      const sessionDate = String(body.sessionDate || '').trim();
      const kickoffTimeRaw = String(body.kickoffTime || '08:00').trim();
      const graceMinutes = Math.min(120, Math.max(0, Math.floor(Number(body.graceMinutes ?? 5))));
      const timezone = isValidTimeZone(body.timezone) ? body.timezone.trim() : 'America/New_York';
      const allowedRotate = [0, 15, 30, 60];
      const rotateSeconds = allowedRotate.includes(Number(body.rotateSeconds))
        ? Number(body.rotateSeconds)
        : 30;
      const shortCodeEnabled = body.shortCodeEnabled !== false;

      if (!/^\d{4}-\d{2}-\d{2}$/.test(sessionDate)) {
        return json(res, 400, { error: 'Use YYYY-MM-DD date format.' });
      }
      if (!/^\d{2}:\d{2}(:\d{2})?$/.test(kickoffTimeRaw)) {
        return json(res, 400, { error: 'Use HH:MM kickoff time format.' });
      }
      const kickoffTime = kickoffTimeRaw.length === 5 ? `${kickoffTimeRaw}:00` : kickoffTimeRaw;

      const capBens = parseNullableCap(body.caps?.BENS);
      const capMiddle = parseNullableCap(body.caps?.MIDDLE);
      const capTennis = parseNullableCap(body.caps?.TENNIS);
      if (capBens === undefined || capMiddle === undefined || capTennis === undefined) {
        return json(res, 400, { error: 'Field caps must be empty (No Cap) or 1–200.' });
      }

      const id = generateSessionId(sessionDate);
      const qrSecret = randomHex(32);
      const shortCode = generateShortCode();

      const [created] = await sql`
        INSERT INTO sessions (
          id, title, session_date, kickoff_time, grace_minutes, timezone,
          status, qr_secret, rotate_seconds, token_version, short_code, short_code_enabled,
          cap_bens, cap_middle, cap_tennis
        )
        VALUES (
          ${id}, ${title}, ${sessionDate}, ${kickoffTime}, ${graceMinutes}, ${timezone},
          'OPEN', ${qrSecret}, ${rotateSeconds}, 1, ${shortCode}, ${shortCodeEnabled},
          ${capBens}, ${capMiddle}, ${capTennis}
        )
        RETURNING id, title, TO_CHAR(session_date, 'YYYY-MM-DD') AS session_date,
                  TO_CHAR(kickoff_time, 'HH24:MI') AS kickoff_time,
                  grace_minutes, timezone, status, rotate_seconds, token_version, short_code, short_code_enabled
      `;

      return json(res, 201, { ok: true, session: created });
    } catch (err) {
      console.error('session POST error:', err);
      return json(res, 500, { error: 'Failed to create session.' });
    }
  }

  if (req.method === 'PATCH') {
    try {
      const body = await readBody(req);
      const sessionId = String(body.sessionId || '').trim();
      if (!sessionId) return json(res, 400, { error: 'Missing sessionId.' });

      const [current] = await sql`SELECT * FROM sessions WHERE id = ${sessionId}`;
      if (!current) return json(res, 404, { error: 'Session not found.' });

      const status = ['OPEN', 'LOCKED', 'ENDED'].includes(body.status)
        ? body.status
        : current.status;
      const rotateSeconds = [0, 15, 30, 60].includes(Number(body.rotateSeconds))
        ? Number(body.rotateSeconds)
        : current.rotate_seconds;
      const tokenVersion = body.rotateNow ? current.token_version + 1 : current.token_version;
      const shortCodeEnabled =
        typeof body.shortCodeEnabled === 'boolean'
          ? body.shortCodeEnabled
          : current.short_code_enabled;
      const shortCode = body.rotateShortCode ? generateShortCode() : current.short_code;

      let kickoffTime = current.kickoff_time;
      if (typeof body.kickoffTime === 'string' && /^\d{2}:\d{2}(:\d{2})?$/.test(body.kickoffTime.trim())) {
        const raw = body.kickoffTime.trim();
        kickoffTime = raw.length === 5 ? `${raw}:00` : raw;
      }
      const graceMinutes =
        body.graceMinutes !== undefined
          ? Math.min(120, Math.max(0, Math.floor(Number(body.graceMinutes))))
          : current.grace_minutes;
      const timezone =
        body.timezone && isValidTimeZone(body.timezone) ? body.timezone.trim() : current.timezone;

      let capBens = current.cap_bens;
      let capMiddle = current.cap_middle;
      let capTennis = current.cap_tennis;
      if (body.caps && typeof body.caps === 'object') {
        if ('BENS' in body.caps) {
          const parsed = parseNullableCap(body.caps.BENS);
          if (parsed === undefined) return json(res, 400, { error: "Ben's Field cap must be No Cap or 1–200." });
          capBens = parsed;
        }
        if ('MIDDLE' in body.caps) {
          const parsed = parseNullableCap(body.caps.MIDDLE);
          if (parsed === undefined) return json(res, 400, { error: 'Middle Field cap must be No Cap or 1–200.' });
          capMiddle = parsed;
        }
        if ('TENNIS' in body.caps) {
          const parsed = parseNullableCap(body.caps.TENNIS);
          if (parsed === undefined) return json(res, 400, { error: 'Near Tennis Court Field cap must be No Cap or 1–200.' });
          capTennis = parsed;
        }
      }

      const [updated] = await sql`
        UPDATE sessions
        SET status = ${status},
            rotate_seconds = ${rotateSeconds},
            token_version = ${tokenVersion},
            short_code_enabled = ${shortCodeEnabled},
            short_code = ${shortCode},
            kickoff_time = ${kickoffTime},
            grace_minutes = ${graceMinutes},
            timezone = ${timezone},
            cap_bens = ${capBens},
            cap_middle = ${capMiddle},
            cap_tennis = ${capTennis}
        WHERE id = ${sessionId}
        RETURNING id, status, rotate_seconds, token_version, short_code, short_code_enabled,
                  cap_bens, cap_middle, cap_tennis
      `;

      return json(res, 200, { ok: true, session: updated });
    } catch (err) {
      console.error('session PATCH error:', err);
      return json(res, 500, { error: 'Failed to update session.' });
    }
  }

  if (req.method === 'DELETE') {
    try {
      const body = await readBody(req);
      const sessionId = String(body.sessionId || '').trim();
      const pin = String(body.pin || '').trim();

      if (pin !== '1234') {
        return json(res, 403, { error: 'Wrong PIN.' });
      }
      if (!sessionId) {
        return json(res, 400, { error: 'Missing sessionId.' });
      }

      await sql`DELETE FROM checkins WHERE session_id = ${sessionId}`.catch(() => {});
      await sql`DELETE FROM expected_roster WHERE session_id = ${sessionId}`.catch(() => {});
      const [deleted] = await sql`
        DELETE FROM sessions
        WHERE id = ${sessionId}
        RETURNING id
      `;

      if (!deleted) return json(res, 404, { error: 'Session not found.' });
      return json(res, 200, { ok: true, deletedId: deleted.id });
    } catch (err) {
      console.error('session DELETE error:', err);
      return json(res, 500, { error: 'Failed to delete session.' });
    }
  }

  return json(res, 405, { error: 'Method not allowed' });
}
