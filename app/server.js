const express = require("express");
const session = require("express-session");
const bcrypt = require("bcryptjs");
const { v4: uuidv4 } = require("uuid");
const Database = require("better-sqlite3");
const path = require("path");
const fs = require("fs");

// ─── App Setup ───────────────────────────────────────────────
const app = express();
const PORT = process.env.PORT || 3000;
const DB_PATH = process.env.DB_PATH || "./database/portal.db";

// ─── Middleware ───────────────────────────────────────────────
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, "public")));

app.use(
  session({
    secret: process.env.SESSION_SECRET || "devSecret123",
    resave: false,
    saveUninitialized: false,
    cookie: {
      secure: false,
      maxAge: 24 * 60 * 60 * 1000,
    },
  })
);

// ─── Database Setup ───────────────────────────────────────────
const dbDir = path.dirname(DB_PATH);
if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true });
}

const db = new Database(DB_PATH);
db.pragma("journal_mode = WAL");

// ─── Create Tables ────────────────────────────────────────────
db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    username TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL,
    is_admin INTEGER DEFAULT 0,
    is_blocked INTEGER DEFAULT 0,
    max_devices INTEGER DEFAULT 3,
    session_limit_minutes INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );

  CREATE TABLE IF NOT EXISTS devices (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    mac_address TEXT,
    ip_address TEXT,
    device_name TEXT,
    session_limit_minutes INTEGER DEFAULT 0,
    last_seen DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    ip_address TEXT,
    expires_at DATETIME,
    started_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    ended_at DATETIME,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS usage_logs (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    ip_address TEXT,
    bytes_up INTEGER DEFAULT 0,
    bytes_down INTEGER DEFAULT 0,
    logged_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (user_id) REFERENCES users(id)
  );

  CREATE TABLE IF NOT EXISTS blocked_ips (
    id TEXT PRIMARY KEY,
    ip_address TEXT UNIQUE NOT NULL,
    reason TEXT,
    blocked_at DATETIME DEFAULT CURRENT_TIMESTAMP
  );
`);

// ─── Migrations ───────────────────────────────────────────────
const userCols = db.pragma("table_info(users)").map(c => c.name);
if (!userCols.includes("session_limit_minutes")) {
  db.exec("ALTER TABLE users ADD COLUMN session_limit_minutes INTEGER DEFAULT 0");
  console.log("✅ Migrated: added session_limit_minutes to users");
}

const deviceCols = db.pragma("table_info(devices)").map(c => c.name);
if (!deviceCols.includes("session_limit_minutes")) {
  db.exec("ALTER TABLE devices ADD COLUMN session_limit_minutes INTEGER DEFAULT 0");
  console.log("✅ Migrated: added session_limit_minutes to devices");
}

const sessionCols = db.pragma("table_info(sessions)").map(c => c.name);
if (!sessionCols.includes("expires_at")) {
  db.exec("ALTER TABLE sessions ADD COLUMN expires_at DATETIME");
  console.log("✅ Migrated: added expires_at to sessions");
}

// ─── Create default admin if none exists ─────────────────────
const adminExists = db
  .prepare("SELECT id FROM users WHERE is_admin = 1")
  .get();

if (!adminExists) {
  const hashedPassword = bcrypt.hashSync("admin123", 10);
  db.prepare(
    `INSERT INTO users (id, username, password, is_admin)
    VALUES (?, ?, ?, 1)`
  ).run(uuidv4(), "admin", hashedPassword);
  console.log("✅ Default admin created — username: admin, password: admin123");
}

console.log("✅ Database ready");

// ─── Helpers ─────────────────────────────────────────────────
const requireAuth = (req, res, next) => {
  if (!req.session.userId) {
    return res.redirect("/login");
  }
  if (req.session.expiresAt && new Date() > new Date(req.session.expiresAt)) {
    db.prepare(
      `UPDATE sessions SET ended_at = CURRENT_TIMESTAMP
      WHERE user_id = ? AND ended_at IS NULL`
    ).run(req.session.userId);
    req.session.destroy();
    return res.redirect("/login?reason=expired");
  }
  next();
};

const requireAdmin = (req, res, next) => {
  if (!req.session.userId || !req.session.isAdmin) {
    return res.status(403).json({ error: "Admin access required" });
  }
  next();
};

// ─── Pages ───────────────────────────────────────────────────
app.get("/", (req, res) => {
  if (req.session.userId) return res.redirect("/dashboard");
  res.redirect("/login");
});

app.get("/login", (req, res) => {
  if (req.session.userId) return res.redirect("/dashboard");
  res.sendFile(path.join(__dirname, "views", "login.html"));
});

app.get("/dashboard", requireAuth, (req, res) => {
  res.sendFile(path.join(__dirname, "views", "dashboard.html"));
});

app.get("/admin", (req, res) => {
  if (!req.session.userId) return res.redirect("/login?next=admin");
  if (!req.session.isAdmin) {
    return res.status(403).sendFile(path.join(__dirname, "views", "login.html"));
  }
  res.sendFile(path.join(__dirname, "views", "admin.html"));
});

console.log("✅ Auth routes ready");

// ─── Auth Routes ─────────────────────────────────────────────
app.post("/api/login", (req, res) => {
  const { username, password } = req.body;

  if (!username || !password) {
    return res.status(400).json({ error: "Username and password required" });
  }

  const user = db.prepare("SELECT * FROM users WHERE username = ?").get(username);

  if (!user) {
    return res.status(401).json({ error: "Invalid username or password" });
  }

  if (user.is_blocked) {
    return res.status(403).json({ error: "Your account has been blocked. Contact the administrator." });
  }

  const passwordMatch = bcrypt.compareSync(password, user.password);
  if (!passwordMatch) {
    return res.status(401).json({ error: "Invalid username or password" });
  }

  const clientIp =
    req.headers["x-real-ip"] ||
    req.headers["x-forwarded-for"] ||
    req.socket.remoteAddress;

  const existingDevice = db
    .prepare("SELECT * FROM devices WHERE user_id = ? AND ip_address = ?")
    .get(user.id, clientIp);

  if (!existingDevice) {
    const deviceCount = db
      .prepare("SELECT COUNT(*) as count FROM devices WHERE user_id = ?")
      .get(user.id);

    if (deviceCount.count >= user.max_devices) {
      return res.status(403).json({
        error: `Device limit reached. Maximum ${user.max_devices} devices allowed.`,
      });
    }

    db.prepare(
      `INSERT INTO devices (id, user_id, ip_address, last_seen)
      VALUES (?, ?, ?, CURRENT_TIMESTAMP)`
    ).run(uuidv4(), user.id, clientIp);
  } else {
    db.prepare(
      "UPDATE devices SET last_seen = CURRENT_TIMESTAMP WHERE id = ?"
    ).run(existingDevice.id);
  }

  const expiresAt = user.session_limit_minutes > 0
    ? new Date(Date.now() + user.session_limit_minutes * 60 * 1000).toISOString()
    : null;

  db.prepare(
    `INSERT INTO sessions (id, user_id, ip_address, expires_at)
    VALUES (?, ?, ?, ?)`
  ).run(uuidv4(), user.id, clientIp, expiresAt);

  req.session.userId = user.id;
  req.session.username = user.username;
  req.session.isAdmin = user.is_admin === 1;
  req.session.expiresAt = expiresAt;
  req.session.sessionLimitMinutes = user.session_limit_minutes;

  console.log(`✅ Login: ${user.username} from ${clientIp}`);

  res.json({
    success: true,
    isAdmin: user.is_admin === 1,
    username: user.username,
  });
});

app.post("/api/logout", requireAuth, (req, res) => {
  db.prepare(
    `UPDATE sessions SET ended_at = CURRENT_TIMESTAMP
    WHERE user_id = ? AND ended_at IS NULL`
  ).run(req.session.userId);
  console.log(`👋 Logout: ${req.session.username}`);
  req.session.destroy();
  res.json({ success: true });
});

app.get("/api/me", requireAuth, (req, res) => {
  const user = db
    .prepare("SELECT id, username, is_admin, max_devices, session_limit_minutes, created_at FROM users WHERE id = ?")
    .get(req.session.userId);

  const devices = db
    .prepare("SELECT * FROM devices WHERE user_id = ? ORDER BY last_seen DESC")
    .all(req.session.userId);

  res.json({ user, devices });
});

// ─── Admin Routes ─────────────────────────────────────────────
app.get("/api/admin/users", requireAdmin, (req, res) => {
  const users = db.prepare(`
    SELECT
      u.id, u.username, u.is_admin, u.is_blocked,
      u.max_devices, u.session_limit_minutes, u.created_at,
      COUNT(DISTINCT d.id) as device_count,
      MAX(d.last_seen) as last_seen
    FROM users u
    LEFT JOIN devices d ON u.id = d.user_id
    GROUP BY u.id
    ORDER BY u.created_at DESC
  `).all();
  res.json({ users });
});

app.post("/api/admin/users", requireAdmin, (req, res) => {
  const { username, password, max_devices, is_admin, session_limit_minutes } = req.body;

  if (!username || !password) {
    return res.status(400).json({ error: "Username and password required" });
  }

  const existing = db.prepare("SELECT id FROM users WHERE username = ?").get(username);
  if (existing) {
    return res.status(400).json({ error: "Username already exists" });
  }

  const hashedPassword = bcrypt.hashSync(password, 10);

  db.prepare(`
    INSERT INTO users (id, username, password, is_admin, max_devices, session_limit_minutes)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    uuidv4(),
    username,
    hashedPassword,
    is_admin ? 1 : 0,
    max_devices || 3,
    session_limit_minutes || 0
  );

  console.log(`✅ New user created: ${username}`);
  res.json({ success: true, message: `User ${username} created` });
});

app.patch("/api/admin/users/:id/block", requireAdmin, (req, res) => {
  const { id } = req.params;
  const { blocked } = req.body;

  if (id === req.session.userId) {
    return res.status(400).json({ error: "You cannot block yourself" });
  }

  db.prepare("UPDATE users SET is_blocked = ? WHERE id = ?").run(blocked ? 1 : 0, id);

  if (blocked) {
    db.prepare(
      `UPDATE sessions SET ended_at = CURRENT_TIMESTAMP
      WHERE user_id = ? AND ended_at IS NULL`
    ).run(id);
  }

  const action = blocked ? "blocked" : "unblocked";
  console.log(`🚫 User ${id} ${action} by admin`);
  res.json({ success: true, message: `User ${action}` });
});

app.delete("/api/admin/users/:id", requireAdmin, (req, res) => {
  const { id } = req.params;

  if (id === req.session.userId) {
    return res.status(400).json({ error: "You cannot delete yourself" });
  }

  db.prepare("DELETE FROM devices WHERE user_id = ?").run(id);
  db.prepare("DELETE FROM sessions WHERE user_id = ?").run(id);
  db.prepare("DELETE FROM usage_logs WHERE user_id = ?").run(id);
  db.prepare("DELETE FROM users WHERE id = ?").run(id);

  console.log(`🗑️  User ${id} deleted by admin`);
  res.json({ success: true, message: "User deleted" });
});

app.patch("/api/admin/users/:id", requireAdmin, (req, res) => {
  const { id } = req.params;
  const { password, max_devices, session_limit_minutes } = req.body;

  if (password) {
    const hashed = bcrypt.hashSync(password, 10);
    db.prepare("UPDATE users SET password = ? WHERE id = ?").run(hashed, id);
  }
  if (max_devices !== undefined) {
    db.prepare("UPDATE users SET max_devices = ? WHERE id = ?").run(max_devices, id);
  }
  if (session_limit_minutes !== undefined) {
    db.prepare("UPDATE users SET session_limit_minutes = ? WHERE id = ?").run(session_limit_minutes, id);
  }

  res.json({ success: true, message: "User updated" });
});

app.get("/api/admin/devices", requireAdmin, (req, res) => {
  const devices = db.prepare(`
    SELECT
      d.id, d.ip_address, d.mac_address,
      d.device_name, d.last_seen,
      u.username, u.is_blocked
    FROM devices d
    JOIN users u ON d.user_id = u.id
    ORDER BY d.last_seen DESC
  `).all();
  res.json({ devices });
});

app.delete("/api/admin/devices/:id", requireAdmin, (req, res) => {
  const { id } = req.params;
  db.prepare("DELETE FROM devices WHERE id = ?").run(id);
  console.log(`🚫 Device ${id} removed by admin`);
  res.json({ success: true, message: "Device removed" });
});

app.get("/api/admin/stats", requireAdmin, (req, res) => {
  const totalUsers = db
    .prepare("SELECT COUNT(*) as count FROM users WHERE is_admin = 0")
    .get();

  const activeUsers = db
    .prepare("SELECT COUNT(DISTINCT user_id) as count FROM sessions WHERE ended_at IS NULL")
    .get();

  const blockedUsers = db
    .prepare("SELECT COUNT(*) as count FROM users WHERE is_blocked = 1")
    .get();

  const totalDevices = db
    .prepare("SELECT COUNT(*) as count FROM devices")
    .get();

  const recentSessions = db.prepare(`
    SELECT s.id, s.ip_address, s.started_at, s.ended_at, u.username
    FROM sessions s
    JOIN users u ON s.user_id = u.id
    ORDER BY s.started_at DESC
    LIMIT 20
  `).all();

  const topUsers = db.prepare(`
    SELECT
      u.username,
      COUNT(DISTINCT d.id) as device_count,
      COUNT(DISTINCT s.id) as session_count,
      MAX(s.started_at) as last_active
    FROM users u
    LEFT JOIN devices d ON u.id = d.user_id
    LEFT JOIN sessions s ON u.id = s.user_id
    WHERE u.is_admin = 0
    GROUP BY u.id
    ORDER BY session_count DESC
    LIMIT 10
  `).all();

  res.json({
    stats: {
      totalUsers: totalUsers.count,
      activeUsers: activeUsers.count,
      blockedUsers: blockedUsers.count,
      totalDevices: totalDevices.count,
    },
    recentSessions,
    topUsers,
  });
});

// ─── User detail route for admin ─────────────────────────────
app.get("/api/admin/users/:id", requireAdmin, (req, res) => {
  const { id } = req.params;

  const user = db.prepare(`
    SELECT id, username, is_admin, is_blocked, max_devices,
          session_limit_minutes, created_at
    FROM users WHERE id = ?
  `).get(id);

  if (!user) return res.status(404).json({ error: "User not found" });

  const devices = db.prepare(`
    SELECT * FROM devices WHERE user_id = ? ORDER BY last_seen DESC
  `).all(id);

  const sessions = db.prepare(`
    SELECT * FROM sessions WHERE user_id = ? ORDER BY started_at DESC LIMIT 20
  `).all(id);

  res.json({ user, devices, sessions });
});

console.log("✅ Admin routes ready");

// ─── 404 Handler ─────────────────────────────────────────────
app.use((req, res) => {
  res.status(404).json({ error: "Route not found" });
});

// ─── Global Error Handler ─────────────────────────────────────
app.use((err, req, res, next) => {
  console.error("❌ Server error:", err.message);
  res.status(500).json({ error: "Something went wrong" });
});

// ─── Start Server ─────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`
  ┌──────────────────────────────────────────┐
  │       Captive Portal Running             │
  │                                          │
  │   App:    http://localhost:${PORT}       │
  │   Admin:  http://localhost:${PORT}/admin │
  │                                          │
  │   Environment: ${process.env.NODE_ENV}   │
  └──────────────────────────────────────────┘
  `);
});