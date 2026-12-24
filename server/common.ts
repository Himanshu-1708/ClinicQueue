// Shared loaders, the audit log and undo snapshots.

import { randomBytes } from "node:crypto";
import { all, get, run } from "./db.ts";
import { now, MIN } from "./time.ts";
import { fail, readSettings, type Clinic, type Doctor, type Session, type Settings, type Visit, type VisitType } from "./types.ts";

export function randomId(bytes = 16): string {
  return randomBytes(bytes).toString("base64url");
}

export function clinicById(id: number): Clinic {
  return get<Clinic>("SELECT * FROM clinics WHERE id = ?", id) ?? fail(404, "no_clinic", "Clinic not found");
}
export function clinicBySlug(slug: string): Clinic {
  return get<Clinic>("SELECT * FROM clinics WHERE slug = ?", slug) ?? fail(404, "no_clinic", "Clinic not found");
}
export function settingsOf(clinicId: number): Settings {
  return readSettings(clinicById(clinicId));
}
export function doctorById(id: number): Doctor {
  return get<Doctor>("SELECT * FROM doctors WHERE id = ?", id) ?? fail(404, "no_doctor", "Doctor not found");
}
export function sessionById(id: number): Session {
  return get<Session>("SELECT * FROM sessions WHERE id = ?", id) ?? fail(404, "no_session", "Session not found");
}
export function visitById(id: number): Visit {
  return get<Visit>("SELECT * FROM visits WHERE id = ?", id) ?? fail(404, "no_token", "Token not found");
}
export function visitByPublic(publicId: string): Visit {
  return get<Visit>("SELECT * FROM visits WHERE public_id = ?", publicId) ?? fail(404, "no_token", "Token not found");
}
export function visitsOf(sessionId: number): Visit[] {
  return all<Visit>("SELECT * FROM visits WHERE session_id = ? ORDER BY order_key, token", sessionId);
}
export function visitTypesOf(clinicId: number): VisitType[] {
  return all<VisitType>("SELECT * FROM visit_types WHERE clinic_id = ? ORDER BY sort, id", clinicId);
}

export interface Actor { userId: number | null; who: string }
export const PATIENT: Actor = { userId: null, who: "patient" };
export const SYSTEM: Actor = { userId: null, who: "system" };

/** Bump the session's version; every queue change does this so two desks cannot act on an old view (R-MULTIDESK). */
export function bumpSession(sessionId: number): number {
  run("UPDATE sessions SET version = version + 1 WHERE id = ?", sessionId);
  return get<{ version: number }>("SELECT version FROM sessions WHERE id = ?", sessionId)!.version;
}

export function checkVersion(s: Session, expect: number | undefined): void {
  if (expect !== undefined && expect !== null && expect !== s.version)
    fail(409, "stale", "The queue was changed by someone else a moment ago. The screen has been refreshed — please check and try again.");
}

export interface Snapshot { session: Session; visits: Visit[] }
export function snapshot(sessionId: number): Snapshot {
  return { session: get<Session>("SELECT * FROM sessions WHERE id = ?", sessionId)!, visits: visitsOf(sessionId) };
}

export function audit(opts: {
  clinicId: number; sessionId?: number | null; visitId?: number | null; actor: Actor; action: string;
  detail?: string; publicNote?: string; undo?: Snapshot | null; afterVersion?: number | null;
}): void {
  run(
    "INSERT INTO audit(clinic_id, session_id, visit_id, user_id, who, action, detail, public_note, after_version, undo, at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    opts.clinicId, opts.sessionId ?? null, opts.visitId ?? null, opts.actor.userId, opts.actor.who, opts.action,
    opts.detail ?? "", opts.publicNote ?? "", opts.afterVersion ?? null, opts.undo ? JSON.stringify(opts.undo) : null, now());
}

export const UNDO_WINDOW = 2 * MIN;

const SESSION_COLS = ["status", "eta", "late_note", "break_until", "away_note", "stop_new", "token_limit", "next_token",
  "substitute", "servers", "cancel_note", "cancel_by_leave", "actual_start", "actual_end"] as const;
const VISIT_COLS = ["status", "order_key", "misses", "arrived_at", "called_at", "call_count", "started_at", "ended_at",
  "parked_at", "park_note", "served_by", "priority", "priority_note", "end_reason", "note", "visit_type_id"] as const;

/** Put a session and its visits back the way a snapshot recorded them (R-UNDO). */
export function restore(snap: Snapshot): void {
  const s = snap.session;
  run(`UPDATE sessions SET ${SESSION_COLS.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`,
    ...SESSION_COLS.map((c) => s[c]), s.id);
  const keep = new Set(snap.visits.map((v) => v.id));
  for (const v of visitsOf(s.id)) {
    if (!keep.has(v.id)) {
      // created by the undone action (e.g. a carried / transferred copy points elsewhere) — remove it
      run("DELETE FROM push_subs WHERE visit_id = ?", v.id);
      run("DELETE FROM visits WHERE id = ?", v.id);
    }
  }
  for (const v of snap.visits) {
    run(`UPDATE visits SET ${VISIT_COLS.map((c) => `${c} = ?`).join(", ")}, version = version + 1 WHERE id = ?`,
      ...VISIT_COLS.map((c) => v[c]), v.id);
    // an undone cancel puts a report-pass visit back in line: the pass is in use again
    if (v.pass_id && ["waiting", "called", "in_consult", "parked"].includes(v.status))
      run("UPDATE report_passes SET status = 'used', used_visit_id = ? WHERE id = ?", v.id, v.pass_id);
    // an undone "done" means the consultation isn't over, so a report pass given with it is withdrawn
    if (v.status !== "done") run("DELETE FROM report_passes WHERE from_visit_id = ? AND status = 'active'", v.id);
  }
}

/** A report-pass visit was cancelled without the patient being seen: the pass becomes usable again. */
export function releasePassOf(visitId: number, passId: number | null): void {
  if (passId) run("UPDATE report_passes SET status = 'active', used_visit_id = NULL WHERE id = ? AND used_visit_id = ?", passId, visitId);
}
/** A report-pass visit moved to another sitting / doctor: the pass follows it. */
export function movePassTo(oldVisitId: number, newVisitId: number, passId: number | null): void {
  if (!passId) return;
  run("UPDATE visits SET pass_id = ? WHERE id = ?", passId, newVisitId);
  run("UPDATE report_passes SET used_visit_id = ? WHERE id = ? AND used_visit_id = ?", newVisitId, passId, oldVisitId);
}

/** Normalise an Indian phone number to 10 digits; empty string if none given. */
export function normPhone(raw: unknown): string {
  if (raw === undefined || raw === null || raw === "") return "";
  let d = String(raw).replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("91")) d = d.slice(2);
  if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  if (!/^[6-9]\d{9}$/.test(d)) fail(400, "bad_phone", "Please enter a valid 10-digit mobile number.");
  return d;
}

export function cleanText(raw: unknown, max: number, field: string, required = true): string {
  const s = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  if (required && !s) fail(400, "missing", `Please enter ${field}.`);
  return s.slice(0, max);
}

export function maskName(name: string): string {
  return name.split(" ").filter(Boolean).map((p) => p[0] + "•".repeat(Math.max(1, Math.min(4, p.length - 1)))).join(" ");
}
export function maskPhone(phone: string): string {
  return phone ? `•••••${phone.slice(-5)}` : "";
}
