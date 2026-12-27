const express = require("express");
const http = require("http");
const path = require("path");
const cors = require("cors");
const bcrypt = require("bcrypt");
const { Server } = require("socket.io");
require("dotenv").config();

const db = require("./db");
const { signToken, authMiddleware, requireManager } = require("./auth");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

app.use(cors());
app.use(express.json({ limit: "10mb" }));
app.use(express.static(path.join(__dirname, "..", "public")));

/* ===== توابع کمکی ===== */
function durationSeconds(start, end){
  const [sh, sm] = start.split(":").map(Number);
  const [eh, em] = end.split(":").map(Number);
  return Math.max(0, (eh*60+em) - (sh*60+sm)) * 60;
}

function getWeekStart(dateStr){
  /* تاریخ شنبه هفته جاری (به وقت تهران) */
  const d = new Date(dateStr + "T00:00:00");
  const day = d.getDay(); // 0=یکشنبه, 6=شنبه
  const diff = (day + 1) % 7; // شنبه=0, یکشنبه=1, ...
  const sat = new Date(d);
  sat.setDate(d.getDate() - diff);
  return sat.toISOString().slice(0,10);
}

function getTodayTehran(){
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Tehran" });
}
function getNowTimeTehran(){
  return new Date().toLocaleTimeString("en-GB", { timeZone: "Asia/Tehran", hour: "2-digit", minute: "2-digit" });
}

/* ===== احراز هویت ===== */
app.post("/api/login", async (req, res) => {
  try {
    const { username, password } = req.body;
    if(!username || !password) return res.status(400).json({ error: "نام کاربری و رمز لازم است." });
    if(username === "admin"){
      if(password !== "123456") return res.status(401).json({ error: "رمز مدیر اشتباه است." });
      const token = signToken({ role: "manager", username: "admin" });
      return res.json({ token, role: "manager", name: "مدیر" });
    }
    const result = await db.query("SELECT * FROM students WHERE username = $1", [username]);
    if(!result.rows.length) return res.status(401).json({ error: "نام کاربری یا رمز اشتباه است." });
    const student = result.rows[0];
    const ok = await bcrypt.compare(password, student.password_hash);
    if(!ok) return res.status(401).json({ error: "نام کاربری یا رمز اشتباه است." });
    const token = signToken({ role: "student", id: student.id, username: student.username });
    res.json({ token, role: "student", id: student.id, name: student.name, class_id: student.class_id });
  } catch(e){
    console.error(e);
    res.status(500).json({ error: "خطای سرور" });
  }
});

/* ===== کلاس‌ها ===== */
app.get("/api/classes", authMiddleware, async (req, res) => {
  const result = await db.query("SELECT * FROM classes ORDER BY id");
  res.json(result.rows);
});
app.post("/api/classes", authMiddleware, requireManager, async (req, res) => {
  try {
    const { name } = req.body;
    if(!name) return res.status(400).json({ error: "نام کلاس لازم است." });
    const result = await db.query("INSERT INTO classes (name) VALUES ($1) RETURNING *", [name]);
    res.json(result.rows[0]);
  } catch(e){
    if(e.code === "23505") return res.status(400).json({ error: "این کلاس قبلاً ثبت شده است." });
    res.status(500).json({ error: "خطای سرور" });
  }
});
app.put("/api/classes/:id", authMiddleware, requireManager, async (req, res) => {
  try {
    const { name } = req.body;
    const result = await db.query("UPDATE classes SET name = $1 WHERE id = $2 RETURNING *", [name, req.params.id]);
    res.json(result.rows[0]);
  } catch(e){
    if(e.code === "23505") return res.status(400).json({ error: "این نام کلاس قبلاً ثبت شده است." });
    res.status(500).json({ error: "خطای سرور" });
  }
});
app.delete("/api/classes/:id", authMiddleware, requireManager, async (req, res) => {
  try {
    const countResult = await db.query("SELECT COUNT(*) FROM students WHERE class_id = $1", [req.params.id]);
    if(parseInt(countResult.rows[0].count) > 0) return res.status(400).json({ error: "این کلاس دانش‌آموز دارد و قابل حذف نیست." });
    await db.query("DELETE FROM classes WHERE id = $1", [req.params.id]);
    res.json({ ok: true });
  } catch(e){ res.status(500).json({ error: "خطای سرور" }); }
});

/* ===== دانش‌آموزان ===== */
app.get("/api/students", authMiddleware, requireManager, async (req, res) => {
  const result = await db.query(`
    SELECT s.id, s.name, s.username, s.class_id, c.name AS class_name
    FROM students s LEFT JOIN classes c ON s.class_id = c.id
    ORDER BY s.id
  `);
  res.json(result.rows);
});
app.post("/api/students", authMiddleware, requireManager, async (req, res) => {
  try {
    const { name, username, password, class_id } = req.body;
    if(!name || !username || !password || !class_id) return res.status(400).json({ error: "تمام فیلدها لازم است." });
    const hash = await bcrypt.hash(password, 10);
    const result = await db.query(
      "INSERT INTO students (name, username, password_hash, class_id) VALUES ($1,$2,$3,$4) RETURNING id, name, username, class_id",
      [name, username, hash, class_id]
    );
    res.json(result.rows[0]);
  } catch(e){
    if(e.code === "23505") return res.status(400).json({ error: "این نام کاربری قبلاً استفاده شده است." });
    res.status(500).json({ error: "خطای سرور" });
  }
});
app.put("/api/students/:id", authMiddleware, requireManager, async (req, res) => {
  try {
    const { name, username, class_id } = req.body;
    const result = await db.query(
      "UPDATE students SET name=$1, username=$2, class_id=$3 WHERE id=$4 RETURNING id, name, username, class_id",
      [name, username, class_id, req.params.id]
    );
    res.json(result.rows[0]);
  } catch(e){
    if(e.code === "23505") return res.status(400).json({ error: "این نام کاربری قبلاً استفاده شده است." });
    res.status(500).json({ error: "خطای سرور" });
  }
});
app.delete("/api/students/:id", authMiddleware, requireManager, async (req, res) => {
  await db.query("DELETE FROM students WHERE id = $1", [req.params.id]);
  res.json({ ok: true });
});
app.put("/api/students/:id/password", authMiddleware, requireManager, async (req, res) => {
  try {
    const { password } = req.body;
    if(!password || password.length < 6) return res.status(400).json({ error: "رمز باید حداقل ۶ نویسه باشد." });
    const hash = await bcrypt.hash(password, 10);
    await db.query("UPDATE students SET password_hash = $1 WHERE id = $2", [hash, req.params.id]);
    res.json({ ok: true });
  } catch(e){ res.status(500).json({ error: "خطای سرور" }); }
});

/* ===== درخواست‌ها ===== */
app.get("/api/requests", authMiddleware, async (req, res) => {
  if(req.user.role === "manager"){
    const result = await db.query(`
      SELECT r.*, s.name AS student_name
      FROM requests r JOIN students s ON r.student_id = s.id
      ORDER BY r.created_at DESC
    `);
    return res.json(result.rows);
  }
  const result = await db.query("SELECT * FROM requests WHERE student_id = $1 ORDER BY created_at DESC", [req.user.id]);
  res.json(result.rows);
});
app.post("/api/requests", authMiddleware, requireManager, async (req, res) => {
  try {
    const { student_id, type } = req.body;
    if(!["camera","microphone"].includes(type)) return res.status(400).json({ error: "نوع درخواست نامعتبر است." });
    const result = await db.query("INSERT INTO requests (student_id, type) VALUES ($1, $2) RETURNING *", [student_id, type]);
    io.emit("request:new", result.rows[0]);
    res.json(result.rows[0]);
  } catch(e){ res.status(500).json({ error: "خطای سرور" }); }
});
app.put("/api/requests/:id", authMiddleware, async (req, res) => {
  try {
    const { status } = req.body;
    if(!["accepted","rejected"].includes(status)) return res.status(400).json({ error: "وضعیت نامعتبر است." });
    const reqRow = await db.query("SELECT * FROM requests WHERE id = $1", [req.params.id]);
    if(!reqRow.rows.length) return res.status(404).json({ error: "درخواست پیدا نشد." });
    const request = reqRow.rows[0];
    if(req.user.role === "student" && request.student_id !== req.user.id) return res.status(403).json({ error: "دسترسی مجاز نیست." });
    const result = await db.query("UPDATE requests SET status = $1 WHERE id = $2 RETURNING *", [status, req.params.id]);
    if(status === "accepted"){
      const col = request.type === "camera" ? "camera_allowed" : "microphone_allowed";
      await db.query(
        `INSERT INTO media_state (student_id, ${col}) VALUES ($1, TRUE)
         ON CONFLICT (student_id) DO UPDATE SET ${col} = TRUE, updated_at = NOW()`,
        [request.student_id]
      );
    }
    io.emit("request:update", result.rows[0]);
    res.json(result.rows[0]);
  } catch(e){ res.status(500).json({ error: "خطای سرور" }); }
});
app.delete("/api/requests/:id", authMiddleware, requireManager, async (req, res) => {
  try { await db.query("DELETE FROM requests WHERE id = $1", [req.params.id]); res.json({ ok: true }); }
  catch(e){ res.status(500).json({ error: "خطای سرور" }); }
});

/* ===== وضعیت مجوزها ===== */
app.get("/api/media-state", authMiddleware, async (req, res) => {
  const result = await db.query("SELECT * FROM media_state");
  res.json(result.rows);
});
app.put("/api/media-state/:studentId", authMiddleware, async (req, res) => {
  try {
    const { camera_live, mic_live } = req.body;
    const result = await db.query(
      `INSERT INTO media_state (student_id, camera_live, mic_live)
       VALUES ($1, $2, $3)
       ON CONFLICT (student_id) DO UPDATE SET camera_live = $2, mic_live = $3, updated_at = NOW()
       RETURNING *`,
      [req.params.studentId, !!camera_live, !!mic_live]
    );
    io.emit("media:update", result.rows[0]);
    res.json(result.rows[0]);
  } catch(e){ res.status(500).json({ error: "خطای سرور" }); }
});

/* ===== حضور و غیاب: بازه‌ها ===== */
app.get("/api/time-slots", authMiddleware, async (req, res) => {
  try {
    if(req.user.role === "manager"){
      const result = await db.query(`
        SELECT ts.*, c.name AS class_name
        FROM time_slots ts LEFT JOIN classes c ON ts.class_id = c.id
        ORDER BY ts.id DESC
      `);
      return res.json(result.rows);
    }
    const studentResult = await db.query("SELECT class_id FROM students WHERE id = $1", [req.user.id]);
    const classId = studentResult.rows[0]?.class_id;
    const result = await db.query(`
      SELECT ts.*, c.name AS class_name
      FROM time_slots ts LEFT JOIN classes c ON ts.class_id = c.id
      WHERE ts.class_id = $1 AND ts.active = TRUE
      ORDER BY ts.id DESC
    `, [classId]);
    res.json(result.rows);
  } catch(e){ res.status(500).json({ error: "خطای سرور" }); }
});
app.post("/api/time-slots", authMiddleware, requireManager, async (req, res) => {
  try {
    const { class_id, title, start_time, end_time, date, repeat_daily, late_threshold, min_presence_percent } = req.body;
    if(!class_id || !title || !start_time || !end_time) return res.status(400).json({ error: "تمام فیلدها لازم است." });
    const result = await db.query(
      `INSERT INTO time_slots (class_id, title, start_time, end_time, date, repeat_daily, late_threshold, min_presence_percent)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [class_id, title, start_time, end_time, date || null, repeat_daily !== false, late_threshold || 10, min_presence_percent || 70]
    );
    res.json(result.rows[0]);
  } catch(e){ res.status(500).json({ error: "خطای سرور" }); }
});
app.put("/api/time-slots/:id", authMiddleware, requireManager, async (req, res) => {
  try {
    const { class_id, title, start_time, end_time, date, repeat_daily, late_threshold, min_presence_percent, active } = req.body;
    const result = await db.query(
      `UPDATE time_slots SET class_id=$1, title=$2, start_time=$3, end_time=$4, date=$5, repeat_daily=$6, late_threshold=$7, min_presence_percent=$8, active=$9
       WHERE id=$10 RETURNING *`,
      [class_id, title, start_time, end_time, date || null, repeat_daily !== false, late_threshold || 10, min_presence_percent || 70, active !== false, req.params.id]
    );
    res.json(result.rows[0]);
  } catch(e){ res.status(500).json({ error: "خطای سرور" }); }
});
app.delete("/api/time-slots/:id", authMiddleware, requireManager, async (req, res) => {
  try { await db.query("DELETE FROM time_slots WHERE id = $1", [req.params.id]); res.json({ ok: true }); }
  catch(e){ res.status(500).json({ error: "خطای سرور" }); }
});

/* ===== Heartbeat ===== */
app.post("/api/attendance/heartbeat", authMiddleware, async (req, res) => {
  try {
    if(req.user.role !== "student") return res.status(403).json({ error: "فقط دانش‌آموز." });
    const { face_detected } = req.body;
    const studentId = req.user.id;
    const now = new Date();
    const today = getTodayTehran();
    const nowTime = getNowTimeTehran();

    const studentResult = await db.query("SELECT class_id FROM students WHERE id = $1", [studentId]);
    const classId = studentResult.rows[0]?.class_id;
    if(!classId) return res.json({ ok: false, reason: "no_class" });

    const slotsResult = await db.query(`
      SELECT * FROM time_slots
      WHERE class_id = $1 AND active = TRUE
        AND (repeat_daily = TRUE OR date = $2)
        AND start_time <= $3 AND end_time >= $3
      ORDER BY id DESC LIMIT 1
    `, [classId, today, nowTime]);
    if(!slotsResult.rows.length) return res.json({ ok: false, reason: "no_active_slot" });

    const slot = slotsResult.rows[0];
    let attResult = await db.query(
      "SELECT * FROM attendance WHERE time_slot_id = $1 AND student_id = $2 AND date = $3",
      [slot.id, studentId, today]
    );
    let attendance;
    if(!attResult.rows.length){
      const insertResult = await db.query(
        `INSERT INTO attendance (time_slot_id, student_id, date, status, first_seen_at, last_seen_at, total_seconds, face_detected)
         VALUES ($1,$2,$3,'present',$4,$4,0,$5) RETURNING *`,
        [slot.id, studentId, today, now, !!face_detected]
      );
      attendance = insertResult.rows[0];
    } else {
      attendance = attResult.rows[0];
      const lastSeen = attendance.last_seen_at ? new Date(attendance.last_seen_at) : now;
      const diffSec = Math.max(0, Math.floor((now - lastSeen) / 1000));
      const newTotal = (attendance.total_seconds || 0) + (face_detected ? diffSec : 0);
      const updateResult = await db.query(
        `UPDATE attendance SET last_seen_at = $1, total_seconds = $2, face_detected = $3 WHERE id = $4 RETURNING *`,
        [now, newTotal, !!face_detected, attendance.id]
      );
      attendance = updateResult.rows[0];
    }

    const slotStart = slot.start_time;
    const firstSeenTime = attendance.first_seen_at
      ? new Date(attendance.first_seen_at).toLocaleTimeString("en-GB", { timeZone: "Asia/Tehran", hour: "2-digit", minute: "2-digit" })
      : nowTime;
    let status = "present";
    if(firstSeenTime > slotStart){
      const [sh, sm] = slotStart.split(":").map(Number);
      const [fh, fm] = firstSeenTime.split(":").map(Number);
      const diffMin = (fh*60+fm) - (sh*60+sm);
      if(diffMin > (slot.late_threshold || 10)) status = "late";
    }
    if(attendance.total_seconds < ((slot.min_presence_percent || 70) / 100) * durationSeconds(slot.start_time, slot.end_time)){
      status = "absent";
    }
    if(attendance.manual_override) status = attendance.status;

    await db.query("UPDATE attendance SET status = $1 WHERE id = $2", [status, attendance.id]);
    res.json({ ok: true, attendance: Object.assign({}, attendance, { status }) });
  } catch(e){
    console.error("heartbeat error", e);
    res.status(500).json({ error: "خطای سرور" });
  }
});

function addPercent(row){
  const dur = durationSeconds(row.start_time, row.end_time);
  const pct = dur > 0 ? Math.min(100, Math.round(((row.total_seconds || 0) / dur) * 100)) : 0;
  return Object.assign({}, row, { presence_percent: pct });
}

app.get("/api/attendance", authMiddleware, async (req, res) => {
  try {
    if(req.user.role === "manager"){
      const { slot_id, date } = req.query;
      let query = `
        SELECT a.*, s.name AS student_name, ts.title AS slot_title, ts.start_time, ts.end_time, ts.min_presence_percent
        FROM attendance a
        JOIN students s ON a.student_id = s.id
        JOIN time_slots ts ON a.time_slot_id = ts.id
        WHERE 1=1
      `;
      const params = [];
      if(slot_id){ params.push(slot_id); query += ` AND a.time_slot_id = $${params.length}`; }
      if(date){ params.push(date); query += ` AND a.date = $${params.length}`; }
      query += " ORDER BY a.date DESC, a.id DESC";
      const result = await db.query(query, params);
      return res.json(result.rows.map(addPercent));
    }
    const result = await db.query(
      `SELECT a.*, ts.title AS slot_title, ts.start_time, ts.end_time, ts.min_presence_percent
       FROM attendance a JOIN time_slots ts ON a.time_slot_id = ts.id
       WHERE a.student_id = $1 ORDER BY a.date DESC`,
      [req.user.id]
    );
    res.json(result.rows.map(addPercent));
  } catch(e){ res.status(500).json({ error: "خطای سرور" }); }
});

app.put("/api/attendance/:id", authMiddleware, requireManager, async (req, res) => {
  try {
    const { status, note } = req.body;
    if(!["present","absent","late"].includes(status)) return res.status(400).json({ error: "وضعیت نامعتبر است." });
    const result = await db.query(
      "UPDATE attendance SET status = $1, note = $2, manual_override = TRUE WHERE id = $3 RETURNING *",
      [status, note || null, req.params.id]
    );
    res.json(result.rows[0]);
  } catch(e){ res.status(500).json({ error: "خطای سرور" }); }
});

/* ===== گزارش هفتگی (هفته جاری از شنبه) ===== */
app.get("/api/attendance/report/:classId", authMiddleware, requireManager, async (req, res) => {
  try {
    const today = getTodayTehran();
    const weekStart = getWeekStart(today);

    /* درصد کل: فقط attendance هفته جاری */
    const weeklyRows = await db.query(`
      SELECT s.id AS student_id, s.name AS student_name,
        COUNT(a.id) AS total_sessions,
        SUM(CASE WHEN a.status = 'present' THEN 1 ELSE 0 END) AS present_count,
        SUM(CASE WHEN a.status = 'late' THEN 1 ELSE 0 END) AS late_count,
        SUM(CASE WHEN a.status = 'absent' THEN 1 ELSE 0 END) AS absent_count,
        COALESCE(SUM(a.total_seconds), 0) AS total_seconds_sum,
        COALESCE(SUM(CASE WHEN ts.id IS NOT NULL THEN EXTRACT(EPOCH FROM (ts.end_time::time - ts.start_time::time)) ELSE 0 END), 0) AS total_duration_sum
      FROM students s
      LEFT JOIN attendance a ON a.student_id = s.id AND a.date >= $2
      LEFT JOIN time_slots ts ON a.time_slot_id = ts.id
      WHERE s.class_id = $1
      GROUP BY s.id, s.name
      ORDER BY s.name
    `, [req.params.classId, weekStart]);

    const out = [];
    for(const r of weeklyRows.rows){
      const pct = r.total_duration_sum > 0 ? Math.min(100, Math.round((parseFloat(r.total_seconds_sum) / parseFloat(r.total_duration_sum)) * 100)) : 0;

      /* درصد بازه فعلی/آخرین */
      const lastAtt = await db.query(`
        SELECT a.*, ts.start_time, ts.end_time, ts.title
        FROM attendance a
        JOIN time_slots ts ON a.time_slot_id = ts.id
        WHERE a.student_id = $1 AND a.date >= $2
        ORDER BY a.date DESC, a.id DESC
        LIMIT 1
      `, [r.student_id, weekStart]);

      let currentPct = 0, currentSlot = "";
      if(lastAtt.rows.length){
        const la = lastAtt.rows[0];
        const dur = durationSeconds(la.start_time, la.end_time);
        currentPct = dur > 0 ? Math.min(100, Math.round(((la.total_seconds || 0) / dur) * 100)) : 0;
        currentSlot = la.title || "";
      }

      out.push(Object.assign({}, r, {
        presence_percent: pct,
        current_percent: currentPct,
        current_slot: currentSlot
      }));
    }
    res.json(out);
  } catch(e){ console.error(e); res.status(500).json({ error: "خطای سرور" }); }
});

/* ===== خروجی CSV با تفکیک روزهای هفته ===== */
app.get("/api/attendance/report/:classId/export", authMiddleware, requireManager, async (req, res) => {
  try {
    const today = getTodayTehran();
    const weekStart = getWeekStart(today);

    const rows = await db.query(`
      SELECT s.id AS student_id, s.name AS student_name,
        a.date, a.total_seconds, ts.start_time, ts.end_time
      FROM students s
      LEFT JOIN attendance a ON a.student_id = s.id AND a.date >= $2
      LEFT JOIN time_slots ts ON a.time_slot_id = ts.id
      WHERE s.class_id = $1
      ORDER BY s.name, a.date
    `, [req.params.classId, weekStart]);

    const days = ["شنبه","یکشنبه","دوشنبه","سه‌شنبه","چهارشنبه","پنجشنبه","جمعه"];
    const byStudent = {};
    for(const r of rows.rows){
      if(!byStudent[r.student_id]) byStudent[r.student_id] = { name: r.student_name, days: {} };
      if(r.date){
        const dayIdx = (new Date(r.date + "T00:00:00").getDay() + 1) % 7;
        const dayName = days[dayIdx];
        const dur = r.start_time && r.end_time ? durationSeconds(r.start_time, r.end_time) : 0;
        const pct = dur > 0 ? Math.round(((r.total_seconds || 0) / dur) * 100) : 0;
        byStudent[r.student_id].days[dayName] = pct;
      }
    }

    let csv = "نام دانش‌آموز," + days.join(",") + ",درصد کل هفته\n";
    for(const id in byStudent){
      const st = byStudent[id];
      const dayCells = days.map(d => st.days[d] !== undefined ? st.days[d] + "%" : "");
      const totalPct = 0;
      csv += `"${st.name}",` + dayCells.join(",") + `,${totalPct}%\n`;
    }

    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", "attachment; filename=weekly-report.csv");
    res.send("\uFEFF" + csv);
  } catch(e){ console.error(e); res.status(500).json({ error: "خطای سرور" }); }
});

/* ===== پاک‌سازی خودکار ===== */
async function cleanupOldData(){
  try {
    const today = getTodayTehran();
    const weekStart = getWeekStart(today);
    const attDel = await db.query("DELETE FROM attendance WHERE date < $1", [weekStart]);
    console.log(`پاک‌سازی attendance قدیمی: ${attDel.rowCount} رکورد حذف شد.`);

    const reqDel = await db.query("DELETE FROM requests WHERE created_at < NOW() - INTERVAL '24 hours'");
    console.log(`پاک‌سازی requests قدیمی: ${reqDel.rowCount} رکورد حذف شد.`);
  } catch(e){ console.error("cleanup error", e); }
}

/* اجرای پاک‌سازی هر شب ساعت ۰۰:۰۰ (به وقت سرور) */
function scheduleCleanup(){
  const now = new Date();
  const next = new Date();
  next.setHours(24, 0, 0, 0);
  const ms = next - now;
  setTimeout(() => {
    cleanupOldData();
    setInterval(cleanupOldData, 24 * 60 * 60 * 1000);
  }, ms);
}
scheduleCleanup();
cleanupOldData(); // اجرای اولیه

/* ===== Signaling ===== */
io.on("connection", (socket) => {
  socket.on("join", (role) => { socket.join(role === "manager" ? "managers" : "students"); });
  socket.on("signal", (payload) => {
    if(payload.to === "manager"){ io.to("managers").emit("signal", payload); }
    else { io.to("students").emit("signal", payload); }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => { console.log("Study Monitor server running on http://localhost:" + PORT); });