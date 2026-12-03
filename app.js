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
    if (!/^\d{14}$/.test(nationalId)) {
      document.getElementById("nationalIdHelp").textContent = "Invalid National ID: enter exactly 14 digits.";
      throw new Error("National ID must be exactly 14 digits.");
    }
    document.getElementById("nationalIdHelp").textContent = "National ID must be exactly 14 digits. It is used only to verify your trainee record.";
    let { data: trainee, error } = await db.from("trainees")
      .select("trainee_id,full_name,room_code,team_name,department,trainer_id,trainer_name,target_wpm,active,work_email,joined_at")
      .eq("national_id", nationalId).maybeSingle();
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
        trainee_id: crypto.randomUUID(), national_id: nationalId, full_name: fullName, room_code: room.room_code,
        team_name: room.team_name, department: room.department, trainer_id: room.trainer_id,
        trainer_name: room.trainer_name, work_email: "", target_wpm: room.target_wpm || 40, active: true
      };
      const { error: insertError } = await db.from("trainees").insert(row);
      if (insertError) throw insertError;
      trainee = {
        trainee_id: row.trainee_id, full_name: row.full_name, room_code: row.room_code,
        team_name: row.team_name, department: row.department, trainer_id: row.trainer_id,
        trainer_name: row.trainer_name, work_email: row.work_email, target_wpm: row.target_wpm,
        active: row.active
      };
    }
    if (!trainee.active) throw new Error("Your trainee profile is inactive. Please contact your trainer.");
    document.getElementById("tNationalId").value = "";
    document.getElementById("firstTimeFields").classList.add("hidden");
    const bank = await loadScenarioBank(trainee.department);
    const { data: ownRows, error: resultError } = await db.from("results_log")
      .select("trainee_id,session_date,created_at,full_name,room_code,team_name,department,trainer_id,scenario_id,wpm,accuracy,score")
      .eq("trainee_id", trainee.trainee_id).order("created_at", { ascending: false }).limit(500);
    if (resultError) throw resultError;
    const ownHistory = ownRows || [];
    launchApp({
      mode: "trainee",
      user: {
        trainee_id: trainee.trainee_id, name: trainee.full_name, role: "agent",
        department: trainee.department, room_code: trainee.room_code, team_name: trainee.team_name,
        trainer_id: trainee.trainer_id, trainer_name: trainee.trainer_name,
        target_wpm: Number(trainee.target_wpm) || 40
      },
      bank,
      myToday: computeDailyScores(ownHistory, Number(trainee.target_wpm) || 40)
        .find(item => item.date === todayISO()) || null,
      myHistory: ownHistory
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
  let query = db.from("custom_scenarios").select("*").order("created_at", { ascending: false });
  if (department) query = query.eq("dept", department);
  const { data, error } = await query;
  if (error) throw error;
  const custom = (data || []).map(row => ({
    id: row.id, dept: row.dept, channel: row.channel, lang: row.lang, driver: row.driver,
    partner: row.partner || "", greeting: row.greeting, turns: row.turns
  }));
  const builtIn = department
    ? BUILTIN_SCENARIOS.filter(item => item.dept === department)
    : BUILTIN_SCENARIOS;
  return [...builtIn, ...custom];
}

async function loadStaffPortal(staff) {
  const isAdmin = staff.role === "admin";
  let roomQuery = db.from("batch_rooms").select("*").order("created_at", { ascending: false });
  if (!isAdmin) roomQuery = roomQuery.eq("trainer_id", staff.staff_id);
  const [roomsResult, staffResult, bank] = await Promise.all([
    roomQuery,
    isAdmin ? db.from("staff").select("staff_id,name,role,department,staff_code,active,created_at").order("name") : Promise.resolve({ data: [], error: null }),
    loadScenarioBank()
  ]);
  if (roomsResult.error) throw roomsResult.error;
  if (staffResult.error) throw staffResult.error;
  const rooms = roomsResult.data || [];
  const roomCodes = new Set(rooms.map(room => room.room_code));
  let trainees = [];
  let logs = [];
  if (isAdmin) {
    const [traineesResult, resultsResult] = await Promise.all([
      db.from("trainees")
        .select("trainee_id,full_name,room_code,team_name,department,trainer_id,trainer_name,work_email,target_wpm,active,joined_at")
        .order("joined_at", { ascending: false }),
      db.from("results_log")
        .select("id,trainee_id,session_date,created_at,full_name,room_code,team_name,department,trainer_id,scenario_id,wpm,accuracy,score")
        .order("created_at", { ascending: false }).limit(2000)
    ]);
    if (traineesResult.error) throw traineesResult.error;
    if (resultsResult.error) throw resultsResult.error;
    trainees = traineesResult.data || [];
    logs = resultsResult.data || [];
  } else {
    const ownRoomCodes = [...roomCodes];
    const traineeQuery = ownRoomCodes.length
      ? db.from("trainees")
        .select("trainee_id,full_name,room_code,team_name,department,trainer_id,trainer_name,work_email,target_wpm,active,joined_at")
        .in("room_code", ownRoomCodes).order("joined_at", { ascending: false })
      : Promise.resolve({ data: [], error: null });
    const roomResultsQuery = ownRoomCodes.length
      ? db.from("results_log")
        .select("id,trainee_id,session_date,created_at,full_name,room_code,team_name,department,trainer_id,scenario_id,wpm,accuracy,score")
        .in("room_code", ownRoomCodes).order("created_at", { ascending: false }).limit(2000)
      : Promise.resolve({ data: [], error: null });
    const trainerResultsQuery = db.from("results_log")
      .select("id,trainee_id,session_date,created_at,full_name,room_code,team_name,department,trainer_id,scenario_id,wpm,accuracy,score")
      .eq("trainer_id", staff.staff_id).order("created_at", { ascending: false }).limit(2000);
    const [traineesResult, roomResults, trainerResults] = await Promise.all([
      traineeQuery, roomResultsQuery, trainerResultsQuery
    ]);
    for (const result of [traineesResult, roomResults, trainerResults]) {
      if (result.error) throw result.error;
    }
    trainees = traineesResult.data || [];
    logs = [...new Map([...(roomResults.data || []), ...(trainerResults.data || [])]
      .map(row => [row.id, row])).values()];
  }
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
    ? `${payload.user.name} | Batch: ${payload.user.team_name}`
    : `${payload.user.name} (${payload.user.role.toUpperCase()} | ${payload.user.department})`;
  if (payload.mode === "trainee") {
    document.getElementById("myDailyScore").textContent = payload.myToday?.daily_score ?? "-";
    document.getElementById("traineeHistoryCard").classList.remove("hidden");
    renderMyHistory(payload.myHistory || []);
    document.getElementById("simDeptFilter").value = payload.user.department;
    document.getElementById("simDeptFilter").disabled = true;
  } else {
    document.getElementById("traineeHistoryCard").classList.add("hidden");
    document.getElementById("simDeptFilter").disabled = false;
  }
  setupTabs();
  if (payload.mode === "staff") refreshStaffViews();
  pickRandomScenario();
}

function signOut() {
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
    session_date: todayISO(), trainee_id: STATE.mode === "trainee" ? user.trainee_id : null,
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
    if (STATE.mode === "staff") {
      await loadStaffPortal({ ...user, staff_code: document.getElementById("sCode").value });
    } else {
      const { data: ownRows, error: historyError } = await db.from("results_log")
        .select("trainee_id,session_date,created_at,full_name,room_code,team_name,department,trainer_id,scenario_id,wpm,accuracy,score")
        .eq("trainee_id", user.trainee_id).order("created_at", { ascending: false }).limit(500);
      if (historyError) throw historyError;
      STATE.myHistory = ownRows || [];
      renderMyHistory(STATE.myHistory);
    }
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
  if (STATE.user.role !== "admin" && room.trainer_id !== STATE.user.staff_id) {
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
  if (STATE.user.role === "admin") {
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
    let update = db.from("batch_rooms").update(updates).eq("room_code", roomCode);
    if (STATE.user.role === "trainer") update = update.eq("trainer_id", STATE.user.staff_id);
    const { error } = await update;
    if (error) throw error;
    const traineeUpdates = { team_name: updates.team_name, target_wpm: updates.target_wpm };
    if (STATE.user.role === "admin") Object.assign(traineeUpdates, {
      department: updates.department, trainer_id: updates.trainer_id, trainer_name: updates.trainer_name
    });
    let updateTrainees = db.from("trainees").update(traineeUpdates).eq("room_code", roomCode);
    if (STATE.user.role === "trainer") updateTrainees = updateTrainees.eq("trainer_id", STATE.user.staff_id);
    const { error: traineeError } = await updateTrainees;
    if (traineeError) throw traineeError;
    await loadStaffPortal({ ...STATE.user, staff_code: document.getElementById("sCode").value });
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
  const body = document.getElementById("tblTrainees");
  body.replaceChildren();
  for (const trainee of trainees) {
    const row = document.createElement("tr");
    const values = [
      `<b>${escapeHtml(trainee.full_name)}</b>`,
      `${escapeHtml(trainee.team_name)} (${escapeHtml(trainee.room_code)})`,
      departmentBadge(trainee.department),
      trainee.work_email ? escapeHtml(trainee.work_email) : "",
      escapeHtml(trainee.joined_at || "")
    ];
    for (const value of values) {
      const cell = document.createElement("td");
      cell.innerHTML = value;
      row.append(cell);
    }
    if (!trainee.work_email) {
      const emailCell = row.cells[3];
      const button = document.createElement("button");
      button.className = "btn btn-outline btn-sm";
      button.textContent = "+ Link Work Email";
      button.addEventListener("click", () => promptEmail(trainee));
      emailCell.replaceChildren(button);
    }
    body.append(row);
  }
  if (!trainees.length) body.innerHTML = '<tr><td colspan="5">No trainees have joined these rooms yet.</td></tr>';
}

async function promptEmail(trainee) {
  const ownRoom = STATE.rooms.find(room => room.room_code === trainee.room_code);
  if (STATE.user.role !== "admin" &&
      (!ownRoom || ownRoom.trainer_id !== STATE.user.staff_id || trainee.trainer_id !== STATE.user.staff_id)) {
    return showError("You can only update work emails for trainees in your own rooms.");
  }
  const email = prompt("Enter trainee work email:");
  if (email === null) return;
  try {
    let update = db.from("trainees").update({ work_email: email.trim().toLowerCase() })
      .eq("trainee_id", trainee.trainee_id).eq("room_code", trainee.room_code);
    if (STATE.user.role === "trainer") update = update.eq("trainer_id", STATE.user.staff_id);
    const { error } = await update;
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
