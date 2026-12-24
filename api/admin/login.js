import { json, readBody } from '../../lib/db.js';
import { verifyOrganizerPin, issueAdminCookie, clearAdminCookie } from '../../lib/auth.js';

export default async function handler(req, res) {
  if (req.method === 'POST') {
    try {
      const body = await readBody(req);
      const pin = typeof body.pin === 'string' ? body.pin : '';
      if (!verifyOrganizerPin(pin)) {
        await new Promise((r) => setTimeout(r, 400));
        return json(res, 401, { error: 'Invalid admin passcode.' });
      }
      issueAdminCookie(req, res);
      return json(res, 200, { ok: true });
    } catch (err) {
      console.error('admin login error:', err);
      return json(res, 500, { error: err.message || 'Login failed.' });
    }
  }

  if (req.method === 'DELETE') {
    clearAdminCookie(req, res);
    return json(res, 200, { ok: true });
  }

  return json(res, 405, { error: 'Method not allowed' });
}
