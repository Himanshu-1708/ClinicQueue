import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

// One SQLite file holds everything. node:sqlite is built into Node, so nothing native has to be installed.

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS clinics (
  id INTEGER PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,                 -- single | poly | dental | eye | child | lab | physio | other
  about TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  area TEXT NOT NULL DEFAULT '',
  city TEXT NOT NULL DEFAULT '',
  lat REAL, lng REAL,
  phone TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',   -- pending | approved | rejected | suspended
  status_note TEXT NOT NULL DEFAULT '',
  settings TEXT NOT NULL DEFAULT '{}',
  display_key TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  clinic_id INTEGER REFERENCES clinics(id),
  doctor_id INTEGER REFERENCES doctors(id),
  name TEXT NOT NULL,
  login TEXT NOT NULL UNIQUE,         -- lower-case phone or e-mail
  pass_hash TEXT NOT NULL,
  role TEXT NOT NULL,                 -- platform_admin | owner | reception | doctor
  active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS auth_sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS doctors (
  id INTEGER PRIMARY KEY,
  clinic_id INTEGER NOT NULL REFERENCES clinics(id),
  name TEXT NOT NULL,
  speciality TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'doctor',      -- doctor | counter (lab / vaccination / vitals desk)
  queue_mode TEXT NOT NULL DEFAULT 'tokens', -- tokens | slots | hybrid
  slot_minutes INTEGER NOT NULL DEFAULT 15,
  hybrid_walkin_every INTEGER NOT NULL DEFAULT 2, -- hybrid: free gap after every N booked slots
  token_limit INTEGER,                      -- per session, NULL = no limit
  avg_minutes REAL NOT NULL DEFAULT 8,
  servers INTEGER NOT NULL DEFAULT 1,       -- doctors sharing this one queue
  active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS visit_types (
  id INTEGER PRIMARY KEY,
  clinic_id INTEGER NOT NULL REFERENCES clinics(id),
  name TEXT NOT NULL,
  minutes REAL NOT NULL,
  quick INTEGER NOT NULL DEFAULT 0,          -- short visits that may be interleaved ("only showing reports")
  online INTEGER NOT NULL DEFAULT 1,         -- patients may pick it online
  active INTEGER NOT NULL DEFAULT 1,
  sort INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS schedules (
  id INTEGER PRIMARY KEY,
  doctor_id INTEGER NOT NULL REFERENCES doctors(id),
  weekday INTEGER NOT NULL,                 -- 0 Sun … 6 Sat
  start TEXT NOT NULL,                      -- HH:MM IST
  end TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT ''
);

-- planned leave / holidays / substitutes, set in advance
CREATE TABLE IF NOT EXISTS exceptions (
  id INTEGER PRIMARY KEY,
  clinic_id INTEGER NOT NULL REFERENCES clinics(id),
  doctor_id INTEGER REFERENCES doctors(id),  -- NULL = whole clinic (holiday)
  date TEXT NOT NULL,
  kind TEXT NOT NULL,                        -- leave | holiday | substitute
  substitute TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY,
  clinic_id INTEGER NOT NULL REFERENCES clinics(id),
  doctor_id INTEGER NOT NULL REFERENCES doctors(id),
  schedule_id INTEGER,
  date TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  planned_start INTEGER NOT NULL,
  planned_end INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'scheduled', -- scheduled | running | break | away | ended | cancelled
  eta INTEGER,                              -- doctor's new expected arrival when late
  late_note TEXT NOT NULL DEFAULT '',
  break_until INTEGER,
  away_note TEXT NOT NULL DEFAULT '',
  stop_new INTEGER NOT NULL DEFAULT 0,
  token_limit INTEGER,
  next_token INTEGER NOT NULL DEFAULT 1,
  substitute TEXT NOT NULL DEFAULT '',
  servers INTEGER NOT NULL DEFAULT 1,
  cancel_note TEXT NOT NULL DEFAULT '',
  cancel_by_leave INTEGER NOT NULL DEFAULT 0,  -- cancelled because of planned leave / holiday (reopens if the leave is removed)
  actual_start INTEGER,
  actual_end INTEGER,
  arrival_reminded INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  UNIQUE (doctor_id, date, planned_start)
);

CREATE TABLE IF NOT EXISTS visits (
  id INTEGER PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE,
  session_id INTEGER NOT NULL REFERENCES sessions(id),
  clinic_id INTEGER NOT NULL REFERENCES clinics(id),
  token INTEGER NOT NULL,
  slot_at INTEGER,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  age INTEGER,
  visit_type_id INTEGER REFERENCES visit_types(id),
  source TEXT NOT NULL,                      -- online | walkin | qr
  priority INTEGER NOT NULL DEFAULT 0,       -- 0 normal | 1 priority | 2 urgent
  priority_note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL,                      -- waiting | called | in_consult | parked | done | no_show | cancelled | moved
  order_key REAL NOT NULL,
  misses INTEGER NOT NULL DEFAULT 0,
  travel_minutes INTEGER,
  joined_at INTEGER NOT NULL,
  arrived_at INTEGER,
  called_at INTEGER,
  call_count INTEGER NOT NULL DEFAULT 0,
  started_at INTEGER,
  ended_at INTEGER,
  parked_at INTEGER,
  park_note TEXT NOT NULL DEFAULT '',
  served_by TEXT NOT NULL DEFAULT '',
  estimate_at_join REAL,
  carried_from INTEGER,                      -- visit id this one was carried / transferred from
  end_reason TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL DEFAULT 1,
  UNIQUE (session_id, token)
);
CREATE INDEX IF NOT EXISTS visits_session ON visits(session_id, status);
CREATE INDEX IF NOT EXISTS visits_phone ON visits(clinic_id, phone);

CREATE TABLE IF NOT EXISTS push_subs (
  id INTEGER PRIMARY KEY,
  visit_id INTEGER NOT NULL REFERENCES visits(id),
  endpoint TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (visit_id, endpoint)
);

-- one row per alert already sent, so nobody gets the same alert twice
CREATE TABLE IF NOT EXISTS alerts_sent (
  visit_id INTEGER NOT NULL,
  key TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (visit_id, key)
);

-- the patient-visible message feed of a token page (also what push notifications carry)
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  visit_id INTEGER NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_visit ON messages(visit_id);

CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY,
  clinic_id INTEGER,
  session_id INTEGER,
  visit_id INTEGER,
  user_id INTEGER,
  who TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  public_note TEXT NOT NULL DEFAULT '',     -- shown to everyone in the queue ("1 urgent patient added")
  after_version INTEGER,
  undo TEXT,                                -- JSON snapshot to restore, NULL if not undoable
  undone INTEGER NOT NULL DEFAULT 0,
  at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_session ON audit(session_id, id);

CREATE TABLE IF NOT EXISTS otp_codes (
  phone TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  tries INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- "come back with report": the patient returns to the same doctor within N days as a short visit, without
-- waiting in the full line again
CREATE TABLE IF NOT EXISTS report_passes (
  id INTEGER PRIMARY KEY,
  public_id TEXT NOT NULL UNIQUE,
  clinic_id INTEGER NOT NULL REFERENCES clinics(id),
  doctor_id INTEGER NOT NULL REFERENCES doctors(id),
  from_visit_id INTEGER NOT NULL REFERENCES visits(id),
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',      -- active | used | expired
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,                -- before leave days are added back
  used_visit_id INTEGER,
  reminded INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS passes_clinic ON report_passes(clinic_id, status);
`;

export type Row = Record<string, SQLInputValue>;

const MIGRATIONS = [
  "ALTER TABLE sessions ADD COLUMN cancel_by_leave INTEGER NOT NULL DEFAULT 0",
  "ALTER TABLE visits ADD COLUMN pass_id INTEGER",
];

let db: DatabaseSync | null = null;

export function openDb(file: string): DatabaseSync {
  if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
  db = new DatabaseSync(file);
  db.exec(SCHEMA);
  // columns added after the first version; adding an existing column fails harmlessly
  for (const sql of MIGRATIONS) { try { db.exec(sql); } catch { /* already there */ } }
  return db;
}
export function closeDb(): void {
  db?.close();
  db = null;
}
function conn(): DatabaseSync {
  if (!db) throw new Error("database not open");
  return db;
}

export function get<T>(sql: string, ...params: SQLInputValue[]): T | undefined {
  return conn().prepare(sql).get(...params) as T | undefined;
}
export function all<T>(sql: string, ...params: SQLInputValue[]): T[] {
  return conn().prepare(sql).all(...params) as T[];
}
export function run(sql: string, ...params: SQLInputValue[]): { changes: number; id: number } {
  const r = conn().prepare(sql).run(...params);
  return { changes: Number(r.changes), id: Number(r.lastInsertRowid) };
}

let depth = 0;
/** Run fn inside one transaction (nested calls join the outer one). */
export function tx<T>(fn: () => T): T {
  if (depth > 0) return fn();
  const c = conn();
  c.exec("BEGIN IMMEDIATE");
  depth++;
  try {
    const out = fn();
    c.exec("COMMIT");
    return out;
  } catch (e) {
    c.exec("ROLLBACK");
    throw e;
  } finally {
    depth--;
  }
}

export function kvGet(key: string): string | undefined {
  return get<{ value: string }>("SELECT value FROM kv WHERE key = ?", key)?.value;
}
export function kvSet(key: string, value: string): void {
  run("INSERT INTO kv(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, value);
}
