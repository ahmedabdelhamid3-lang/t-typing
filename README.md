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
supabase-03-hardening.sql    supabase-04-null-plaintext-national-ids.sql
tests/                  state-machine and parity tests (Node 22.18+ / 24, or Deno)
```

`config.js` holds only the project URL and the **publishable** key. Never put a `service_role` key in any client file.

## How scoring and verification work

* The **server is authoritative.** `start-scenario-session` fixes `started_at` / `expires_at`; each
  `submit-scenario-turn` sends the typed text, which the server stores with its own timestamp and scores against the
  target it looks up itself (built-in module or `custom_scenarios`). The client's accuracy, errors, duration and timer
  values are never trusted or even read.
* Accuracy = `1 - editDistance / max(len)` after normalising (NFC, whitespace, alef/yeh/teh-marbuta variants, tatweel,
  tashkeel, Arabic-Indic digits). **There is no WPM anywhere.** Score = accuracy; a perfect run is 100.
* Result is written once, by the server, when turn 4 is accepted, when the timer expires, or when the session is closed
  as anomalous/abandoned. A failed client "complete" call cannot lose it. Expired sessions are also swept on every
  bootstrap and on the next start.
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

All are idempotent and wrapped in a transaction. **Run `supabase-04-null-plaintext-national-ids.sql` last**, only after
step 6 below.

### 2. Edge Function secrets

| Secret | Purpose |
| --- | --- |
| `APP_SESSION_SECRET` | 32+ chars. Signs session tokens and rate-limit buckets. Rotating it signs everyone out. |
| `NATIONAL_ID_PEPPER` | 32+ chars. HMAC key for National ID hashes. **Set once and back it up: changing it makes every stored hash unmatchable.** |
| `ADMIN_STAFF_CODE` | Login code of the main (system) admin. Only this account manages Admin accounts. |
| `APP_ORIGIN` | Allowed browser origin, e.g. `https://ahmedabdelhamid3-lang.github.io` (no path). |

`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are provided by Supabase automatically. The function refuses to start
without the secrets above.

### 3. Deploy

```powershell
supabase login
supabase link --project-ref opkngksoguwkliwtmztt
supabase secrets set APP_SESSION_SECRET="<random>" NATIONAL_ID_PEPPER="<random>" ADMIN_STAFF_CODE="<code>" APP_ORIGIN="https://ahmedabdelhamid3-lang.github.io"
supabase functions deploy app-api --project-ref opkngksoguwkliwtmztt --no-verify-jwt
```

Generate each random value with `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`.
(`supabase/config.toml` already sets `verify_jwt = false`; the app authenticates with its own signed session token.)

### 4. GitHub Pages

Repo > Settings > Pages > Deploy from branch `main`, folder `/ (root)`. Pages serves `index.html` and the files next to
it. After changing `scenarios.js`, run `node scripts/gen-scenarios.mjs` and deploy the function again so the server copy
matches (a test fails if they drift).

### 5. Sign in once as the main admin

Use `ADMIN_STAFF_CODE` on the Trainer / Admin tab and create trainers/site managers and rooms.

### 6. Hash legacy National IDs, then null the plaintext

Trainers who sign in are upgraded automatically, but do the rest in one go: as the main admin open
**Staff Management > Hash legacy National IDs**. When it reports success, run
`supabase-04-null-plaintext-national-ids.sql` (it refuses to run if any trainee still lacks a hash).

## Roles

* **Main admin** (`ADMIN_STAFF_CODE` holder): manages everyone.
* **Admin** (DB account): manages Site Managers and Trainers, not other Admins.
* **Site Manager**: manages Trainers. Both see all rooms, trainees, results, and the client-only **Test View (QA)** tab.
* **Trainer**: own rooms and trainees only; may edit contacts and deactivate/restrict trainees in their rooms.
  Trainers and trainees have no Test View and the server rejects staff on every session action.
* **Deactivate** = cannot sign in. **Restrict** = trainees can sign in and read results but cannot start sessions;
  restricted staff are read-only.

## Tests and checks

```powershell
npm test            # node --test "tests/*.test.*"  (needs Node 22.18+ for TypeScript type stripping)
npm run check       # node --check on the browser scripts
deno check supabase/functions/app-api/index.ts   # if Deno is installed
```

## Manual QA checklist (live site)

See the end of the delivery notes; keep it with the release: sign in as each role, run a full 4-turn test, let one
time out, refresh mid-test, try paste in the typing box, check feed/scoreboard status and reason columns, toggle
Arabic, check CSV opens without formulas executing, and confirm a restricted trainee cannot start.
