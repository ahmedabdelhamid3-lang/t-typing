// Scenario-session state machine. Storage and scenario lookup are injected so tests can run it with mocks.
import {
  ALLOWED_DURATIONS, TURNS_PER_SESSION, assessAnomalies, averageAccuracy, cairoDate,
  decideOutcome, scoreForStatus, scoreTurn
} from "./logic.ts";
import type { TurnRecord } from "./logic.ts";

export class ApiError extends Error {
  status: number;
  data: Record<string, unknown> | undefined;
  constructor(status: number, message: string, data?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

export function fail(status: number, message: string, data?: Record<string, unknown>): never {
  throw new ApiError(status, message, data);
}

export interface SessionRow {
  session_id: string;
  trainee_id: string;
  scenario_id: string;
  department: string;
  duration_seconds: number;
  started_at: string;
  expires_at: string;
  completed_turns: number;
  status: string;
  outcome?: string | null;
  anomalous_reason?: string | null;
}

export interface TurnRow extends TurnRecord {
  session_id: string;
  submitted_at: string;
  typed_text: string;
  edit_distance: number;
}

export interface ResultRow {
  [key: string]: unknown;
  scenario_session_id: string;
  verification_status: string;
  completed_turns: number;
  accuracy: number;
  score: number;
  anomalous_reason: string | null;
}

export interface Scenario {
  id: string;
  dept: string;
  lang?: string;
  turns: { incoming: string; target: string }[];
}

export interface TraineeInfo {
  trainee_id: string;
  full_name: string;
  room_code: string;
  team_name: string;
  department: string;
  trainer_id: string | null;
  access_restricted?: boolean;
}

export interface SessionStore {
  getSession(sessionId: string, traineeId: string): Promise<SessionRow | null>;
  listOpenSessions(traineeId: string): Promise<SessionRow[]>;
  listExpiredOpenSessions(nowIso: string, traineeId?: string, limit?: number): Promise<SessionRow[]>;
  /** Must throw ApiError(409) when the trainee already has an open session (unique index). */
  insertSession(row: Omit<SessionRow, "session_id">): Promise<SessionRow>;
  /** Conditional update; returns false when the guard did not match. */
  updateSession(
    sessionId: string, patch: Record<string, unknown>,
    guard?: { statusIn?: string[]; completedTurns?: number }
  ): Promise<boolean>;
  getTurns(sessionId: string): Promise<TurnRow[]>;
  /** Returns false when (session, turn_index) already exists. */
  insertTurn(row: TurnRow): Promise<boolean>;
  getResult(sessionId: string): Promise<ResultRow | null>;
  /** Idempotent on scenario_session_id: returns the stored row (existing one wins). */
  insertResult(row: ResultRow): Promise<ResultRow>;
}

export interface Deps {
  store: SessionStore;
  getScenario(id: string): Promise<Scenario | null>;
  now(): number;
}

const OPEN_STATUSES = ["created", "active"];

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

async function loadOwnedSession(deps: Deps, trainee: TraineeInfo, sessionId: string, scenarioId: string) {
  const session = await deps.store.getSession(sessionId, trainee.trainee_id);
  if (!session) fail(404, "Scenario session not found.");
  if (session.scenario_id !== scenarioId) fail(409, "Scenario changed during an active session.");
  return session;
}

/** Single place that closes a session and persists its result row. Safe to call twice. */
export async function finalizeSession(
  deps: Deps, trainee: TraineeInfo, session: SessionRow,
  status: "completed" | "expired" | "anomalous" | "abandoned", reason: string, outcome: string
): Promise<ResultRow | null> {
  const nowMs = deps.now();
  const turns = await deps.store.getTurns(session.session_id);
  const patch: Record<string, unknown> = {
    status, outcome, anomalous_reason: reason || null, updated_at: iso(nowMs)
  };
  const closed = await deps.store.updateSession(session.session_id, patch, { statusIn: OPEN_STATUSES });
  if (!closed) {
    // Someone else (another request or the sweeper) finalized it first.
    return await deps.store.getResult(session.session_id);
  }
  if (status === "abandoned" && turns.length === 0) return null;

  const accuracy = averageAccuracy(turns);
  const flags = status === "completed" || status === "expired" ? assessAnomalies(turns) : [];
  let verification: string = status === "completed" ? (flags.length ? "flagged" : "verified") : status;
  const reasons = [reason, ...flags].filter(Boolean);
  const startedMs = Date.parse(session.started_at);
  const expiresMs = Date.parse(session.expires_at);
  const endMs = Math.min(nowMs, expiresMs);
  const durationSeconds = Math.max(0, Math.round((endMs - startedMs) / 1000));
  const completedTurns = Math.min(session.completed_turns, TURNS_PER_SESSION);
  const row: ResultRow = {
    session_date: cairoDate(nowMs),
    trainee_id: trainee.trainee_id,
    full_name: trainee.full_name,
    room_code: trainee.room_code,
    team_name: trainee.team_name,
    department: trainee.department,
    trainer_id: trainee.trainer_id,
    scenario_id: session.scenario_id,
    wpm: 0,
    accuracy,
    typing_errors: turns.reduce((sum, turn) => sum + Number(turn.edit_distance || 0), 0),
    duration_seconds: durationSeconds,
    timer_minutes: Math.round(session.duration_seconds / 60),
    score: scoreForStatus(verification, accuracy, completedTurns),
    scenario_session_id: session.session_id,
    completed_turns: completedTurns,
    verification_status: verification,
    anomalous_reason: reasons.length ? reasons.join("; ") : null
  };
  return await deps.store.insertResult(row);
}

/** Closes sessions whose server expiry passed (genuine timeouts become partial results). */
export async function sweepExpired(deps: Deps, trainee: TraineeInfo): Promise<void> {
  const due = await deps.store.listExpiredOpenSessions(iso(deps.now()), trainee.trainee_id, 20);
  for (const session of due) {
    await finalizeSession(deps, trainee, session, "expired", "Timer expired", "time expired");
  }
}

export async function startSession(deps: Deps, trainee: TraineeInfo, body: Record<string, unknown>) {
  if (trainee.access_restricted) {
    fail(403, "Your account is restricted: you can sign in and review results but cannot start new sessions. Contact your trainer.");
  }
  const scenarioId = String(body.scenario_id || "").trim();
  const duration = Number(body.duration_seconds);
  if (!scenarioId || scenarioId.length > 160) fail(400, "Scenario is invalid.");
  if (!ALLOWED_DURATIONS.includes(duration)) fail(400, "Timer duration must be 1, 2, 3, or 5 minutes.");
  const scenario = await deps.getScenario(scenarioId);
  if (!scenario) fail(404, "Scenario does not exist.");
  if (scenario.dept !== trainee.department) fail(403, "This scenario is not assigned to your department.");

  const nowMs = deps.now();
  for (const open of await deps.store.listOpenSessions(trainee.trainee_id)) {
    if (Date.parse(open.expires_at) <= nowMs) {
      await finalizeSession(deps, trainee, open, "expired", "Timer expired", "time expired");
    } else {
      await finalizeSession(deps, trainee, open, "abandoned", "Replaced by a newer session", "abandoned");
    }
  }
  const inserted = await deps.store.insertSession({
    trainee_id: trainee.trainee_id,
    scenario_id: scenarioId,
    department: trainee.department,
    duration_seconds: duration,
    started_at: iso(nowMs),
    expires_at: iso(nowMs + duration * 1000),
    completed_turns: 0,
    status: "active"
  });
  return { session_id: inserted.session_id, started_at: inserted.started_at, expires_at: inserted.expires_at, server_now: iso(nowMs) };
}

function cleanSignals(raw: unknown) {
  const source = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const count = (value: unknown) => Math.max(0, Math.min(1000, Math.floor(Number(value) || 0)));
  return { large_jump: count(source.large_jump), blocked_paste: count(source.blocked_paste) };
}

export async function submitTurn(deps: Deps, trainee: TraineeInfo, body: Record<string, unknown>) {
  const sessionId = String(body.session_id || "");
  const scenarioId = String(body.scenario_id || "");
  const turnIndex = Number(body.turn_index);
  const typed = typeof body.typed === "string" ? body.typed.trim() : "";
  if (!sessionId || !scenarioId) fail(400, "Session and scenario are required.");
  if (!Number.isInteger(turnIndex) || turnIndex < 1 || turnIndex > TURNS_PER_SESSION) fail(400, "Turn is invalid.");
  if (!typed || typed.length > 4000) fail(400, "Typed reply is required (max 4000 characters).");

  const session = await loadOwnedSession(deps, trainee, sessionId, scenarioId);
  const nowMs = deps.now();
  const turns = await deps.store.getTurns(sessionId);

  // Network retry of a turn that was already stored: answer idempotently.
  const stored = turns.find(turn => turn.turn_index === turnIndex);
  if (stored) {
    if (stored.typed_text !== typed) fail(409, "That turn was already submitted with different text.");
    const result = session.completed_turns === TURNS_PER_SESSION ? await deps.store.getResult(sessionId) : null;
    return { completed: session.completed_turns === TURNS_PER_SESSION, completed_turns: session.completed_turns, result, server_now: iso(nowMs), repeated: true };
  }
  if (!OPEN_STATUSES.includes(session.status)) fail(409, "Scenario session is no longer active.");

  if (nowMs >= Date.parse(session.expires_at)) {
    const result = await finalizeSession(deps, trainee, session, "expired", "Timer expired", "time expired");
    fail(409, "Scenario timer expired.", { expired: true, result });
  }
  const expectedTurn = session.completed_turns + 1;
  if (turnIndex !== expectedTurn) {
    const reason = `Expected turn ${expectedTurn}, received turn ${turnIndex}`;
    const result = await finalizeSession(deps, trainee, session, "anomalous", reason, "anomalous");
    fail(409, "Turn sequence is invalid. This session was closed and flagged.", { result });
  }

  const scenario = await deps.getScenario(session.scenario_id);
  const target = scenario?.turns?.[turnIndex - 1]?.target;
  if (!scenario || typeof target !== "string") fail(500, "Scenario content is unavailable on the server.");
  const scored = scoreTurn(target, typed);
  const previousMs = turnIndex === 1
    ? Date.parse(session.started_at)
    : Date.parse(turns.find(turn => turn.turn_index === turnIndex - 1)?.submitted_at || session.started_at);

  const inserted = await deps.store.insertTurn({
    session_id: sessionId,
    turn_index: turnIndex,
    submitted_at: iso(nowMs),
    typed_text: typed,
    accuracy: scored.accuracy,
    edit_distance: scored.distance,
    char_count: scored.chars,
    elapsed_ms: Math.max(0, nowMs - previousMs),
    client_signals: cleanSignals(body.signals)
  });
  if (!inserted) fail(409, "That turn was already submitted.");
  const advanced = await deps.store.updateSession(
    sessionId, { completed_turns: turnIndex, updated_at: iso(nowMs) },
    { statusIn: OPEN_STATUSES, completedTurns: session.completed_turns }
  );
  if (!advanced) fail(409, "Session changed while submitting this turn. Reload and try again.");

  if (turnIndex < TURNS_PER_SESSION) {
    return { completed: false, completed_turns: turnIndex, server_now: iso(nowMs), accuracy: scored.accuracy };
  }
  const result = await finalizeSession(
    deps, trainee, { ...session, completed_turns: turnIndex }, "completed", "", "completed");
  return { completed: true, completed_turns: turnIndex, result, server_now: iso(nowMs) };
}

export async function completeSession(deps: Deps, trainee: TraineeInfo, body: Record<string, unknown>) {
  const sessionId = String(body.session_id || "");
  const scenarioId = String(body.scenario_id || "");
  const claimed = String(body.outcome || "").trim().slice(0, 40);
  if (!sessionId || !scenarioId || !claimed) fail(400, "Session, scenario and outcome are required.");
  const session = await loadOwnedSession(deps, trainee, sessionId, scenarioId);

  if (["anomalous", "expired", "abandoned"].includes(session.status)) {
    const result = await deps.store.getResult(sessionId);
    fail(409, `Session was already closed as ${session.status}.`, { result });
  }
  if (session.status === "completed") {
    // Double complete: idempotent, return what was saved at turn 4.
    return { result: await deps.store.getResult(sessionId), repeated: true, server_now: iso(deps.now()) };
  }
  const decision = decideOutcome({
    outcome: claimed, completedTurns: session.completed_turns,
    nowMs: deps.now(), expiresMs: Date.parse(session.expires_at)
  });
  const result = await finalizeSession(deps, trainee, session, decision.status, decision.reason, claimed);
  return { result, server_now: iso(deps.now()) };
}
