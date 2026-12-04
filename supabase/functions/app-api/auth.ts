// Staff authentication and authorisation rules. Pure and dependency-free (Web Crypto only), so the Edge Function and the
// Node/Deno tests share exactly the same code. Storage, HTTP and e-mail live in index.ts.

export const LOGIN_MODES = ["workspace", "password", "both"] as const;
export type LoginMode = typeof LOGIN_MODES[number];
export const STAFF_ROLES = ["admin", "co_admin", "site_manager", "trainer", "hr"] as const;
export const SCOPES = ["site", "all"] as const;

export const PBKDF2_ITERATIONS = 100000;
export const RESET_TTL_MS = 30 * 60 * 1000;
export const MAX_RESET_ATTEMPTS = 5;
export const MIN_PASSWORD_LENGTH = 10;
export const FORCED_CHANGE_SESSION_SECONDS = 15 * 60;
const SECRET_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789"; // no 0/O/1/I/l

// ---------------------------------------------------------------- small helpers
export function normalizeEmail(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

export function normalizeLoginMode(value: unknown): LoginMode {
  const mode = typeof value === "string" ? value.trim().toLowerCase() : "";
  return (LOGIN_MODES as readonly string[]).includes(mode) ? mode as LoginMode : "both";
}

export function loginMethodAllowed(mode: unknown, method: "workspace" | "password"): boolean {
  const normalized = normalizeLoginMode(mode);
  return normalized === "both" || normalized === method;
}

/** Authentication needs status "Active". Rows that predate the status column fall back to the active flag. */
export function isActiveStaff(row: { status?: unknown; active?: unknown } | null | undefined): boolean {
  if (!row) return false;
  if (typeof row.status === "string") return row.status === "Active" && row.active !== false;
  return row.active === true;
}

const b64 = (bytes: Uint8Array) => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
};
const unb64 = (value: string) => {
  const base64 = value.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(base64 + "=".repeat((4 - base64.length % 4) % 4));
  return Uint8Array.from(binary, character => character.charCodeAt(0));
};

export function constantTimeEqual(a: string, b: string): boolean {
  const left = new TextEncoder().encode(a);
  const right = new TextEncoder().encode(b);
  let diff = left.length ^ right.length;
  for (let i = 0; i < Math.max(left.length, right.length); i++) diff |= (left[i] ?? 0) ^ (right[i] ?? 0);
  return diff === 0;
}

/** Random secret (temporary password or reset code). `random` is injected so tests are deterministic. */
export function generateSecret(random: (n: number) => number[], length = 12): string {
  return random(length).map(value => SECRET_ALPHABET[value % SECRET_ALPHABET.length]).join("");
}

// ---------------------------------------------------------------- password hashing (PBKDF2-SHA256)
async function pbkdf2(password: string, salt: Uint8Array, iterations: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, 256);
  return new Uint8Array(bits);
}

export async function hashPassword(password: string, salt?: Uint8Array, iterations = PBKDF2_ITERATIONS): Promise<string> {
  const useSalt = salt ?? crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2-sha256$${iterations}$${b64(useSalt)}$${b64(await pbkdf2(password, useSalt, iterations))}`;
}

export async function verifyPassword(password: string, stored: string | null | undefined): Promise<boolean> {
  const parts = String(stored || "").split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2-sha256") return false;
  const iterations = Number(parts[1]);
  if (!Number.isInteger(iterations) || iterations < 1000 || iterations > 1000000) return false;
  const actual = b64(await pbkdf2(password, unb64(parts[2]), iterations));
  return constantTimeEqual(actual, parts[3]);
}

export function validateNewPassword(password: unknown, email: string): string | null {
  if (typeof password !== "string") return "Password is required.";
  if (password.length < MIN_PASSWORD_LENGTH) return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  if (password.length > 128) return "Password is too long.";
  if (/^\s|\s$/.test(password)) return "Password cannot start or end with a space.";
  const emailName = email.split("@")[0];
  if (emailName.length >= 4 && password.toLowerCase().includes(emailName)) return "Password cannot contain your email name.";
  if (!/[A-Za-z]/.test(password) || !/\d/.test(password)) return "Use letters and at least one number.";
  return null;
}

// ---------------------------------------------------------------- credential state machine
// These fields live in a server-private table (staff_credentials). They are never selected into profile responses and
// profile updates cannot reach them (see sanitizeProfileUpdate).
export interface Credentials {
  password_hash: string | null;
  must_change: boolean;        // set with an initial temporary password; cleared by a successful password change
  initial_consumed: boolean;   // the temporary password has already been used to sign in once
  credential_version: number;  // bumped on every password change/reset; sessions carry it
  reset_hash: string | null;
  reset_expires_at: string | null;
  reset_attempts: number;
}

export const emptyCredentials = (): Credentials => ({
  password_hash: null, must_change: false, initial_consumed: false, credential_version: 1,
  reset_hash: null, reset_expires_at: null, reset_attempts: 0
});

export type Failure = { ok: false; reason: string };

/** An admin issues a temporary password. It works for exactly one sign-in and forces a password change. */
export async function issueInitialPassword(
  current: Credentials | null, random: (n: number) => number[]
): Promise<{ plain: string; creds: Credentials }> {
  const plain = generateSecret(random, 12) + "7"; // always contains a digit
  const base = current ?? emptyCredentials();
  return {
    plain,
    creds: {
      ...base, password_hash: await hashPassword(plain), must_change: true, initial_consumed: false,
      credential_version: base.credential_version + 1, reset_hash: null, reset_expires_at: null, reset_attempts: 0
    }
  };
}

export type PasswordLogin =
  | { ok: true; creds: Credentials; forceChange: boolean }
  | Failure;

export async function passwordLogin(creds: Credentials | null, password: string): Promise<PasswordLogin> {
  if (!creds || !creds.password_hash) return { ok: false, reason: "no-password" };
  if (!(await verifyPassword(password, creds.password_hash))) return { ok: false, reason: "wrong-password" };
  if (creds.must_change) {
    if (creds.initial_consumed) return { ok: false, reason: "initial-password-used" };
    return { ok: true, forceChange: true, creds: { ...creds, initial_consumed: true } };
  }
  return { ok: true, forceChange: false, creds };
}

export type ChangeResult = { ok: true; creds: Credentials } | Failure;

/** `forced` = the session is the first-login password-change session (the current password was already consumed). */
export async function changePassword(
  creds: Credentials, input: { email: string; next: string; current?: string; forced: boolean }
): Promise<ChangeResult> {
  const invalid = validateNewPassword(input.next, input.email);
  if (invalid) return { ok: false, reason: invalid };
  if (!input.forced) {
    if (!creds.password_hash || !input.current || !(await verifyPassword(input.current, creds.password_hash))) {
      return { ok: false, reason: "Current password is incorrect." };
    }
  }
  if (creds.password_hash && (await verifyPassword(input.next, creds.password_hash))) {
    return { ok: false, reason: "Choose a password you have not used before." };
  }
  return {
    ok: true,
    creds: {
      ...creds, password_hash: await hashPassword(input.next), must_change: false, initial_consumed: true,
      credential_version: creds.credential_version + 1, reset_hash: null, reset_expires_at: null, reset_attempts: 0
    }
  };
}

async function hmacHex(secret: string, value: string): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return b64(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value))));
}

/** One-time reset code: stored only as a keyed hash, valid 30 minutes, replaces any earlier code. */
export async function issueResetCode(
  current: Credentials | null, random: (n: number) => number[], now: number, secret: string
): Promise<{ code: string; creds: Credentials }> {
  const code = generateSecret(random, 10);
  const base = current ?? emptyCredentials();
  return {
    code,
    creds: {
      ...base, reset_hash: await hmacHex(secret, `reset|${code}`),
      reset_expires_at: new Date(now + RESET_TTL_MS).toISOString(), reset_attempts: 0
    }
  };
}

/** Consumes the code on success, on expiry and after too many wrong guesses. */
export async function consumeResetCode(
  creds: Credentials, input: { code: string; next: string; email: string }, now: number, secret: string
): Promise<ChangeResult> {
  if (!creds.reset_hash || !creds.reset_expires_at) return { ok: false, reason: "invalid-code" };
  const cleared = { ...creds, reset_hash: null, reset_expires_at: null, reset_attempts: 0 };
  if (Date.parse(creds.reset_expires_at) <= now) return { ok: false, reason: "expired-code" };
  const matches = constantTimeEqual(await hmacHex(secret, `reset|${String(input.code || "").trim()}`), creds.reset_hash);
  if (!matches) {
    // The caller persists `creds` from a failure only through retryState (attempt counter / invalidation).
    return { ok: false, reason: creds.reset_attempts + 1 >= MAX_RESET_ATTEMPTS ? "code-locked" : "invalid-code" };
  }
  const invalid = validateNewPassword(input.next, input.email);
  if (invalid) return { ok: false, reason: invalid };
  return {
    ok: true,
    creds: {
      ...cleared, password_hash: await hashPassword(input.next), must_change: false, initial_consumed: true,
      credential_version: creds.credential_version + 1
    }
  };
}

/** State to persist after a failed reset attempt: count it, and burn the code once the limit is reached. */
export function afterFailedReset(creds: Credentials, reason: string): Credentials {
  if (reason === "expired-code" || reason === "code-locked" || creds.reset_attempts + 1 >= MAX_RESET_ATTEMPTS) {
    return { ...creds, reset_hash: null, reset_expires_at: null, reset_attempts: 0 };
  }
  return { ...creds, reset_attempts: creds.reset_attempts + 1 };
}

// ---------------------------------------------------------------- session tokens
export interface SessionClaims { type: string; exp: number; [key: string]: unknown }

export async function signToken(secret: string, claims: Record<string, unknown>, now: number, ttlSeconds: number): Promise<string> {
  const payload = b64(new TextEncoder().encode(JSON.stringify({ ...claims, exp: Math.floor(now / 1000) + ttlSeconds })));
  return `${payload}.${await hmacHex(secret, `session|${payload}`)}`;
}

export async function verifyToken(secret: string, token: string, now: number): Promise<SessionClaims | null> {
  const [payload, signature, extra] = String(token || "").split(".");
  if (!payload || !signature || extra) return null;
  if (!constantTimeEqual(await hmacHex(secret, `session|${payload}`), signature)) return null;
  let claims: SessionClaims;
  try { claims = JSON.parse(new TextDecoder().decode(unb64(payload))); } catch { return null; }
  if (!claims || typeof claims !== "object" || Number(claims.exp) <= Math.floor(now / 1000)) return null;
  return claims;
}

/** Re-checks a verified token against the live staff row on every request (reloads included). */
export function sessionStillValid(
  claims: SessionClaims, staff: { status?: unknown; active?: unknown } | null, creds: Credentials | null
): boolean {
  if (claims.type !== "staff" || !isActiveStaff(staff)) return false;
  return Number(claims.cv) === (creds?.credential_version ?? 1);
}

/** A first-login session may only set a new password. */
export function actionAllowedForSession(claims: { scope?: unknown }, action: string): boolean {
  if (claims.scope !== "change-password") return true;
  return action === "change-password" || action === "bootstrap";
}

// ---------------------------------------------------------------- Google Workspace sign-in
export function workspaceEmailFromTokenInfo(
  info: Record<string, unknown> | null,
  options: { clientId: string; hostedDomain: string; now: number }
): string | null {
  if (!info || !options.clientId) return null;
  if (info.aud !== options.clientId) return null;
  if (info.iss !== "accounts.google.com" && info.iss !== "https://accounts.google.com") return null;
  if (Number(info.exp) * 1000 <= options.now) return null;
  if (String(info.email_verified) !== "true") return null;
  const email = normalizeEmail(info.email);
  if (!email) return null;
  if (options.hostedDomain) {
    const domain = options.hostedDomain.toLowerCase();
    if (normalizeEmail(info.hd) !== domain || !email.endsWith(`@${domain}`)) return null;
  }
  return email;
}

// ---------------------------------------------------------------- profile + authorisation
export const PROFILE_FIELDS = ["name", "role", "department", "site", "scope", "title", "login_mode", "login_email", "active", "access_restricted"] as const;

/** Whitelists profile fields (lower-casing the email). Credential columns can never pass through this. */
export function sanitizeProfileUpdate(updates: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const field of PROFILE_FIELDS) {
    if (updates[field] === undefined) continue;
    clean[field] = field === "login_email" ? normalizeEmail(updates[field])
      : field === "login_mode" ? normalizeLoginMode(updates[field])
      : updates[field];
  }
  return clean;
}

export interface Actor { staff_id: string; role: string; site?: string | null; system_admin?: boolean }
export interface TargetUser { staff_id?: string; role: string; site?: string | null }
export interface Change { role?: string; site?: string | null; scope?: string; active?: boolean; access_restricted?: boolean }
export type Decision = { ok: true } | { ok: false; reason: string };

const sameSite = (a?: string | null, b?: string | null) =>
  Boolean(a && b && a.trim().toLowerCase() === b.trim().toLowerCase());

export function isElevatedRole(role: unknown): boolean {
  return role === "admin" || role === "co_admin" || role === "site_manager";
}

export function canCreateRoomType(role: unknown, roomType: unknown, systemAdmin = false): boolean {
  if (systemAdmin) return true;
  if (roomType === "training") return role === "admin" || role === "co_admin" || role === "site_manager" || role === "trainer";
  if (roomType === "interview") return role === "admin" || role === "co_admin" || role === "hr";
  return false;
}

export function canPermanentlyDelete(role: unknown, systemAdmin = false): boolean {
  return systemAdmin || (role !== "admin" && role !== "co_admin");
}

/**
 * Who may create, edit, deactivate or delete a staff account.
 * - Admin/Co-admin accounts and the "all" scope are reserved for the main Admin.
 * - Admins and Co-admins manage non-admin roles in every site.
 * - Site Managers manage Trainers inside their own site only and can never promote anyone or change their own record.
 */
export function canManageUser(actor: Actor, target: TargetUser | null, change: Change = {}): Decision {
  if (actor.system_admin) return { ok: true };
  const protectedRole = (role: string | undefined) => role === "admin" || role === "co_admin";
  if (protectedRole(target?.role) || protectedRole(change.role)) {
    return { ok: false, reason: "Only the main Admin can create, edit, or delete Admin and Co-admin accounts." };
  }
  if (change.scope === "all") return { ok: false, reason: "Only the main admin can grant all-site scope." };
  const isSelf = Boolean(target?.staff_id && target.staff_id === actor.staff_id);
  if (isSelf && (change.role !== undefined || change.site !== undefined || change.scope !== undefined
    || change.active !== undefined || change.access_restricted !== undefined)) {
    return { ok: false, reason: "You cannot change your own role, site or permissions." };
  }
  const roleAfter = change.role ?? target?.role;
  if (actor.role === "admin" || actor.role === "co_admin") {
    return roleAfter === "site_manager" || roleAfter === "trainer" || roleAfter === "hr"
      ? { ok: true } : { ok: false, reason: "Invalid role." };
  }
  if (actor.role === "site_manager") {
    if (roleAfter !== "trainer" || (target && target.role !== "trainer")) {
      return { ok: false, reason: "Site Managers can only manage Trainers." };
    }
    if (!actor.site) return { ok: false, reason: "Your account has no site assigned. Ask an Admin to set it." };
    if (target && !sameSite(actor.site, target.site)) return { ok: false, reason: "You can only manage users in your own site." };
    if (change.site !== undefined && !sameSite(actor.site, change.site)) {
      return { ok: false, reason: "You can only assign users to your own site." };
    }
    return { ok: true };
  }
  return { ok: false, reason: "You do not have permission to manage users." };
}

// ---------------------------------------------------------------- safe rendering of query-string values
export function escapeHtmlAttr(value: unknown): string {
  return String(value ?? "").replace(/[&<>"'`=\/]/g, ch => `&#${ch.charCodeAt(0)};`);
}

/** Accepts only the characters a reset code can contain; anything else (markup, quotes, script) is dropped. */
export function safeResetCodeFromQuery(search: string): string {
  const raw = new URLSearchParams(search).get("reset") || "";
  return /^[A-Za-z0-9]{6,32}$/.test(raw) ? raw : "";
}
