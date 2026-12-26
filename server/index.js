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
app.use(express.json());
app.use(express.static(path.join(__dirname, "..", "public")));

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
    if(parseInt(countResult.rows[0].count) > 0){
      return res.status(400).json({ error: "این کلاس دانش‌آموز دارد و قابل حذف نیست." });
    }
    await db.query("DELETE FROM classes WHERE id = $1", [req.params.id]);
    res.json({ ok: true });
  } catch(e){
    res.status(500).json({ error: "خطای سرور" });
  }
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
  } catch(e){
    res.status(500).json({ error: "خطای سرور" });
  }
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
    const result = await db.query(
      "INSERT INTO requests (student_id, type) VALUES ($1, $2) RETURNING *",
      [student_id, type]
    );
    io.emit("request:new", result.rows[0]);
    res.json(result.rows[0]);
  } catch(e){
    res.status(500).json({ error: "خطای سرور" });
  }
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
  } catch(e){
    res.status(500).json({ error: "خطای سرور" });
  }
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
  } catch(e){
    res.status(500).json({ error: "خطای سرور" });
  }
});

/* ===== Signaling با Socket.IO ===== */
io.on("connection", (socket) => {
  socket.on("join", (role) => {
    socket.join(role === "manager" ? "managers" : "students");
  });
  socket.on("signal", (payload) => {
    if(payload.to === "manager"){
      io.to("managers").emit("signal", payload);
    } else {
      io.to("students").emit("signal", payload);
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log("Study Monitor server running on http://localhost:" + PORT);
});