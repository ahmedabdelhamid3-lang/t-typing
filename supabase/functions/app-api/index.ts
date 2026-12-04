import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import { BUILTIN_SCENARIOS } from "./builtin_scenarios.ts";
import {
  ApiError, completeSession, fail, finalizeSession, startSession, submitTurn, sweepExpired
} from "./engine.ts";
import type { Deps, ResultRow, Scenario, SessionRow, SessionStore, TraineeInfo, TurnRow } from "./engine.ts";
import { cairoDate, dailySummary, secureRoomSuffix } from "./logic.ts";
import {
  FORCED_CHANGE_SESSION_SECONDS, actionAllowedForSession, afterFailedReset, canCreateRoomType, canManageUser,
  canPermanentlyDelete, changePassword, consumeResetCode, emptyCredentials, isActiveStaff, isElevatedRole,
  issueInitialPassword, issueResetCode, loginMethodAllowed, normalizeEmail, normalizeLoginMode, passwordLogin,
  sanitizeProfileUpdate, sessionStillValid, signToken, verifyToken, STAFF_ROLES, workspaceEmailFromTokenInfo
} from "./auth.ts";
import type { Actor, Credentials } from "./auth.ts";

const supabaseUrl = Deno.env.get("SUPABASE_URL");
const googleClientId = Deno.env.get("GOOGLE_CLIENT_ID") || "";
const googleHostedDomain = (Deno.env.get("GOOGLE_HOSTED_DOMAIN") || "").toLowerCase();
const resendApiKey = Deno.env.get("RESEND_API_KEY") || "";
const mailFrom = Deno.env.get("MAIL_FROM") || "";
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const sessionSecret = Deno.env.get("APP_SESSION_SECRET");
const nationalIdPepper = Deno.env.get("NATIONAL_ID_PEPPER");
const adminStaffCode = Deno.env.get("ADMIN_STAFF_CODE");
const appOrigin = Deno.env.get("APP_ORIGIN") || "https://ahmedabdelhamid3-lang.github.io";
const sessionLifetimeSeconds = 8 * 60 * 60;

if (!supabaseUrl || !serviceRoleKey || !sessionSecret || sessionSecret.length < 32 ||
    !nationalIdPepper || nationalIdPepper.length < 32) {
  throw new Error("Missing SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, or 32+ character APP_SESSION_SECRET / NATIONAL_ID_PEPPER.");
}

const adminDb = createClient(supabaseUrl, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false }
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEPARTMENTS = ["Customer Care", "Universal"];

function response(request: Request, body: unknown, status = 200): Response {
  const origin = request.headers.get("origin") || "";
  const headers = new Headers({
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "Vary": "Origin"
  });
  if (isAllowedOrigin(origin)) headers.set("Access-Control-Allow-Origin", origin);
  headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  headers.set("Access-Control-Allow-Headers", "authorization, apikey, content-type, x-app-session");
  return new Response(JSON.stringify(body), { status, headers });
}

function isAllowedOrigin(origin: string): boolean {
  return !origin || origin === appOrigin ||
    origin === "http://localhost:5500" ||
    origin === "http://127.0.0.1:5500" ||
    origin === "http://localhost:8000" ||
    origin === "http://127.0.0.1:8000";
}

async function checked<T>(
  request: PromiseLike<{ data: T; error: { message: string; code?: string } | null }>
): Promise<T> {
  const { data, error } = await request;
  if (error) {
    console.error("app-api database operation failed", error.code || "unknown", error.message);
    if (error.code === "23505") {
      fail(409, /user number/i.test(error.message)
        ? "That user number is already assigned to someone else."
        : "That value is already in use. Choose a different one.");
    }
    if (error.code === "23503") fail(409, "This account is still referenced by another record and cannot be deleted yet.");
    if (error.code === "P0002") fail(404, "Record not found.");
    if (error.code === "22023") fail(400, error.message);
    fail(500, "Database operation failed. Check the Edge Function logs.");
  }
  return data;
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function fromBase64Url(value: string): Uint8Array {
  const base64 = value.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(base64 + "=".repeat((4 - base64.length % 4) % 4));
  return Uint8Array.from(binary, character => character.charCodeAt(0));
}

async function hmacKeyFor(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]
  );
}

const hmacKey = () => hmacKeyFor(sessionSecret!);

async function hmacBase64Url(secret: string, value: string): Promise<string> {
  const bytes = await crypto.subtle.sign("HMAC", await hmacKeyFor(secret), new TextEncoder().encode(value));
  return base64Url(new Uint8Array(bytes));
}

/** Peppered HMAC of the National ID. Only this hash is stored or compared. */
async function nationalIdHash(nationalId: string): Promise<string> {
  return await hmacBase64Url(nationalIdPepper!, `national-id|${nationalId}`);
}

async function signSession(claims: Record<string, unknown>, ttlSeconds = sessionLifetimeSeconds): Promise<string> {
  return await signToken(sessionSecret!, claims, Date.now(), ttlSeconds);
}

async function readSession(request: Request): Promise<Record<string, unknown>> {
  const claims = await verifyToken(sessionSecret!, request.headers.get("x-app-session") || "", Date.now());
  if (!claims) fail(401, "Session expired. Please sign in again.");
  if (claims.type !== "trainee" && claims.type !== "staff") fail(401, "Invalid session.");
  return claims;
}

// ---------------------------------------------------------------- rate limiting
function clientAddress(request: Request): string {
  return request.headers.get("cf-connecting-ip") ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
}

async function bucketHash(...parts: string[]): Promise<string> {
  return await hmacBase64Url(sessionSecret!, parts.join("|"));
}

async function rpcOrNull(name: string, args: Record<string, unknown>): Promise<unknown> {
  try {
    const { data, error } = await adminDb.rpc(name, args);
    if (error) {
      console.error(`app-api rate-limit RPC ${name} unavailable`, error.code || "unknown", error.message);
      return null; // fail open: a missing function must not lock everyone out
    }
    return data;
  } catch (error) {
    console.error(`app-api rate-limit RPC ${name} failed`, error instanceof Error ? error.message : String(error));
    return null;
  }
}

const TOO_MANY = "Too many failed attempts. Wait 10 minutes and try again.";

/** Throws 429 when any bucket already holds `max` failures inside the window. Does not count the request. */
async function limitPeek(buckets: { hash: string; max: number }[]) {
  for (const bucket of buckets) {
    const allowed = await rpcOrNull("app_rate_limit_peek", {
      p_bucket_hash: bucket.hash, p_window_seconds: 600, p_max_failures: bucket.max
    });
    if (allowed === false) fail(429, TOO_MANY);
  }
}

async function limitFail(hashes: string[]) {
  for (const hash of hashes) await rpcOrNull("app_rate_limit_fail", { p_bucket_hash: hash, p_window_seconds: 600 });
}

async function limitReset(hash: string) {
  await rpcOrNull("app_rate_limit_reset", { p_bucket_hash: hash });
}

/** Counts every request (used for unauthenticated read endpoints such as room-info). */
async function limitEveryRequest(request: Request, action: string, max: number) {
  const hash = await bucketHash(action, clientAddress(request));
  const allowed = await rpcOrNull("consume_app_login_attempt", {
    p_bucket_hash: hash, p_window_seconds: 600, p_max_attempts: max
  });
  if (allowed === false) fail(429, "Too many requests. Wait a few minutes and try again.");
}

// ---------------------------------------------------------------- validation helpers
function text(value: unknown, name: string, maxLength: number): string {
  if (typeof value !== "string") fail(400, `${name} is required.`);
  const result = value.trim();
  if (!result || result.length > maxLength) fail(400, `${name} is invalid.`);
  return result;
}

function optionalText(value: unknown, maxLength: number): string {
  return typeof value === "string" ? value.trim().slice(0, maxLength) : "";
}

function finiteNumber(value: unknown, name: string, min: number, max: number): number {
  const result = Number(value);
  if (!Number.isFinite(result) || result < min || result > max) fail(400, `${name} is invalid.`);
  return result;
}

function emailValue(value: unknown, name: string, required = false): string {
  const email = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!email && !required) return "";
  if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    fail(400, `${name} must be a valid email address.`);
  }
  return email;
}

/** Site names are plain labels; no wildcard characters so they are safe in case-insensitive comparisons. */
function siteValue(value: unknown): string {
  const site = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
  if (!site) return "";
  if (site.length > 60 || !/^[\p{L}\p{N} .\-]+$/u.test(site)) fail(400, "Site may contain letters, numbers, spaces, dots and dashes only.");
  return site;
}

function phoneValue(value: unknown): string {
  const phone = text(value, "Phone Number", 32).replace(/[\s().-]/g, "");
  if (!/^\+?\d{7,15}$/.test(phone)) fail(400, "Enter a valid phone number (7 to 15 digits).");
  return phone;
}

const traineeFields = "trainee_id,user_number,full_name,room_code,team_name,department,trainer_id,trainer_name,work_email,phone_number,talabat_email,last_talabat_reminder_at,active,access_restricted,joined_at";
const resultFields = "id,trainee_id,session_date,created_at,full_name,room_code,team_name,department,trainer_id,scenario_id,accuracy,score,typing_errors,duration_seconds,timer_minutes,scenario_session_id,completed_turns,timed_out_turns,test_language,room_test_date,rules_snapshot,verification_status,anomalous_reason";
const roomFields = "room_code,team_name,department,trainer_id,trainer_name,timer_seconds,active,room_type,created_at";
const scenarioFields = "id,dept,channel,lang,driver,partner,greeting,turns,created_at";
const sessionFields = "*";

// ---------------------------------------------------------------- accounts
async function traineeById(db: SupabaseClient, traineeId: string) {
  const row = await checked<any>(db.from("trainees").select(traineeFields).eq("trainee_id", traineeId).maybeSingle());
  if (!row || !row.active) fail(401, "Trainee profile is inactive or no longer exists.");
  return row; // restricted trainees may sign in and read results; start-scenario-session refuses them
}

// Profile columns only. Credential data lives in staff_credentials and is never selected here.
const STAFF_PROFILE = "staff_id,user_number,name,role,department,site,scope,title,login_mode,login_email,status,active,access_restricted";

async function staffById(db: SupabaseClient, staffId: string) {
  const row = await checked<any>(db.from("staff").select(STAFF_PROFILE).eq("staff_id", staffId).maybeSingle());
  if (!row || !isActiveStaff(row) || !(STAFF_ROLES as readonly string[]).includes(row.role)) {
    fail(401, "Staff account is inactive or no longer exists.");
  }
  return row; // restricted staff are read-only (see handleAction)
}

const CREDENTIAL_FIELDS = "password_hash,must_change,initial_consumed,credential_version,reset_hash,reset_expires_at,reset_attempts";

async function loadCredentials(db: SupabaseClient, staffId: string): Promise<Credentials | null> {
  return await checked<Credentials | null>(db.from("staff_credentials").select(CREDENTIAL_FIELDS)
    .eq("staff_id", staffId).maybeSingle());
}

async function saveCredentials(db: SupabaseClient, staffId: string, creds: Credentials, passwordChanged = false) {
  const row: Record<string, unknown> = { staff_id: staffId, ...creds, updated_at: new Date().toISOString() };
  if (passwordChanged) row.password_changed_at = new Date().toISOString();
  await checked(db.from("staff_credentials").upsert(row, { onConflict: "staff_id" }));
}

// The seeded System Admin account (STF_01) is the main admin whichever way it signs in (admin code, password or Workspace).
// It still must be an Active role=admin row, so demoting or deactivating it removes the privilege.
const MAIN_ADMIN_STAFF_ID = "STF_01";
function isDesignatedMainAdmin(staff: any): boolean {
  return staff?.staff_id === MAIN_ADMIN_STAFF_ID && staff?.role === "admin" && staff?.active !== false;
}

function actorOf(user: any, systemAdmin: boolean): Actor {
  return { staff_id: String(user.staff_id), role: String(user.role), site: user.site ?? null, system_admin: systemAdmin };
}

function randomBytes(length: number): number[] {
  return [...crypto.getRandomValues(new Uint8Array(length))];
}

/** Sends mail through Resend when configured. Returns false (and logs nothing sensitive) when it is not. */
async function sendMail(to: string, subject: string, textBody: string): Promise<boolean> {
  if (!resendApiKey || !mailFrom) return false;
  try {
    const result = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { "Authorization": `Bearer ${resendApiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: mailFrom, to: [to], subject, text: textBody })
    });
    if (!result.ok) console.error("app-api mail send failed", result.status);
    return result.ok;
  } catch (error) {
    console.error("app-api mail send failed", error instanceof Error ? error.message : String(error));
    return false;
  }
}

// ---------------------------------------------------------------- session store backed by Supabase
function makeStore(db: SupabaseClient): SessionStore {
  return {
    async getSession(sessionId, traineeId) {
      if (!UUID.test(sessionId)) return null;
      return await checked<SessionRow | null>(db.from("scenario_sessions").select(sessionFields)
        .eq("session_id", sessionId).eq("trainee_id", traineeId).maybeSingle());
    },
    async listOpenSessions(traineeId) {
      return await checked<SessionRow[]>(db.from("scenario_sessions").select(sessionFields)
        .eq("trainee_id", traineeId).in("status", ["created", "active"]));
    },
    async listExpiredOpenSessions(nowIso, traineeId, limit = 50) {
      let query = db.from("scenario_sessions").select(sessionFields)
        .in("status", ["created", "active"]).lte("expires_at", nowIso).limit(limit);
      if (traineeId) query = query.eq("trainee_id", traineeId);
      return await checked<SessionRow[]>(query);
    },
    async insertSession(row) {
      const { data, error } = await db.from("scenario_sessions").insert(row).select(sessionFields).single();
      if (error) {
        if (error.code === "23505") fail(409, "Another session is already starting. Try again in a moment.");
        console.error("app-api insert session failed", error.code, error.message);
        fail(500, "Database operation failed. Check the Edge Function logs.");
      }
      return data as SessionRow;
    },
    async updateSession(sessionId, patch, guard) {
      let query = db.from("scenario_sessions").update(patch).eq("session_id", sessionId);
      if (guard?.statusIn) query = query.in("status", guard.statusIn);
      if (guard?.completedTurns !== undefined) query = query.eq("completed_turns", guard.completedTurns);
      const rows = await checked<any[]>(query.select("session_id"));
      return rows.length > 0;
    },
    async getTurns(sessionId) {
      return await checked<TurnRow[]>(db.from("scenario_turns")
        .select("session_id,turn_index,submitted_at,typed_text,accuracy,edit_distance,char_count,elapsed_ms,client_signals,timed_out")
        .eq("session_id", sessionId).order("turn_index"));
    },
    async insertTurn(row) {
      const { error } = await db.from("scenario_turns").insert(row);
      if (error) {
        if (error.code === "23505") return false;
        console.error("app-api insert turn failed", error.code, error.message);
        fail(500, "Database operation failed. Check the Edge Function logs.");
      }
      return true;
    },
    async getResult(sessionId) {
      return await checked<ResultRow | null>(db.from("results_log").select(resultFields)
        .eq("scenario_session_id", sessionId).maybeSingle());
    },
    async insertResult(row) {
      const inserted = await checked<any[]>(db.from("results_log")
        .upsert(row, { onConflict: "scenario_session_id", ignoreDuplicates: true }).select(resultFields));
      if (inserted.length) return inserted[0] as ResultRow;
      return (await checked<ResultRow | null>(db.from("results_log").select(resultFields)
        .eq("scenario_session_id", row.scenario_session_id).maybeSingle()))!;
    }
  };
}

const builtinById = new Map<string, Scenario>(BUILTIN_SCENARIOS.map(item => [item.id, item as Scenario]));

function makeDeps(db: SupabaseClient): Deps {
  return {
    store: makeStore(db),
    now: () => Date.now(),
    async getRoomTest(roomCode) {
      return await checked<any>(db.from("room_daily_tests").select("test_date,scenario_id,language,timer_seconds,rules")
        .eq("room_code", roomCode).eq("test_date", cairoDate(Date.now())).maybeSingle());
    },
    async getRoomTimer(roomCode) {
      const room = await checked<any>(db.from("batch_rooms").select("timer_seconds")
        .eq("room_code", roomCode).eq("room_type", "training").eq("active", true).maybeSingle());
      return room ? Number(room.timer_seconds) : null;
    },
    async getScenario(id) {
      const builtin = builtinById.get(id);
      if (builtin) return builtin;
      if (!/^CUSTOM_[0-9a-f-]{36}$/i.test(id)) return null;
      const row = await checked<any>(db.from("custom_scenarios").select("id,dept,lang,turns").eq("id", id).maybeSingle());
      return row ? { id: row.id, dept: row.dept, lang: row.lang, turns: row.turns } : null;
    }
  };
}

async function getTraineeHistory(db: SupabaseClient, traineeId: string) {
  return await checked<any[]>(db.from("results_log").select(resultFields)
    .eq("trainee_id", traineeId).order("created_at", { ascending: false }).limit(500));
}

function traineeDailySummary(rows: any[]) {
  return dailySummary(rows, cairoDate(Date.now()));
}

async function withHistory(db: SupabaseClient, traineeId: string, payload: Record<string, unknown>) {
  const history = await getTraineeHistory(db, traineeId);
  return { ...payload, history, daily_score: traineeDailySummary(history)?.daily_score || 0 };
}

/** Closes every timed-out session in the system so genuine timeouts are saved without the client's help. */
async function sweepAllExpired(db: SupabaseClient) {
  const deps = makeDeps(db);
  const due = await deps.store.listExpiredOpenSessions(new Date().toISOString(), undefined, 50);
  const cache = new Map<string, TraineeInfo | null>();
  for (const session of due) {
    if (!cache.has(session.trainee_id)) {
      cache.set(session.trainee_id, await checked<any>(db.from("trainees").select(traineeFields)
        .eq("trainee_id", session.trainee_id).maybeSingle()));
    }
    const trainee = cache.get(session.trainee_id);
    if (trainee) await finalizeSession(deps, trainee, session, "expired", "Timer expired", "time expired");
  }
}

// ---------------------------------------------------------------- state
function isPrivilegedRole(role: unknown): boolean {
  return isElevatedRole(role);
}

async function customScenarios(db: SupabaseClient, department?: string) {
  let query = db.from("custom_scenarios").select(scenarioFields).order("created_at", { ascending: false });
  if (department) query = query.eq("dept", department);
  return await checked<any[]>(query);
}

async function loadState(db: SupabaseClient, claims: Record<string, unknown>) {
  if (claims.type === "trainee") {
    const trainee = await traineeById(db, String(claims.trainee_id));
    await sweepExpired(makeDeps(db), trainee);
    const lastReminder = trainee.last_talabat_reminder_at ? Date.parse(trainee.last_talabat_reminder_at) : 0;
    // Read-only: a refresh never consumes the reminder. It is hidden for 3 days only after the user dismisses it.
    const showReminder = !trainee.talabat_email && (!lastReminder || Date.now() - lastReminder >= 3 * 86400000);
    const [history, bank, room, dailyTest] = await Promise.all([
      getTraineeHistory(db, trainee.trainee_id),
      customScenarios(db, trainee.department),
      checked<any>(db.from("batch_rooms").select("timer_seconds")
        .eq("room_code", trainee.room_code).eq("room_type", "training").maybeSingle()),
      checked<any>(db.from("room_daily_tests").select("test_date,scenario_id,language,timer_seconds,rules")
        .eq("room_code", trainee.room_code).eq("test_date", cairoDate(Date.now())).maybeSingle())
    ]);
    return {
      mode: "trainee",
      user: {
        trainee_id: trainee.trainee_id, user_number: trainee.user_number, name: trainee.full_name, role: "agent",
        department: trainee.department, room_code: trainee.room_code, team_name: trainee.team_name,
        trainer_id: trainee.trainer_id, trainer_name: trainee.trainer_name,
        work_email: trainee.work_email || "", phone_number: trainee.phone_number || "",
        talabat_email: trainee.talabat_email || "", talabat_email_reminder: showReminder,
        access_restricted: Boolean(trainee.access_restricted)
      },
      timer_seconds: dailyTest?.timer_seconds || room?.timer_seconds || 120,
      dailyTest,
      bank,
      myHistory: history,
      myToday: traineeDailySummary(history)
    };
  }

  const staff = claims.system_admin === true
    ? { staff_id: "system-admin", user_number: null, name: "System Admin", role: "admin", department: "ALL", active: true, access_restricted: false }
    : await staffById(db, String(claims.staff_id));
  const isPrimaryAdmin = claims.system_admin === true || isDesignatedMainAdmin(staff);
  const staffUser = {
    staff_id: staff.staff_id, name: staff.name, role: staff.role,
    user_number: staff.user_number, is_primary_admin: isPrimaryAdmin,
    read_only: Boolean(staff.access_restricted),
    department: staff.department || "Customer Care",
    site: staff.site || "", title: staff.title || "", scope: staff.scope || "site",
    must_change_password: claims.scope === "change-password"
  };
  if (staff.role === "hr") {
    return {
      mode: "staff", user: staffUser, rooms: [], trainees: [], recentLogs: [], staff: [], bank: []
    };
  }
  await sweepAllExpired(db);
  const canManageAll = isPrivilegedRole(staff.role);
  let roomQuery = db.from("batch_rooms").select(roomFields).eq("room_type", "training")
    .order("created_at", { ascending: false });
  if (!canManageAll) roomQuery = roomQuery.eq("trainer_id", staff.staff_id);
  const [rooms, bank, staffList] = await Promise.all([
    checked<any[]>(roomQuery),
    customScenarios(db, staff.role === "trainer" ? staff.department : undefined),
    canManageAll
      ? (() => {
        let query = db.from("staff")
          .select("staff_id,user_number,name,role,department,site,scope,title,login_mode,login_email,status,active,access_restricted,created_at")
          .order("name");
        if (!isPrimaryAdmin) {
          query = query.in("role", staff.role === "admin" || staff.role === "co_admin"
            ? ["trainer", "site_manager", "hr"] : ["trainer"]);
          // Site Managers see and manage only their own site (no site assigned = nobody).
          if (staff.role === "site_manager") query = staff.site ? query.ilike("site", staff.site) : query.eq("staff_id", "");
        }
        return checked<any[]>(query);
      })()
      : Promise.resolve([])
  ]);
  const roomCodes = rooms.map(room => room.room_code);
  const dailyTests = roomCodes.length
    ? await checked<any[]>(db.from("room_daily_tests")
      .select("room_code,test_date,scenario_id,language,timer_seconds,rules")
      .in("room_code", roomCodes).eq("test_date", cairoDate(Date.now())))
    : [];
  for (const room of rooms) {
    room.daily_test = dailyTests.find(item => item.room_code === room.room_code) || null;
  }
  let trainees: any[] = [];
  let logs: any[] = [];
  if (canManageAll) {
    const [traineeRows, resultRows] = await Promise.all([
      roomCodes.length
        ? checked<any[]>(db.from("trainees").select(traineeFields).in("room_code", roomCodes).order("joined_at", { ascending: false }))
        : Promise.resolve([]),
      roomCodes.length
        ? checked<any[]>(db.from("results_log").select(resultFields).in("room_code", roomCodes).order("created_at", { ascending: false }).limit(2000))
        : Promise.resolve([])
    ]);
    trainees = traineeRows;
    logs = resultRows;
  } else {
    const [traineeRows, roomLogs, staffLogs] = await Promise.all([
      roomCodes.length
        ? checked<any[]>(db.from("trainees").select(traineeFields).in("room_code", roomCodes).order("joined_at", { ascending: false }))
        : Promise.resolve([]),
      roomCodes.length
        ? checked<any[]>(db.from("results_log").select(resultFields).in("room_code", roomCodes).order("created_at", { ascending: false }).limit(2000))
        : Promise.resolve([]),
      checked<any[]>(db.from("results_log").select(resultFields).eq("trainer_id", staff.staff_id)
        .order("created_at", { ascending: false }).limit(2000))
    ]);
    trainees = traineeRows;
    logs = [...new Map([...roomLogs, ...staffLogs].map(row => [row.id, row])).values()];
  }
  return {
    mode: "staff",
    user: staffUser,
    rooms, trainees, recentLogs: logs, staff: staffList, bank
  };
}

async function issueState(db: SupabaseClient, claims: Record<string, unknown>) {
  return { session_token: await signSession(claims), state: await loadState(db, claims) };
}

// ---------------------------------------------------------------- login
const GENERIC_LOGIN_ERROR = "Check your details and try again.";

async function findTraineeByNationalId(db: SupabaseClient, nationalId: string, hash: string) {
  const hashed = await checked<any>(db.from("trainees").select(traineeFields)
    .eq("national_id_hash", hash).maybeSingle());
  if (hashed) return hashed;
  // Legacy plaintext rows: upgrade on first sign-in. Errors are ignored once the column is gone/nulled.
  const { data } = await db.from("trainees").select(traineeFields).eq("national_id", nationalId).maybeSingle();
  if (!data) return null;
  await db.from("trainees").update({ national_id_hash: hash, national_id: null }).eq("trainee_id", data.trainee_id);
  return data;
}

async function handleTraineeLogin(db: SupabaseClient, body: Record<string, unknown>, request: Request) {
  const nationalId = text(body.national_id, "National ID", 14);
  if (!/^\d{14}$/.test(nationalId)) fail(400, "National ID must be exactly 14 digits.");
  const hash = await nationalIdHash(nationalId);
  const address = clientAddress(request);
  // A classroom behind one NAT shares the IP bucket (high ceiling); guessing one ID is capped separately.
  const ipBucket = await bucketHash("trainee-login-ip", address);
  const idBucket = await bucketHash("trainee-login-id", address, hash);
  await limitPeek([{ hash: ipBucket, max: 60 }, { hash: idBucket, max: 8 }]);

  let trainee = await findTraineeByNationalId(db, nationalId, hash);
  if (!trainee) {
    const roomCodeInput = optionalText(body.room_code, 32).toUpperCase();
    const fullNameInput = optionalText(body.full_name, 160);
    if (!roomCodeInput || !fullNameInput) {
      await limitFail([ipBucket, idBucket]);
      fail(401, GENERIC_LOGIN_ERROR);
    }
    const fullName = text(fullNameInput, "Full Name", 160);
    const workEmail = emailValue(body.work_email, "Personal / Work Email", true);
    const phoneNumber = phoneValue(body.phone_number);
    const talabatEmail = emailValue(body.talabat_email, "Talabat Email");
    if (fullName.length < 3) fail(400, "Enter your full name to register.");
    const room = await checked<any>(db.from("batch_rooms").select(roomFields)
      .eq("room_code", roomCodeInput).eq("room_type", "training").eq("active", true).maybeSingle());
    if (!room) {
      await limitFail([ipBucket, idBucket]);
      fail(400, "Room code is invalid or inactive.");
    }
    const inserted = await db.from("trainees").insert({
      national_id_hash: hash, full_name: fullName, room_code: room.room_code,
      team_name: room.team_name, department: room.department, trainer_id: room.trainer_id,
      trainer_name: room.trainer_name, work_email: workEmail, phone_number: phoneNumber,
      talabat_email: talabatEmail, active: true, access_restricted: false
    }).select(traineeFields).single();
    if (inserted.error) {
      if (inserted.error.code !== "23505") {
        console.error("app-api trainee registration failed", inserted.error.code, inserted.error.message);
        fail(500, "Could not register trainee. Check the Supabase schema and try again.");
      }
      trainee = await findTraineeByNationalId(db, nationalId, hash);
      if (!trainee) fail(409, "Registration already exists. Try signing in again.");
    } else {
      trainee = inserted.data;
    }
  }
  if (!trainee.active) fail(403, "Trainee profile is inactive. Contact your trainer.");
  await limitReset(idBucket);
  return await issueState(db, { type: "trainee", trainee_id: trainee.trainee_id });
}

const STAFF_LOGIN_ERROR = "Check your email and password and try again.";

async function verifyGoogleIdToken(idToken: string): Promise<string | null> {
  if (!googleClientId) fail(503, "Google Workspace sign-in is not configured.");
  if (typeof idToken !== "string" || idToken.length < 20 || idToken.length > 4096) return null;
  try {
    const result = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`);
    if (!result.ok) return null;
    return workspaceEmailFromTokenInfo(await result.json(), {
      clientId: googleClientId, hostedDomain: googleHostedDomain, now: Date.now()
    });
  } catch {
    return null;
  }
}

async function staffSession(db: SupabaseClient, staff: any, forceChange: boolean, creds: Credentials | null) {
  const claims: Record<string, unknown> = { type: "staff", staff_id: staff.staff_id, cv: creds?.credential_version ?? 1 };
  if (forceChange) claims.scope = "change-password";
  return { session_token: await signSession(claims, forceChange ? FORCED_CHANGE_SESSION_SECONDS : sessionLifetimeSeconds),
    state: await loadState(db, claims) };
}

async function handleStaffLogin(db: SupabaseClient, body: Record<string, unknown>, request: Request) {
  const ipBucket = await bucketHash("staff-login-ip", clientAddress(request));
  await limitPeek([{ hash: ipBucket, max: 20 }]);
  const method = optionalText(body.method, 16) || "password";

  // Bootstrap: the main admin code (secret) signs in without a profile row.
  if (method === "admin-code") {
    const code = text(body.username || body.staff_code, "Admin code", 200);
    if (adminStaffCode && code === adminStaffCode) {
      await limitReset(ipBucket);
      return await issueState(db, {
        type: "staff", staff_id: "system-admin", role: "admin",
        name: "System Admin", department: "ALL", system_admin: true
      });
    }
    await limitFail([ipBucket]);
    fail(401, STAFF_LOGIN_ERROR);
  }

  if (method !== "workspace" && method !== "password") fail(400, "Unknown sign-in method.");
  let email = "";
  if (method === "workspace") {
    email = (await verifyGoogleIdToken(String(body.id_token || ""))) || "";
  } else {
    email = normalizeEmail(body.email);
  }
  const emailBucket = await bucketHash("staff-login-email", email || "none");
  if (email) await limitPeek([{ hash: emailBucket, max: 8 }]);

  const staff = email
    ? await checked<any>(db.from("staff").select(STAFF_PROFILE).eq("login_email", email).maybeSingle())
    : null;
  const allowed = staff && isActiveStaff(staff) && loginMethodAllowed(staff.login_mode, method as "workspace" | "password");
  if (!allowed) {
    await limitFail(email ? [ipBucket, emailBucket] : [ipBucket]);
    fail(401, STAFF_LOGIN_ERROR);
  }

  const creds = await loadCredentials(db, staff.staff_id);
  if (method === "workspace") {
    await limitReset(emailBucket);
    return await staffSession(db, staff, false, creds);
  }

  const attempt = await passwordLogin(creds, String(body.password ?? ""));
  if (!attempt.ok) {
    await limitFail([ipBucket, emailBucket]);
    if (attempt.reason === "initial-password-used") {
      fail(401, "This temporary password was already used. Ask an Admin to issue a new one.");
    }
    fail(401, STAFF_LOGIN_ERROR);
  }
  // Persist the "temporary password consumed" flag before any session exists, so it cannot be replayed.
  if (attempt.creds !== creds) await saveCredentials(db, staff.staff_id, attempt.creds);
  await limitReset(emailBucket);
  await limitReset(ipBucket);
  return await staffSession(db, staff, attempt.forceChange, attempt.creds);
}

/** Signed-in password change. First-login sessions (scope change-password) need no current password. */
async function handleChangePassword(db: SupabaseClient, claims: Record<string, unknown>, user: any, body: Record<string, unknown>) {
  if (claims.type !== "staff" || claims.system_admin === true) fail(403, "Staff account required.");
  const creds = (await loadCredentials(db, user.staff_id)) ?? emptyCredentials();
  const forced = claims.scope === "change-password" && creds.must_change;
  const result = await changePassword(creds, {
    email: normalizeEmail(user.login_email), next: String(body.new_password ?? ""),
    current: typeof body.current_password === "string" ? body.current_password : undefined, forced
  });
  if (!result.ok) fail(400, result.reason);
  await saveCredentials(db, user.staff_id, result.creds, true);
  return await staffSession(db, user, false, result.creds);
}

const RESET_OK = { ok: true, message: "If that account can sign in with a password, a reset code has been e-mailed. It expires in 30 minutes." };

async function handleRequestReset(db: SupabaseClient, body: Record<string, unknown>, request: Request) {
  const email = normalizeEmail(body.email);
  const ipBucket = await bucketHash("reset-request-ip", clientAddress(request));
  const emailBucket = await bucketHash("reset-request-email", email || "none");
  await limitPeek([{ hash: ipBucket, max: 10 }, { hash: emailBucket, max: 3 }]);
  await limitFail([ipBucket, emailBucket]); // every request counts: this endpoint sends mail
  if (!email) return RESET_OK;
  const staff = await checked<any>(db.from("staff").select(STAFF_PROFILE).eq("login_email", email).maybeSingle());
  if (!staff || !isActiveStaff(staff) || !loginMethodAllowed(staff.login_mode, "password")) return RESET_OK;
  const issued = await issueResetCode(await loadCredentials(db, staff.staff_id), randomBytes, Date.now(), sessionSecret!);
  await saveCredentials(db, staff.staff_id, issued.creds);
  await sendMail(email, "Your talabat typing simulator reset code",
    `Your one-time reset code is: ${issued.code}\n\nIt expires in 30 minutes and works once. If you did not ask for it, ignore this e-mail.`);
  return RESET_OK;
}

async function handleResetPassword(db: SupabaseClient, body: Record<string, unknown>, request: Request) {
  const email = normalizeEmail(body.email);
  const ipBucket = await bucketHash("reset-use-ip", clientAddress(request));
  const emailBucket = await bucketHash("reset-use-email", email || "none");
  await limitPeek([{ hash: ipBucket, max: 20 }, { hash: emailBucket, max: 8 }]);
  const generic = () => fail(400, "That reset code is invalid or has expired. Request a new one.");
  const staff = email
    ? await checked<any>(db.from("staff").select(STAFF_PROFILE).eq("login_email", email).maybeSingle())
    : null;
  if (!staff || !isActiveStaff(staff)) { await limitFail([ipBucket, emailBucket]); generic(); }
  const creds = await loadCredentials(db, staff.staff_id);
  if (!creds) { await limitFail([ipBucket, emailBucket]); generic(); }
  const result = await consumeResetCode(creds!, {
    code: String(body.code ?? ""), next: String(body.new_password ?? ""), email
  }, Date.now(), sessionSecret!);
  if (!result.ok) {
    if (/^(invalid-code|expired-code|code-locked)$/.test(result.reason)) {
      await saveCredentials(db, staff.staff_id, afterFailedReset(creds!, result.reason));
      await limitFail([ipBucket, emailBucket]);
      generic();
    }
    fail(400, result.reason); // password-policy message; the code was NOT consumed
  }
  await saveCredentials(db, staff.staff_id, result.creds, true);
  await limitReset(emailBucket);
  return { ok: true, message: "Password updated. Sign in with your new password." };
}

async function authorize(db: SupabaseClient, request: Request) {
  const claims = await readSession(request);
  if (claims.type === "trainee") return { claims, user: await traineeById(db, String(claims.trainee_id)) };
  if (claims.system_admin === true) {
    if (!adminStaffCode) fail(503, "Configure the ADMIN_STAFF_CODE Edge Function secret.");
    return {
      claims,
      user: { staff_id: "system-admin", name: "System Admin", role: "admin", department: "ALL", active: true, access_restricted: false }
    };
  }
  const user = await staffById(db, String(claims.staff_id));
  // Re-checked on every request: active status, and the credential version (a password change/reset ends old sessions).
  if (!sessionStillValid(claims as any, user, await loadCredentials(db, user.staff_id))) {
    fail(401, "Session expired. Please sign in again.");
  }
  return { claims, user };
}

function validateScenario(body: Record<string, unknown>) {
  const dept = text(body.dept, "Department", 32);
  const channel = text(body.channel, "Channel", 32);
  const lang = text(body.lang, "Language", 2);
  const driver = text(body.driver, "Topic", 160);
  const greeting = text(body.greeting, "Greeting", 2000);
  const partner = optionalText(body.partner, 160);
  const turns = body.turns;
  if (!DEPARTMENTS.includes(dept)) fail(400, "Invalid department.");
  if (!["customer_app", "rider", "vendor_portal", "godroid"].includes(channel)) fail(400, "Invalid channel.");
  if (!["AR", "EN"].includes(lang)) fail(400, "Invalid language.");
  if (!Array.isArray(turns) || turns.length !== 4) fail(400, "Scenario must have exactly four turns.");
  const validTurns = turns.map((turn: any) => ({
    incoming: text(turn?.incoming, "Incoming message", 2000),
    target: text(turn?.target, "Target reply", 3000)
  }));
  return { dept, channel, lang, driver, greeting, partner, turns: validTurns };
}

const ROOM_CODE = /^RM-[A-Z0-9]{4,12}$/; // legacy RM-1234 codes keep working
const NEW_ROOM_CODE = /^RM-[A-Z0-9]{6,12}$/;

function generateRoomCode(): string {
  return `RM-${secureRoomSuffix(length => [...crypto.getRandomValues(new Uint8Array(length))])}`;
}

async function handleAction(request: Request, body: Record<string, unknown>) {
  const action = text(body.action, "Action", 80);

  if (action === "room-info") {
    await limitEveryRequest(request, "room-info", 30);
    const roomCode = text(body.room_code, "Room Code", 32).toUpperCase();
    const room = await checked<any>(adminDb.from("batch_rooms")
      .select("room_code,team_name,department,trainer_name,active")
      .eq("room_code", roomCode).eq("room_type", "training").eq("active", true).maybeSingle());
    return room || null;
  }
  if (action === "trainee-login") return await handleTraineeLogin(adminDb, body, request);
  if (action === "staff-login") return await handleStaffLogin(adminDb, body, request);
  if (action === "request-password-reset") return await handleRequestReset(adminDb, body, request);
  if (action === "reset-password") return await handleResetPassword(adminDb, body, request);

  const { claims, user } = await authorize(adminDb, request);
  const isSystemAdmin = claims.system_admin === true || isDesignatedMainAdmin(user);
  // A first-login session may only set a new password.
  if (!actionAllowedForSession(claims, action)) fail(403, "Set a new password before continuing.");
  if (action === "change-password") return await handleChangePassword(adminDb, claims, user, body);
  if (claims.type === "staff" && user.access_restricted && action !== "bootstrap") {
    fail(403, "Your staff account is restricted to read-only access. Contact the main admin.");
  }
  if (action === "bootstrap") return await loadState(adminDb, claims);

  // ---- trainee typing sessions (server is authoritative for content, timing and scoring)
  if (action === "start-scenario-session" || action === "submit-scenario-turn" || action === "complete-scenario-session") {
    if (claims.type !== "trainee") fail(403, "Trainee session required.");
    const deps = makeDeps(adminDb);
    if (action === "start-scenario-session") return await startSession(deps, user as TraineeInfo, body);
    if (action === "submit-scenario-turn") {
      const outcome = await submitTurn(deps, user as TraineeInfo, body);
      return (outcome as any).result ? await withHistory(adminDb, user.trainee_id, outcome) : outcome;
    }
    return await withHistory(adminDb, user.trainee_id, await completeSession(deps, user as TraineeInfo, body));
  }
  if (action === "save-result") fail(410, "Direct result saving is disabled. Complete a server-verified scenario session.");

  if (action === "dismiss-talabat-reminder") {
    if (claims.type !== "trainee") fail(403, "Trainee session required.");
    await checked(adminDb.from("trainees").update({ last_talabat_reminder_at: new Date().toISOString() })
      .eq("trainee_id", user.trainee_id));
    return { ok: true };
  }

  if (action === "create-room" || action === "update-room") {
    if (claims.type !== "staff") fail(403, "Staff permission required.");
    const roomType = action === "create-room" ? optionalText(body.room_type, 16) || "training" : "training";
    if (action === "create-room" && !canCreateRoomType(user.role, roomType, isSystemAdmin)) {
      fail(403, "Your role cannot create this room type.");
    }
    const canManageAll = isPrivilegedRole(user.role);
    const roomCode = optionalText(body.room_code, 32).toUpperCase();
    const teamName = text(body.team_name, "Team name", 120);
    const timerSeconds = Number(body.timer_seconds ?? 120);
    if (![60, 120, 180, 300].includes(timerSeconds)) fail(400, "Room timer must be 1, 2, 3, or 5 minutes per turn.");
    const interviewRoom = action === "create-room" && roomType === "interview";
    const department = canManageAll || interviewRoom
      ? text(body.department || "Customer Care", "Department", 32) : user.department;
    if (!DEPARTMENTS.includes(department)) fail(400, "Invalid department.");
    let trainerId = user.staff_id;
    let trainerName = user.name;
    if (!interviewRoom && canManageAll && body.trainer_id) {
      const trainer = await checked<any>(adminDb.from("staff")
        .select("staff_id,name,role,active,access_restricted").eq("staff_id", body.trainer_id).maybeSingle());
      if (!trainer || !trainer.active || trainer.access_restricted || trainer.role !== "trainer") {
        fail(400, "Choose an active, unrestricted trainer.");
      }
      trainerId = trainer.staff_id;
      trainerName = trainer.name;
    } else if (!interviewRoom && canManageAll) {
      fail(400, "Assign a trainer to this room.");
    }
    if (action === "create-room") {
      let candidate = roomCode;
      if (candidate) {
        if (!NEW_ROOM_CODE.test(candidate)) fail(400, "Custom room codes must look like RM- followed by 6 to 12 letters or digits, so they cannot be guessed.");
      } else {
        for (let attempt = 0; attempt < 5; attempt++) {
          candidate = generateRoomCode();
          if (!(await checked<any>(adminDb.from("batch_rooms").select("room_code").eq("room_code", candidate).maybeSingle()))) break;
        }
      }
      if (await checked<any>(adminDb.from("batch_rooms").select("room_code").eq("room_code", candidate).maybeSingle())) {
        fail(409, "That room code already exists.");
      }
      await checked(adminDb.from("batch_rooms").insert({
        room_code: candidate, team_name: teamName, department,
        trainer_id: interviewRoom ? null : trainerId,
        trainer_name: interviewRoom ? null : trainerName,
        timer_seconds: timerSeconds, room_type: interviewRoom ? "interview" : "training", active: true
      }));
      if (interviewRoom) return { ok: true, room_code: candidate };
      return await loadState(adminDb, claims);
    }
    if (!ROOM_CODE.test(roomCode)) fail(400, "Invalid room code.");
    if (!canManageAll) {
      const ownedRoom = await checked<any>(adminDb.from("batch_rooms")
        .select("room_code").eq("room_code", roomCode).eq("trainer_id", user.staff_id).maybeSingle());
      if (!ownedRoom) fail(403, "You can only edit your own rooms.");
    }
    let dailyConfig: Record<string, unknown> | null | undefined;
    const testDate = cairoDate(Date.now());
    if (Object.hasOwn(body, "daily_scenario_id")) {
      const dailyScenarioId = optionalText(body.daily_scenario_id, 160);
      if (!dailyScenarioId) {
        dailyConfig = null;
      } else {
        const scenario = await makeDeps(adminDb).getScenario(dailyScenarioId);
        if (!scenario || scenario.dept !== department) fail(400, "Choose a scenario assigned to this room's department.");
        const language = text(body.daily_language || scenario.lang || "", "Daily test language", 2);
        if (!["AR", "EN"].includes(language) || (scenario.lang && scenario.lang !== language)) {
          fail(400, "Daily test language must match the selected scenario.");
        }
        const dailyTimer = Number(body.daily_timer_seconds ?? timerSeconds);
        if (![60, 120, 180, 300].includes(dailyTimer)) fail(400, "Daily test timer must be 1, 2, 3, or 5 minutes per turn.");
        const instructions = optionalText(body.daily_rules, 2000);
        dailyConfig = {
          room_code: roomCode, test_date: testDate, scenario_id: dailyScenarioId,
          language, timer_seconds: dailyTimer,
          rules: instructions ? { instructions } : {},
          updated_by: user.staff_id, updated_at: new Date().toISOString()
        };
      }
    }
    const updates: Record<string, unknown> = { team_name: teamName, timer_seconds: timerSeconds };
    const traineeUpdates: Record<string, unknown> = { team_name: teamName };
    if (canManageAll) {
      Object.assign(updates, { department, trainer_id: trainerId, trainer_name: trainerName });
      Object.assign(traineeUpdates, { department, trainer_id: trainerId, trainer_name: trainerName });
    }
    let updateRoom = adminDb.from("batch_rooms").update(updates).eq("room_code", roomCode).eq("room_type", "training");
    if (!canManageAll) updateRoom = updateRoom.eq("trainer_id", user.staff_id);
    await checked(updateRoom);
    let updateTrainees = adminDb.from("trainees").update(traineeUpdates).eq("room_code", roomCode);
    if (!canManageAll) updateTrainees = updateTrainees.eq("trainer_id", user.staff_id);
    await checked(updateTrainees);
    if (dailyConfig === null) {
      await checked(adminDb.from("room_daily_tests").delete().eq("room_code", roomCode).eq("test_date", testDate));
    } else if (dailyConfig) {
      await checked(adminDb.from("room_daily_tests").upsert(dailyConfig, { onConflict: "room_code,test_date" }));
    }
    return await loadState(adminDb, claims);
  }

  if (action === "update-trainee-contact" || action === "update-own-contact") {
    const isOwnContact = action === "update-own-contact";
    if (isOwnContact && claims.type !== "trainee") fail(403, "Trainee session required.");
    if (!isOwnContact && (claims.type !== "staff" || !["trainer", "admin", "co_admin", "site_manager"].includes(user.role))) {
      fail(403, "Staff permission required.");
    }
    const traineeId = isOwnContact ? String(user.trainee_id) : text(body.trainee_id, "Trainee", 64);
    if (!UUID.test(traineeId)) fail(400, "Trainee is invalid.");
    const updates: Record<string, string> = {};
    if (Object.hasOwn(body, "work_email")) updates.work_email = emailValue(body.work_email, "Personal / Work Email");
    if (Object.hasOwn(body, "phone_number")) updates.phone_number = phoneValue(body.phone_number);
    if (Object.hasOwn(body, "talabat_email")) updates.talabat_email = emailValue(body.talabat_email, "Talabat Email");
    if (!Object.keys(updates).length) fail(400, "Provide at least one contact field to update.");

    let update = adminDb.from("trainees").update(updates).eq("trainee_id", traineeId);
    if (!isOwnContact && user.role === "trainer") update = update.eq("trainer_id", user.staff_id);
    const updated = await checked<any[]>(update.select("trainee_id"));
    if (!updated.length) fail(404, "Trainee not found in your rooms.");
    return await loadState(adminDb, claims);
  }

  if (action === "save-staff") {
    if (claims.type !== "staff" || !isPrivilegedRole(user.role)) fail(403, "Admin, Co-admin, or Site Manager permission required.");
    const actor = actorOf(user, isSystemAdmin);
    const staffId = optionalText(body.staff_id, 64);
    const name = text(body.name, "Name", 160);
    const code = optionalText(body.staff_code || body.username, 100);
    const email = emailValue(body.email, "Email");
    const role = text(body.role, "Role", 16).toLowerCase();
    const department = text(body.department, "Department", 32);
    const site = siteValue(body.site);
    const title = optionalText(body.title, 120);
    const loginMode = normalizeLoginMode(body.login_mode);
    const scope = role === "co_admin" || body.scope === "all" ? "all" : "site";
    if (!["co_admin", "site_manager", "trainer", "hr"].includes(role) ||
        ![...DEPARTMENTS, "ALL"].includes(department) ||
        (role === "trainer" && department === "ALL")) {
      fail(400, "Invalid staff role or department.");
    }
    if ((role === "site_manager" || role === "trainer") && !site) fail(400, "Site is required for Site Managers and Trainers.");
    let existing: any = null;
    if (staffId) {
      existing = await checked<any>(adminDb.from("staff").select("staff_id,role,site").eq("staff_id", staffId).maybeSingle());
      if (!existing) fail(404, "Staff account not found.");
      const current = canManageUser(actor, existing);
      if (!current.ok) fail(403, current.reason);
    }
    const decision = canManageUser(actor, existing, { role, site, scope });
    if (!decision.ok) fail(403, decision.reason);
    if (!staffId && !email) fail(400, "Email is required for a new staff account.");
    if (code) {
      let duplicateQuery = adminDb.from("staff").select("staff_id").eq("staff_code", code);
      if (staffId) duplicateQuery = duplicateQuery.neq("staff_id", staffId);
      if ((await checked<any[]>(duplicateQuery.limit(1))).length) fail(409, "Staff code is already assigned.");
    }
    if (email) {
      let duplicateQuery = adminDb.from("staff").select("staff_id").eq("login_email", email);
      if (staffId) duplicateQuery = duplicateQuery.neq("staff_id", staffId);
      if ((await checked<any[]>(duplicateQuery.limit(1))).length) fail(409, "Email is already assigned to a staff account.");
    }
    if (staffId) {
      // Profile fields only (whitelisted). staff_credentials is a separate table, so editing a profile or changing the
      // e-mail never touches the password hash, reset code or forced-change flags.
      const updates = sanitizeProfileUpdate({ name, role, department, site, scope, title, login_mode: loginMode,
        login_email: email || undefined });
      if (code) (updates as Record<string, unknown>).staff_code = code;
      await checked(adminDb.from("staff").update(updates).eq("staff_id", staffId));
      return await loadState(adminDb, claims);
    }
    const newId = `STF_${crypto.randomUUID().slice(0, 8)}`;
    await checked(adminDb.from("staff").insert({
      staff_id: newId, name, role, department, site, scope, title, login_mode: loginMode,
      staff_code: code || null, login_email: email, active: true, access_restricted: false
    }));
    // The temporary password is shown once to the creating admin (and e-mailed when mail is configured). Never on the login page.
    let initialPassword = "";
    if (loginMode !== "workspace") {
      const issued = await issueInitialPassword(null, randomBytes);
      await saveCredentials(adminDb, newId, issued.creds, true);
      initialPassword = issued.plain;
      await sendMail(email, "Your talabat typing simulator account",
        `An account was created for you.\n\nSign in with this e-mail and the temporary password: ${issued.plain}\n` +
        `It works once, and you will be asked to choose a new password immediately.`);
    }
    return { ...(await loadState(adminDb, claims)), initial_password: initialPassword, initial_password_for: email };
  }

  if (action === "issue-initial-password") {
    if (claims.type !== "staff" || !isPrivilegedRole(user.role)) fail(403, "Admin, Co-admin, or Site Manager permission required.");
    const targetId = text(body.target_id, "User", 64);
    const target = await checked<any>(adminDb.from("staff").select("staff_id,role,site,login_email,login_mode,status,active")
      .eq("staff_id", targetId).maybeSingle());
    if (!target) fail(404, "Staff account not found.");
    const decision = canManageUser(actorOf(user, isSystemAdmin), target);
    if (!decision.ok) fail(403, decision.reason);
    if (!target.login_email) fail(400, "Add an e-mail address first.");
    if (!loginMethodAllowed(target.login_mode, "password")) fail(400, "This account signs in with Google Workspace only.");
    const issued = await issueInitialPassword(await loadCredentials(adminDb, targetId), randomBytes);
    await saveCredentials(adminDb, targetId, issued.creds, true);
    await sendMail(target.login_email, "Your talabat typing simulator temporary password",
      `Temporary password: ${issued.plain}\nIt works once, and you will choose a new password at sign-in.`);
    return { ok: true, initial_password: issued.plain, initial_password_for: target.login_email };
  }

  if (action === "save-staff-bulk") {
    if (claims.type !== "staff" || !isPrivilegedRole(user.role)) fail(403, "Admin, Co-admin, or Site Manager permission required.");
    if (!Array.isArray(body.users) || body.users.length < 1 || body.users.length > 300) {
      fail(400, "Upload between 1 and 300 users at a time.");
    }
    const actor = actorOf(user, isSystemAdmin);
    const seenEmails = new Set<string>();
    const seenCodes = new Set<string>();
    const rows = body.users.map((raw: any, index: number) => {
      const row = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
      const name = text(row.name, `Row ${index + 1} name`, 160);
      const role = text(row.role || "trainer", `Row ${index + 1} role`, 16).toLowerCase();
      const department = text(row.department || user.department, `Row ${index + 1} department`, 32);
      const email = emailValue(row.email, `Row ${index + 1} email`, true);
      const code = optionalText(row.username || row.staff_code, 100);
      const site = siteValue(row.site || user.site);
      if (!["co_admin", "site_manager", "trainer", "hr"].includes(role) ||
          ![...DEPARTMENTS, "ALL"].includes(department) ||
          (role === "trainer" && department === "ALL")) {
        fail(400, `Row ${index + 1} has an invalid role or department.`);
      }
      if (["site_manager", "trainer"].includes(role) && !site) fail(400, `Row ${index + 1} needs a site.`);
      const scope = role === "co_admin" ? "all" : "site";
      const decision = canManageUser(actor, null, { role, site, scope });
      if (!decision.ok) fail(403, `Row ${index + 1}: ${decision.reason}`);
      if (seenEmails.has(email)) fail(400, `Email is repeated in row ${index + 1}.`);
      seenEmails.add(email);
      if (code) {
        if (seenCodes.has(code.toLowerCase())) fail(400, `Username is repeated in row ${index + 1}.`);
        seenCodes.add(code.toLowerCase());
      }
      return {
        staff_id: `STF_${crypto.randomUUID().slice(0, 8)}`,
        name, role, department, site, scope, title: optionalText(row.title, 120),
        login_mode: normalizeLoginMode(row.login_mode), login_email: email, staff_code: code || null,
        active: true, access_restricted: false
      };
    });
    await checked(adminDb.from("staff").insert(rows));
    return await loadState(adminDb, claims); // imported accounts get a temporary password via "Issue temporary password"
  }

  if (action === "delete-user") {
    if (claims.type !== "staff") fail(403, "Staff permission required.");
    if (!canPermanentlyDelete(user.role, isSystemAdmin)) {
      fail(403, "Only the main admin can permanently delete accounts or trainees.");
    }
    const userType = text(body.user_type, "User type", 16);
    const targetId = text(body.target_id, "User", 64);
    if (userType === "staff") {
      if (!isPrivilegedRole(user.role)) fail(403, "Admin, Co-admin, or Site Manager permission required.");
      const target = await checked<any>(adminDb.from("staff")
        .select("staff_id,role,site").eq("staff_id", targetId).maybeSingle());
      if (!target) fail(404, "Staff account not found.");
      if (target.staff_id === user.staff_id) fail(403, "You cannot delete your own account.");
      const decision = canManageUser(actorOf(user, isSystemAdmin), target);
      if (!decision.ok) fail(403, decision.reason);
    } else if (userType === "trainee") {
      if (!UUID.test(targetId)) fail(400, "Trainee is invalid.");
      if (!isPrivilegedRole(user.role)) {
        const target = await checked<any>(adminDb.from("trainees")
          .select("trainee_id,trainer_id").eq("trainee_id", targetId).maybeSingle());
        if (!target || target.trainer_id !== user.staff_id) fail(403, "You can only delete trainees in your own rooms.");
      }
    } else {
      fail(400, "Invalid user type.");
    }
    await checked(adminDb.rpc("delete_managed_user", {
      p_user_type: userType, p_target_id: targetId
    }));
    return await loadState(adminDb, claims);
  }

  if (action === "update-user-status") {
    if (claims.type !== "staff") fail(403, "Staff permission required.");
    const privileged = isPrivilegedRole(user.role);
    const userType = text(body.user_type, "User type", 16);
    const targetId = text(body.target_id, "User", 64);
    const updates: Record<string, unknown> = {};
    if (typeof body.active === "boolean") updates.active = body.active;
    if (typeof body.access_restricted === "boolean") updates.access_restricted = body.access_restricted;
    if (Object.keys(updates).length === 0 && body.user_number === undefined) {
      fail(400, "Choose an account status or user number to update.");
    }
    const assignNumber = async (type: string) => {
      const number = finiteNumber(body.user_number, "User number", 1, 2147483647);
      if (!Number.isInteger(number)) fail(400, "User number must be a whole number.");
      await checked(adminDb.rpc("set_app_user_number", { p_user_type: type, p_user_id: targetId, p_user_number: number }));
    };

    if (userType === "staff") {
      if (!privileged) fail(403, "Admin, Co-admin, or Site Manager permission required.");
      const target = await checked<any>(adminDb.from("staff")
        .select("staff_id,role,site").eq("staff_id", targetId).maybeSingle());
      if (!target) fail(404, "Staff account not found.");
      const decision = canManageUser(actorOf(user, isSystemAdmin), target, {
        active: updates.active as boolean | undefined, access_restricted: updates.access_restricted as boolean | undefined
      });
      if (!decision.ok) fail(403, decision.reason);
      if (target.staff_id === user.staff_id && !isSystemAdmin) {
        fail(403, "You cannot restrict or deactivate your own account.");
      }
      if (body.user_number !== undefined) await assignNumber("staff");
      if (Object.keys(updates).length) await checked(adminDb.from("staff").update(updates).eq("staff_id", targetId));
    } else if (userType === "trainee") {
      if (!UUID.test(targetId)) fail(400, "Trainee is invalid.");
      const target = await checked<any>(adminDb.from("trainees")
        .select("trainee_id,trainer_id").eq("trainee_id", targetId).maybeSingle());
      if (!target) fail(404, "Trainee account not found.");
      if (!privileged) {
        // Trainers manage status for trainees in their own rooms only (never user numbers).
        if (target.trainer_id !== user.staff_id) fail(403, "You can only manage trainees in your own rooms.");
        if (body.user_number !== undefined) fail(403, "Only admins can assign user numbers.");
      }
      if (body.user_number !== undefined) await assignNumber("trainee");
      if (Object.keys(updates).length) await checked(adminDb.from("trainees").update(updates).eq("trainee_id", targetId));
    } else {
      fail(400, "Invalid user type.");
    }
    return await loadState(adminDb, claims);
  }

  if (action === "save-scenario") {
    if (claims.type !== "staff" || !isPrivilegedRole(user.role)) {
      fail(403, "Only Admins, Co-admins, and Site Managers can manage the scenario bank.");
    }
    const scenario = validateScenario(body);
    if (user.role === "trainer" && user.department !== "ALL" && scenario.dept !== user.department) {
      fail(403, "Trainers can only add scenarios for their assigned department.");
    }
    await checked(adminDb.from("custom_scenarios").insert({ id: `CUSTOM_${crypto.randomUUID()}`, ...scenario }));
    return await loadState(adminDb, claims);
  }

  if (action === "migrate-national-ids") {
    if (!isSystemAdmin) fail(403, "Only the main admin can run this migration.");
    const rows = await checked<any[]>(adminDb.from("trainees").select("trainee_id,national_id")
      .not("national_id", "is", null).is("national_id_hash", null).limit(500));
    for (const row of rows) {
      await checked(adminDb.from("trainees")
        .update({ national_id_hash: await nationalIdHash(String(row.national_id)), national_id: null })
        .eq("trainee_id", row.trainee_id));
    }
    const remaining = await checked<any[]>(adminDb.from("trainees").select("trainee_id")
      .not("national_id", "is", null).limit(1));
    return { migrated: rows.length, done: remaining.length === 0 };
  }

  fail(404, "Unknown API action.");
}

Deno.serve(async request => {
  if (request.method === "OPTIONS") return response(request, {});
  if (request.method !== "POST") return response(request, { error: "POST required." }, 405);
  const origin = request.headers.get("origin") || "";
  if (!isAllowedOrigin(origin)) return response(request, { error: "Origin is not allowed." }, 403);
  if (Number(request.headers.get("content-length") || 0) > 64_000) {
    return response(request, { error: "Request is too large." }, 413);
  }
  try {
    const body = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) fail(400, "Invalid request.");
    const result = await handleAction(request, body as Record<string, unknown>);
    const stamped = result && typeof result === "object" && !Array.isArray(result)
      ? { ...(result as Record<string, unknown>), server_now: new Date().toISOString() }
      : result;
    return response(request, stamped);
  } catch (error) {
    if (!(error instanceof ApiError)) {
      console.error("app-api unexpected failure", error instanceof Error ? error.message : String(error));
    }
    const status = error instanceof ApiError ? error.status : 500;
    const message = error instanceof ApiError ? error.message : "The request failed. Check Edge Function configuration and database migrations.";
    const extra = error instanceof ApiError && error.data ? error.data : {};
    return response(request, { ...extra, error: message, server_now: new Date().toISOString() }, status);
  }
});
