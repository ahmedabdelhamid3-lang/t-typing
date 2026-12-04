# talabat Chat Typing Simulator

Static front end (GitHub Pages) + one Supabase Edge Function (`app-api`) + Postgres. The browser never talks to the
database: every read and write goes through the function, which uses the `service_role` key (stored only as a function
secret) and keeps RLS enabled with grants to `service_role` only.

```
index.html  styles.css  app.js  i18n.js  textutil.js  scenarios.js  config.js     <- GitHub Pages
supabase/functions/app-api/
  index.ts              HTTP handler, auth, rate limits, staff/room/scenario actions
  engine.ts             scenario-session state machine (start / turn / complete / expire)
  logic.ts              pure helpers: text normalisation, edit-distance accuracy, decision table, anomaly rules
  builtin_scenarios.ts  GENERATED from scenarios.js (node scripts/gen-scenarios.mjs)
supabase-00-base-schema.sql  supabase-edge-api-migration.sql  supabase-role-time-migration.sql
supabase-03-hardening.sql    supabase-05-platform-upgrade.sql
supabase-04-null-plaintext-national-ids.sql  supabase-07-role-levels.sql
tests/                  state-machine and parity tests (Node 22.18+ / 24, or Deno)
```

`config.js` holds only the project URL and the **publishable** key. Never put a `service_role` key in any client file.

## How scoring and verification work

* The **server is authoritative.** Each turn receives a server-timed window; an expired turn is stored as a zero-accuracy
  skip and the trainee advances to the next message. The session closes after all turns or the overall four-turn limit.
  Submitted text is scored against the target the server looks up itself (built-in module or `custom_scenarios`).
* Batch rooms are persistent. Trainers, Admins, and Site Managers can set a room timer and configure today's scenario,
  language, per-turn timer, and instructions. Daily settings are date-keyed; each session/result stores a snapshot so
  historical results retain the rules used when the test ran.
* Accuracy = `1 - editDistance / max(len)` after normalising (NFC, whitespace, alef/yeh/teh-marbuta variants, tatweel,
  tashkeel, Arabic-Indic digits). **There is no WPM anywhere.** Score = accuracy; a perfect run is 100.
* Result is written once by the server after the final turn, when the overall deadline expires, or when a session is
  closed as anomalous/abandoned. Per-turn timeouts remain part of the test; timeout count, accuracy, errors, and progress
  are persisted. A failed client "complete" call cannot lose it. Expired sessions are swept on bootstrap and next start.
* `results_log.verification_status`: `verified`, `flagged` (anomaly flags, reason saved), `expired` (genuine timeout,
  partial score = accuracy x turns/4), `anomalous` (score 0), `abandoned` (score 0), `unknown` (legacy rows).
  Daily score averages verified, flagged, expired and legacy rows; anomalous/abandoned are listed but not counted.
* Flags: a turn of 15+ characters typed faster than 60 ms/char, three or more turns with timing within 100 ms of each
  other, 100% accuracy sustained above 12 chars/second, and large single-input jumps reported by the browser.
* Client paste/drop/selection blocking is a deterrent only, not a security control.

## Setup

### 1. SQL (Supabase Dashboard > SQL Editor), in this order

1. `supabase-00-base-schema.sql`   (no-op on the existing project; builds a fresh one)
2. `supabase-edge-api-migration.sql`
3. `supabase-role-time-migration.sql`
4. `supabase-03-hardening.sql`
5. `supabase-05-platform-upgrade.sql`
6. `supabase-06-staff-auth.sql`   (staff status/site/scope/title/login mode, lower-cased e-mails, private `staff_credentials`)
7. `supabase-07-role-levels.sql` (Co-admin/HR roles and isolated interview room type; run before deploying the updated function)

All are idempotent and wrapped in a transaction. The platform upgrade keeps RLS enabled, grants the new table/function
to `service_role` only, preserves anonymized score rows when a trainee is deleted, and leaves assigned rooms intact when a staff member
is deleted (those rooms/trainees become unassigned). **Run `supabase-04-null-plaintext-national-ids.sql` last**, only after
the National ID hashing step below.

### 2. Edge Function secrets

| Secret | Purpose |
| --- | --- |
| `APP_SESSION_SECRET` | 32+ chars. Signs session tokens and rate-limit buckets. Rotating it signs everyone out. |
| `NATIONAL_ID_PEPPER` | 32+ chars. HMAC key for National ID hashes. **Set once and back it up: changing it makes every stored hash unmatchable.** |
| `ADMIN_STAFF_CODE` | Login code of the main (system) admin. Only this account manages Admin accounts. |
| `APP_ORIGIN` | Allowed browser origin, e.g. `https://ahmedabdelhamid3-lang.github.io` (no path). |
| `GOOGLE_CLIENT_ID` | Optional. OAuth client ID for Google Workspace sign-in. Also set `window.GOOGLE_CLIENT_ID` in `config.js` (public value) to show the button. |
| `GOOGLE_HOSTED_DOMAIN` | Optional but recommended with the above, e.g. `talabat.com`. Tokens from other domains are rejected. |
| `RESEND_API_KEY`, `MAIL_FROM` | Optional. Send reset codes and temporary passwords by e-mail through Resend. Without them nothing is e-mailed; admins hand over temporary passwords themselves and reset codes cannot be delivered. |

`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are provided by Supabase automatically. The function refuses to start
without the secrets above.

### 3. Deploy `app-api`

```powershell
supabase login
supabase link --project-ref opkngksoguwkliwtmztt
supabase secrets set APP_SESSION_SECRET="<random>" NATIONAL_ID_PEPPER="<random>" ADMIN_STAFF_CODE="<code>" APP_ORIGIN="https://ahmedabdelhamid3-lang.github.io"
supabase functions deploy app-api --project-ref opkngksoguwkliwtmztt --no-verify-jwt
```

Generate each random value with `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`.
(`supabase/config.toml` already sets `verify_jwt = false`; the app authenticates with its own signed session token.)

### 4. Publish GitHub Pages

Repo > Settings > Pages > Deploy from branch `main`, folder `/ (root)`. Pages serves `index.html` and the files next to
it. After changing `scenarios.js`, run `node scripts/gen-scenarios.mjs` and deploy the function again so the server copy
matches (a test fails if they drift).

### 5. Verify the main admin and provision staff

Open the main URL, expand **Staff sign in > Main admin code** and enter `ADMIN_STAFF_CODE`. In Staff Management create each user
with e-mail, role, **site**, title and sign-in methods. The temporary password is shown once to the creating admin (and e-mailed
when mail is configured). **Existing staff rows have no credentials after migration 06:** use **Temporary password** on each
row (or let them use Google Workspace) before they can sign in; Site Managers also need a **site** assigned or they can manage nobody.

## Staff authentication and authorisation

`supabase/functions/app-api/auth.ts` holds every rule as pure functions (shared by the function and the tests); `index.ts` only
does storage, HTTP, rate limiting and mail.

* **Profile** (`staff`): lower-cased unique e-mail, `status` ('Active' required to authenticate; kept in step with `active` by a trigger),
  `role`, `department`, `site`, `scope` ('site' or 'all'), `title`, `login_mode` (`workspace` | `password` | `both`, default `both`).
* **Credentials** (`staff_credentials`, service_role only, never selected into any response): PBKDF2-SHA256 hash, `must_change`,
  `initial_consumed`, `credential_version`, keyed hash of the reset code, its expiry and attempt counter. Profile updates are
  whitelisted (`sanitizeProfileUpdate`) and live in another table, so editing a profile or changing the e-mail never touches them.
* **Sign-in**: Google Workspace (server verifies Google's ID token: audience, issuer, expiry, verified e-mail, hosted domain), e-mail +
  password, or the main admin code. A method the account's `login_mode` does not allow is refused. Failures are generic and rate-limited per IP and per e-mail.
* **Temporary password**: issued by an admin, shown once, works for one sign-in only. That sign-in yields a 15-minute session that can
  only call `change-password`. The password is marked consumed before the session exists, so it cannot be replayed; the new password must differ.
* **Reset**: `request-password-reset` always answers the same message; the one-time code is stored only as a keyed hash, expires after
  30 minutes, is consumed on success, on expiry and after 5 wrong guesses, and a newer code replaces the older one. A weak new password does not consume it.
* **Sessions**: HMAC-signed with `APP_SESSION_SECRET`, 8 hours, and re-checked on every request against the live staff row (must be Active)
  and `credential_version` (a password change or reset ends older sessions).
* **Authorisation** (`canManageUser`): the main admin manages everyone; Co-admins manage non-admin roles but cannot manage admin accounts or permanently delete records; Site Managers manage Trainers of their own site only.
* **Reset links**: the client reads `?reset=` only through `TextUtil.safeResetCode` (letters and digits only), assigns it with `.value`, and removes it
  from the address bar. Nothing from the query string is placed into inline script or `innerHTML`; the app has no server-side templates.

The root URL opens the trainee sign-in directly; staff access is secondary. A `?room=RM-...` invite opens the trainee
join flow for that persistent batch room. Users Management supports single entry and validated `.xlsx` / `.csv` preview
and bulk import. Deleting a trainee preserves anonymized historical result rows; deleting staff unassigns their rooms and
trainees instead of deleting the rooms.

### 6. Set up daily batch tests

From **Rooms**, edit a room to set its base per-turn timer and today's scenario, language, timer, and instructions.
The daily test is enforced server-side for that date. Leave today's scenario blank to keep the room on the normal
scenario-selection flow.

### 7. Hash legacy National IDs, then null the plaintext

Trainers who sign in are upgraded automatically, but do the rest in one go: as the main admin open
**Staff Management > Hash legacy National IDs**. When it reports success, run
`supabase-04-null-plaintext-national-ids.sql` (it refuses to run if any trainee still lacks a hash).

## Roles

* **Admin** (`ADMIN_STAFF_CODE` holder): full access, including admin accounts, security maintenance, and permanent deletion.
* **Co-admin**: broad app and all-site training data access; can manage other non-admin staff but cannot manage Admin/Co-admin accounts or permanently delete records.
* **Site Manager** (legacy role): retains its existing all-site dashboard and trainer-management access.
* **Trainer**: creates training rooms and sees their own rooms, trainees, and results; can configure their rooms and manage their team. No staff management or scenario-bank access.
* **HR**: can create interview room references only. Interview rooms are excluded from training room lookups, trainees, and result views; interviewees do not sign in or track progress in this app.
* **Trainee**: can see their own daily score and history.
  Trainers and trainees have no Test View and the server rejects staff on every session action.
* **Deactivate** = cannot sign in. **Restrict** = trainees can sign in and read results but cannot start sessions;
  restricted staff are read-only.

## Tests and checks

```powershell
npm test            # node --test "tests/*.test.*"  (needs Node 22.18+ for TypeScript type stripping)
npm run check       # node --check on the browser scripts
deno check supabase/functions/app-api/index.ts   # if Deno is installed
```

## Release checklist

1. Supabase SQL Editor: run `supabase-07-role-levels.sql` after migration 06; confirm it completes before deploying the updated function.
2. Deploy `supabase/functions/app-api` to project `opkngksoguwkliwtmztt`; keep `SUPABASE_SERVICE_ROLE_KEY` and all
   secrets out of `config.js`.
3. Publish the root frontend files (`index.html`, `styles.css`, `app.js`, and supporting scripts) from GitHub branch
   `main` at `/ (root)`.
4. QA: verify each role's tabs and API permissions, that HR-created interview room codes are rejected by trainee room lookup,
   and that interview rooms never appear in training bootstrap results. Then try single/bulk staff creation, a room invite,
   configured daily rules, a timed-out turn followed by successful later turns, deletion/history retention, Arabic typing,
   and restricted-account behavior.
