// Run with: node --test tests/   (Node 22.18+/24) or: deno test -A tests/
import test from "node:test";
import assert from "node:assert/strict";
import {
  ApiError, completeSession, startSession, submitTurn, sweepExpired
} from "../supabase/functions/app-api/engine.ts";
import type {
  Deps, ResultRow, Scenario, SessionRow, SessionStore, TraineeInfo, TurnRow
} from "../supabase/functions/app-api/engine.ts";
import { decideOutcome, scoreTurn } from "../supabase/functions/app-api/logic.ts";

const T0 = Date.parse("2026-12-03T10:00:00Z");
const targets = ["alpha reply number one", "bravo reply number two", "charlie reply number three", "delta reply number four"];
const scenario: Scenario = {
  id: "CC_TEST", dept: "Customer Care",
  turns: targets.map(target => ({ incoming: "hi", target }))
};
const trainee: TraineeInfo = {
  trainee_id: "t-1", full_name: "Test Trainee", room_code: "RM-TEST0001",
  team_name: "Wave 1", department: "Customer Care", trainer_id: "STF_1"
};

/** In-memory SessionStore with the same guarantees as the SQL constraints. */
function makeWorld() {
  const clock = { now: T0 };
  const sessions = new Map<string, SessionRow>();
  const turns: TurnRow[] = [];
  const results = new Map<string, ResultRow>();
  let counter = 0;
  const store: SessionStore = {
    async getSession(id, traineeId) {
      const row = sessions.get(id);
      return row && row.trainee_id === traineeId ? { ...row } : null;
    },
    async listOpenSessions(traineeId) {
      return [...sessions.values()].filter(row => row.trainee_id === traineeId && ["created", "active"].includes(row.status)).map(row => ({ ...row }));
    },
    async listExpiredOpenSessions(nowIso, traineeId) {
      return [...sessions.values()].filter(row => (!traineeId || row.trainee_id === traineeId) &&
        ["created", "active"].includes(row.status) && Date.parse(row.expires_at) <= Date.parse(nowIso)).map(row => ({ ...row }));
    },
    async insertSession(row) {
      const open = [...sessions.values()].some(item => item.trainee_id === row.trainee_id && ["created", "active"].includes(item.status));
      if (open) throw new ApiError(409, "Another session is already active.");
      const created = { ...row, session_id: `s-${++counter}` } as SessionRow;
      sessions.set(created.session_id, created);
      return { ...created };
    },
    async updateSession(id, patch, guard) {
      const row = sessions.get(id);
      if (!row) return false;
      if (guard?.statusIn && !guard.statusIn.includes(row.status)) return false;
      if (guard?.completedTurns !== undefined && row.completed_turns !== guard.completedTurns) return false;
      Object.assign(row, patch);
      return true;
    },
    async getTurns(id) { return turns.filter(turn => turn.session_id === id).map(turn => ({ ...turn })); },
    async insertTurn(row) {
      if (turns.some(turn => turn.session_id === row.session_id && turn.turn_index === row.turn_index)) return false;
      turns.push({ ...row });
      return true;
    },
    async getResult(id) { return results.get(id) ?? null; },
    async insertResult(row) {
      const existing = results.get(row.scenario_session_id);
      if (existing) return existing;
      results.set(row.scenario_session_id, row);
      return row;
    }
  };
  const deps: Deps = {
    store,
    now: () => clock.now,
    getScenario: async id => (id === scenario.id ? scenario : null)
  };
  return { clock, sessions, turns, results, deps };
}

async function begin(world: ReturnType<typeof makeWorld>, seconds = 120) {
  const started = await startSession(world.deps, trainee, { scenario_id: scenario.id, duration_seconds: seconds });
  return started.session_id as string;
}

/** Types every turn with `perTurnMs` between them. Reply is the exact target unless `typed` overrides. */
async function playTurns(world: ReturnType<typeof makeWorld>, sessionId: string, count: number, perTurnMs: number | number[], typed?: (index: number) => string) {
  let last: any;
  for (let index = 1; index <= count; index++) {
    world.clock.now += Array.isArray(perTurnMs) ? perTurnMs[index - 1] : perTurnMs;
    last = await submitTurn(world.deps, trainee, {
      session_id: sessionId, scenario_id: scenario.id, turn_index: index,
      typed: typed ? typed(index) : targets[index - 1]
    });
  }
  return last;
}

async function rejection(promise: Promise<unknown>): Promise<ApiError> {
  try { await promise; } catch (error) { assert.ok(error instanceof ApiError, String(error)); return error; }
  assert.fail("expected the call to be rejected");
}

test("honest full run is verified, accuracy-based, and persisted at turn 4", async () => {
  const world = makeWorld();
  const id = await begin(world);
  const final = await playTurns(world, id, 4, [14_000, 19_000, 23_000, 17_000], index => `${targets[index - 1]} `);
  assert.equal(final.completed, true);
  assert.equal(final.result.verification_status, "verified");
  assert.equal(final.result.completed_turns, 4);
  assert.equal(final.result.accuracy, 100);
  assert.equal(final.result.score, 100); // perfect trainee is 100, not 40
  assert.equal(final.result.duration_seconds, 73);
  assert.equal(final.result.timer_minutes, 2);
  assert.equal(world.results.size, 1);
});

test("completion claim with fewer than 4 turns is anomalous and never verified", async () => {
  const world = makeWorld();
  const id = await begin(world);
  await playTurns(world, id, 2, 15_000);
  const { result } = await completeSession(world.deps, trainee, { session_id: id, scenario_id: scenario.id, outcome: "completed" });
  assert.equal(result!.verification_status, "anomalous");
  assert.equal(result!.completed_turns, 2); // real count, not a hard-coded 4
  assert.equal(result!.score, 0);
  assert.match(String(result!.anomalous_reason), /2 of 4/);
});

test('"time expired" before the server expiry is anomalous (not saved as completed)', async () => {
  const world = makeWorld();
  const id = await begin(world, 120);
  await playTurns(world, id, 1, 10_000);
  world.clock.now += 30_000; // still 80s left on the server clock
  const { result } = await completeSession(world.deps, trainee, { session_id: id, scenario_id: scenario.id, outcome: "time expired" });
  assert.equal(result!.verification_status, "anomalous");
  assert.equal(world.sessions.get(id)!.status, "anomalous");
  assert.match(String(result!.anomalous_reason), /before the server expiry/);
});

test('genuine "time expired" is saved as a partial expired result with the real turn count', async () => {
  const world = makeWorld();
  const id = await begin(world, 60);
  await playTurns(world, id, 2, 10_000);
  world.clock.now = Date.parse(world.sessions.get(id)!.expires_at);
  const { result } = await completeSession(world.deps, trainee, { session_id: id, scenario_id: scenario.id, outcome: "time expired" });
  assert.equal(result!.verification_status, "expired");
  assert.equal(result!.completed_turns, 2);
  assert.equal(result!.score, 50); // 100% accuracy x 2/4 turns
  assert.equal(result!.duration_seconds, 240); // four one-minute turns
});

test("out-of-order turn closes the session as anomalous and persists it", async () => {
  const world = makeWorld();
  const id = await begin(world);
  const error = await rejection(submitTurn(world.deps, trainee, {
    session_id: id, scenario_id: scenario.id, turn_index: 3, typed: targets[2]
  }));
  assert.equal(error.status, 409);
  assert.equal(world.sessions.get(id)!.status, "anomalous");
  assert.equal(world.results.get(id)!.verification_status, "anomalous");
});

test("late turn after server expiry is rejected and the session is saved as expired", async () => {
  const world = makeWorld();
  const id = await begin(world, 60);
  await playTurns(world, id, 1, 10_000);
  world.clock.now = Date.parse(world.sessions.get(id)!.expires_at) + 1;
  const error = await rejection(submitTurn(world.deps, trainee, {
    session_id: id, scenario_id: scenario.id, turn_index: 2, typed: targets[1]
  }));
  assert.equal(error.status, 409);
  assert.equal((error.data as any).expired, true);
  assert.equal(world.results.get(id)!.verification_status, "expired");
  assert.equal(world.results.get(id)!.completed_turns, 1);
});

test("double complete is idempotent after a normal finish and rejected after expiry/anomaly", async () => {
  const world = makeWorld();
  const id = await begin(world);
  await playTurns(world, id, 4, 15_000);
  const again = await completeSession(world.deps, trainee, { session_id: id, scenario_id: scenario.id, outcome: "completed" });
  assert.equal((again as any).repeated, true);
  assert.equal(world.results.size, 1);

  const second = makeWorld();
  const expiredId = await begin(second, 60);
  second.clock.now = Date.parse(second.sessions.get(expiredId)!.expires_at);
  await completeSession(second.deps, trainee, { session_id: expiredId, scenario_id: scenario.id, outcome: "time expired" });
  const error = await rejection(completeSession(second.deps, trainee, { session_id: expiredId, scenario_id: scenario.id, outcome: "time expired" }));
  assert.equal(error.status, 409);
  assert.equal(second.results.size, 1);
});

test("impossibly fast session is saved as flagged with a reason", async () => {
  const world = makeWorld();
  const id = await begin(world);
  const final = await playTurns(world, id, 4, 400); // ~22 chars in 0.4s, every turn identical
  assert.equal(final.result.verification_status, "flagged");
  assert.match(String(final.result.anomalous_reason), /faster than a human/);
  assert.match(String(final.result.anomalous_reason), /Identical timing/);
  assert.match(String(final.result.anomalous_reason), /implausible/);
});

test("client-reported input jumps flag an otherwise normal run", async () => {
  const world = makeWorld();
  const id = await begin(world);
  world.clock.now += 20_000;
  await submitTurn(world.deps, trainee, { session_id: id, scenario_id: scenario.id, turn_index: 1, typed: targets[0], signals: { large_jump: 2 } });
  for (let index = 2; index <= 4; index++) {
    world.clock.now += 15_000 + index * 3_000;
    var last: any = await submitTurn(world.deps, trainee, { session_id: id, scenario_id: scenario.id, turn_index: index, typed: targets[index - 1] });
  }
  assert.equal(last.result.verification_status, "flagged");
  assert.match(String(last.result.anomalous_reason), /large single-input jump/);
});

test("server ignores client numbers and scores the typed text", async () => {
  const world = makeWorld();
  const id = await begin(world);
  const final = await playTurns(world, id, 4, 15_000, () => "totally wrong text here");
  assert.ok(final.result.accuracy < 60);
  assert.ok(final.result.typing_errors > 0);
});

test("one active session per trainee: a new start abandons the old one; unknown/foreign scenarios are refused", async () => {
  const world = makeWorld();
  const first = await begin(world);
  await playTurns(world, first, 1, 10_000);
  const second = await begin(world);
  assert.notEqual(first, second);
  assert.equal(world.sessions.get(first)!.status, "abandoned");
  assert.equal(world.results.get(first)!.verification_status, "abandoned");

  const missing = await rejection(startSession(world.deps, trainee, { scenario_id: "NOPE", duration_seconds: 60 }));
  assert.equal(missing.status, 404);
  const wrongDept = await rejection(startSession(world.deps, { ...trainee, department: "Universal" }, { scenario_id: scenario.id, duration_seconds: 60 }));
  assert.equal(wrongDept.status, 403);
  const restricted = await rejection(startSession(world.deps, { ...trainee, access_restricted: true }, { scenario_id: scenario.id, duration_seconds: 60 }));
  assert.equal(restricted.status, 403);
});

test("sweeper persists genuine timeouts even if the client never calls complete", async () => {
  const world = makeWorld();
  const id = await begin(world, 60);
  await playTurns(world, id, 1, 10_000);
  world.clock.now = Date.parse(world.sessions.get(id)!.expires_at) + 1;
  await sweepExpired(world.deps, trainee);
  assert.equal(world.results.get(id)!.verification_status, "expired");
});

test("an expired turn is recorded as a zero-accuracy skip and the following turn can finish", async () => {
  const world = makeWorld();
  const id = await begin(world, 60);
  world.clock.now += 60_000;
  const skipped = await submitTurn(world.deps, trainee, {
    session_id: id, scenario_id: scenario.id, turn_index: 1, typed: "", timed_out: true
  });
  assert.equal((skipped as any).completed, false);
  assert.equal((skipped as any).timed_out, true);
  assert.equal(world.turns[0].accuracy, 0);
  assert.equal(world.turns[0].edit_distance, targets[0].length);
  world.clock.now += 20_000;
  const next = await submitTurn(world.deps, trainee, {
    session_id: id, scenario_id: scenario.id, turn_index: 2, typed: targets[1]
  });
  assert.equal((next as any).completed, false);
  assert.equal(world.sessions.get(id)!.completed_turns, 2);
  assert.equal(world.results.size, 0);
});

test("a reply arriving after its turn deadline is discarded without closing the session", async () => {
  const world = makeWorld();
  const id = await begin(world, 60);
  world.clock.now += 60_001;
  const response = await submitTurn(world.deps, trainee, {
    session_id: id, scenario_id: scenario.id, turn_index: 1, typed: targets[0]
  });
  assert.equal((response as any).timed_out, true);
  assert.equal(world.turns[0].typed_text, "");
  assert.equal(world.sessions.get(id)!.status, "active");
  assert.equal(world.sessions.get(id)!.completed_turns, 1);
});

test("all four turns may complete after a timeout and the result preserves timeout progress", async () => {
  const world = makeWorld();
  const id = await begin(world, 60);
  world.clock.now += 60_000;
  await submitTurn(world.deps, trainee, {
    session_id: id, scenario_id: scenario.id, turn_index: 1, typed: "", timed_out: true
  });
  for (let index = 2; index <= 4; index++) {
    world.clock.now += 15_000;
    var final: any = await submitTurn(world.deps, trainee, {
      session_id: id, scenario_id: scenario.id, turn_index: index, typed: targets[index - 1]
    });
  }
  assert.equal(final.completed, true);
  assert.equal(final.result.verification_status, "expired");
  assert.equal(final.result.completed_turns, 4);
  assert.equal(final.result.timed_out_turns, 1);
  assert.equal(final.result.accuracy, 75);
  assert.equal(final.result.score, 75);
});

test("daily room test settings override client choices and are snapshotted for the session", async () => {
  const world = makeWorld();
  world.deps.getRoomTest = async () => ({
    test_date: "2026-12-03",
    scenario_id: scenario.id,
    language: "EN",
    timer_seconds: 60,
    rules: { instructions: "Use the approved reply." }
  });
  const started = await startSession(world.deps, trainee, {
    scenario_id: "CLIENT_CHOICE",
    duration_seconds: 300
  });
  assert.equal(started.turn_duration_seconds, 60);
  assert.equal(started.scenario_id, scenario.id);
  const session = world.sessions.get(String(started.session_id))!;
  assert.equal(session.duration_seconds, 60);
  assert.equal(session.room_test_date, "2026-12-03");
  assert.deepEqual(session.rules_snapshot, { instructions: "Use the approved reply." });
});

test("the room timer overrides a trainee's client-selected duration", async () => {
  const world = makeWorld();
  world.deps.getRoomTimer = async () => 180;
  const started = await startSession(world.deps, trainee, {
    scenario_id: scenario.id,
    duration_seconds: 60
  });
  assert.equal(started.turn_duration_seconds, 180);
  assert.equal(world.sessions.get(String(started.session_id))!.duration_seconds, 180);
});

test("a retried turn is idempotent but different text for the same turn is refused", async () => {
  const world = makeWorld();
  const id = await begin(world);
  world.clock.now += 10_000;
  const body = { session_id: id, scenario_id: scenario.id, turn_index: 1, typed: targets[0] };
  await submitTurn(world.deps, trainee, body);
  const retry = await submitTurn(world.deps, trainee, body);
  assert.equal((retry as any).repeated, true);
  const error = await rejection(submitTurn(world.deps, trainee, { ...body, typed: "something else" }));
  assert.equal(error.status, 409);
});

test("decision table covers every claim", () => {
  const base = { nowMs: 1000, expiresMs: 2000 };
  assert.equal(decideOutcome({ ...base, outcome: "completed", completedTurns: 4 }).status, "completed");
  assert.equal(decideOutcome({ ...base, outcome: "completed", completedTurns: 3 }).status, "anomalous");
  assert.equal(decideOutcome({ ...base, nowMs: 2000, outcome: "completed", completedTurns: 4 }).status, "anomalous");
  assert.equal(decideOutcome({ ...base, outcome: "time expired", completedTurns: 4 }).status, "anomalous");
  assert.equal(decideOutcome({ ...base, nowMs: 2000, outcome: "time expired", completedTurns: 1 }).status, "expired");
  assert.equal(decideOutcome({ ...base, outcome: "whatever", completedTurns: 4 }).status, "anomalous");
});

test("Arabic normalisation: alef/yeh/teh-marbuta/tatweel/digits do not count as errors", () => {
  assert.equal(scoreTurn("أهلاً بك في طلبات 12", "اهلا بك فى طلبـات ١٢").accuracy, 100);
  assert.equal(scoreTurn("hello world", "hello   world ").accuracy, 100);
  assert.ok(scoreTurn("hello world", "hello wrld").accuracy > 85);
  assert.equal(scoreTurn("abc", "").accuracy, 0);
});
