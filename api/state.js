import { getSql, json, getQuery, fieldLabel, suggestExpectedMatch } from '../lib/db.js';
import { isAdminRequest, getExistingDeviceHash } from '../lib/auth.js';
import { getCurrentQrPayload } from '../lib/tokens.js';

function publicSession(row, includeAdminMetrics = false) {
  const base = {
    id: row.id,
    title: row.title,
    sessionDate: row.session_date,
    kickoffTime: row.kickoff_time,
    graceMinutes: Number(row.grace_minutes),
    timezone: row.timezone,
    status: row.status,
    shortCodeEnabled: Boolean(row.short_code_enabled),
    caps: {
      BENS: row.cap_bens === null ? null : Number(row.cap_bens),
      MIDDLE: row.cap_middle === null ? null : Number(row.cap_middle),
      TENNIS: row.cap_tennis === null ? null : Number(row.cap_tennis)
    },
    counts: {
      total: Number(row.total_count || 0),
      BENS: Number(row.bens_count || 0),
      MIDDLE: Number(row.middle_count || 0),
      TENNIS: Number(row.tennis_count || 0),
      unassigned: Number(row.unassigned_count || 0)
    }
  };
  if (includeAdminMetrics) {
    base.rotateSeconds = Number(row.rotate_seconds);
    base.tokenVersion = Number(row.token_version);
    base.verifiedAt = row.verified_at;
    base.counts.late = Number(row.late_count || 0);
    base.counts.onTime = Number(row.total_count || 0) - Number(row.late_count || 0);
    base.counts.expectedTotal = Number(row.expected_total || 0);
    base.counts.expectedVerified = Number(row.expected_verified || 0);
    base.counts.expectedNoShow = Number(row.expected_noshow || 0);
    base.counts.expectedPending = Number(row.expected_pending || 0);
  }
  return base;
}

function buildAdminStats(sessionsDesc, historyCheckins, historyExpected) {
  const recentWeeks = sessionsDesc.slice(0, 6).map((s) => ({
    id: s.id,
    date: s.session_date
  }));
  const orderedIds = sessionsDesc.map((s) => s.id);
  const byPlayer = new Map();

  function ensurePlayer(norm, display) {
    let p = byPlayer.get(norm);
    if (!p) {
      p = {
        name: display,
        nameNorm: norm,
        attended: 0,
        onTime: 0,
        late: 0,
        noShows: 0,
        excused: 0,
        totalMinsLate: 0,
        lastSeen: '',
        attendedSet: new Set(),
        weekMap: new Map(), // sessionId -> { type: 'ONTIME'|'LATE'|'NO_SHOW'|'EXCUSED', minutesLate, checkedInAt, fieldLabel }
        logs: []
      };
      byPlayer.set(norm, p);
    }
    return p;
  }

  for (const r of historyCheckins) {
    const p = ensurePlayer(r.name_norm, r.display_name);
    if (!p.attendedSet.has(r.session_id)) {
      p.attendedSet.add(r.session_id);
      p.attended += 1;
      if (r.is_late) {
        p.late += 1;
        p.totalMinsLate += Number(r.minutes_late || 0);
      } else {
        p.onTime += 1;
      }
      if (r.session_date > p.lastSeen) p.lastSeen = r.session_date;
      const entry = {
        sessionId: r.session_id,
        sessionDate: r.session_date,
        title: r.title,
        timezone: r.timezone,
        outcome: r.is_late ? 'LATE' : 'ONTIME',
        minutesLate: Number(r.minutes_late || 0),
        checkedInAt: r.checked_in_at,
        fieldLabel: fieldLabel(r.field_choice)
      };
      p.weekMap.set(r.session_id, entry);
      p.logs.push(entry);
    }
  }

  for (const e of historyExpected) {
    if (e.roster_status !== 'NO_SHOW' && e.roster_status !== 'EXCUSED') continue;
    const p = ensurePlayer(e.name_norm, e.sportual_name);
    if (p.weekMap.has(e.session_id)) continue;
    if (e.roster_status === 'NO_SHOW') p.noShows += 1;
    if (e.roster_status === 'EXCUSED') p.excused += 1;
    const entry = {
      sessionId: e.session_id,
      sessionDate: e.session_date,
      title: e.title,
      timezone: e.timezone,
      outcome: e.roster_status,
      minutesLate: 0,
      checkedInAt: null,
      fieldLabel: '-'
    };
    p.weekMap.set(e.session_id, entry);
    p.logs.push(entry);
  }

  const players = Array.from(byPlayer.values())
    .map((p) => {
      let streak = 0;
      for (const sid of orderedIds) {
        if (p.attendedSet.has(sid)) streak += 1;
        else break;
      }
      p.logs.sort((a, b) => b.sessionDate.localeCompare(a.sessionDate));
      const decidedTotal = p.attended + p.noShows;
      return {
        name: p.name,
        attended: p.attended,
        onTime: p.onTime,
        late: p.late,
        noShows: p.noShows,
        excused: p.excused,
        avgMinutesLate: p.late ? Math.round(p.totalMinsLate / p.late) : 0,
        showRate: decidedTotal ? Math.round((p.attended / decidedTotal) * 100) : 100,
        streak,
        lastSeen: p.lastSeen,
        recentDots: recentWeeks.map((w) => {
          const hit = p.weekMap.get(w.id);
          return {
            date: w.date,
            outcome: hit ? hit.outcome : 'NONE'
          };
        }),
        logs: p.logs.slice(0, 20)
      };
    })
    .sort((a, b) => b.attended - a.attended || b.noShows - a.noShows || a.name.localeCompare(b.name));

  const totalCheckins = historyCheckins.length;
  const totalLate = historyCheckins.filter((r) => r.is_late).length;
  const totalNoShows = historyExpected.filter((e) => e.roster_status === 'NO_SHOW').length;

  return {
    totalWeeks: sessionsDesc.length,
    totalCheckins,
    totalLate,
    totalNoShows,
    onTimeRate: totalCheckins ? Math.round(((totalCheckins - totalLate) / totalCheckins) * 100) : 100,
    recentWeeks,
    players
  };
}

export default async function handler(req, res) {
  if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' });

  try {
    const sql = getSql();
    const params = getQuery(req);
    const requestedId = params.get('sessionId');
    const adminView = params.get('admin') === '1';
    const isAdmin = isAdminRequest(req);
    const includeAdmin = adminView && isAdmin;
    const deviceHash = getExistingDeviceHash(req);

    const sessionRows = await sql`
      SELECT
        s.id,
        s.title,
        TO_CHAR(s.session_date, 'YYYY-MM-DD') AS session_date,
        TO_CHAR(s.kickoff_time, 'HH24:MI') AS kickoff_time,
        s.grace_minutes,
        s.timezone,
        s.status,
        s.qr_secret,
        s.rotate_seconds,
        s.token_version,
        s.short_code,
        s.short_code_enabled,
        s.cap_bens,
        s.cap_middle,
        s.cap_tennis,
        s.verified_at,
        COALESCE(ck.total_count, 0)::int AS total_count,
        COALESCE(ck.late_count, 0)::int AS late_count,
        COALESCE(ck.bens_count, 0)::int AS bens_count,
        COALESCE(ck.middle_count, 0)::int AS middle_count,
        COALESCE(ck.tennis_count, 0)::int AS tennis_count,
        COALESCE(ck.unassigned_count, 0)::int AS unassigned_count,
        COALESCE(er.expected_total, 0)::int AS expected_total,
        COALESCE(er.expected_verified, 0)::int AS expected_verified,
        COALESCE(er.expected_noshow, 0)::int AS expected_noshow,
        COALESCE(er.expected_pending, 0)::int AS expected_pending
      FROM sessions s
      LEFT JOIN (
        SELECT
          session_id,
          COUNT(*)::int AS total_count,
          COUNT(*) FILTER (WHERE is_late = TRUE)::int AS late_count,
          COUNT(*) FILTER (WHERE field_choice = 'BENS')::int AS bens_count,
          COUNT(*) FILTER (WHERE field_choice = 'MIDDLE')::int AS middle_count,
          COUNT(*) FILTER (WHERE field_choice = 'TENNIS')::int AS tennis_count,
          COUNT(*) FILTER (WHERE field_choice IS NULL)::int AS unassigned_count
        FROM checkins
        WHERE removed = FALSE
        GROUP BY session_id
      ) ck ON ck.session_id = s.id
      LEFT JOIN (
        SELECT
          session_id,
          COUNT(*)::int AS expected_total,
          COUNT(*) FILTER (WHERE roster_status = 'VERIFIED')::int AS expected_verified,
          COUNT(*) FILTER (WHERE roster_status = 'NO_SHOW')::int AS expected_noshow,
          COUNT(*) FILTER (WHERE roster_status = 'PENDING')::int AS expected_pending
        FROM expected_roster
        GROUP BY session_id
      ) er ON er.session_id = s.id
      ORDER BY s.session_date DESC, s.created_at DESC
      LIMIT 40
    `;

    const activeRow =
      (requestedId && sessionRows.find((r) => r.id === requestedId)) ||
      sessionRows.find((r) => r.status === 'OPEN') ||
      sessionRows[0] ||
      null;

    let knownPlayerName = null;
    if (deviceHash) {
      const [recent] = await sql`
        SELECT display_name
        FROM checkins
        WHERE device_hash = ${deviceHash} AND removed = FALSE
        ORDER BY checked_in_at DESC, id DESC
        LIMIT 1
      `;
      knownPlayerName = recent?.display_name || null;
    }

    let checkins = [];
    let myCheckin = null;
    let expectedRoster = [];

    if (activeRow) {
      const rows = await sql`
        SELECT
          c.id, c.display_name, c.name_norm, c.expected_id,
          c.field_choice, c.field_selected_at, c.is_late, c.minutes_late,
          c.source, c.device_hash, c.checked_in_at, c.note,
          er.sportual_name AS matched_sportual_name
        FROM checkins c
        LEFT JOIN expected_roster er ON er.id = c.expected_id
        WHERE c.session_id = ${activeRow.id} AND c.removed = FALSE
        ORDER BY c.checked_in_at DESC, c.id DESC
      `;

      if (includeAdmin) {
        const expRows = await sql`
          SELECT
            er.id, er.sportual_name, er.name_norm, er.roster_status,
            c.id AS checkin_id, c.display_name AS checkin_name,
            c.is_late, c.minutes_late, c.checked_in_at, c.field_choice
          FROM expected_roster er
          LEFT JOIN checkins c ON c.expected_id = er.id AND c.removed = FALSE
          WHERE er.session_id = ${activeRow.id}
          ORDER BY
            CASE er.roster_status
              WHEN 'PENDING' THEN 0
              WHEN 'NO_SHOW' THEN 1
              WHEN 'EXCUSED' THEN 2
              ELSE 3
            END,
            er.sportual_name ASC
        `;
        expectedRoster = expRows.map((e) => ({
          id: Number(e.id),
          sportualName: e.sportual_name,
          nameNorm: e.name_norm,
          status: e.roster_status,
          checkinId: e.checkin_id ? Number(e.checkin_id) : null,
          checkinName: e.checkin_name || null,
          isLate: Boolean(e.is_late),
          minutesLate: Number(e.minutes_late || 0),
          checkedInAt: e.checked_in_at || null,
          fieldLabel: e.field_choice ? fieldLabel(e.field_choice) : null
        }));
      }

      const unmatchedExpected = expectedRoster.filter((e) => !e.checkinId && e.status !== 'VERIFIED');

      checkins = rows.map((c) => {
        const isMe = Boolean(deviceHash && c.device_hash && c.device_hash === deviceHash);
        const playerItem = {
          id: Number(c.id),
          name: c.display_name,
          fieldChoice: c.field_choice,
          fieldLabel: fieldLabel(c.field_choice),
          isMe
        };
        if (isMe) {
          myCheckin = {
            ...playerItem,
            isLate: Boolean(c.is_late),
            minutesLate: Number(c.minutes_late || 0),
            checkedInAt: c.checked_in_at,
            fieldSelectedAt: c.field_selected_at
          };
        }
        if (includeAdmin) {
          const expectedId = c.expected_id ? Number(c.expected_id) : null;
          return {
            ...playerItem,
            expectedId,
            matchedSportualName: c.matched_sportual_name || null,
            suggestedMatch: expectedId ? null : suggestExpectedMatch(c.display_name, unmatchedExpected),
            isLate: Boolean(c.is_late),
            minutesLate: Number(c.minutes_late || 0),
            checkedInAt: c.checked_in_at,
            fieldSelectedAt: c.field_selected_at,
            source: c.source,
            note: c.note
          };
        }
        return playerItem;
      });
    }

    const payload = {
      serverTime: new Date().toISOString(),
      isAdmin: includeAdmin,
      knownPlayerName,
      myCheckin,
      activeSession: activeRow ? publicSession(activeRow, includeAdmin) : null,
      checkins
    };

    if (includeAdmin) {
      const historyCheckins = await sql`
        SELECT
          c.session_id,
          c.name_norm,
          c.display_name,
          c.field_choice,
          c.is_late,
          c.minutes_late,
          c.checked_in_at,
          TO_CHAR(s.session_date, 'YYYY-MM-DD') AS session_date,
          s.title,
          s.timezone
        FROM checkins c
        INNER JOIN sessions s ON s.id = c.session_id
        WHERE c.removed = FALSE
        ORDER BY s.session_date DESC, c.checked_in_at DESC
      `;

      const historyExpected = await sql`
        SELECT
          er.session_id,
          er.name_norm,
          er.sportual_name,
          er.roster_status,
          TO_CHAR(s.session_date, 'YYYY-MM-DD') AS session_date,
          s.title,
          s.timezone
        FROM expected_roster er
        INNER JOIN sessions s ON s.id = er.session_id
        WHERE er.roster_status IN ('NO_SHOW', 'EXCUSED')
        ORDER BY s.session_date DESC, er.sportual_name ASC
      `;

      payload.sessions = sessionRows.map((r) => publicSession(r, true));
      payload.expectedRoster = expectedRoster;
      payload.stats = buildAdminStats(
        sessionRows.map((r) => ({ id: r.id, session_date: r.session_date })),
        historyCheckins,
        historyExpected
      );

      if (activeRow) {
        payload.qr = getCurrentQrPayload(activeRow);
        payload.shortCode = activeRow.short_code;
      }
    }

    return json(res, 200, payload);
  } catch (err) {
    console.error('state error:', err);
    return json(res, 500, { error: 'Failed to load attendance state.' });
  }
}
