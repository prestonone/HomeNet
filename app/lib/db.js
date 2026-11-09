const Database = require("better-sqlite3");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const DEFAULT_SETTINGS = {
  network_name: "HomeNet",
  tagline: "Sign in to get online.",
  terms: "",
  accent: "ember",
};

function addColumn(db, table, column, definition) {
  const exists = db.pragma(`table_info(${table})`).some((c) => c.name === column);
  if (!exists) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  return !exists;
}

function openDatabase(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");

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
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS web_sessions (
      sid TEXT PRIMARY KEY,
      sess TEXT NOT NULL,
      expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS vouchers (
      id TEXT PRIMARY KEY,
      code TEXT UNIQUE NOT NULL,
      minutes INTEGER NOT NULL,
      max_devices INTEGER NOT NULL DEFAULT 1,
      note TEXT,
      guest_user_id TEXT,
      redeemed_at TEXT,
      expires_at TEXT,
      revoked INTEGER DEFAULT 0,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
  `);

  addColumn(db, "users", "session_limit_minutes", "INTEGER DEFAULT 0");
  addColumn(db, "users", "is_guest", "INTEGER DEFAULT 0");
  const addedFlag = addColumn(db, "users", "must_change_password", "INTEGER DEFAULT 0");
  addColumn(db, "devices", "session_limit_minutes", "INTEGER DEFAULT 0");
  addColumn(db, "devices", "kind", "TEXT DEFAULT 'laptop'");
  addColumn(db, "sessions", "expires_at", "DATETIME");
  addColumn(db, "sessions", "mac_address", "TEXT");
  const addedDevice = addColumn(db, "sessions", "device_id", "TEXT");

  // Sessions from the old schema can't be tied to a device. Close them once
  // so they never hold a firewall opening nobody can see or manage.
  if (addedDevice) {
    db.exec("UPDATE sessions SET ended_at = CURRENT_TIMESTAMP WHERE ended_at IS NULL");
  }

  // Earlier versions seeded admin/admin123. Force anyone still on it to choose a real password.
  if (addedFlag) {
    const admins = db.prepare("SELECT id, password FROM users WHERE is_admin = 1").all();
    const flag = db.prepare("UPDATE users SET must_change_password = 1 WHERE id = ?");
    for (const admin of admins) {
      if (bcrypt.compareSync("admin123", admin.password)) flag.run(admin.id);
    }
  }

  const getSetting = db.prepare("SELECT value FROM settings WHERE key = ?");
  const putSetting = db.prepare(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  );
  const settings = {
    get(key) {
      const row = getSetting.get(key);
      return row ? row.value : DEFAULT_SETTINGS[key];
    },
    set(key, value) {
      putSetting.run(key, value);
    },
    public() {
      return Object.fromEntries(Object.keys(DEFAULT_SETTINGS).map((k) => [k, this.get(k)]));
    },
    // Survives restarts without asking the owner to generate anything.
    sessionSecret() {
      const fromEnv = process.env.SESSION_SECRET;
      if (fromEnv && fromEnv.length >= 24 && !fromEnv.startsWith("your-secret")) return fromEnv;
      let stored = getSetting.get("session_secret");
      if (!stored) {
        stored = { value: crypto.randomBytes(48).toString("hex") };
        putSetting.run("session_secret", stored.value);
      }
      return stored.value;
    },
  };

  return { db, settings };
}

module.exports = { openDatabase };
