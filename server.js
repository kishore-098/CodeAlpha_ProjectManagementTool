const http = require('node:http');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const { WebSocketServer } = require('ws');
const { db, hashPassword, verifyPassword } = require('./db');

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

const PORT = Number(process.env.PORT) || 3003;
const SESSION_TTL_DAYS = 7;
const AVATAR_COLORS = ['#2563eb', '#0d9488', '#7c3aed', '#ea580c', '#e11d48', '#059669'];
const VALID_STATUSES = new Set(['todo', 'in_progress', 'review', 'done']);
const VALID_PRIORITIES = new Set(['low', 'medium', 'high', 'urgent']);

app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

// --- WebSocket Connection Registry ---
// Maps ws client -> { userId, projectId }
const wsClients = new Map();

function broadcastToProject(projectId, event) {
  const payload = JSON.stringify(event);
  for (const [ws, meta] of wsClients.entries()) {
    if (ws.readyState === 1 && Number(meta.projectId) === Number(projectId)) {
      ws.send(payload);
    }
  }
}

function sendToUser(userId, event) {
  const payload = JSON.stringify(event);
  for (const [ws, meta] of wsClients.entries()) {
    if (ws.readyState === 1 && Number(meta.userId) === Number(userId)) {
      ws.send(payload);
    }
  }
}

function getUserByToken(token) {
  if (!token) return null;
  const row = db
    .prepare(
      `SELECT u.id, u.name, u.email, u.role_title, u.avatar_color, s.expires_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token = ?`
    )
    .get(token);
  if (!row || new Date(row.expires_at) <= new Date()) {
    if (row) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    return null;
  }
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    roleTitle: row.role_title,
    avatarColor: row.avatar_color
  };
}

function parseCookies(header) {
  const cookies = {};
  if (!header) return cookies;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    cookies[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return cookies;
}

wss.on('connection', (ws, req) => {
  const reqUrl = new URL(req.url, `http://localhost:${PORT}`);
  const cookies = parseCookies(req.headers.cookie);
  const token = reqUrl.searchParams.get('token') || cookies.boardflow_token || '';
  const user = getUserByToken(token);
  if (!user) {
    ws.close(1008, 'Unauthorized');
    return;
  }

  wsClients.set(ws, { userId: user.id, projectId: null });
  ws.send(JSON.stringify({ type: 'connected', userId: user.id }));

  ws.on('message', (raw) => {
    try {
      const msg = JSON.parse(String(raw));
      if (msg.type === 'join_project' && msg.projectId) {
        const isMember = db
          .prepare('SELECT 1 FROM project_members WHERE project_id = ? AND user_id = ?')
          .get(Number(msg.projectId), user.id);
        if (isMember) {
          wsClients.set(ws, { userId: user.id, projectId: Number(msg.projectId) });
        }
      }
    } catch {
      // Ignore malformed client payloads
    }
  });

  ws.on('close', () => {
    wsClients.delete(ws);
  });
});

// --- Auth Helpers ---
function getToken(req) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  return parseCookies(req.headers.cookie).boardflow_token || null;
}

function createSession(userId, res) {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + SESSION_TTL_DAYS * 86400_000).toISOString();
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)').run(token, userId, expiresAt);
  res.setHeader(
    'Set-Cookie',
    `boardflow_token=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_TTL_DAYS * 86400}`
  );
  return token;
}

function clearSession(token, res) {
  if (token) db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
  res.setHeader('Set-Cookie', 'boardflow_token=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
}

function attachUser(req, _res, next) {
  const token = getToken(req);
  const user = getUserByToken(token);
  if (user) {
    req.user = user;
    req.sessionToken = token;
  }
  next();
}

function requireAuth(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Authentication required.' });
  next();
}

function ensureMember(projectId, userId) {
  return Boolean(
    db.prepare('SELECT 1 FROM project_members WHERE project_id = ? AND user_id = ?').get(projectId, userId)
  );
}

function createNotification({ userId, projectId = null, taskId = null, message }) {
  const result = db
    .prepare('INSERT INTO notifications (user_id, project_id, task_id, message) VALUES (?, ?, ?, ?)')
    .run(userId, projectId, taskId, message);
  const row = db.prepare('SELECT * FROM notifications WHERE id = ?').get(result.lastInsertRowid);
  sendToUser(userId, { type: 'notification', notification: row });
}

function formatTask(row) {
  const commentCount = db.prepare('SELECT COUNT(*) AS c FROM comments WHERE task_id = ?').get(row.id).c;
  const assignee = row.assignee_id
    ? db.prepare('SELECT id, name, email, role_title, avatar_color FROM users WHERE id = ?').get(row.assignee_id)
    : null;
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    description: row.description,
    status: row.status,
    priority: row.priority,
    label: row.label,
    dueDate: row.due_date,
    position: row.position,
    commentCount,
    assignee: assignee ? {
      id: assignee.id,
      name: assignee.name,
      email: assignee.email,
      roleTitle: assignee.role_title,
      avatarColor: assignee.avatar_color
    } : null,
    creatorId: row.creator_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function formatProjectSummary(p) {
  const totalTasks = db.prepare('SELECT COUNT(*) AS c FROM tasks WHERE project_id = ?').get(p.id).c;
  const doneTasks = db.prepare("SELECT COUNT(*) AS c FROM tasks WHERE project_id = ? AND status = 'done'").get(p.id).c;
  const memberCount = db.prepare('SELECT COUNT(*) AS c FROM project_members WHERE project_id = ?').get(p.id).c;
  return {
    id: p.id,
    name: p.name,
    description: p.description,
    color: p.color,
    ownerId: p.owner_id,
    totalTasks,
    doneTasks,
    memberCount,
    createdAt: p.created_at
  };
}

app.use(attachUser);

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', app: 'BoardFlow Project Management Tool', wsClients: wsClients.size });
});

// --- Auth Routes ---
app.post('/api/auth/register', (req, res) => {
  const name = String(req.body.name || '').trim();
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const roleTitle = String(req.body.roleTitle || 'Team Member').trim().slice(0, 40);

  if (name.length < 2) return res.status(400).json({ error: 'Name must be at least 2 characters.' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return res.status(400).json({ error: 'Enter a valid email address.' });
  if (password.length < 6) return res.status(400).json({ error: 'Password must be at least 6 characters.' });

  if (db.prepare('SELECT id FROM users WHERE email = ?').get(email)) {
    return res.status(409).json({ error: 'Email is already registered.' });
  }

  const color = AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)];
  const result = db
    .prepare('INSERT INTO users (name, email, password_hash, role_title, avatar_color) VALUES (?, ?, ?, ?, ?)')
    .run(name, email, hashPassword(password), roleTitle || 'Team Member', color);

  const user = db.prepare('SELECT id, name, email, role_title, avatar_color FROM users WHERE id = ?').get(result.lastInsertRowid);
  const token = createSession(user.id, res);
  res.status(201).json({
    token,
    user: { id: user.id, name: user.name, email: user.email, roleTitle: user.role_title, avatarColor: user.avatar_color }
  });
});

app.post('/api/auth/login', (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  const row = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  if (!row || !verifyPassword(password, row.password_hash)) {
    return res.status(401).json({ error: 'Invalid email or password.' });
  }
  const token = createSession(row.id, res);
  res.json({
    token,
    user: { id: row.id, name: row.name, email: row.email, roleTitle: row.role_title, avatarColor: row.avatar_color }
  });
});

app.post('/api/auth/logout', (req, res) => {
  clearSession(getToken(req), res);
  res.json({ ok: true });
});

app.get('/api/auth/me', (req, res) => {
  res.json({ user: req.user || null });
});

// --- Directory (for assigning/inviting teammates) ---
app.get('/api/users', requireAuth, (_req, res) => {
  const rows = db.prepare('SELECT id, name, email, role_title, avatar_color FROM users ORDER BY name ASC').all();
  res.json({
    users: rows.map((u) => ({
      id: u.id, name: u.name, email: u.email, roleTitle: u.role_title, avatarColor: u.avatar_color
    }))
  });
});

// --- Projects ---
app.get('/api/projects', requireAuth, (req, res) => {
  const rows = db
    .prepare(
      `SELECT p.* FROM projects p
       JOIN project_members pm ON pm.project_id = p.id
       WHERE pm.user_id = ?
       ORDER BY p.created_at DESC, p.id DESC`
    )
    .all(req.user.id);
  res.json({ projects: rows.map(formatProjectSummary) });
});

app.post('/api/projects', requireAuth, (req, res) => {
  const name = String(req.body.name || '').trim();
  const description = String(req.body.description || '').trim();
  const color = /^#[0-9a-fA-F]{6}$/.test(req.body.color || '') ? req.body.color : '#2563eb';
  const memberEmails = Array.isArray(req.body.memberEmails) ? req.body.memberEmails : [];

  if (name.length < 2) return res.status(400).json({ error: 'Project name must be at least 2 characters.' });

  const result = db
    .prepare('INSERT INTO projects (name, description, color, owner_id) VALUES (?, ?, ?, ?)')
    .run(name, description, color, req.user.id);
  const projectId = Number(result.lastInsertRowid);

  db.prepare('INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, ?)').run(
    projectId, req.user.id, 'owner'
  );

  for (const rawEmail of memberEmails) {
    const email = String(rawEmail || '').trim().toLowerCase();
    const member = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (member && member.id !== req.user.id) {
      db.prepare('INSERT OR IGNORE INTO project_members (project_id, user_id, role) VALUES (?, ?, ?)').run(
        projectId, member.id, 'member'
      );
      createNotification({
        userId: member.id,
        projectId,
        message: `${req.user.name} added you to project "${name}".`
      });
    }
  }

  const created = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
  res.status(201).json({ project: formatProjectSummary(created) });
});

app.get('/api/projects/:id', requireAuth, (req, res) => {
  const projectId = Number(req.params.id);
  if (!ensureMember(projectId, req.user.id)) {
    return res.status(403).json({ error: 'You do not have access to this project.' });
  }
  const project = db.prepare('SELECT * FROM projects WHERE id = ?').get(projectId);
  if (!project) return res.status(404).json({ error: 'Project not found.' });

  const members = db
    .prepare(
      `SELECT u.id, u.name, u.email, u.role_title, u.avatar_color, pm.role
       FROM project_members pm
       JOIN users u ON u.id = pm.user_id
       WHERE pm.project_id = ?
       ORDER BY pm.role DESC, u.name ASC`
    )
    .all(projectId)
    .map((m) => ({
      id: m.id, name: m.name, email: m.email, roleTitle: m.role_title, avatarColor: m.avatar_color, role: m.role
    }));

  const tasks = db
    .prepare('SELECT * FROM tasks WHERE project_id = ? ORDER BY position ASC, id DESC')
    .all(projectId)
    .map(formatTask);

  res.json({ project: formatProjectSummary(project), members, tasks });
});

app.post('/api/projects/:id/members', requireAuth, (req, res) => {
  const projectId = Number(req.params.id);
  if (!ensureMember(projectId, req.user.id)) {
    return res.status(403).json({ error: 'You do not have access to this project.' });
  }
  const email = String(req.body.email || '').trim().toLowerCase();
  const target = db.prepare('SELECT id, name, email, role_title, avatar_color FROM users WHERE email = ?').get(email);
  if (!target) return res.status(404).json({ error: 'No registered user found with that email.' });

  const project = db.prepare('SELECT name FROM projects WHERE id = ?').get(projectId);
  const existing = db.prepare('SELECT 1 FROM project_members WHERE project_id = ? AND user_id = ?').get(projectId, target.id);
  if (!existing) {
    db.prepare('INSERT INTO project_members (project_id, user_id, role) VALUES (?, ?, ?)').run(projectId, target.id, 'member');
    createNotification({
      userId: target.id,
      projectId,
      message: `${req.user.name} added you to project "${project.name}".`
    });
    broadcastToProject(projectId, { type: 'project_updated', projectId });
  }

  res.status(201).json({
    member: { id: target.id, name: target.name, email: target.email, roleTitle: target.role_title, avatarColor: target.avatar_color, role: 'member' }
  });
});

app.delete('/api/projects/:id', requireAuth, (req, res) => {
  const projectId = Number(req.params.id);
  const project = db.prepare('SELECT owner_id FROM projects WHERE id = ?').get(projectId);
  if (!project) return res.status(404).json({ error: 'Project not found.' });
  if (project.owner_id !== req.user.id) {
    return res.status(403).json({ error: 'Only the project owner can delete this project.' });
  }
  db.prepare('DELETE FROM projects WHERE id = ?').run(projectId);
  res.json({ ok: true });
});

// --- Tasks ---
app.post('/api/projects/:id/tasks', requireAuth, (req, res) => {
  const projectId = Number(req.params.id);
  if (!ensureMember(projectId, req.user.id)) {
    return res.status(403).json({ error: 'Access denied.' });
  }

  const title = String(req.body.title || '').trim();
  const description = String(req.body.description || '').trim();
  const status = VALID_STATUSES.has(req.body.status) ? req.body.status : 'todo';
  const priority = VALID_PRIORITIES.has(req.body.priority) ? req.body.priority : 'medium';
  const label = String(req.body.label || 'Feature').trim().slice(0, 24);
  const dueDate = req.body.dueDate ? String(req.body.dueDate).slice(0, 10) : null;
  const assigneeId = req.body.assigneeId ? Number(req.body.assigneeId) : null;

  if (!title) return res.status(400).json({ error: 'Task title is required.' });
  if (assigneeId && !ensureMember(projectId, assigneeId)) {
    return res.status(400).json({ error: 'Assignee must be a member of this project.' });
  }

  const maxPos = db
    .prepare('SELECT COALESCE(MAX(position), -1) AS mp FROM tasks WHERE project_id = ? AND status = ?')
    .get(projectId, status).mp;

  const result = db
    .prepare(
      `INSERT INTO tasks (project_id, title, description, status, priority, label, assignee_id, creator_id, due_date, position)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(projectId, title, description, status, priority, label, assigneeId, req.user.id, dueDate, maxPos + 1);

  const row = db.prepare('SELECT * FROM tasks WHERE id = ?').get(result.lastInsertRowid);
  const task = formatTask(row);

  if (assigneeId && assigneeId !== req.user.id) {
    createNotification({
      userId: assigneeId,
      projectId,
      taskId: task.id,
      message: `${req.user.name} assigned you to "${task.title}".`
    });
  }

  broadcastToProject(projectId, { type: 'task_created', projectId, task, actor: req.user.name });
  res.status(201).json({ task });
});

app.patch('/api/tasks/:id', requireAuth, (req, res) => {
  const taskId = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId);
  if (!existing) return res.status(404).json({ error: 'Task not found.' });
  if (!ensureMember(existing.project_id, req.user.id)) {
    return res.status(403).json({ error: 'Access denied.' });
  }

  const title = req.body.title !== undefined ? String(req.body.title).trim() : existing.title;
  const description = req.body.description !== undefined ? String(req.body.description).trim() : existing.description;
  const status = req.body.status !== undefined && VALID_STATUSES.has(req.body.status) ? req.body.status : existing.status;
  const priority = req.body.priority !== undefined && VALID_PRIORITIES.has(req.body.priority) ? req.body.priority : existing.priority;
  const label = req.body.label !== undefined ? String(req.body.label).trim().slice(0, 24) : existing.label;
  const dueDate = req.body.dueDate !== undefined ? (req.body.dueDate ? String(req.body.dueDate).slice(0, 10) : null) : existing.due_date;
  const assigneeId = req.body.assigneeId !== undefined ? (req.body.assigneeId ? Number(req.body.assigneeId) : null) : existing.assignee_id;
  const position = req.body.position !== undefined ? Math.max(0, Number(req.body.position) || 0) : existing.position;

  if (!title) return res.status(400).json({ error: 'Task title cannot be empty.' });
  if (assigneeId && !ensureMember(existing.project_id, assigneeId)) {
    return res.status(400).json({ error: 'Assignee must be a project member.' });
  }

  db.prepare(
    `UPDATE tasks
     SET title = ?, description = ?, status = ?, priority = ?, label = ?, assignee_id = ?, due_date = ?, position = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(title, description, status, priority, label, assigneeId, dueDate, position, taskId);

  const task = formatTask(db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId));

  // Trigger notifications on assignment change or status change
  if (assigneeId && assigneeId !== existing.assignee_id && assigneeId !== req.user.id) {
    createNotification({
      userId: assigneeId,
      projectId: existing.project_id,
      taskId,
      message: `${req.user.name} assigned you to "${task.title}".`
    });
  } else if (status !== existing.status) {
    const labelMap = { todo: 'To Do', in_progress: 'In Progress', review: 'In Review', done: 'Done' };
    const notifyUser = existing.assignee_id && existing.assignee_id !== req.user.id
      ? existing.assignee_id
      : (existing.creator_id !== req.user.id ? existing.creator_id : null);
    if (notifyUser) {
      createNotification({
        userId: notifyUser,
        projectId: existing.project_id,
        taskId,
        message: `${req.user.name} moved "${task.title}" to ${labelMap[status]}.`
      });
    }
  }

  broadcastToProject(existing.project_id, { type: 'task_updated', projectId: existing.project_id, task, actor: req.user.name });
  res.json({ task });
});

app.delete('/api/tasks/:id', requireAuth, (req, res) => {
  const taskId = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId);
  if (!existing) return res.status(404).json({ error: 'Task not found.' });
  if (!ensureMember(existing.project_id, req.user.id)) {
    return res.status(403).json({ error: 'Access denied.' });
  }
  db.prepare('DELETE FROM tasks WHERE id = ?').run(taskId);
  broadcastToProject(existing.project_id, { type: 'task_deleted', projectId: existing.project_id, taskId, actor: req.user.name });
  res.json({ ok: true });
});

// --- Task Comments ---
app.get('/api/tasks/:id/comments', requireAuth, (req, res) => {
  const taskId = Number(req.params.id);
  const task = db.prepare('SELECT project_id FROM tasks WHERE id = ?').get(taskId);
  if (!task) return res.status(404).json({ error: 'Task not found.' });
  if (!ensureMember(task.project_id, req.user.id)) return res.status(403).json({ error: 'Access denied.' });

  const rows = db
    .prepare(
      `SELECT c.*, u.name, u.email, u.avatar_color, u.role_title
       FROM comments c
       JOIN users u ON u.id = c.user_id
       WHERE c.task_id = ?
       ORDER BY c.created_at ASC, c.id ASC`
    )
    .all(taskId);

  res.json({
    comments: rows.map((r) => ({
      id: r.id,
      taskId: r.task_id,
      content: r.content,
      createdAt: r.created_at,
      author: { id: r.user_id, name: r.name, email: r.email, avatarColor: r.avatar_color, roleTitle: r.role_title }
    }))
  });
});

app.post('/api/tasks/:id/comments', requireAuth, (req, res) => {
  const taskId = Number(req.params.id);
  const content = String(req.body.content || '').trim();
  if (!content) return res.status(400).json({ error: 'Comment cannot be empty.' });

  const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId);
  if (!task) return res.status(404).json({ error: 'Task not found.' });
  if (!ensureMember(task.project_id, req.user.id)) return res.status(403).json({ error: 'Access denied.' });

  const result = db
    .prepare('INSERT INTO comments (task_id, user_id, content) VALUES (?, ?, ?)')
    .run(taskId, req.user.id, content);

  const row = db
    .prepare(
      `SELECT c.*, u.name, u.email, u.avatar_color, u.role_title
       FROM comments c
       JOIN users u ON u.id = c.user_id
       WHERE c.id = ?`
    )
    .get(result.lastInsertRowid);

  const comment = {
    id: row.id,
    taskId: row.task_id,
    content: row.content,
    createdAt: row.created_at,
    author: { id: row.user_id, name: row.name, email: row.email, avatarColor: row.avatar_color, roleTitle: row.role_title }
  };

  // Notify assignee and creator (if different from commenter)
  const recipients = new Set([task.assignee_id, task.creator_id].filter((id) => id && id !== req.user.id));
  for (const uid of recipients) {
    createNotification({
      userId: uid,
      projectId: task.project_id,
      taskId,
      message: `${req.user.name} commented on "${task.title}".`
    });
  }

  broadcastToProject(task.project_id, { type: 'comment_created', projectId: task.project_id, taskId, comment });
  res.status(201).json({ comment });
});

// --- Notifications ---
app.get('/api/notifications', requireAuth, (req, res) => {
  const rows = db
    .prepare('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT 25')
    .all(req.user.id);
  const unreadCount = rows.filter((r) => !r.is_read).length;
  res.json({ notifications: rows, unreadCount });
});

app.post('/api/notifications/read-all', requireAuth, (req, res) => {
  db.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ?').run(req.user.id);
  res.json({ ok: true });
});

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API endpoint not found.' });
});

server.listen(PORT, () => {
  console.log(`BoardFlow Project Management Tool running at http://localhost:${PORT}`);
});
