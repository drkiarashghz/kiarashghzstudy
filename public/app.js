/* Study Monitor - app.js (مدیر + API + Socket.IO + Attendance + Voice + Quality + Traffic + Duration) */
const API_BASE = "/api";
const ICE_SERVERS = [{ urls: "stun:stun.l.google.com:19302" }];

const State = {
  token: localStorage.getItem("sm_token") || null,
  role: localStorage.getItem("sm_role") || null,
  student: JSON.parse(localStorage.getItem("sm_student") || "null"),
  classes: [], students: [], requests: [], mediaState: {},
  timeSlots: [], attendance: [], voiceLibrary: [], voiceDeliveries: [],
  audioPrefs: JSON.parse(localStorage.getItem("sm_audio_prefs") || "{}"),
  currentPage: 0, pageSize: 16, liveClassFilter: "",
  hiddenTiles: new Set(), peerConnections: {}, remoteStreams: {}, audioElements: {}, socket: null,
  openSlots: new Set(),
  displayQuality: localStorage.getItem("sm_display_quality") || "360",
  trafficStats: null
};

let voiceRecorder = null, voiceChunks = [], voiceBlob = null, voiceBase64 = null, voiceMime = "audio/webm";

const $ = id => document.getElementById(id);

async function api(path, method = "GET", body = null) {
  const headers = { "Content-Type": "application/json" };
  if (State.token) headers["Authorization"] = "Bearer " + State.token;
  const res = await fetch(API_BASE + path, { method, headers, body: body ? JSON.stringify(body) : null });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "خطای سرور");
  return data;
}

function initSocket() {
  if (State.socket) return;
  State.socket = io();
  State.socket.on("connect", () => { if (State.role === "manager") State.socket.emit("join", "manager"); });
  State.socket.on("signal", async (payload) => { if (State.role !== "manager") return; await handleManagerSignal(payload); });
  State.socket.on("request:new", async () => { if (State.role === "manager") await loadRequests(); });
  State.socket.on("request:update", async () => { if (State.role === "manager") await loadRequests(); });
  State.socket.on("media:update", async () => { if (State.role === "manager") await loadMediaState(); });
  State.socket.on("voice:played", async () => { if (State.role === "manager") await loadVoiceDeliveries(); });
  State.socket.on("voice:answered", async () => { if (State.role === "manager") await loadVoiceDeliveries(); });
}

async function doLogin() {
  const username = $("loginUsername").value.trim();
  const password = $("loginPassword").value;
  $("loginMessage").textContent = "";
  try {
    const data = await api("/login", "POST", { username, password });
    State.token = data.token; State.role = data.role;
    localStorage.setItem("sm_token", data.token); localStorage.setItem("sm_role", data.role);
    if (data.role === "manager") {
      localStorage.removeItem("sm_student");
      $("loginScreen").hidden = true; $("studentApp").hidden = true; $("managerApp").hidden = false;
      $("currentUserLabel").textContent = "مدیر";
      initSocket();
      await loadAllManagerData();
    } else {
      State.student = data;
      localStorage.setItem("sm_student", JSON.stringify(data));
      $("loginScreen").hidden = true; $("managerApp").hidden = true; $("studentApp").hidden = false;
      initSocket();
      initStudentPanel();
    }
  } catch (e) { $("loginMessage").textContent = e.message || "خطا در ورود"; }
}

function logout() {
  State.token = null; State.role = null; State.student = null;
  localStorage.removeItem("sm_token"); localStorage.removeItem("sm_role"); localStorage.removeItem("sm_student");
  if (State.socket) { State.socket.disconnect(); State.socket = null; }
  cleanupManagerPeers();
  $("loginScreen").hidden = false; $("managerApp").hidden = true; $("studentApp").hidden = true;
  $("loginMessage").textContent = "با موفقیت خارج شدید.";
}

async function loadAllManagerData() {
  await Promise.all([loadClasses(), loadStudents(), loadRequests(), loadMediaState(), loadTimeSlots(), loadAttendance(), loadVoiceLibrary(), loadVoiceDeliveries(), loadTrafficStats()]);
  renderAllManager();
}
async function loadClasses() { State.classes = await api("/classes"); }
async function loadStudents() { State.students = await api("/students"); }
async function loadRequests() { State.requests = await api("/requests"); renderRequests(); }
async function loadMediaState() { const rows = await api("/media-state"); State.mediaState = {}; rows.forEach(r => { State.mediaState[r.student_id] = r; }); renderVideos(); renderAudioList(); }
async function loadTimeSlots() { State.timeSlots = await api("/time-slots"); renderTimeSlots(); }
async function loadAttendance() { State.attendance = await api("/attendance"); renderAttendance(); renderTimeSlots(); }
async function loadVoiceLibrary() { State.voiceLibrary = await api("/voice-library"); renderVoiceLibrary(); }
async function loadVoiceDeliveries() { State.voiceDeliveries = await api("/voice-deliveries"); renderVoiceDeliveries(); }
async function loadTrafficStats() { try { State.trafficStats = await api("/traffic/stats"); renderTrafficStats(); } catch (e) { console.error(e); } }

function getMedia(studentId) { return State.mediaState[studentId] || { student_id: studentId, camera_allowed: false, microphone_allowed: false, camera_live: false, mic_live: false }; }
function getAudioPref(studentId) { if (!State.audioPrefs[studentId]) State.audioPrefs[studentId] = { muted: false, volume: 1 }; return State.audioPrefs[studentId]; }
function setAudioPref(studentId, key, value) { const p = getAudioPref(studentId); p[key] = value; localStorage.setItem("sm_audio_prefs", JSON.stringify(State.audioPrefs)); syncManagerAudioElement(studentId); }

function renderClasses() {
  renderClassList();
  const select = $("classSelect"); select.innerHTML = '<option value="">انتخاب کلاس</option>';
  State.classes.forEach(c => { const o = document.createElement("option"); o.value = c.id; o.textContent = c.name; select.appendChild(o); });
  updateStats();
}
function renderClassList() {
  const list = $("classList"); list.innerHTML = "";
  if (!State.classes.length) { list.innerHTML = '<div class="empty">هنوز کلاسی ساخته نشده است.</div>'; return; }
  State.classes.forEach(cls => {
    const members = State.students.filter(s => s.class_id === cls.id);
    const row = document.createElement("div"); row.className = "item";
    const info = document.createElement("div"); info.className = "class-info";
    info.innerHTML = `<div class="class-name">📚 ${escapeHtml(cls.name)}</div><div class="class-meta">تعداد دانش‌آموزان: ${members.length}</div>`;
    const actions = document.createElement("div"); actions.className = "class-actions";
    const editBtn = document.createElement("button"); editBtn.className = "secondary"; editBtn.textContent = "ویرایش نام"; editBtn.addEventListener("click", () => openClassEditor(cls));
    const delBtn = document.createElement("button"); delBtn.className = "danger"; delBtn.textContent = "حذف کلاس"; delBtn.addEventListener("click", async () => {
      if (members.length > 0) { alert("این کلاس دانش‌آموز دارد و قابل حذف نیست."); return; }
      if (!confirm("حذف کلاس «" + cls.name + "»؟")) return;
      try { await api("/classes/" + cls.id, "DELETE"); await loadClasses(); renderClasses(); } catch (e) { alert(e.message); }
    });
    actions.append(editBtn, delBtn); row.append(info, actions); list.appendChild(row);
  });
}
function openClassEditor(cls) { State.editingClassId = cls.id; $("classEditorTitle").textContent = "ویرایش کلاس: " + cls.name; $("editClassName").value = cls.name; $("classEditor").hidden = false; }
function closeClassEditor() { State.editingClassId = null; $("classEditor").hidden = true; $("editClassName").value = ""; }

function renderStudents() {
  populateStudentClassControls();
  const list = $("studentList"); list.innerHTML = "";
  const q = ($("studentSearch").value || "").trim().toLowerCase();
  const classFilter = $("studentClassFilter").value;
  const filtered = State.students.filter(s => {
    const mq = !q || (s.name || "").toLowerCase().includes(q) || (s.username || "").toLowerCase().includes(q);
    const mc = !classFilter || String(s.class_id) === classFilter;
    return mq && mc;
  });
  $("studentResultCount").textContent = `نمایش ${filtered.length} نفر از ${State.students.length} دانش‌آموز`;
  if (!filtered.length) list.innerHTML = '<div class="empty">دانش‌آموزی یافت نشد.</div>';
  filtered.forEach(s => {
    const div = document.createElement("div"); div.className = "item";
    const info = document.createElement("span"); info.textContent = `${s.name} | نام کاربری: ${s.username} | کلاس: ${s.class_name || "بدون کلاس"}`;
    const actions = document.createElement("div"); actions.className = "item-actions";
    const editBtn = document.createElement("button"); editBtn.className = "secondary"; editBtn.textContent = "ویرایش"; editBtn.addEventListener("click", () => openStudentEditor(s));
    const passBtn = document.createElement("button"); passBtn.className = "secondary"; passBtn.textContent = "تغییر رمز"; passBtn.addEventListener("click", () => openPasswordEditor(s));
    const camBtn = document.createElement("button"); camBtn.className = "secondary"; camBtn.textContent = "📷 درخواست دوربین"; camBtn.addEventListener("click", () => sendRequest(s.id, "camera"));
    const micBtn = document.createElement("button"); micBtn.className = "secondary"; micBtn.textContent = "🎤 درخواست میکروفون"; micBtn.addEventListener("click", () => sendRequest(s.id, "microphone"));
    const bothBtn = document.createElement("button"); bothBtn.className = "secondary"; bothBtn.textContent = "📷🎤 درخواست هر دو"; bothBtn.addEventListener("click", () => sendRequest(s.id, "both"));
    const delBtn = document.createElement("button"); delBtn.className = "danger"; delBtn.textContent = "حذف"; delBtn.addEventListener("click", async () => {
      if (!confirm("حذف دانش‌آموز «" + s.name + "»؟")) return;
      try { await api("/students/" + s.id, "DELETE"); await loadStudents(); renderStudents(); renderClassList(); updateStats(); } catch (e) { alert(e.message); }
    });
    actions.append(editBtn, passBtn, camBtn, micBtn, bothBtn, delBtn); div.append(info, actions); list.appendChild(div);
  });
  updateStats();
}
function populateStudentClassControls() {
  const editSel = $("editStudentClass"), filterSel = $("studentClassFilter");
  const prevE = editSel.value, prevF = filterSel.value;
  editSel.innerHTML = '<option value="">انتخاب کلاس</option>'; filterSel.innerHTML = '<option value="">همه کلاس‌ها</option>';
  State.classes.forEach(c => {
    const o1 = document.createElement("option"); o1.value = c.id; o1.textContent = c.name; editSel.appendChild(o1);
    const o2 = document.createElement("option"); o2.value = c.id; o2.textContent = c.name; filterSel.appendChild(o2);
  });
  if (State.classes.some(c => String(c.id) === prevE)) editSel.value = prevE;
  if (State.classes.some(c => String(c.id) === prevF)) filterSel.value = prevF;
}
function openStudentEditor(s) { State.editingStudentId = s.id; populateStudentClassControls(); $("studentEditorTitle").textContent = "ویرایش: " + s.name; $("editStudentName").value = s.name; $("editStudentUsername").value = s.username; $("editStudentClass").value = s.class_id || ""; $("studentEditor").hidden = false; }
function closeStudentEditor() { State.editingStudentId = null; $("studentEditor").hidden = true; }
function openPasswordEditor(s) { State.passwordStudentId = s.id; $("passwordStudentLabel").textContent = "تغییر رمز برای: " + s.name; $("editStudentPassword").value = ""; $("passwordEditor").hidden = false; }
function closePasswordEditor() { State.passwordStudentId = null; $("passwordEditor").hidden = true; }

function typeLabel(t) { if (t === "camera") return "دوربین"; if (t === "microphone") return "میکروفون"; return t; }
function typeIcon(t) { if (t === "camera") return "📷"; if (t === "microphone") return "🎤"; return ""; }
function statusLabel(s) { if (s === "pending") return "در انتظار پاسخ"; if (s === "accepted") return "قبول شد"; if (s === "rejected") return "رد شد"; return s; }

function renderRequests() {
  const reqStudentSel = $("reqStudentSelect");
  if (reqStudentSel) {
    const prev = reqStudentSel.value;
    reqStudentSel.innerHTML = '<option value="">انتخاب دانش‌آموز</option>';
    State.students.forEach(s => { const o = document.createElement("option"); o.value = s.id; o.textContent = s.name + (s.class_name ? " — " + s.class_name : ""); reqStudentSel.appendChild(o); });
    if (State.students.some(s => String(s.id) === prev)) reqStudentSel.value = prev;
  }
  const list = $("requestList"); if (!list) return; list.innerHTML = "";
  if (!State.requests.length) { list.innerHTML = '<div class="empty">هنوز درخواستی ارسال نشده است.</div>'; return; }
  State.requests.forEach(req => {
    const item = document.createElement("div"); item.className = "request-item";
    const head = document.createElement("div"); head.className = "request-head";
    const title = document.createElement("span"); title.className = "request-type"; title.textContent = `${typeIcon(req.type)} ${typeLabel(req.type)} — ${req.student_name || ""}`;
    const badge = document.createElement("span"); badge.className = "badge " + req.status; badge.textContent = statusLabel(req.status);
    head.append(title, badge); item.appendChild(head);
    if (req.status === "pending") {
      const actions = document.createElement("div"); actions.className = "request-actions";
      const cancelBtn = document.createElement("button"); cancelBtn.className = "danger"; cancelBtn.textContent = "لغو درخواست";
      cancelBtn.addEventListener("click", async () => { try { await api("/requests/" + req.id, "DELETE"); await loadRequests(); } catch (e) { alert(e.message); } });
      actions.appendChild(cancelBtn); item.appendChild(actions);
    }
    list.appendChild(item);
  });
}
async function sendRequest(studentId, type) {
  try {
    if (type === "both") { await api("/requests", "POST", { student_id: studentId, type: "camera" }); await api("/requests", "POST", { student_id: studentId, type: "microphone" }); }
    else { await api("/requests", "POST", { student_id: studentId, type }); }
    await loadRequests(); alert("درخواست ارسال شد.");
  } catch (e) { alert(e.message); }
}

function createManagerPC(studentId) {
  const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
  pc.onicecandidate = e => { if (e.candidate && State.socket) State.socket.emit("signal", { from: "manager", to: studentId, kind: "ice", candidate: e.candidate }); };
  pc.ontrack = e => {
    const stream = e.streams[0]; if (!stream) return;
    if (State.remoteStreams[studentId]) { const existing = State.remoteStreams[studentId]; stream.getTracks().forEach(t => { if (!existing.getTracks().some(x => x.kind === t.kind && x.id === t.id)) existing.addTrack(t); }); }
    else { State.remoteStreams[studentId] = stream; }
    syncManagerAudioElement(studentId); renderVideos(); renderAudioList();
  };
  return pc;
}
async function handleManagerSignal(msg) {
  const fromId = msg.from;
  if (msg.kind === "offer") {
    if (State.peerConnections[fromId]) { try { State.peerConnections[fromId].close(); } catch (e) {} }
    const pc = createManagerPC(fromId); State.peerConnections[fromId] = pc;
    try { await pc.setRemoteDescription(new RTCSessionDescription(msg.sdp)); const answer = await pc.createAnswer(); await pc.setLocalDescription(answer); State.socket.emit("signal", { from: "manager", to: fromId, kind: "answer", sdp: pc.localDescription }); }
    catch (e) { console.error("offer error", e); }
  } else if (msg.kind === "ice") { const pc = State.peerConnections[fromId]; if (pc) { try { await pc.addIceCandidate(new RTCIceCandidate(msg.candidate)); } catch (e) {} } }
  else if (msg.kind === "bye") { if (State.peerConnections[fromId]) { try { State.peerConnections[fromId].close(); } catch (e) {} delete State.peerConnections[fromId]; delete State.remoteStreams[fromId]; renderVideos(); renderAudioList(); } }
}
function syncManagerAudioElement(studentId) {
  const stream = State.remoteStreams[studentId];
  if (!stream || stream.getAudioTracks().length === 0) { if (State.audioElements[studentId]) { const el = State.audioElements[studentId]; if (el.parentNode) el.parentNode.removeChild(el); delete State.audioElements[studentId]; } return; }
  if (!State.audioElements[studentId]) { const audio = document.createElement("audio"); audio.autoplay = true; audio.playsInline = true; audio.style.display = "none"; document.body.appendChild(audio); State.audioElements[studentId] = audio; }
  const audio = State.audioElements[studentId]; audio.srcObject = stream; const pref = getAudioPref(studentId); audio.muted = pref.muted; audio.volume = pref.volume;
}
function cleanupManagerPeers() {
  Object.keys(State.peerConnections).forEach(id => { try { State.peerConnections[id].close(); } catch (e) {} });
  State.peerConnections = {}; State.remoteStreams = {};
  Object.keys(State.audioElements).forEach(id => { const el = State.audioElements[id]; if (el && el.parentNode) el.parentNode.removeChild(el); });
  State.audioElements = {};
}

function getFilteredStudentsForLive() {
  let list = State.students.slice();
  if (State.liveClassFilter) list = list.filter(s => String(s.class_id) === State.liveClassFilter);
  return list;
}
function renderVideos() {
  const container = $("videos"); if (!container) return; container.innerHTML = "";
  const list = getFilteredStudentsForLive();
  const totalPages = Math.max(1, Math.ceil(list.length / State.pageSize));
  if (State.currentPage >= totalPages) State.currentPage = totalPages - 1;
  const pageStudents = list.slice(State.currentPage * State.pageSize, State.currentPage * State.pageSize + State.pageSize);
  for (let i = 0; i < State.pageSize; i++) {
    const student = pageStudents[i]; const tile = document.createElement("div"); tile.className = "student-tile";
    if (!student) { tile.innerHTML = '<div class="tile-empty">جایگاه خالی ' + (i + 1) + '</div>'; container.appendChild(tile); continue; }
    const isHidden = State.hiddenTiles.has(student.id); const m = getMedia(student.id);
    if (isHidden) {
      tile.innerHTML = `<div class="tile-empty">${escapeHtml(student.name)}<br>مخفی شده است</div>`;
      const showBtn = document.createElement("button"); showBtn.className = "tile-hide-btn"; showBtn.style.background = "#166534"; showBtn.textContent = "نمایش";
      showBtn.onclick = () => { State.hiddenTiles.delete(student.id); renderVideos(); };
      tile.appendChild(showBtn); container.appendChild(tile); continue;
    }
    const stream = State.remoteStreams[student.id];
    if (stream && stream.getVideoTracks().length > 0) {
      const v = document.createElement("video"); v.autoplay = true; v.playsInline = true; v.muted = true; v.srcObject = stream;
      const q = State.displayQuality;
      v.style.width = q === "144" ? "120px" : q === "480" ? "320px" : "200px";
      tile.appendChild(v);
      const label = document.createElement("div"); label.className = "tile-label"; label.textContent = student.name; tile.appendChild(label);
      const hideBtn = document.createElement("button"); hideBtn.className = "tile-hide-btn"; hideBtn.textContent = "مخفی کردن"; hideBtn.onclick = () => { State.hiddenTiles.add(student.id); renderVideos(); }; tile.appendChild(hideBtn);
    } else {
      const label = document.createElement("div"); label.className = "tile-label"; label.textContent = student.name; tile.appendChild(label);
      const empty = document.createElement("div"); empty.className = "tile-empty"; empty.textContent = m.camera_live ? "در حال اتصال..." : "در انتظار اتصال تصویر"; tile.appendChild(empty);
    }
    const hasAudio = (stream && stream.getAudioTracks().length > 0) || m.mic_live;
    if (hasAudio) {
      const bar = document.createElement("div"); bar.className = "tile-audio-bar"; const pref = getAudioPref(student.id);
      const muteBtn = document.createElement("button"); muteBtn.className = pref.muted ? "muted" : ""; muteBtn.textContent = pref.muted ? "🔇 وصل صدا" : "🔊 بی‌صدا";
      muteBtn.onclick = () => { setAudioPref(student.id, "muted", !pref.muted); renderVideos(); renderAudioList(); };
      const range = document.createElement("input"); range.type = "range"; range.min = "0"; range.max = "1"; range.step = "0.05"; range.value = String(pref.volume);
      range.oninput = () => setAudioPref(student.id, "volume", parseFloat(range.value));
      bar.append(muteBtn, range); tile.appendChild(bar);
    }
    container.appendChild(tile);
  }
  $("pageInfo").textContent = `صفحه ${State.currentPage + 1} از ${totalPages}`;
  $("previousPage").disabled = State.currentPage === 0; $("nextPage").disabled = State.currentPage >= totalPages - 1; updateStats();
}
function renderAudioList() {
  const container = $("audioList"); if (!container) return; container.innerHTML = "";
  const live = State.students.filter(s => { const m = getMedia(s.id); const stream = State.remoteStreams[s.id]; return m.mic_live || (stream && stream.getAudioTracks().length > 0); });
  if (!live.length) { container.innerHTML = '<div class="empty">در حال حاضر کسی در حال ارسال صدا نیست.</div>'; return; }
  live.forEach(s => {
    const row = document.createElement("div"); row.className = "audio-row";
    const info = document.createElement("div"); info.className = "audio-info"; info.textContent = `🎤 ${s.name} — ${s.class_name || "بدون کلاس"}`;
    const controls = document.createElement("div"); controls.className = "audio-controls"; const pref = getAudioPref(s.id);
    const muteBtn = document.createElement("button"); muteBtn.className = pref.muted ? "danger" : "secondary"; muteBtn.textContent = pref.muted ? "🔇 وصل صدا" : "🔊 بی‌صدا";
    muteBtn.onclick = () => { setAudioPref(s.id, "muted", !pref.muted); renderAudioList(); renderVideos(); };
    const range = document.createElement("input"); range.type = "range"; range.min = "0"; range.max = "1"; range.step = "0.05"; range.value = String(pref.volume);
    range.oninput = () => setAudioPref(s.id, "volume", parseFloat(range.value));
    controls.append(muteBtn, range); row.append(info, controls); container.appendChild(row);
  });
}
function updateStats() {
  const cc = $("classCount"), sc = $("studentCount"), lc = $("liveCount");
  if (cc) cc.textContent = State.classes.length; if (sc) sc.textContent = State.students.length;
  if (lc) lc.textContent = State.students.filter(s => { const m = getMedia(s.id); return m.camera_live || m.mic_live; }).length;
}

/* ===== Time Slots با جزئیات حضوری ===== */
function renderTimeSlots() {
  const list = $("slotList"); if (!list) return; list.innerHTML = "";
  if (!State.timeSlots.length) { list.innerHTML = '<div class="empty">هنوز بازه‌ای تعریف نشده است.</div>'; return; }
  State.timeSlots.forEach(slot => {
    const row = document.createElement("div"); row.className = "item"; row.style.flexDirection = "column"; row.style.alignItems = "stretch";
    const header = document.createElement("div"); header.style.display = "flex"; header.style.justifyContent = "space-between"; header.style.gap = "12px"; header.style.flexWrap = "wrap"; header.style.alignItems = "center";
    const info = document.createElement("div"); info.className = "class-info";
    info.innerHTML = `<div class="class-name">${escapeHtml(slot.title)} — ${escapeHtml(slot.class_name || "")}</div><div class="class-meta">${slot.start_time} تا ${slot.end_time} ${slot.repeat_daily ? "(روزانه)" : "(تاریخ: " + (slot.date || "-") + ")"} | تأخیر: ${slot.late_threshold} دقیقه | حداقل حضور: ${slot.min_presence_percent}%</div>`;
    const actions = document.createElement("div"); actions.className = "class-actions";
    const toggleBtn = document.createElement("button"); toggleBtn.className = "secondary"; toggleBtn.textContent = slot.active ? "غیرفعال کردن" : "فعال کردن";
    toggleBtn.onclick = async () => { try { await api("/time-slots/" + slot.id, "PUT", Object.assign({}, slot, { active: !slot.active })); await loadTimeSlots(); } catch (e) { alert(e.message); } };
    const delBtn = document.createElement("button"); delBtn.className = "danger"; delBtn.textContent = "حذف";
    delBtn.onclick = async () => { if (!confirm("حذف بازه «" + slot.title + "»؟")) return; try { await api("/time-slots/" + slot.id, "DELETE"); await loadTimeSlots(); } catch (e) { alert(e.message); } };
    const detailBtn = document.createElement("button"); detailBtn.className = "secondary"; detailBtn.textContent = "📊";
    detailBtn.onclick = () => { if (State.openSlots.has(slot.id)) State.openSlots.delete(slot.id); else State.openSlots.add(slot.id); renderTimeSlots(); };
    actions.append(toggleBtn, delBtn, detailBtn);
    header.append(info, actions); row.appendChild(header);
    if (State.openSlots.has(slot.id)) {
      const attBox = document.createElement("div");
      attBox.style.marginTop = "10px"; attBox.style.padding = "10px"; attBox.style.background = "#f8fafc"; attBox.style.border = "1px solid #e2e8f0"; attBox.style.borderRadius = "9px";
      const classStudents = State.students.filter(s => s.class_id === slot.class_id);
      if (!classStudents.length) { attBox.innerHTML = '<div class="hint">دانش‌آموزی تو این کلاس نیست.</div>'; }
      else {
        classStudents.forEach(st => {
          const att = State.attendance.find(a => a.time_slot_id === slot.id && a.student_id === st.id);
          const line = document.createElement("div");
          line.style.padding = "6px 0"; line.style.borderBottom = "1px dashed #e2e8f0"; line.style.fontSize = "13px";
          if (att) {
            const pct = typeof att.presence_percent === "number" ? att.presence_percent : 0;
            const statusFa = att.status === "present" ? "حاضر" : att.status === "late" ? "تأخیر" : att.status === "absent" ? "غایب" : att.status;
            const first = att.first_seen_at ? new Date(att.first_seen_at).toLocaleTimeString("fa-IR", { hour: "2-digit", minute: "2-digit" }) : "-";
            const last = att.last_seen_at ? new Date(att.last_seen_at).toLocaleTimeString("fa-IR", { hour: "2-digit", minute: "2-digit" }) : "-";
            line.textContent = `👤 ${st.name} | وضعیت: ${statusFa} | ورود: ${first} | خروج: ${last} | درصد: ${pct}%`;
          } else {
            line.textContent = `👤 ${st.name} | غایب | ورود: - | خروج: - | درصد: 0%`;
          }
          attBox.appendChild(line);
        });
      }
      row.appendChild(attBox);
    }
    list.appendChild(row);
  });
}

function renderAttendance() {
  const list = $("reportList"); if (!list) return; list.innerHTML = "";
  if (!State.attendance.length) { list.innerHTML = '<div class="empty">هنوز حضور و غیابی ثبت نشده است.</div>'; return; }
  State.attendance.forEach(a => {
    const row = document.createElement("div"); row.className = "item";
    const info = document.createElement("span");
    const pct = typeof a.presence_percent === "number" ? a.presence_percent : 0;
    info.textContent = `${a.student_name || ""} | ${a.slot_title || ""} | تاریخ: ${a.date} | وضعیت: ${a.status} | درصد جلسه: ${pct}%`;
    row.appendChild(info); list.appendChild(row);
  });
}

/* ===== Voice Library ===== */
function initVoiceUI() {
  if (window.__voiceBound) return; window.__voiceBound = true;
  const recBtn = $("vlRecordBtn"), stopBtn = $("vlStopBtn"), fileInput = $("vlFileInput"), sendBtn = $("vlSendBtn");
  if (!recBtn) return;
  recBtn.addEventListener("click", async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      voiceRecorder = new MediaRecorder(stream, { mimeType: "audio/webm" });
      voiceChunks = [];
      voiceRecorder.ondataavailable = e => { if (e.data.size > 0) voiceChunks.push(e.data); };
      voiceRecorder.onstop = () => {
        voiceBlob = new Blob(voiceChunks, { type: "audio/webm" });
        voiceMime = "audio/webm";
        const reader = new FileReader();
        reader.onloadend = () => { voiceBase64 = reader.result; $("vlPreview").textContent = "ویس ضبط شد (" + Math.round(voiceBlob.size / 1024) + " KB)"; };
        reader.readAsDataURL(voiceBlob);
        stream.getTracks().forEach(t => t.stop());
      };
      voiceRecorder.start(); recBtn.disabled = true; stopBtn.disabled = false;
    } catch (e) { alert("دسترسی به میکروفون ممکن نشد: " + e.message); }
  });
  stopBtn.addEventListener("click", () => { if (voiceRecorder && voiceRecorder.state !== "inactive") { voiceRecorder.stop(); stopBtn.disabled = true; recBtn.disabled = false; } });
  fileInput.addEventListener("change", () => {
    const file = fileInput.files[0]; if (!file) return;
    voiceMime = file.type || "audio/mpeg";
    const reader = new FileReader();
    reader.onloadend = () => { voiceBase64 = reader.result; $("vlPreview").textContent = "فایل انتخاب شد: " + file.name + " (" + Math.round(file.size / 1024) + " KB)"; };
    reader.readAsDataURL(file);
  });
  sendBtn.addEventListener("click", async () => {
    const title = $("vlTitle").value.trim(); const question = $("vlQuestion").value.trim() || "داری می‌خونی؟";
    const target_class_id = $("vlTargetClass").value || null; const target_student_id = $("vlTargetStudent").value || null;
    if (!title) return alert("عنوان را وارد کنید."); if (!voiceBase64) return alert("اول ویس ضبط یا آپلود کنید.");
    try {
      await api("/voice-library", "POST", { title, question, target_class_id, target_student_id, audio_base64: voiceBase64, audio_mime: voiceMime });
      $("vlTitle").value = ""; $("vlPreview").textContent = ""; voiceBase64 = null;
      await loadVoiceLibrary(); alert("ویس به کتابخانه اضافه شد.");
    } catch (e) { alert(e.message); }
  });
}

function renderVoiceLibrary() {
  const list = $("vlList"); if (!list) return; list.innerHTML = "";
  if (!State.voiceLibrary.length) { list.innerHTML = '<div class="empty">کتابخانه خالی است.</div>'; return; }
  State.voiceLibrary.forEach(vl => {
    const item = document.createElement("div"); item.className = "request-item";
    const head = document.createElement("div"); head.className = "request-head";
    const title = document.createElement("span"); title.className = "request-type"; title.textContent = `🎤 ${vl.title}`;
    const badge = document.createElement("span"); badge.className = "badge " + (vl.active ? "accepted" : "rejected"); badge.textContent = vl.active ? "فعال" : "غیرفعال";
    head.append(title, badge); item.appendChild(head);
    const meta = document.createElement("div"); meta.className = "hint";
    meta.textContent = `سؤال: ${vl.question || "داری می‌خونی؟"} | هدف: ${vl.student_name || vl.class_name || "همه"}`;
    item.appendChild(meta);
    const audio = document.createElement("audio"); audio.controls = true; audio.src = vl.audio_base64; audio.style.width = "100%"; item.appendChild(audio);
    const toggleBtn = document.createElement("button"); toggleBtn.className = "secondary"; toggleBtn.textContent = vl.active ? "غیرفعال کردن" : "فعال کردن";
    toggleBtn.onclick = async () => { try { await api("/voice-library/" + vl.id, "PUT", { active: !vl.active }); await loadVoiceLibrary(); } catch (e) { alert(e.message); } };
    const delBtn = document.createElement("button"); delBtn.className = "danger"; delBtn.textContent = "حذف";
    delBtn.onclick = async () => { if (!confirm("حذف ویس؟")) return; try { await api("/voice-library/" + vl.id, "DELETE"); await loadVoiceLibrary(); } catch (e) { alert(e.message); } };
    item.append(toggleBtn, delBtn); list.appendChild(item);
  });
}

/* ===== Voice Deliveries با مدت زمان پاسخ ===== */
function renderVoiceDeliveries() {
  const list = $("vdList"); if (!list) return; list.innerHTML = "";
  if (!State.voiceDeliveries.length) { list.innerHTML = '<div class="empty">هنوز ویسی پخش نشده است.</div>'; return; }
  State.voiceDeliveries.forEach(vd => {
    const item = document.createElement("div"); item.className = "request-item";
    const head = document.createElement("div"); head.className = "request-head";
    const title = document.createElement("span"); title.className = "request-type"; title.textContent = `🎤 ${vd.voice_title} — ${vd.student_name}`;
    const badge = document.createElement("span"); badge.className = "badge " + (vd.answer === "yes" ? "accepted" : vd.answer === "no" ? "rejected" : "pending"); badge.textContent = vd.answer === "yes" ? "بله" : vd.answer === "no" ? "خیر" : "جواب نداده";
    head.append(title, badge); item.appendChild(head);
    const meta = document.createElement("div"); meta.className = "hint";
    const played = vd.played_at ? new Date(vd.played_at).toLocaleString("fa-IR") : "پخش نشده";
    const answered = vd.answered_at ? new Date(vd.answered_at).toLocaleString("fa-IR") : "جواب نداده";
    let durationText = "";
    if (vd.answered_at && vd.played_at) {
      const diffMs = new Date(vd.answered_at) - new Date(vd.played_at);
      const diffMin = Math.round(diffMs / 60000);
      durationText = ` | مدت پاسخ: ${diffMin} دقیقه`;
    }
    meta.textContent = `پخش: ${played} | پاسخ: ${answered}${durationText}`;
    item.appendChild(meta); list.appendChild(item);
  });
}

function populateVoiceTargets() {
  const classSel = $("vlTargetClass"), studentSel = $("vlTargetStudent");
  if (classSel) { classSel.innerHTML = '<option value="">همه کلاس‌ها</option>'; State.classes.forEach(c => { const o = document.createElement("option"); o.value = c.id; o.textContent = c.name; classSel.appendChild(o); }); }
  if (studentSel) { studentSel.innerHTML = '<option value="">همه دانش‌آموزان</option>'; State.students.forEach(s => { const o = document.createElement("option"); o.value = s.id; o.textContent = s.name; studentSel.appendChild(o); }); }
}

function populateLiveClassFilter() {
  const sel = $("liveClassFilter"); if (!sel) return; const prev = sel.value;
  sel.innerHTML = '<option value="">همه کلاس‌ها</option>';
  State.classes.forEach(c => { const o = document.createElement("option"); o.value = c.id; o.textContent = c.name; sel.appendChild(o); });
  if (State.classes.some(c => String(c.id) === prev)) sel.value = prev;
}
function populateSlotClassSelect() {
  const sel = $("slotClassSelect"), rep = $("reportClassSelect");
  if (sel) { const prev = sel.value; sel.innerHTML = '<option value="">انتخاب کلاس</option>'; State.classes.forEach(c => { const o = document.createElement("option"); o.value = c.id; o.textContent = c.name; sel.appendChild(o); }); if (State.classes.some(c => String(c.id) === prev)) sel.value = prev; }
  if (rep) { const prev = rep.value; rep.innerHTML = '<option value="">انتخاب کلاس</option>'; State.classes.forEach(c => { const o = document.createElement("option"); o.value = c.id; o.textContent = c.name; rep.appendChild(o); }); if (State.classes.some(c => String(c.id) === prev)) rep.value = prev; }
}
function escapeHtml(s) { return String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }

function initManagerEvents() {
  if (window.__managerEventsBound) return; window.__managerEventsBound = true;
  document.querySelectorAll(".nav-button").forEach(b => b.addEventListener("click", () => {
    document.querySelectorAll(".section").forEach(s => s.classList.remove("active"));
    document.querySelectorAll(".nav-button").forEach(x => x.classList.remove("selected"));
    const p = $(b.dataset.page); if (p) p.classList.add("active"); b.classList.add("selected");
    if (b.dataset.page === "traffic") loadTrafficStats();
  }));
  $("createClass").addEventListener("click", async () => { const name = $("className").value.trim(); if (!name) return alert("نام کلاس را وارد کنید."); try { await api("/classes", "POST", { name }); $("className").value = ""; await loadClasses(); renderClasses(); } catch (e) { alert(e.message); } });
  $("saveClassEdit").addEventListener("click", async () => { if (!State.editingClassId) return; const name = $("editClassName").value.trim(); try { await api("/classes/" + State.editingClassId, "PUT", { name }); await loadClasses(); await loadStudents(); closeClassEditor(); renderAllManager(); } catch (e) { alert(e.message); } });
  $("cancelClassEdit").addEventListener("click", closeClassEditor);
  $("createStudent").addEventListener("click", async () => { const payload = { name: $("studentName").value.trim(), username: $("newUsername").value.trim(), password: $("newPassword").value, class_id: $("classSelect").value }; if (!payload.name || !payload.username || !payload.password || !payload.class_id) return alert("تمام فیلدها لازم است."); try { await api("/students", "POST", payload); $("studentName").value = ""; $("newUsername").value = ""; $("newPassword").value = ""; await loadStudents(); renderStudents(); renderClassList(); } catch (e) { alert(e.message); } });
  $("saveStudentEdit").addEventListener("click", async () => { if (!State.editingStudentId) return; const payload = { name: $("editStudentName").value.trim(), username: $("editStudentUsername").value.trim(), class_id: $("editStudentClass").value }; try { await api("/students/" + State.editingStudentId, "PUT", payload); await loadStudents(); closeStudentEditor(); renderStudents(); renderClassList(); } catch (e) { alert(e.message); } });
  $("cancelStudentEdit").addEventListener("click", closeStudentEditor);
  $("saveStudentPassword").addEventListener("click", async () => { if (!State.passwordStudentId) return; const password = $("editStudentPassword").value; try { await api("/students/" + State.passwordStudentId + "/password", "PUT", { password }); closePasswordEditor(); alert("رمز تغییر کرد."); } catch (e) { alert(e.message); } });
  $("cancelPasswordEdit").addEventListener("click", closePasswordEditor);
  $("studentSearch").addEventListener("input", renderStudents);
  $("studentClassFilter").addEventListener("change", renderStudents);
  $("sendRequestButton").addEventListener("click", async () => { const sid = $("reqStudentSelect").value; const type = $("reqTypeSelect").value; if (!sid) return alert("دانش‌آموز را انتخاب کنید."); await sendRequest(sid, type); });
  $("liveClassFilter").addEventListener("change", function () { State.liveClassFilter = this.value; State.currentPage = 0; renderVideos(); });
  $("refreshLiveButton").addEventListener("click", loadMediaState);
  $("previousPage").addEventListener("click", () => { if (State.currentPage > 0) { State.currentPage--; renderVideos(); } });
  $("nextPage").addEventListener("click", () => { const list = getFilteredStudentsForLive(); const total = Math.max(1, Math.ceil(list.length / State.pageSize)); if (State.currentPage < total - 1) { State.currentPage++; renderVideos(); } });

  const qSel = $("displayQualitySelect");
  if (qSel) {
    qSel.value = State.displayQuality;
    qSel.addEventListener("change", () => {
      State.displayQuality = qSel.value;
      localStorage.setItem("sm_display_quality", State.displayQuality);
      renderVideos();
    });
  }

  $("createSlot").addEventListener("click", async () => {
    const payload = { class_id: $("slotClassSelect").value, title: $("slotTitle").value.trim(), start_time: $("slotStart").value, end_time: $("slotEnd").value, date: $("slotDate").value || null, repeat_daily: $("slotRepeatDaily").checked, late_threshold: parseInt($("slotLateThreshold").value) || 10, min_presence_percent: parseInt($("slotMinPresence").value) || 70 };
    if (!payload.class_id || !payload.title || !payload.start_time || !payload.end_time) return alert("همه فیلدها لازم است.");
    try { await api("/time-slots", "POST", payload); $("slotTitle").value = ""; $("slotStart").value = ""; $("slotEnd").value = ""; $("slotDate").value = ""; await loadTimeSlots(); } catch (e) { alert(e.message); }
  });
  $("loadReport").addEventListener("click", async () => {
    const classId = $("reportClassSelect").value; if (!classId) return alert("کلاس را انتخاب کنید.");
    try {
      const rows = await api("/attendance/report/" + classId);
      const list = $("reportList"); list.innerHTML = "";
      if (!rows.length) { list.innerHTML = '<div class="empty">گزارشی موجود نیست.</div>'; return; }
      rows.forEach(r => {
        const div = document.createElement("div"); div.className = "item";
        const total = parseInt(r.total_sessions) || 0; const present = parseInt(r.present_count) || 0; const late = parseInt(r.late_count) || 0; const absent = parseInt(r.absent_count) || 0;
        const pct = typeof r.presence_percent === "number" ? r.presence_percent : 0;
        const curPct = typeof r.current_percent === "number" ? r.current_percent : 0;
        div.textContent = `${r.student_name} | جلسات هفته: ${total} | حاضر: ${present} | تأخیر: ${late} | غایب: ${absent} | درصد کل هفته: ${pct}% | درصد جلسه فعلی: ${curPct}%`;
        list.appendChild(div);
      });
    } catch (e) { alert(e.message); }
  });
  $("exportCsv").addEventListener("click", async () => {
    const classId = $("reportClassSelect").value; if (!classId) return alert("کلاس را انتخاب کنید.");
    const token = State.token;
    const res = await fetch(`/api/attendance/report/${classId}/export`, { headers: { "Authorization": "Bearer " + token } });
    const blob = await res.blob(); const url = URL.createObjectURL(blob);
    const a = document.createElement("a"); a.href = url; a.download = "weekly-report.csv"; a.click(); URL.revokeObjectURL(url);
  });
  $("logoutButton").addEventListener("click", logout);
}

function renderTrafficStats() {
  const list = $("trafficList"); if (!list) return; list.innerHTML = "";
  const data = State.trafficStats;
  if (!data || !data.rows || !data.rows.length) { list.innerHTML = '<div class="empty">هنوز مصرفی ثبت نشده است.</div>'; return; }
  data.rows.forEach(r => {
    const div = document.createElement("div"); div.className = "item";
    div.textContent = `${r.student_name} | ارسال: ${r.mb_sent} MB | دریافت: ${r.mb_received} MB`;
    list.appendChild(div);
  });
  const totalEl = $("trafficManagerTotal");
  if (totalEl) totalEl.textContent = `مجموع ارسال دانش‌آموزان: ${data.total_sent} MB | مجموع دریافت مدیر: ${data.total_received} MB`;
}

function renderAllManager() {
  renderClasses(); renderStudents(); renderRequests(); populateLiveClassFilter(); populateSlotClassSelect();
  renderVideos(); renderAudioList(); renderTimeSlots(); renderAttendance(); updateStats();
  renderVoiceLibrary(); renderVoiceDeliveries(); populateVoiceTargets(); initVoiceUI();
  if (State.trafficStats) renderTrafficStats();
}

document.addEventListener("DOMContentLoaded", async () => {
  initManagerEvents();
  if (State.token && State.role === "manager") { $("loginScreen").hidden = true; $("managerApp").hidden = false; $("currentUserLabel").textContent = "مدیر"; initSocket(); try { await loadAllManagerData(); } catch (e) { console.error(e); logout(); } }
  $("loginButton").addEventListener("click", doLogin);
  $("loginPassword").addEventListener("keydown", e => { if (e.key === "Enter") doLogin(); });
  $("loginUsername").addEventListener("keydown", e => { if (e.key === "Enter") doLogin(); });
});