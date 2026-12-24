// Staff logins, clinic sign-up and approval, clinic setup (doctors, timetable, visit types, staff, leave), reports (A-*, R-STAFF).

import { randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { writeFileSync } from "node:fs";
import { all, get, run, tx } from "./db.ts";
import { addDays, isDate, isHHMM, istDate, istHour, MIN, now } from "./time.ts";
import { applyExceptions, cancelSession, ensureSessions } from "./sessions.ts";
import { audit, cleanText, clinicById, doctorById, normPhone, randomId, type Actor } from "./common.ts";
import { changed } from "./notify.ts";
import { otpProvider } from "./otp.ts";
import { DEFAULT_SETTINGS, fail, readSettings, type Clinic, type Doctor, type Role, type Settings, type User } from "./types.ts";

// ------------------------------------------------------------------ passwords and logins

export function hashPassword(pw: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(pw, salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt$${salt.toString("base64")}$${hash.toString("base64")}`;
}
export function checkPassword(pw: string, stored: string): boolean {
  const [kind, salt, hash] = stored.split("$");
  if (kind !== "scrypt" || !salt || !hash) return false;
  const want = Buffer.from(hash, "base64");
  const got = scryptSync(pw, Buffer.from(salt, "base64"), want.length, { N: 16384, r: 8, p: 1 });
  return timingSafeEqual(want, got);
}
function normLogin(raw: unknown): string {
  const s = String(raw ?? "").trim().toLowerCase();
  if (/^[\d\s+()-]+$/.test(s)) return normPhone(s);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) fail(400, "bad_login", "Use a 10-digit mobile number or an e-mail address to log in.");
  return s;
}
function checkNewPassword(pw: unknown): string {
  const s = String(pw ?? "");
  if (s.length < 8) fail(400, "weak_password", "Password must be at least 8 characters.");
  return s;
}

const SESSION_DAYS = 30;
const failedLogins = new Map<string, { n: number; until: number }>();

export function login(loginRaw: unknown, password: unknown): { token: string; user: User } {
  const key = String(loginRaw ?? "").trim().toLowerCase();
  const lock = failedLogins.get(key);
  if (lock && lock.until > now()) fail(429, "locked", "Too many wrong passwords. Please wait 10 minutes.");
  let user: User | undefined;
  try { user = get<User>("SELECT * FROM users WHERE login = ? AND active = 1", normLogin(loginRaw)); } catch { user = undefined; }
  if (!user || !checkPassword(String(password ?? ""), user.pass_hash)) {
    const n = (lock?.n ?? 0) + 1;
    failedLogins.set(key, { n, until: n >= 5 ? now() + 10 * MIN : 0 });
    fail(401, "bad_login", "Wrong login or password.");
  }
  failedLogins.delete(key);
  const token = randomId(32);
  run("INSERT INTO auth_sessions(token, user_id, expires_at) VALUES(?,?,?)", token, user!.id, now() + SESSION_DAYS * 24 * 60 * MIN);
  return { token, user: user! };
}
export function logout(token: string): void {
  run("DELETE FROM auth_sessions WHERE token = ?", token);
}
export function userByToken(token: string | undefined): User | null {
  if (!token) return null;
  const u = get<User>(
    "SELECT u.* FROM auth_sessions a JOIN users u ON u.id = a.user_id WHERE a.token = ? AND a.expires_at > ? AND u.active = 1", token, now());
  return u ?? null;
}
export function actorOf(u: User): Actor {
  return { userId: u.id, who: `${u.name} (${u.role})` };
}

/** The platform admin is created on first start; its password is written to data/ADMIN_PASSWORD.txt once. */
export function ensurePlatformAdmin(dataDir: string): void {
  if (get("SELECT id FROM users WHERE role = 'platform_admin'")) return;
  const login = (process.env.ADMIN_LOGIN || "admin@clinicqueue.local").toLowerCase();
  const pw = process.env.ADMIN_PASSWORD || randomId(9);
  run("INSERT INTO users(name, login, pass_hash, role, created_at) VALUES(?,?,?,?,?)", "Platform admin", login, hashPassword(pw), "platform_admin", now());
  if (!process.env.ADMIN_PASSWORD) {
    writeFileSync(`${dataDir}/ADMIN_PASSWORD.txt`, `Platform admin login: ${login}\nPassword: ${pw}\nChange it after the first login.\n`);
    console.log(`\n  Platform admin created: ${login} — password saved in ${dataDir}/ADMIN_PASSWORD.txt\n`);
  }
}

export function changePassword(u: User, oldPw: unknown, newPw: unknown): void {
  if (!checkPassword(String(oldPw ?? ""), u.pass_hash)) fail(400, "bad_password", "Current password is wrong.");
  run("UPDATE users SET pass_hash = ? WHERE id = ?", hashPassword(checkNewPassword(newPw)), u.id);
  run("DELETE FROM auth_sessions WHERE user_id = ?", u.id);
}

// ------------------------------------------------------------------ permissions

export function canManageClinic(u: User, clinicId: number): boolean {
  return u.role === "platform_admin" || (u.clinic_id === clinicId && u.role === "owner");
}
export function canRunQueue(u: User, clinicId: number, doctorId: number): boolean {
  if (u.role === "platform_admin") return true;
  if (u.clinic_id !== clinicId) return false;
  if (u.role === "owner" || u.role === "reception") return true;
  return u.role === "doctor" && (u.doctor_id === null || u.doctor_id === doctorId);
}

// ------------------------------------------------------------------ clinic sign-up (A-SIGNUP)

export const CLINIC_KINDS: Record<string, { label: string; types: [string, number, boolean][]; counter?: boolean }> = {
  single: { label: "Single-doctor clinic", types: [["New consultation", 10, false], ["Follow-up", 6, false], ["Showing reports", 3, true]] },
  poly: { label: "Polyclinic / multi-speciality", types: [["New consultation", 12, false], ["Follow-up", 7, false], ["Showing reports", 3, true]] },
  dental: { label: "Dental clinic", types: [["Check-up", 15, false], ["Cleaning", 25, false], ["Filling", 30, false], ["Root canal", 45, false], ["Follow-up", 10, false]] },
  eye: { label: "Eye clinic", types: [["Eye test", 15, false], ["Consultation", 10, false], ["Follow-up", 6, false], ["Showing reports", 3, true]] },
  child: { label: "Children's clinic", types: [["Consultation", 10, false], ["Vaccination", 5, true], ["Follow-up", 6, false], ["Showing reports", 3, true]] },
  physio: { label: "Physiotherapy", types: [["Assessment", 20, false], ["Therapy session", 30, false]] },
  lab: { label: "Diagnostic lab / sample collection", types: [["Blood / urine sample", 4, false], ["Report collection", 2, true]], counter: true },
  other: { label: "Other", types: [["Consultation", 10, false], ["Follow-up", 6, false]] },
};

function slugify(s: string): string {
  return s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "clinic";
}

export function signupClinic(input: Record<string, unknown>): { clinic: Clinic; owner: User } {
  return tx(() => {
    const name = cleanText(input.name, 80, "the clinic name");
    const kind = String(input.kind ?? "single");
    if (!CLINIC_KINDS[kind]) fail(400, "bad_kind", "Please choose a clinic type.");
    const area = cleanText(input.area, 60, "the area / locality");
    const city = cleanText(input.city, 40, "the city");
    const address = cleanText(input.address, 200, "the address");
    const phone = normPhone(input.phone || fail(400, "missing", "Please enter the clinic's phone number."));
    const ownerName = cleanText(input.ownerName, 60, "your name");
    const login = normLogin(input.login);
    const pw = checkNewPassword(input.password);
    if (get("SELECT id FROM users WHERE login = ?", login)) fail(409, "login_taken", "An account with this login already exists. Please log in instead.");
    const lat = input.lat === undefined || input.lat === null || input.lat === "" ? null : Number(input.lat);
    const lng = input.lng === undefined || input.lng === null || input.lng === "" ? null : Number(input.lng);
    let slug = slugify(`${name} ${area}`);
    for (let i = 2; get("SELECT id FROM clinics WHERE slug = ?", slug); i++) slug = `${slugify(`${name} ${area}`)}-${i}`;
    const c = run(
      `INSERT INTO clinics(slug, name, kind, about, address, area, city, lat, lng, phone, status, settings, display_key, created_at)
       VALUES(?,?,?,?,?,?,?,?,?,?, 'pending', '{}', ?, ?)`,
      slug, name, kind, cleanText(input.about, 400, "", false), address, area, city,
      Number.isFinite(lat) ? lat : null, Number.isFinite(lng) ? lng : null, phone, randomId(18), now());
    CLINIC_KINDS[kind].types.forEach(([n, m, q], i) =>
      run("INSERT INTO visit_types(clinic_id, name, minutes, quick, sort) VALUES(?,?,?,?,?)", c.id, n, m, q ? 1 : 0, i));
    const u = run("INSERT INTO users(clinic_id, name, login, pass_hash, role, created_at) VALUES(?,?,?,?, 'owner', ?)",
      c.id, ownerName, login, hashPassword(pw), now());
    // first doctor (often the owner) so a single-doctor clinic is ready at once
    const docName = cleanText(input.doctorName, 60, "", false);
    if (docName) {
      run("INSERT INTO doctors(clinic_id, name, speciality, kind) VALUES(?,?,?,?)", c.id, docName,
        cleanText(input.speciality, 60, "", false), CLINIC_KINDS[kind].counter ? "counter" : "doctor");
    }
    audit({ clinicId: c.id, actor: { userId: u.id, who: ownerName }, action: "clinic.signup" });
    return { clinic: clinicById(c.id), owner: get<User>("SELECT * FROM users WHERE id = ?", u.id)! };
  });
}

/** Platform admin approves / rejects / suspends a clinic (A-VERIFY). */
export function setClinicStatus(clinicId: number, status: string, note: string, actor: Actor): Clinic {
  if (!["approved", "rejected", "suspended", "pending"].includes(status)) fail(400, "bad_status", "Unknown status.");
  run("UPDATE clinics SET status = ?, status_note = ? WHERE id = ?", status, note.slice(0, 200), clinicId);
  audit({ clinicId, actor, action: `clinic.${status}`, detail: note });
  changed(clinicId, null);
  return clinicById(clinicId);
}

export function updateClinic(clinicId: number, input: Record<string, unknown>, actor: Actor): Clinic {
  const c = clinicById(clinicId);
  const lat = input.lat === undefined ? c.lat : input.lat === null || input.lat === "" ? null : Number(input.lat);
  const lng = input.lng === undefined ? c.lng : input.lng === null || input.lng === "" ? null : Number(input.lng);
  run("UPDATE clinics SET name = ?, about = ?, address = ?, area = ?, city = ?, phone = ?, lat = ?, lng = ? WHERE id = ?",
    input.name !== undefined ? cleanText(input.name, 80, "the clinic name") : c.name,
    input.about !== undefined ? cleanText(input.about, 400, "", false) : c.about,
    input.address !== undefined ? cleanText(input.address, 200, "the address") : c.address,
    input.area !== undefined ? cleanText(input.area, 60, "the area") : c.area,
    input.city !== undefined ? cleanText(input.city, 40, "the city") : c.city,
    input.phone !== undefined ? normPhone(input.phone) : c.phone,
    Number.isFinite(lat) ? lat : null, Number.isFinite(lng) ? lng : null, clinicId);
  audit({ clinicId, actor, action: "clinic.update" });
  changed(clinicId, null);
  return clinicById(clinicId);
}

/** Clinic queue rules (A-SETTINGS). Only known keys with valid values are stored. */
export function updateSettings(clinicId: number, input: Record<string, unknown>, actor: Actor): Settings {
  const cur = readSettings(clinicById(clinicId));
  const next: Settings = { ...cur };
  const num = (k: keyof Settings, lo: number, hi: number, int = true) => {
    if (input[k] === undefined) return;
    const v = Number(input[k]);
    if (!Number.isFinite(v) || v < lo || v > hi) fail(400, "bad_setting", `"${k}" must be between ${lo} and ${hi}.`);
    (next as unknown as Record<string, unknown>)[k] = int ? Math.round(v) : v;
  };
  const bool = (k: keyof Settings) => { if (input[k] !== undefined) (next as unknown as Record<string, unknown>)[k] = !!input[k]; };
  const pick = (k: keyof Settings, ok: string[]) => {
    if (input[k] === undefined) return;
    if (!ok.includes(String(input[k]))) fail(400, "bad_setting", `"${k}" must be one of ${ok.join(", ")}.`);
    (next as unknown as Record<string, unknown>)[k] = String(input[k]);
  };
  bool("remote_booking"); num("remote_share", 0, 1, false); num("booking_opens_hours", 0, 24 * 7); num("tokens_per_phone", 1, 10);
  num("grace_minutes", 0, 60); num("move_back_places", 0, 50); num("max_misses", 1, 5); pick("not_arrived", ["call", "pass"]);
  pick("priority_mode", ["front", "after"]); num("priority_after", 0, 20); num("quick_every", 0, 20);
  pick("leftover", ["carry", "cancel"]); pick("token_reset", ["session", "day"]); num("noarrive_minutes", 5, 120);
  num("park_return_after", 0, 10); bool("require_otp"); bool("show_names_on_display");
  num("report_pass_days", 1, 60); num("report_after", 0, 20); num("retention_days", 30, 730);
  if (input.alert_ahead !== undefined) {
    const arr = Array.isArray(input.alert_ahead) ? input.alert_ahead.map(Number) : [];
    if (arr.length > 4 || arr.some((n) => !Number.isInteger(n) || n < 1 || n > 50)) fail(400, "bad_setting", "Alerts: up to 4 numbers between 1 and 50.");
    next.alert_ahead = [...new Set(arr)].sort((a, b) => b - a);
  }
  if (next.require_otp && otpProvider() === "off") fail(400, "otp_off", "Phone OTP needs an SMS service, which is switched off on this system (it would cost money).");
  const changedKeys = (Object.keys(next) as (keyof Settings)[]).filter((k) => JSON.stringify(next[k]) !== JSON.stringify(DEFAULT_SETTINGS[k]));
  const store = Object.fromEntries(changedKeys.map((k) => [k, next[k]]));
  run("UPDATE clinics SET settings = ? WHERE id = ?", JSON.stringify(store), clinicId);
  audit({ clinicId, actor, action: "clinic.settings", detail: JSON.stringify(input) });
  changed(clinicId, null);
  return next;
}

// ------------------------------------------------------------------ doctors, timetable, visit types

export function saveDoctor(clinicId: number, input: Record<string, unknown>, actor: Actor): Doctor {
  const id = input.id ? Number(input.id) : null;
  const name = cleanText(input.name, 60, "the doctor's name");
  const mode = String(input.queueMode ?? "tokens");
  if (!["tokens", "slots", "hybrid"].includes(mode)) fail(400, "bad_mode", "Queue type must be tokens, slots or hybrid.");
  const kind = input.kind === "counter" ? "counter" : "doctor";
  const slot = Math.min(120, Math.max(5, Math.round(Number(input.slotMinutes ?? 15)) || 15));
  const every = Math.min(10, Math.max(1, Math.round(Number(input.hybridWalkinEvery ?? 2)) || 2));
  const limit = input.tokenLimit === undefined || input.tokenLimit === null || input.tokenLimit === "" ? null : Math.max(1, Math.round(Number(input.tokenLimit)));
  const avg = Math.min(120, Math.max(1, Number(input.avgMinutes ?? 8) || 8));
  const servers = Math.min(6, Math.max(1, Math.round(Number(input.servers ?? 1)) || 1));
  const spec = cleanText(input.speciality, 60, "", false);
  let docId: number;
  if (id) {
    const d = doctorById(id);
    if (d.clinic_id !== clinicId) fail(404, "no_doctor", "Doctor not found");
    run(`UPDATE doctors SET name = ?, speciality = ?, kind = ?, queue_mode = ?, slot_minutes = ?, hybrid_walkin_every = ?, token_limit = ?,
         avg_minutes = ?, servers = ?, active = ? WHERE id = ?`,
      name, spec, kind, mode, slot, every, limit, avg, servers, input.active === false ? 0 : 1, id);
    // future sessions without patients pick up the new limit / servers
    run("UPDATE sessions SET token_limit = ?, servers = ? WHERE doctor_id = ? AND status = 'scheduled' AND planned_start > ?", limit, servers, id, now());
    docId = id;
  } else {
    docId = run(`INSERT INTO doctors(clinic_id, name, speciality, kind, queue_mode, slot_minutes, hybrid_walkin_every, token_limit, avg_minutes, servers, sort)
                 VALUES(?,?,?,?,?,?,?,?,?,?, (SELECT COALESCE(MAX(sort),0)+1 FROM doctors WHERE clinic_id = ?))`,
      clinicId, name, spec, kind, mode, slot, every, limit, avg, servers, clinicId).id;
  }
  audit({ clinicId, actor, action: id ? "doctor.update" : "doctor.add", detail: name });
  changed(clinicId, null);
  return doctorById(docId);
}

/** Replace a doctor's weekly timetable. Future sessions with no patients are rebuilt; ones with patients stay (D-SCHED). */
export function setSchedule(doctorId: number, rows: unknown, actor: Actor): void {
  const d = doctorById(doctorId);
  if (!Array.isArray(rows)) fail(400, "bad_schedule", "Timetable must be a list.");
  const clean = (rows as Record<string, unknown>[]).map((r) => {
    const wd = Number(r.weekday);
    if (!Number.isInteger(wd) || wd < 0 || wd > 6) fail(400, "bad_schedule", "Weekday must be 0–6.");
    if (!isHHMM(r.start) || !isHHMM(r.end)) fail(400, "bad_schedule", "Times must look like 09:30.");
    if (r.start === r.end) fail(400, "bad_schedule", "Start and end time cannot be the same.");
    return { weekday: wd, start: r.start as string, end: r.end as string, label: cleanText(r.label, 30, "", false) };
  });
  for (const a of clean) for (const b of clean)
    if (a !== b && a.weekday === b.weekday && a.start < b.end && b.start < a.end && a.start < a.end && b.start < b.end)
      fail(400, "overlap", "Two sittings on the same day overlap.");
  tx(() => {
    run(`DELETE FROM sessions WHERE doctor_id = ? AND status = 'scheduled' AND planned_start > ? AND schedule_id IS NOT NULL
         AND NOT EXISTS (SELECT 1 FROM visits v WHERE v.session_id = sessions.id)`, d.id, now());
    run("DELETE FROM schedules WHERE doctor_id = ?", d.id);
    for (const r of clean) run("INSERT INTO schedules(doctor_id, weekday, start, end, label) VALUES(?,?,?,?,?)", d.id, r.weekday, r.start, r.end, r.label);
    ensureSessions(d.clinic_id);
  });
  audit({ clinicId: d.clinic_id, actor, action: "doctor.schedule", detail: JSON.stringify(clean) });
  changed(d.clinic_id, null);
}

export function saveVisitType(clinicId: number, input: Record<string, unknown>, actor: Actor): void {
  const name = cleanText(input.name, 40, "the visit type name");
  const minutes = Math.min(240, Math.max(1, Number(input.minutes) || 0));
  if (!minutes) fail(400, "bad_minutes", "Please give the usual minutes for this visit.");
  if (input.id) {
    const id = Number(input.id);
    const r = run("UPDATE visit_types SET name = ?, minutes = ?, quick = ?, online = ?, active = ? WHERE id = ? AND clinic_id = ?",
      name, minutes, input.quick ? 1 : 0, input.online === false ? 0 : 1, input.active === false ? 0 : 1, id, clinicId);
    if (!r.changes) fail(404, "no_type", "Visit type not found");
  } else {
    run("INSERT INTO visit_types(clinic_id, name, minutes, quick, online, sort) VALUES(?,?,?,?,?, (SELECT COALESCE(MAX(sort),0)+1 FROM visit_types WHERE clinic_id = ?))",
      clinicId, name, minutes, input.quick ? 1 : 0, input.online === false ? 0 : 1, clinicId);
  }
  audit({ clinicId, actor, action: "visit_type.save", detail: name });
  changed(clinicId, null);
}

// ------------------------------------------------------------------ leave, holidays, substitutes (D-ABSENT, D-HOLIDAY, D-SUBST)

export function addException(clinicId: number, input: Record<string, unknown>, actor: Actor): void {
  const kind = String(input.kind);
  if (!["leave", "holiday", "substitute"].includes(kind)) fail(400, "bad_kind", "Choose leave, holiday or substitute.");
  const from = String(input.date ?? "");
  const to = String(input.to ?? input.date ?? "");
  if (!isDate(from) || !isDate(to) || to < from) fail(400, "bad_date", "Please choose valid dates.");
  if (to < istDate()) fail(400, "past", "Those dates are in the past.");
  const doctorId = input.doctorId ? Number(input.doctorId) : null;
  if (kind !== "holiday" && !doctorId) fail(400, "need_doctor", "Please choose the doctor.");
  if (doctorId && doctorById(doctorId).clinic_id !== clinicId) fail(404, "no_doctor", "Doctor not found");
  const substitute = kind === "substitute" ? cleanText(input.substitute, 60, "the substitute doctor's name") : "";
  const note = cleanText(input.note, 120, "", false);
  const days: string[] = [];
  for (let d = from; d <= to && days.length < 62; d = addDays(d, 1)) days.push(d);
  tx(() => {
    for (const d of days) {
      ensureSessions(clinicId, d, 1); // sessions must exist first, so the change below is noticed and patients are told
      run("INSERT INTO exceptions(clinic_id, doctor_id, date, kind, substitute, note, created_at) VALUES(?,?,?,?,?,?,?)",
        clinicId, doctorId, d, kind, substitute, note, now());
      applyExceptions(clinicId, d, true);
    }
  });
  audit({ clinicId, actor, action: `exception.${kind}`, detail: `${from}..${to} ${note}` });
}

export function removeException(clinicId: number, id: number, actor: Actor): void {
  const e = get<{ date: string }>("SELECT date FROM exceptions WHERE id = ? AND clinic_id = ?", id, clinicId) ?? fail(404, "no_ex", "Not found");
  run("DELETE FROM exceptions WHERE id = ?", id);
  applyExceptions(clinicId, e!.date, true);
  audit({ clinicId, actor, action: "exception.remove", detail: e!.date });
}

// ------------------------------------------------------------------ staff (R-STAFF)

export function saveStaff(clinicId: number, input: Record<string, unknown>, actor: Actor): void {
  const role = String(input.role) as Role;
  if (!["owner", "reception", "doctor"].includes(role)) fail(400, "bad_role", "Role must be owner, reception or doctor.");
  const doctorId = role === "doctor" && input.doctorId ? Number(input.doctorId) : null;
  if (doctorId && doctorById(doctorId).clinic_id !== clinicId) fail(404, "no_doctor", "Doctor not found");
  const name = cleanText(input.name, 60, "the name");
  if (input.id) {
    const id = Number(input.id);
    const u = get<User>("SELECT * FROM users WHERE id = ? AND clinic_id = ?", id, clinicId) ?? fail(404, "no_user", "Staff member not found");
    const active = input.active === false ? 0 : 1;
    if (u!.role === "owner" && (role !== "owner" || !active)) {
      const owners = get<{ n: number }>("SELECT COUNT(*) AS n FROM users WHERE clinic_id = ? AND role = 'owner' AND active = 1", clinicId)!.n;
      if (owners <= 1) fail(400, "last_owner", "A clinic must keep at least one owner.");
    }
    run("UPDATE users SET name = ?, role = ?, doctor_id = ?, active = ? WHERE id = ?", name, role, doctorId, active, id);
    if (input.password) run("UPDATE users SET pass_hash = ? WHERE id = ?", hashPassword(checkNewPassword(input.password)), id);
    if (!active) run("DELETE FROM auth_sessions WHERE user_id = ?", id);
  } else {
    const login = normLogin(input.login);
    if (get("SELECT id FROM users WHERE login = ?", login)) fail(409, "login_taken", "This login is already used.");
    run("INSERT INTO users(clinic_id, doctor_id, name, login, pass_hash, role, created_at) VALUES(?,?,?,?,?,?,?)",
      clinicId, doctorId, name, login, hashPassword(checkNewPassword(input.password)), role, now());
  }
  audit({ clinicId, actor, action: "staff.save", detail: `${name} (${role})` });
}

export function clinicSetup(clinicId: number) {
  const c = clinicById(clinicId);
  return {
    clinic: { ...c, settings: readSettings(c), checkinCode: c.display_key.slice(0, 8) },
    kinds: Object.fromEntries(Object.entries(CLINIC_KINDS).map(([k, v]) => [k, v.label])),
    doctors: all<Doctor>("SELECT * FROM doctors WHERE clinic_id = ? ORDER BY sort, id", clinicId).map((d) => ({
      ...d, schedule: all("SELECT weekday, start, end, label FROM schedules WHERE doctor_id = ? ORDER BY weekday, start", d.id),
    })),
    visitTypes: all("SELECT * FROM visit_types WHERE clinic_id = ? ORDER BY sort, id", clinicId),
    staff: all<User>("SELECT * FROM users WHERE clinic_id = ? ORDER BY role, name", clinicId)
      .map(({ pass_hash: _p, ...u }) => u),
    exceptions: all("SELECT e.*, d.name AS doctor FROM exceptions e LEFT JOIN doctors d ON d.id = e.doctor_id WHERE e.clinic_id = ? AND e.date >= ? ORDER BY e.date", clinicId, istDate()),
    otpAvailable: otpProvider() !== "off",
  };
}

export function cancelSessionByStaff(sessionId: number, note: string, carry: boolean, actor: Actor, expect?: number) {
  return cancelSession(sessionId, note || "Session cancelled by the clinic", actor, { notify: true, carry, expect });
}

// ------------------------------------------------------------------ reports (A-REPORTS, A-AUDIT)

export function reports(clinicId: number, fromRaw: unknown, toRaw: unknown) {
  const to = isDate(toRaw) ? (toRaw as string) : istDate();
  const from = isDate(fromRaw) ? (fromRaw as string) : addDays(to, -29);
  const rows = all<{
    doctor_id: number; doctor: string; date: string; status: string; source: string; end_reason: string; joined_at: number;
    arrived_at: number | null; called_at: number | null; started_at: number | null; ended_at: number | null; estimate_at_join: number | null;
    priority: number; misses: number; carried_from: number | null;
  }>(
    `SELECT s.doctor_id, d.name AS doctor, s.date, v.status, v.source, v.end_reason, v.joined_at, v.arrived_at, v.called_at, v.started_at,
            v.ended_at, v.estimate_at_join, v.priority, v.misses, v.carried_from
     FROM visits v JOIN sessions s ON s.id = v.session_id JOIN doctors d ON d.id = s.doctor_id
     WHERE v.clinic_id = ? AND s.date BETWEEN ? AND ?`, clinicId, from, to);
  const sessions = all<{ doctor_id: number; status: string; planned_start: number; actual_start: number | null; actual_end: number | null; planned_end: number }>(
    "SELECT doctor_id, status, planned_start, actual_start, actual_end, planned_end FROM sessions WHERE clinic_id = ? AND date BETWEEN ? AND ?", clinicId, from, to);
  const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10 : null);
  const median = (xs: number[]) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return Math.round(s[Math.floor(s.length / 2)] * 10) / 10; };
  const done = rows.filter((r) => r.status === "done" && r.called_at);
  const waitOf = (r: (typeof rows)[number]) => (r.called_at! - Math.max(r.joined_at, r.arrived_at ?? r.joined_at)) / MIN;
  const consultOf = (r: (typeof rows)[number]) => (r.ended_at! - (r.started_at ?? r.called_at!)) / MIN;
  const doctors = [...new Set(rows.map((r) => r.doctor_id))].map((id) => {
    const mine = rows.filter((r) => r.doctor_id === id);
    const md = mine.filter((r) => r.status === "done" && r.called_at && r.ended_at);
    const ss = sessions.filter((s) => s.doctor_id === id && s.actual_start);
    return {
      id, name: mine[0].doctor, patients: md.length,
      avgConsult: avg(md.map(consultOf)), medianWaitInClinic: median(md.filter((r) => r.arrived_at).map(waitOf)),
      noShows: mine.filter((r) => r.status === "no_show").length,
      avgLateStart: avg(ss.map((s) => Math.max(0, (s.actual_start! - s.planned_start) / MIN))),
      sessionsCancelled: sessions.filter((s) => s.doctor_id === id && s.status === "cancelled").length,
    };
  });
  const byHour = Array.from({ length: 24 }, (_, h) => ({ hour: h, patients: 0 }));
  for (const r of done) byHour[istHour(r.called_at!)].patients++;
  const byDate = new Map<string, number>();
  for (const r of done) byDate.set(r.date, (byDate.get(r.date) ?? 0) + 1);
  const est = done.filter((r) => r.estimate_at_join !== null && r.misses === 0 && r.priority < 2 && r.carried_from === null);
  const errs = est.map((r) => (r.called_at! - r.joined_at) / MIN - r.estimate_at_join!);
  const online = rows.filter((r) => r.source === "online");
  const startMs = Date.parse(from + "T00:00:00Z") - 330 * MIN, endMs = Date.parse(to + "T23:59:59Z") - 330 * MIN;
  const passes = get<{ given: number; used: number }>(
    `SELECT COUNT(*) AS given, SUM(CASE WHEN status = 'used' THEN 1 ELSE 0 END) AS used FROM report_passes
     WHERE clinic_id = ? AND created_at BETWEEN ? AND ?`, clinicId, startMs, endMs)!;
  const passWaits = all<{ w: number }>(
    `SELECT (v.called_at - MAX(v.joined_at, COALESCE(v.arrived_at, v.joined_at))) / 60000.0 AS w FROM visits v JOIN sessions s ON s.id = v.session_id
     WHERE v.clinic_id = ? AND v.pass_id IS NOT NULL AND v.called_at IS NOT NULL AND s.date BETWEEN ? AND ?`, clinicId, from, to).map((r) => r.w);
  return {
    from, to,
    reportPasses: { given: passes.given ?? 0, used: passes.used ?? 0, medianWait: median(passWaits) },
    totals: {
      tokens: rows.filter((r) => r.status !== "moved").length, seen: done.length,
      noShows: rows.filter((r) => r.status === "no_show").length, cancelled: rows.filter((r) => r.status === "cancelled").length,
      online: online.length, walkin: rows.filter((r) => r.source === "walkin").length, qr: rows.filter((r) => r.source === "qr").length,
      onlineNoShowRate: online.length ? Math.round((online.filter((r) => r.status === "no_show").length / online.length) * 100) : null,
      medianWaitInClinic: median(done.filter((r) => r.arrived_at).map(waitOf)),
      avgConsult: avg(done.filter((r) => r.ended_at).map(consultOf)),
      urgent: rows.filter((r) => r.priority === 2).length,
    },
    estimates: est.length ? {
      n: est.length,
      within10: Math.round((errs.filter((e) => Math.abs(e) <= 10).length / errs.length) * 100),
      medianAbsError: median(errs.map(Math.abs)),
      bias: avg(errs),
    } : null,
    doctors, byHour, byDate: [...byDate.entries()].sort().map(([date, patients]) => ({ date, patients })),
  };
}

export function auditLog(clinicId: number, limit = 200) {
  return all("SELECT at, who, action, detail, public_note, undone FROM audit WHERE clinic_id = ? ORDER BY id DESC LIMIT ?", clinicId, limit);
}
