# CodeAlpha_ProjectManagementTool — BoardFlow

Full Stack Development **Task 3** for the **CodeAlpha** internship.

A collaborative Trello/Asana-inspired project management tool built with **HTML, CSS, JavaScript**, **Express.js (Node.js)**, **WebSockets (`ws`)**, and **SQLite (`node:sqlite`)**.

## Features
- **Authentication System**: User registration and login with salted `scrypt` password hashing and session cookies/tokens.
- **Group Projects & Members**: Create projects with custom board colors, invite registered teammates by email, and view member avatars and completion KPIs.
- **Kanban Boards & Task Cards**: 4-column board (`To Do`, `In Progress`, `In Review`, `Done`) with HTML5 drag-and-drop, priority badges, labels, due dates, assignees, and live search/filtering.
- **Comments & Collaboration**: Threaded discussion comments inside every task card modal.
- **Bonus — Real-Time WebSockets & Notifications**: Live `ws` updates broadcast task creation, edits, moves, deletions, member invites, and comments to all connected teammates on the project, paired with a persistent notifications inbox and unread badge.

## Demo Team Accounts
Password for all demo accounts: `Demo@1234`
- `priya@boardflow.demo` (Product Lead)
- `dev@boardflow.demo` (Backend Engineer)
- `sara@boardflow.demo` (Frontend Designer)
- `liam@boardflow.demo` (QA Engineer)

## Quick Start
> Requires Node.js `>= 22.13.0` (built-in `node:sqlite`).

```bash
npm install
npm start
```
Open `http://localhost:3003` in your browser. Open two browser tabs signed in as different teammates (`priya@boardflow.demo` and `dev@boardflow.demo`) to see real-time WebSocket updates and live notifications!

## Project Structure
```text
CodeAlpha_ProjectManagementTool/
├── db.js              # SQLite schema & seeded projects/tasks/comments
├── server.js          # Express REST API + WebSocket server (/ws)
├── package.json
└── public/
    ├── index.html     # Auth screen, sidebar, Kanban board & modals
    ├── app.js         # Board logic, drag-and-drop, WebSocket client
    └── styles.css     # Modern SaaS workspace theme
```
