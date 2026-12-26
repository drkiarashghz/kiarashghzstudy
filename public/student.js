/* Study Monitor - student.js (پنل دانش‌آموز + WebRTC + Socket.IO) */
let activeStudent = null;
let localVideoStream = null;
let localAudioStream = null;
let studentPC = null;
let studentPCStudentId = null;
let studentSocket = null;

const $s = id => document.getElementById(id);

async function apiS(path, method = "GET", body = null) {
  const headers = { "Content-Type": "application/json" };
  if (State.token) headers["Authorization"] = "Bearer " + State.token;
  const res = await fetch(API_BASE + path, {
    method,
    headers,
    body: body ? JSON.stringify(body) : null
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || "خطای سرور");
  return data;
}

function initStudentSocket() {
  if (studentSocket) return;
  studentSocket = io();
  studentSocket.on("connect", () => studentSocket.emit("join", "student"));
  studentSocket.on("signal", async (msg) => {
    if (!studentPC) return;
    if (msg.kind === "answer") {
      try { await studentPC.setRemoteDescription(new RTCSessionDescription(msg.sdp)); } catch (e) {}
    } else if (msg.kind === "ice") {
      try { await studentPC.addIceCandidate(new RTCIceCandidate(msg.candidate)); } catch (e) {}
    }
  });
  studentSocket.on("request:new", () => loadStudentData());
  studentSocket.on("request:update", () => loadStudentData());
  studentSocket.on("media:update", () => loadStudentData());
}

async function loadStudentData() {
  if (!State.student) return;
  try {
    const [classes, requests, mediaRows] = await Promise.all([
      apiS("/classes"),
      apiS("/requests"),
      apiS("/media-state")
    ]);
    const cls = classes.find(c => c.id === State.student.class_id);
    State.studentClass = cls ? cls.name : "بدون کلاس";
    State.studentRequests = requests.filter(r => r.student_id === State.student.id);
    const myMedia = mediaRows.find(m => m.student_id === State.student.id) || {
      camera_allowed: false, microphone_allowed: false, camera_live: false, mic_live: false
    };
    State.myMedia = myMedia;
    renderStudentPanel();
  } catch (e) {
    console.error(e);
  }
}

function renderStudentPanel() {
  const s = State.student;
  if (!s) return;
  $s("studentWelcome").textContent = s.name;
  $s("studentAccountName").textContent = s.name;
  $s("studentAccountUsername").textContent = s.username;
  $s("studentClassLabel").textContent = State.studentClass || "بدون کلاس";

  const m = State.myMedia || { camera_allowed: false, microphone_allowed: false, camera_live: false, mic_live: false };

  const camPill = $s("statusCamera");
  camPill.className = "status-pill " + (m.camera_live ? "on" : "off");
  camPill.innerHTML = `<span class="dot"></span> دوربین: ${m.camera_live ? "فعال (در حال ارسال)" : "غیرفعال"}`;
  const micPill = $s("statusMic");
  micPill.className = "status-pill " + (m.mic_live ? "on" : "off");
  micPill.innerHTML = `<span class="dot"></span> میکروفون: ${m.mic_live ? "فعال (در حال ارسال)" : "غیرفعال"}`;

  $s("cameraStateText").textContent = "وضعیت: " + (m.camera_live ? "فعال" : "غیرفعال");
  $s("micStateText").textContent = "وضعیت: " + (m.mic_live ? "فعال" : "غیرفعال");
  $s("studentPermissionSummary").textContent = `دوربین: ${m.camera_live ? "فعال" : "غیرفعال"} | میکروفون: ${m.mic_live ? "فعال" : "غیرفعال"}`;

  $s("startCameraButton").disabled = !m.camera_allowed || m.camera_live;
  $s("stopCameraButton").disabled = !m.camera_live;
  $s("cameraHelp").textContent = m.camera_allowed
    ? (m.camera_live ? "دوربین در حال ارسال زنده است." : "می‌توانی ارسال تصویر را شروع کنی.")
    : "برای فعال‌سازی، ابتدا درخواست دوربین مدیر را قبول کن.";

  $s("startMicButton").disabled = !m.microphone_allowed || m.mic_live;
  $s("stopMicButton").disabled = !m.mic_live;
  $s("micHelp").textContent = m.microphone_allowed
    ? (m.mic_live ? "میکروفون در حال ارسال زنده است." : "می‌توانی ارسال صدا را شروع کنی.")
    : "برای فعال‌سازی، ابتدا درخواست میکروفون مدیر را قبول کن.";

  renderStudentRequests();
}

function renderStudentRequests() {
  const list = $s("studentRequestList");
  list.innerHTML = "";
  const my = State.studentRequests || [];
  if (!my.length) {
    list.innerHTML = '<div class="empty">درخواستی از طرف مدیر وجود ندارد.</div>';
    return;
  }
  my.forEach(req => {
    const item = document.createElement("div");
    item.className = "request-item";
    const head = document.createElement("div");
    head.className = "request-head";
    const title = document.createElement("span");
    title.className = "request-type";
    title.textContent = (req.type === "camera" ? "📷 درخواست دوربین" : "🎤 درخواست میکروفون");
    const badge = document.createElement("span");
    badge.className = "badge " + req.status;
    badge.textContent = statusLabel(req.status);
    head.append(title, badge);
    item.appendChild(head);
    if (req.status === "pending") {
      const actions = document.createElement("div");
      actions.className = "request-actions";
      const accept = document.createElement("button");
      accept.className = "btn-on"; accept.textContent = "قبول";
      accept.onclick = async () => {
        try { await apiS("/requests/" + req.id, "PUT", { status: "accepted" }); await loadStudentData(); }
        catch (e) { alert(e.message); }
      };
      const reject = document.createElement("button");
      reject.className = "btn-off"; reject.textContent = "رد";
      reject.onclick = async () => {
        try { await apiS("/requests/" + req.id, "PUT", { status: "rejected" }); await loadStudentData(); }
        catch (e) { alert(e.message); }
      };
      actions.append(accept, reject);
      item.appendChild(actions);
    }
    list.appendChild(item);
  });
}

function createStudentPC() {
  const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
  pc.onicecandidate = e => {
    if (e.candidate && studentSocket) {
      studentSocket.emit("signal", { from: State.student.id, to: "manager", kind: "ice", candidate: e.candidate });
    }
  };
  return pc;
}

async function restartStudentPC() {
  if (studentPC) {
    try { studentPC.close(); } catch (e) {}
    studentPC = null;
    studentPCStudentId = null;
  }
  if (!localVideoStream && !localAudioStream) {
    if (studentSocket) studentSocket.emit("signal", { from: State.student.id, to: "manager", kind: "bye" });
    return;
  }
  studentPCStudentId = State.student.id;
  studentPC = createStudentPC();
  if (localVideoStream) localVideoStream.getTracks().forEach(t => studentPC.addTrack(t, localVideoStream));
  if (localAudioStream) localAudioStream.getTracks().forEach(t => studentPC.addTrack(t, localAudioStream));
  const offer = await studentPC.createOffer();
  await studentPC.setLocalDescription(offer);
  studentSocket.emit("signal", { from: State.student.id, to: "manager", kind: "offer", sdp: studentPC.localDescription });
}

function initStudentPanel() {
  if (window.__studentEventsBound) return;
  window.__studentEventsBound = true;
  initStudentSocket();

  $s("studentLogoutButton").addEventListener("click", logout);

  $s("startCameraButton").addEventListener("click", async () => {
    try {
      localVideoStream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      $s("localPreview").srcObject = localVideoStream;
      $s("localPreview").hidden = false;
      await apiS("/media-state/" + State.student.id, "PUT", { camera_live: true, mic_live: !!localAudioStream });
      await restartStudentPC();
      await loadStudentData();
    } catch (e) { alert("دسترسی به دوربین ممکن نشد: " + e.message); }
  });

  $s("stopCameraButton").addEventListener("click", async () => {
    if (localVideoStream) {
      localVideoStream.getTracks().forEach(t => t.stop());
      localVideoStream = null;
    }
    $s("localPreview").srcObject = null;
    $s("localPreview").hidden = true;
    await apiS("/media-state/" + State.student.id, "PUT", { camera_live: false, mic_live: !!localAudioStream });
    await restartStudentPC();
    await loadStudentData();
  });

  $s("startMicButton").addEventListener("click", async () => {
    try {
      localAudioStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      await apiS("/media-state/" + State.student.id, "PUT", { camera_live: !!localVideoStream, mic_live: true });
      await restartStudentPC();
      await loadStudentData();
    } catch (e) { alert("دسترسی به میکروفون ممکن نشد: " + e.message); }
  });

  $s("stopMicButton").addEventListener("click", async () => {
    if (localAudioStream) {
      localAudioStream.getTracks().forEach(t => t.stop());
      localAudioStream = null;
    }
    await apiS("/media-state/" + State.student.id, "PUT", { camera_live: !!localVideoStream, mic_live: false });
    await restartStudentPC();
    await loadStudentData();
  });

  loadStudentData();
  setInterval(loadStudentData, 4000);
}