const session = require("express-session");

// Keeps browser logins across restarts, in the same SQLite file as everything else.
class SqliteStore extends session.Store {
  constructor(db) {
    super();
    this.select = db.prepare("SELECT sess FROM web_sessions WHERE sid = ? AND expires > ?");
    this.upsert = db.prepare(`
      INSERT INTO web_sessions (sid, sess, expires) VALUES (?, ?, ?)
      ON CONFLICT(sid) DO UPDATE SET sess = excluded.sess, expires = excluded.expires
    `);
    this.remove = db.prepare("DELETE FROM web_sessions WHERE sid = ?");
    this.purge = db.prepare("DELETE FROM web_sessions WHERE expires <= ?");
  }

  get(sid, done) {
    try {
      const row = this.select.get(sid, Date.now());
      done(null, row ? JSON.parse(row.sess) : null);
    } catch (err) {
      done(err);
    }
  }

  set(sid, sess, done = () => {}) {
    try {
      const expires = sess.cookie.expires
        ? new Date(sess.cookie.expires).getTime()
        : Date.now() + 86400000;
      this.upsert.run(sid, JSON.stringify(sess), expires);
      done(null);
    } catch (err) {
      done(err);
    }
  }

  destroy(sid, done = () => {}) {
    try {
      this.remove.run(sid);
      done(null);
    } catch (err) {
      done(err);
    }
  }

  touch(sid, sess, done = () => {}) {
    this.set(sid, sess, done);
  }

  sweep() {
    this.purge.run(Date.now());
  }
}

module.exports = { SqliteStore };
