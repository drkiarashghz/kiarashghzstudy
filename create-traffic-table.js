require("dotenv").config();
const db = require("./server/db");
db.query(`
  CREATE TABLE IF NOT EXISTS traffic_stats (
    id SERIAL PRIMARY KEY,
    student_id INTEGER REFERENCES students(id) ON DELETE CASCADE,
    date TEXT NOT NULL,
    bytes_sent BIGINT DEFAULT 0,
    bytes_received BIGINT DEFAULT 0,
    updated_at TIMESTAMP DEFAULT NOW(),
    UNIQUE(student_id, date)
  )
`).then(() => {
  console.log("جدول traffic_stats ساخته شد.");
  process.exit(0);
}).catch(e => {
  console.error("خطا:", e.message);
  process.exit(1);
});