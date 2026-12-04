// Pure helpers shared by the Edge Function and the Node/Deno tests. No Deno or network APIs here.

export const TURNS_PER_SESSION = 4;
export const ALLOWED_DURATIONS = [60, 120, 180, 300];
export const MIN_CHARS_FOR_SPEED_CHECK = 15;
export const MIN_MS_PER_CHAR = 60; // faster than ~16.7 chars/second is not human typing
export const IMPLAUSIBLE_PERFECT_CPS = 12; // sustained chars/second at 100% accuracy
export const IDENTICAL_TIMING_TOLERANCE_MS = 100;
export const COUNTED_STATUSES = ["verified", "unknown", "flagged", "expired"];

/** Arabic/English normalisation used before every comparison. Keep in sync with textutil.js (a test checks it). */
export function normalizeText(input: unknown): string {
  let value = String(input ?? "").normalize("NFC");
  value = value
    .replace(/[​-‏‪-‮⁦-⁩﻿]/g, "") // zero-width and bidi marks
    .replace(/[ً-ٰٟ]/g, "") // tashkeel
    .replace(/ـ/g, "") // tatweel
    .replace(/[آأإٱ]/g, "ا") // alef variants -> alef
    .replace(/[ىی]/g, "ي") // alef maksura / Farsi yeh -> yeh
    .replace(/ة/g, "ه") // teh marbuta -> heh
    .replace(/[٠-٩]/g, ch => String(ch.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, ch => String(ch.charCodeAt(0) - 0x06F0));
  return value.replace(/\s+/g, " ").trim();
}

export function levenshtein(left: string, right: string): number {
  const a = Array.from(left);
  const b = Array.from(right);
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
    }
    previous = current;
  }
  return previous[b.length];
}

export interface TurnScore {
  accuracy: number;
  distance: number;
  chars: number;
}

export function scoreTurn(target: string, typed: string): TurnScore {
  const a = normalizeText(target);
  const b = normalizeText(typed);
  if (!b.length) return { accuracy: 0, distance: Array.from(a).length, chars: 0 };
  const distance = levenshtein(a, b);
  const longest = Math.max(Array.from(a).length, Array.from(b).length, 1);
  const accuracy = Math.max(0, Number(((1 - distance / longest) * 100).toFixed(1)));
  return { accuracy, distance, chars: Array.from(b).length };
}

export type Outcome = "completed" | "expired" | "anomalous" | "abandoned";

export interface Decision {
  status: "completed" | "expired" | "anomalous";
  reason: string;
}

/**
 * Decision table for a client "complete" claim on a session that is still open.
 *
 *  claim          | completed_turns | server clock vs expires_at | result
 *  completed      | 4               | before expiry              | completed
 *  completed      | 4               | at/after expiry            | anomalous (claimed after expiry)
 *  completed      | < 4             | any                        | anomalous (claimed with n of 4)
 *  time expired   | any             | at/after expiry            | expired
 *  time expired   | any             | before expiry              | anomalous (claimed too early)
 *  anything else  | any             | any                        | anomalous (unknown outcome)
 */
export function decideOutcome(input: {
  outcome: string; completedTurns: number; nowMs: number; expiresMs: number;
}): Decision {
  const timedOut = input.nowMs >= input.expiresMs;
  if (input.outcome === "completed") {
    if (input.completedTurns !== TURNS_PER_SESSION) {
      return { status: "anomalous", reason: `Completion claimed with ${input.completedTurns} of ${TURNS_PER_SESSION} turns` };
    }
    if (timedOut) return { status: "anomalous", reason: "Completion claimed after server expiry" };
    return { status: "completed", reason: "" };
  }
  if (input.outcome === "time expired") {
    if (timedOut) return { status: "expired", reason: "Timer expired" };
    return { status: "anomalous", reason: "Time expiry claimed before the server expiry time" };
  }
  return { status: "anomalous", reason: "Unknown completion outcome" };
}

export interface TurnRecord {
  turn_index: number;
  accuracy: number;
  char_count: number;
  elapsed_ms: number;
  client_signals?: { large_jump?: number; blocked_paste?: number } | null;
}

/** Returns human-readable flags; an empty list means nothing suspicious. */
export function assessAnomalies(turns: TurnRecord[]): string[] {
  const flags: string[] = [];
  const ordered = [...turns].sort((a, b) => a.turn_index - b.turn_index);
  const fast = ordered.filter(turn =>
    turn.char_count >= MIN_CHARS_FOR_SPEED_CHECK && turn.elapsed_ms < turn.char_count * MIN_MS_PER_CHAR);
  if (fast.length) {
    flags.push(`Turn ${fast.map(turn => turn.turn_index).join(", ")} typed faster than a human can type`);
  }
  if (ordered.length >= 3) {
    const times = ordered.map(turn => turn.elapsed_ms);
    if (Math.max(...times) - Math.min(...times) <= IDENTICAL_TIMING_TOLERANCE_MS) {
      flags.push("Identical timing across turns");
    }
  }
  if (ordered.length) {
    const chars = ordered.reduce((sum, turn) => sum + turn.char_count, 0);
    const seconds = ordered.reduce((sum, turn) => sum + turn.elapsed_ms, 0) / 1000;
    const perfect = ordered.every(turn => turn.accuracy >= 99.95);
    if (perfect && chars >= 40 && seconds > 0 && chars / seconds > IMPLAUSIBLE_PERFECT_CPS) {
      flags.push("100% accuracy at an implausible typing speed");
    }
  }
  const jumps = ordered.reduce((sum, turn) => sum + Number(turn.client_signals?.large_jump || 0), 0);
  if (jumps > 0) flags.push(`Client reported ${jumps} large single-input jump(s)`);
  return flags;
}

export function averageAccuracy(turns: { accuracy: number }[]): number {
  if (!turns.length) return 0;
  return Number((turns.reduce((sum, turn) => sum + Number(turn.accuracy || 0), 0) / turns.length).toFixed(1));
}

/** Score stored in results_log. Accuracy-based only: a perfect run is 100. */
export function scoreForStatus(verification: string, accuracy: number, completedTurns: number): number {
  if (verification === "verified" || verification === "flagged") return accuracy;
  if (verification === "expired") return Number((accuracy * Math.min(completedTurns, TURNS_PER_SESSION) / TURNS_PER_SESSION).toFixed(1));
  return 0;
}

export function cairoDate(ms: number): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Cairo", year: "numeric", month: "2-digit", day: "2-digit"
  }).format(new Date(ms));
  return parts; // en-CA => YYYY-MM-DD
}

export function dailySummary(rows: Record<string, any>[], today: string) {
  const counted = rows.filter(row =>
    row.session_date === today && COUNTED_STATUSES.includes(String(row.verification_status || "unknown")));
  if (!counted.length) return null;
  const avgAccuracy = counted.reduce((sum, row) => sum + Number(row.accuracy || 0), 0) / counted.length;
  const avgScore = counted.reduce((sum, row) => sum + Number(row.score || 0), 0) / counted.length;
  return {
    daily_score: Number(avgScore.toFixed(1)),
    chats: counted.length,
    avg_acc: avgAccuracy.toFixed(1)
  };
}

/** Who may create/edit/deactivate a staff account. */
export function canManageStaffRole(actor: { system_admin: boolean; role: string }, targetRole: string): boolean {
  if (actor.system_admin) return true;
  if (actor.role === "admin" || actor.role === "co_admin") {
    return !["admin", "co_admin"].includes(targetRole);
  }
  if (actor.role === "site_manager") return targetRole === "trainer";
  return false;
}

export function secureRoomSuffix(random: (n: number) => number[], length = 8): string {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0/O/1/I/L
  return random(length).map(value => alphabet[value % alphabet.length]).join("");
}
