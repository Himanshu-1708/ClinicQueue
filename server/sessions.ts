// Doctor sessions: created from the weekly timetable, and every doctor-side status change (cases D-*).

import { all, get, run, tx } from "./db.ts";
import { addDays, istClock, istDate, istToMs, istWeekdayOf, MIN, now } from "./time.ts";
import {
  audit, bumpSession, checkVersion, clinicById, doctorById, movePassTo, randomId, releasePassOf, sessionById, settingsOf,
  snapshot, visitsOf, type Actor, SYSTEM,
} from "./common.ts";
import { changed, tell } from "./notify.ts";
import { keyOf } from "./engine.ts";
import { ACTIVE_STATUSES, fail, type ExceptionRow, type Schedule, type Session, type Visit } from "./types.ts";

const ACTIVE_SQL = `('waiting','called','in_consult','parked')`;

/** Make sure sessions exist for the next `days` days from the timetable, with leave / holidays applied (D-SCHED, D-ABSENT). */
export function ensureSessions(clinicId: number, from: string = istDate(), days = 7): void {
  const doctors = all<{ id: number; token_limit: number | null; servers: number }>(
    "SELECT id, token_limit, servers FROM doctors WHERE clinic_id = ? AND active = 1", clinicId);
  tx(() => {
    for (let i = 0; i < days; i++) {
      const date = addDays(from, i);
      const wd = istWeekdayOf(date);
      for (const d of doctors) {
        const scheds = all<Schedule>("SELECT * FROM schedules WHERE doctor_id = ? AND weekday = ?", d.id, wd);
        for (const sc of scheds) {
          const start = istToMs(date, sc.start);
          let end = istToMs(date, sc.end);
          if (end <= start) end += 24 * 60 * MIN; // night session past midnight
          run(
            `INSERT OR IGNORE INTO sessions(clinic_id, doctor_id, schedule_id, date, label, planned_start, planned_end, token_limit, servers)
             VALUES(?,?,?,?,?,?,?,?,?)`,
            clinicId, d.id, sc.id, date, sc.label, start, end, d.token_limit, d.servers);
        }
      }
      applyExceptions(clinicId, date, false);
    }
  });
}

/** Apply leave / holiday / substitute entries to the sessions of one date; notify booked patients if asked (D-ABSENT, D-SUBST, D-HOLIDAY). */
export function applyExceptions(clinicId: number, date: string, notify: boolean): void {
  const ex = all<ExceptionRow>("SELECT * FROM exceptions WHERE clinic_id = ? AND date = ?", clinicId, date);
  const sessions = all<Session>("SELECT * FROM sessions WHERE clinic_id = ? AND date = ?", clinicId, date);
  let any = false;
  for (const s of sessions) {
    const mine = ex.filter((e) => e.doctor_id === null || e.doctor_id === s.doctor_id);
    const off = mine.find((e) => e.kind === "leave" || e.kind === "holiday");
    const sub = mine.find((e) => e.kind === "substitute");
    if (off && s.status === "scheduled" && s.actual_start === null) {
      const note = off.kind === "holiday" ? `Clinic closed${off.note ? ": " + off.note : ""}` : `Doctor on leave${off.note ? ": " + off.note : ""}`;
      cancelSession(s.id, note, SYSTEM, { notify, carry: false });
      run("UPDATE sessions SET cancel_by_leave = 1 WHERE id = ?", s.id);
      any = true;
    } else if (!off && s.status === "cancelled" && s.cancel_by_leave) {
      // leave was removed again: reopen the session (patients whose tokens were cancelled are not re-added)
      if (s.planned_end > now()) {
        run("UPDATE sessions SET status = 'scheduled', cancel_note = '', cancel_by_leave = 0, actual_end = NULL WHERE id = ?", s.id);
        bumpSession(s.id);
        any = true;
      }
    }
    const subName = sub?.substitute ?? "";
    if (subName !== s.substitute && !(off && s.status === "cancelled")) {
      any = true;
      run("UPDATE sessions SET substitute = ? WHERE id = ?", subName, s.id);
      bumpSession(s.id);
      if (notify && subName) {
        const doc = doctorById(s.doctor_id);
        for (const v of activeVisits(s.id))
          tell(v.id, "substitute", "Different doctor this session",
            `${subName} will see patients instead of ${doc.name}. You can keep or cancel your token.`);
      }
    }
  }
  // only announce real changes: pages reload on every announcement, and reloading runs this function again
  if (any) changed(clinicId, null);
}

/** Today's and upcoming sessions of a clinic (materialised first). */
export function sessionsOf(clinicId: number, from = istDate(), days = 7): Session[] {
  ensureSessions(clinicId, from, days);
  return all<Session>(
    "SELECT * FROM sessions WHERE clinic_id = ? AND date >= ? AND date < ? ORDER BY planned_start, doctor_id",
    clinicId, from, addDays(from, days));
}

/** One sitting per doctor that matters right now: running, else the next one that isn't over, else the day's last. */
export function relevantPerDoctor(list: Session[]): Session[] {
  const t = now();
  const byDoc = new Map<number, Session[]>();
  for (const s of list) byDoc.set(s.doctor_id, [...(byDoc.get(s.doctor_id) ?? []), s]);
  return [...byDoc.values()].map((l) =>
    l.find((s) => ["running", "break", "away"].includes(s.status)) ??
    l.find((s) => s.planned_end > t && s.status !== "ended") ??
    l[l.length - 1]);
}

export function activeVisits(sessionId: number): Visit[] {
  return all<Visit>(`SELECT * FROM visits WHERE session_id = ? AND status IN ${ACTIVE_SQL} ORDER BY order_key`, sessionId);
}

function notifyAll(sessionId: number, kind: string, title: string, body: string): void {
  for (const v of activeVisits(sessionId)) tell(v.id, kind, title, body);
}

function guardOpen(s: Session): void {
  if (s.status === "ended") fail(409, "ended", "This session has already ended.");
  if (s.status === "cancelled") fail(409, "cancelled", "This session was cancelled.");
}

type SessionAction = "arrive" | "late" | "break" | "away" | "resume" | "stop_new" | "allow_new" | "servers" | "limit";

/** One doctor-status change. Returns the updated session. */
export function sessionAction(
  sessionId: number,
  action: SessionAction,
  actor: Actor,
  opts: { minutes?: number; eta?: number; note?: string; value?: number | null; expect?: number } = {},
): Session {
  return tx(() => {
    const s = sessionById(sessionId);
    checkVersion(s, opts.expect);
    guardOpen(s);
    const snap = snapshot(s.id);
    const doc = doctorById(s.doctor_id);
    const who = s.substitute || doc.name;
    const t = now();
    let publicNote = "";
    switch (action) {
      case "arrive": { // D-ARRIVED
        if (s.status === "running") fail(409, "already", "Already marked as arrived.");
        run("UPDATE sessions SET status = 'running', actual_start = COALESCE(actual_start, ?), break_until = NULL, away_note = '' WHERE id = ?", t, s.id);
        if (s.status === "scheduled") notifyAll(s.id, "arrived", `${who} has arrived`, "The queue has started moving. Your wait time is now live.");
        else notifyAll(s.id, "resumed", `${who} is back`, "The queue is moving again.");
        publicNote = s.status === "scheduled" ? `${who} arrived at ${istClock(t)}` : `${who} is back`;
        break;
      }
      case "late": { // D-LATE
        if (s.status !== "scheduled") fail(409, "not_scheduled", "The doctor has already started this session.");
        const eta = opts.eta ?? Math.max(t, s.eta ?? s.planned_start) + (opts.minutes ?? 15) * MIN;
        if (eta <= t) fail(400, "bad_eta", "The new arrival time must be in the future.");
        const note = (opts.note ?? "").slice(0, 120);
        run("UPDATE sessions SET eta = ?, late_note = ? WHERE id = ?", eta, note, s.id);
        notifyAll(s.id, "late", `${who} is running late`,
          `Expected now at ${istClock(eta)}${note ? ` (${note})` : ""}. Your wait time has been updated — no need to come early.`);
        publicNote = `Doctor expected at ${istClock(eta)}`;
        break;
      }
      case "break": { // D-BREAK
        if (s.status !== "running") fail(409, "not_running", "A break can only start while the doctor is seeing patients.");
        const mins = Math.min(180, Math.max(1, opts.minutes ?? 15));
        const until = t + mins * MIN;
        run("UPDATE sessions SET status = 'break', break_until = ? WHERE id = ?", until, s.id);
        notifyAll(s.id, "break", `Short break until ${istClock(until)}`, "The doctor is taking a short break. Your wait time includes it.");
        publicNote = `Break until ${istClock(until)}`;
        break;
      }
      case "away": { // D-EMERG
        if (s.status !== "running" && s.status !== "break") fail(409, "not_running", "The doctor is not in the session.");
        const note = (opts.note ?? "Called away for an emergency").slice(0, 120);
        run("UPDATE sessions SET status = 'away', away_note = ?, break_until = NULL WHERE id = ?", note, s.id);
        notifyAll(s.id, "away", "Doctor called away", `${note}. We can't say yet when the doctor will be back — we'll tell you the moment it's known.`);
        publicNote = "Doctor called away";
        break;
      }
      case "resume": {
        if (s.status !== "break" && s.status !== "away") fail(409, "not_paused", "The queue is not paused.");
        run("UPDATE sessions SET status = 'running', break_until = NULL, away_note = '' WHERE id = ?", s.id);
        notifyAll(s.id, "resumed", `${who} is back`, "The queue is moving again. Your wait time is live.");
        publicNote = "Doctor is back";
        break;
      }
      case "stop_new": // D-STOPNEW
        run("UPDATE sessions SET stop_new = 1 WHERE id = ?", s.id);
        publicNote = "No new tokens for this session";
        break;
      case "allow_new":
        run("UPDATE sessions SET stop_new = 0 WHERE id = ?", s.id);
        publicNote = "Tokens open again";
        break;
      case "servers": { // D-SPLIT
        const n = Math.min(6, Math.max(1, Math.round(opts.value ?? 1)));
        run("UPDATE sessions SET servers = ? WHERE id = ?", n, s.id);
        publicNote = n > 1 ? `${n} doctors seeing patients` : "";
        break;
      }
      case "limit": { // D-QUOTA
        const v = opts.value === null || opts.value === undefined ? null : Math.max(1, Math.round(opts.value));
        run("UPDATE sessions SET token_limit = ? WHERE id = ?", v, s.id);
        break;
      }
    }
    const ver = bumpSession(s.id);
    audit({ clinicId: s.clinic_id, sessionId: s.id, actor, action: `session.${action}`, detail: JSON.stringify(opts), publicNote, undo: snap, afterVersion: ver });
    changed(s.clinic_id, s.id);
    return sessionById(s.id);
  });
}

/** Where leftover patients go: the doctor's next session that is still open. */
export function nextSessionOf(s: Session): Session | undefined {
  ensureSessions(s.clinic_id, s.date, 8);
  return get<Session>(
    "SELECT * FROM sessions WHERE doctor_id = ? AND planned_start > ? AND status IN ('scheduled','running','break') ORDER BY planned_start LIMIT 1",
    s.doctor_id, s.planned_start);
}

/** Move leftover patients to the next session (at the front, in their old order) or cancel them (R-ENDDAY, D-LEFT, D-CANCEL). */
function handleLeftovers(s: Session, carry: boolean, why: string): { carried: number; cancelled: number } {
  const left = activeVisits(s.id);
  if (left.length === 0) return { carried: 0, cancelled: 0 };
  const next = carry ? nextSessionOf(s) : undefined;
  let carried = 0, cancelled = 0;
  const t = now();
  if (next) {
    const doc = doctorById(next.doctor_id);
    // ahead of everyone already booked there; keep their old order
    const floor = keyOf(next.planned_start - 7 * 24 * 60 * MIN);
    const existing = get<{ k: number | null }>("SELECT MIN(order_key) AS k FROM visits WHERE session_id = ?", next.id)?.k;
    const base = Math.min(floor, existing ?? floor) - left.length - 1;
    left.forEach((v, i) => {
      const token = takeToken(next);
      const pub = randomId();
      run(
        `INSERT INTO visits(public_id, session_id, clinic_id, token, name, phone, age, visit_type_id, source, priority, priority_note,
           status, order_key, travel_minutes, joined_at, carried_from, note)
         VALUES(?,?,?,?,?,?,?,?,?,?,?, 'waiting', ?, ?, ?, ?, ?)`,
        pub, next.id, next.clinic_id, token, v.name, v.phone, v.age, v.visit_type_id, v.source, Math.max(v.priority, 1),
        "Carried over from an earlier session", base + i, v.travel_minutes, t, v.id, v.note);
      const nv = get<{ id: number }>("SELECT id FROM visits WHERE public_id = ?", pub)!;
      run("UPDATE push_subs SET visit_id = ? WHERE visit_id = ?", nv.id, v.id);
      movePassTo(v.id, nv.id, v.pass_id);
      run("UPDATE visits SET status = 'moved', end_reason = 'carried', ended_at = ?, version = version + 1 WHERE id = ?", t, v.id);
      tell(nv.id, "carried", "Your token moved to the next sitting",
        `${why} You will be seen first in ${doc.name}'s next sitting ${next.date === s.date ? "today" : `on ${next.date}`} at ${istClock(next.planned_start)} — new token ${token}.`);
      carried++;
    });
    bumpSession(next.id);
  } else {
    for (const v of left) {
      run("UPDATE visits SET status = 'cancelled', end_reason = 'session_closed', ended_at = ?, version = version + 1 WHERE id = ?", t, v.id);
      releasePassOf(v.id, v.pass_id);
      tell(v.id, "cancelled", "Your token was cancelled", `${why} Please do not come for this session. Sorry for the trouble.${v.pass_id ? " Your report pass is still valid — use it for another sitting." : ""}`);
      cancelled++;
    }
  }
  return { carried, cancelled };
}

/** Next token number for a session (R-RESET: per session or per day). */
export function takeToken(s: Session): number {
  const settings = settingsOf(s.clinic_id);
  let token: number;
  if (settings.token_reset === "day") {
    const max = get<{ m: number | null }>(
      "SELECT MAX(v.token) AS m FROM visits v JOIN sessions x ON x.id = v.session_id WHERE x.doctor_id = ? AND x.date = ?",
      s.doctor_id, s.date)?.m ?? 0;
    token = Math.max(max + 1, s.next_token);
  } else {
    token = s.next_token;
  }
  run("UPDATE sessions SET next_token = ? WHERE id = ?", token + 1, s.id);
  s.next_token = token + 1;
  return token;
}

/** End a session (R-ENDDAY, D-LEFT, D-OVERRUN). Patients still waiting are carried over or cancelled per setting. */
export function endSession(sessionId: number, actor: Actor, opts: { leftover?: "carry" | "cancel"; note?: string; expect?: number } = {}) {
  return tx(() => {
    const s = sessionById(sessionId);
    checkVersion(s, opts.expect);
    guardOpen(s);
    const settings = settingsOf(s.clinic_id);
    const t = now();
    // whoever is with the doctor now is finished
    for (const v of visitsOf(s.id).filter((v) => v.status === "called" || v.status === "in_consult")) {
      run("UPDATE visits SET status = 'done', started_at = COALESCE(started_at, called_at), ended_at = ?, end_reason = 'done', version = version + 1 WHERE id = ?", t, v.id);
    }
    const why = opts.note ? `${opts.note}.` : s.actual_start ? "The doctor has finished for this session." : "The doctor could not come for this session.";
    const res = handleLeftovers(s, (opts.leftover ?? settings.leftover) === "carry", why);
    run("UPDATE sessions SET status = 'ended', actual_end = ?, break_until = NULL WHERE id = ?", t, s.id);
    const ver = bumpSession(s.id);
    audit({ clinicId: s.clinic_id, sessionId: s.id, actor, action: "session.end", detail: JSON.stringify(res), publicNote: "Session closed", afterVersion: ver });
    changed(s.clinic_id, s.id);
    return res;
  });
}

/** Cancel a whole session at once (D-CANCEL, D-ABSENT). Every token holder is told not to come. */
export function cancelSession(sessionId: number, note: string, actor: Actor, opts: { notify?: boolean; carry?: boolean; expect?: number } = {}) {
  return tx(() => {
    const s = sessionById(sessionId);
    checkVersion(s, opts.expect);
    if (s.status === "ended" || s.status === "cancelled") return { carried: 0, cancelled: 0 };
    const why = `${note || "Session cancelled"}.`;
    const res = handleLeftovers(s, opts.carry ?? false, why);
    run("UPDATE sessions SET status = 'cancelled', cancel_note = ?, actual_end = ? WHERE id = ?", note || "Session cancelled", now(), s.id);
    const ver = bumpSession(s.id);
    audit({ clinicId: s.clinic_id, sessionId: s.id, actor, action: "session.cancel", detail: note, publicNote: note || "Session cancelled", afterVersion: ver });
    changed(s.clinic_id, s.id);
    return res;
  });
}

/** An extra sitting outside the timetable (e.g. doctor comes on a Sunday). */
export function addSession(doctorId: number, date: string, start: string, end: string, label: string, actor: Actor): Session {
  const d = doctorById(doctorId);
  const ps = istToMs(date, start);
  let pe = istToMs(date, end);
  if (pe <= ps) pe += 24 * 60 * MIN;
  if (pe < now()) fail(400, "past", "That time has already passed.");
  const clash = get<{ id: number }>(
    "SELECT id FROM sessions WHERE doctor_id = ? AND status != 'cancelled' AND planned_start < ? AND planned_end > ?", d.id, pe, ps);
  if (clash) fail(409, "overlap", "This doctor already has a session at that time.");
  const r = run(
    "INSERT INTO sessions(clinic_id, doctor_id, date, label, planned_start, planned_end, token_limit, servers) VALUES(?,?,?,?,?,?,?,?)",
    d.clinic_id, d.id, date, label || "Extra session", ps, pe, d.token_limit, d.servers);
  audit({ clinicId: d.clinic_id, sessionId: r.id, actor, action: "session.add", detail: `${date} ${start}-${end}` });
  changed(d.clinic_id, r.id);
  return sessionById(r.id);
}

/** Public status of a session, in plain words (S-STATUS). */
export function statusInfo(s: Session): { code: string; label: string; detail: string } {
  const t = now();
  const settings = settingsOf(s.clinic_id);
  switch (s.status) {
    case "cancelled": return { code: "cancelled", label: "Not available", detail: s.cancel_note || "Session cancelled" };
    case "ended": return s.actual_start
      ? { code: "ended", label: "Finished", detail: `Session ended at ${istClock(s.actual_end ?? t)}` }
      : { code: "noshow", label: "Did not take place", detail: "The doctor did not come for this session" };
    case "away": return { code: "away", label: "Called away", detail: s.away_note || "Emergency — return time not known" };
    case "break": return { code: "break", label: "On a short break", detail: s.break_until && s.break_until > t ? `Back around ${istClock(s.break_until)}` : "Break is over — back any moment" };
    case "running": return { code: "in", label: "Doctor is in", detail: `Seeing patients since ${istClock(s.actual_start ?? t)}` };
    default: {
      if (s.eta) return { code: "late", label: "Running late", detail: `Expected at ${istClock(s.eta)}${s.late_note ? ` · ${s.late_note}` : ""}` };
      if (t > s.planned_start + settings.noarrive_minutes * MIN)
        return { code: "unconfirmed", label: "Arrival not confirmed", detail: `Was due at ${istClock(s.planned_start)}; the clinic has not confirmed arrival yet` };
      return { code: "expected", label: "Expected", detail: `Starts at ${istClock(s.planned_start)}` };
    }
  }
}

/** Housekeeping every 30 s: arrival reminders, sessions that never happened, overrun sessions (D-NOARRIVE, D-OVERRUN). */
export function sweepSessions(): void {
  const t = now();
  const open = all<Session>("SELECT * FROM sessions WHERE status IN ('scheduled','running','break','away') AND planned_start < ?", t + 60 * MIN);
  for (const s of open) {
    const settings = settingsOf(s.clinic_id);
    if (s.status === "scheduled" && !s.arrival_reminded && !s.eta && t > s.planned_start + settings.noarrive_minutes * MIN) {
      run("UPDATE sessions SET arrival_reminded = 1 WHERE id = ?", s.id);
      audit({ clinicId: s.clinic_id, sessionId: s.id, actor: SYSTEM, action: "session.unconfirmed", publicNote: "Doctor's arrival not confirmed yet" });
      for (const v of activeVisits(s.id).filter((v) => !v.arrived_at))
        tell(v.id, "unconfirmed", "Doctor's arrival not confirmed yet",
          "The clinic has not marked the doctor as arrived. If you haven't left yet, you may want to wait for an update.");
      bumpSession(s.id);
      changed(s.clinic_id, s.id);
    }
    // never started and the planned end is 2 h gone: the session did not take place
    if (s.status === "scheduled" && t > s.planned_end + 120 * MIN) {
      endSession(s.id, SYSTEM, { note: "The doctor did not come for this session" });
      continue;
    }
    // still open 4 h after the planned end with nobody waiting: close it
    if (s.status !== "scheduled" && t > s.planned_end + 240 * MIN) {
      const busy = activeVisits(s.id).length;
      if (busy === 0 || t > s.planned_end + 12 * 60 * MIN) endSession(s.id, SYSTEM, { note: "Session closed automatically" });
    }
  }
}

export function isActive(v: Visit): boolean {
  return ACTIVE_STATUSES.includes(v.status);
}

export function clinicOpenCheck(clinicId: number): void {
  const c = clinicById(clinicId);
  if (c.status !== "approved") fail(403, "not_approved", "This clinic is not accepting online tokens yet.");
}
