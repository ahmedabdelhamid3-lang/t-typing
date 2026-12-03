/* global BUILTIN_SCENARIOS, SUPABASE_URL, SUPABASE_ANON_KEY */
const ROOM_CODE = new URLSearchParams(window.location.search).get("room")?.trim().toUpperCase() || "";
const KEY_STORAGE = "tlb_gemini_key";
const SESSION_STORAGE_KEY = "tlb_app_session";
const API_URL = `${SUPABASE_URL}/functions/v1/app-api`;

let STATE = null;
let SESSION_TOKEN = sessionStorage.getItem(SESSION_STORAGE_KEY) || "";
let CUR_CHAT = null;
let TURN_I = 0;
let TURN_START = null;
let TURN_STATS = [];
let TEST_VIEW_MODE = false;
let TEST_STARTED_AT = null;
let TEST_DEADLINE = null;
let TEST_DURATION_SECONDS = 120;
let TEST_TIMER_ID = null;
let TEST_FINISHED = false;
let SCENARIO_SESSION_ID = "";
let SUBMITTING_TURN = false;

window.addEventListener("DOMContentLoaded", async () => {
  localStorage.removeItem("tlb_trainee_nid");
  document.getElementById("tRoomCode").value = ROOM_CODE;
  document.getElementById("tRoomCode").readOnly = Boolean(ROOM_CODE);
  document.getElementById("firstTimeFields").open = Boolean(ROOM_CODE);
  if (ROOM_CODE) await showRoomBanner();
  document.getElementById("inApiKey").value = localStorage.getItem(KEY_STORAGE) || "";
  document.getElementById("scDeptFilter").addEventListener("change", renderScoresTables);
  document.getElementById("typeInput").addEventListener("input", onTypeLive);
  document.getElementById("typeInput").addEventListener("keydown", onKeyCheck);
  document.getElementById("testDuration").addEventListener("change", updateTimerDisplay);
  document.getElementById("typeInput").addEventListener("paste", event => event.preventDefault());
  document.getElementById("typeInput").addEventListener("contextmenu", event => event.preventDefault());
  document.getElementById("chatBox").addEventListener("contextmenu", event => event.preventDefault());
  document.getElementById("promptBar").addEventListener("contextmenu", event => event.preventDefault());
  document.addEventListener("copy", event => event.preventDefault());
  document.addEventListener("cut", event => event.preventDefault());
  document.addEventListener("dragstart", event => event.preventDefault());
  document.getElementById("tNationalId").addEventListener("keydown", e => {
    if (e.key === "Enter") enterAsTrainee();
  });
  document.getElementById("sCode").addEventListener("keydown", e => {
    if (e.key === "Enter") enterAsStaff();
  });
  if (SESSION_TOKEN) {
    try {
      launchApp(await apiRequest("bootstrap", {}, SESSION_TOKEN));
    } catch (error) {
      clearSession();
      showGateError(error);
    }
  }
});

async function apiRequest(action, payload = {}, sessionToken = SESSION_TOKEN) {
  if (!SUPABASE_ANON_KEY || SUPABASE_ANON_KEY === "PASTE_PUBLISHABLE_KEY_HERE") {
    throw new Error("Add your Supabase publishable key to config.js before signing in.");
  }
  let response;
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
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error(`Supabase Edge Function returned an invalid response (HTTP ${response.status}).`);
  }
  if (!response.ok) {
    if (response.status === 401 && action === "bootstrap") clearSession();
    throw new Error(result.error || `Supabase Edge Function failed (HTTP ${response.status}).`);
  }
  return result;
}

function saveSession(token) {
  SESSION_TOKEN = token;
  sessionStorage.setItem(SESSION_STORAGE_KEY, token);
}

function clearSession() {
  SESSION_TOKEN = "";
  sessionStorage.removeItem(SESSION_STORAGE_KEY);
}

async function showRoomBanner() {
  const banner = document.getElementById("roomBanner");
  banner.classList.remove("hidden");
  banner.textContent = `Checking invite room ${ROOM_CODE}…`;
  try {
    const data = await apiRequest("room-info", { room_code: ROOM_CODE }, "");
    banner.textContent = data
      ? `Invited to ${data.team_name} (${data.department}) — Trainer: ${data.trainer_name}`
      : `Room ${ROOM_CODE} was not found or is closed.`;
  } catch (error) {
    banner.textContent = `Could not check invite room: ${error.message}`;
  }
}

function switchGate(mode) {
  document.getElementById("gateErr").textContent = "";
  document.getElementById("modeTraineeBtn").classList.toggle("active", mode === "trainee");
  document.getElementById("modeStaffBtn").classList.toggle("active", mode === "staff");
  document.getElementById("gateTrainee").classList.toggle("hidden", mode !== "trainee");
  document.getElementById("gateStaff").classList.toggle("hidden", mode !== "staff");
}

async function enterAsTrainee() {
  const button = document.getElementById("traineeBtn");
  const nationalId = document.getElementById("tNationalId").value.trim();
  const roomCode = document.getElementById("tRoomCode").value.trim().toUpperCase();
  const fullName = document.getElementById("tFullName").value.trim();
  const workEmail = document.getElementById("tWorkEmail").value.trim();
  const phoneNumber = document.getElementById("tPhoneNumber").value.trim();
  const talabatEmail = document.getElementById("tTalabatEmail").value.trim();
  setBusy(button, true, "Verifying…");
  try {
    if (!/^\d{14}$/.test(nationalId)) {
      document.getElementById("nationalIdHelp").textContent = "Invalid National ID: enter exactly 14 digits.";
      throw new Error("National ID must be exactly 14 digits.");
    }
    document.getElementById("nationalIdHelp").textContent = "National ID must be exactly 14 digits. It is used only to verify your trainee record.";
    const result = await apiRequest("trainee-login", {
      national_id: nationalId, room_code: roomCode, full_name: fullName,
      work_email: workEmail, phone_number: phoneNumber, talabat_email: talabatEmail
    }, "");
    saveSession(result.session_token);
    document.getElementById("tNationalId").value = "";
    document.getElementById("firstTimeFields").classList.add("hidden");
    launchApp(result.state);
  } catch (error) {
    showGateError(error);
  } finally {
    document.getElementById("tNationalId").value = "";
    setBusy(button, false, "Start Typing Session");
  }
}

async function enterAsStaff() {
  const button = document.getElementById("staffBtn");
  const code = document.getElementById("sCode").value.trim();
  setBusy(button, true, "Signing in…");
  try {
    if (!code) throw new Error("Enter your Staff Login Code.");
    const result = await apiRequest("staff-login", { staff_code: code }, "");
    saveSession(result.session_token);
    launchApp(result.state);
  } catch (error) {
    showGateError(error);
  } finally {
    setBusy(button, false, "Open Trainer / Admin Portal");
  }
}

async function loadStaffPortal() {
  launchApp(await apiRequest("bootstrap"));
}

function launchApp(payload) {
  const builtIns = payload.mode === "trainee"
    ? BUILTIN_SCENARIOS.filter(item => item.dept === payload.user.department)
    : BUILTIN_SCENARIOS;
  payload.bank = [...builtIns, ...(payload.bank || [])];
  STATE = payload;
  document.getElementById("gateCard").classList.add("hidden");
  document.getElementById("appArea").classList.remove("hidden");
  document.getElementById("topUser").classList.remove("hidden");
  document.getElementById("whoAmI").textContent = payload.mode === "trainee"
    ? `User #${payload.user.user_number} | ${payload.user.name} | Batch: ${payload.user.team_name}`
    : `${payload.user.name} (${roleLabel(payload.user.role)} | ${payload.user.department})`;
  document.getElementById("testViewBanner").classList.toggle("hidden", !TEST_VIEW_MODE);
  if (payload.mode === "trainee") {
    document.getElementById("myDailyScore").textContent = payload.myToday?.daily_score ?? "-";
    document.getElementById("traineeHistoryCard").classList.remove("hidden");
    document.getElementById("myProfileCard").classList.remove("hidden");
    document.getElementById("myUserNumber").textContent = `User #${payload.user.user_number}`;
    document.getElementById("myContactSummary").textContent =
      `${payload.user.work_email || "No email"} · ${payload.user.phone_number || "No phone"} · Talabat email: ${payload.user.talabat_email || "Not Created Yet"}`;
    document.getElementById("myTalabatEmail").value = payload.user.talabat_email || "";
    document.getElementById("talabatReminder").classList.toggle("hidden", !payload.user.talabat_email_reminder);
    renderMyHistory(payload.myHistory || []);
    document.getElementById("simDeptFilter").value = payload.user.department;
    document.getElementById("simDeptFilter").disabled = true;
  } else {
    document.getElementById("traineeHistoryCard").classList.add("hidden");
    document.getElementById("myProfileCard").classList.add("hidden");
    document.getElementById("talabatReminder").classList.add("hidden");
    document.getElementById("simDeptFilter").disabled = false;
  }
  setupTabs();
  if (payload.mode === "staff") refreshStaffViews();
  pickRandomScenario();
}

function signOut() {
  clearSession();
  STATE = null;
  location.reload();
}

function setupTabs() {
  const nav = document.getElementById("navBar");
  nav.replaceChildren();
  const tabs = [];
  if (STATE.mode === "staff") {
    tabs.push(["viewRooms", "Batch Rooms & Invite Links"]);
    tabs.push(["viewScores", "Daily Scores & Feed"]);
    if (isPrivilegedRoleFrontend(STATE.user.role)) {
      tabs.push(["viewStaff", "Trainers Management"]);
      document.getElementById("rmTrainerWrap").classList.remove("hidden");
    }
    tabs.push(["viewGen", "Chat Generator & Bank"]);
    if (isPrivilegedRoleFrontend(STATE.user.role)) tabs.push(["viewSim", "Test View (QA)"]);
    document.getElementById("modelKeyBox").classList.remove("hidden");
  } else {
    tabs.push(["viewSim", "Typing Test"]);
  }
  for (const [viewId, title] of tabs) {
    const button = document.createElement("button");
    button.className = "tbtn";
    button.textContent = title;
    button.addEventListener("click", () => {
      if (viewId === "viewSim" && STATE.mode === "staff" && isPrivilegedRoleFrontend(STATE.user.role)) {
        TEST_VIEW_MODE = true;
      } else {
        TEST_VIEW_MODE = false;
      }
      document.getElementById("testViewBanner").classList.toggle("hidden", !TEST_VIEW_MODE);
      document.querySelectorAll(".view-sec").forEach(section => section.classList.add("hidden"));
      nav.querySelectorAll(".tbtn").forEach(tab => tab.classList.remove("active"));
      document.getElementById(viewId).classList.remove("hidden");
      button.classList.add("active");
    });
    nav.append(button);
  }
  nav.firstElementChild?.click();
}

function isPrivilegedRoleFrontend(role) {
  return role === "admin" || role === "site_manager";
}

function roleLabel(role) {
  if (role === "site_manager") return "Site Manager (Super)";
  if (role === "admin") return "Admin";
  if (role === "trainer") return "Trainer";
  return String(role || "").toUpperCase();
}

function pickRandomScenario() {
  if (!STATE) return;
  if (TEST_STARTED_AT && !TEST_FINISHED && !confirm("Discard the current timed test and start a different scenario?")) return;
  if (TEST_TIMER_ID) clearInterval(TEST_TIMER_ID);
  TEST_TIMER_ID = null;
  const department = document.getElementById("simDeptFilter").value;
  const language = document.getElementById("simLangFilter").value;
  let options = STATE.bank.filter(item =>
    (department === "ALL" || item.dept === department) && (language === "ALL" || item.lang === language)
  );
  if (!options.length) options = STATE.bank;
  if (!options.length) {
    document.getElementById("curScenarioInfo").textContent = "No scenarios available";
    return;
  }
  CUR_CHAT = options[Math.floor(Math.random() * options.length)];
  TURN_I = 0;
  TURN_START = null;
  TURN_STATS = [];
  TEST_STARTED_AT = null;
  TEST_DEADLINE = null;
  TEST_FINISHED = false;
  SCENARIO_SESSION_ID = "";
  SUBMITTING_TURN = false;
  TEST_DURATION_SECONDS = Number(document.getElementById("testDuration").value) * 60;
  document.getElementById("testDuration").disabled = false;
  document.getElementById("startTestBtn").disabled = false;
  document.getElementById("startTestBtn").textContent = "Start test";
  document.getElementById("testStatus").textContent = "Choose a scenario, then start.";
  showLiveMetrics({ wpm: 0, accuracy: 0, errors: 0 });
  updateTimerDisplay();
  document.getElementById("chatBox").replaceChildren();
  const direction = CUR_CHAT.lang === "AR" ? "rtl" : "ltr";
  document.getElementById("chatBox").dir = direction;
  document.getElementById("promptBar").dir = direction;
  document.getElementById("typeInput").dir = direction;
  document.getElementById("curScenarioInfo").textContent = `${CUR_CHAT.dept} (${CUR_CHAT.channel}) — ${CUR_CHAT.driver}`;
  addChatBubble("sys", CUR_CHAT.greeting);
  loadTurnUI();
}

function addChatBubble(type, text) {
  const bubble = document.createElement("div");
  bubble.className = `msg ${type}`;
  bubble.textContent = text;
  const box = document.getElementById("chatBox");
  box.append(bubble);
  box.scrollTop = box.scrollHeight;
}

function loadTurnUI() {
  if (TURN_I >= CUR_CHAT.turns.length) {
    finishWholeChat("completed");
    return;
  }
  const input = document.getElementById("typeInput");
  input.disabled = !TEST_STARTED_AT || TEST_FINISHED;
  input.value = "";
  addChatBubble("in", CUR_CHAT.turns[TURN_I].incoming);
  renderPromptHighlight("");
  document.getElementById("turnCounter").textContent = `Turn ${TURN_I + 1} of ${CUR_CHAT.turns.length}`;
  if (!input.disabled) input.focus();
}

async function startTypingTest() {
  if (!CUR_CHAT || TEST_FINISHED || TEST_STARTED_AT) return;
  TEST_DURATION_SECONDS = Number(document.getElementById("testDuration").value) * 60;
  const button = document.getElementById("startTestBtn");
  setBusy(button, true, "Starting…");
  try {
    const session = await apiRequest("start-scenario-session", {
      scenario_id: CUR_CHAT.id,
      duration_seconds: TEST_DURATION_SECONDS
    });
    SCENARIO_SESSION_ID = session.session_id;
    TEST_STARTED_AT = Date.parse(session.started_at);
    TEST_DEADLINE = Date.parse(session.expires_at);
    document.getElementById("typeInput").disabled = false;
    document.getElementById("testDuration").disabled = true;
    document.getElementById("testStatus").textContent = "Test in progress";
    showLiveMetrics({ wpm: 0, accuracy: 0, errors: 0 });
    updateTimerDisplay();
    TEST_TIMER_ID = setInterval(updateTimerDisplay, 250);
    document.getElementById("typeInput").focus();
  } catch (error) {
    setBusy(button, false, "Start test");
    showError(error);
  }
}

function updateTimerDisplay() {
  const duration = Number(document.getElementById("testDuration").value || 2) * 60;
  const remaining = TEST_DEADLINE
    ? Math.max(0, Math.ceil((TEST_DEADLINE - Date.now()) / 1000))
    : duration;
  const display = document.getElementById("testTimer");
  display.textContent = `${String(Math.floor(remaining / 60)).padStart(2, "0")}:${String(remaining % 60).padStart(2, "0")}`;
  display.classList.toggle("timer-low", remaining > 0 && remaining <= 10);
  if (TEST_DEADLINE && remaining === 0 && !TEST_FINISHED) finishWholeChat("time expired");
}

function renderPromptHighlight(typed) {
  if (!CUR_CHAT || TURN_I >= CUR_CHAT.turns.length) return;
  const target = CUR_CHAT.turns[TURN_I].target;
  const fragment = document.createDocumentFragment();
  for (let i = 0; i < Math.max(target.length, typed.length); i++) {
    const character = document.createElement("span");
    character.textContent = i < target.length ? target[i] : typed[i];
    if (i < typed.length) character.className = typed[i] === target[i] ? "char-ok" : "char-err";
    fragment.append(character);
  }
  const prompt = document.getElementById("promptBar");
  prompt.replaceChildren(fragment);
}

function onTypeLive() {
  if (!CUR_CHAT || TEST_FINISHED || !TEST_STARTED_AT) return;
  const typed = document.getElementById("typeInput").value;
  renderPromptHighlight(typed);
  showLiveMetrics({
    wpm: 0,
    accuracy: calcAccuracy(CUR_CHAT.turns[TURN_I].target, typed),
    errors: countTypingErrors(CUR_CHAT.turns[TURN_I].target, typed)
  });
}

function onKeyCheck(event) {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    submitTurnLocal();
  }
}

async function submitTurnLocal() {
  if (!CUR_CHAT || TURN_I >= CUR_CHAT.turns.length || TEST_FINISHED || !TEST_STARTED_AT || SUBMITTING_TURN) return;
  const input = document.getElementById("typeInput");
  const typed = input.value;
  if (!typed.trim()) return;
  const target = CUR_CHAT.turns[TURN_I].target;
  const accuracy = calcAccuracy(target, typed);
  SUBMITTING_TURN = true;
  input.disabled = true;
  try {
    const turnIndex = TURN_I + 1;
    const result = await apiRequest("submit-scenario-turn", {
      session_id: SCENARIO_SESSION_ID,
      scenario_id: CUR_CHAT.id,
      turn_index: turnIndex
    });
    TURN_STATS.push({ typed, target });
    addChatBubble("out", typed);
    input.value = "";
    TURN_I++;
    showLiveMetrics({
      wpm: 0,
      accuracy,
      errors: countTypingErrors(target, typed)
    });
    if (result.completed) {
      await finishWholeChat("completed");
    } else {
      loadTurnUI();
    }
  } catch (error) {
    showError(error);
    input.disabled = false;
  } finally {
    SUBMITTING_TURN = false;
  }
}

function showLiveMetrics(metrics) {
  const liveTurn = document.getElementById("liveTurn");
  const liveAcc = document.getElementById("liveAcc");
  const liveErrors = document.getElementById("liveErrors");
  if (liveTurn) liveTurn.textContent = `${Math.min(TURN_I + 1, CUR_CHAT?.turns?.length || 4)} / ${CUR_CHAT?.turns?.length || 4}`;
  if (liveAcc) liveAcc.textContent = `${metrics.accuracy}%`;
  if (liveErrors) liveErrors.textContent = metrics.errors;
}

function countTypingErrors(target, typed) {
  let errors = 0;
  const compareLength = Math.max(target.length, typed.length);
  for (let index = 0; index < compareLength; index++) {
    if (target[index] !== typed[index]) errors++;
  }
  return errors;
}

async function finishWholeChat(reason) {
  if (TEST_FINISHED || !CUR_CHAT) return;
  TEST_FINISHED = true;
  if (TEST_TIMER_ID) clearInterval(TEST_TIMER_ID);
  TEST_TIMER_ID = null;
  const input = document.getElementById("typeInput");
  input.disabled = true;
  const elapsedSeconds = TEST_STARTED_AT
    ? Math.max(1, Math.min(TEST_DURATION_SECONDS, Math.ceil((Date.now() - TEST_STARTED_AT) / 1000)))
    : 0;
  const lastTarget = CUR_CHAT.turns[Math.max(0, TURN_I)]?.target || "";
  const averageAccuracy = TURN_STATS.length
    ? Number((TURN_STATS.reduce((sum, item) => sum + calcAccuracy(item.target, item.typed), 0) / TURN_STATS.length).toFixed(1))
    : 0;
  const typingErrors = TURN_STATS.reduce((sum, item) => sum + countTypingErrors(item.target, item.typed), 0);
  const prompt = document.getElementById("promptBar");
  prompt.dir = "ltr";
  const summary = `Scenario ${reason} — ${TURN_I} of 4 turns | ${averageAccuracy}% response accuracy | ${typingErrors} character differences`;
  document.getElementById("testStatus").textContent = "Test finished";
  document.getElementById("startTestBtn").textContent = "Test finished";
  document.getElementById("startTestBtn").disabled = true;
  prompt.textContent = summary;
  if (TEST_VIEW_MODE && STATE.mode === "staff") {
    prompt.textContent += " | QA preview. This run was not saved.";
    return;
  }
  if (STATE.mode !== "trainee") {
    prompt.textContent += " | Preview only — not saved.";
    return;
  }
  try {
    prompt.textContent += " | Saving…";
    const completed = await apiRequest("complete-scenario-session", {
      session_id: SCENARIO_SESSION_ID,
      scenario_id: CUR_CHAT.id, department: CUR_CHAT.dept,
      outcome: reason,
      duration_seconds: elapsedSeconds,
      timer_minutes: TEST_DURATION_SECONDS / 60,
      accuracy: averageAccuracy,
      typing_errors: typingErrors
    });
    document.getElementById("myDailyScore").textContent = completed.daily_score ?? "-";
    prompt.textContent = completed.anomalous_reason
      ? `${summary} | Recorded with review flag: ${completed.anomalous_reason}.`
      : `${summary} | Saved.`;
    STATE.myHistory = completed.history || [];
    renderMyHistory(STATE.myHistory);
  } catch (error) {
    prompt.textContent = `Chat completed, but saving failed: ${error.message}`;
  }
}

function calcAccuracy(target, typed) {
  if (!typed.length) return 0;
  let matches = 0;
  for (let index = 0; index < Math.min(target.length, typed.length); index++) {
    if (target[index] === typed[index]) matches++;
  }
  return Number(((matches / Math.max(target.length, typed.length, 1)) * 100).toFixed(1));
}

function dailyScore(avgWpm, avgAcc, targetWpm) {
  return Number(Math.min(100, Math.min(avgWpm / targetWpm, 1.15) * 60 + (avgAcc / 100) * 40).toFixed(1));
}

function computeDailyScores(rows, defaultTargetWpm = 40, rooms = STATE?.rooms || []) {
  const groups = new Map();
  for (const row of rows) {
    const key = `${row.session_date}|${row.trainee_id || `${row.room_code}|${row.full_name}`}`;
    if (!groups.has(key)) groups.set(key, {
      date: row.session_date, trainee_id: row.trainee_id, name: row.full_name,
      room_code: row.room_code, team_name: row.team_name, department: row.department,
      chats: 0, wpm: 0, accuracy: 0
    });
    const group = groups.get(key);
    group.chats++;
    group.wpm += Number(row.wpm) || 0;
    group.accuracy += Number(row.accuracy) || 0;
  }
  return [...groups.values()].map(group => {
    const avgWpm = group.wpm / group.chats;
    const avgAcc = group.accuracy / group.chats;
    const room = rooms.find(item => item.room_code === group.room_code);
    return {
      ...group, avg_wpm: avgWpm.toFixed(1), avg_acc: avgAcc.toFixed(1),
      daily_score: dailyScore(avgWpm, avgAcc, Number(room?.target_wpm) || defaultTargetWpm).toFixed(1)
    };
  }).sort((a, b) => b.date.localeCompare(a.date));
}

function refreshStaffViews() {
  const roomOptions = '<option value="ALL">All Batch Rooms</option>' +
    STATE.rooms.map(room => `<option value="${escapeHtml(room.room_code)}">${escapeHtml(room.team_name)} (${escapeHtml(room.room_code)})</option>`).join("");
  document.getElementById("trRoomFilter").innerHTML = roomOptions;
  document.getElementById("scRoomFilter").innerHTML = roomOptions;
  if (isPrivilegedRoleFrontend(STATE.user.role)) {
    document.getElementById("rmTrainer").innerHTML = STATE.staff.filter(item => item.role === "trainer")
      .map(item => `<option value="${escapeHtml(item.staff_id)}">${escapeHtml(item.name)} (${escapeHtml(item.department)})</option>`).join("");
    const roleSelect = document.getElementById("stRole");
    if (STATE.user.is_primary_admin) {
      roleSelect.innerHTML = '<option value="trainer">Trainer</option><option value="site_manager">Site Manager (Super)</option><option value="admin">Co-Admin</option>';
      roleSelect.disabled = false;
    } else {
      roleSelect.innerHTML = '<option value="trainer">Trainer</option>';
      roleSelect.value = "trainer";
      roleSelect.disabled = true;
    }
    renderStaffTable();
  } else if (STATE.user.department !== "ALL") {
    document.getElementById("rmDept").value = STATE.user.department;
    document.getElementById("rmDept").disabled = true;
  }
  renderRoomsTable();
  renderTraineesTable();
  renderScoresTables();
  renderScenarioBank();
}

function renderRoomsTable() {
  const body = document.getElementById("tblRooms");
  body.replaceChildren();
  for (const room of STATE.rooms) {
    const count = STATE.trainees.filter(trainee => trainee.room_code === room.room_code).length;
    const invite = new URL(window.location.href);
    invite.search = "";
    invite.searchParams.set("room", room.room_code);
    const row = document.createElement("tr");
    row.innerHTML = `<td><span class="code-pill">${escapeHtml(room.room_code)}</span></td>
      <td><b>${escapeHtml(room.team_name)}</b></td><td>${departmentBadge(room.department)}</td>
      <td>${escapeHtml(room.trainer_name)}</td><td>${count} Trainees</td><td></td>`;
    const actions = row.cells[5];
    const copyButton = document.createElement("button");
    copyButton.className = "btn btn-sm";
    copyButton.textContent = "Copy Invite Link";
    copyButton.addEventListener("click", () => copyInvite(invite.href));
    actions.append(copyButton, document.createTextNode(" "));
    const editButton = document.createElement("button");
    editButton.className = "btn btn-outline btn-sm";
    editButton.textContent = "Edit";
    editButton.addEventListener("click", () => editRoomSettings(room.room_code));
    actions.append(editButton);
    body.append(row);
  }
  if (!STATE.rooms.length) body.innerHTML = '<tr><td colspan="6">No batch rooms created yet.</td></tr>';
}

async function editRoomSettings(roomCode) {
  const room = STATE.rooms.find(item => item.room_code === roomCode);
  if (!room) return;
  if (!isPrivilegedRoleFrontend(STATE.user.role) && room.trainer_id !== STATE.user.staff_id) {
    return showError("You can only edit your own rooms.");
  }
  const teamName = prompt("Team / batch name:", room.team_name);
  if (teamName === null) return;
  const targetWpm = prompt("Target WPM:", String(room.target_wpm || 40));
  if (targetWpm === null) return;
  const updates = {
    team_name: teamName.trim(),
    target_wpm: Number(targetWpm) || 40
  };
  if (isPrivilegedRoleFrontend(STATE.user.role)) {
    const department = prompt("Department (Customer Care or Universal):", room.department);
    if (department === null) return;
    if (!["Customer Care", "Universal"].includes(department)) return showError("Choose a valid department.");
    updates.department = department;
    const trainerId = prompt(
      `Assign trainer staff ID (${STATE.staff.filter(item => item.role === "trainer").map(item => item.staff_id).join(", ")}):`,
      room.trainer_id || ""
    );
    if (trainerId === null) return;
    const trainer = STATE.staff.find(item => item.staff_id === trainerId && item.role === "trainer");
    if (!trainer) return showError("Select an existing trainer staff ID.");
    updates.trainer_id = trainer.staff_id;
    updates.trainer_name = trainer.name;
  }
  if (!updates.team_name) return showError("Team / batch name is required.");
  try {
    await apiRequest("update-room", { room_code: roomCode, ...updates });
    await loadStaffPortal();
  } catch (error) {
    showError(error);
  }
}

async function copyInvite(url) {
  try {
    await navigator.clipboard.writeText(url);
    alert("Invite link copied.");
  } catch (error) {
    showError(`Could not copy invite link: ${error.message}`);
  }
}

async function createRoom() {
  try {
    const teamName = document.getElementById("rmName").value.trim();
    if (!teamName) throw new Error("Team / Batch Name is required.");
    const codeInput = document.getElementById("rmCode").value.trim().toUpperCase();
    const room = {
      room_code: codeInput || `RM-${Math.floor(1000 + Math.random() * 9000)}`,
      team_name: teamName,
      department: document.getElementById("rmDept").value,
      trainer_id: isPrivilegedRoleFrontend(STATE.user.role) ? document.getElementById("rmTrainer").value : undefined,
      target_wpm: Number(document.getElementById("rmWpm").value) || 40,
      active: true
    };
    await apiRequest("create-room", room);
    document.getElementById("rmName").value = "";
    document.getElementById("rmCode").value = "";
    await loadStaffPortal();
  } catch (error) {
    showError(error);
  }
}

function renderTraineesTable() {
  const roomCode = document.getElementById("trRoomFilter").value;
  const trainees = STATE.trainees.filter(item => roomCode === "ALL" || item.room_code === roomCode);
  const body = document.getElementById("tblTrainees");
  body.replaceChildren();
  for (const trainee of trainees) {
    const row = document.createElement("tr");
    row.innerHTML = `<td><span class="code-pill">#${escapeHtml(trainee.user_number)}</span></td>
      <td><b>${escapeHtml(trainee.full_name)}</b></td>
      <td>${escapeHtml(trainee.team_name)} (${escapeHtml(trainee.room_code)})</td>
      <td>${departmentBadge(trainee.department)}</td>
      <td>${escapeHtml(trainee.work_email || "—")}</td>
      <td>${escapeHtml(trainee.phone_number || "—")}</td>
      <td>${trainee.talabat_email ? escapeHtml(trainee.talabat_email) : '<span class="badge badge-restricted">Not Created Yet</span>'}</td>
      <td>${statusBadges(trainee)}</td>
      <td>${escapeHtml(trainee.joined_at || "")}</td><td></td>`;
    const controls = row.cells[9];
    controls.append(makeActionButton("Edit contacts", "btn btn-outline btn-sm", () => editTraineeContact(trainee)));
    if (isPrivilegedRoleFrontend(STATE.user.role)) {
      controls.append(document.createTextNode(" "));
      controls.append(makeActionButton("User #", "btn btn-outline btn-sm",
        () => assignUserNumber("trainee", trainee.trainee_id, trainee.user_number)));
      controls.append(document.createTextNode(" "));
      controls.append(makeActionButton(trainee.active ? "Deactivate" : "Activate", "btn btn-outline btn-sm",
        () => updateManagedUser("trainee", trainee.trainee_id, { active: !trainee.active })));
      controls.append(document.createTextNode(" "));
      controls.append(makeActionButton(trainee.access_restricted ? "Restore access" : "Restrict", "btn btn-outline btn-sm",
        () => updateManagedUser("trainee", trainee.trainee_id, { access_restricted: !trainee.access_restricted })));
    }
    body.append(row);
  }
  if (!trainees.length) body.innerHTML = '<tr><td colspan="10">No trainees have joined these rooms yet.</td></tr>';
}

function makeActionButton(label, className, handler) {
  const button = document.createElement("button");
  button.className = className;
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

async function editTraineeContact(trainee) {
  const workEmail = prompt("Personal / Work Email:", trainee.work_email || "");
  if (workEmail === null) return;
  const phoneNumber = prompt("Phone Number:", trainee.phone_number || "");
  if (phoneNumber === null) return;
  const talabatEmail = prompt("Talabat Email (leave blank if not created yet):", trainee.talabat_email || "");
  if (talabatEmail === null) return;
  try {
    await apiRequest("update-trainee-contact", {
      trainee_id: trainee.trainee_id,
      work_email: workEmail.trim().toLowerCase(),
      phone_number: phoneNumber.trim(),
      talabat_email: talabatEmail.trim().toLowerCase()
    });
    await loadStaffPortal();
  } catch (error) {
    showError(error);
  }
}

async function updateMyTalabatEmail() {
  const email = document.getElementById("myTalabatEmail").value.trim();
  try {
    await apiRequest("update-own-contact", { talabat_email: email });
    await loadStaffPortal();
  } catch (error) {
    showError(error);
  }
}

async function assignUserNumber(userType, userId, currentNumber) {
  const input = prompt("Assign a unique User Number:", String(currentNumber || ""));
  if (input === null) return;
  const userNumber = Number(input);
  if (!Number.isInteger(userNumber) || userNumber < 1) return showError("User Number must be a positive whole number.");
  await updateManagedUser(userType, userId, { user_number: userNumber });
}

async function updateManagedUser(userType, userId, changes) {
  try {
    await apiRequest("update-user-status", { user_type: userType, target_id: userId, ...changes });
    await loadStaffPortal();
  } catch (error) {
    showError(error);
  }
}

function renderScoresTables() {
  if (!STATE) return;
  const roomCode = document.getElementById("scRoomFilter").value;
  const department = document.getElementById("scDeptFilter").value;
  const daily = STATE.daily.filter(item =>
    (roomCode === "ALL" || item.room_code === roomCode) &&
    (department === "ALL" || item.department === department)
  );
  const recent = STATE.recentLogs.filter(item =>
    (roomCode === "ALL" || item.room_code === roomCode) &&
    (department === "ALL" || item.department === department)
  );
  document.getElementById("kpiTrainees").textContent = new Set(daily.map(item => `${item.room_code}|${item.name}`)).size;
  document.getElementById("kpiChats").textContent = daily.reduce((sum, item) => sum + item.chats, 0);
  document.getElementById("kpiWpm").textContent = daily.length
    ? (daily.reduce((sum, item) => sum + Number(item.avg_wpm), 0) / daily.length).toFixed(1) : "0.0";
  document.getElementById("kpiAcc").textContent = daily.length
    ? `${(daily.reduce((sum, item) => sum + Number(item.avg_acc), 0) / daily.length).toFixed(1)}%` : "0.0%";
  document.getElementById("tblDaily").innerHTML = daily.map(item => `<tr>
    <td>${escapeHtml(item.date)}</td><td>${escapeHtml(item.team_name)}</td><td>${departmentBadge(item.department)}</td>
    <td><b>${escapeHtml(item.name)}</b></td><td>${item.chats}</td><td>${item.avg_wpm}</td>
    <td>${item.avg_acc}%</td><td><b>${item.daily_score}</b></td></tr>`).join("") ||
    '<tr><td colspan="8">No typing scores logged yet.</td></tr>';
  document.getElementById("tblRecent").innerHTML = recent.map(item => `<tr>
    <td>${escapeHtml(item.created_at || "")}</td><td>${escapeHtml(item.team_name)}</td>
    <td>${escapeHtml(item.full_name)}</td><td><code>${escapeHtml(item.scenario_id)}</code></td>
    <td>${item.wpm}</td><td>${item.accuracy}%</td><td>${item.score}</td></tr>`).join("") ||
    '<tr><td colspan="7">No recent activity.</td></tr>';
}

function renderMyHistory(rows) {
  const body = document.getElementById("tblMyHistory");
  if (!body) return;
  body.innerHTML = rows.map(row => `<tr>
    <td>${escapeHtml(row.session_date || "")}</td>
    <td>${escapeHtml(row.room_code || "")}</td>
    <td><code>${escapeHtml(row.scenario_id || "")}</code></td>
    <td>${Number(row.wpm || 0).toFixed(1)}</td>
    <td>${Number(row.accuracy || 0).toFixed(1)}%</td>
    <td><b>${Number(row.score || 0).toFixed(1)}</b></td>
  </tr>`).join("") || '<tr><td colspan="6">No completed chats yet.</td></tr>';
}

function exportScoresCsv() {
  const headers = ["Date", "Team", "Department", "Trainee", "Completed Chats", "Avg WPM", "Avg Accuracy", "Daily Score"];
  const data = [...document.querySelectorAll("#tblDaily tr")]
    .filter(row => row.cells.length === headers.length)
    .map(row => [...row.cells].map(cell => cell.textContent.trim()));
  const csv = [headers, ...data].map(row => row.map(csvCell).join(",")).join("\r\n");
  const blob = new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = `typing-scoreboard-${todayISO()}.csv`;
  link.click();
  URL.revokeObjectURL(link.href);
}

function csvCell(value) {
  return `"${String(value).replace(/"/g, '""')}"`;
}

function renderStaffTable() {
  const body = document.getElementById("tblStaff");
  body.replaceChildren();
  for (const member of STATE.staff) {
    const row = document.createElement("tr");
    row.innerHTML = `<td><span class="code-pill">#${escapeHtml(member.user_number)}</span></td>
      <td>${escapeHtml(member.name)}</td>
      <td>${escapeHtml(roleLabel(member.role))}</td>
      <td>${departmentBadge(member.department)}</td>
      <td>${statusBadges(member)}</td>
      <td><span class="badge badge-restricted">Hidden</span></td><td></td>`;
    const actions = row.cells[6];
    actions.append(makeActionButton("Edit", "btn btn-outline btn-sm", () => editStaff(member.staff_id)));
    actions.append(document.createTextNode(" "));
    actions.append(makeActionButton("User #", "btn btn-outline btn-sm",
      () => assignUserNumber("staff", member.staff_id, member.user_number)));
    actions.append(document.createTextNode(" "));
    actions.append(makeActionButton(member.active ? "Deactivate" : "Activate", "btn btn-outline btn-sm",
      () => updateManagedUser("staff", member.staff_id, { active: !member.active })));
    actions.append(document.createTextNode(" "));
    actions.append(makeActionButton(member.access_restricted ? "Restore access" : "Restrict", "btn btn-outline btn-sm",
      () => updateManagedUser("staff", member.staff_id, { access_restricted: !member.access_restricted })));
    body.append(row);
  }
}

function editStaff(staffId) {
  const member = STATE.staff.find(item => item.staff_id === staffId);
  if (!member) return;
  document.getElementById("stId").value = member.staff_id;
  document.getElementById("stName").value = member.name;
  document.getElementById("stRole").value = member.role;
  document.getElementById("stDept").value = member.department;
  document.getElementById("stCode").value = "";
  document.getElementById("stUserNumber").value = member.user_number || "";
  document.getElementById("stNumberWrap").classList.remove("hidden");
}

function clearStaffForm() {
  document.getElementById("stId").value = "";
  document.getElementById("stName").value = "";
  document.getElementById("stRole").value = "trainer";
  document.getElementById("stDept").value = "Customer Care";
  document.getElementById("stCode").value = "";
  document.getElementById("stUserNumber").value = "";
  document.getElementById("stNumberWrap").classList.add("hidden");
}

async function saveStaff() {
  if (!isPrivilegedRoleFrontend(STATE.user.role)) return showError("Only admins and site managers can manage trainers.");
  try {
    const staffId = document.getElementById("stId").value;
    const current = STATE.staff.find(item => item.staff_id === staffId);
    const payload = {
      name: document.getElementById("stName").value.trim(),
      role: document.getElementById("stRole").value,
      department: document.getElementById("stDept").value,
      staff_code: document.getElementById("stCode").value.trim() || undefined,
      active: true
    };
    if (!payload.name || (!staffId && !payload.staff_code)) {
      throw new Error("Name and a unique Staff Login Code are required for new users.");
    }
    await apiRequest("save-staff", { staff_id: staffId || undefined, ...payload });
    const assignedNumber = document.getElementById("stUserNumber").value.trim();
    if (staffId && assignedNumber && Number(assignedNumber) !== Number(current?.user_number)) {
      await apiRequest("update-user-status", {
        user_type: "staff", target_id: staffId, user_number: Number(assignedNumber)
      });
    }
    clearStaffForm();
    await loadStaffPortal();
  } catch (error) {
    showError(error);
  }
}

function renderScenarioBank() {
  document.getElementById("bankCount").textContent = STATE.bank.length;
  document.getElementById("tblBank").innerHTML = STATE.bank.map(item => `<tr>
    <td><code>${escapeHtml(item.id)}</code></td><td>${departmentBadge(item.dept)}</td>
    <td>${escapeHtml(item.channel)}</td><td>${escapeHtml(item.lang)}</td>
    <td>${escapeHtml(item.driver)}</td><td>${escapeHtml(item.partner || "")}</td></tr>`).join("");
}

function saveKey() {
  const key = document.getElementById("inApiKey").value.trim();
  if (key) localStorage.setItem(KEY_STORAGE, key);
  else localStorage.removeItem(KEY_STORAGE);
  document.getElementById("genMsg").textContent = "Gemini key saved in this browser only.";
}

async function generateViaAi() {
  const key = localStorage.getItem(KEY_STORAGE);
  if (!key) return showError("Save your Gemini API key first.");
  setMessage("Generating scenario…");
  try {
    const dept = document.getElementById("aiDept").value;
    const channel = document.getElementById("aiChan").value;
    const lang = document.getElementById("aiLang").value;
    const driver = document.getElementById("aiDriver").value.trim() || "Order support inquiry";
    const prompt = `Create a realistic 4-turn live support chat for ${dept}, channel ${channel}, in ${lang === "AR" ? "Egyptian Arabic" : "English"}, about ${driver}. Return JSON only with keys dept, channel, lang, driver, partner, greeting, turns. turns must be an array of exactly four {incoming,target} objects.`;
    const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent?key=${encodeURIComponent(key)}`, {
      method: "POST", headers: { "Content-Type": "application/json" },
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
      incoming: document.getElementById(`mIncoming${number}`).value.trim(),
      target: document.getElementById(`mTarget${number}`).value.trim()
    }));
    const scenario = validateScenario({
      dept: document.getElementById("mDept").value,
      channel: document.getElementById("mChannel").value,
      lang: document.getElementById("mLang").value,
      driver: document.getElementById("mDriver").value.trim(),
      partner: document.getElementById("mPartner").value.trim(),
      greeting: document.getElementById("mGreeting").value.trim(),
      turns
    });
    await saveCustomScenario(scenario);
    document.getElementById("manualScenarioForm").reset();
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
  await loadStaffPortal();
}

function departmentBadge(department) {
  const className = department === "Universal" ? "b-uni" : "b-cc";
  return `<span class="badge ${className}">${escapeHtml(department)}</span>`;
}

function todayISO() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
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
  document.getElementById("gateErr").textContent = error?.message || String(error);
}

function showError(error) {
  const message = error?.message || String(error);
  alert(message);
}

function setMessage(message) {
  document.getElementById("genMsg").textContent = message;
}
