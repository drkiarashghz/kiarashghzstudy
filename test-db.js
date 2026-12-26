require("dotenv").config();
const db = require("./server/db");
db.query("SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'")
  .then(r => {
    console.log("جدول‌ها:");
    r.rows.forEach(row => console.log(" -", row.table_name));
    process.exit(0);
  })
  .catch(e => {
    console.error("خطا:", e.message);
    process.exit(1);
  });