# Sportual Attendance (v2 — Vercel + Neon Free Tier)

Phone-first weekly pickup soccer QR attendance web app / PWA with hidden admin verification & automatic no-show tracking.

## Player View (`/`)
- Only shows **Check-In** and **Fields** (who is playing on Ben's Field, Middle Field, and Near Tennis Court Field).
- Zero admin tabs, zero passcodes, and zero player stats exposed to regular players.
- Week 1: Player scans the weekly QR, enters their Sportual name once, sees immediate **On Time** or **You're Late (+Xm)** confirmation, and picks a field.
- Week 2+: Scanning the new QR loads their saved name into a **1-tap Confirm** button with a **Different person?** switch option (strictly capped at 1 check-in per phone per week).

## Hidden Admin Panel (`/admin`)
- Bookmark `https://your-site.vercel.app/admin` (passcode checked strictly against Vercel's `ORGANIZER_PIN` env var).
- **Live & QR:** Free 30s auto-rotating weekly QR, Full-Screen Kiosk, PNG download, per-field No Cap / numeric caps, 5s live arrival feed, manual add/edit/remove overrides.
- **Verify:** Paste Sportual sign-up names (e.g., extracted from screenshots via AI) before or after the game -> exact matches auto-verify -> 1-tap smart linking for first-name check-ins -> 1-tap **Mark Remaining Pending as NO-SHOW & Save DB**.
- **Stats:** Multi-week database for all players showing attended games, on-time/late counts, avg minutes late, no-shows, 6-week visual dots, expandable weekly logs, WhatsApp copy, and CSV export.

## Deploy in 5 Steps ($0/month)
1. Push the contents of `sportual-attendance/` to a new GitHub repo.
2. Import the repo into **Vercel** -> **Deploy**.
3. Connect **Neon Postgres (Free)** in Vercel **Storage** (injects `DATABASE_URL`).
4. Open Neon **SQL Editor** -> paste and run `schema.sql`.
5. In Vercel **Settings -> Environment Variables** (no `NEXT_PUBLIC_` prefix), add `ORGANIZER_PIN` and `SESSION_SECRET` (64-char hex), then **Redeploy**.
