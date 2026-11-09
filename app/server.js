const express = require("express");
const session = require("express-session");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");
const { v4: uuidv4 } = require("uuid");
const path = require("path");

const { openDatabase } = require("./lib/db");
const { SqliteStore } = require("./lib/session-store");
const gateway = require("./lib/gateway");

const PORT = Number(process.env.PORT) || 3000;
const DB_PATH = process.env.DB_PATH || "./database/portal.db";
const PORTAL_URL = process.env.PORTAL_URL ? new URL(process.env.PORTAL_URL) : null;
const VIEWS = path.join(__dirname, "views");
const ACCENTS = ["ember", "tide", "fern", "rose"];
const THIRTY_DAYS = 30 * 24 * 60 * 60 * 1000;

const { db, settings } = openDatabase(DB_PATH);
const store = new SqliteStore(db);
const app = express();

app.disable("x-powered-by");
app.set("trust proxy", Number(process.env.TRUST_PROXY) || false);

// ─── Small helpers ───────────────────────────────────────────
const page = (name) => path.join(VIEWS, `${name}.html`);
const nowIso = () => new Date().toISOString();
const clientIp = (req) => String(req.ip || "").replace(/^::ffff:/, "");
const fail = (res, status, error, extra = {}) => res.status(status).json({ error, ...extra });
const hasAdmin = () => !!db.prepare("SELECT 1 FROM users WHERE is_admin = 1").get();
const wantsHtml = (req) => !req.path.startsWith("/api/");

function intInRange(value, min, max) {
  const n = Number(value);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
}

const validUsername = (u) => typeof u === "string" && /^[\w.-]{2,32}$/.test(u);
const validPassword = (p) => typeof p === "string" && p.length >= 8 && p.length <= 200;
const PASSWORD_RULE = "Passwords need at least 8 characters.";

function describeDevice(ua = "") {
  const browser = /Edg\//.test(ua) ? "Edge"
    : /Firefox\//.test(ua) ? "Firefox"
    : /Chrome\//.test(ua) ? "Chrome"
    : /Safari\//.test(ua) ? "Safari"
    : "";
  const os = [
    [/iPhone/, "iPhone", "phone"],
    [/iPad/, "iPad", "tablet"],
    [/Android.*Mobile/, "Android phone", "phone"],
    [/Android/, "Android tablet", "tablet"],
    [/Macintosh/, "Mac", "laptop"],
    [/Windows/, "Windows PC", "laptop"],
    [/CrOS/, "Chromebook", "laptop"],
    [/Linux/, "Linux computer", "laptop"],
  ].find(([pattern]) => pattern.test(ua));
  const label = os ? os[1] : "Device";
  return { name: browser ? `${label} · ${browser}` : label, kind: os ? os[2] : "laptop" };
}

// ─── Session state ───────────────────────────────────────────
const ACTIVE = "ended_at IS NULL AND (expires_at IS NULL OR expires_at > ?)";

const endSessionsFor = (userId) => {
  db.prepare("UPDATE sessions SET ended_at = CURRENT_TIMESTAMP WHERE user_id = ? AND ended_at IS NULL").run(userId);
  syncGateway();
};

const endSession = (id) => {
  db.prepare("UPDATE sessions SET ended_at = CURRENT_TIMESTAMP WHERE id = ? AND ended_at IS NULL").run(id);
  syncGateway();
};

function syncGateway() {
  const rows = db.prepare(`SELECT DISTINCT ip_address FROM sessions WHERE ${ACTIVE}`).all(nowIso());
  gateway.sync(rows.map((r) => r.ip_address));
}

const activeSessionForIp = (ip) =>
  db.prepare(`SELECT * FROM sessions WHERE ip_address = ? AND ${ACTIVE} ORDER BY started_at DESC`).get(ip, nowIso());

function sweep() {
  const now = nowIso();
  db.prepare("UPDATE sessions SET ended_at = CURRENT_TIMESTAMP WHERE ended_at IS NULL AND expires_at <= ?").run(now);

  // DHCP can hand a signed-in device's address to someone else. If the hardware
  // address behind an IP changed, the old session must not carry over.
  const withMac = db.prepare(`SELECT id, ip_address, mac_address FROM sessions WHERE mac_address IS NOT NULL AND ${ACTIVE}`).all(now);
  for (const s of withMac) {
    const current = gateway.macFor(s.ip_address);
    if (current && current !== s.mac_address) endSession(s.id);
  }
  store.sweep();
  syncGateway();
}

// ─── Login throttling ────────────────────────────────────────
const attempts = new Map();
const WINDOW = 10 * 60 * 1000;
const MAX_FAILURES = 8;

function throttled(ip) {
  const entry = attempts.get(ip);
  if (!entry) return false;
  if (Date.now() - entry.first > WINDOW) {
    attempts.delete(ip);
    return false;
  }
  return entry.count >= MAX_FAILURES;
}

function recordFailure(ip) {
  const entry = attempts.get(ip);
  if (entry) entry.count += 1;
  else attempts.set(ip, { first: Date.now(), count: 1 });
}

const TOO_MANY = "Too many attempts. Please wait 10 minutes and try again.";
// Comparing against this keeps response time the same for unknown usernames.
const DUMMY_HASH = bcrypt.hashSync(crypto.randomBytes(16).toString("hex"), 10);

// Starts a portal session for this device, or returns an error message.
function connectDevice(req, user, expiresAt) {
  const ip = clientIp(req);
  const mac = gateway.macFor(ip);
  const ua = req.headers["user-agent"] || "";

  let device = mac
    ? db.prepare("SELECT * FROM devices WHERE user_id = ? AND mac_address = ?").get(user.id, mac)
    : null;
  if (!device) {
    device = db.prepare("SELECT * FROM devices WHERE user_id = ? AND ip_address = ?").get(user.id, ip);
  }

  if (device) {
    db.prepare("UPDATE devices SET ip_address = ?, mac_address = COALESCE(?, mac_address), last_seen = CURRENT_TIMESTAMP WHERE id = ?")
      .run(ip, mac, device.id);
  } else {
    const { count } = db.prepare("SELECT COUNT(*) AS count FROM devices WHERE user_id = ?").get(user.id);
    if (!user.is_admin && count >= user.max_devices) {
      return { error: `This account is on its limit of ${user.max_devices} device${user.max_devices === 1 ? "" : "s"}. Remove one from another device, or ask the network owner.`, status: 403 };
    }
    const info = describeDevice(ua);
    device = { id: uuidv4() };
    db.prepare("INSERT INTO devices (id, user_id, ip_address, mac_address, device_name, kind) VALUES (?, ?, ?, ?, ?, ?)")
      .run(device.id, user.id, ip, mac, info.name, info.kind);
  }

  db.prepare("UPDATE sessions SET ended_at = CURRENT_TIMESTAMP WHERE device_id = ? AND ended_at IS NULL").run(device.id);
  const sessionId = uuidv4();
  db.prepare("INSERT INTO sessions (id, user_id, ip_address, mac_address, device_id, expires_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(sessionId, user.id, ip, mac, device.id, expiresAt);
  syncGateway();
  return { sessionId };
}

// Issues a fresh cookie on login so a pre-login session id can't be reused.
function signIn(req, res, user, expiresAt, respond) {
  const result = connectDevice(req, user, expiresAt);
  if (result.error) return fail(res, result.status, result.error);
  req.session.regenerate((err) => {
    if (err) return fail(res, 500, "Something went wrong");
    req.session.userId = user.id;
    req.session.portalSessionId = result.sessionId;
    req.session.save(() => respond());
  });
}

// ─── Captive portal detection ────────────────────────────────
// Each OS fetches one of these. A redirect makes it open the sign-in sheet;
// the exact expected reply tells it the device is already online.
const APPLE_OK = "<HTML><HEAD><TITLE>Success</TITLE></HEAD><BODY>Success</BODY></HTML>";
const probes = {
  "/generate_204": (res) => res.status(204).end(),
  "/gen_204": (res) => res.status(204).end(),
  "/hotspot-detect.html": (res) => res.type("html").send(APPLE_OK),
  "/library/test/success.html": (res) => res.type("html").send(APPLE_OK),
  "/connecttest.txt": (res) => res.type("text").send("Microsoft Connect Test"),
  "/ncsi.txt": (res) => res.type("text").send("Microsoft NCSI"),
  "/success.txt": (res) => res.type("text").send("success\n"),
  "/canonical.html": (res) => res.type("html").send('<meta http-equiv="refresh" content="0;url=https://support.mozilla.org/kb/captive-portal"/>'),
};

const portalLink = (pathname = "/login") => (PORTAL_URL ? new URL(pathname, PORTAL_URL).href : pathname);

app.use((req, res, next) => {
  res.set("Cache-Control", "no-store");
  const probe = probes[req.path];
  if (probe && (req.method === "GET" || req.method === "HEAD")) {
    return activeSessionForIp(clientIp(req)) ? probe(res) : res.redirect(302, portalLink());
  }
  // On a real gateway, web requests for other sites land here too.
  if (PORTAL_URL && req.method === "GET" && req.headers.host !== PORTAL_URL.host && req.path !== "/healthz") {
    return res.redirect(302, portalLink());
  }
  next();
});

app.get("/healthz", (req, res) => res.json({ ok: true }));

// RFC 8908: lets modern phones ask directly whether they're captive.
app.get("/api/captive", (req, res) => {
  const active = activeSessionForIp(clientIp(req));
  const body = { captive: !active, "user-portal-url": portalLink() };
  if (active && active.expires_at) {
    body["seconds-remaining"] = Math.max(0, Math.floor((new Date(active.expires_at) - Date.now()) / 1000));
  }
  res.type("application/captive+json").send(JSON.stringify(body));
});

// ─── Middleware ──────────────────────────────────────────────
app.use((req, res, next) => {
  res.set({
    "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
  });
  next();
});

app.use("/fonts", express.static(path.join(__dirname, "public/fonts"), { maxAge: "365d", immutable: true, setHeaders: (res) => res.set("Cache-Control", "public, max-age=31536000, immutable") }));
app.use(express.static(path.join(__dirname, "public"), { index: false, setHeaders: (res) => res.set("Cache-Control", "no-cache") }));
app.use(express.json({ limit: "32kb" }));

app.use(session({
  name: "homenet.sid",
  secret: settings.sessionSecret(),
  store,
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: "lax", secure: process.env.COOKIE_SECURE === "true", maxAge: THIRTY_DAYS },
}));

// Reads the account and portal session fresh on every request, so blocking or
// disconnecting someone takes effect immediately rather than at cookie expiry.
app.use((req, res, next) => {
  if (!req.session.userId) return next();
  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(req.session.userId);
  const portal = db.prepare("SELECT * FROM sessions WHERE id = ?").get(req.session.portalSessionId || "");
  let reason = null;
  if (!user || user.is_blocked) reason = "blocked";
  else if (!portal || portal.ended_at) reason = "ended";
  else if (portal.expires_at && portal.expires_at <= nowIso()) reason = "expired";

  if (reason) {
    if (portal && !portal.ended_at) endSession(portal.id);
    req.authReason = reason;
    delete req.session.userId;
    delete req.session.portalSessionId;
    return next();
  }

  const ip = clientIp(req);
  if (portal.ip_address !== ip) {
    db.prepare("UPDATE sessions SET ip_address = ? WHERE id = ?").run(ip, portal.id);
    db.prepare("UPDATE devices SET ip_address = ? WHERE id = ?").run(ip, portal.device_id);
    portal.ip_address = ip;
    syncGateway();
  }
  req.user = user;
  req.portal = portal;
  next();
});

// Send people to whichever step they have to finish first.
app.use((req, res, next) => {
  const open = ["/setup", "/api/setup", "/api/portal"];
  if (!hasAdmin() && !open.includes(req.path)) {
    return wantsHtml(req) ? res.redirect("/setup") : fail(res, 409, "Setup required");
  }
  if (req.user && req.user.must_change_password && ![...open, "/api/me/password", "/api/logout"].includes(req.path)) {
    return wantsHtml(req) ? res.redirect("/setup") : fail(res, 403, "Choose a new password first");
  }
  next();
});

const requireUser = (req, res, next) => {
  if (req.user) return next();
  if (wantsHtml(req)) return res.redirect(req.authReason ? `/login?reason=${req.authReason}` : "/login");
  fail(res, 401, "Please sign in", { reason: req.authReason });
};

const requireAdmin = (req, res, next) => {
  if (!req.user) return fail(res, 401, "Please sign in");
  if (!req.user.is_admin) return fail(res, 403, "Admin access required");
  next();
};

// ─── Pages ───────────────────────────────────────────────────
app.get("/", (req, res) => res.redirect(req.user ? "/dashboard" : "/login"));
app.get("/login", (req, res) => (req.user ? res.redirect("/dashboard") : res.sendFile(page("login"))));
app.get("/dashboard", requireUser, (req, res) => res.sendFile(page("dashboard")));
app.get("/admin", requireUser, (req, res) => (req.user.is_admin ? res.sendFile(page("admin")) : res.redirect("/dashboard")));
app.get("/setup", (req, res) => {
  if (hasAdmin() && !(req.user && req.user.must_change_password)) return res.redirect("/");
  res.sendFile(page("setup"));
});

// ─── Public API ──────────────────────────────────────────────
app.get("/api/portal", (req, res) => {
  const setup = !hasAdmin() ? "create" : req.user && req.user.must_change_password ? "change" : null;
  res.json({ ...settings.public(), setup });
});

app.post("/api/setup", async (req, res) => {
  if (hasAdmin()) return fail(res, 409, "This portal is already set up");
  const { username, password } = req.body;
  if (!validUsername(username)) return fail(res, 400, "Usernames are 2–32 letters, numbers, dots or dashes.");
  if (!validPassword(password)) return fail(res, 400, PASSWORD_RULE);
  const id = uuidv4();
  const hash = await bcrypt.hash(password, 10);
  // Re-checked after the hash so two simultaneous requests can't both claim it.
  if (hasAdmin()) return fail(res, 409, "This portal is already set up");
  db.prepare("INSERT INTO users (id, username, password, is_admin) VALUES (?, ?, ?, 1)").run(id, username, hash);
  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(id);
  signIn(req, res, user, null, () => res.json({ success: true }));
});

app.post("/api/login", async (req, res) => {
  const ip = clientIp(req);
  if (throttled(ip)) return fail(res, 429, TOO_MANY);

  const { username, password } = req.body;
  if (typeof username !== "string" || typeof password !== "string" || !username || !password) {
    return fail(res, 400, "Enter your username and password.");
  }

  const user = db.prepare("SELECT * FROM users WHERE username = ? AND is_guest = 0").get(username);
  const matches = await bcrypt.compare(password, user ? user.password : DUMMY_HASH);
  if (!user || !matches) {
    recordFailure(ip);
    return fail(res, 401, "That username or password isn't right.");
  }
  if (user.is_blocked) return fail(res, 403, "This account is blocked. Please talk to the network owner.");

  attempts.delete(ip);
  const expiresAt = user.session_limit_minutes > 0
    ? new Date(Date.now() + user.session_limit_minutes * 60000).toISOString()
    : null;
  signIn(req, res, user, expiresAt, () =>
    res.json({ success: true, isAdmin: user.is_admin === 1, mustChangePassword: user.must_change_password === 1 })
  );
});

const normalizeCode = (raw) => {
  const c = String(raw || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  return c.length === 8 ? `${c.slice(0, 4)}-${c.slice(4)}` : null;
};

app.post("/api/voucher", (req, res) => {
  const ip = clientIp(req);
  if (throttled(ip)) return fail(res, 429, TOO_MANY);

  const code = normalizeCode(req.body.code);
  const voucher = code && db.prepare("SELECT * FROM vouchers WHERE code = ?").get(code);
  if (!voucher || voucher.revoked) {
    recordFailure(ip);
    return fail(res, 401, "That code isn't valid. Check it and try again.");
  }
  if (voucher.expires_at && voucher.expires_at <= nowIso()) return fail(res, 403, "This code has already expired.");

  attempts.delete(ip);
  const redeem = db.transaction(() => {
    if (voucher.guest_user_id) return db.prepare("SELECT * FROM users WHERE id = ?").get(voucher.guest_user_id);
    const id = uuidv4();
    const expires = new Date(Date.now() + voucher.minutes * 60000).toISOString();
    db.prepare("INSERT INTO users (id, username, password, is_guest, max_devices) VALUES (?, ?, ?, 1, ?)")
      .run(id, `guest-${code}`, bcrypt.hashSync(crypto.randomBytes(24).toString("hex"), 4), voucher.max_devices);
    db.prepare("UPDATE vouchers SET guest_user_id = ?, redeemed_at = ?, expires_at = ? WHERE id = ?").run(id, nowIso(), expires, voucher.id);
    voucher.expires_at = expires;
    return db.prepare("SELECT * FROM users WHERE id = ?").get(id);
  });
  signIn(req, res, redeem(), voucher.expires_at, () => res.json({ success: true }));
});

app.post("/api/logout", requireUser, (req, res) => {
  endSession(req.portal.id);
  req.session.destroy(() => res.json({ success: true }));
});

// ─── Signed-in API ───────────────────────────────────────────
app.get("/api/me", requireUser, (req, res) => {
  const { id, username, is_admin, is_guest, max_devices, session_limit_minutes, created_at } = req.user;
  const devices = db.prepare(`
    SELECT d.id, d.device_name, d.kind, d.ip_address, d.last_seen,
           EXISTS (SELECT 1 FROM sessions s WHERE s.device_id = d.id AND s.ended_at IS NULL AND (s.expires_at IS NULL OR s.expires_at > ?)) AS online
    FROM devices d WHERE d.user_id = ? ORDER BY d.last_seen DESC
  `).all(nowIso(), id).map((d) => ({ ...d, online: !!d.online, current: d.id === req.portal.device_id }));

  res.json({
    user: { id, username, is_admin, is_guest, max_devices, session_limit_minutes, created_at },
    session: { started_at: req.portal.started_at, expires_at: req.portal.expires_at },
    devices,
  });
});

const ownDevice = (req) => db.prepare("SELECT * FROM devices WHERE id = ? AND user_id = ?").get(req.params.id, req.user.id);

app.patch("/api/me/devices/:id", requireUser, (req, res) => {
  const device = ownDevice(req);
  if (!device) return fail(res, 404, "Device not found");
  const name = String(req.body.name || "").trim().slice(0, 40);
  if (!name) return fail(res, 400, "Give this device a name.");
  db.prepare("UPDATE devices SET device_name = ? WHERE id = ?").run(name, device.id);
  res.json({ success: true });
});

app.delete("/api/me/devices/:id", requireUser, (req, res) => {
  const device = ownDevice(req);
  if (!device) return fail(res, 404, "Device not found");
  if (device.id === req.portal.device_id) return fail(res, 400, "You're using this device. Sign out instead.");
  removeDevice(device.id);
  res.json({ success: true });
});

function removeDevice(id) {
  db.prepare("UPDATE sessions SET ended_at = CURRENT_TIMESTAMP WHERE device_id = ? AND ended_at IS NULL").run(id);
  db.prepare("DELETE FROM devices WHERE id = ?").run(id);
  syncGateway();
}

app.post("/api/me/password", requireUser, async (req, res) => {
  if (req.user.is_guest) return fail(res, 400, "Guest passes don't have a password.");
  const ip = clientIp(req);
  if (throttled(ip)) return fail(res, 429, TOO_MANY);
  const { current, next: newPassword } = req.body;
  if (!validPassword(newPassword)) return fail(res, 400, PASSWORD_RULE);
  if (typeof current !== "string" || !(await bcrypt.compare(current, req.user.password))) {
    recordFailure(ip);
    return fail(res, 401, "Your current password isn't right.");
  }
  if (newPassword === current) return fail(res, 400, "Choose a password different from the current one.");
  db.prepare("UPDATE users SET password = ?, must_change_password = 0 WHERE id = ?").run(await bcrypt.hash(newPassword, 10), req.user.id);
  res.json({ success: true, isAdmin: req.user.is_admin === 1 });
});

// ─── Admin API ───────────────────────────────────────────────
app.use("/api/admin", requireAdmin);

app.get("/api/admin/stats", (req, res) => {
  const now = nowIso();
  const count = (sql, ...args) => db.prepare(sql).get(...args).c;
  const online = db.prepare(`
    SELECT s.id, s.ip_address, s.started_at, s.expires_at, u.username, u.is_guest, d.device_name, d.kind
    FROM sessions s JOIN users u ON u.id = s.user_id LEFT JOIN devices d ON d.id = s.device_id
    WHERE s.ended_at IS NULL AND (s.expires_at IS NULL OR s.expires_at > ?)
    ORDER BY s.started_at DESC
  `).all(now);

  const counts = Object.fromEntries(
    db.prepare("SELECT date(started_at) AS day, COUNT(*) AS c FROM sessions WHERE started_at >= date('now','-13 days') GROUP BY day").all().map((r) => [r.day, r.c])
  );
  const signins = Array.from({ length: 14 }, (_, i) => {
    const day = new Date(Date.now() - (13 - i) * 86400000).toISOString().slice(0, 10);
    return { day, count: counts[day] || 0 };
  });

  res.json({
    stats: {
      people: count("SELECT COUNT(*) c FROM users WHERE is_guest = 0"),
      online: online.length,
      devices: count("SELECT COUNT(*) c FROM devices"),
      blocked: count("SELECT COUNT(*) c FROM users WHERE is_blocked = 1 AND is_guest = 0"),
      passes: count("SELECT COUNT(*) c FROM vouchers WHERE revoked = 0 AND (expires_at IS NULL OR expires_at > ?)", now),
    },
    gateway: gateway.MODE,
    online,
    signins,
  });
});

app.delete("/api/admin/sessions/:id", (req, res) => {
  endSession(req.params.id);
  res.json({ success: true });
});

app.get("/api/admin/users", (req, res) => {
  const users = db.prepare(`
    SELECT u.id, u.username, u.is_admin, u.is_blocked, u.max_devices, u.session_limit_minutes, u.created_at,
           COUNT(DISTINCT d.id) AS device_count, MAX(d.last_seen) AS last_seen,
           (SELECT COUNT(*) FROM sessions s WHERE s.user_id = u.id AND s.ended_at IS NULL AND (s.expires_at IS NULL OR s.expires_at > ?)) AS online
    FROM users u LEFT JOIN devices d ON u.id = d.user_id
    WHERE u.is_guest = 0
    GROUP BY u.id ORDER BY u.is_admin DESC, u.username COLLATE NOCASE
  `).all(nowIso());
  res.json({ users, me: req.user.id });
});

function readLimits(body) {
  const max_devices = intInRange(body.max_devices, 1, 50);
  const session_limit_minutes = intInRange(body.session_limit_minutes, 0, 525600);
  return { max_devices, session_limit_minutes };
}

app.post("/api/admin/users", async (req, res) => {
  const { username, password, is_admin } = req.body;
  const limits = readLimits({ max_devices: req.body.max_devices ?? 3, session_limit_minutes: req.body.session_limit_minutes ?? 0 });
  if (!validUsername(username)) return fail(res, 400, "Usernames are 2–32 letters, numbers, dots or dashes.");
  if (!validPassword(password)) return fail(res, 400, PASSWORD_RULE);
  if (limits.max_devices === null || limits.session_limit_minutes === null) return fail(res, 400, "Check the device and time limits.");
  if (db.prepare("SELECT 1 FROM users WHERE username = ?").get(username)) return fail(res, 400, "That username is taken.");
  db.prepare("INSERT INTO users (id, username, password, is_admin, max_devices, session_limit_minutes) VALUES (?, ?, ?, ?, ?, ?)")
    .run(uuidv4(), username, await bcrypt.hash(password, 10), is_admin ? 1 : 0, limits.max_devices, limits.session_limit_minutes);
  res.json({ success: true });
});

app.patch("/api/admin/users/:id/block", (req, res) => {
  if (req.params.id === req.user.id) return fail(res, 400, "You can't block yourself.");
  db.prepare("UPDATE users SET is_blocked = ? WHERE id = ?").run(req.body.blocked ? 1 : 0, req.params.id);
  if (req.body.blocked) endSessionsFor(req.params.id);
  res.json({ success: true });
});

app.patch("/api/admin/users/:id", async (req, res) => {
  const { id } = req.params;
  const { password } = req.body;
  if (!db.prepare("SELECT 1 FROM users WHERE id = ?").get(id)) return fail(res, 404, "User not found");
  const limits = readLimits(req.body);
  if (limits.max_devices === null || limits.session_limit_minutes === null) return fail(res, 400, "Check the device and time limits.");
  if (password) {
    if (!validPassword(password)) return fail(res, 400, PASSWORD_RULE);
    db.prepare("UPDATE users SET password = ? WHERE id = ?").run(await bcrypt.hash(password, 10), id);
  }
  db.prepare("UPDATE users SET max_devices = ?, session_limit_minutes = ? WHERE id = ?").run(limits.max_devices, limits.session_limit_minutes, id);
  res.json({ success: true });
});

function deleteUser(id) {
  db.prepare("DELETE FROM devices WHERE user_id = ?").run(id);
  db.prepare("DELETE FROM sessions WHERE user_id = ?").run(id);
  db.prepare("DELETE FROM usage_logs WHERE user_id = ?").run(id);
  db.prepare("DELETE FROM users WHERE id = ?").run(id);
  syncGateway();
}

app.delete("/api/admin/users/:id", (req, res) => {
  if (req.params.id === req.user.id) return fail(res, 400, "You can't delete yourself.");
  deleteUser(req.params.id);
  res.json({ success: true });
});

app.get("/api/admin/devices", (req, res) => {
  const devices = db.prepare(`
    SELECT d.id, d.ip_address, d.mac_address, d.device_name, d.kind, d.last_seen, u.username, u.is_guest
    FROM devices d JOIN users u ON d.user_id = u.id ORDER BY d.last_seen DESC
  `).all();
  res.json({ devices });
});

app.delete("/api/admin/devices/:id", (req, res) => {
  removeDevice(req.params.id);
  res.json({ success: true });
});

const VOUCHER_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const newCode = () => {
  const pick = (n) => Array.from({ length: n }, () => VOUCHER_ALPHABET[crypto.randomInt(VOUCHER_ALPHABET.length)]).join("");
  return `${pick(4)}-${pick(4)}`;
};

app.get("/api/admin/vouchers", (req, res) => {
  const vouchers = db.prepare("SELECT id, code, minutes, max_devices, note, redeemed_at, expires_at, revoked, created_at FROM vouchers ORDER BY created_at DESC, code").all();
  res.json({ vouchers });
});

app.post("/api/admin/vouchers", (req, res) => {
  const minutes = intInRange(req.body.minutes, 5, 525600);
  const max_devices = intInRange(req.body.max_devices ?? 1, 1, 20);
  const quantity = intInRange(req.body.quantity ?? 1, 1, 50);
  if (minutes === null || max_devices === null || quantity === null) return fail(res, 400, "Check the duration, devices and quantity.");
  const note = String(req.body.note || "").trim().slice(0, 60);
  const insert = db.prepare("INSERT INTO vouchers (id, code, minutes, max_devices, note) VALUES (?, ?, ?, ?, ?)");
  db.transaction(() => {
    for (let i = 0; i < quantity; i++) insert.run(uuidv4(), newCode(), minutes, max_devices, note);
  })();
  res.json({ success: true });
});

app.delete("/api/admin/vouchers/:id", (req, res) => {
  const voucher = db.prepare("SELECT * FROM vouchers WHERE id = ?").get(req.params.id);
  if (!voucher) return fail(res, 404, "Pass not found");
  if (voucher.guest_user_id) deleteUser(voucher.guest_user_id);
  db.prepare("DELETE FROM vouchers WHERE id = ?").run(voucher.id);
  res.json({ success: true });
});

app.put("/api/admin/settings", (req, res) => {
  const network_name = String(req.body.network_name || "").trim().slice(0, 40);
  const tagline = String(req.body.tagline || "").trim().slice(0, 120);
  const terms = String(req.body.terms || "").trim().slice(0, 2000);
  if (!network_name) return fail(res, 400, "Your network needs a name.");
  if (!ACCENTS.includes(req.body.accent)) return fail(res, 400, "Pick one of the colors.");
  settings.set("network_name", network_name);
  settings.set("tagline", tagline);
  settings.set("terms", terms);
  settings.set("accent", req.body.accent);
  res.json({ success: true });
});

// ─── Fallbacks ───────────────────────────────────────────────
app.use((req, res) => {
  if (wantsHtml(req) && req.accepts("html")) return res.status(404).sendFile(page("not-found"));
  fail(res, 404, "Not found");
});

app.use((err, req, res, next) => {
  if (err.type === "entity.parse.failed" || err.type === "entity.too.large") return fail(res, 400, "That request wasn't valid.");
  console.error("Server error:", err);
  fail(res, 500, "Something went wrong");
});

syncGateway();
setInterval(sweep, 20000).unref();

app.listen(PORT, () => {
  console.log(`HomeNet portal listening on :${PORT} (gateway: ${gateway.MODE})`);
});
