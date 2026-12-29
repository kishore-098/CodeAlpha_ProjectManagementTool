/* BoardFlow — Frontend Application with Real-time WebSockets */
const TOKEN_KEY = 'boardflow_token';
const COLUMNS = [
  { key: 'todo', title: 'To Do' },
  { key: 'in_progress', title: 'In Progress' },
  { key: 'review', title: 'In Review' },
  { key: 'done', title: 'Done' }
];

const state = {
  user: null,
  projects: [],
  activeProject: null,
  members: [],
  tasks: [],
  activeTaskId: null,
  ws: null,
  search: '',
  filterPriority: '',
  filterAssignee: ''
};

function getToken() { return localStorage.getItem(TOKEN_KEY) || ''; }
function setToken(t) { if (t) localStorage.setItem(TOKEN_KEY, t); else localStorage.removeItem(TOKEN_KEY); }

function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function initials(name) {
  return String(name || '?').split(' ').map((n) => n[0]).join('').slice(0, 2).toUpperCase();
}

function toast(msg, isError = false) {
  let wrap = document.querySelector('.toast-wrap');
  if (!wrap) {
    wrap = document.createElement('div');
    wrap.className = 'toast-wrap';
    document.body.appendChild(wrap);
  }
  const el = document.createElement('div');
  el.className = `toast${isError ? ' error' : ''}`;
  el.textContent = msg;
  wrap.appendChild(el);
  setTimeout(() => el.remove(), 2800);
}

async function api(url, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (options.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
  const token = getToken();
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await fetch(url, {
    ...options,
    headers,
    body: options.body && typeof options.body !== 'string' ? JSON.stringify(options.body) : options.body
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

// --- WebSocket ---
function connectWebSocket() {
  if (state.ws) {
    try { state.ws.close(); } catch {}
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  const token = encodeURIComponent(getToken());
  const ws = new WebSocket(`${proto}//${window.location.host}/ws?token=${token}`);
  state.ws = ws;

  const statusEl = document.getElementById('ws-status');
  const textEl = document.getElementById('ws-text');

  ws.addEventListener('open', () => {
    statusEl.classList.remove('offline');
    textEl.textContent = 'Live';
    if (state.activeProject) {
      ws.send(JSON.stringify({ type: 'join_project', projectId: state.activeProject.id }));
    }
  });

  ws.addEventListener('close', () => {
    statusEl.classList.add('offline');
    textEl.textContent = 'Offline';
  });

  ws.addEventListener('message', async (event) => {
    try {
      const msg = JSON.parse(event.data);
      if (msg.type === 'notification') {
        toast(`Notification: ${msg.notification.message}`);
        await refreshNotificationBadge();
      } else if (['task_created', 'task_updated', 'task_deleted', 'project_updated'].includes(msg.type)) {
        if (state.activeProject && Number(msg.projectId) === Number(state.activeProject.id)) {
          await loadProject(state.activeProject.id, false);
        }
        await loadProjects();
      } else if (msg.type === 'comment_created') {
        if (state.activeTaskId && Number(msg.taskId) === Number(state.activeTaskId)) {
          await loadTaskComments(state.activeTaskId);
        }
        if (state.activeProject && Number(msg.projectId) === Number(state.activeProject.id)) {
          await loadProject(state.activeProject.id, false);
        }
      }
    } catch {}
  });
}

// --- Rendering ---
function renderSidebar() {
  const list = document.getElementById('project-list');
  list.innerHTML = state.projects.length ? state.projects.map((p) => `
    <button type="button" class="project-item ${state.activeProject && state.activeProject.id === p.id ? 'active' : ''}" data-project-id="${p.id}">
      <span class="project-dot" style="background:${escapeHtml(p.color)}"></span>
      <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(p.name)}</span>
      <span class="project-item-meta">${p.doneTasks}/${p.totalTasks}</span>
    </button>
  `).join('') : '<div style="font-size:0.82rem;color:#94a3b8;padding:8px;">No projects yet. Create one!</div>';

  list.querySelectorAll('[data-project-id]').forEach((btn) => {
    btn.addEventListener('click', () => loadProject(Number(btn.dataset.projectId), true));
  });

  document.getElementById('user-chip').innerHTML = `
    <span class="avatar" style="background:${escapeHtml(state.user.avatarColor)}">${escapeHtml(initials(state.user.name))}</span>
    <div style="min-width:0;">
      <div style="color:#fff;font-weight:700;font-size:0.84rem;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(state.user.name)}</div>
      <div style="font-size:0.72rem;color:#94a3b8;">${escapeHtml(state.user.roleTitle)}</div>
    </div>
  `;
}

function renderTopbar() {
  const p = state.activeProject;
  document.getElementById('active-project-name').textContent = p ? p.name : 'Create a Project';
  document.getElementById('active-project-desc').textContent = p ? p.description : '';
  document.getElementById('invite-btn').style.display = p ? 'inline-flex' : 'none';
  document.getElementById('new-task-btn').style.display = p ? 'inline-flex' : 'none';
  document.getElementById('subbar').style.display = p ? 'flex' : 'none';

  document.getElementById('member-avatars').innerHTML = state.members.slice(0, 5).map((m) => `
    <span class="avatar avatar-xs" title="${escapeHtml(m.name)} (${escapeHtml(m.email)})" style="background:${escapeHtml(m.avatarColor)}">${escapeHtml(initials(m.name))}</span>
  `).join('');

  // Populate assignee filter
  const assigneeFilter = document.getElementById('filter-assignee');
  const prev = state.filterAssignee;
  assigneeFilter.innerHTML = `<option value="">All Assignees</option>` +
    state.members.map((m) => `<option value="${m.id}" ${String(m.id) === String(prev) ? 'selected' : ''}>${escapeHtml(m.name)}</option>`).join('');

  if (p) {
    const total = state.tasks.length;
    const done = state.tasks.filter((t) => t.status === 'done').length;
    const pct = total ? Math.round((done / total) * 100) : 0;
    const inProg = state.tasks.filter((t) => t.status === 'in_progress').length;
    document.getElementById('kpi-row').innerHTML = `
      <span class="kpi-pill"><strong>${total}</strong>Tasks</span>
      <span class="kpi-pill"><strong>${inProg}</strong>In Progress</span>
      <span class="kpi-pill"><strong>${pct}%</strong>Completed</span>
      <span class="kpi-pill"><strong>${state.members.length}</strong>Members</span>
    `;
  }
}

function getFilteredTasks() {
  return state.tasks.filter((t) => {
    if (state.filterPriority && t.priority !== state.filterPriority) return false;
    if (state.filterAssignee && String(t.assignee ? t.assignee.id : '') !== String(state.filterAssignee)) return false;
    if (state.search) {
      const q = state.search.toLowerCase();
      if (!t.title.toLowerCase().includes(q) && !t.description.toLowerCase().includes(q) && !(t.label || '').toLowerCase().includes(q)) {
        return false;
      }
    }
    return true;
  });
}

function renderBoard() {
  const wrap = document.getElementById('board-wrap');
  if (!state.activeProject) {
    wrap.innerHTML = `<div class="empty-board"><h3>No project selected</h3><p>Create a new group project from the sidebar to launch your Kanban board.</p></div>`;
    return;
  }

  const tasks = getFilteredTasks();

  wrap.innerHTML = `
    <div class="kanban-grid">
      ${COLUMNS.map((col) => {
        const colTasks = tasks.filter((t) => t.status === col.key);
        return `
          <section class="column" data-status="${col.key}">
            <div class="col-header">
              <div class="col-title">
                <span class="col-dot dot-${col.key}"></span>
                <span>${col.title}</span>
                <span class="col-count">${colTasks.length}</span>
              </div>
              <button type="button" class="btn btn-ghost btn-sm" data-quick-add="${col.key}" title="Add task">+</button>
            </div>
            <div class="task-list">
              ${colTasks.map((t) => `
                <article class="task-card" draggable="true" data-task-id="${t.id}">
                  <div class="task-badges">
                    <span class="pill prio-${escapeHtml(t.priority)}">${escapeHtml(t.priority)}</span>
                    ${t.label ? `<span class="pill label-pill">${escapeHtml(t.label)}</span>` : ''}
                  </div>
                  <div class="task-title">${escapeHtml(t.title)}</div>
                  ${t.description ? `<div style="font-size:0.8rem;color:var(--text-soft);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;">${escapeHtml(t.description)}</div>` : ''}
                  <div class="task-meta-row">
                    <div style="display:flex;align-items:center;gap:8px;">
                      ${t.dueDate ? `<span>&#128197; ${escapeHtml(t.dueDate)}</span>` : ''}
                      <span>&#128172; ${t.commentCount}</span>
                    </div>
                    ${t.assignee ? `<span class="avatar avatar-xs" title="${escapeHtml(t.assignee.name)}" style="background:${escapeHtml(t.assignee.avatarColor)}">${escapeHtml(initials(t.assignee.name))}</span>` : '<span style="font-size:0.74rem;color:#94a3b8;">Unassigned</span>'}
                  </div>
                </article>
              `).join('')}
            </div>
          </section>
        `;
      }).join('')}
    </div>
  `;

  // Wire Quick Add buttons
  wrap.querySelectorAll('[data-quick-add]').forEach((btn) => {
    btn.addEventListener('click', () => openTaskModal(null, btn.dataset.quickAdd));
  });

  // Wire Task Card click & Drag-and-Drop
  wrap.querySelectorAll('.task-card').forEach((card) => {
    card.addEventListener('click', () => {
      const task = state.tasks.find((t) => t.id === Number(card.dataset.taskId));
      if (task) openTaskModal(task);
    });
    card.addEventListener('dragstart', (e) => {
      card.classList.add('dragging');
      e.dataTransfer.setData('text/plain', card.dataset.taskId);
    });
    card.addEventListener('dragend', () => {
      card.classList.remove('dragging');
      wrap.querySelectorAll('.column').forEach((c) => c.classList.remove('drag-over'));
    });
  });

  wrap.querySelectorAll('.column').forEach((col) => {
    col.addEventListener('dragover', (e) => {
      e.preventDefault();
      col.classList.add('drag-over');
    });
    col.addEventListener('dragleave', () => col.classList.remove('drag-over'));
    col.addEventListener('drop', async (e) => {
      e.preventDefault();
      col.classList.remove('drag-over');
      const taskId = Number(e.dataTransfer.getData('text/plain'));
      const newStatus = col.dataset.status;
      const task = state.tasks.find((t) => t.id === taskId);
      if (!task || task.status === newStatus) return;

      task.status = newStatus;
      renderBoard();
      try {
        await api(`/api/tasks/${taskId}`, { method: 'PATCH', body: { status: newStatus } });
      } catch (err) {
        toast(err.message, true);
        await loadProject(state.activeProject.id, false);
      }
    });
  });
}

// --- Data Loading ---
async function loadProjects() {
  const data = await api('/api/projects');
  state.projects = data.projects || [];
  renderSidebar();
}

async function loadProject(projectId, joinWs = true) {
  const data = await api(`/api/projects/${projectId}`);
  state.activeProject = data.project;
  state.members = data.members || [];
  state.tasks = data.tasks || [];
  renderSidebar();
  renderTopbar();
  renderBoard();

  if (joinWs && state.ws && state.ws.readyState === WebSocket.OPEN) {
    state.ws.send(JSON.stringify({ type: 'join_project', projectId }));
  }
}

async function refreshNotificationBadge() {
  const data = await api('/api/notifications');
  const badge = document.getElementById('notif-badge');
  if (data.unreadCount > 0) {
    badge.style.display = 'grid';
    badge.textContent = String(data.unreadCount);
  } else {
    badge.style.display = 'none';
  }
  return data.notifications || [];
}

// --- Modals ---
function openTaskModal(task = null, defaultStatus = 'todo') {
  state.activeTaskId = task ? task.id : null;
  document.getElementById('task-modal-title').textContent = task ? 'Edit Task' : 'New Task';
  document.getElementById('task-id').value = task ? task.id : '';
  document.getElementById('task-title-input').value = task ? task.title : '';
  document.getElementById('task-desc-input').value = task ? task.description : '';
  document.getElementById('task-status-input').value = task ? task.status : defaultStatus;
  document.getElementById('task-priority-input').value = task ? task.priority : 'medium';
  document.getElementById('task-due-input').value = task && task.dueDate ? task.dueDate : '';
  document.getElementById('task-label-input').value = task ? task.label : 'Feature';

  const assigneeSel = document.getElementById('task-assignee-input');
  assigneeSel.innerHTML = `<option value="">Unassigned</option>` +
    state.members.map((m) => `<option value="${m.id}" ${task && task.assignee && task.assignee.id === m.id ? 'selected' : ''}>${escapeHtml(m.name)}</option>`).join('');

  document.getElementById('delete-task-btn').style.display = task ? 'inline-flex' : 'none';
  document.getElementById('task-comments-section').style.display = task ? 'block' : 'none';
  document.getElementById('task-modal').style.display = 'grid';

  if (task) loadTaskComments(task.id);
}

async function loadTaskComments(taskId) {
  const list = document.getElementById('task-comments-list');
  const data = await api(`/api/tasks/${taskId}/comments`);
  const comments = data.comments || [];
  list.innerHTML = comments.length ? comments.map((c) => `
    <div class="comment-row">
      <span class="avatar avatar-xs" style="background:${escapeHtml(c.author.avatarColor)}">${escapeHtml(initials(c.author.name))}</span>
      <div class="comment-body">
        <div style="font-size:0.78rem;color:var(--text-soft);margin-bottom:2px;">
          <strong style="color:var(--text);">${escapeHtml(c.author.name)}</strong> &bull; ${escapeHtml(c.createdAt)}
        </div>
        <div>${escapeHtml(c.content)}</div>
      </div>
    </div>
  `).join('') : '<div style="font-size:0.84rem;color:var(--text-soft);">No comments yet. Start a thread below.</div>';
}

async function enterApp(user) {
  state.user = user;
  document.getElementById('auth-screen').style.display = 'none';
  document.getElementById('app-shell').style.display = 'grid';
  await loadProjects();
  if (state.projects.length) {
    await loadProject(state.projects[0].id, true);
  } else {
    renderTopbar();
    renderBoard();
  }
  await refreshNotificationBadge();
  connectWebSocket();
}

// --- Boot ---
document.addEventListener('DOMContentLoaded', async () => {
  // Close modals
  document.querySelectorAll('[data-close]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.getElementById(btn.dataset.close).style.display = 'none';
      if (btn.dataset.close === 'task-modal') state.activeTaskId = null;
    });
  });

  // Auth tabs
  const loginForm = document.getElementById('login-form');
  const regForm = document.getElementById('register-form');
  const authErr = document.getElementById('auth-error');
  document.querySelectorAll('.auth-tab').forEach((tab) => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.auth-tab').forEach((t) => t.classList.remove('active'));
      tab.classList.add('active');
      authErr.innerHTML = '';
      loginForm.style.display = tab.dataset.tab === 'login' ? 'block' : 'none';
      regForm.style.display = tab.dataset.tab === 'register' ? 'block' : 'none';
    });
  });

  document.getElementById('fill-demo-btn').addEventListener('click', () => {
    document.getElementById('login-email').value = 'priya@boardflow.demo';
    document.getElementById('login-password').value = 'Demo@1234';
  });

  loginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    authErr.innerHTML = '';
    try {
      const data = await api('/api/auth/login', {
        method: 'POST',
        body: { email: document.getElementById('login-email').value, password: document.getElementById('login-password').value }
      });
      setToken(data.token);
      await enterApp(data.user);
    } catch (err) {
      authErr.innerHTML = `<div class="alert-error">${escapeHtml(err.message)}</div>`;
    }
  });

  regForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    authErr.innerHTML = '';
    try {
      const data = await api('/api/auth/register', {
        method: 'POST',
        body: {
          name: document.getElementById('reg-name').value,
          roleTitle: document.getElementById('reg-role').value,
          email: document.getElementById('reg-email').value,
          password: document.getElementById('reg-password').value
        }
      });
      setToken(data.token);
      await enterApp(data.user);
    } catch (err) {
      authErr.innerHTML = `<div class="alert-error">${escapeHtml(err.message)}</div>`;
    }
  });

  document.getElementById('logout-btn').addEventListener('click', async () => {
    await api('/api/auth/logout', { method: 'POST' }).catch(() => {});
    setToken('');
    if (state.ws) try { state.ws.close(); } catch {}
    window.location.reload();
  });

  // Filters
  document.getElementById('task-search').addEventListener('input', (e) => {
    state.search = e.target.value.trim();
    renderBoard();
  });
  document.getElementById('filter-priority').addEventListener('change', (e) => {
    state.filterPriority = e.target.value;
    renderBoard();
  });
  document.getElementById('filter-assignee').addEventListener('change', (e) => {
    state.filterAssignee = e.target.value;
    renderBoard();
  });

  // New project
  document.getElementById('new-project-btn').addEventListener('click', () => {
    document.getElementById('project-modal').style.display = 'grid';
  });
  document.getElementById('project-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const rawEmails = document.getElementById('proj-members').value;
    const memberEmails = rawEmails ? rawEmails.split(',').map((s) => s.trim()).filter(Boolean) : [];
    try {
      const res = await api('/api/projects', {
        method: 'POST',
        body: {
          name: document.getElementById('proj-name').value,
          description: document.getElementById('proj-desc').value,
          color: document.getElementById('proj-color').value,
          memberEmails
        }
      });
      document.getElementById('project-modal').style.display = 'none';
      document.getElementById('project-form').reset();
      await loadProjects();
      await loadProject(res.project.id, true);
      toast('Project created!');
    } catch (err) {
      toast(err.message, true);
    }
  });

  // Invite member
  document.getElementById('invite-btn').addEventListener('click', async () => {
    document.getElementById('invite-modal').style.display = 'grid';
    try {
      const dir = await api('/api/users');
      const existing = new Set(state.members.map((m) => m.email));
      const available = (dir.users || []).filter((u) => !existing.has(u.email));
      document.getElementById('directory-hint').textContent = available.length
        ? `Available teammates: ${available.map((u) => u.email).join(', ')}`
        : 'All registered teammates are already in this project.';
    } catch {}
  });
  document.getElementById('invite-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      await api(`/api/projects/${state.activeProject.id}/members`, {
        method: 'POST',
        body: { email: document.getElementById('invite-email').value }
      });
      document.getElementById('invite-modal').style.display = 'none';
      document.getElementById('invite-form').reset();
      await loadProject(state.activeProject.id, false);
      toast('Member added to project!');
    } catch (err) {
      toast(err.message, true);
    }
  });

  // Task Modal Save / Delete / Comment
  document.getElementById('new-task-btn').addEventListener('click', () => openTaskModal(null, 'todo'));
  document.getElementById('task-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const id = document.getElementById('task-id').value;
    const body = {
      title: document.getElementById('task-title-input').value,
      description: document.getElementById('task-desc-input').value,
      status: document.getElementById('task-status-input').value,
      priority: document.getElementById('task-priority-input').value,
      assigneeId: document.getElementById('task-assignee-input').value || null,
      dueDate: document.getElementById('task-due-input').value || null,
      label: document.getElementById('task-label-input').value || 'Feature'
    };
    try {
      if (id) {
        await api(`/api/tasks/${id}`, { method: 'PATCH', body });
        toast('Task updated!');
      } else {
        await api(`/api/projects/${state.activeProject.id}/tasks`, { method: 'POST', body });
        toast('Task created!');
      }
      document.getElementById('task-modal').style.display = 'none';
      state.activeTaskId = null;
      await loadProject(state.activeProject.id, false);
      await loadProjects();
    } catch (err) {
      toast(err.message, true);
    }
  });

  document.getElementById('delete-task-btn').addEventListener('click', async () => {
    const id = document.getElementById('task-id').value;
    if (!id || !confirm('Delete this task?')) return;
    try {
      await api(`/api/tasks/${id}`, { method: 'DELETE' });
      document.getElementById('task-modal').style.display = 'none';
      state.activeTaskId = null;
      await loadProject(state.activeProject.id, false);
      await loadProjects();
      toast('Task deleted.');
    } catch (err) {
      toast(err.message, true);
    }
  });

  document.getElementById('comment-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = document.getElementById('comment-input');
    const content = input.value.trim();
    if (!content || !state.activeTaskId) return;
    try {
      await api(`/api/tasks/${state.activeTaskId}/comments`, { method: 'POST', body: { content } });
      input.value = '';
      await loadTaskComments(state.activeTaskId);
      await loadProject(state.activeProject.id, false);
    } catch (err) {
      toast(err.message, true);
    }
  });

  // Notifications modal
  document.getElementById('notif-btn').addEventListener('click', async () => {
    document.getElementById('notif-modal').style.display = 'grid';
    const items = await refreshNotificationBadge();
    document.getElementById('notif-list').innerHTML = items.length ? items.map((n) => `
      <div class="notif-row ${n.is_read ? '' : 'unread'}">
        <div>${escapeHtml(n.message)}</div>
        <div style="font-size:0.75rem;color:var(--text-soft);margin-top:3px;">${escapeHtml(n.created_at)}</div>
      </div>
    `).join('') : '<div style="color:var(--text-soft);text-align:center;padding:24px;">All caught up!</div>';
  });

  document.getElementById('mark-read-btn').addEventListener('click', async () => {
    await api('/api/notifications/read-all', { method: 'POST' });
    await refreshNotificationBadge();
    document.querySelectorAll('.notif-row').forEach((el) => el.classList.remove('unread'));
    toast('All notifications marked read.');
  });

  // Check session
  try {
    const me = await api('/api/auth/me');
    if (me.user) {
      await enterApp(me.user);
      return;
    }
  } catch {}
  document.getElementById('auth-screen').style.display = 'grid';
});
