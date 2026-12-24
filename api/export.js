import { getSql, json, fieldLabel, formatLocalTime } from '../lib/db.js';
import { isAdminRequest } from '../lib/auth.js';

function csvCell(value) {
  let str = String(value ?? '');
  if (/^[=+\-@\t\r]/.test(str)) str = `'${str}`;
  return `"${str.replace(/"/g, '""')}"`;
}

export default async function handler(req, res) {
  if (req.method !== 'GET') return json(res, 405, { error: 'Method not allowed' });
  if (!isAdminRequest(req)) return json(res, 401, { error: 'Admin login required.' });

  try {
    const sql = getSql();

    const checkinRows = await sql`
      SELECT
        TO_CHAR(s.session_date, 'YYYY-MM-DD') AS session_date,
        s.title,
        TO_CHAR(s.kickoff_time, 'HH24:MI') AS kickoff_time,
        s.timezone,
        c.display_name,
        er.sportual_name,
        c.field_choice,
        c.is_late,
        c.minutes_late,
        c.source,
        c.checked_in_at,
        c.note
      FROM checkins c
      INNER JOIN sessions s ON s.id = c.session_id
      LEFT JOIN expected_roster er ON er.id = c.expected_id
      WHERE c.removed = FALSE
      ORDER BY s.session_date DESC, c.checked_in_at ASC
    `;

    const missingRows = await sql`
      SELECT
        TO_CHAR(s.session_date, 'YYYY-MM-DD') AS session_date,
        s.title,
        TO_CHAR(s.kickoff_time, 'HH24:MI') AS kickoff_time,
        s.timezone,
        er.sportual_name,
        er.roster_status
      FROM expected_roster er
      INNER JOIN sessions s ON s.id = er.session_id
      WHERE er.roster_status IN ('NO_SHOW', 'EXCUSED')
      ORDER BY s.session_date DESC, er.sportual_name ASC
    `;

    const headers = [
      'Date',
      'Session',
      'Kickoff',
      'Player',
      'Sportual Match',
      'Outcome',
      'Minutes Late',
      'Field',
      'Check-In Time (Local)',
      'Check-In Time (UTC)',
      'Method',
      'Note'
    ];

    const allRows = [
      ...checkinRows.map((r) => [
        r.session_date,
        r.title,
        r.kickoff_time,
        r.display_name,
        r.sportual_name ? 'YES' : 'WALK-IN',
        r.is_late ? 'LATE' : 'ON TIME',
        r.minutes_late,
        fieldLabel(r.field_choice),
        formatLocalTime(r.checked_in_at, r.timezone),
        new Date(r.checked_in_at).toISOString(),
        r.source,
        r.note
      ]),
      ...missingRows.map((m) => [
        m.session_date,
        m.title,
        m.kickoff_time,
        m.sportual_name,
        'YES',
        m.roster_status,
        0,
        '-',
        '',
        '',
        'ROSTER_VERIFY',
        ''
      ])
    ].sort((a, b) => b[0].localeCompare(a[0]) || a[3].localeCompare(b[3]));

    const lines = [
      headers.map(csvCell).join(','),
      ...allRows.map((row) => row.map(csvCell).join(','))
    ];

    res.statusCode = 200;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="sportual-attendance.csv"');
    res.setHeader('Cache-Control', 'no-store');
    res.end(lines.join('\r\n'));
  } catch (err) {
    console.error('export error:', err);
    return json(res, 500, { error: 'Failed to export CSV.' });
  }
}
