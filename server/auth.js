const jwt = require("jsonwebtoken");
require("dotenv").config();

const JWT_SECRET = process.env.JWT_SECRET || "dev-secret-change-me";

function signToken(payload){
  return jwt.sign(payload, JWT_SECRET, { expiresIn: "7d" });
}

function authMiddleware(req, res, next){
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : null;
  if(!token) return res.status(401).json({ error: "توکن ارسال نشده است." });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch(e){
    return res.status(401).json({ error: "توکن نامعتبر است." });
  }
}

function requireManager(req, res, next){
  if(!req.user || req.user.role !== "manager"){
    return res.status(403).json({ error: "دسترسی فقط برای مدیر مجاز است." });
  }
  next();
}

function requireStudent(req, res, next){
  if(!req.user || req.user.role !== "student"){
    return res.status(403).json({ error: "دسترسی فقط برای دانش‌آموز مجاز است." });
  }
  next();
}

module.exports = { signToken, authMiddleware, requireManager, requireStudent };