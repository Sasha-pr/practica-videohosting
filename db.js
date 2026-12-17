const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const dataDir = path.join(__dirname, 'data');
fs.mkdirSync(dataDir, { recursive: true });

const db = new DatabaseSync(path.join(dataDir, 'app.db'));
db.exec('PRAGMA foreign_keys = ON');
db.exec('PRAGMA busy_timeout = 5000');
db.prepare('PRAGMA journal_mode = WAL').get();

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL COLLATE NOCASE UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('user', 'admin')),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS videos (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    filename TEXT NOT NULL,
    restriction TEXT NOT NULL DEFAULT 'public' CHECK (restriction IN ('public', 'users', 'hidden')),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS reactions (
    video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    value INTEGER NOT NULL CHECK (value IN (1, -1)),
    PRIMARY KEY (video_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS comments (
    id INTEGER PRIMARY KEY,
    video_id INTEGER NOT NULL REFERENCES videos(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_comments_video ON comments(video_id);
  CREATE INDEX IF NOT EXISTS idx_reactions_video ON reactions(video_id);
`);

const VIDEO_SELECT = `
  SELECT v.id, v.user_id, v.title, v.description, v.filename, v.restriction, v.created_at,
         u.username,
         (SELECT COUNT(*) FROM reactions r WHERE r.video_id = v.id AND r.value = 1) AS likes,
         (SELECT COUNT(*) FROM reactions r WHERE r.video_id = v.id AND r.value = -1) AS dislikes
  FROM videos v
  JOIN users u ON u.id = v.user_id
`;

function getUserById(id) {
  return db.prepare('SELECT id, username, role FROM users WHERE id = ?').get(id) || null;
}

function getUserByUsername(username) {
  return db.prepare('SELECT id, username, role, password_hash FROM users WHERE username = ?').get(username) || null;
}

function createUser(username, passwordHash, role) {
  const result = db.prepare(
    'INSERT INTO users (username, password_hash, role) VALUES (?, ?, ?)'
  ).run(username, passwordHash, role);
  return Number(result.lastInsertRowid);
}

function createVideo({ userId, title, description, filename }) {
  const result = db.prepare(
    'INSERT INTO videos (user_id, title, description, filename) VALUES (?, ?, ?, ?)'
  ).run(userId, title, description, filename);
  return Number(result.lastInsertRowid);
}

function listCatalog() {
  return db.prepare(`${VIDEO_SELECT} WHERE v.restriction != 'hidden' ORDER BY v.created_at DESC, v.id DESC`).all();
}

function listAll() {
  return db.prepare(`${VIDEO_SELECT} ORDER BY v.created_at DESC, v.id DESC`).all();
}

function getVideo(id) {
  return db.prepare(`${VIDEO_SELECT} WHERE v.id = ?`).get(id) || null;
}

function setRestriction(id, restriction) {
  const row = db.prepare('SELECT id FROM videos WHERE id = ?').get(id);
  if (!row) return false;
  db.prepare('UPDATE videos SET restriction = ? WHERE id = ?').run(restriction, id);
  return true;
}

function getReaction(videoId, userId) {
  const row = db.prepare('SELECT value FROM reactions WHERE video_id = ? AND user_id = ?').get(videoId, userId);
  return row ? row.value : 0;
}

function setReaction(videoId, userId, value) {
  const current = getReaction(videoId, userId);
  if (current === value) {
    db.prepare('DELETE FROM reactions WHERE video_id = ? AND user_id = ?').run(videoId, userId);
    return;
  }
  db.prepare(`
    INSERT INTO reactions (video_id, user_id, value) VALUES (?, ?, ?)
    ON CONFLICT(video_id, user_id) DO UPDATE SET value = excluded.value
  `).run(videoId, userId, value);
}

function listComments(videoId) {
  return db.prepare(`
    SELECT c.id, c.body, c.created_at, u.username
    FROM comments c
    JOIN users u ON u.id = c.user_id
    WHERE c.video_id = ?
    ORDER BY c.id ASC
  `).all(videoId);
}

function addComment(videoId, userId, body) {
  const result = db.prepare(
    'INSERT INTO comments (video_id, user_id, body) VALUES (?, ?, ?)'
  ).run(videoId, userId, body);
  return Number(result.lastInsertRowid);
}

module.exports = {
  getUserById,
  getUserByUsername,
  createUser,
  createVideo,
  listCatalog,
  listAll,
  getVideo,
  setRestriction,
  getReaction,
  setReaction,
  listComments,
  addComment,
};
