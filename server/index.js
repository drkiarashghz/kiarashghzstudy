const express = require("express");
const http = require("http");
const path = require("path");
const cors = require("cors");
const bcrypt = require("bcrypt");
const { Server } = require("socket.io");
require("dotenv").config();

const db = require("./db");
const { signToken, verifyToken, authMiddleware, requireManager } = require("./auth");

const ADMIN_USER = process.env.ADMIN_USER;
const ADMIN_PASS = process.env.ADMIN_PASS;

if (!ADMIN_USER || !ADMIN_PASS) {
  throw new Error("ADMIN_USER and ADMIN_PASS must be configured");
}
const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

app.use(cors());
app.use(express.json({ limit: "10mb" }));

/* ===== غیرفعال کردن کش برای فایل‌های استاتیک ===== */
app.use((req, res, next) => {
  res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate");
  res.setHeader("Pragma", "no-cache");
  res.setHeader("Expires", "0");
  next();
});

app.use(express.static(path.join(__dirname, "..", "public")));

/* ===== توابع کمکی ===== */
function durationSeconds(start, end){
  const [sh, sm] = start.split(":").map(Number);
  const [eh, em] = end.split(":").map(Number);
  return Math.max(0, (eh*60+em) - (sh*60+sm)) * 60;
}

function getWeekStart(dateStr){
  const d = new Date(dateStr + "T00:00:00");
  const day = d.getDay();
  const diff = (day + 1) % 7;
  const sat = new Date(d);
  sat.setDate(d.getDate() - diff);
  return sat.toISOString().slice(0,10);
}

function getTodayTehran(){ return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Tehran" }); }
function getNowTimeTehran(){ return new Date().toLocaleTimeString("en-GB", { timeZone: "Asia/Tehran", hour: "2-digit", minute: "2-digit" }); }

/* ===== احراز هویت ===== */
app.post("/api/login", async (req, res) => {
  try {
    const { username, password } = req.body;
    if(!username || !password) return res.status(400).json({ error: "نام کاربری و رمز لازم است." });
    if(username === ADMIN_USER){
      if(password !== ADMIN_PASS) return res.status(401).json({ error: "رمز مدیر اشتباه است." });
      const token = signToken({ role: "manager", username: ADMIN_USER });
      return res.json({ token, role: "manager", name: "مدیر" });
    }
    const result = await db.query("SELECT * FROM students WHERE username = $1", [username]);
    if(!result.rows.length) return res.status(401).json({ error: "نام کاربری یا رمز اشتباه است." });
    const student = result.rows[0];
    const ok = await bcrypt.compare(password, student.password_hash);
    if(!ok) return res.status(401).json({ error: "نام کاربری یا رمز اشتباه است." });
    const token = signToken({ role: "student", id: student.id, username: student.username });
    res.json({ token, role: "student", id: student.id, name: student.name, class_id: student.class_id });
  } catch(e){ console.error(e); res.status(500).json({ error: "خطای سرور" }); }
});

/* ===== کلاس‌ها ===== */
app.get("/api/classes", authMiddleware, async (req, res) => { const r = await db.query("SELECT * FROM classes ORDER BY id"); res.json(r.rows); });
app.post("/api/classes", authMiddleware, requireManager, async (req, res) => {
  try { const { name } = req.body; if(!name) return res.status(400).json({ error: "نام کلاس لازم است." }); const r = await db.query("INSERT INTO classes (name) VALUES ($1) RETURNING *", [name]); res.json(r.rows[0]); }
  catch(e){ if(e.code === "23505") return res.status(400).json({ error: "این کلاس قبلاً ثبت شده است." }); res.status(500).json({ error: "خطای سرور" }); }
});
app.put("/api/classes/:id", authMiddleware, requireManager, async (req, res) => {
  try { const { name } = req.body; const r = await db.query("UPDATE classes SET name = $1 WHERE id = $2 RETURNING *", [name, req.params.id]); res.json(r.rows[0]); }
  catch(e){ if(e.code === "23505") return res.status(400).json({ error: "این نام کلاس قبلاً ثبت شده است." }); res.status(500).json({ error: "خطای سرور" }); }
});
app.delete("/api/classes/:id", authMiddleware, requireManager, async (req, res) => {
  try { const c = await db.query("SELECT COUNT(*) FROM students WHERE class_id = $1", [req.params.id]); if(parseInt(c.rows[0].count) > 0) return res.status(400).json({ error: "این کلاس دانش‌آموز دارد و قابل حذف نیست." }); await db.query("DELETE FROM classes WHERE id = $1", [req.params.id]); res.json({ ok: true }); }
  catch(e){ res.status(500).json({ error: "خطای سرور" }); }
});

/* ===== دانش‌آموزان ===== */
app.get("/api/students", authMiddleware, requireManager, async (req, res) => {
  const r = await db.query(`SELECT s.id, s.name, s.username, s.class_id, c.name AS class_name FROM students s LEFT JOIN classes c ON s.class_id = c.id ORDER BY s.id`);
  res.json(r.rows);
});
app.post("/api/students", authMiddleware, requireManager, async (req, res) => {
  try { const { name, username, password, class_id } = req.body; if(!name || !username || !password || !class_id) return res.status(400).json({ error: "تمام فیلدها لازم است." }); const hash = await bcrypt.hash(password, 10); const r = await db.query("INSERT INTO students (name, username, password_hash, class_id) VALUES ($1,$2,$3,$4) RETURNING id, name, username, class_id", [name, username, hash, class_id]); res.json(r.rows[0]); }
  catch(e){ if(e.code === "23505") return res.status(400).json({ error: "این نام کاربری قبلاً استفاده شده است." }); res.status(500).json({ error: "خطای سرور" }); }
});
app.put("/api/students/:id", authMiddleware, requireManager, async (req, res) => {
  try { const { name, username, class_id } = req.body; const r = await db.query("UPDATE students SET name=$1, username=$2, class_id=$3 WHERE id=$4 RETURNING id, name, username, class_id", [name, username, class_id, req.params.id]); res.json(r.rows[0]); }
  catch(e){ if(e.code === "23505") return res.status(400).json({ error: "این نام کاربری قبلاً استفاده شده است." }); res.status(500).json({ error: "خطای سرور" }); }
});
app.delete("/api/students/:id", authMiddleware, requireManager, async (req, res) => { await db.query("DELETE FROM students WHERE id = $1", [req.params.id]); res.json({ ok: true }); });
app.put("/api/students/:id/password", authMiddleware, requireManager, async (req, res) => {
  try { const { password } = req.body; if(!password || password.length < 6) return res.status(400).json({ error: "رمز باید حداقل ۶ نویسه باشد." }); const hash = await bcrypt.hash(password, 10); await db.query("UPDATE students SET password_hash = $1 WHERE id = $2", [hash, req.params.id]); res.json({ ok: true }); }
  catch(e){ res.status(500).json({ error: "خطای سرور" }); }
});

/* ===== درخواست‌ها ===== */
app.get("/api/requests", authMiddleware, async (req, res) => {
  if(req.user.role === "manager"){ const r = await db.query(`SELECT r.*, s.name AS student_name FROM requests r JOIN students s ON r.student_id = s.id ORDER BY r.created_at DESC`); return res.json(r.rows); }
  const r = await db.query("SELECT * FROM requests WHERE student_id = $1 ORDER BY created_at DESC", [req.user.id]); res.json(r.rows);
});
app.post("/api/requests", authMiddleware, requireManager, async (req, res) => {
  try { const { student_id, type } = req.body; if(!["camera","microphone"].includes(type)) return res.status(400).json({ error: "نوع درخواست نامعتبر است." }); const r = await db.query("INSERT INTO requests (student_id, type) VALUES ($1, $2) RETURNING *", [student_id, type]); io.emit("request:new", r.rows[0]); res.json(r.rows[0]); }
  catch(e){ res.status(500).json({ error: "خطای سرور" }); }
});
app.put("/api/requests/:id", authMiddleware, async (req, res) => {
  try {
    const { status } = req.body; if(!["accepted","rejected"].includes(status)) return res.status(400).json({ error: "وضعیت نامعتبر است." });
    const rq = await db.query("SELECT * FROM requests WHERE id = $1", [req.params.id]); if(!rq.rows.length) return res.status(404).json({ error: "درخواست پیدا نشد." });
    const request = rq.rows[0]; if(req.user.role === "student" && request.student_id !== req.user.id) return res.status(403).json({ error: "دسترسی مجاز نیست." });
    const r = await db.query("UPDATE requests SET status = $1 WHERE id = $2 RETURNING *", [status, req.params.id]);
    if(status === "accepted"){ const col = request.type === "camera" ? "camera_allowed" : "microphone_allowed"; await db.query(`INSERT INTO media_state (student_id, ${col}) VALUES ($1, TRUE) ON CONFLICT (student_id) DO UPDATE SET ${col} = TRUE, updated_at = NOW()`, [request.student_id]); }
    io.emit("request:update", r.rows[0]); res.json(r.rows[0]);
  } catch(e){ res.status(500).json({ error: "خطای سرور" }); }
});
app.delete("/api/requests/:id", authMiddleware, requireManager, async (req, res) => { try { await db.query("DELETE FROM requests WHERE id = $1", [req.params.id]); res.json({ ok: true }); } catch(e){ res.status(500).json({ error: "خطای سرور" }); } });

/* ===== وضعیت مجوزها ===== */
app.get("/api/media-state", authMiddleware, async (req, res) => { const r = await db.query("SELECT * FROM media_state"); res.json(r.rows); });
app.put("/api/media-state/:studentId", authMiddleware, async (req, res) => {
  try { const { camera_live, mic_live } = req.body; const r = await db.query(`INSERT INTO media_state (student_id, camera_live, mic_live) VALUES ($1, $2, $3) ON CONFLICT (student_id) DO UPDATE SET camera_live = $2, mic_live = $3, updated_at = NOW() RETURNING *`, [req.params.studentId, !!camera_live, !!mic_live]); io.emit("media:update", r.rows[0]); res.json(r.rows[0]); }
  catch(e){ res.status(500).json({ error: "خطای سرور" }); }
});

/* ===== حضور و غیاب: بازه‌ها ===== */
app.get("/api/time-slots", authMiddleware, async (req, res) => {
  try {
    if(req.user.role === "manager"){ const r = await db.query(`SELECT ts.*, c.name AS class_name FROM time_slots ts LEFT JOIN classes c ON ts.class_id = c.id ORDER BY ts.id DESC`); return res.json(r.rows); }
    const s = await db.query("SELECT class_id FROM students WHERE id = $1", [req.user.id]); const classId = s.rows[0]?.class_id;
    const r = await db.query(`SELECT ts.*, c.name AS class_name FROM time_slots ts LEFT JOIN classes c ON ts.class_id = c.id WHERE ts.class_id = $1 AND ts.active = TRUE ORDER BY ts.id DESC`, [classId]); res.json(r.rows);
  } catch(e){ res.status(500).json({ error: "خطای سرور" }); }
});
app.post("/api/time-slots", authMiddleware, requireManager, async (req, res) => {
  try { const { class_id, title, start_time, end_time, date, repeat_daily, late_threshold, min_presence_percent } = req.body; if(!class_id || !title || !start_time || !end_time) return res.status(400).json({ error: "تمام فیلدها لازم است." }); const r = await db.query(`INSERT INTO time_slots (class_id, title, start_time, end_time, date, repeat_daily, late_threshold, min_presence_percent) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`, [class_id, title, start_time, end_time, date || null, repeat_daily !== false, late_threshold || 10, min_presence_percent || 70]); res.json(r.rows[0]); }
  catch(e){ res.status(500).json({ error: "خطای سرور" }); }
});
app.put("/api/time-slots/:id", authMiddleware, requireManager, async (req, res) => {
  try { const { class_id, title, start_time, end_time, date, repeat_daily, late_threshold, min_presence_percent, active } = req.body; const r = await db.query(`UPDATE time_slots SET class_id=$1, title=$2, start_time=$3, end_time=$4, date=$5, repeat_daily=$6, late_threshold=$7, min_presence_percent=$8, active=$9 WHERE id=$10 RETURNING *`, [class_id, title, start_time, end_time, date || null, repeat_daily !== false, late_threshold || 10, min_presence_percent || 70, active !== false, req.params.id]); res.json(r.rows[0]); }
  catch(e){ res.status(500).json({ error: "خطای سرور" }); }
});
app.delete("/api/time-slots/:id", authMiddleware, requireManager, async (req, res) => { try { await db.query("DELETE FROM time_slots WHERE id = $1", [req.params.id]); res.json({ ok: true }); } catch(e){ res.status(500).json({ error: "خطای سرور" }); } });

/* ===== Heartbeat ===== */
app.post("/api/attendance/heartbeat", authMiddleware, async (req, res) => {
  try {
    if(req.user.role !== "student") return res.status(403).json({ error: "فقط دانش‌آموز." });
    const { face_detected } = req.body;
    const studentId = req.user.id;
    const now = new Date();
    const today = getTodayTehran();
    const nowTime = getNowTimeTehran();
    const s = await db.query("SELECT class_id FROM students WHERE id = $1", [studentId]); const classId = s.rows[0]?.class_id;
    if(!classId) return res.json({ ok: false, reason: "no_class" });
    const slots = await db.query(`SELECT * FROM time_slots WHERE class_id = $1 AND active = TRUE AND (repeat_daily = TRUE OR date = $2) AND start_time <= $3 AND end_time >= $3 ORDER BY id DESC LIMIT 1`, [classId, today, nowTime]);
    if(!slots.rows.length) return res.json({ ok: false, reason: "no_active_slot" });
    const slot = slots.rows[0];
    let att = await db.query("SELECT * FROM attendance WHERE time_slot_id = $1 AND student_id = $2 AND date = $3", [slot.id, studentId, today]);
    let attendance;
    if(!att.rows.length){
      const ins = await db.query(`INSERT INTO attendance (time_slot_id, student_id, date, status, first_seen_at, last_seen_at, total_seconds, face_detected) VALUES ($1,$2,$3,'present',$4,$4,0,$5) RETURNING *`, [slot.id, studentId, today, now, !!face_detected]);
      attendance = ins.rows[0];
    } else {
      attendance = att.rows[0];
      const lastSeen = attendance.last_seen_at ? new Date(attendance.last_seen_at) : now;
      const diffSec = Math.max(0, Math.floor((now - lastSeen) / 1000));
      const newTotal = (attendance.total_seconds || 0) + (face_detected ? diffSec : 0);
      const upd = await db.query(`UPDATE attendance SET last_seen_at = $1, total_seconds = $2, face_detected = $3 WHERE id = $4 RETURNING *`, [now, newTotal, !!face_detected, attendance.id]);
      attendance = upd.rows[0];
    }
    const slotStart = slot.start_time;
    const firstSeenTime = attendance.first_seen_at ? new Date(attendance.first_seen_at).toLocaleTimeString("en-GB", { timeZone: "Asia/Tehran", hour: "2-digit", minute: "2-digit" }) : nowTime;
    let status = "present";
    if(firstSeenTime > slotStart){ const [sh, sm] = slotStart.split(":").map(Number); const [fh, fm] = firstSeenTime.split(":").map(Number); const diffMin = (fh*60+fm) - (sh*60+sm); if(diffMin > (slot.late_threshold || 10)) status = "late"; }
    if(attendance.total_seconds < ((slot.min_presence_percent || 70) / 100) * durationSeconds(slot.start_time, slot.end_time)) status = "absent";
    if(attendance.manual_override) status = attendance.status;
    await db.query("UPDATE attendance SET status = $1 WHERE id = $2", [status, attendance.id]);
    if(face_detected){ await maybeScheduleVoice(studentId, classId, slot, today); }
    res.json({ ok: true, attendance: Object.assign({}, attendance, { status }) });
  } catch(e){ console.error("heartbeat error", e); res.status(500).json({ error: "خطای سرور" }); }
});

/* ===== منطق پخش خودکار ویس ===== */
async function maybeScheduleVoice(studentId, classId, slot, today){
  try {
    const existing = await db.query("SELECT * FROM voice_deliveries WHERE student_id = $1 AND time_slot_id = $2 AND date = $3", [studentId, slot.id, today]);
    if(existing.rows.length) return;
    const dur = durationSeconds(slot.start_time, slot.end_time);
    if(dur <= 0) return;
    const nowTime = getNowTimeTehran();
    const [sh, sm] = slot.start_time.split(":").map(Number);
    const [eh, em] = slot.end_time.split(":").map(Number);
    const [nh, nm] = nowTime.split(":").map(Number);
    const startSec = sh*3600 + sm*60;
    const nowSec = nh*3600 + nm*60;
    const oneThirdStart = startSec + (dur * 2 / 3);
    if(nowSec < oneThirdStart) return;
    const voices = await db.query(`SELECT * FROM voice_library WHERE active = TRUE AND (target_student_id = $1 OR (target_student_id IS NULL AND target_class_id = $2) OR (target_student_id IS NULL AND target_class_id IS NULL)) ORDER BY RANDOM() LIMIT 1`, [studentId, classId]);
    if(!voices.rows.length) return;
    const voice = voices.rows[0];
    const ins = await db.query(`INSERT INTO voice_deliveries (voice_id, student_id, time_slot_id, date, scheduled_at) VALUES ($1,$2,$3,$4,NOW()) ON CONFLICT DO NOTHING RETURNING *`, [voice.id, studentId, slot.id, today]);
    if(ins.rows.length){ io.to("students").emit("voice:new", { delivery_id: ins.rows[0].id, voice_id: voice.id }); }
  } catch(e){ console.error("maybeScheduleVoice error", e); }
}

/* ===== APIهای کتابخانه ویس ===== */
app.get("/api/voice-library", authMiddleware, requireManager, async (req, res) => {
  const r = await db.query(`SELECT vl.*, c.name AS class_name, s.name AS student_name FROM voice_library vl LEFT JOIN classes c ON vl.target_class_id = c.id LEFT JOIN students s ON vl.target_student_id = s.id ORDER BY vl.id DESC`);
  res.json(r.rows);
});
app.post("/api/voice-library", authMiddleware, requireManager, async (req, res) => {
  try { const { title, question, target_class_id, target_student_id, audio_base64, audio_mime } = req.body; if(!title || !audio_base64) return res.status(400).json({ error: "عنوان و ویس لازم است." }); const r = await db.query(`INSERT INTO voice_library (title, question, target_class_id, target_student_id, audio_base64, audio_mime) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`, [title, question || "داری می‌خونی؟", target_class_id || null, target_student_id || null, audio_base64, audio_mime || "audio/webm"]); res.json(r.rows[0]); }
  catch(e){ console.error(e); res.status(500).json({ error: "خطای سرور" }); }
});
app.put("/api/voice-library/:id", authMiddleware, requireManager, async (req, res) => {
  try { const { active, title, question } = req.body; const r = await db.query("UPDATE voice_library SET active = COALESCE($1, active), title = COALESCE($2, title), question = COALESCE($3, question) WHERE id = $4 RETURNING *", [active, title, question, req.params.id]); res.json(r.rows[0]); }
  catch(e){ res.status(500).json({ error: "خطای سرور" }); }
});
app.delete("/api/voice-library/:id", authMiddleware, requireManager, async (req, res) => { try { await db.query("DELETE FROM voice_library WHERE id = $1", [req.params.id]); res.json({ ok: true }); } catch(e){ res.status(500).json({ error: "خطای سرور" }); } });

/* ===== APIهای تحویل ویس ===== */
app.get("/api/voice-deliveries", authMiddleware, async (req, res) => {
  try {
    if(req.user.role === "manager"){ const r = await db.query(`SELECT vd.*, vl.title AS voice_title, vl.question, s.name AS student_name FROM voice_deliveries vd JOIN voice_library vl ON vd.voice_id = vl.id JOIN students s ON vd.student_id = s.id ORDER BY vd.id DESC`); return res.json(r.rows); }
    const r = await db.query(`SELECT vd.*, vl.title AS voice_title, vl.question, vl.audio_base64, vl.audio_mime FROM voice_deliveries vd JOIN voice_library vl ON vd.voice_id = vl.id WHERE vd.student_id = $1 ORDER BY vd.id DESC`, [req.user.id]); res.json(r.rows);
  } catch(e){ console.error(e); res.status(500).json({ error: "خطای سرور" }); }
});
app.post("/api/voice-deliveries/:id/played", authMiddleware, async (req, res) => {
  try { if(req.user.role !== "student") return res.status(403).json({ error: "فقط دانش‌آموز." }); const r = await db.query("UPDATE voice_deliveries SET played_at = COALESCE(played_at, NOW()) WHERE id = $1 AND student_id = $2 RETURNING *", [req.params.id, req.user.id]); if(!r.rows.length) return res.status(404).json({ error: "پیدا نشد." }); io.emit("voice:played", { delivery_id: r.rows[0].id, student_id: req.user.id }); res.json(r.rows[0]); }
  catch(e){ res.status(500).json({ error: "خطای سرور" }); }
});
app.post("/api/voice-deliveries/:id/answer", authMiddleware, async (req, res) => {
  try { if(req.user.role !== "student") return res.status(403).json({ error: "فقط دانش‌آموز." }); const { answer } = req.body; if(!["yes","no"].includes(answer)) return res.status(400).json({ error: "پاسخ نامعتبر است." }); const r = await db.query("UPDATE voice_deliveries SET answered_at = NOW(), answer = $1 WHERE id = $2 AND student_id = $3 RETURNING *", [answer, req.params.id, req.user.id]); if(!r.rows.length) return res.status(404).json({ error: "پیدا نشد." }); io.emit("voice:answered", { delivery_id: r.rows[0].id, student_id: req.user.id, answer }); res.json(r.rows[0]); }
  catch(e){ res.status(500).json({ error: "خطای سرور" }); }
});

/* ===== گزارش حضور و غیاب ===== */
function addPercent(row){ const dur = durationSeconds(row.start_time, row.end_time); const pct = dur > 0 ? Math.min(100, Math.round(((row.total_seconds || 0) / dur) * 100)) : 0; return Object.assign({}, row, { presence_percent: pct }); }

app.get("/api/attendance", authMiddleware, async (req, res) => {
  try {
    if(req.user.role === "manager"){
      const { slot_id, date } = req.query;
      let q = `SELECT a.*, s.name AS student_name, ts.title AS slot_title, ts.start_time, ts.end_time, ts.min_presence_percent FROM attendance a JOIN students s ON a.student_id = s.id JOIN time_slots ts ON a.time_slot_id = ts.id WHERE 1=1`;
      const p = [];
      if(slot_id){ p.push(slot_id); q += ` AND a.time_slot_id = $${p.length}`; }
      if(date){ p.push(date); q += ` AND a.date = $${p.length}`; }
      q += " ORDER BY a.date DESC, a.id DESC";
      const r = await db.query(q, p); return res.json(r.rows.map(addPercent));
    }
    const r = await db.query(`SELECT a.*, ts.title AS slot_title, ts.start_time, ts.end_time, ts.min_presence_percent FROM attendance a JOIN time_slots ts ON a.time_slot_id = ts.id WHERE a.student_id = $1 ORDER BY a.date DESC`, [req.user.id]);
    res.json(r.rows.map(addPercent));
  } catch(e){ res.status(500).json({ error: "خطای سرور" }); }
});
app.put("/api/attendance/:id", authMiddleware, requireManager, async (req, res) => {
  try { const { status, note } = req.body; if(!["present","absent","late"].includes(status)) return res.status(400).json({ error: "وضعیت نامعتبر است." }); const r = await db.query("UPDATE attendance SET status = $1, note = $2, manual_override = TRUE WHERE id = $3 RETURNING *", [status, note || null, req.params.id]); res.json(r.rows[0]); }
  catch(e){ res.status(500).json({ error: "خطای سرور" }); }
});
app.get("/api/attendance/report/:classId", authMiddleware, requireManager, async (req, res) => {
  try {
    const today = getTodayTehran(); const weekStart = getWeekStart(today); const nowTime = getNowTimeTehran();
    const weekly = await db.query(`SELECT s.id AS student_id, s.name AS student_name, COUNT(a.id) AS total_sessions, SUM(CASE WHEN a.status = 'present' THEN 1 ELSE 0 END) AS present_count, SUM(CASE WHEN a.status = 'late' THEN 1 ELSE 0 END) AS late_count, SUM(CASE WHEN a.status = 'absent' THEN 1 ELSE 0 END) AS absent_count, COALESCE(SUM(a.total_seconds), 0) AS total_seconds_sum, COALESCE(SUM(CASE WHEN ts.id IS NOT NULL THEN EXTRACT(EPOCH FROM (ts.end_time::time - ts.start_time::time)) ELSE 0 END), 0) AS total_duration_sum FROM students s LEFT JOIN attendance a ON a.student_id = s.id AND a.date >= $2 LEFT JOIN time_slots ts ON a.time_slot_id = ts.id WHERE s.class_id = $1 GROUP BY s.id, s.name ORDER BY s.name`, [req.params.classId, weekStart]);
    const activeSlotResult = await db.query(`SELECT * FROM time_slots WHERE class_id = $1 AND active = TRUE AND (repeat_daily = TRUE OR date = $2) AND start_time <= $3 AND end_time >= $3 ORDER BY id DESC LIMIT 1`, [req.params.classId, today, nowTime]);
    const activeSlot = activeSlotResult.rows[0] || null;
    const out = [];
    for(const r of weekly.rows){
      const pct = r.total_duration_sum > 0 ? Math.min(100, Math.round((parseFloat(r.total_seconds_sum) / parseFloat(r.total_duration_sum)) * 100)) : 0;
      let currentPct = 0, currentSlot = "";
      if(activeSlot){ currentSlot = activeSlot.title || ""; const dur = durationSeconds(activeSlot.start_time, activeSlot.end_time); const att = await db.query("SELECT total_seconds FROM attendance WHERE time_slot_id = $1 AND student_id = $2 AND date = $3", [activeSlot.id, r.student_id, today]); if(att.rows.length && dur > 0){ currentPct = Math.min(100, Math.round(((att.rows[0].total_seconds || 0) / dur) * 100)); } }
      out.push(Object.assign({}, r, { presence_percent: pct, current_percent: currentPct, current_slot: currentSlot }));
    }
    res.json(out);
  } catch(e){ console.error(e); res.status(500).json({ error: "خطای سرور" }); }
});
app.get("/api/attendance/report/:classId/export", authMiddleware, requireManager, async (req, res) => {
  try {
    const today = getTodayTehran(); const weekStart = getWeekStart(today);
    const rows = await db.query(`SELECT s.id AS student_id, s.name AS student_name, a.date, a.total_seconds, ts.start_time, ts.end_time FROM students s LEFT JOIN attendance a ON a.student_id = s.id AND a.date >= $2 LEFT JOIN time_slots ts ON a.time_slot_id = ts.id WHERE s.class_id = $1 ORDER BY s.name, a.date`, [req.params.classId, weekStart]);
    const days = ["شنبه","یکشنبه","دوشنبه","سه‌شنبه","چهارشنبه","پنجشنبه","جمعه"];
    const byStudent = {};
    for(const r of rows.rows){ if(!byStudent[r.student_id]) byStudent[r.student_id] = { name: r.student_name, days: {} }; if(r.date){ const dayIdx = (new Date(r.date + "T00:00:00").getDay() + 1) % 7; const dayName = days[dayIdx]; const dur = r.start_time && r.end_time ? durationSeconds(r.start_time, r.end_time) : 0; const pct = dur > 0 ? Math.round(((r.total_seconds || 0) / dur) * 100) : 0; byStudent[r.student_id].days[dayName] = pct; } }
    let csv = "نام دانش‌آموز," + days.join(",") + ",درصد کل هفته\n";
    for(const id in byStudent){ const st = byStudent[id]; const cells = days.map(d => st.days[d] !== undefined ? st.days[d] + "%" : ""); csv += `"${st.name}",` + cells.join(",") + `,0%\n`; }
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", "attachment; filename=weekly-report.csv");
    res.send("\uFEFF" + csv);
  } catch(e){ console.error(e); res.status(500).json({ error: "خطای سرور" }); }
});

/* ===== APIهای مصرف اینترنت ===== */
app.post("/api/traffic/report", authMiddleware, async (req, res) => {
  try {
    if(req.user.role !== "student") return res.status(403).json({ error: "فقط دانش‌آموز." });
    const { bytes_sent, bytes_received } = req.body;
    const studentId = req.user.id;
    const today = getTodayTehran();
    await db.query(`
      INSERT INTO traffic_stats (student_id, date, bytes_sent, bytes_received)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (student_id, date) DO UPDATE
      SET bytes_sent = traffic_stats.bytes_sent + $3,
          bytes_received = traffic_stats.bytes_received + $4,
          updated_at = NOW()
    `, [studentId, today, bytes_sent || 0, bytes_received || 0]);
    res.json({ ok: true });
  } catch(e){ console.error(e); res.status(500).json({ error: "خطای سرور" }); }
});

app.get("/api/traffic/stats", authMiddleware, requireManager, async (req, res) => {
  try {
    const today = getTodayTehran();
    const r = await db.query(`
      SELECT s.id AS student_id, s.name AS student_name,
        COALESCE(t.bytes_sent, 0) AS bytes_sent,
        COALESCE(t.bytes_received, 0) AS bytes_received
      FROM students s
      LEFT JOIN traffic_stats t ON t.student_id = s.id AND t.date = $1
      ORDER BY s.name
    `, [today]);
    const rows = r.rows.map(row => ({
      student_id: row.student_id,
      student_name: row.student_name,
      mb_sent: (parseInt(row.bytes_sent) / (1024 * 1024)).toFixed(2),
      mb_received: (parseInt(row.bytes_received) / (1024 * 1024)).toFixed(2)
    }));
    const totalSent = rows.reduce((s, x) => s + parseFloat(x.mb_sent), 0).toFixed(2);
    const totalReceived = rows.reduce((s, x) => s + parseFloat(x.mb_received), 0).toFixed(2);
    res.json({ rows, total_sent: totalSent, total_received: totalReceived });
  } catch(e){ console.error(e); res.status(500).json({ error: "خطای سرور" }); }
});

app.get("/api/traffic/me", authMiddleware, async (req, res) => {
  try {
    if(req.user.role !== "student") return res.status(403).json({ error: "فقط دانش‌آموز." });
    const today = getTodayTehran();
    const r = await db.query("SELECT * FROM traffic_stats WHERE student_id = $1 AND date = $2", [req.user.id, today]);
    if(!r.rows.length) return res.json({ mb_sent: "0.00", mb_received: "0.00" });
    res.json({
      mb_sent: (parseInt(r.rows[0].bytes_sent) / (1024 * 1024)).toFixed(2),
      mb_received: (parseInt(r.rows[0].bytes_received) / (1024 * 1024)).toFixed(2)
    });
  } catch(e){ console.error(e); res.status(500).json({ error: "خطای سرور" }); }
});

/* ===== پاک‌سازی خودکار ===== */
async function cleanupOldData(){
  try {
    const today = getTodayTehran(); const weekStart = getWeekStart(today);
    const a = await db.query("DELETE FROM attendance WHERE date < $1", [weekStart]);
    const r = await db.query("DELETE FROM requests WHERE created_at < NOW() - INTERVAL '24 hours'");
    const t = await db.query("DELETE FROM traffic_stats WHERE date < $1", [today]);
    console.log(`cleanup: attendance=${a.rowCount}, requests=${r.rowCount}, traffic=${t.rowCount}`);
  } catch(e){ console.error("cleanup error", e); }
}
function scheduleCleanup(){
  const now = new Date(); const next = new Date(); next.setHours(24, 0, 0, 0);
  setTimeout(() => { cleanupOldData(); setInterval(cleanupOldData, 24*60*60*1000); }, next - now);
}
scheduleCleanup(); cleanupOldData();

/* ===== Signaling ===== */

io.use((socket, next) => {
  try {
    const token = socket.handshake.auth?.token;
    if (!token) return next(new Error("Unauthorized"));

    const user = verifyToken(token);

    if (!["manager", "student"].includes(user.role)) {
      return next(new Error("Forbidden"));
    }

    if (user.role === "student" && !user.id) {
      return next(new Error("Forbidden"));
    }

    socket.data.user = user;
    next();
  } catch (err) {
    next(new Error("Invalid token"));
  }
});

io.on("connection", (socket) => {
  const user = socket.data.user;

  if (user.role === "manager") {
    socket.join("managers");
    io.to("students").emit("manager:ready");
  } else {
    socket.join("students");
    socket.join(`student:${user.id}`);
  }

  socket.on("signal", (payload) => {
    if (!payload || typeof payload !== "object") return;

    if (user.role === "student") {
      if (payload.to !== "manager") return;
      if (!["offer", "ice", "bye"].includes(payload.kind)) return;

      io.to("managers").emit("signal", {
        ...payload,
        from: user.id
      });
    } else {
      if (!["answer", "ice"].includes(payload.kind)) return;

      const studentId = Number(payload.to);
      if (!Number.isSafeInteger(studentId) || studentId <= 0) return;

      io.to(`student:${studentId}`).emit("signal", {
        ...payload,
        from: "manager"
      });
    }
  });
});
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => { console.log("Study Monitor server running on http://localhost:" + PORT); });