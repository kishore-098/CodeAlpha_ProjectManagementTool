const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const dataDir = path.join(__dirname, 'data');
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const db = new DatabaseSync(path.join(dataDir, 'pm.db'));
db.exec('PRAGMA foreign_keys = ON;');
db.exec('PRAGMA journal_mode = WAL;');

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, originalHex] = stored.split(':');
  const derived = crypto.scryptSync(password, salt, 64);
  const original = Buffer.from(originalHex, 'hex');
  if (derived.length !== original.length) return false;
  return crypto.timingSafeEqual(derived, original);
}

function initDatabase() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      role_title TEXT NOT NULL DEFAULT 'Team Member',
      avatar_color TEXT NOT NULL DEFAULT '#2563eb',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      color TEXT NOT NULL DEFAULT '#2563eb',
      owner_id INTEGER NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS project_members (
      project_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      role TEXT NOT NULL DEFAULT 'member',
      added_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (project_id, user_id),
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'in_progress', 'review', 'done')),
      priority TEXT NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high', 'urgent')),
      label TEXT NOT NULL DEFAULT 'Feature',
      assignee_id INTEGER,
      creator_id INTEGER NOT NULL,
      due_date TEXT,
      position INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
      FOREIGN KEY (assignee_id) REFERENCES users(id) ON DELETE SET NULL,
      FOREIGN KEY (creator_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      task_id INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      content TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      project_id INTEGER,
      task_id INTEGER,
      message TEXT NOT NULL,
      is_read INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
      FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
      FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
    );
  `);

  const userCount = db.prepare('SELECT COUNT(*) AS count FROM users').get().count;
  if (userCount === 0) {
    const insertUser = db.prepare(
      'INSERT INTO users (name, email, password_hash, role_title, avatar_color) VALUES (?, ?, ?, ?, ?)'
    );
    const pass = hashPassword('Demo@1234');
    const priya = insertUser.run('Priya Sharma', 'priya@boardflow.demo', pass, 'Product Lead', '#2563eb').lastInsertRowid;
    const dev = insertUser.run('Dev Patel', 'dev@boardflow.demo', pass, 'Backend Engineer', '#0d9488').lastInsertRowid;
    const sara = insertUser.run('Sara Kim', 'sara@boardflow.demo', pass, 'Frontend Designer', '#7c3aed').lastInsertRowid;
    const liam = insertUser.run('Liam O\'Connor', 'liam@boardflow.demo', pass, 'QA Engineer', '#ea580c').lastInsertRowid;

    // Seed Projects
    const insertProject = db.prepare(
      'INSERT INTO projects (name, description, color, owner_id) VALUES (?, ?, ?, ?)'
    );
    const webApp = insertProject.run(
      'NovaCart v2 Launch',
      'End-to-end redesign, payment flow hardening, and mobile responsiveness sprint.',
      '#2563eb',
      priya
    ).lastInsertRowid;

    const mobileApp = insertProject.run(
      'Mobile Onboarding Flow',
      'Streamline signup from 5 steps down to 2 steps and instrument conversion analytics.',
      '#0d9488',
      priya
    ).lastInsertRowid;

    const addMember = db.prepare(
      'INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, ?)'
    );
    addMember.run(webApp, priya, 'owner');
    addMember.run(webApp, dev, 'member');
    addMember.run(webApp, sara, 'member');
    addMember.run(webApp, liam, 'member');

    addMember.run(mobileApp, priya, 'owner');
    addMember.run(mobileApp, sara, 'member');
    addMember.run(mobileApp, dev, 'member');

    // Seed Tasks
    const insertTask = db.prepare(`
      INSERT INTO tasks (project_id, title, description, status, priority, label, assignee_id, creator_id, due_date, position)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const t1 = insertTask.run(
      webApp, 'Implement promo code discount API',
      'Support percentage coupons with server-side validation, order summary recalculation, and unit checks.',
      'in_progress', 'high', 'Backend', dev, priya, '2027-01-05', 0
    ).lastInsertRowid;

    const t2 = insertTask.run(
      webApp, 'Polish responsive checkout layout',
      'Refine form spacing, sticky order summary, and validation alerts across tablet and mobile breakpoints.',
      'review', 'medium', 'Design', sara, priya, '2027-01-03', 0
    ).lastInsertRowid;

    insertTask.run(
      webApp, 'Write end-to-end stock decrement tests',
      'Verify concurrent order submissions never push inventory below zero and roll back cleanly on failure.',
      'todo', 'urgent', 'QA', liam, dev, '2027-01-04', 0
    );

    insertTask.run(
      webApp, 'Add dark mode palette tokens',
      'Define CSS custom properties for accessible high-contrast surfaces and form inputs.',
      'todo', 'low', 'Design', sara, priya, '2027-01-12', 1
    );

    insertTask.run(
      webApp, 'Set up salted scrypt auth middleware',
      'Replace plaintext demo checks with scrypt hashing, timingSafeEqual, and HttpOnly session cookies.',
      'done', 'high', 'Security', dev, priya, '2026-12-28', 0
    );

    insertTask.run(
      webApp, 'Design SVG product thumbnail kit',
      'Create lightweight vector artwork for all 12 catalog SKUs so pages load instantly offline.',
      'done', 'medium', 'Design', sara, priya, '2026-12-27', 1
    );

    insertTask.run(
      mobileApp, 'Simplify OAuth & email signup screen',
      'Combine registration and email verification prompt into one calm card layout.',
      'in_progress', 'high', 'Feature', sara, priya, '2027-01-06', 0
    );

    insertTask.run(
      mobileApp, 'Track funnel drop-off events',
      'Emit lightweight analytics events for step_started, step_completed, and signup_error.',
      'todo', 'medium', 'Backend', dev, priya, '2027-01-10', 0
    );

    // Seed Comments
    const insertComment = db.prepare(
      'INSERT INTO comments (task_id, user_id, content) VALUES (?, ?, ?)'
    );
    insertComment.run(t1, dev, 'ALPHA10 discount logic is wired in transaction; testing edge cases for zero-subtotal carts.');
    insertComment.run(t1, priya, 'Great! Please also include the applied promo code inside the order receipt JSON.');
    insertComment.run(t2, sara, 'Uploaded refined mobile spacing—ready for final review.');

    // Seed Notification
    db.prepare(
      'INSERT INTO notifications (user_id, project_id, task_id, message) VALUES (?, ?, ?, ?)'
    ).run(priya, webApp, t1, 'Dev Patel commented on "Implement promo code discount API".');
    db.prepare(
      'INSERT INTO notifications (user_id, project_id, task_id, message) VALUES (?, ?, ?, ?)'
    ).run(priya, webApp, t2, 'Sara Kim moved "Polish responsive checkout layout" to In Review.');
  }
}

initDatabase();

module.exports = {
  db,
  hashPassword,
  verifyPassword
};
