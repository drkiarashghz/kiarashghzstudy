/* Study Monitor - student.js (پنل دانش‌آموز + WebRTC + Attendance + Voice + Quality + Slots + Reconnect) */
let activeStudent = null;
let localVideoStream = null;
let localAudioStream = null;
let studentPC = null;
let studentPCStudentId = null;
let studentSocket = null;
let heartbeatTimer = null;
let faceModelsLoaded = false;
let lastHeartbeatSent = 0;
let autoPlayAllowed = false;
let videoQuality = localStorage.getItem("sm_video_quality") || "360";

const $s = id => document.getElementById(id);

async function apiS(path, method = "GET", body = null) {
  const headers = { "Content-Type": "application/json" };
  if (State.token) headers["Authorization"] = "Bearer " + State.token;
  const res = await fetch(API_BASE + path, { method, headers, body: body ? JSON.stringify(body) : null });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "خطای سرور");
  return data;
}

function initStudentSocket() {
  if (studentSocket) return;
  studentSocket = io({
  auth: {
    token: State.token
  }
});
  studentSocket.on("connect", () => studentSocket.emit("join", "student"));
  studentSocket.on("signal", async (msg) => {
    if (!studentPC) return;
    if (msg.kind === "answer") { try { await studentPC.setRemoteDescription(new RTCSessionDescription(msg.sdp)); } catch (e) {} }
    else if (msg.kind === "ice") { try { await studentPC.addIceCandidate(new RTCIceCandidate(msg.candidate)); } catch (e) {} }
  });
  studentSocket.on("request:new", () => loadStudentData());
  studentSocket.on("request:update", () => loadStudentData());
  studentSocket.on("media:update", () => loadStudentData());
  studentSocket.on("voice:new", async () => { await loadStudentVoiceDeliveries(); });

  studentSocket.on("manager:ready", async () => {
    if (localVideoStream || localAudioStream) {
      console.log("manager ready → restarting PC");
      await restartStudentPC();
    }
  });
}

function startConnectionWatcher() {
  setInterval(async () => {
    if (!State.student) return;
    if (!localVideoStream && !localAudioStream) return;
    if (!studentPC) {
      console.log("no PC → restarting");
      await restartStudentPC();
      return;
    }
    const state = studentPC.iceConnectionState;
    if (state === "failed" || state === "disconnected" || state === "closed" || state === "new" || state === "checking") {
      console.log("PC state:", state, "→ restarting");
      await restartStudentPC();
    }
  }, 10000);
}

async function loadStudentData() {
  if (!State.student) return;
  try {
    const [classes, requests, mediaRows, slots, attendanceRows, voiceRows] = await Promise.all([
      apiS("/classes"), apiS("/requests"), apiS("/media-state"), apiS("/time-slots"), apiS("/attendance"), apiS("/voice-deliveries")
    ]);
    const cls = classes.find(c => c.id === State.student.class_id);
    State.studentClass = cls ? cls.name : "بدون کلاس";
    State.studentRequests = requests.filter(r => r.student_id === State.student.id);
    const myMedia = mediaRows.find(m => m.student_id === State.student.id) || { camera_allowed: false, microphone_allowed: false, camera_live: false, mic_live: false };
    State.myMedia = myMedia;
    State.mySlots = slots;
    State.myAttendance = attendanceRows;
    State.myVoiceDeliveries = voiceRows;
    renderStudentPanel();
  } catch (e) { console.error(e); }
}

async function loadStudentVoiceDeliveries() {
  if (!State.student) return;
  try {
    State.myVoiceDeliveries = await apiS("/voice-deliveries");
    renderStudentVoiceList();
  } catch (e) { console.error(e); }
}

function renderStudentPanel() {
  const s = State.student; if (!s) return;
  $s("studentWelcome").textContent = s.name;
  $s("studentAccountName").textContent = s.name;
  $s("studentAccountUsername").textContent = s.username;
  $s("studentClassLabel").textContent = State.studentClass || "بدون کلاس";
  const m = State.myMedia || { camera_allowed: false, microphone_allowed: false, camera_live: false, mic_live: false };
  const camPill = $s("statusCamera"); camPill.className = "status-pill " + (m.camera_live ? "on" : "off");
  camPill.innerHTML = `<span class="dot"></span> دوربین: ${m.camera_live ? "فعال (در حال ارسال)" : "غیرفعال"}`;
  const micPill = $s("statusMic"); micPill.className = "status-pill " + (m.mic_live ? "on" : "off");
  micPill.innerHTML = `<span class="dot"></span> میکروفون: ${m.mic_live ? "فعال (در حال ارسال)" : "غیرفعال"}`;
  $s("cameraStateText").textContent = "وضعیت: " + (m.camera_live ? "فعال" : "غیرفعال");
  $s("micStateText").textContent = "وضعیت: " + (m.mic_live ? "فعال" : "غیرفعال");
  $s("studentPermissionSummary").textContent = `دوربین: ${m.camera_live ? "فعال" : "غیرفعال"} | میکروفون: ${m.mic_live ? "فعال" : "غیرفعال"}`;
  $s("startCameraButton").disabled = !m.camera_allowed || m.camera_live;
  $s("stopCameraButton").disabled = !m.camera_live;
  $s("cameraHelp").textContent = m.camera_allowed ? (m.camera_live ? "دوربین در حال ارسال زنده است." : "می‌توانی ارسال تصویر را شروع کنی.") : "برای فعال‌سازی، ابتدا درخواست دوربین مدیر را قبول کن.";
  $s("startMicButton").disabled = !m.microphone_allowed || m.mic_live;
  $s("stopMicButton").disabled = !m.mic_live;
  $s("micHelp").textContent = m.microphone_allowed ? (m.mic_live ? "میکروفون در حال ارسال زنده است." : "می‌توانی ارسال صدا را شروع کنی.") : "برای فعال‌سازی، ابتدا درخواست میکروفون مدیر را قبول کن.";

  const att = State.myAttendance || [];
  const totalPct = att.length ? Math.round(att.reduce((s, a) => s + (a.presence_percent || 0), 0) / att.length) : 0;
  const curPct = att.length ? (att[0].presence_percent || 0) : 0;
  const newVoices = (State.myVoiceDeliveries || []).filter(v => !v.answered_at).length;
  if ($s("sdashPresenceTotal")) $s("sdashPresenceTotal").textContent = totalPct + "٪";
  if ($s("sdashPresenceCurrent")) $s("sdashPresenceCurrent").textContent = curPct + "٪";
  if ($s("sdashNewVoices")) $s("sdashNewVoices").textContent = newVoices;

  renderStudentRequests();
  renderStudentAttendance();
  renderStudentVoiceList();
  renderStudentSlots();
}

function renderStudentSlots() {
  const list = $s("studentSlotsList"); if (!list) return; list.innerHTML = "";
  const slots = State.mySlots || [];
  if (!slots.length) { list.innerHTML = '<div class="empty">بازه‌ای برای کلاس شما تعریف نشده است.</div>'; return; }
  const now = new Date();
  const nowTime = now.toTimeString().slice(0,5);
  slots.forEach(slot => {
    const row = document.createElement("div"); row.className = "item";
    const info = document.createElement("span");
    const isActive = slot.start_time <= nowTime && slot.end_time >= nowTime;
    info.textContent = `${slot.title} | ${slot.start_time} تا ${slot.end_time} | ${isActive ? "🟢 الان فعال" : "⚪ خارج از زمان"}`;
    const btn = document.createElement("button");
    btn.className = isActive ? "btn-on" : "secondary";
    btn.textContent = isActive ? "🚪 ورود" : "غیرفعال";
    btn.disabled = !isActive;
    if (isActive) {
      btn.onclick = () => {
        if (!State.myMedia || !State.myMedia.camera_allowed) {
          alert("ابتدا درخواست دوربین مدیر را قبول کن.");
          return;
        }
        document.querySelectorAll(".student-section").forEach(s => s.classList.remove("active"));
        document.querySelectorAll(".student-nav-button").forEach(x => x.classList.remove("selected"));
        $s("smedia-active").classList.add("active");
        State.activeSlot = slot;
      };
    }
    row.append(info, btn);
    list.appendChild(row);
  });
}

function renderStudentRequests() {
  const list = $s("studentRequestList"); list.innerHTML = "";
  const my = State.studentRequests || [];
  if (!my.length) { list.innerHTML = '<div class="empty">درخواستی از طرف مدیر وجود ندارد.</div>'; return; }
  my.forEach(req => {
    const item = document.createElement("div"); item.className = "request-item";
    const head = document.createElement("div"); head.className = "request-head";
    const title = document.createElement("span"); title.className = "request-type";
    title.textContent = (req.type === "camera" ? "📷 درخواست دوربین" : "🎤 درخواست میکروفون");
    const badge = document.createElement("span"); badge.className = "badge " + req.status; badge.textContent = statusLabel(req.status);
    head.append(title, badge); item.appendChild(head);
    if (req.status === "pending") {
      const actions = document.createElement("div"); actions.className = "request-actions";
      const accept = document.createElement("button"); accept.className = "btn-on"; accept.textContent = "قبول";
      accept.onclick = async () => { try { await apiS("/requests/" + req.id, "PUT", { status: "accepted" }); await loadStudentData(); } catch (e) { alert(e.message); } };
      const reject = document.createElement("button"); reject.className = "btn-off"; reject.textContent = "رد";
      reject.onclick = async () => { try { await apiS("/requests/" + req.id, "PUT", { status: "rejected" }); await loadStudentData(); } catch (e) { alert(e.message); } };
      actions.append(accept, reject); item.appendChild(actions);
    }
    list.appendChild(item);
  });
}

function renderStudentAttendance() {
  const list = $s("studentAttendanceList"); if (!list) return; list.innerHTML = "";
  const my = State.myAttendance || [];
  if (!my.length) { list.innerHTML = '<div class="empty">هنوز حضور و غیابی ثبت نشده است.</div>'; return; }
  my.forEach(a => {
    const item = document.createElement("div"); item.className = "request-item";
    const pct = typeof a.presence_percent === "number" ? a.presence_percent : 0;
    item.textContent = `${a.slot_title || ""} | تاریخ: ${a.date} | وضعیت: ${a.status} | درصد: ${pct}%`;
    list.appendChild(item);
  });
}

function renderStudentVoiceList() {
  const list = $s("studentVoiceList"); if (!list) return; list.innerHTML = "";
  const my = State.myVoiceDeliveries || [];
  if (!my.length) { list.innerHTML = '<div class="empty">پیام صوتی از طرف مدیر وجود ندارد.</div>'; return; }
  my.forEach(vd => {
    const item = document.createElement("div"); item.className = "request-item";
    const head = document.createElement("div"); head.className = "request-head";
    const title = document.createElement("span"); title.className = "request-type"; title.textContent = `🎤 ${vd.voice_title}`;
    const badge = document.createElement("span"); badge.className = "badge " + (vd.answer === "yes" ? "accepted" : vd.answer === "no" ? "rejected" : "pending"); badge.textContent = vd.answer === "yes" ? "بله" : vd.answer === "no" ? "خیر" : "جواب نداده";
    head.append(title, badge); item.appendChild(head);

    const audio = document.createElement("audio");
    audio.controls = true;
    audio.src = vd.audio_base64;
    audio.style.width = "100%";
    audio.onplay = async () => {
      try { await apiS("/voice-deliveries/" + vd.id + "/played", "POST", {}); } catch (e) {}
      if (!autoPlayAllowed) autoPlayAllowed = true;
    };
    item.appendChild(audio);

    const q = document.createElement("div"); q.className = "hint"; q.textContent = vd.question || "داری می‌خونی؟"; item.appendChild(q);

    if (!vd.answer) {
      const actions = document.createElement("div"); actions.className = "request-actions";
      const yesBtn = document.createElement("button"); yesBtn.className = "btn-on"; yesBtn.textContent = "بله";
      yesBtn.onclick = async () => { try { await apiS("/voice-deliveries/" + vd.id + "/answer", "POST", { answer: "yes" }); await loadStudentVoiceDeliveries(); } catch (e) { alert(e.message); } };
      const noBtn = document.createElement("button"); noBtn.className = "btn-off"; noBtn.textContent = "خیر";
      noBtn.onclick = async () => { try { await apiS("/voice-deliveries/" + vd.id + "/answer", "POST", { answer: "no" }); await loadStudentVoiceDeliveries(); } catch (e) { alert(e.message); } };
      actions.append(yesBtn, noBtn); item.appendChild(actions);
    } else {
      const ans = document.createElement("div"); ans.className = "hint";
      ans.textContent = "پاسخ شما: " + (vd.answer === "yes" ? "بله" : "خیر");
      item.appendChild(ans);
    }
    list.appendChild(item);
  });

  if (autoPlayAllowed) {
    const unplayed = my.find(v => !v.played_at);
    if (unplayed) {
      const audioEl = list.querySelector(`audio[src="${unplayed.audio_base64}"]`);
      if (audioEl) { audioEl.play().catch(() => {}); }
    }
  }
}

function createStudentPC() {
  const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
  pc.onicecandidate = e => { if (e.candidate && studentSocket) studentSocket.emit("signal", { from: State.student.id, to: "manager", kind: "ice", candidate: e.candidate }); };
  pc.oniceconnectionstatechange = () => {
    const st = pc.iceConnectionState;
    console.log("student PC state:", st);
    if (st === "failed" || st === "disconnected" || st === "closed") {
      console.log("student PC broken → restarting");
      setTimeout(() => { if (studentPC === pc) restartStudentPC(); }, 1000);
    }
  };
  return pc;
}

async function restartStudentPC() {
  if (studentPC) { try { studentPC.close(); } catch (e) {} studentPC = null; studentPCStudentId = null; }
  if (!localVideoStream && !localAudioStream) { if (studentSocket) studentSocket.emit("signal", { from: State.student.id, to: "manager", kind: "bye" }); return; }
  studentPCStudentId = State.student.id;
  studentPC = createStudentPC();
  if (localVideoStream) localVideoStream.getTracks().forEach(t => studentPC.addTrack(t, localVideoStream));
  if (localAudioStream) localAudioStream.getTracks().forEach(t => studentPC.addTrack(t, localAudioStream));
  const offer = await studentPC.createOffer();
  await studentPC.setLocalDescription(offer);
  studentSocket.emit("signal", { from: State.student.id, to: "manager", kind: "offer", sdp: studentPC.localDescription });

  const myPc = studentPC;
  setTimeout(() => {
    if (myPc && myPc === studentPC && myPc.iceConnectionState !== "connected" && myPc.iceConnectionState !== "completed") {
      console.log("PC not connected after 15s → restarting again");
      restartStudentPC();
    }
  }, 15000);
}

async function loadFaceModels() {
  if (faceModelsLoaded) return true;
  if (typeof faceapi === "undefined") return false;
  try {
    const MODEL_URL = "/vendor/face-api/model";
    await faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_URL);
    faceModelsLoaded = true;
    return true;
  } catch (e) { console.error("face model load error", e); return false; }
}

async function detectFace() {
  if (!localVideoStream) return false;
  const video = $s("localPreview");
  if (!video || video.readyState < 2) return false;
  try {
    const detections = await faceapi.detectSingleFace(video, new faceapi.TinyFaceDetectorOptions({ inputSize: 320, scoreThreshold: 0.1 }));
    return !!detections;
  } catch (e) { return false; }
}

async function sendHeartbeat() {
  if (!State.student) return;
  const now = Date.now();
  if (now - lastHeartbeatSent < 110000) return;
  lastHeartbeatSent = now;
  let faceOk = false;
  if (localVideoStream) faceOk = await detectFace();
  try { await apiS("/attendance/heartbeat", "POST", { face_detected: faceOk }); } catch (e) { console.error("heartbeat error", e); }
}

function startHeartbeat() {
  if (heartbeatTimer) return;
  sendHeartbeat();
  heartbeatTimer = setInterval(sendHeartbeat, 120000);
}

function stopHeartbeat() {
  if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
}

function getQualityConstraints() {
  if (videoQuality === "144") return { width: 160, height: 120, frameRate: 10 };
  if (videoQuality === "480") return { width: 640, height: 480, frameRate: 20 };
  return { width: 480, height: 360, frameRate: 15 };
}

async function applyVideoQuality() {
  if (!localVideoStream) return;
  try {
    const constraints = { video: getQualityConstraints(), audio: false };
    const newStream = await navigator.mediaDevices.getUserMedia(constraints);
    if (localVideoStream) localVideoStream.getTracks().forEach(t => t.stop());
    localVideoStream = newStream;
    $s("localPreview").srcObject = localVideoStream;
    await restartStudentPC();
  } catch (e) { console.error("quality change error", e); }
}

let lastBytesSent = 0;
let lastBytesReceived = 0;

function startTrafficReport() {
  setInterval(async () => {
    if (!studentPC) return;
    try {
      const stats = await studentPC.getStats();
      let bytesSent = 0, bytesReceived = 0;
      stats.forEach(report => {
        if (report.type === "outbound-rtp" && report.bytesSent) bytesSent += report.bytesSent;
        if (report.type === "inbound-rtp" && report.bytesReceived) bytesReceived += report.bytesReceived;
      });
      const deltaSent = bytesSent - lastBytesSent;
      const deltaReceived = bytesReceived - lastBytesReceived;
      if (deltaSent > 0 || deltaReceived > 0) {
        lastBytesSent = bytesSent;
        lastBytesReceived = bytesReceived;
        await apiS("/traffic/report", "POST", { bytes_sent: deltaSent, bytes_received: deltaReceived });
      }
    } catch (e) { /* ignore */ }
  }, 30000);
}

function initStudentPanel() {
  if (window.__studentEventsBound) return; window.__studentEventsBound = true;
  initStudentSocket();
  loadFaceModels();

  document.querySelectorAll(".student-nav-button").forEach(b => {
    b.addEventListener("click", () => {
      document.querySelectorAll(".student-section").forEach(s => s.classList.remove("active"));
      document.querySelectorAll(".student-nav-button").forEach(x => x.classList.remove("selected"));
      const p = $s(b.dataset.spage);
      if (p) p.classList.add("active");
      b.classList.add("selected");
    });
  });

  $s("studentLogoutButton").addEventListener("click", logout);

  const backBtn = $s("backToSlotsBtn");
  if (backBtn) {
    backBtn.addEventListener("click", () => {
      if (localVideoStream) { localVideoStream.getTracks().forEach(t => t.stop()); localVideoStream = null; }
      if (localAudioStream) { localAudioStream.getTracks().forEach(t => t.stop()); localAudioStream = null; }
      $s("localPreview").srcObject = null; $s("localPreview").hidden = true;
      if (studentPC) { try { studentPC.close(); } catch (e) {} studentPC = null; }
      document.querySelectorAll(".student-section").forEach(s => s.classList.remove("active"));
      document.querySelectorAll(".student-nav-button").forEach(x => x.classList.remove("selected"));
      $s("smedia").classList.add("active");
      document.querySelector('[data-spage="smedia"]').classList.add("selected");
      renderStudentSlots();
    });
  }

  const qSel = $s("videoQualitySelect");
  if (qSel) {
    qSel.value = videoQuality;
    qSel.addEventListener("change", async () => {
      videoQuality = qSel.value;
      localStorage.setItem("sm_video_quality", videoQuality);
      await applyVideoQuality();
    });
  }

  $s("startCameraButton").addEventListener("click", async () => {
    try {
      const constraints = { video: getQualityConstraints(), audio: false };
      localVideoStream = await navigator.mediaDevices.getUserMedia(constraints);
      $s("localPreview").srcObject = localVideoStream;
      $s("localPreview").hidden = false;
      await apiS("/media-state/" + State.student.id, "PUT", { camera_live: true, mic_live: !!localAudioStream });
      await restartStudentPC();
      await loadStudentData();
      startHeartbeat();
    } catch (e) { alert("دسترسی به دوربین ممکن نشد: " + e.message); }
  });

  $s("stopCameraButton").addEventListener("click", async () => {
    if (localVideoStream) { localVideoStream.getTracks().forEach(t => t.stop()); localVideoStream = null; }
    $s("localPreview").srcObject = null; $s("localPreview").hidden = true;
    await apiS("/media-state/" + State.student.id, "PUT", { camera_live: false, mic_live: !!localAudioStream });
    await restartStudentPC(); await loadStudentData();
  });

  $s("startMicButton").addEventListener("click", async () => {
    try {
      localAudioStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      await apiS("/media-state/" + State.student.id, "PUT", { camera_live: !!localVideoStream, mic_live: true });
      await restartStudentPC(); await loadStudentData();
    } catch (e) { alert("دسترسی به میکروفون ممکن نشد: " + e.message); }
  });

  $s("stopMicButton").addEventListener("click", async () => {
    if (localAudioStream) { localAudioStream.getTracks().forEach(t => t.stop()); localAudioStream = null; }
    await apiS("/media-state/" + State.student.id, "PUT", { camera_live: !!localVideoStream, mic_live: false });
    await restartStudentPC(); await loadStudentData();
  });

  loadStudentData();
  setInterval(loadStudentData, 15000);
  startHeartbeat();
  startTrafficReport();
  startConnectionWatcher();
}