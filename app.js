/* global supabase, BUILTIN_SCENARIOS, SUPABASE_URL, SUPABASE_ANON_KEY */
const db = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const ROOM_CODE = new URLSearchParams(window.location.search).get("room")?.trim().toUpperCase() || "";
const KEY_STORAGE = "tlb_gemini_key";

let STATE = null;
let CUR_CHAT = null;
let TURN_I = 0;
let TURN_START = null;
let TURN_STATS = [];

window.addEventListener("DOMContentLoaded", async () => {
  const savedId = localStorage.getItem("tlb_trainee_nid") || "";
  document.getElementById("tNationalId").value = savedId;
  document.getElementById("firstTimeFields").classList.toggle("hidden", Boolean(savedId));
  document.getElementById("tRoomCode").value = ROOM_CODE;
  document.getElementById("tRoomCode").readOnly = Boolean(ROOM_CODE);
  if (ROOM_CODE) await showRoomBanner();
  document.getElementById("inApiKey").value = localStorage.getItem(KEY_STORAGE) || "";
  document.getElementById("scDeptFilter").addEventListener("change", renderScoresTables);
  document.getElementById("typeInput").addEventListener("input", onTypeLive);
  document.getElementById("typeInput").addEventListener("keydown", onKeyCheck);
  document.getElementById("tNationalId").addEventListener("keydown", e => {
    if (e.key === "Enter") enterAsTrainee();
  });
  document.getElementById("sCode").addEventListener("keydown", e => {
    if (e.key === "Enter") enterAsStaff();
  });
});

async function showRoomBanner() {
  const banner = document.getElementById("roomBanner");
  banner.classList.remove("hidden");
  banner.textContent = `Checking invite room ${ROOM_CODE}…`;
  const { data, error } = await db.from("batch_rooms")
    .select("room_code,team_name,department,trainer_name,active")
    .eq("room_code", ROOM_CODE).maybeSingle();
  if (error) {
    banner.textContent = `Could not check room: ${error.message}`;
    return;
  }
  banner.textContent = data && data.active
    ? `Invited to ${data.team_name} (${data.department}) — Trainer: ${data.trainer_name}`
    : `Room ${ROOM_CODE} was not found or is closed.`;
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
  setBusy(button, true, "Verifying…");
  try {
    if (!/^\d{14}$/.test(nationalId)) throw new Error("National ID must be exactly 14 digits.");
    let { data: trainee, error } = await db.from("trainees").select("*").eq("national_id", nationalId).maybeSingle();
    if (error) throw error;
    if (trainee) document.getElementById("firstTimeFields").classList.add("hidden");
    if (!trainee) {
      document.getElementById("firstTimeFields").classList.remove("hidden");
      if (!roomCode) throw new Error("ID not registered. Use your trainer's invite link or enter a Room Code and Full Name.");
      if (fullName.length < 3) throw new Error("Enter your full name to register for the first time.");
      const { data: room, error: roomError } = await db.from("batch_rooms")
        .select("*").eq("room_code", roomCode).eq("active", true).maybeSingle();
      if (roomError) throw roomError;
      if (!room) throw new Error("That room code is invalid or inactive.");
      const row = {
        national_id: nationalId, full_name: fullName, room_code: room.room_code,
        team_name: room.team_name, department: room.department, trainer_id: room.trainer_id,
        trainer_name: room.trainer_name, work_email: "", target_wpm: room.target_wpm || 40, active: true
      };
      const inserted = await db.from("trainees").insert(row).select("*").single();
      if (inserted.error) throw inserted.error;
      trainee = inserted.data;
    }
    if (!trainee.active) throw new Error("Your trainee profile is inactive. Please contact your trainer.");
    localStorage.setItem("tlb_trainee_nid", nationalId);
    const bank = await loadScenarioBank(trainee.department);
    const { data: todayRows, error: resultError } = await db.from("results_log")
      .select("*").eq("national_id", nationalId).eq("session_date", todayISO());
    if (resultError) throw resultError;
    launchApp({
      mode: "trainee",
      user: {
        national_id: nationalId, name: trainee.full_name, role: "agent",
        department: trainee.department, room_code: trainee.room_code, team_name: trainee.team_name,
        trainer_id: trainee.trainer_id, trainer_name: trainee.trainer_name,
        target_wpm: Number(trainee.target_wpm) || 40
      },
      bank,
      myToday: computeDailyScores(todayRows || [], Number(trainee.target_wpm) || 40)[0] || null
    });
  } catch (error) {
    showGateError(error);
  } finally {
    setBusy(button, false, "Start Typing Session");
  }
}

async function enterAsStaff() {
  const button = document.getElementById("staffBtn");
  const code = document.getElementById("sCode").value.trim();
  setBusy(button, true, "Signing in…");
  try {
    if (!code) throw new Error("Enter your Staff Login Code.");
    let { data: staff, error } = await db.from("staff").select("*").ilike("staff_code", code).maybeSingle();
    if (error) throw error;
    if (staff && !staff.active) throw new Error("This staff account is inactive.");
    if (!staff && ["1001", "adm-1001"].includes(code.toLowerCase())) {
      staff = { staff_id: "system-admin", name: "System Admin", role: "admin", department: "ALL", staff_code: "1001", active: true };
    }
    if (!staff) throw new Error("Invalid Staff Code. Default Admin Code: 1001.");
    await loadStaffPortal(staff);
  } catch (error) {
    showGateError(error);
  } finally {
    setBusy(button, false, "Open Trainer / Admin Portal");
  }
}

async function loadScenarioBank(department) {
  const { data, error } = await db.from("custom_scenarios").select("*").order("created_at", { ascending: false });
  if (error) throw error;
  const custom = (data || []).map(row => ({
    id: row.id, dept: row.dept, channel: row.channel, lang: row.lang, driver: row.driver,
    partner: row.partner || "", greeting: row.greeting, turns: row.turns
  }));
  const all = [...BUILTIN_SCENARIOS, ...custom];
  return department ? all.filter(item => item.dept === department) : all;
}

async function loadStaffPortal(staff) {
  const isAdmin = staff.role === "admin";
  let roomQuery = db.from("batch_rooms").select("*").order("created_at", { ascending: false });
  if (!isAdmin) roomQuery = roomQuery.eq("trainer_id", staff.staff_id);
  const [roomsResult, traineesResult, resultsResult, staffResult, bank] = await Promise.all([
    roomQuery,
    isAdmin
      ? db.from("trainees").select("*").order("joined_at", { ascending: false })
      : db.from("trainees").select("*").eq("trainer_id", staff.staff_id).order("joined_at", { ascending: false }),
    isAdmin
      ? db.from("results_log").select("*").order("created_at", { ascending: false }).limit(2000)
      : db.from("results_log").select("*").eq("trainer_id", staff.staff_id).order("created_at", { ascending: false }).limit(2000),
    isAdmin ? db.from("staff").select("*").order("name") : Promise.resolve({ data: [], error: null }),
    loadScenarioBank()
  ]);
  for (const result of [roomsResult, traineesResult, resultsResult, staffResult]) {
    if (result.error) throw result.error;
  }
  const rooms = roomsResult.data || [];
  const roomCodes = new Set(rooms.map(room => room.room_code));
  const trainees = (traineesResult.data || []).filter(t => isAdmin || roomCodes.has(t.room_code));
  const logs = (resultsResult.data || []).filter(row => isAdmin || roomCodes.has(row.room_code));
  const state = {
    mode: "staff", user: {
      staff_id: staff.staff_id, name: staff.name, role: staff.role,
      department: staff.department || "Customer Care", staff_code: staff.staff_code, target_wpm: 40
    },
    rooms, trainees, recentLogs: logs, daily: computeDailyScores(logs, 40, rooms),
    staff: staffResult.data || [], bank
  };
  launchApp(state);
}

function launchApp(payload) {
  STATE = payload;
  document.getElementById("gateCard").classList.add("hidden");
  document.getElementById("appArea").classList.remove("hidden");
  document.getElementById("topUser").classList.remove("hidden");
  document.getElementById("whoAmI").textContent = payload.mode === "trainee"
    ? `${payload.user.name} | ID: ${payload.user.national_id} | Batch: ${payload.user.team_name}`
    : `${payload.user.name} (${payload.user.role.toUpperCase()} | ${payload.user.department})`;
  if (payload.mode === "trainee") {
    document.getElementById("myDailyScore").textContent = payload.myToday?.daily_score ?? "-";
    document.getElementById("simDeptFilter").value = payload.user.department;
    document.getElementById("simDeptFilter").disabled = true;
  } else {
    document.getElementById("simDeptFilter").disabled = false;
  }
  setupTabs();
  if (payload.mode === "staff") refreshStaffViews();
  pickRandomScenario();
}

function signOut() {
  localStorage.removeItem("tlb_trainee_nid");
  location.reload();
}

function setupTabs() {
  const nav = document.getElementById("navBar");
  nav.replaceChildren();
  const tabs = [];
  if (STATE.mode === "staff") {
    tabs.push(["viewRooms", "Batch Rooms & Invite Links"]);
    tabs.push(["viewScores", "Daily Scores & Feed"]);
    document.getElementById("modelKeyBox").classList.remove("hidden");
    if (STATE.user.role === "admin") {
      tabs.push(["viewStaff", "Trainers Management"]);
      document.getElementById("rmTrainerWrap").classList.remove("hidden");
    }
    tabs.push(["viewGen", "Chat Generator & Bank"]);
  }
  tabs.push(["viewSim", "Typing Simulator"]);
  for (const [viewId, title] of tabs) {
    const button = document.createElement("button");
    button.className = "tbtn";
    button.textContent = title;
    button.addEventListener("click", () => {
      document.querySelectorAll(".view-sec").forEach(section => section.classList.add("hidden"));
      nav.querySelectorAll(".tbtn").forEach(tab => tab.classList.remove("active"));
      document.getElementById(viewId).classList.remove("hidden");
      button.classList.add("active");
    });
    nav.append(button);
  }
  nav.firstElementChild?.click();
}

function pickRandomScenario() {
  if (!STATE) return;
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
    finishWholeChat();
    return;
  }
  const input = document.getElementById("typeInput");
  input.disabled = false;
  input.value = "";
  TURN_START = null;
  addChatBubble("in", CUR_CHAT.turns[TURN_I].incoming);
  renderPromptHighlight("");
  document.getElementById("turnCounter").textContent = `Turn ${TURN_I + 1} of ${CUR_CHAT.turns.length}`;
  input.focus();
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
  const typed = document.getElementById("typeInput").value;
  if (!TURN_START && typed.length) TURN_START = Date.now();
  renderPromptHighlight(typed);
  const target = CUR_CHAT.turns[TURN_I].target;
  const elapsedMinutes = TURN_START ? Math.max((Date.now() - TURN_START) / 60000, 0.01) : 0;
  document.getElementById("liveWpm").textContent = elapsedMinutes ? Math.round((typed.length / 5) / elapsedMinutes) : 0;
  document.getElementById("liveAcc").textContent = `${calcAccuracy(target, typed)}%`;
}

function onKeyCheck(event) {
  if (event.key === "Enter" && !event.shiftKey) {
    event.preventDefault();
    submitTurnLocal();
  }
}

function submitTurnLocal() {
  if (!CUR_CHAT || TURN_I >= CUR_CHAT.turns.length) return;
  const typed = document.getElementById("typeInput").value;
  if (!typed.trim()) return;
  const seconds = TURN_START ? Math.max((Date.now() - TURN_START) / 1000, 1) : 1;
  const target = CUR_CHAT.turns[TURN_I].target;
  const wpm = Number(((typed.length / 5) / (seconds / 60)).toFixed(1));
  const accuracy = calcAccuracy(target, typed);
  TURN_STATS.push({ wpm, accuracy });
  addChatBubble("out", `${typed}  [${wpm} WPM | ${accuracy}%]`);
  TURN_I++;
  loadTurnUI();
}

async function finishWholeChat() {
  const input = document.getElementById("typeInput");
  input.disabled = true;
  const averageWpm = Number((TURN_STATS.reduce((sum, item) => sum + item.wpm, 0) / TURN_STATS.length).toFixed(1));
  const averageAccuracy = Number((TURN_STATS.reduce((sum, item) => sum + item.accuracy, 0) / TURN_STATS.length).toFixed(1));
  const targetWpm = Number(STATE.user.target_wpm) || 40;
  const score = dailyScore(averageWpm, averageAccuracy, targetWpm);
  const prompt = document.getElementById("promptBar");
  prompt.dir = "ltr";
  prompt.textContent = `Chat completed — Avg ${averageWpm} WPM | Accuracy ${averageAccuracy}% | Score ${score}. Saving…`;
  const user = STATE.user;
  const row = {
    session_date: todayISO(), national_id: user.national_id || user.staff_id,
    full_name: user.name, room_code: user.room_code || "STAFF_DEMO",
    team_name: user.team_name || "Trainer Demo", department: CUR_CHAT.dept,
    trainer_id: user.trainer_id || (STATE.mode === "staff" && user.staff_id !== "system-admin" ? user.staff_id : null),
    scenario_id: CUR_CHAT.id, wpm: averageWpm, accuracy: averageAccuracy, score
  };
  try {
    const { error } = await db.from("results_log").insert(row);
    if (error) throw error;
    document.getElementById("myDailyScore").textContent = score;
    prompt.textContent += " Saved.";
    if (STATE.mode === "staff") await loadStaffPortal({ ...user, staff_code: document.getElementById("sCode").value });
  } catch (error) {
    prompt.textContent = `Chat completed, but saving failed: ${error.message}`;
  }
}

function calcAccuracy(target, typed) {
  if (!typed.length) return 100;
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
    const key = `${row.session_date}|${row.national_id}`;
    if (!groups.has(key)) groups.set(key, {
      date: row.session_date, national_id: row.national_id, name: row.full_name,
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
  if (STATE.user.role === "admin") {
    document.getElementById("rmTrainer").innerHTML = STATE.staff.filter(item => item.role === "trainer")
      .map(item => `<option value="${escapeHtml(item.staff_id)}">${escapeHtml(item.name)} (${escapeHtml(item.department)})</option>`).join("");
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
  const rows = STATE.rooms.map(room => {
    const count = STATE.trainees.filter(trainee => trainee.room_code === room.room_code).length;
    const invite = new URL(window.location.href);
    invite.search = "";
    invite.searchParams.set("room", room.room_code);
    return `<tr><td><span class="code-pill">${escapeHtml(room.room_code)}</span></td>
      <td><b>${escapeHtml(room.team_name)}</b></td><td>${departmentBadge(room.department)}</td>
      <td>${escapeHtml(room.trainer_name)}</td><td>${count} Trainees</td>
      <td><button class="btn btn-sm" onclick="copyInvite('${escapeHtml(invite.href)}')">Copy Invite Link</button></td></tr>`;
  }).join("");
  document.getElementById("tblRooms").innerHTML = rows || '<tr><td colspan="6">No batch rooms created yet.</td></tr>';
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
      trainer_id: STATE.user.role === "admin" ? document.getElementById("rmTrainer").value : STATE.user.staff_id,
      trainer_name: STATE.user.role === "admin"
        ? (STATE.staff.find(item => item.staff_id === document.getElementById("rmTrainer").value)?.name || STATE.user.name)
        : STATE.user.name,
      target_wpm: Number(document.getElementById("rmWpm").value) || 40,
      active: true
    };
    const { error } = await db.from("batch_rooms").insert(room);
    if (error) throw error;
    document.getElementById("rmName").value = "";
    document.getElementById("rmCode").value = "";
    await loadStaffPortal({ ...STATE.user, staff_code: document.getElementById("sCode").value });
  } catch (error) {
    showError(error);
  }
}

function renderTraineesTable() {
  const roomCode = document.getElementById("trRoomFilter").value;
  const trainees = STATE.trainees.filter(item => roomCode === "ALL" || item.room_code === roomCode);
  document.getElementById("tblTrainees").innerHTML = trainees.map(item => `<tr>
    <td><b>${escapeHtml(item.full_name)}</b></td><td><code>${escapeHtml(item.national_id)}</code></td>
    <td>${escapeHtml(item.team_name)} (${escapeHtml(item.room_code)})</td><td>${departmentBadge(item.department)}</td>
    <td>${item.work_email ? escapeHtml(item.work_email) : `<button class="btn btn-outline btn-sm" onclick="promptEmail('${escapeHtml(item.national_id)}')">+ Link Work Email</button>`}</td>
    <td>${escapeHtml(item.joined_at || "")}</td></tr>`).join("") ||
    '<tr><td colspan="6">No trainees have joined these rooms yet.</td></tr>';
}

async function promptEmail(nationalId) {
  const email = prompt("Enter trainee work email:");
  if (email === null) return;
  try {
    const { error } = await db.from("trainees").update({ work_email: email.trim().toLowerCase() }).eq("national_id", nationalId);
    if (error) throw error;
    await loadStaffPortal({ ...STATE.user, staff_code: document.getElementById("sCode").value });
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
  document.getElementById("kpiTrainees").textContent = new Set(daily.map(item => item.national_id)).size;
  document.getElementById("kpiChats").textContent = daily.reduce((sum, item) => sum + item.chats, 0);
  document.getElementById("kpiWpm").textContent = daily.length
    ? (daily.reduce((sum, item) => sum + Number(item.avg_wpm), 0) / daily.length).toFixed(1) : "0.0";
  document.getElementById("kpiAcc").textContent = daily.length
    ? `${(daily.reduce((sum, item) => sum + Number(item.avg_acc), 0) / daily.length).toFixed(1)}%` : "0.0%";
  document.getElementById("tblDaily").innerHTML = daily.map(item => `<tr>
    <td>${escapeHtml(item.date)}</td><td>${escapeHtml(item.team_name)}</td><td>${departmentBadge(item.department)}</td>
    <td><b>${escapeHtml(item.name)}</b></td><td><code>${escapeHtml(item.national_id)}</code></td>
    <td>${item.chats}</td><td>${item.avg_wpm}</td><td>${item.avg_acc}%</td><td><b>${item.daily_score}</b></td></tr>`).join("") ||
    '<tr><td colspan="9">No typing scores logged yet.</td></tr>';
  document.getElementById("tblRecent").innerHTML = recent.map(item => `<tr>
    <td>${escapeHtml(item.created_at || "")}</td><td>${escapeHtml(item.team_name)}</td>
    <td>${escapeHtml(item.full_name)}</td><td><code>${escapeHtml(item.scenario_id)}</code></td>
    <td>${item.wpm}</td><td>${item.accuracy}%</td><td>${item.score}</td></tr>`).join("") ||
    '<tr><td colspan="7">No recent activity.</td></tr>';
}

function exportScoresCsv() {
  const headers = ["Date", "Team", "Department", "Trainee", "National ID", "Completed Chats", "Avg WPM", "Avg Accuracy", "Daily Score"];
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
  document.getElementById("tblStaff").innerHTML = STATE.staff.map(item => `<tr>
    <td><code>${escapeHtml(item.staff_id)}</code></td><td>${escapeHtml(item.name)}</td>
    <td>${escapeHtml(item.role.toUpperCase())}</td><td>${departmentBadge(item.department)}</td>
    <td><span class="code-pill">${escapeHtml(item.staff_code)}</span></td>
    <td><button class="btn btn-outline btn-sm" onclick="editStaff('${escapeHtml(item.staff_id)}')">Edit</button></td></tr>`).join("");
}

function editStaff(staffId) {
  const member = STATE.staff.find(item => item.staff_id === staffId);
  if (!member) return;
  document.getElementById("stId").value = member.staff_id;
  document.getElementById("stName").value = member.name;
  document.getElementById("stRole").value = member.role;
  document.getElementById("stDept").value = member.department;
  document.getElementById("stCode").value = member.staff_code;
}

async function saveStaff() {
  if (STATE.user.role !== "admin") return showError("Only admins can manage trainers.");
  try {
    const staffId = document.getElementById("stId").value;
    const payload = {
      name: document.getElementById("stName").value.trim(),
      role: document.getElementById("stRole").value,
      department: document.getElementById("stDept").value,
      staff_code: document.getElementById("stCode").value.trim(),
      active: true
    };
    if (!payload.name || !payload.staff_code) throw new Error("Trainer name and staff code are required.");
    const { data: staffCodes, error: duplicateError } = await db.from("staff").select("staff_id,staff_code");
    if (duplicateError) throw duplicateError;
    if ((staffCodes || []).some(item =>
      item.staff_code.toLowerCase() === payload.staff_code.toLowerCase() && item.staff_id !== staffId
    )) throw new Error("That staff code is already assigned.");
    if (!staffId) payload.staff_id = `STF_${Date.now()}`;
    const request = staffId
      ? db.from("staff").update(payload).eq("staff_id", staffId)
      : db.from("staff").insert(payload);
    const { error } = await request;
    if (error) throw error;
    document.getElementById("stId").value = "";
    document.getElementById("stName").value = "";
    document.getElementById("stCode").value = "";
    await loadStaffPortal({ ...STATE.user, staff_code: document.getElementById("sCode").value });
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
  const row = { ...scenario, id: `CUSTOM_${Date.now()}` };
  const { error } = await db.from("custom_scenarios").insert(row);
  if (error) throw error;
  const [allBank, departmentBank] = await Promise.all([
    loadScenarioBank(), STATE.mode === "trainee" ? loadScenarioBank(STATE.user.department) : Promise.resolve([])
  ]);
  STATE.bank = STATE.mode === "trainee" ? departmentBank : allBank;
  renderScenarioBank();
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
