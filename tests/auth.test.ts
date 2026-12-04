import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_RESET_ATTEMPTS, RESET_TTL_MS, actionAllowedForSession, afterFailedReset, canCreateRoomType, canManageUser,
  canPermanentlyDelete, changePassword, consumeResetCode, emptyCredentials, escapeHtmlAttr, isActiveStaff,
  issueInitialPassword, issueResetCode, loginMethodAllowed, normalizeEmail, normalizeLoginMode, passwordLogin,
  safeResetCodeFromQuery, sanitizeProfileUpdate, sessionStillValid, signToken, verifyPassword, verifyToken,
  workspaceEmailFromTokenInfo
} from "../supabase/functions/app-api/auth.ts";

const SECRET = "x".repeat(40);
let counter = 1;
const random = (n: number) => Array.from({ length: n }, () => (counter = (counter * 31 + 7) % 251));
const T0 = Date.UTC(2026, 11, 4, 10, 0, 0);
const GOOD = "Sunrise-Harbor-2026";

test("first login with the temporary password forces a change and the temporary password works once", async () => {
  const { plain, creds } = await issueInitialPassword(null, random);
  assert.equal(creds.must_change, true);
  const first = await passwordLogin(creds, plain);
  assert.ok(first.ok && first.forceChange, "first sign-in succeeds but only to change the password");
  // The consumed flag is persisted before a session exists, so a replay of the same password fails.
  const replay = await passwordLogin((first as any).creds, plain);
  assert.deepEqual(replay, { ok: false, reason: "initial-password-used" });
});

test("abandoning the forced change leaves the temporary password dead until an admin reissues it", async () => {
  const { plain, creds } = await issueInitialPassword(null, random);
  const first = await passwordLogin(creds, plain);
  const again = await passwordLogin((first as any).creds, plain);
  assert.equal(again.ok, false);
  const reissued = await issueInitialPassword((first as any).creds, random);
  assert.notEqual(reissued.plain, plain);
  assert.equal((await passwordLogin(reissued.creds, reissued.plain)).ok, true);
  assert.ok(reissued.creds.credential_version > creds.credential_version);
});

test("forced change sets a permanent password; the temporary one cannot be reused afterwards", async () => {
  const { plain, creds } = await issueInitialPassword(null, random);
  const first = await passwordLogin(creds, plain);
  const consumed = (first as any).creds;
  const reuse = await changePassword(consumed, { email: "a@talabat.com", next: plain, forced: true });
  assert.equal(reuse.ok, false, "cannot 'change' to the temporary password");
  const changed = await changePassword(consumed, { email: "a@talabat.com", next: GOOD, forced: true });
  assert.ok(changed.ok);
  const after = (changed as any).creds;
  assert.equal(after.must_change, false);
  assert.equal((await passwordLogin(after, plain)).ok, false, "temporary password no longer works");
  const login = await passwordLogin(after, GOOD);
  assert.ok(login.ok && !login.forceChange, "no further forced change");
  assert.ok(after.credential_version > consumed.credential_version, "old sessions are invalidated");
});

test("voluntary change needs the current password and a different new one", async () => {
  const creds = (await changePassword({ ...emptyCredentials(), password_hash: null }, { email: "a@b.co", next: GOOD, forced: true }) as any).creds;
  assert.equal((await changePassword(creds, { email: "a@b.co", next: "Another-Pass-77", current: "wrong", forced: false })).ok, false);
  assert.equal((await changePassword(creds, { email: "a@b.co", next: GOOD, current: GOOD, forced: false })).ok, false);
  assert.equal((await changePassword(creds, { email: "a@b.co", next: "short1", current: GOOD, forced: false })).ok, false);
  assert.ok((await changePassword(creds, { email: "a@b.co", next: "Another-Pass-77", current: GOOD, forced: false })).ok);
});

test("reset code is single-use and expires after 30 minutes", async () => {
  const base = (await issueInitialPassword(null, random)).creds;
  const { code, creds } = await issueResetCode(base, random, T0, SECRET);
  assert.equal(Date.parse(creds.reset_expires_at!) - T0, RESET_TTL_MS);
  assert.ok(!JSON.stringify(creds).includes(code), "the code itself is never stored");

  const ok = await consumeResetCode(creds, { code, next: GOOD, email: "a@b.co" }, T0 + 60_000, SECRET);
  assert.ok(ok.ok);
  const used = (ok as any).creds;
  assert.equal(used.reset_hash, null, "consumed immediately");
  assert.equal((await verifyPassword(GOOD, used.password_hash)), true);
  const second = await consumeResetCode(used, { code, next: "Different-Pass-99", email: "a@b.co" }, T0 + 120_000, SECRET);
  assert.deepEqual(second, { ok: false, reason: "invalid-code" });

  const late = await consumeResetCode(creds, { code, next: GOOD, email: "a@b.co" }, T0 + RESET_TTL_MS + 1, SECRET);
  assert.deepEqual(late, { ok: false, reason: "expired-code" });
  assert.equal(afterFailedReset(creds, "expired-code").reset_hash, null, "expired code is burned");
});

test("a new reset code replaces the old one, and guessing burns the code", async () => {
  const first = await issueResetCode(emptyCredentials(), random, T0, SECRET);
  const second = await issueResetCode(first.creds, random, T0 + 1000, SECRET);
  const oldCode = await consumeResetCode(second.creds, { code: first.code, next: GOOD, email: "a@b.co" }, T0 + 2000, SECRET);
  assert.equal(oldCode.ok, false);
  let state = second.creds;
  for (let i = 0; i < MAX_RESET_ATTEMPTS; i++) {
    const miss = await consumeResetCode(state, { code: "WRONGCODE1", next: GOOD, email: "a@b.co" }, T0 + 3000, SECRET);
    assert.equal(miss.ok, false);
    state = afterFailedReset(state, (miss as any).reason);
  }
  assert.equal(state.reset_hash, null);
  assert.equal((await consumeResetCode(state, { code: second.code, next: GOOD, email: "a@b.co" }, T0 + 4000, SECRET)).ok, false);
});

test("a weak new password does not consume the reset code", async () => {
  const { code, creds } = await issueResetCode(emptyCredentials(), random, T0, SECRET);
  const weak = await consumeResetCode(creds, { code, next: "abc", email: "a@b.co" }, T0 + 1000, SECRET);
  assert.equal(weak.ok, false);
  assert.ok((await consumeResetCode(creds, { code, next: GOOD, email: "a@b.co" }, T0 + 2000, SECRET)).ok);
});

test("inactive staff are rejected for sign-in and for existing sessions", async () => {
  assert.equal(isActiveStaff({ status: "Active", active: true }), true);
  assert.equal(isActiveStaff({ status: "Inactive", active: false }), false);
  assert.equal(isActiveStaff({ status: "Active", active: false }), false);
  assert.equal(isActiveStaff({ active: true }), true, "rows without status use the flag");
  assert.equal(isActiveStaff(null), false);

  const token = await signToken(SECRET, { type: "staff", staff_id: "S1", cv: 1 }, T0, 3600);
  const claims = (await verifyToken(SECRET, token, T0 + 1000))!;
  assert.ok(claims);
  assert.equal(sessionStillValid(claims, { status: "Active", active: true }, null), true);
  assert.equal(sessionStillValid(claims, { status: "Inactive", active: false }, null), false);
  assert.equal(sessionStillValid(claims, null, null), false);
  const rotated = { ...emptyCredentials(), credential_version: 2 };
  assert.equal(sessionStillValid(claims, { status: "Active", active: true }, rotated), false, "password change ends old sessions");
});

test("session tokens are signed, tamper-evident and expire", async () => {
  const token = await signToken(SECRET, { type: "staff", staff_id: "S1" }, T0, 60);
  assert.ok(await verifyToken(SECRET, token, T0 + 30_000));
  assert.equal(await verifyToken(SECRET, token, T0 + 61_000), null, "expired");
  assert.equal(await verifyToken("y".repeat(40), token, T0), null, "wrong secret");
  const [payload, sig] = token.split(".");
  const forged = Buffer.from(JSON.stringify({ type: "staff", staff_id: "S1", role: "admin", exp: 9999999999 })).toString("base64url");
  assert.equal(await verifyToken(SECRET, `${forged}.${sig}`, T0), null, "payload swap");
  assert.equal(await verifyToken(SECRET, `${payload}.${sig}.x`, T0), null);
  assert.equal(await verifyToken(SECRET, "", T0), null);
});

test("first-login sessions can only change the password", () => {
  const limited = { scope: "change-password" };
  assert.equal(actionAllowedForSession(limited, "change-password"), true);
  assert.equal(actionAllowedForSession(limited, "bootstrap"), true);
  assert.equal(actionAllowedForSession(limited, "save-staff"), false);
  assert.equal(actionAllowedForSession(limited, "create-room"), false);
  assert.equal(actionAllowedForSession({}, "save-staff"), true);
});

test("profile updates never reach credentials and e-mails are lower-cased", async () => {
  // Two separate "tables", exactly like staff and staff_credentials.
  const credsTable = new Map<string, any>();
  const staffTable = new Map<string, any>();
  const issued = await issueInitialPassword(null, random);
  credsTable.set("S1", issued.creds);
  staffTable.set("S1", { staff_id: "S1", name: "Old", login_email: "old@talabat.com", role: "trainer" });
  const before = JSON.stringify(credsTable.get("S1"));

  const updates = sanitizeProfileUpdate({
    name: "New Name", login_email: "  New.Mail@Talabat.COM ", title: "Lead",
    password_hash: "pwned", must_change: false, credential_version: 99, reset_hash: "x", staff_id: "S2", created_at: "x"
  });
  assert.deepEqual(Object.keys(updates).sort(), ["login_email", "name", "title"]);
  assert.equal(updates.login_email, "new.mail@talabat.com");
  staffTable.set("S1", { ...staffTable.get("S1"), ...updates });

  assert.equal(JSON.stringify(credsTable.get("S1")), before, "private credential metadata preserved");
  assert.equal(await verifyPassword(issued.plain, credsTable.get("S1").password_hash), true);
  assert.equal(normalizeEmail(" A@B.Co "), "a@b.co");
});

test("login modes default to both and gate each method", () => {
  assert.equal(normalizeLoginMode(undefined), "both");
  assert.equal(normalizeLoginMode("nonsense"), "both");
  assert.equal(normalizeLoginMode(" Workspace "), "workspace");
  assert.equal(loginMethodAllowed("both", "password"), true);
  assert.equal(loginMethodAllowed("both", "workspace"), true);
  assert.equal(loginMethodAllowed("password", "workspace"), false);
  assert.equal(loginMethodAllowed("workspace", "password"), false);
  assert.equal(loginMethodAllowed(undefined, "password"), true);
});

test("workspace tokens must match client, issuer, expiry, verified e-mail and domain", () => {
  const options = { clientId: "client-1", hostedDomain: "talabat.com", now: T0 };
  const good = { aud: "client-1", iss: "https://accounts.google.com", exp: String(T0 / 1000 + 600),
    email_verified: "true", email: "Ahmed@Talabat.com", hd: "talabat.com" };
  assert.equal(workspaceEmailFromTokenInfo(good, options), "ahmed@talabat.com");
  for (const bad of [
    { ...good, aud: "other" }, { ...good, iss: "evil.example" }, { ...good, exp: String(T0 / 1000 - 1) },
    { ...good, email_verified: "false" }, { ...good, hd: "gmail.com" }, { ...good, email: "a@gmail.com" }
  ]) assert.equal(workspaceEmailFromTokenInfo(bad, options), null);
  assert.equal(workspaceEmailFromTokenInfo(null, options), null);
  assert.equal(workspaceEmailFromTokenInfo(good, { ...options, clientId: "" }), null);
});

test("authorisation: admin role and all-site scope need the main admin", () => {
  const main = { staff_id: "root", role: "admin", system_admin: true };
  const admin = { staff_id: "A1", role: "admin", site: "Cairo" };
  const manager = { staff_id: "M1", role: "site_manager", site: "Cairo" };
  assert.ok(canManageUser(main, { role: "admin" }, { role: "admin" }).ok);
  for (const actor of [admin, manager]) {
    assert.equal(canManageUser(actor, null, { role: "admin" }).ok, false, "create admin");
    assert.equal(canManageUser(actor, { staff_id: "A2", role: "admin" }).ok, false, "edit/delete admin");
    assert.equal(canManageUser(actor, { staff_id: "T9", role: "trainer", site: "Cairo" }, { role: "admin" }).ok, false, "promote to admin");
    assert.equal(canManageUser(actor, null, { role: "trainer", site: "Cairo", scope: "all" }).ok, false, "grant all-site scope");
  }
  assert.ok(canManageUser(admin, { staff_id: "M2", role: "site_manager", site: "Alex" }, { role: "trainer", site: "Alex" }).ok);
});

test("authorisation: site managers are limited to trainers in their own site and cannot self-escalate", () => {
  const manager = { staff_id: "M1", role: "site_manager", site: "Cairo" };
  assert.ok(canManageUser(manager, { staff_id: "T1", role: "trainer", site: "cairo" }).ok, "same site (case-insensitive)");
  assert.ok(canManageUser(manager, null, { role: "trainer", site: "Cairo" }).ok);
  assert.equal(canManageUser(manager, { staff_id: "T2", role: "trainer", site: "Alex" }).ok, false, "other site");
  assert.equal(canManageUser(manager, { staff_id: "T1", role: "trainer", site: "Cairo" }, { site: "Alex" }).ok, false, "move out of site");
  assert.equal(canManageUser(manager, null, { role: "trainer", site: "Alex" }).ok, false, "create in other site");
  assert.equal(canManageUser(manager, { staff_id: "M2", role: "site_manager", site: "Cairo" }).ok, false, "peer manager");
  assert.equal(canManageUser(manager, { staff_id: "T1", role: "trainer", site: "Cairo" }, { role: "site_manager" }).ok, false, "promote trainer");
  assert.equal(canManageUser(manager, { staff_id: "M1", role: "site_manager", site: "Cairo" }, { role: "admin" }).ok, false, "self-promote");
  assert.equal(canManageUser(manager, { staff_id: "M1", role: "site_manager", site: "Cairo" }, { scope: "all" }).ok, false);
  assert.equal(canManageUser({ ...manager, site: null }, { staff_id: "T1", role: "trainer", site: "Cairo" }).ok, false, "no site assigned");
  assert.equal(canManageUser({ staff_id: "T1", role: "trainer", site: "Cairo" }, { staff_id: "T3", role: "trainer", site: "Cairo" }).ok, false);
  // An admin cannot change their own role or permissions either.
  assert.equal(canManageUser({ staff_id: "A1", role: "admin", site: "Cairo" }, { staff_id: "A1", role: "admin" }, { role: "trainer" }).ok, false);
});

test("role permissions: co-admins manage non-admin staff but cannot manage admin accounts or delete", () => {
  const coAdmin = { staff_id: "C1", role: "co_admin", site: null };
  for (const role of ["trainer", "site_manager", "hr"]) {
    assert.ok(canManageUser(coAdmin, null, { role }).ok, `co-admin can create ${role}`);
  }
  assert.equal(canManageUser(coAdmin, null, { role: "co_admin" }).ok, false);
  assert.equal(canManageUser(coAdmin, { staff_id: "A1", role: "admin" }).ok, false);
  assert.equal(canManageUser(coAdmin, null, { role: "trainer", scope: "all" }).ok, false);
  assert.equal(canPermanentlyDelete("co_admin"), false);
  assert.equal(canPermanentlyDelete("admin"), false);
  assert.equal(canPermanentlyDelete("co_admin", true), true);
});

test("role permissions: HR creates interview rooms only; trainers create training rooms only", () => {
  assert.equal(canCreateRoomType("hr", "interview"), true);
  assert.equal(canCreateRoomType("hr", "training"), false);
  assert.equal(canCreateRoomType("trainer", "training"), true);
  assert.equal(canCreateRoomType("trainer", "interview"), false);
  assert.equal(canCreateRoomType("co_admin", "training"), true);
  assert.equal(canCreateRoomType("co_admin", "interview"), true);
  assert.equal(canCreateRoomType("anything", "interview", true), true);
  assert.equal(canCreateRoomType("anything", "other"), false);
});

test("reset codes from the URL are rendered only as escaped attribute values", () => {
  const attack = `"><script>alert(document.cookie)</script>`;
  const escaped = escapeHtmlAttr(attack);
  assert.ok(!/[<>"'`]/.test(escaped), `unsafe characters survive: ${escaped}`);
  assert.equal(escapeHtmlAttr("Abc123"), "Abc123");
  assert.equal(escapeHtmlAttr(`a'b&c=d/e`), "a&#39;b&#38;c&#61;d&#47;e");

  assert.equal(safeResetCodeFromQuery("?reset=Abc123Xyz9"), "Abc123Xyz9");
  assert.equal(safeResetCodeFromQuery(`?reset=${encodeURIComponent(attack)}`), "", "markup is dropped entirely");
  assert.equal(safeResetCodeFromQuery("?reset=ab"), "", "too short");
  assert.equal(safeResetCodeFromQuery("?other=1"), "");
  assert.equal(safeResetCodeFromQuery("?reset=Abc123;alert(1)"), "");

  // The page never builds inline script from the query string.
  const html = `<input id="resetCode" value="${escapeHtmlAttr(attack)}">`;
  assert.ok(!html.includes("<script>"));
});
