/* global BUILTIN_SCENARIOS, SUPABASE_URL, SUPABASE_ANON_KEY, TextUtil, I18N */
const ROOM_CODE = new URLSearchParams(window.location.search).get("room")?.trim().toUpperCase() || "";
const KEY_STORAGE = "tlb_gemini_key";
const SESSION_STORAGE_KEY = "tlb_app_session";
const API_URL = `${SUPABASE_URL}/functions/v1/app-api`;
const COUNTED_STATUSES = ["verified", "unknown", "flagged", "expired"];
const LARGE_JUMP_CHARS = 12; // one input event adding more than this many characters looks like pasted/injected text

const $ = id => document.getElementById(id);
const t = (key, vars) => I18N.t(key, vars);

let STATE = null;
let SESSION_TOKEN = sessionStorage.getItem(SESSION_STORAGE_KEY) || "";
let CLOCK_OFFSET = 0; // server clock minus local clock, in ms
let CUR_CHAT = null;
let TURN_I = 0;
let TURN_STATS = [];
let TURN_SIGNALS = { large_jump: 0, blocked_paste: 0 };
let LAST_INPUT_LENGTH = 0;
let TEST_VIEW_MODE = false; // true only while an admin / site manager is on the Test View tab
let TEST_LOCAL = false; // this run is a client-only QA run (never touches the server)
let TEST_STARTED_AT = null;
let TEST_DEADLINE = null;
let TURN_DEADLINE = null;
let TEST_DURATION_SECONDS = 120;
let TEST_TIMER_ID = null;
let TEST_FINISHED = false;
let SCENARIO_SESSION_ID = "";
let SUBMITTING_TURN = false;
let STATUS_VIEW = { key: "sim.choose", vars: {} };
let EDIT_HANDLER = null;
let TOAST_TIMER = null;
let STAFF_IMPORT_ROWS = [];
let STAFF_SEARCH = "";

window.addEventListener("DOMContentLoaded", async () => {
  localStorage.removeItem("tlb_trainee_nid");
  localStorage.removeItem(KEY_STORAGE); // the Gemini key used to live in localStorage; it is session-only now
  I18N.apply();
  $("tRoomCode").value = ROOM_CODE;
  $("tRoomCode").readOnly = Boolean(ROOM_CODE);
  $("firstTimeFields").open = Boolean(ROOM_CODE);
  if (ROOM_CODE) await showRoomBanner();
  $("inApiKey").value = sessionStorage.getItem(KEY_STORAGE) || "";
  wireEvents();
  if (SESSION_TOKEN) {
    try {
      const restored = await apiRequest("bootstrap", {}, SESSION_TOKEN);
      if (restored?.user?.must_change_password) showChangePassword(true);
      else launchApp(restored);
    } catch (error) {
      clearSession();
      showGateError(error);
    }
  }
});

function wireEvents() {
  $("traineeBtn").addEventListener("click", enterAsTrainee);
  $("staffForm").addEventListener("submit", event => { event.preventDefault(); enterAsStaff(); });
  $("adminCodeBtn").addEventListener("click", enterWithAdminCode);
  $("forgotBtn").addEventListener("click", () => {
    const form = $("resetForm");
    form.classList.toggle("hidden");
    $("forgotBtn").setAttribute("aria-expanded", String(!form.classList.contains("hidden")));
  });
  $("sendResetBtn").addEventListener("click", requestPasswordReset);
  $("resetForm").addEventListener("submit", event => { event.preventDefault(); submitPasswordReset(); });
  $("changePwForm").addEventListener("submit", event => { event.preventDefault(); submitPasswordChange(); });
  $("changePwBtn").addEventListener("click", () => showChangePassword(false));
  $("cpCancel").addEventListener("click", hideChangePassword);
  $("initialPwDismiss").addEventListener("click", hideInitialPassword);
  $("signOutBtn").addEventListener("click", signOut);
  $("tNationalId").addEventListener("keydown", event => { if (event.key === "Enter") enterAsTrainee(); });
  applyResetLink();
  setupGoogleSignIn();

  $("startTestBtn").addEventListener("click", startTypingTest);
  $("nextChatBtn").addEventListener("click", pickRandomScenario);
  $("sendBtn").addEventListener("click", submitTurnLocal);
  $("simDeptFilter").addEventListener("change", pickRandomScenario);
  $("simLangFilter").addEventListener("change", pickRandomScenario);
  $("testDuration").addEventListener("change", () => {
    TEST_DURATION_SECONDS = Number($("testDuration").value) * 60;
    updateTimerDisplay();
  });
  $("saveTalabatBtn").addEventListener("click", updateMyTalabatEmail);
  $("dismissReminderBtn").addEventListener("click", dismissTalabatReminder);
  wireTypingGuards();

  $("createRoomBtn").addEventListener("click", createRoom);
  $("createHrRoomBtn").addEventListener("click", createHrInterviewRoom);
  $("trRoomFilter").addEventListener("change", renderTraineesTable);
  $("scRoomFilter").addEventListener("change", renderScoresTables);
  $("scDeptFilter").addEventListener("change", renderScoresTables);
  $("exportCsvBtn").addEventListener("click", exportScoresCsv);
  $("saveStaffBtn").addEventListener("click", saveStaff);
  $("showStaffFormBtn").addEventListener("click", openNewStaffForm);
  $("cancelStaffFormBtn").addEventListener("click", closeStaffForm);
  $("staffSearch").addEventListener("input", event => {
    STAFF_SEARCH = event.target.value.trim();
    renderStaffTable();
  });
  $("staffImportFile").addEventListener("change", previewStaffImport);
  $("saveBulkStaffBtn").addEventListener("click", saveBulkStaff);
  $("clearStaffBtn").addEventListener("click", clearStaffForm);
  $("autoCodeBtn").addEventListener("click", () => { $("stCode").value = generateStaffCode(); });
  $("migrateIdsBtn").addEventListener("click", migrateNationalIds);
  $("saveKeyBtn").addEventListener("click", saveKey);
  $("generateBtn").addEventListener("click", generateViaAi);
  $("manualScenarioForm").addEventListener("submit", event => { event.preventDefault(); addManualScenario(); });

  $("editPanel").addEventListener("submit", submitEditPanel);
  $("editPanelCancel").addEventListener("click", closeEditPanel);
}

/* Best-effort deterrents only. They slow down casual pasting but are NOT a security boundary:
   the server recomputes accuracy from the typed text and checks timing independently. */
function wireTypingGuards() {
  const input = $("typeInput");
  input.addEventListener("input", onTypeLive);
  input.addEventListener("keydown", onKeyCheck);
  input.addEventListener("paste", event => { event.preventDefault(); TURN_SIGNALS.blocked_paste++; });
  input.addEventListener("drop", event => { event.preventDefault(); TURN_SIGNALS.blocked_paste++; });
  input.addEventListener("dragover", event => event.preventDefault());
  input.addEventListener("beforeinput", event => {
    if (["insertFromPaste", "insertFromDrop", "insertFromYank", "insertFromPasteAsQuotation"].includes(event.inputType)) {
      event.preventDefault();
      TURN_SIGNALS.blocked_paste++;
    }
  });
  for (const element of [input, $("chatBox"), $("promptBar")]) {
    element.addEventListener("selectstart", event => event.preventDefault());
    element.addEventListener("contextmenu", event => event.preventDefault());
  }
  document.addEventListener("copy", event => { if (isTypingSurface(event.target)) event.preventDefault(); });
  document.addEventListener("cut", event => { if (isTypingSurface(event.target)) event.preventDefault(); });
  document.addEventListener("dragstart", event => { if (isTypingSurface(event.target)) event.preventDefault(); });
}

function isTypingSurface(node) {
  return node instanceof Element && Boolean(node.closest("#typeInput, #promptBar, #chatBox"));
}

/* ------------------------------------------------------------------ API */
async function apiRequest(action, payload = {}, sessionToken = SESSION_TOKEN) {
  if (!SUPABASE_ANON_KEY || SUPABASE_ANON_KEY === "PASTE_PUBLISHABLE_KEY_HERE") {
    throw new Error("Add your Supabase publishable key to config.js before signing in.");
  }
  let response;
  const sentAt = Date.now();
  try {
    response = await fetch(API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
        ...(sessionToken ? { "x-app-session": sessionToken } : {})
      },
      body: JSON.stringify({ action, ...payload })
    });
  } catch {
    throw new Error("Cannot reach Supabase. Verify the Project URL in config.js and that the Edge Function is deployed.");
  }
  const receivedAt = Date.now();
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error(`Supabase Edge Function returned an invalid response (HTTP ${response.status}).`);
  }
  if (result && typeof result === "object" && result.server_now) {
    // Assume the server stamped the response halfway through the round trip.
    CLOCK_OFFSET = Date.parse(result.server_now) - (sentAt + receivedAt) / 2;
  }
  if (!response.ok) {
    if (response.status === 401 && action === "bootstrap") clearSession();
    const error = new Error(result?.error || `Supabase Edge Function failed (HTTP ${response.status}).`);
    error.status = response.status;
    error.data = result;
    throw error;
  }
  return result;
}

const serverNow = () => Date.now() + CLOCK_OFFSET;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

function saveSession(token) {
  SESSION_TOKEN = token;
  sessionStorage.setItem(SESSION_STORAGE_KEY, token);
}

function clearSession() {
  SESSION_TOKEN = "";
  sessionStorage.removeItem(SESSION_STORAGE_KEY);
}

async function showRoomBanner() {
  const banner = $("roomBanner");
  banner.classList.remove("hidden");
  banner.textContent = `Checking invite room ${ROOM_CODE}…`;
  try {
    const data = await apiRequest("room-info", { room_code: ROOM_CODE }, "");
    banner.textContent = data && data.team_name
      ? `Invited to ${data.team_name} (${data.department}) — Trainer: ${data.trainer_name}`
      : `Room ${ROOM_CODE} was not found or is closed.`;
  } catch (error) {
    banner.textContent = `Could not check invite room: ${error.message}`;
  }
}

/* ------------------------------------------------------------------ gate / session */

async function enterAsTrainee() {
  const button = $("traineeBtn");
  const nationalId = $("tNationalId").value.trim();
  setBusy(button, true, t("gate.verifying"));
  try {
    if (!/^\d{14}$/.test(nationalId)) {
      $("nationalIdHelp").textContent = t("gate.nidInvalid");
      throw new Error(t("gate.nidInvalid"));
    }
    $("nationalIdHelp").textContent = t("gate.nidHelp");
    const result = await apiRequest("trainee-login", {
      national_id: nationalId,
      room_code: $("tRoomCode").value.trim().toUpperCase(),
      full_name: $("tFullName").value.trim(),
      work_email: $("tWorkEmail").value.trim(),
      phone_number: $("tPhoneNumber").value.trim(),
      talabat_email: $("tTalabatEmail").value.trim()
    }, "");
    saveSession(result.session_token);
    $("firstTimeFields").classList.add("hidden");
    launchApp(result.state);
  } catch (error) {
    showGateError(error);
  } finally {
    $("tNationalId").value = "";
    setBusy(button, false, t("gate.start"));
  }
}

/** Shared by every staff sign-in method. A first-login session may only set a new password. */
function completeStaffSignIn(result) {
  saveSession(result.session_token);
  if (result.state?.user?.must_change_password) {
    showChangePassword(true);
    return;
  }
  launchApp(result.state);
}

async function enterAsStaff() {
  const button = $("staffBtn");
  const email = $("sEmail").value.trim();
  const password = $("sPassword").value;
  setBusy(button, true, "Signing in…");
  try {
    if (!email || !password) throw new Error("Enter your email and password.");
    completeStaffSignIn(await apiRequest("staff-login", { method: "password", email, password }, ""));
  } catch (error) {
    showGateError(error);
  } finally {
    $("sPassword").value = "";
    setBusy(button, false, "Sign in");
  }
}

async function enterWithAdminCode() {
  const button = $("adminCodeBtn");
  setBusy(button, true, "Signing in…");
  try {
    const code = $("sAdminCode").value;
    if (!code) throw new Error("Enter the admin code.");
    completeStaffSignIn(await apiRequest("staff-login", { method: "admin-code", username: code }, ""));
  } catch (error) {
    showGateError(error);
  } finally {
    $("sAdminCode").value = "";
    setBusy(button, false, "Sign in as main admin");
  }
}

/** Google Workspace: the browser only forwards Google's signed ID token; the server verifies it. */
function setupGoogleSignIn() {
  const clientId = window.GOOGLE_CLIENT_ID;
  if (!clientId) return;
  const script = document.createElement("script");
  script.src = "https://accounts.google.com/gsi/client";
  script.async = true;
  script.onload = () => {
    window.google?.accounts?.id?.initialize({
      client_id: clientId,
      callback: async response => {
        try {
          completeStaffSignIn(await apiRequest("staff-login", { method: "workspace", id_token: response.credential }, ""));
        } catch (error) {
          showGateError(error);
        }
      }
    });
    window.google?.accounts?.id?.renderButton($("googleBtn"), { theme: "outline", size: "large", text: "signin_with" });
    $("googleSignInWrap").classList.remove("hidden");
  };
  document.head.append(script);
}

/** A reset code in the URL (?reset=CODE) is validated, copied into the input with .value (never innerHTML or inline
    script) and removed from the address bar so it is not kept in history or sent in a Referer header. */
function applyResetLink() {
  const params = new URLSearchParams(window.location.search);
  if (!params.has("reset")) return;
  const code = TextUtil.safeResetCode(window.location.search); // "" for anything that is not a plain code
  if (code) {
    $("rCode").value = code;
    $("gateStaff").open = true;
    $("resetForm").classList.remove("hidden");
    $("forgotBtn").setAttribute("aria-expanded", "true");
  }
  params.delete("reset");
  const query = params.toString();
  window.history.replaceState(null, "", window.location.pathname + (query ? `?${query}` : "") + window.location.hash);
}

async function requestPasswordReset() {
  const button = $("sendResetBtn");
  setBusy(button, true, "Sending…");
  try {
    const email = $("sEmail").value.trim();
    if (!email) throw new Error("Enter your email first.");
    const result = await apiRequest("request-password-reset", { email }, "");
    showToast(result.message);
  } catch (error) {
    showGateError(error);
  } finally {
    setBusy(button, false, "E-mail me a reset code");
  }
}

async function submitPasswordReset() {
  const button = $("resetBtn");
  setBusy(button, true, "Saving…");
  try {
    const result = await apiRequest("reset-password", {
      email: $("sEmail").value.trim(), code: $("rCode").value.trim(), new_password: $("rNewPassword").value
    }, "");
    $("rCode").value = "";
    $("resetForm").classList.add("hidden");
    $("gateErr").textContent = "";
    showToast(result.message);
  } catch (error) {
    showGateError(error);
  } finally {
    $("rNewPassword").value = "";
    setBusy(button, false, "Set new password");
  }
}

function showChangePassword(forced) {
  $("gateCard").classList.add("hidden");
  $("appArea").classList.add("hidden");
  $("changePwCard").classList.remove("hidden");
  $("currentPwWrap").classList.toggle("hidden", forced);
  $("cpCancel").classList.toggle("hidden", forced);
  $("changePwCard").dataset.forced = forced ? "1" : "";
  $("changePwHint").textContent = forced
    ? "Your temporary password has been used. Set a new password to continue."
    : "Enter your current password, then choose a new one.";
  $("cpErr").textContent = "";
  $("whoAmI").classList.add("hidden");
  $("signOutBtn").classList.remove("hidden");
  (forced ? $("cpNew") : $("cpCurrent")).focus();
}

function hideChangePassword() {
  $("changePwCard").classList.add("hidden");
  $("appArea").classList.remove("hidden");
  $("whoAmI").classList.remove("hidden");
}

async function submitPasswordChange() {
  const forced = $("changePwCard").dataset.forced === "1";
  const button = $("cpSubmit");
  setBusy(button, true, "Saving…");
  try {
    if ($("cpNew").value !== $("cpConfirm").value) throw new Error("The two passwords do not match.");
    const result = await apiRequest("change-password", {
      new_password: $("cpNew").value, current_password: forced ? undefined : $("cpCurrent").value
    });
    for (const id of ["cpCurrent", "cpNew", "cpConfirm"]) $(id).value = "";
    saveSession(result.session_token);
    if (forced) {
      $("changePwCard").classList.add("hidden");
      launchApp(result.state);
    } else {
      hideChangePassword();
    }
    showToast("Password updated.");
  } catch (error) {
    $("cpErr").textContent = error.message;
  } finally {
    setBusy(button, false, "Save password");
  }
}

function showInitialPassword(email, password) {
  $("initialPwFor").textContent = email;      // textContent: never parsed as HTML
  $("initialPwValue").textContent = password;
  $("initialPwBox").classList.remove("hidden");
}

function hideInitialPassword() {
  $("initialPwValue").textContent = "";
  $("initialPwBox").classList.add("hidden");
}

function signOut() {
  clearSession();
  STATE = null;
  location.reload();
}

/* ------------------------------------------------------------------ state */
function prepareBank(payload) {
  if (payload.mode === "staff" && payload.user.role === "hr") {
    payload.bank = [];
    return;
  }
  const builtIns = payload.mode === "trainee"
    ? BUILTIN_SCENARIOS.filter(item => item.dept === payload.user.department)
    : BUILTIN_SCENARIOS;
  payload.bank = [...builtIns, ...(payload.bank || [])];
}

/** First sign-in or page load: builds the shell, tabs and the first scenario. */
function launchApp(payload) {
  applyPayload(payload);
  $("gateCard").classList.add("hidden");
  $("appArea").classList.remove("hidden");
  setupTabs();
  if (payload.user.role !== "hr") pickRandomScenario(true);
}

/** Refreshes data without touching the current tab, scenario or test in progress. */
function applyPayload(payload) {
  prepareBank(payload);
  STATE = payload;
  $("whoAmI").classList.remove("hidden");
  $("signOutBtn").classList.remove("hidden");
  renderIdentity();
  $("changePwBtn").classList.toggle("hidden", payload.mode !== "staff" || payload.user.staff_id === "system-admin");
  if (payload.mode === "trainee") {
    $("myDailyScore").textContent = payload.myToday?.daily_score ?? "-";
    $("dailyScoreKpi").classList.remove("hidden");
    $("traineeHistoryCard").classList.remove("hidden");
    $("myProfileCard").classList.remove("hidden");
    $("talabatReminder").classList.toggle("hidden", !payload.user.talabat_email_reminder);
    $("restrictedNote").classList.toggle("hidden", !payload.user.access_restricted);
    $("myTalabatEmail").value = payload.user.talabat_email || "";
    renderMyHistory(payload.myHistory || []);
    $("simDeptFilter").value = payload.user.department;
    $("simDeptFilter").disabled = true;
  } else {
    $("dailyScoreKpi").classList.add("hidden");
    $("traineeHistoryCard").classList.add("hidden");
    $("myProfileCard").classList.add("hidden");
    $("talabatReminder").classList.add("hidden");
    $("restrictedNote").classList.add("hidden");
    $("simDeptFilter").disabled = false;
    if (payload.user.role !== "hr") refreshStaffViews();
  }
}

async function reloadState() {
  applyPayload(await apiRequest("bootstrap"));
}

function renderIdentity() {
  if (!STATE) return;
  const user = STATE.user;
  if (STATE.mode === "trainee") {
    $("whoAmI").textContent = `${t("profile.user", { n: user.user_number })} | ${user.name} | ${user.team_name}`;
    $("myUserNumber").textContent = t("profile.user", { n: user.user_number });
    $("myContactSummary").textContent =
      `${user.work_email || t("profile.noEmail")} · ${user.phone_number || t("profile.noPhone")} · ${t("profile.talabat")}: ${user.talabat_email || t("profile.notCreated")}`;
  } else {
    const role = user.is_primary_admin ? "Admin" : roleLabel(user.role);
    $("whoAmI").textContent = `${user.name} (${role} | ${user.department})${user.read_only ? " — read-only" : ""}`;
  }
}

function isPrivilegedRoleFrontend(role) {
  return role === "admin" || role === "co_admin" || role === "site_manager";
}

function canManageRoleFrontend(targetRole) {
  const user = STATE.user;
  if (user.is_primary_admin) return true;
  if (user.role === "admin" || user.role === "co_admin") {
    return !["admin", "co_admin"].includes(targetRole);
  }
  if (user.role === "site_manager") return targetRole === "trainer";
  return false;
}

function roleLabel(role) {
  if (role === "site_manager") return "Site Manager (Super)";
  if (role === "admin" || role === "co_admin") return "Co-admin";
  if (role === "trainer") return "Trainer";
  if (role === "hr") return "HR";
  return String(role || "").toUpperCase();
}

function setupTabs() {
  const nav = $("navBar");
  nav.replaceChildren();
  const tabs = [];
  const privileged = STATE.mode === "staff" && isPrivilegedRoleFrontend(STATE.user.role);
  if (STATE.mode === "staff") {
    if (STATE.user.role === "hr") {
      tabs.push(["viewHrRooms", "Interview Rooms"]);
      $("modelKeyBox").classList.add("hidden");
      $("migrateCard").classList.add("hidden");
      $("createHrRoomBtn").disabled = Boolean(STATE.user.read_only);
    } else {
      tabs.push(["viewRooms", "Batch Rooms & Invite Links"]);
      tabs.push(["viewScores", "Daily Scores & Feed"]);
      if (privileged) {
        tabs.push(["viewStaff", "Staff Management"]);
        $("rmTrainerWrap").classList.remove("hidden");
      } else {
        $("rmTrainerWrap").classList.add("hidden");
      }
      if (privileged) {
        tabs.push(["viewGen", "Chat Generator & Bank"]);
        tabs.push(["viewSim", "Test View (QA)"]);
        $("modelKeyBox").classList.remove("hidden");
      } else {
        $("modelKeyBox").classList.add("hidden");
      }
      $("migrateCard").classList.toggle("hidden", !STATE.user.is_primary_admin);
    }
  } else {
    tabs.push(["viewSim", t("sim.tab"), "sim.tab"]);
  }
  for (const [viewId, title, i18nKey] of tabs) {
    const button = document.createElement("button");
    button.className = "tbtn";
    button.type = "button";
    button.textContent = title;
    if (i18nKey) button.setAttribute("data-i18n", i18nKey);
    button.addEventListener("click", () => {
      TEST_VIEW_MODE = viewId === "viewSim" && privileged;
      $("testViewBanner").classList.toggle("hidden", !TEST_VIEW_MODE);
      document.querySelectorAll(".view-sec").forEach(section => section.classList.add("hidden"));
      nav.querySelectorAll(".tbtn").forEach(tab => tab.classList.remove("active"));
      $(viewId).classList.remove("hidden");
      button.classList.add("active");
    });
    nav.append(button);
  }
  nav.firstElementChild?.click();
}

/* ------------------------------------------------------------------ typing test */
function setStatus(key, vars = {}) {
  STATUS_VIEW = { key, vars };
  renderStatus();
}

function renderStatus() {
  $("testStatus").textContent = t(STATUS_VIEW.key, STATUS_VIEW.vars);
  $("startTestBtn").textContent = TEST_FINISHED ? t("sim.finished") : t("sim.start");
}

function updateTurnCounter() {
  $("turnCounter").textContent = CUR_CHAT
    ? t("sim.turn", { n: Math.min(TURN_I + 1, CUR_CHAT.turns.length), total: CUR_CHAT.turns.length })
    : "";
}

function pickRandomScenario(skipConfirm) {
  if (!STATE) return;
  if (skipConfirm !== true && TEST_STARTED_AT && !TEST_FINISHED && !confirm(t("sim.discard"))) return;
  if (TEST_TIMER_ID) clearInterval(TEST_TIMER_ID);
  TEST_TIMER_ID = null;
  const department = $("simDeptFilter").value;
  const language = $("simLangFilter").value;
  let options = STATE.bank.filter(item =>
    (department === "ALL" || item.dept === department) && (language === "ALL" || item.lang === language)
  );
  if (STATE.mode === "trainee") options = options.filter(item => item.dept === STATE.user.department);
  else if (!options.length) options = STATE.bank;
  const dailyTest = STATE.mode === "trainee" ? STATE.dailyTest : null;
  if (dailyTest) options = STATE.bank.filter(item => item.id === dailyTest.scenario_id);
  if (!options.length) {
    CUR_CHAT = null;
    $("curScenarioInfo").textContent = dailyTest
      ? "Today's configured scenario is unavailable. Contact your trainer."
      : t("sim.noScenarios");
    $("startTestBtn").disabled = true;
    $("chatBox").replaceChildren();
    return;
  }
  CUR_CHAT = dailyTest ? options[0] : options[Math.floor(Math.random() * options.length)];
  if (dailyTest) $("simLangFilter").value = dailyTest.language;
  $("simLangFilter").disabled = Boolean(dailyTest);
  const timerSeconds = dailyTest?.timer_seconds || STATE.timer_seconds || 120;
  $("testDuration").value = String(timerSeconds / 60);
  $("testDuration").disabled = STATE.mode === "trainee";
  const rules = dailyTest?.rules?.instructions || "";
  $("dailyRules").textContent = rules;
  $("dailyRulesWrap").classList.toggle("hidden", !rules);
  $("nextChatBtn").disabled = Boolean(dailyTest);
  TURN_I = 0;
  TURN_STATS = [];
  TURN_SIGNALS = { large_jump: 0, blocked_paste: 0 };
  TEST_LOCAL = false;
  TEST_STARTED_AT = null;
  TEST_DEADLINE = null;
  TURN_DEADLINE = null;
  TEST_FINISHED = false;
  SCENARIO_SESSION_ID = "";
  SUBMITTING_TURN = false;
  TEST_DURATION_SECONDS = timerSeconds;
  $("startTestBtn").disabled = Boolean(STATE.mode === "trainee" && STATE.user.access_restricted);
  setStatus("sim.choose");
  showLiveMetrics({ accuracy: 0, errors: 0 });
  updateTimerDisplay();
  $("chatBox").replaceChildren();
  const direction = CUR_CHAT.lang === "AR" ? "rtl" : "ltr";
  $("chatBox").dir = direction;
  $("promptBar").dir = direction;
  $("typeInput").dir = direction;
  $("curScenarioInfo").textContent = `${CUR_CHAT.dept} (${CUR_CHAT.channel}) — ${CUR_CHAT.driver}`;
  addChatBubble("sys", CUR_CHAT.greeting);
  loadTurnUI();
}

function addChatBubble(type, text) {
  const bubble = document.createElement("div");
  bubble.className = `msg ${type}`;
  bubble.textContent = text;
  const box = $("chatBox");
  box.append(bubble);
  box.scrollTop = box.scrollHeight;
}

function loadTurnUI() {
  if (TURN_I >= CUR_CHAT.turns.length) return;
  const input = $("typeInput");
  input.disabled = !TEST_STARTED_AT || TEST_FINISHED;
  input.value = "";
  LAST_INPUT_LENGTH = 0;
  TURN_SIGNALS = { large_jump: 0, blocked_paste: 0 };
  addChatBubble("in", CUR_CHAT.turns[TURN_I].incoming);
  renderPromptHighlight("");
  updateTurnCounter();
  if (!input.disabled) input.focus();
}

function isTestView() {
  return TEST_VIEW_MODE && STATE?.mode === "staff" && isPrivilegedRoleFrontend(STATE.user.role);
}

async function startTypingTest() {
  if (!CUR_CHAT || TEST_FINISHED || TEST_STARTED_AT) return;
  const button = $("startTestBtn");
  TEST_DURATION_SECONDS = Number($("testDuration").value) * 60;
  if (STATE.mode === "trainee" && STATE.user.access_restricted) return showError(t("restricted"));
  if (STATE.mode === "staff" && !isTestView()) return showError("Only the Test View tab can run a preview.");

  if (isTestView()) {
    // QA preview: fully local. No API calls, nothing saved.
    TEST_LOCAL = true;
    TEST_STARTED_AT = Date.now();
    TEST_DEADLINE = TEST_STARTED_AT + TEST_DURATION_SECONDS * CUR_CHAT.turns.length * 1000;
    TURN_DEADLINE = TEST_STARTED_AT + TEST_DURATION_SECONDS * 1000;
    beginRunning();
    return;
  }
  setBusy(button, true, t("sim.starting"));
  try {
    const session = await apiRequest("start-scenario-session", {
      scenario_id: CUR_CHAT.id,
      duration_seconds: TEST_DURATION_SECONDS
    });
    TEST_LOCAL = false;
    SCENARIO_SESSION_ID = session.session_id;
    TEST_STARTED_AT = Date.parse(session.started_at);
    TEST_DEADLINE = Date.parse(session.expires_at);
    TEST_DURATION_SECONDS = Number(session.turn_duration_seconds || TEST_DURATION_SECONDS);
    TURN_DEADLINE = TEST_STARTED_AT + TEST_DURATION_SECONDS * 1000;
    beginRunning();
  } catch (error) {
    setBusy(button, false, t("sim.start"));
    showError(error);
  }
}

function beginRunning() {
  $("startTestBtn").disabled = true;
  $("typeInput").disabled = false;
  $("testDuration").disabled = true;
  setStatus("sim.running");
  showLiveMetrics({ accuracy: 0, errors: 0 });
  updateTimerDisplay();
  TEST_TIMER_ID = setInterval(updateTimerDisplay, 250);
  $("typeInput").focus();
}

function clockNow() {
  return TEST_LOCAL ? Date.now() : serverNow();
}

function updateTimerDisplay() {
  const duration = TEST_DURATION_SECONDS || Number($("testDuration").value || 2) * 60;
  const remaining = TURN_DEADLINE
    ? Math.max(0, Math.ceil((TURN_DEADLINE - clockNow()) / 1000))
    : duration;
  const display = $("testTimer");
  display.textContent = `${String(Math.floor(remaining / 60)).padStart(2, "0")}:${String(remaining % 60).padStart(2, "0")}`;
  display.classList.toggle("timer-low", remaining > 0 && remaining <= 10);
  if (TURN_DEADLINE && remaining === 0 && !TEST_FINISHED) onTurnTimerExpired();
}

function onTurnTimerExpired() {
  if (!SUBMITTING_TURN && !TEST_FINISHED) void submitTurnLocal(true);
}

function renderPromptHighlight(typed) {
  if (!CUR_CHAT || TURN_I >= CUR_CHAT.turns.length) return;
  const target = CUR_CHAT.turns[TURN_I].target;
  const sameCharacter = (a, b) => a === b || TextUtil.normalize(a) === TextUtil.normalize(b);
  const fragment = document.createDocumentFragment();
  for (let i = 0; i < Math.max(target.length, typed.length); i++) {
    const character = document.createElement("span");
    character.textContent = i < target.length ? target[i] : typed[i];
    if (i < typed.length) character.className = sameCharacter(typed[i], target[i] ?? "") ? "char-ok" : "char-err";
    fragment.append(character);
  }
  $("promptBar").replaceChildren(fragment);
}

function onTypeLive(event) {
  if (!CUR_CHAT || TEST_FINISHED || !TEST_STARTED_AT) return;
  const typed = $("typeInput").value;
  if (!event?.isComposing && typed.length - LAST_INPUT_LENGTH > LARGE_JUMP_CHARS) TURN_SIGNALS.large_jump++;
  LAST_INPUT_LENGTH = typed.length;
  renderPromptHighlight(typed);
  const scored = TextUtil.scoreTurn(CUR_CHAT.turns[TURN_I].target, typed);
  const completed = localTotals();
  const count = TURN_STATS.length + 1;
  showLiveMetrics({
    accuracy: Number(((completed.accuracy * TURN_STATS.length + scored.accuracy) / count).toFixed(1)),
    errors: completed.errors + scored.distance
  });
}

function onKeyCheck(event) {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    submitTurnLocal();
  }
}

async function submitTurnLocal(timedOut = false) {
  if (!CUR_CHAT || TURN_I >= CUR_CHAT.turns.length || TEST_FINISHED || !TEST_STARTED_AT || SUBMITTING_TURN) return;
  const input = $("typeInput");
  const typed = timedOut ? "" : input.value.trim();
  if (!typed && !timedOut) return;
  if (TURN_DEADLINE && clockNow() >= TURN_DEADLINE) timedOut = true;
  const target = CUR_CHAT.turns[TURN_I].target;
  SUBMITTING_TURN = true;
  input.disabled = true;
  try {
    let serverPayload = null;
    if (TEST_LOCAL) {
      if (!timedOut && Date.now() >= TURN_DEADLINE) timedOut = true;
    } else {
      serverPayload = await apiRequest("submit-scenario-turn", {
        session_id: SCENARIO_SESSION_ID,
        scenario_id: CUR_CHAT.id,
        turn_index: TURN_I + 1,
        typed,
        timed_out: timedOut,
        signals: timedOut ? undefined : TURN_SIGNALS
      });
    }
    const acceptedText = serverPayload?.timed_out ? "" : typed;
    const scored = serverPayload
      ? { accuracy: serverPayload.accuracy, distance: serverPayload.errors }
      : TextUtil.scoreTurn(target, acceptedText);
    TURN_STATS.push({ typed: acceptedText, target });
    addChatBubble("out", acceptedText || "Turn timed out — skipped.");
    input.value = "";
    TURN_I++;
    showLiveMetrics(localTotals());
    if (TURN_I >= CUR_CHAT.turns.length) await finishWholeChat("completed", serverPayload);
    else {
      TURN_DEADLINE = TEST_LOCAL
        ? Date.now() + TEST_DURATION_SECONDS * 1000
        : Date.parse(serverPayload.next_turn_started_at) + TEST_DURATION_SECONDS * 1000;
      loadTurnUI();
      updateTimerDisplay();
    }
  } catch (error) {
    if (!TEST_LOCAL && error.data && (error.data.expired || error.data.result)) {
      // The server already closed and saved the session (late turn, bad sequence, ...).
      await finishWholeChat(error.data.expired ? "time expired" : "anomalous", { result: error.data.result || null });
    } else {
      showError(error);
      input.disabled = false;
    }
  } finally {
    SUBMITTING_TURN = false;
  }
}

function showLiveMetrics(metrics) {
  const total = CUR_CHAT?.turns?.length || 4;
  $("liveTurn").textContent = `${Math.min(TURN_I + 1, total)} / ${total}`;
  $("liveAcc").textContent = `${metrics.accuracy}%`;
  $("liveErrors").textContent = metrics.errors;
}

function localTotals() {
  const scores = TURN_STATS.map(item => TextUtil.scoreTurn(item.target, item.typed));
  return {
    accuracy: scores.length ? Number((scores.reduce((sum, item) => sum + item.accuracy, 0) / scores.length).toFixed(1)) : 0,
    errors: scores.reduce((sum, item) => sum + item.distance, 0)
  };
}

function outcomeText(result) {
  if (!result) return t("result.abandoned");
  const summary = t("result.summary", {
    turns: result.completed_turns, acc: Number(result.accuracy || 0).toFixed(1), errors: result.typing_errors ?? 0
  });
  const reason = result.anomalous_reason || "";
  switch (result.verification_status) {
    case "verified": return `${summary} | ${t("result.verified")}`;
    case "flagged": return `${summary} | ${t("result.flagged", { reason })}`;
    case "expired": return `${summary} | ${t("result.expired", { turns: result.completed_turns })}`;
    case "anomalous": return `${summary} | ${t("result.anomalous", { reason })}`;
    default: return `${summary} | ${t("result.abandoned")}`;
  }
}

async function finishWholeChat(reason, payload = null) {
  if (TEST_FINISHED || !CUR_CHAT) return;
  TEST_FINISHED = true;
  if (TEST_TIMER_ID) clearInterval(TEST_TIMER_ID);
  TEST_TIMER_ID = null;
  $("typeInput").disabled = true;
  $("startTestBtn").disabled = true;
  setStatus("sim.finished");
  const prompt = $("promptBar");
  prompt.dir = document.documentElement.dir;

  if (TEST_LOCAL) {
    const totals = localTotals();
    prompt.textContent = `Scenario ${reason} — ${t("result.summary", { turns: TURN_I, acc: totals.accuracy, errors: totals.errors })} | ${t("result.qa")}`;
    return;
  }
  if (STATE.mode !== "trainee") return;

  let outcome = payload;
  prompt.textContent = t("result.saving");
  if (!outcome) {
    // The client timer reached zero: wait until the server clock agrees before claiming expiry.
    if (reason === "time expired") await sleep(Math.max(0, TEST_DEADLINE + 400 - serverNow()));
    try {
      outcome = await apiRequest("complete-scenario-session", {
        session_id: SCENARIO_SESSION_ID, scenario_id: CUR_CHAT.id, outcome: reason
      });
    } catch (error) {
      if (error.data?.result) outcome = { result: error.data.result };
      else {
        prompt.textContent = t("result.failed", { message: error.message });
        try { await reloadState(); } catch { /* the saved state will show up on the next refresh */ }
        return;
      }
    }
  }
  try {
    if (outcome.history) {
      STATE.myHistory = outcome.history;
      STATE.myToday = { ...(STATE.myToday || {}), daily_score: outcome.daily_score };
      $("myDailyScore").textContent = outcome.daily_score ?? "-";
      renderMyHistory(STATE.myHistory);
    } else {
      await reloadState();
    }
  } catch (error) {
    showError(error);
  }
  prompt.textContent = outcomeText(outcome.result);
}

/* ------------------------------------------------------------------ scoring and tables */
function computeDailyScores(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = `${row.session_date}|${row.trainee_id || `${row.room_code}|${row.full_name}`}`;
    if (!groups.has(key)) groups.set(key, {
      date: row.session_date, trainee_id: row.trainee_id, name: row.full_name,
      room_code: row.room_code, team_name: row.team_name, department: row.department,
      counted: 0, accuracy: 0, score: 0, flagged: 0, expired: 0, anomalous: 0, abandoned: 0, reasons: new Set()
    });
    const group = groups.get(key);
    const status = row.verification_status || "unknown";
    if (COUNTED_STATUSES.includes(status)) {
      group.counted++;
      group.accuracy += Number(row.accuracy) || 0;
      group.score += Number(row.score) || 0;
    }
    if (status === "flagged") group.flagged++;
    if (status === "expired") group.expired++;
    if (status === "anomalous") group.anomalous++;
    if (status === "abandoned") group.abandoned++;
    if (row.anomalous_reason && status !== "verified") group.reasons.add(row.anomalous_reason);
  }
  return [...groups.values()].map(group => ({
    ...group,
    chats: group.counted,
    avg_acc: group.counted ? (group.accuracy / group.counted).toFixed(1) : "—",
    daily_score: group.counted ? (group.score / group.counted).toFixed(1) : "—",
    reason: [...group.reasons].join("; ")
  })).sort((a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name));
}

function statusBadge(status) {
  const className = {
    verified: "badge-active", flagged: "badge-restricted", expired: "badge-neutral",
    anomalous: "badge-inactive", abandoned: "badge-neutral", unknown: "badge-neutral"
  }[status] || "badge-neutral";
  return `<span class="badge ${className}">${escapeHtml(t(`status.${status}`))}</span>`;
}

function dailyStatusBadges(group) {
  const parts = [];
  if (group.flagged) parts.push(`<span class="badge badge-restricted">${t("status.flagged")} ×${group.flagged}</span>`);
  if (group.anomalous) parts.push(`<span class="badge badge-inactive">${t("status.anomalous")} ×${group.anomalous}</span>`);
  if (group.expired) parts.push(`<span class="badge badge-neutral">${t("status.expired")} ×${group.expired}</span>`);
  if (group.abandoned) parts.push(`<span class="badge badge-neutral">${t("status.abandoned")} ×${group.abandoned}</span>`);
  if (!parts.length) parts.push(statusBadge("verified"));
  return parts.join(" ");
}

function formatCairoTime(iso) {
  if (!iso) return "";
  try {
    return new Intl.DateTimeFormat("en-GB", { timeZone: "Africa/Cairo", dateStyle: "short", timeStyle: "medium" }).format(new Date(iso));
  } catch {
    return String(iso);
  }
}

function filteredLogs() {
  const roomCode = $("scRoomFilter").value;
  const department = $("scDeptFilter").value;
  return STATE.recentLogs.filter(item =>
    (roomCode === "ALL" || item.room_code === roomCode) &&
    (department === "ALL" || item.department === department)
  );
}

function renderScoresTables() {
  if (!STATE || STATE.mode !== "staff") return;
  const recent = filteredLogs();
  const daily = computeDailyScores(recent);
  const scored = daily.filter(item => item.counted > 0);
  $("kpiTrainees").textContent = new Set(daily.map(item => item.trainee_id || `${item.room_code}|${item.name}`)).size;
  $("kpiChats").textContent = daily.reduce((sum, item) => sum + item.chats, 0);
  $("kpiAcc").textContent = scored.length
    ? `${(scored.reduce((sum, item) => sum + Number(item.avg_acc), 0) / scored.length).toFixed(1)}%` : "0.0%";
  $("kpiReview").textContent = daily.reduce((sum, item) => sum + item.flagged + item.anomalous, 0);
  $("tblDaily").innerHTML = daily.map(item => `<tr>
    <td>${escapeHtml(item.date)}</td><td>${escapeHtml(item.team_name)}</td><td>${departmentBadge(item.department)}</td>
    <td><b>${escapeHtml(item.name)}</b></td><td>${item.chats}</td><td>${item.avg_acc}${item.counted ? "%" : ""}</td>
    <td><b>${item.daily_score}</b></td><td>${dailyStatusBadges(item)}</td><td class="reason">${escapeHtml(item.reason)}</td></tr>`).join("") ||
    '<tr><td colspan="9">No typing scores logged yet.</td></tr>';
  $("tblRecent").innerHTML = recent.slice(0, 300).map(item => `<tr>
    <td>${escapeHtml(formatCairoTime(item.created_at))}</td><td>${escapeHtml(item.team_name)}</td>
    <td>${escapeHtml(item.full_name)}</td><td><code>${escapeHtml(item.scenario_id)}</code></td>
    <td>${escapeHtml(item.completed_turns ?? "")}/4</td><td>${Number(item.accuracy || 0).toFixed(1)}%</td><td>${Number(item.score || 0).toFixed(1)}</td>
    <td>${statusBadge(item.verification_status || "unknown")}</td><td class="reason">${escapeHtml(item.anomalous_reason || "")}</td></tr>`).join("") ||
    '<tr><td colspan="9">No recent activity.</td></tr>';
}

function renderMyHistory(rows) {
  const body = $("tblMyHistory");
  if (!body) return;
  body.innerHTML = rows.map(row => {
    const status = row.verification_status || "unknown";
    return `<tr>
    <td>${escapeHtml(row.session_date || "")}</td>
    <td>${escapeHtml(row.room_code || "")}</td>
    <td><code>${escapeHtml(row.scenario_id || "")}</code></td>
    <td>${Number(row.accuracy || 0).toFixed(1)}%</td>
    <td><b>${Number(row.score || 0).toFixed(1)}</b></td>
    <td>${statusBadge(status)}</td>
    <td class="reason">${escapeHtml(status === "verified" ? "" : row.anomalous_reason || "")}</td>
  </tr>`;
  }).join("") || `<tr><td colspan="7">${escapeHtml(t("history.empty"))}</td></tr>`;
}

function exportScoresCsv() {
  const headers = ["Date", "Team", "Department", "Trainee", "Counted Chats", "Avg Accuracy", "Daily Score", "Flagged", "Expired", "Anomalous", "Abandoned", "Reasons"];
  const data = computeDailyScores(filteredLogs()).map(item => [
    item.date, item.team_name, item.department, item.name, item.chats, item.avg_acc, item.daily_score,
    item.flagged, item.expired, item.anomalous, item.abandoned, item.reason
  ]);
  const csv = [headers, ...data].map(row => row.map(csvCell).join(",")).join("\r\n");
  const blob = new Blob(["﻿", csv], { type: "text/csv;charset=utf-8" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `typing-scoreboard-${todayISO()}.csv`;
  link.click();
  URL.revokeObjectURL(link.href);
}

/** Quotes a cell and neutralises spreadsheet formula injection (= + - @ and control characters). */
function csvCell(value) {
  let text = String(value ?? "");
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

/* ------------------------------------------------------------------ staff views */
function refreshStaffViews() {
  const keep = { tr: $("trRoomFilter").value, sc: $("scRoomFilter").value, trainer: $("rmTrainer").value };
  const roomOptions = '<option value="ALL">All Batch Rooms</option>' +
    STATE.rooms.map(room => `<option value="${escapeHtml(room.room_code)}">${escapeHtml(room.team_name)} (${escapeHtml(room.room_code)})</option>`).join("");
  $("trRoomFilter").innerHTML = roomOptions;
  $("scRoomFilter").innerHTML = roomOptions;
  if (keep.tr && [...$("trRoomFilter").options].some(option => option.value === keep.tr)) $("trRoomFilter").value = keep.tr;
  if (keep.sc && [...$("scRoomFilter").options].some(option => option.value === keep.sc)) $("scRoomFilter").value = keep.sc;
  if (isPrivilegedRoleFrontend(STATE.user.role)) {
    $("rmTrainer").innerHTML = STATE.staff.filter(item => item.role === "trainer")
      .map(item => `<option value="${escapeHtml(item.staff_id)}">${escapeHtml(item.name)} (${escapeHtml(item.department)})</option>`).join("");
    if (keep.trainer) $("rmTrainer").value = keep.trainer;
    const options = [["trainer", "Trainer"]];
    if (STATE.user.is_primary_admin || STATE.user.role === "admin" || STATE.user.role === "co_admin") {
      options.push(["site_manager", "Site Manager (Super)"], ["hr", "HR"]);
    }
    if (STATE.user.is_primary_admin) options.push(["co_admin", "Co-admin"]);
    const currentRole = $("stRole").value;
    $("stRole").innerHTML = options.map(([value, label]) => `<option value="${value}">${label}</option>`).join("");
    if (options.some(([value]) => value === currentRole)) $("stRole").value = currentRole;
    renderStaffTable();
  } else if (STATE.user.department !== "ALL") {
    $("rmDept").value = STATE.user.department;
    $("rmDept").disabled = true;
  }
  renderRoomsTable();
  renderTraineesTable();
  renderScoresTables();
  renderScenarioBank();
}

function renderRoomsTable() {
  const body = $("tblRooms");
  body.replaceChildren();
  for (const room of STATE.rooms) {
    const count = STATE.trainees.filter(trainee => trainee.room_code === room.room_code).length;
    const invite = new URL(window.location.href);
    invite.search = "";
    invite.hash = "";
    invite.searchParams.set("room", room.room_code);
    const row = document.createElement("tr");
    row.innerHTML = `<td><span class="code-pill">${escapeHtml(room.room_code)}</span></td>
      <td><b>${escapeHtml(room.team_name)}</b></td><td>${departmentBadge(room.department)}</td>
      <td>${escapeHtml(room.trainer_name)}</td>
      <td>${Math.round(Number(room.timer_seconds || 120) / 60)} min/turn${room.daily_test ? `<br><span class="muted">${escapeHtml(room.daily_test.scenario_id)}</span>` : ""}</td>
      <td>${count} Trainees</td><td></td>`;
    const actions = row.cells[6];
    actions.append(makeActionButton("Copy Invite Link", "btn btn-sm", () => copyInvite(invite.href)), " ",
      makeActionButton("Edit", "btn btn-outline btn-sm", () => editRoomSettings(room.room_code)));
    body.append(row);
  }
  if (!STATE.rooms.length) body.innerHTML = '<tr><td colspan="7">No batch rooms created yet.</td></tr>';
}

function renderTraineesTable() {
  const roomCode = $("trRoomFilter").value;
  const trainees = STATE.trainees.filter(item => roomCode === "ALL" || item.room_code === roomCode);
  const body = $("tblTrainees");
  body.replaceChildren();
  const privileged = isPrivilegedRoleFrontend(STATE.user.role);
  const canDelete = STATE.user.is_primary_admin || !["admin", "co_admin"].includes(STATE.user.role);
  for (const trainee of trainees) {
    const row = document.createElement("tr");
    row.innerHTML = `<td><span class="code-pill">#${escapeHtml(trainee.user_number)}</span></td>
      <td><b>${escapeHtml(trainee.full_name)}</b></td>
      <td>${escapeHtml(trainee.team_name)} (${escapeHtml(trainee.room_code)})</td>
      <td>${departmentBadge(trainee.department)}</td>
      <td>${escapeHtml(trainee.work_email || "—")}</td>
      <td>${escapeHtml(trainee.phone_number || "—")}</td>
      <td>${trainee.talabat_email ? escapeHtml(trainee.talabat_email) : `<span class="badge badge-restricted">${escapeHtml(t("profile.notCreated"))}</span>`}</td>
      <td>${statusBadges(trainee)}</td>
      <td>${escapeHtml(formatCairoTime(trainee.joined_at))}</td><td class="button-row"></td>`;
    const controls = row.cells[9];
    controls.append(makeActionButton("Edit contacts", "btn btn-outline btn-sm", () => editTraineeContact(trainee)));
    if (privileged) {
      controls.append(makeActionButton("User #", "btn btn-outline btn-sm",
        () => assignUserNumber("trainee", trainee.trainee_id, trainee.user_number)));
    }
    controls.append(
      makeActionButton(trainee.active ? "Deactivate" : "Activate", "btn btn-outline btn-sm",
        () => updateManagedUser("trainee", trainee.trainee_id, { active: !trainee.active })),
      makeActionButton(trainee.access_restricted ? "Restore access" : "Restrict", "btn btn-outline btn-sm",
        () => updateManagedUser("trainee", trainee.trainee_id, { access_restricted: !trainee.access_restricted })));
    if (canDelete) {
      controls.append(makeActionButton("Delete", "btn btn-outline btn-sm",
        () => deleteManagedUser("trainee", trainee.trainee_id, trainee.full_name)));
    }
    body.append(row);
  }
  if (!trainees.length) body.innerHTML = '<tr><td colspan="10">No trainees have joined these rooms yet.</td></tr>';
}

function makeActionButton(label, className, handler) {
  const button = document.createElement("button");
  button.className = className;
  button.type = "button";
  button.textContent = label;
  button.addEventListener("click", handler);
  return button;
}

function statusBadges(account) {
  const status = account.active
    ? '<span class="badge badge-active">Active</span>'
    : '<span class="badge badge-inactive">Inactive</span>';
  const restricted = account.access_restricted
    ? ' <span class="badge badge-restricted">Restricted</span>' : "";
  return status + restricted;
}

function renderStaffTable() {
  const body = $("tblStaff");
  body.replaceChildren();
  const staff = STATE.staff || [];
  const query = STAFF_SEARCH.toLocaleLowerCase();
  const filtered = query ? staff.filter(member => [
    member.name, member.login_email, roleLabel(member.role), member.department,
    member.site, member.title, member.user_number
  ].some(value => String(value ?? "").toLocaleLowerCase().includes(query))) : staff;
  $("staffCount").textContent = query
    ? `${filtered.length} of ${staff.length} staff members`
    : `${staff.length} ${staff.length === 1 ? "staff member" : "staff members"}`;
  if (!filtered.length) {
    const row = document.createElement("tr");
    row.innerHTML = `<td class="staff-empty" colspan="6">${query
      ? "No staff match your search. Try another name, email, role, or site."
      : "No staff accounts yet. Add a staff member to get started."}</td>`;
    body.append(row);
    return;
  }
  for (const member of filtered) {
    const name = member.name || "Unnamed staff member";
    const initial = name.trim().charAt(0).toUpperCase() || "?";
    const row = document.createElement("tr");
    row.innerHTML = `<td><div class="staff-person">
        <span class="staff-person-avatar" aria-hidden="true">${escapeHtml(initial)}</span>
        <span class="staff-person-copy"><b>${escapeHtml(name)}</b><small>User #${escapeHtml(member.user_number)}</small></span>
      </div></td>
      <td><span class="staff-role">${escapeHtml(roleLabel(member.role))}</span></td>
      <td>${departmentBadge(member.department)}</td><td>${escapeHtml(member.login_email || "—")}</td>
      <td><div class="staff-access">${statusBadges(member)}</div></td><td class="button-row staff-actions"></td>`;
    const actions = row.cells[5];
    if (canManageRoleFrontend(member.role)) {
      actions.append(
        makeActionButton("Edit", "btn btn-outline btn-sm", () => editStaff(member.staff_id)),
        makeActionButton("User #", "btn btn-outline btn-sm", () => assignUserNumber("staff", member.staff_id, member.user_number)),
        makeActionButton("Temporary password", "btn btn-outline btn-sm", () => issueTemporaryPassword(member)));
      if (member.staff_id !== STATE.user.staff_id) {
        actions.append(
          makeActionButton(member.active ? "Deactivate" : "Activate", "btn btn-outline btn-sm",
            () => updateManagedUser("staff", member.staff_id, { active: !member.active })),
          makeActionButton(member.access_restricted ? "Restore access" : "Restrict (read-only)", "btn btn-outline btn-sm",
            () => updateManagedUser("staff", member.staff_id, { access_restricted: !member.access_restricted })));
        if (STATE.user.is_primary_admin || !["admin", "co_admin"].includes(STATE.user.role)) {
          actions.append(makeActionButton("Delete", "btn btn-outline btn-sm",
            () => deleteManagedUser("staff", member.staff_id, member.name)));
        }
      }
    }
    body.append(row);
  }
}

async function issueTemporaryPassword(member) {
  if (!confirm(`Issue a new temporary password for "${member.name}"? Their current password stops working.`)) return;
  try {
    const result = await apiRequest("issue-initial-password", { target_id: member.staff_id });
    showInitialPassword(result.initial_password_for, result.initial_password);
    $("initialPwBox").scrollIntoView({ behavior: "smooth", block: "center" });
  } catch (error) {
    showError(error);
  }
}

async function deleteManagedUser(userType, userId, name) {
  const typeLabel = userType === "trainee" ? "trainee" : "staff member";
  const impact = userType === "staff"
    ? " Any rooms and trainees assigned to this staff member will remain in the system but become unassigned."
    : " Historical scores will be retained with the trainee's name and National ID removed.";
  if (!confirm(`Permanently delete ${typeLabel} "${name}"?${impact} This cannot be undone.`)) return;
  try {
    await apiRequest("delete-user", { user_type: userType, target_id: userId });
    await reloadState();
    showToast(`${typeLabel} deleted.`);
  } catch (error) {
    showError(error);
  }
}

function editStaff(staffId) {
  const member = STATE.staff.find(item => item.staff_id === staffId);
  if (!member) return;
  $("stId").value = member.staff_id;
  $("stName").value = member.name;
  const role = member.role === "admin" ? "co_admin" : member.role;
  if (![...$("stRole").options].some(option => option.value === role)) {
    $("stRole").append(new Option(roleLabel(role), role));
  }
  $("stRole").value = role;
  $("stDept").value = member.department;
  $("stCode").value = "";
  $("stEmail").value = member.login_email || "";
  $("stSite").value = member.site || "";
  $("stTitle").value = member.title || "";
  $("stLoginMode").value = member.login_mode || "both";
  $("stUserNumber").value = member.user_number || "";
  $("stNumberWrap").classList.remove("hidden");
  setStaffFormMode(true);
  setStaffFormOpen(true);
  $("staffFormCard").scrollIntoView({ behavior: "smooth", block: "start" });
  $("stName").focus({ preventScroll: true });
}

function clearStaffForm() {
  $("stId").value = "";
  $("stName").value = "";
  $("stRole").value = "trainer";
  $("stDept").value = "Customer Care";
  $("stCode").value = "";
  $("stEmail").value = "";
  $("stSite").value = STATE?.user?.role === "site_manager" ? (STATE.user.site || "") : "";
  $("stTitle").value = "";
  $("stLoginMode").value = "both";
  $("stUserNumber").value = "";
  $("stNumberWrap").classList.add("hidden");
  setStaffFormMode(false);
}

function setStaffFormMode(editing) {
  $("staffFormTitle").textContent = editing ? "Edit staff member" : "Add staff member";
  $("staffFormDescription").textContent = editing
    ? "Update this staff member’s profile and sign-in access."
    : "Enter the staff member’s details and choose their access level.";
  $("saveStaffBtn").textContent = editing ? "Save changes" : "Add staff member";
}

function setStaffFormOpen(open) {
  $("staffFormCard").classList.toggle("hidden", !open);
  $("showStaffFormBtn").setAttribute("aria-expanded", String(open));
}

function openNewStaffForm() {
  if (!$("staffFormCard").classList.contains("hidden")) {
    showToast("Save or cancel the open staff form before starting another.");
    return;
  }
  clearStaffForm();
  setStaffFormOpen(true);
  $("staffFormCard").scrollIntoView({ behavior: "smooth", block: "start" });
  $("stName").focus({ preventScroll: true });
}

function closeStaffForm() {
  clearStaffForm();
  setStaffFormOpen(false);
}

function generateStaffCode() {
  const alphabet = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return `TRN-${Array.from(bytes, value => alphabet[value % alphabet.length]).join("")}`;
}

async function saveStaff() {
  if (!isPrivilegedRoleFrontend(STATE.user.role)) return showError("Your role cannot manage staff.");
  try {
    const staffId = $("stId").value;
    const isUpdate = Boolean(staffId);
    const current = STATE.staff.find(item => item.staff_id === staffId);
    const payload = {
      name: $("stName").value.trim(),
      role: $("stRole").value,
      department: $("stDept").value,
      staff_code: $("stCode").value.trim() || undefined,
      email: $("stEmail").value.trim(),
      site: $("stSite").value.trim(),
      title: $("stTitle").value.trim(),
      login_mode: $("stLoginMode").value
    };
    if (!payload.name || (!staffId && !payload.email)) {
      throw new Error("Name and Login Email are required for new users.");
    }
    const saved = await apiRequest("save-staff", { staff_id: staffId || undefined, ...payload });
    if (saved.initial_password) showInitialPassword(saved.initial_password_for, saved.initial_password);
    const assignedNumber = $("stUserNumber").value.trim();
    if (staffId && assignedNumber && Number(assignedNumber) !== Number(current?.user_number)) {
      await apiRequest("update-user-status", { user_type: "staff", target_id: staffId, user_number: Number(assignedNumber) });
    }
    clearStaffForm();
    setStaffFormOpen(false);
    await reloadState();
    showToast(isUpdate ? "Staff member updated." : "Staff member added.");
  } catch (error) {
    showError(error);
  }
}

async function previewStaffImport() {
  const file = $("staffImportFile").files[0];
  STAFF_IMPORT_ROWS = [];
  $("staffImportBody").replaceChildren();
  $("staffImportPreview").classList.add("hidden");
  $("saveBulkStaffBtn").disabled = true;
  if (!file) return;
  try {
    if (file.size > 5 * 1024 * 1024) throw new Error("Choose a file smaller than 5 MB.");
    const rawRows = /\.xlsx$/i.test(file.name)
      ? await readXlsxRows(file)
      : /\.csv$/i.test(file.name)
        ? parseCsv(await file.text())
        : (() => { throw new Error("Choose an .xlsx or .csv file."); })();
    if (rawRows.length < 2) throw new Error("The file must include a header row and at least one user.");
    const headers = rawRows[0].map(value => String(value || "").trim().toLowerCase().replace(/[\s_-]+/g, ""));
    const col = (...names) => names.map(name => headers.indexOf(name)).find(index => index >= 0) ?? -1;
    const positions = {
      name: col("name", "fullname"),
      email: col("email", "loginemail"),
      role: col("role"),
      department: col("department", "dept"),
      site: col("site"),
      username: col("username", "staffcode", "code")
    };
    if (positions.name < 0 || positions.email < 0) {
      throw new Error("Required headers are name and email. Optional headers: role, department, site, username.");
    }
    const emailSet = new Set();
    const usernameSet = new Set();
    STAFF_IMPORT_ROWS = rawRows.slice(1).map((cells, index) => {
      const value = key => positions[key] < 0 ? "" : String(cells[positions[key]] ?? "").trim();
      const user = {
        row: index + 2,
        name: value("name"),
        email: value("email").toLowerCase(),
        role: (value("role") || "trainer").toLowerCase(),
        department: value("department") || STATE.user.department || "Customer Care",
        site: value("site") || STATE.user.site || "",
        username: value("username"),
        error: ""
      };
      if (!user.name || user.name.length > 160) user.error = "Name is required (max 160 characters).";
      else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(user.email) || user.email.length > 254) user.error = "Valid email is required.";
      else if (!["trainer", "site_manager", "co_admin", "hr"].includes(user.role)) {
        user.error = "Role must be trainer, site_manager, co_admin, or hr.";
      }
      else if (!["Customer Care", "Universal", "ALL"].includes(user.department) ||
          (user.role === "trainer" && user.department === "ALL")) user.error = "Invalid department for this role.";
      else if (["trainer", "site_manager"].includes(user.role) && !user.site) user.error = "A site is required for this role.";
      else if (!canManageRoleFrontend(user.role)) user.error = `Your role cannot create ${user.role} accounts.`;
      else if (emailSet.has(user.email)) user.error = "Email is duplicated in this file.";
      else if (user.username && usernameSet.has(user.username.toLowerCase())) user.error = "Username is duplicated in this file.";
      if (!user.error) {
        emailSet.add(user.email);
        if (user.username) usernameSet.add(user.username.toLowerCase());
      }
      return user;
    }).filter(user => user.name || user.email || user.username);

    for (const user of STAFF_IMPORT_ROWS) {
      const row = document.createElement("tr");
      for (const value of [user.row, user.name, user.email, user.role, user.department, user.site || "—", user.username || "—", user.error || "Ready"]) {
        const cell = document.createElement("td");
        cell.textContent = String(value);
        row.append(cell);
      }
      $("staffImportBody").append(row);
    }
    $("staffImportPreview").classList.remove("hidden");
    const invalid = STAFF_IMPORT_ROWS.filter(user => user.error).length;
    const overLimit = STAFF_IMPORT_ROWS.length > 300;
    $("staffImportMessage").textContent = overLimit
      ? `${STAFF_IMPORT_ROWS.length} rows parsed; split the file into batches of 300 or fewer.`
      : `${STAFF_IMPORT_ROWS.length} row(s) parsed; ${invalid} need correction.`;
    $("saveBulkStaffBtn").disabled = !STAFF_IMPORT_ROWS.length || invalid > 0 || overLimit;
  } catch (error) {
    $("staffImportMessage").textContent = error.message;
  }
}

function parseCsv(text) {
  const source = text.replace(/^\uFEFF/, "");
  const rows = [];
  let row = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < source.length; index++) {
    const character = source[index];
    if (quoted) {
      if (character === '"' && source[index + 1] === '"') {
        cell += '"';
        index++;
      } else if (character === '"') {
        quoted = false;
      } else {
        cell += character;
      }
    } else if (character === '"' && cell.length === 0) {
      quoted = true;
    } else if (character === ",") {
      row.push(cell);
      cell = "";
    } else if (character === "\n" || character === "\r") {
      row.push(cell);
      if (row.some(value => value.trim())) rows.push(row);
      row = [];
      cell = "";
      if (character === "\r" && source[index + 1] === "\n") index++;
    } else {
      cell += character;
    }
  }
  if (quoted) throw new Error("CSV contains an unclosed quoted field.");
  if (cell.length || row.length) {
    row.push(cell);
    if (row.some(value => value.trim())) rows.push(row);
  }
  return rows;
}

async function readXlsxRows(file) {
  const archive = new Uint8Array(await file.arrayBuffer());
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  const readEntry = async name => {
    let eocd = -1;
    for (let offset = archive.length - 22; offset >= Math.max(0, archive.length - 65557); offset--) {
      if (view.getUint32(offset, true) === 0x06054b50) { eocd = offset; break; }
    }
    if (eocd < 0) throw new Error("Invalid Excel workbook archive.");
    const entries = view.getUint16(eocd + 10, true);
    let cursor = view.getUint32(eocd + 16, true);
    for (let index = 0; index < entries; index++) {
      if (view.getUint32(cursor, true) !== 0x02014b50) throw new Error("Invalid Excel workbook directory.");
      const method = view.getUint16(cursor + 10, true);
      const compressedSize = view.getUint32(cursor + 20, true);
      const nameLength = view.getUint16(cursor + 28, true);
      const extraLength = view.getUint16(cursor + 30, true);
      const commentLength = view.getUint16(cursor + 32, true);
      const localOffset = view.getUint32(cursor + 42, true);
      const entryName = new TextDecoder().decode(archive.subarray(cursor + 46, cursor + 46 + nameLength));
      if (entryName === name) {
        const localNameLength = view.getUint16(localOffset + 26, true);
        const localExtraLength = view.getUint16(localOffset + 28, true);
        const dataStart = localOffset + 30 + localNameLength + localExtraLength;
        const compressed = archive.slice(dataStart, dataStart + compressedSize);
        if (method === 0) return new TextDecoder().decode(compressed);
        if (method !== 8 || typeof DecompressionStream === "undefined") {
          throw new Error("This browser cannot extract this Excel file. Save it as CSV and retry.");
        }
        try {
          const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
          const reader = stream.getReader();
          const chunks = [];
          let total = 0;
          while (true) {
            const part = await reader.read();
            if (part.done) break;
            total += part.value.length;
            if (total > 10 * 1024 * 1024) {
              await reader.cancel();
              throw new Error("Excel worksheet expands beyond the 10 MB import limit.");
            }
            chunks.push(part.value);
          }
          const output = new Uint8Array(total);
          let offset = 0;
          for (const chunk of chunks) { output.set(chunk, offset); offset += chunk.length; }
          return new TextDecoder().decode(output);
        } catch (error) {
          if (error instanceof Error && error.message.includes("10 MB")) throw error;
          throw new Error("Could not decompress the Excel worksheet. Save it as CSV and retry.");
        }
      }
      cursor += 46 + nameLength + extraLength + commentLength;
    }
    return null;
  };
  const workbookText = await readEntry("xl/workbook.xml");
  const relationsText = await readEntry("xl/_rels/workbook.xml.rels");
  if (!workbookText || !relationsText) throw new Error("Excel workbook is missing its sheet index.");
  const workbook = new DOMParser().parseFromString(workbookText, "application/xml");
  const relations = new DOMParser().parseFromString(relationsText, "application/xml");
  const firstSheet = workbook.getElementsByTagNameNS("*", "sheet")[0];
  const relationId = firstSheet?.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id");
  const relation = [...relations.getElementsByTagNameNS("*", "Relationship")].find(item => item.getAttribute("Id") === relationId);
  if (!relation) throw new Error("Excel workbook has no readable first sheet.");
  let sheetPath = relation.getAttribute("Target").replace(/^\/+/, "");
  if (!sheetPath.startsWith("xl/")) sheetPath = `xl/${sheetPath.replace(/^(?:\.\.\/)+/, "")}`;
  const sheetText = await readEntry(sheetPath);
  if (!sheetText) throw new Error("The first Excel worksheet could not be read.");
  const sharedText = await readEntry("xl/sharedStrings.xml");
  const shared = sharedText
    ? [...new DOMParser().parseFromString(sharedText, "application/xml").getElementsByTagNameNS("*", "si")]
      .map(item => item.textContent || "")
    : [];
  const sheet = new DOMParser().parseFromString(sheetText, "application/xml");
  return [...sheet.getElementsByTagNameNS("*", "row")].map(row => {
    const cells = [];
    for (const cell of row.getElementsByTagNameNS("*", "c")) {
      const column = cell.getAttribute("r").match(/^[A-Z]+/)?.[0] || "";
      let columnIndex = 0;
      for (const letter of column) columnIndex = columnIndex * 26 + letter.charCodeAt(0) - 64;
      columnIndex--;
      const type = cell.getAttribute("t");
      const valueNode = cell.getElementsByTagNameNS("*", "v")[0];
      const inlineNode = cell.getElementsByTagNameNS("*", "is")[0];
      let value = inlineNode?.textContent || valueNode?.textContent || "";
      if (type === "s" && value !== "") value = shared[Number(value)] || "";
      cells[columnIndex] = value;
    }
    return cells.map(value => value || "");
  });
}

async function saveBulkStaff() {
  if (!STAFF_IMPORT_ROWS.length || STAFF_IMPORT_ROWS.some(user => user.error)) return;
  try {
    await apiRequest("save-staff-bulk", {
      users: STAFF_IMPORT_ROWS.map(({ name, email, role, department, site, username }) =>
        ({ name, email, role, department, site, username }))
    });
    STAFF_IMPORT_ROWS = [];
    $("staffImportFile").value = "";
    $("staffImportBody").replaceChildren();
    $("staffImportPreview").classList.add("hidden");
    $("staffImportMessage").textContent = "";
    $("saveBulkStaffBtn").disabled = true;
    await reloadState();
    showToast("Staff users imported.");
  } catch (error) {
    showError(error);
  }
}

async function migrateNationalIds() {
  try {
    let total = 0;
    for (let round = 0; round < 50; round++) {
      const result = await apiRequest("migrate-national-ids");
      total += result.migrated;
      if (result.done) break;
    }
    showToast(`Hashed ${total} legacy National ID(s). You can now run supabase-04-null-plaintext-national-ids.sql.`);
  } catch (error) {
    showError(error);
  }
}

/* ------------------------------------------------------------------ inline edit form (replaces prompt()) */
function openEditPanel({ title, fields, submitLabel = "Save", onSubmit }) {
  EDIT_HANDLER = onSubmit;
  $("editPanelTitle").textContent = title;
  $("editPanelSubmit").textContent = submitLabel;
  const holder = $("editPanelFields");
  holder.replaceChildren();
  for (const field of fields) {
    const wrap = document.createElement("div");
    const label = document.createElement("label");
    label.htmlFor = `ep_${field.name}`;
    label.textContent = field.label;
    let control;
    if (field.type === "select") {
      control = document.createElement("select");
      for (const [value, text] of field.options) control.append(new Option(text, value));
    } else if (field.type === "textarea") {
      control = document.createElement("textarea");
    } else {
      control = document.createElement("input");
      control.type = field.type || "text";
      if (field.min != null) control.min = field.min;
      if (field.type === "number") control.step = "1";
    }
    control.id = `ep_${field.name}`;
    control.name = field.name;
    control.value = field.value ?? "";
    if (field.placeholder) control.placeholder = field.placeholder;
    wrap.append(label, control);
    holder.append(wrap);
  }
  $("editPanel").classList.remove("hidden");
  $("editPanel").scrollIntoView({ behavior: "smooth", block: "start" });
  holder.querySelector("input, select, textarea")?.focus();
}

function closeEditPanel() {
  EDIT_HANDLER = null;
  $("editPanel").classList.add("hidden");
  $("editPanelFields").replaceChildren();
}

async function submitEditPanel(event) {
  event.preventDefault();
  if (!EDIT_HANDLER) return;
  const values = {};
  for (const control of $("editPanelFields").querySelectorAll("input, select, textarea")) values[control.name] = control.value.trim();
  const button = $("editPanelSubmit");
  button.disabled = true;
  try {
    await EDIT_HANDLER(values);
    closeEditPanel();
  } catch (error) {
    showError(error);
  } finally {
    button.disabled = false;
  }
}

function editRoomSettings(roomCode) {
  const room = STATE.rooms.find(item => item.room_code === roomCode);
  if (!room) return;
  const privileged = isPrivilegedRoleFrontend(STATE.user.role);
  if (!privileged && room.trainer_id !== STATE.user.staff_id) return showError("You can only edit your own rooms.");
  const dailyTest = room.daily_test;
  const scenarioOptions = STATE.bank
    .map(item => [item.id, `${item.driver} (${item.lang}, ${item.dept})`]);
  const selectedDailyScenario = STATE.bank.find(item => item.id === dailyTest?.scenario_id);
  const fields = [
    { name: "team_name", label: "Team / batch name", value: room.team_name },
    { name: "timer_seconds", label: "Timer per turn", type: "select", value: String(room.timer_seconds || 120),
      options: [["60", "1 minute"], ["120", "2 minutes"], ["180", "3 minutes"], ["300", "5 minutes"]] },
    { name: "daily_scenario_id", label: "Today's scenario (blank clears today's test)", type: "select",
      value: dailyTest?.scenario_id || "", options: [["", "No daily scenario"], ...scenarioOptions] },
    { name: "daily_language", label: "Today's test language", type: "select",
      value: dailyTest?.language || selectedDailyScenario?.lang || "EN",
      options: [["EN", "English"], ["AR", "Arabic"]] },
    { name: "daily_timer_seconds", label: "Today's timer per turn", type: "select",
      value: String(dailyTest?.timer_seconds || room.timer_seconds || 120),
      options: [["60", "1 minute"], ["120", "2 minutes"], ["180", "3 minutes"], ["300", "5 minutes"]] },
    { name: "daily_rules", label: "Today's rules / instructions", type: "textarea",
      value: dailyTest?.rules?.instructions || "", placeholder: "Shown to trainees before the test" }
  ];
  if (privileged) {
    fields.push({ name: "department", label: "Department", type: "select", value: room.department,
      options: [["Customer Care", "Customer Care"], ["Universal", "Universal"]] });
    fields.push({ name: "trainer_id", label: "Trainer", type: "select", value: room.trainer_id,
      options: STATE.staff.filter(item => item.role === "trainer").map(item => [item.staff_id, `${item.name} (${item.department})`]) });
  }
  openEditPanel({
    title: `Edit room ${roomCode}`, fields,
    onSubmit: async values => {
      if (!values.team_name) throw new Error("Team / batch name is required.");
      await apiRequest("update-room", {
        room_code: roomCode,
        ...values,
        timer_seconds: Number(values.timer_seconds),
        daily_timer_seconds: Number(values.daily_timer_seconds)
      });
      await reloadState();
      showToast("Room updated.");
    }
  });
  $("ep_daily_scenario_id").addEventListener("change", event => {
    const scenario = STATE.bank.find(item => item.id === event.target.value);
    if (scenario) $("ep_daily_language").value = scenario.lang;
  });
}

function editTraineeContact(trainee) {
  openEditPanel({
    title: `Contacts for ${trainee.full_name}`,
    fields: [
      { name: "work_email", label: "Personal / Work Email", type: "email", value: trainee.work_email || "" },
      { name: "phone_number", label: "Phone Number", type: "tel", value: trainee.phone_number || "" },
      { name: "talabat_email", label: "Talabat Email (blank = Not Created Yet)", type: "email", value: trainee.talabat_email || "" }
    ],
    onSubmit: async values => {
      await apiRequest("update-trainee-contact", { trainee_id: trainee.trainee_id, ...values });
      await reloadState();
      showToast("Contacts updated.");
    }
  });
}

function assignUserNumber(userType, userId, currentNumber) {
  openEditPanel({
    title: "Assign a unique User Number",
    fields: [{ name: "user_number", label: "User Number", type: "number", min: 1, value: currentNumber || "" }],
    onSubmit: async values => {
      const userNumber = Number(values.user_number);
      if (!Number.isInteger(userNumber) || userNumber < 1) throw new Error("User Number must be a positive whole number.");
      await apiRequest("update-user-status", { user_type: userType, target_id: userId, user_number: userNumber });
      await reloadState();
      showToast("User number assigned.");
    }
  });
}

async function updateManagedUser(userType, userId, changes) {
  try {
    await apiRequest("update-user-status", { user_type: userType, target_id: userId, ...changes });
    await reloadState();
  } catch (error) {
    showError(error);
  }
}

async function copyInvite(url) {
  try {
    await navigator.clipboard.writeText(url);
    showToast("Invite link copied.");
  } catch (error) {
    showError(`Could not copy invite link: ${error.message}`);
  }
}

async function createRoom() {
  try {
    const teamName = $("rmName").value.trim();
    if (!teamName) throw new Error("Team / Batch Name is required.");
    const code = $("rmCode").value.trim().toUpperCase();
    if (code && !/^RM-[A-Z0-9]{6,12}$/.test(code)) throw new Error("Custom room codes look like RM- followed by 6 to 12 letters or digits.");
    await apiRequest("create-room", {
      room_code: code || undefined,
      team_name: teamName,
      department: $("rmDept").value,
      trainer_id: isPrivilegedRoleFrontend(STATE.user.role) ? $("rmTrainer").value : undefined
    });
    $("rmName").value = "";
    $("rmCode").value = "";
    await reloadState();
    showToast("Room created. Copy its invite link from the table below.");
  } catch (error) {
    showError(error);
  }
}

async function createHrInterviewRoom() {
  if (STATE.user.read_only) return showError("Your account is read-only. Contact the main admin.");
  const button = $("createHrRoomBtn");
  button.disabled = true;
  $("hrRoomResult").classList.add("hidden");
  try {
    const reference = $("hrRoomName").value.trim();
    if (!reference) throw new Error("Interview reference is required.");
    const code = $("hrRoomCode").value.trim().toUpperCase();
    if (code && !/^RM-[A-Z0-9]{6,12}$/.test(code)) {
      throw new Error("Custom room codes look like RM- followed by 6 to 12 letters or digits.");
    }
    const result = await apiRequest("create-room", {
      room_type: "interview",
      room_code: code || undefined,
      team_name: reference
    });
    $("hrRoomName").value = "";
    $("hrRoomCode").value = "";
    $("hrRoomCodeValue").textContent = result.room_code;
    $("hrRoomResult").classList.remove("hidden");
  } catch (error) {
    showError(error);
  } finally {
    button.disabled = Boolean(STATE.user.read_only);
  }
}

/* ------------------------------------------------------------------ trainee profile */
async function updateMyTalabatEmail() {
  const email = $("myTalabatEmail").value.trim();
  try {
    await apiRequest("update-own-contact", { talabat_email: email });
    await reloadState();
    showToast(email ? "Talabat email saved." : "Talabat email cleared.");
  } catch (error) {
    showError(error);
  }
}

async function dismissTalabatReminder() {
  try {
    await apiRequest("dismiss-talabat-reminder");
    $("talabatReminder").classList.add("hidden");
    if (STATE) STATE.user.talabat_email_reminder = false;
  } catch (error) {
    showError(error);
  }
}

/* ------------------------------------------------------------------ scenarios */
function renderScenarioBank() {
  $("bankCount").textContent = STATE.bank.length;
  $("tblBank").innerHTML = STATE.bank.map(item => `<tr>
    <td><code>${escapeHtml(item.id)}</code></td><td>${departmentBadge(item.dept)}</td>
    <td>${escapeHtml(item.channel)}</td><td>${escapeHtml(item.lang)}</td>
    <td>${escapeHtml(item.driver)}</td><td>${escapeHtml(item.partner || "")}</td></tr>`).join("");
}

function saveKey() {
  const key = $("inApiKey").value.trim();
  if (key) sessionStorage.setItem(KEY_STORAGE, key);
  else sessionStorage.removeItem(KEY_STORAGE);
  setMessage("Gemini key kept for this browser tab only.");
}

async function generateViaAi() {
  const key = sessionStorage.getItem(KEY_STORAGE);
  if (!key) return showError("Save your Gemini API key first.");
  setMessage("Generating scenario…");
  try {
    const dept = $("aiDept").value;
    const channel = $("aiChan").value;
    const lang = $("aiLang").value;
    const driver = $("aiDriver").value.trim() || "Order support inquiry";
    const prompt = `Create a realistic 4-turn live support chat for ${dept}, channel ${channel}, in ${lang === "AR" ? "Egyptian Arabic" : "English"}, about ${driver}. Return JSON only with keys dept, channel, lang, driver, partner, greeting, turns. turns must be an array of exactly four {incoming,target} objects.`;
    const response = await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent", {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { responseMimeType: "application/json" } })
    });
    const body = await response.json();
    if (!response.ok) throw new Error(body.error?.message || `Gemini returned HTTP ${response.status}`);
    const raw = body.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!raw) throw new Error("Gemini returned no scenario.");
    const scenario = validateScenario(JSON.parse(raw));
    await saveCustomScenario(scenario);
    setMessage("Generated scenario added to the bank.");
  } catch (error) {
    setMessage("");
    showError(error);
  }
}

async function addManualScenario() {
  try {
    const turns = [1, 2, 3, 4].map(number => ({
      incoming: $(`mIncoming${number}`).value.trim(),
      target: $(`mTarget${number}`).value.trim()
    }));
    const scenario = validateScenario({
      dept: $("mDept").value, channel: $("mChannel").value, lang: $("mLang").value,
      driver: $("mDriver").value.trim(), partner: $("mPartner").value.trim(),
      greeting: $("mGreeting").value.trim(), turns
    });
    await saveCustomScenario(scenario);
    $("manualScenarioForm").reset();
    setMessage("Manual scenario added to the bank.");
  } catch (error) {
    showError(error);
  }
}

function validateScenario(scenario) {
  const allowedChannels = ["customer_app", "rider", "vendor_portal", "godroid"];
  if (!["Customer Care", "Universal"].includes(scenario.dept)) throw new Error("Choose a valid department.");
  if (!allowedChannels.includes(scenario.channel)) throw new Error("Choose a valid channel.");
  if (!["AR", "EN"].includes(scenario.lang)) throw new Error("Choose AR or EN.");
  if (!scenario.driver || !scenario.greeting || !Array.isArray(scenario.turns) || scenario.turns.length !== 4) {
    throw new Error("A scenario needs a topic, greeting, and exactly four turns.");
  }
  if (scenario.turns.some(turn => !turn.incoming?.trim() || !turn.target?.trim())) {
    throw new Error("Each turn needs an incoming message and target reply.");
  }
  return {
    dept: scenario.dept, channel: scenario.channel, lang: scenario.lang,
    driver: scenario.driver, partner: scenario.partner || "", greeting: scenario.greeting,
    turns: scenario.turns.map(turn => ({ incoming: turn.incoming.trim(), target: turn.target.trim() }))
  };
}

async function saveCustomScenario(scenario) {
  await apiRequest("save-scenario", scenario);
  await reloadState();
}

/* ------------------------------------------------------------------ small helpers */
function departmentBadge(department) {
  const className = department === "Universal" ? "b-uni" : "b-cc";
  return `<span class="badge ${className}">${escapeHtml(department)}</span>`;
}

function todayISO() {
  return TextUtil.cairoDate(Date.now());
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character]);
}

function setBusy(button, busy, text) {
  button.disabled = busy;
  button.textContent = text;
}

function showGateError(error) {
  $("gateErr").textContent = error?.message || String(error);
}

function showToast(message, kind = "info", milliseconds = 4500) {
  const toast = $("toast");
  toast.textContent = message;
  toast.classList.toggle("toast-error", kind === "error");
  toast.classList.remove("hidden");
  clearTimeout(TOAST_TIMER);
  TOAST_TIMER = setTimeout(() => toast.classList.add("hidden"), milliseconds);
}

function showError(error) {
  showToast(error?.message || String(error), "error", 7000);
}

function setMessage(message) {
  $("genMsg").textContent = message;
}
