import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS teachers (
  id         INTEGER PRIMARY KEY,
  key_hash   TEXT NOT NULL UNIQUE,
  name       TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS classes (
  id         INTEGER PRIMARY KEY,
  code       TEXT NOT NULL UNIQUE,
  name       TEXT NOT NULL,
  teacher_id INTEGER NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
  is_open    INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_classes_teacher ON classes(teacher_id);

CREATE TABLE IF NOT EXISTS responses (
  id           INTEGER PRIMARY KEY,
  class_id     INTEGER NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
  receipt_hash TEXT NOT NULL,
  streaming    INTEGER NOT NULL,
  scrolling    INTEGER NOT NULL,
  videocalls   INTEGER NOT NULL,
  co2_g        REAL NOT NULL,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  UNIQUE (class_id, receipt_hash)
);
`;

const SCHEMA_ACCOUNTS = `
CREATE UNIQUE INDEX IF NOT EXISTS idx_teachers_email ON teachers(email) WHERE email IS NOT NULL;

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  teacher_id INTEGER NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_teacher ON sessions(teacher_id);

CREATE TABLE IF NOT EXISTS email_tokens (
  token_hash TEXT PRIMARY KEY,
  teacher_id INTEGER NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
  purpose    TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  id     INTEGER PRIMARY KEY,
  at     TEXT NOT NULL,
  actor  TEXT NOT NULL,
  action TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT ''
);
`;

// Konten mit E-Mail/Passwort. Alte Schlüssel-Konten bleiben als status 'legacy' erhalten (kein Login mehr).
const NEW_TEACHER_COLUMNS = [
  ['email', 'TEXT'],
  ['password_hash', 'TEXT'],
  ['status', "TEXT NOT NULL DEFAULT 'legacy'"],
  ['email_verified_at', 'TEXT'],
  ['approved_at', 'TEXT'],
  ['newsletter', 'INTEGER NOT NULL DEFAULT 0'],
  ['newsletter_at', 'TEXT'],
  ['role', "TEXT NOT NULL DEFAULT 'teacher'"], // 'teacher' oder 'owner' (Inhaber)
];

export function openDb(file) {
  if (file !== ':memory:') {
    const dir = path.dirname(file);
    fs.mkdirSync(dir, { recursive: true });
    // Falls der Ordner versehentlich öffentlich ausgeliefert wird: Apache darf nichts herausgeben.
    try {
      fs.writeFileSync(
        path.join(dir, '.htaccess'),
        '<IfModule mod_authz_core.c>\nRequire all denied\n</IfModule>\n<IfModule !mod_authz_core.c>\nDeny from all\n</IfModule>\n',
        { flag: 'wx' },
      );
    } catch {}
  }
  const db = new DatabaseSync(file);
  db.exec(SCHEMA);
  const have = new Set(db.prepare('PRAGMA table_info(teachers)').all().map((c) => c.name));
  for (const [name, def] of NEW_TEACHER_COLUMNS) if (!have.has(name)) db.exec(`ALTER TABLE teachers ADD COLUMN ${name} ${def}`);
  db.exec(SCHEMA_ACCOUNTS);
  return db;
}
