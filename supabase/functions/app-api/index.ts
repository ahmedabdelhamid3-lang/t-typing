import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";

const supabaseUrl = Deno.env.get("SUPABASE_URL");
const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const sessionSecret = Deno.env.get("APP_SESSION_SECRET");
const adminStaffCode = Deno.env.get("ADMIN_STAFF_CODE");
const appOrigin = Deno.env.get("APP_ORIGIN") || "https://ahmedabdelhamid3-lang.github.io";
const sessionLifetimeSeconds = 8 * 60 * 60;

if (!supabaseUrl || !serviceRoleKey || !sessionSecret || sessionSecret.length < 32) {
  throw new Error("Missing SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, or a 32+ character APP_SESSION_SECRET.");
}

const adminDb = createClient(supabaseUrl, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false }
});

class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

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

function fail(status: number, message: string): never {
  throw new ApiError(status, message);
}

async function checked<T>(
  request: PromiseLike<{ data: T; error: { message: string; code?: string } | null }>
): Promise<T> {
  const { data, error } = await request;
  if (error) {
    console.error("app-api database operation failed", error.code || "unknown", error.message);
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

async function hmacKey(): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw", new TextEncoder().encode(sessionSecret!),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]
  );
}

async function signSession(claims: Record<string, unknown>): Promise<string> {
  const payload = base64Url(new TextEncoder().encode(JSON.stringify({
    ...claims, exp: Math.floor(Date.now() / 1000) + sessionLifetimeSeconds
  })));
  const signature = await crypto.subtle.sign("HMAC", await hmacKey(), new TextEncoder().encode(payload));
  return `${payload}.${base64Url(new Uint8Array(signature))}`;
}

async function readSession(request: Request): Promise<Record<string, unknown>> {
  const token = request.headers.get("x-app-session") || "";
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra) fail(401, "Session expired. Please sign in again.");
  const valid = await crypto.subtle.verify(
    "HMAC", await hmacKey(), fromBase64Url(signature), new TextEncoder().encode(payload)
  );
  if (!valid) fail(401, "Invalid session. Please sign in again.");
  let claims: Record<string, unknown>;
  try {
    claims = JSON.parse(new TextDecoder().decode(fromBase64Url(payload)));
  } catch {
    fail(401, "Invalid session. Please sign in again.");
  }
  if (Number(claims.exp) <= Math.floor(Date.now() / 1000)) fail(401, "Session expired. Please sign in again.");
  if (claims.type !== "trainee" && claims.type !== "staff") fail(401, "Invalid session.");
  return claims;
}

async function rateLimit(request: Request, action: string): Promise<void> {
  const address = request.headers.get("cf-connecting-ip") ||
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const keyBytes = await crypto.subtle.sign("HMAC", await hmacKey(), new TextEncoder().encode(`${action}|${address}`));
  const bucketHash = base64Url(new Uint8Array(keyBytes));
  try {
    const { data, error } = await adminDb.rpc("consume_app_login_attempt", {
      p_bucket_hash: bucketHash,
      p_window_seconds: 600,
      p_max_attempts: 10
    });
    if (error) {
      console.error("app-api login rate-limit RPC unavailable", error.code || "unknown", error.message);
      return;
    }
    if (data === false) fail(429, "Too many sign-in attempts. Wait 10 minutes and try again.");
  } catch (error) {
    console.error("app-api login rate-limit RPC failed", error instanceof Error ? error.message : String(error));
  }
}

function text(value: unknown, name: string, maxLength: number): string {
  if (typeof value !== "string") fail(400, `${name} is required.`);
  const result = value.trim();
  if (!result || result.length > maxLength) fail(400, `${name} is invalid.`);
  return result;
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

const traineeFields = "trainee_id,user_number,full_name,room_code,team_name,department,trainer_id,trainer_name,work_email,phone_number,talabat_email,last_talabat_reminder_at,target_wpm,active,access_restricted,joined_at";
const resultFields = "id,trainee_id,session_date,created_at,full_name,room_code,team_name,department,trainer_id,scenario_id,wpm,accuracy,score,typing_errors,duration_seconds,timer_minutes,scenario_session_id,completed_turns,verification_status,anomalous_reason";
const scenarioFields = "id,dept,channel,lang,driver,partner,greeting,turns,created_at";

async function traineeById(db: SupabaseClient, traineeId: string) {
  const row = await checked<any>(db.from("trainees").select(traineeFields).eq("trainee_id", traineeId).maybeSingle());
  if (!row || !row.active) fail(401, "Trainee profile is inactive or no longer exists.");
  if (row.access_restricted) fail(403, "Trainee access is restricted. Contact your trainer.");
  return row;
}

async function staffById(db: SupabaseClient, staffId: string) {
  const row = await checked<any>(db.from("staff")
    .select("staff_id,user_number,name,role,department,active,access_restricted")
    .eq("staff_id", staffId).maybeSingle());
  if (!row || !row.active || !["admin", "site_manager", "trainer"].includes(row.role)) {
    fail(401, "Staff account is inactive or no longer exists.");
  }
  if (row.access_restricted) fail(403, "Staff access is restricted. Contact the main admin.");
  return row;
}

async function startScenarioSession(db: SupabaseClient, user: Record<string, any>, body: Record<string, unknown>) {
  const scenarioId = text(body.scenario_id, "Scenario", 160);
  const durationSeconds = finiteNumber(body.duration_seconds, "Duration", 60, 300);
  if (![60, 120, 180, 300].includes(durationSeconds)) fail(400, "Timer duration must be 1, 2, 3, or 5 minutes.");
  const now = new Date();
  await checked(db.from("scenario_sessions").update({
    status: "expired",
    outcome: "time expired",
    anomalous_reason: "Session exceeded server expiry while client was disconnected",
    updated_at: now.toISOString()
  }).eq("trainee_id", user.trainee_id).in("status", ["created", "active"]).lt("expires_at", now.toISOString()));
  const expires = new Date(now.getTime() + durationSeconds * 1000);
  const inserted = await checked<any>(db.from("scenario_sessions").insert({
    trainee_id: user.trainee_id,
    scenario_id: scenarioId,
    department: user.department,
    duration_seconds: durationSeconds,
    started_at: now.toISOString(),
    expires_at: expires.toISOString(),
    completed_turns: 0,
    status: "active"
  }).select("session_id,started_at,expires_at").single());
  return inserted;
}

async function submitScenarioTurn(db: SupabaseClient, user: Record<string, any>, body: Record<string, unknown>) {
  const sessionId = text(body.session_id, "Session", 64);
  const scenarioId = text(body.scenario_id, "Scenario", 160);
  const turnIndex = finiteNumber(body.turn_index, "Turn", 1, 4);
  const session = await checked<any>(db.from("scenario_sessions").select("*")
    .eq("session_id", sessionId).eq("trainee_id", user.trainee_id).maybeSingle());
  if (!session) fail(404, "Scenario session not found.");
  if (session.scenario_id !== scenarioId) fail(409, "Scenario changed during an active session.");
  if (session.status !== "active") fail(409, "Scenario session is no longer active.");
  const now = Date.now();
  const expires = Date.parse(session.expires_at);
  if (!Number.isFinite(expires) || now >= expires) {
    await checked(db.from("scenario_sessions").update({
      status: "expired", outcome: "time expired",
      anomalous_reason: "Turn submitted after server expiry",
      updated_at: new Date().toISOString()
    }).eq("session_id", sessionId));
    fail(409, "Scenario timer expired.");
  }
  const expectedTurn = Number(session.completed_turns) + 1;
  if (turnIndex !== expectedTurn) {
    await checked(db.from("scenario_sessions").update({
      status: "anomalous",
      anomalous_reason: `Expected turn ${expectedTurn}, received turn ${turnIndex}`,
      updated_at: new Date().toISOString()
    }).eq("session_id", sessionId));
    fail(409, "Turn sequence is invalid.");
  }
  const completedTurns = expectedTurn;
  const completed = completedTurns === 4;
  await checked(db.from("scenario_sessions").update({
    completed_turns: completedTurns,
    status: completed ? "completed" : "active",
    outcome: completed ? "completed" : null,
    updated_at: new Date().toISOString()
  }).eq("session_id", sessionId));
  return { completed, completed_turns: completedTurns };
}

async function completeScenarioSession(db: SupabaseClient, user: Record<string, any>, body: Record<string, unknown>) {
  const sessionId = text(body.session_id, "Session", 64);
  const scenarioId = text(body.scenario_id, "Scenario", 160);
  const outcome = text(body.outcome, "Outcome", 40);
  const session = await checked<any>(db.from("scenario_sessions").select("*")
    .eq("session_id", sessionId).eq("trainee_id", user.trainee_id).maybeSingle());
  if (!session) fail(404, "Scenario session not found.");
  if (session.scenario_id !== scenarioId) fail(409, "Scenario changed during an active session.");
  const existingResult = await checked<any>(db.from("results_log").select("id")
    .eq("scenario_session_id", sessionId).maybeSingle());
  if (existingResult) {
    const history = await getTraineeHistory(db, user.trainee_id);
    return { daily_score: traineeDailySummary(history, user.target_wpm)?.daily_score || 0, history, anomalous_reason: "" };
  }
  const now = Date.now();
  const expires = Date.parse(session.expires_at);
  const timedOut = now >= expires;
  const hasFourTurns = Number(session.completed_turns) === 4;
  let status = "completed";
  let anomalousReason = "";
  if (outcome === "time expired" && timedOut) status = "expired";
  else if (outcome === "completed" && (!hasFourTurns || timedOut)) {
    status = "anomalous";
    anomalousReason = !hasFourTurns
      ? `Completion claimed with ${session.completed_turns} of 4 turns`
      : "Completion claimed after server expiry";
  } else if (outcome === "completed" && hasFourTurns) status = "completed";
  else if (!["completed", "time expired"].includes(outcome)) {
    status = "anomalous";
    anomalousReason = "Unknown completion outcome";
  }
  await checked(db.from("scenario_sessions").update({
    status,
    outcome,
    anomalous_reason: anomalousReason || null,
    updated_at: new Date().toISOString()
  }).eq("session_id", sessionId));
  if (status === "anomalous" || status === "expired") {
    return { daily_score: 0, history: await getTraineeHistory(db, user.trainee_id), anomalous_reason: anomalousReason || "Timer expired" };
  }
  const wpm = 0;
  const accuracy = finiteNumber(body.accuracy ?? 0, "Accuracy", 0, 100);
  const typingErrors = finiteNumber(body.typing_errors ?? 0, "Character differences", 0, 100000);
  const durationSeconds = finiteNumber(body.duration_seconds ?? 0, "Duration", 0, 86400);
  const timerMinutes = finiteNumber(body.timer_minutes ?? 0, "Timer duration", 0, 60);
  const row = {
    session_date: new Date().toISOString().slice(0, 10),
    trainee_id: user.trainee_id,
    full_name: user.full_name,
    room_code: user.room_code,
    team_name: user.team_name,
    department: user.department,
    trainer_id: user.trainer_id,
    scenario_id: scenarioId,
    wpm: wpm,
    accuracy,
    typing_errors: typingErrors,
    duration_seconds: durationSeconds,
    timer_minutes: timerMinutes,
    score: accuracy,
    scenario_session_id: sessionId,
    completed_turns: 4,
    verification_status: "verified",
    anomalous_reason: null
  };
  await checked(db.from("results_log").insert(row));
  const history = await getTraineeHistory(db, user.trainee_id);
  return { daily_score: traineeDailySummary(history, user.target_wpm)?.daily_score || 0, history, anomalous_reason: "" };
}

async function getTraineeHistory(db: SupabaseClient, traineeId: string) {
  return await checked<any[]>(db.from("results_log").select(resultFields)
    .eq("trainee_id", traineeId).order("created_at", { ascending: false }).limit(500));
}

function isPrivilegedRole(role: unknown): boolean {
  return role === "admin" || role === "site_manager";
}

async function customScenarios(db: SupabaseClient, department?: string) {
  let query = db.from("custom_scenarios").select(scenarioFields).order("created_at", { ascending: false });
  if (department) query = query.eq("dept", department);
  return await checked<any[]>(query);
}

async function loadState(db: SupabaseClient, claims: Record<string, unknown>) {
  if (claims.type === "trainee") {
    const trainee = await traineeById(db, String(claims.trainee_id));
    const now = new Date();
    const lastReminder = trainee.last_talabat_reminder_at ? Date.parse(trainee.last_talabat_reminder_at) : 0;
    const shouldRemind = !trainee.talabat_email && (!lastReminder || now.getTime() - lastReminder >= 3 * 86400000);
    if (shouldRemind) {
      trainee.last_talabat_reminder_at = now.toISOString();
      await checked(db.from("trainees")
        .update({ last_talabat_reminder_at: trainee.last_talabat_reminder_at })
        .eq("trainee_id", trainee.trainee_id));
    }
    const [history, bank] = await Promise.all([
      checked<any[]>(db.from("results_log").select(resultFields)
        .eq("trainee_id", trainee.trainee_id).order("created_at", { ascending: false }).limit(500)),
      customScenarios(db, trainee.department)
    ]);
    return {
      mode: "trainee",
      user: {
        trainee_id: trainee.trainee_id, user_number: trainee.user_number, name: trainee.full_name, role: "agent",
        department: trainee.department, room_code: trainee.room_code, team_name: trainee.team_name,
        trainer_id: trainee.trainer_id, trainer_name: trainee.trainer_name,
        target_wpm: Number(trainee.target_wpm) || 40, work_email: trainee.work_email || "",
        phone_number: trainee.phone_number || "", talabat_email: trainee.talabat_email || "",
        talabat_email_reminder: shouldRemind
      },
      bank,
      myHistory: history,
      myToday: traineeDailySummary(history, trainee.target_wpm)
    };
  }

  const staff = claims.system_admin === true
    ? { staff_id: "system-admin", user_number: null, name: "System Admin", role: "admin", department: "ALL", active: true, access_restricted: false }
    : await staffById(db, String(claims.staff_id));
  const canManageAll = isPrivilegedRole(staff.role);
  const isPrimaryAdmin = claims.system_admin === true;
  let roomQuery = db.from("batch_rooms").select("*").order("created_at", { ascending: false });
  if (!canManageAll) roomQuery = roomQuery.eq("trainer_id", staff.staff_id);
  const [rooms, bank, staffList] = await Promise.all([
    checked<any[]>(roomQuery),
    customScenarios(db),
    canManageAll
      ? (() => {
        let query = db.from("staff")
          .select("staff_id,user_number,name,role,department,active,access_restricted,created_at")
          .order("name");
        if (!isPrimaryAdmin) query = query.eq("role", "trainer");
        return checked<any[]>(query);
      })()
      : Promise.resolve([])
  ]);
  const roomCodes = rooms.map(room => room.room_code);
  let trainees: any[] = [];
  let logs: any[] = [];
  if (canManageAll) {
    const [traineeRows, resultRows] = await Promise.all([
      checked<any[]>(db.from("trainees").select(traineeFields).order("joined_at", { ascending: false })),
      checked<any[]>(db.from("results_log").select(resultFields).order("created_at", { ascending: false }).limit(2000))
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
    user: {
      staff_id: staff.staff_id, name: staff.name, role: staff.role,
      user_number: staff.user_number, is_primary_admin: isPrimaryAdmin,
      department: staff.department || "Customer Care", target_wpm: 40
    },
    rooms, trainees, recentLogs: logs, daily: logs, staff: staffList, bank
  };
}

async function issueState(db: SupabaseClient, claims: Record<string, unknown>) {
  return { session_token: await signSession(claims), state: await loadState(db, claims) };
}

async function handleTraineeLogin(db: SupabaseClient, body: Record<string, unknown>, request: Request) {
  const nationalId = text(body.national_id, "National ID", 14);
  if (!/^\d{14}$/.test(nationalId)) fail(400, "National ID must be exactly 14 digits.");
  await rateLimit(request, "trainee-login");
  let trainee = await checked<any>(db.from("trainees").select(traineeFields)
    .eq("national_id", nationalId).maybeSingle());
  if (!trainee) {
    const roomCode = text(body.room_code, "Room Code", 32).toUpperCase();
    const fullName = text(body.full_name, "Full Name", 160);
    const workEmail = emailValue(body.work_email, "Personal / Work Email", true);
    const phoneNumber = text(body.phone_number, "Phone Number", 32);
    const normalizedPhone = phoneNumber.replace(/[\s().-]/g, "");
    if (!/^\+?\d{7,15}$/.test(normalizedPhone)) fail(400, "Enter a valid phone number (7 to 15 digits).");
    const talabatEmail = emailValue(body.talabat_email, "Talabat Email");
    if (fullName.length < 3) fail(400, "Enter your full name to register.");
    const room = await checked<any>(db.from("batch_rooms").select("*")
      .eq("room_code", roomCode).eq("active", true).maybeSingle());
    if (!room) fail(400, "Room code is invalid or inactive.");
    const inserted = await db.from("trainees").insert({
      national_id: nationalId, full_name: fullName, room_code: room.room_code,
      team_name: room.team_name, department: room.department, trainer_id: room.trainer_id,
      trainer_name: room.trainer_name, work_email: workEmail, phone_number: normalizedPhone,
      talabat_email: talabatEmail, target_wpm: room.target_wpm || 40,
      active: true, access_restricted: false
    }).select(traineeFields).single();
    if (inserted.error) {
      if (inserted.error.code !== "23505") fail(500, "Could not register trainee. Check the Supabase schema and try again.");
      trainee = await checked<any>(db.from("trainees").select(traineeFields)
        .eq("national_id", nationalId).maybeSingle());
      if (!trainee) fail(409, "Trainee registration already exists. Try signing in again.");
    } else {
      trainee = inserted.data;
    }
  }
  if (!trainee.active) fail(403, "Trainee profile is inactive. Contact your trainer.");
  if (trainee.access_restricted) fail(403, "Trainee access is restricted. Contact your trainer.");
  return await issueState(db, { type: "trainee", trainee_id: trainee.trainee_id });
}

async function handleStaffLogin(db: SupabaseClient, body: Record<string, unknown>, request: Request) {
  const code = text(body.staff_code, "Staff code", 100);
  await rateLimit(request, "staff-login");
  const matches = await checked<any[]>(db.from("staff").select("staff_id,name,role,department,active,access_restricted")
    .eq("staff_code", code).limit(2));
  if (matches.length > 1) fail(409, "Staff code is ambiguous. Ask an admin to make staff codes unique.");
  let staff = matches[0] || null;
  if (staff && !staff.active) fail(403, "Staff account is inactive.");
  if (!staff && adminStaffCode && code === adminStaffCode) {
    return await issueState(db, {
      type: "staff", staff_id: "system-admin", role: "admin",
      name: "System Admin", department: "ALL", system_admin: true
    });
  }
  if (!staff) fail(401, "Invalid staff code.");
  return await issueState(db, { type: "staff", staff_id: staff.staff_id });
}

async function authorize(db: SupabaseClient, request: Request) {
  const claims = await readSession(request);
  if (claims.type === "trainee") return { claims, user: await traineeById(db, String(claims.trainee_id)) };
  if (claims.system_admin === true) {
    if (!adminStaffCode) fail(503, "Configure the ADMIN_STAFF_CODE Edge Function secret.");
    return {
      claims,
      user: { staff_id: "system-admin", name: "System Admin", role: "admin", department: "ALL", active: true }
    };
  }
  return { claims, user: await staffById(db, String(claims.staff_id)) };
}

function assertRole(user: Record<string, any>, role: string) {
  if (user.role !== role) fail(403, `${role === "admin" ? "Admin" : "Staff"} permission required.`);
}

async function saveResult(db: SupabaseClient, user: Record<string, any>, type: string, body: Record<string, unknown>) {
  fail(410, "Direct result saving is disabled. Complete a server-verified scenario session.");
  if (type !== "trainee") fail(403, "Only trainee training sessions are included in batch results.");
  const wpm = finiteNumber(body.wpm, "WPM", 0, 1000);
  const accuracy = finiteNumber(body.accuracy, "Accuracy", 0, 100);
  const typingErrors = finiteNumber(body.typing_errors ?? 0, "Typing errors", 0, 100000);
  const durationSeconds = finiteNumber(body.duration_seconds ?? 0, "Duration", 0, 86400);
  const timerMinutes = finiteNumber(body.timer_minutes ?? 0, "Timer duration", 0, 60);
  const scenarioId = text(body.scenario_id, "Scenario", 160);
  const department = type === "trainee"
    ? user.department
    : text(body.department, "Department", 32);
  if (!["Customer Care", "Universal"].includes(department)) fail(400, "Invalid department.");
  const row: Record<string, unknown> = {
    session_date: new Date().toISOString().slice(0, 10),
    trainee_id: type === "trainee" ? user.trainee_id : null,
    full_name: user.full_name || user.name,
    room_code: user.room_code || "STAFF_DEMO",
    team_name: user.team_name || "Trainer Demo",
    department,
    trainer_id: user.trainer_id,
    scenario_id: scenarioId,
    wpm, accuracy, typing_errors: typingErrors,
    duration_seconds: durationSeconds, timer_minutes: timerMinutes
  };
  const targetWpm = Number(user.target_wpm) || 40;
  row.score = Number(Math.min(100, Math.min(wpm / targetWpm, 1.15) * 60 + (accuracy / 100) * 40).toFixed(1));
  await checked(db.from("results_log").insert(row));
  const history = await checked<any[]>(db.from("results_log").select(resultFields)
    .eq("trainee_id", user.trainee_id).order("created_at", { ascending: false }).limit(500));
  const todayRows = history.filter(item => item.session_date === row.session_date);
  return { daily_score: traineeDailySummary(todayRows, targetWpm)?.daily_score || 0, history };
}

function traineeDailySummary(rows: any[], targetWpm: unknown) {
  const today = new Date().toISOString().slice(0, 10);
  const todayRows = rows.filter(row => row.session_date === today);
  if (!todayRows.length) return null;
  const avgWpm = todayRows.reduce((sum, item) => sum + Number(item.wpm || 0), 0) / todayRows.length;
  const avgAccuracy = todayRows.reduce((sum, item) => sum + Number(item.accuracy || 0), 0) / todayRows.length;
  const target = Number(targetWpm) || 40;
  return {
    daily_score: Number(Math.min(100, Math.min(avgWpm / target, 1.15) * 60 + (avgAccuracy / 100) * 40).toFixed(1)),
    chats: todayRows.length, avg_wpm: avgWpm.toFixed(1), avg_acc: avgAccuracy.toFixed(1)
  };
}

function validateScenario(body: Record<string, unknown>) {
  const dept = text(body.dept, "Department", 32);
  const channel = text(body.channel, "Channel", 32);
  const lang = text(body.lang, "Language", 2);
  const driver = text(body.driver, "Topic", 160);
  const greeting = text(body.greeting, "Greeting", 2000);
  const partner = typeof body.partner === "string" ? body.partner.trim().slice(0, 160) : "";
  const turns = body.turns;
  if (!["Customer Care", "Universal"].includes(dept)) fail(400, "Invalid department.");
  if (!["customer_app", "rider", "vendor_portal", "godroid"].includes(channel)) fail(400, "Invalid channel.");
  if (!["AR", "EN"].includes(lang)) fail(400, "Invalid language.");
  if (!Array.isArray(turns) || turns.length !== 4) fail(400, "Scenario must have exactly four turns.");
  const validTurns = turns.map((turn: any) => ({
    incoming: text(turn?.incoming, "Incoming message", 2000),
    target: text(turn?.target, "Target reply", 3000)
  }));
  return { dept, channel, lang, driver, greeting, partner, turns: validTurns };
}

async function handleAction(request: Request, body: Record<string, unknown>) {
  const action = text(body.action, "Action", 80);

  if (action === "room-info") {
    const roomCode = text(body.room_code, "Room Code", 32).toUpperCase();
    const room = await checked<any>(adminDb.from("batch_rooms")
      .select("room_code,team_name,department,trainer_name,active")
      .eq("room_code", roomCode).eq("active", true).maybeSingle());
    return room || null;
  }
  if (action === "trainee-login") return await handleTraineeLogin(adminDb, body, request);
  if (action === "staff-login") return await handleStaffLogin(adminDb, body, request);

  const { claims, user } = await authorize(adminDb, request);
  if (action === "bootstrap") return await loadState(adminDb, claims);
  if (action === "start-scenario-session") {
    if (claims.type !== "trainee") fail(403, "Trainee session required.");
    return await startScenarioSession(adminDb, user, body);
  }
  if (action === "submit-scenario-turn") {
    if (claims.type !== "trainee") fail(403, "Trainee session required.");
    return await submitScenarioTurn(adminDb, user, body);
  }
  if (action === "complete-scenario-session") {
    if (claims.type !== "trainee") fail(403, "Trainee session required.");
    return await completeScenarioSession(adminDb, user, body);
  }
  if (action === "save-result") return await saveResult(adminDb, user, String(claims.type), body);

  if (action === "create-room" || action === "update-room") {
    if (claims.type !== "staff") fail(403, "Staff permission required.");
    const canManageAll = isPrivilegedRole(user.role);
    const roomCode = typeof body.room_code === "string" ? body.room_code.trim().toUpperCase() : "";
    const teamName = text(body.team_name, "Team name", 120);
    const targetWpm = finiteNumber(body.target_wpm, "Target WPM", 1, 300);
    const department = canManageAll
      ? text(body.department, "Department", 32)
      : user.department;
    if (!["Customer Care", "Universal"].includes(department)) fail(400, "Invalid department.");
    let trainerId = user.staff_id;
    let trainerName = user.name;
    if (canManageAll && body.trainer_id) {
      const trainer = await checked<any>(adminDb.from("staff")
        .select("staff_id,name,role,active,access_restricted").eq("staff_id", body.trainer_id).maybeSingle());
      if (!trainer || !trainer.active || trainer.access_restricted || trainer.role !== "trainer") {
        fail(400, "Choose an active, unrestricted trainer.");
      }
      trainerId = trainer.staff_id;
      trainerName = trainer.name;
    } else if (canManageAll) {
      fail(400, "Assign a trainer to this room.");
    }
    if (action === "create-room") {
      let candidate = roomCode || `RM-${crypto.getRandomValues(new Uint32Array(1))[0] % 9000 + 1000}`;
      if (!/^RM-\d{4}$/.test(candidate)) fail(400, "Room code must use RM-XXXX format.");
      const existing = await checked<any>(adminDb.from("batch_rooms").select("room_code").eq("room_code", candidate).maybeSingle());
      if (existing) fail(409, "That room code already exists.");
      await checked(adminDb.from("batch_rooms").insert({
        room_code: candidate, team_name: teamName, department, trainer_id: trainerId,
        trainer_name: trainerName, target_wpm: targetWpm, active: true
      }));
      return await loadState(adminDb, claims);
    }
    if (!/^RM-\d{4}$/.test(roomCode)) fail(400, "Invalid room code.");
    if (!canManageAll) {
      const ownedRoom = await checked<any>(adminDb.from("batch_rooms")
        .select("room_code").eq("room_code", roomCode).eq("trainer_id", user.staff_id).maybeSingle());
      if (!ownedRoom) fail(403, "You can only edit your own rooms.");
    }
    const updates: Record<string, unknown> = { team_name: teamName, target_wpm: targetWpm };
    if (canManageAll) Object.assign(updates, {
      department, trainer_id: trainerId, trainer_name: trainerName
    });
    let updateRoom = adminDb.from("batch_rooms").update(updates).eq("room_code", roomCode);
    if (!canManageAll) updateRoom = updateRoom.eq("trainer_id", user.staff_id);
    await checked(updateRoom);
    const traineeUpdates: Record<string, unknown> = { team_name: teamName, target_wpm: targetWpm };
    if (canManageAll) Object.assign(traineeUpdates, {
      department, trainer_id: trainerId, trainer_name: trainerName
    });
    let updateTrainees = adminDb.from("trainees").update(traineeUpdates).eq("room_code", roomCode);
    if (!canManageAll) updateTrainees = updateTrainees.eq("trainer_id", user.staff_id);
    await checked(updateTrainees);
    return await loadState(adminDb, claims);
  }

  if (action === "update-trainee-contact" || action === "update-own-contact") {
    const isOwnContact = action === "update-own-contact";
    if (isOwnContact && claims.type !== "trainee") fail(403, "Trainee session required.");
    if (!isOwnContact && (claims.type !== "staff" || !["trainer", "admin", "site_manager"].includes(user.role))) {
      fail(403, "Staff permission required.");
    }
    const traineeId = isOwnContact ? String(user.trainee_id) : text(body.trainee_id, "Trainee", 64);
    const updates: Record<string, string> = {};
    if (Object.hasOwn(body, "work_email")) updates.work_email = emailValue(body.work_email, "Personal / Work Email");
    if (Object.hasOwn(body, "phone_number")) {
      const phone = text(body.phone_number, "Phone Number", 32).replace(/[\s().-]/g, "");
      if (!/^\+?\d{7,15}$/.test(phone)) fail(400, "Enter a valid phone number (7 to 15 digits).");
      updates.phone_number = phone;
    }
    if (Object.hasOwn(body, "talabat_email")) updates.talabat_email = emailValue(body.talabat_email, "Talabat Email");
    if (!Object.keys(updates).length) fail(400, "Provide at least one contact field to update.");

    let update = adminDb.from("trainees").update(updates).eq("trainee_id", traineeId);
    if (isOwnContact) update = update.eq("trainee_id", user.trainee_id);
    else if (user.role === "trainer") update = update.eq("trainer_id", user.staff_id);
    const updated = await checked<any[]>(update.select("trainee_id"));
    if (!updated.length) fail(404, "Trainee not found in your rooms.");
    return await loadState(adminDb, claims);
  }

  if (action === "save-staff") {
    if (claims.type !== "staff" || !isPrivilegedRole(user.role)) fail(403, "Admin or Site Manager permission required.");
    const isPrimaryAdmin = claims.system_admin === true;
    const staffId = typeof body.staff_id === "string" ? body.staff_id : "";
    const name = text(body.name, "Name", 160);
    const code = typeof body.staff_code === "string" && body.staff_code.trim()
      ? text(body.staff_code, "Staff code", 100)
      : "";
    const role = text(body.role, "Role", 16).toLowerCase();
    const department = text(body.department, "Department", 32);
    if (!["admin", "site_manager", "trainer"].includes(role) ||
        !["Customer Care", "Universal", "ALL"].includes(department) ||
        (role === "trainer" && department === "ALL")) {
      fail(400, "Invalid staff role or department.");
    }
    if (!isPrimaryAdmin && role !== "trainer") {
      fail(403, "Only the main admin can create or manage Admin and Site Manager accounts.");
    }
    if (!staffId && !code) fail(400, "Staff code is required for a new account.");
    if (staffId) {
      const existing = await checked<any>(adminDb.from("staff")
        .select("staff_id,role").eq("staff_id", staffId).maybeSingle());
      if (!existing) fail(404, "Staff account not found.");
      if (!isPrimaryAdmin && existing.role !== "trainer") {
        fail(403, "Site Managers can only manage trainer accounts.");
      }
    }
    if (code) {
      let duplicateQuery = adminDb.from("staff").select("staff_id").eq("staff_code", code);
      if (staffId) duplicateQuery = duplicateQuery.neq("staff_id", staffId);
      if ((await checked<any[]>(duplicateQuery.limit(1))).length) fail(409, "Staff code is already assigned.");
    }
    if (staffId) {
      const updates: Record<string, string> = { name, role, department };
      if (code) updates.staff_code = code;
      await checked(adminDb.from("staff").update(updates).eq("staff_id", staffId));
    } else {
      await checked(adminDb.from("staff").insert({
        staff_id: `STF_${crypto.randomUUID().slice(0, 8)}`, name, role, department,
        staff_code: code, active: true, access_restricted: false
      }));
    }
    return await loadState(adminDb, claims);
  }

  if (action === "update-user-status") {
    if (claims.type !== "staff" || !isPrivilegedRole(user.role)) fail(403, "Admin or Site Manager permission required.");
    const userType = text(body.user_type, "User type", 16);
    const targetId = text(body.target_id, "User", 64);
    const updates: Record<string, unknown> = {};
    if (typeof body.active === "boolean") updates.active = body.active;
    if (typeof body.access_restricted === "boolean") updates.access_restricted = body.access_restricted;
    if (Object.keys(updates).length === 0 && body.user_number === undefined) {
      fail(400, "Choose an account status or user number to update.");
    }

    if (userType === "staff") {
      const target = await checked<any>(adminDb.from("staff")
        .select("staff_id,role").eq("staff_id", targetId).maybeSingle());
      if (!target) fail(404, "Staff account not found.");
      if (target.role !== "trainer" && claims.system_admin !== true) {
        fail(403, "Only the main admin can manage Admin and Site Manager accounts.");
      }
      if (target.staff_id === user.staff_id && claims.system_admin !== true) {
        fail(403, "You cannot restrict or deactivate your own account.");
      }
      if (body.user_number !== undefined) {
        const number = finiteNumber(body.user_number, "User number", 1, 2147483647);
        if (!Number.isInteger(number)) fail(400, "User number must be a whole number.");
        await checked(adminDb.rpc("set_app_user_number", {
          p_user_type: "staff", p_user_id: targetId, p_user_number: number
        }));
      }
      if (Object.keys(updates).length) {
        await checked(adminDb.from("staff").update(updates).eq("staff_id", targetId));
      }
    } else if (userType === "trainee") {
      const targetQuery = adminDb.from("trainees")
        .select("trainee_id,trainer_id").eq("trainee_id", targetId);
      const target = await checked<any>(targetQuery.maybeSingle());
      if (!target) fail(404, "Trainee account not found.");
      if (body.user_number !== undefined) {
        const number = finiteNumber(body.user_number, "User number", 1, 2147483647);
        if (!Number.isInteger(number)) fail(400, "User number must be a whole number.");
        await checked(adminDb.rpc("set_app_user_number", {
          p_user_type: "trainee", p_user_id: targetId, p_user_number: number
        }));
      }
      if (Object.keys(updates).length) {
        await checked(adminDb.from("trainees").update(updates).eq("trainee_id", targetId));
      }
    } else {
      fail(400, "Invalid user type.");
    }
    return await loadState(adminDb, claims);
  }

  if (action === "save-scenario") {
    if (claims.type !== "staff") fail(403, "Staff permission required.");
    const scenario = validateScenario(body);
    if (user.role === "trainer" && user.department !== "ALL" && scenario.dept !== user.department) {
      fail(403, "Trainers can only add scenarios for their assigned department.");
    }
    await checked(adminDb.from("custom_scenarios").insert({
      id: `CUSTOM_${crypto.randomUUID()}`, ...scenario
    }));
    return await loadState(adminDb, claims);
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
    return response(request, result);
  } catch (error) {
    if (!(error instanceof ApiError)) {
      console.error("app-api unexpected failure", error instanceof Error ? error.message : String(error));
    }
    const status = error instanceof ApiError ? error.status : 500;
    const message = error instanceof ApiError ? error.message : "The request failed. Check Edge Function configuration and database migrations.";
    return response(request, { error: message }, status);
  }
});
