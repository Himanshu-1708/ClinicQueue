// "Come back with report" pass (case P-REPORTPASS).
// In India the patient usually goes to an outside lab and returns with the reports in a later sitting or another day.
// The pass lets them come back to the same doctor within N days as a short "Showing reports" visit, placed after a
// few waiting patients instead of at the back of the line.

import { all, get, run, tx } from "./db.ts";
import { addDays, istClock, istDate, istToMs, MIN, now } from "./time.ts";
import {
  audit, bumpSession, clinicById, doctorById, randomId, sessionById, settingsOf, visitById, type Actor, PATIENT,
} from "./common.ts";
import { changed, tell } from "./notify.ts";
import { keyAfter, keyOf } from "./engine.ts";
import { sessionsOf, takeToken } from "./sessions.ts";
import { orderedWaiting, visitAction } from "./visits.ts";
import { estimatesFor, sessionCard } from "./views.ts";
import { fail, type ReportPass, type Session, type Visit } from "./types.ts";

/** The clinic's "Showing reports" visit type (created if the clinic doesn't have one, e.g. dental). */
export function reportTypeId(clinicId: number): number {
  const t = get<{ id: number }>("SELECT id FROM visit_types WHERE clinic_id = ? AND lower(name) LIKE '%report%' ORDER BY active DESC, id LIMIT 1", clinicId);
  if (t) return t.id;
  return run("INSERT INTO visit_types(clinic_id, name, minutes, quick, online, sort) VALUES(?, 'Showing reports', 3, 1, 0, 99)", clinicId).id;
}

export function passById(id: number): ReportPass {
  return get<ReportPass>("SELECT * FROM report_passes WHERE id = ?", id) ?? fail(404, "no_pass", "Report pass not found");
}
export function passByPublic(pid: string): ReportPass {
  return get<ReportPass>("SELECT * FROM report_passes WHERE public_id = ?", pid) ?? fail(404, "no_pass", "Report pass not found");
}

/** Last moment the pass can be used: the given days, plus every day the doctor was unavailable (leave, cancelled). */
export function validUntil(p: ReportPass): number {
  const from = istDate(p.created_at);
  const to = istDate(p.expires_at);
  const off = all<{ date: string; open: number }>(
    `SELECT date, SUM(CASE WHEN status != 'cancelled' THEN 1 ELSE 0 END) AS open FROM sessions
     WHERE doctor_id = ? AND date > ? AND date <= ? GROUP BY date`, p.doctor_id, from, to).filter((d) => d.open === 0).length;
  return p.expires_at + off * 24 * 60 * MIN;
}

/** Mark the pass expired if its time is over. Returns the fresh row. */
function refresh(p: ReportPass): ReportPass {
  if (p.status === "active" && now() > validUntil(p)) {
    run("UPDATE report_passes SET status = 'expired' WHERE id = ?", p.id);
    return passById(p.id);
  }
  return p;
}

/** Doctor / reception: "come back with report". Finishes the consultation if the patient is still with the doctor. */
export function givePass(visitId: number, actor: Actor, note = ""): ReportPass {
  return tx(() => {
    let v = visitById(visitId);
    if (v.status === "called" || v.status === "in_consult") { visitAction(v.id, "done", actor); v = visitById(v.id); }
    if (v.status !== "done") fail(409, "bad_state", "A report pass can be given after the consultation.");
    const existing = get<ReportPass>("SELECT * FROM report_passes WHERE from_visit_id = ? AND status = 'active'", v.id);
    if (existing) return existing;
    const s = sessionById(v.session_id);
    const settings = settingsOf(s.clinic_id);
    const t = now();
    // valid until the end of the last day
    const expires = istToMs(addDays(istDate(t), settings.report_pass_days), "23:59");
    const pid = randomId();
    run(`INSERT INTO report_passes(public_id, clinic_id, doctor_id, from_visit_id, name, phone, note, created_at, expires_at, created_by)
         VALUES(?,?,?,?,?,?,?,?,?,?)`, pid, s.clinic_id, s.doctor_id, v.id, v.name, v.phone, note.slice(0, 120), t, expires, actor.who);
    const p = passByPublic(pid);
    const doc = doctorById(s.doctor_id);
    tell(v.id, "pass", "Come back with your reports",
      `${note ? note + ". " : ""}When your reports are ready, come back to ${doc.name} any sitting until ${istDate(validUntil(p))} — you won't wait in the full line again. Open this page and tap “I have my reports”.`,
      `/p/${pid}`);
    audit({ clinicId: s.clinic_id, sessionId: s.id, visitId: v.id, actor, action: "pass.give", detail: note });
    changed(s.clinic_id, s.id);
    return p;
  });
}

/** Use the pass: join a sitting of the same doctor as a short "Showing reports" visit, after a few waiting patients. */
export function usePass(passId: number, sessionId: number, actor: Actor, opts: { checkinCode?: string } = {}): Visit {
  return tx(() => {
    const p = refresh(passById(passId));
    const staff = actor !== PATIENT;
    if (p.status === "used") fail(409, "pass_used", "This report pass was already used.");
    if (p.status === "expired") fail(409, "pass_expired", "This report pass has expired. Please take a normal token.");
    const s = sessionById(sessionId);
    if (s.doctor_id !== p.doctor_id) fail(400, "pass_doctor", `This pass is for ${doctorById(p.doctor_id).name} only.`);
    const clinic = clinicById(s.clinic_id);
    if (!staff && clinic.status !== "approved") fail(403, "not_approved", "This clinic is not taking tokens online yet.");
    if (s.status === "cancelled") fail(409, "cancelled", `The doctor is not available for this sitting: ${s.cancel_note || "cancelled"}.`);
    if (s.status === "ended" || (!staff && s.planned_end <= now())) fail(409, "ended", "This sitting is over. Please choose the next one.");
    if (s.stop_new && !staff) fail(409, "stopped", "The doctor is not taking new patients for this sitting.");
    if (s.planned_start > istToMs(istDate(validUntil(p)), "23:59")) fail(409, "pass_too_late", `Your pass is valid only until ${istDate(validUntil(p))}.`);
    let arrived: number | null = null;
    let source: "online" | "qr" | "walkin" = staff ? "walkin" : "online";
    if (!staff && opts.checkinCode) {
      if (opts.checkinCode !== clinic.display_key.slice(0, 8)) fail(403, "bad_code", "Please scan the QR code at the clinic door.");
      source = "qr";
    }
    if (source !== "online") arrived = now();
    const settings = settingsOf(s.clinic_id);
    const t = now();
    const ordered = orderedWaiting(s, settings);
    const token = takeToken(s);
    const key = keyAfter(ordered, settings.report_after, keyOf(t, token));
    const pub = randomId();
    run(`INSERT INTO visits(public_id, session_id, clinic_id, token, name, phone, visit_type_id, source, status, order_key,
           joined_at, arrived_at, note, pass_id)
         VALUES(?,?,?,?,?,?,?,?, 'waiting', ?,?,?,?,?)`,
      pub, s.id, s.clinic_id, token, p.name, p.phone, reportTypeId(s.clinic_id), source, key, t, arrived,
      p.note ? `Reports: ${p.note}` : "Showing reports", p.id);
    const v = get<Visit>("SELECT * FROM visits WHERE public_id = ?", pub)!;
    const est = estimatesFor(s.id).get(v.id);
    if (est?.minutes !== null && est?.minutes !== undefined) run("UPDATE visits SET estimate_at_join = ? WHERE id = ?", est.minutes, v.id);
    run("UPDATE report_passes SET status = 'used', used_visit_id = ? WHERE id = ?", v.id, p.id);
    // the phone that had alerts on for the first visit keeps getting them
    run("INSERT OR IGNORE INTO push_subs(visit_id, endpoint, p256dh, auth, created_at) SELECT ?, endpoint, p256dh, auth, ? FROM push_subs WHERE visit_id = ?", v.id, t, p.from_visit_id);
    const doc = doctorById(s.doctor_id);
    tell(v.id, "joined", `Token ${token} — showing reports`,
      `${s.substitute || doc.name}, ${s.date === istDate(t) ? "today" : s.date} at ${istClock(s.planned_start)}. You'll go in after a few patients — keep this page open or turn on alerts.`);
    bumpSession(s.id);
    audit({ clinicId: s.clinic_id, sessionId: s.id, visitId: v.id, actor, action: "pass.use", detail: `token ${token}` });
    changed(s.clinic_id, s.id);
    return visitById(v.id);
  });
}

/** Give the pass back if its visit is cancelled, or the sitting was cancelled / closed without seeing the patient. */
export function releasePass(visit: Visit): void {
  if (!visit.pass_id) return;
  run("UPDATE report_passes SET status = 'active', used_visit_id = NULL WHERE id = ? AND used_visit_id = ?", visit.pass_id, visit.id);
}

/** Public view of a pass with the doctor's sittings it can be used in. */
export function passView(pid: string) {
  const p = refresh(passByPublic(pid));
  const clinic = clinicById(p.clinic_id);
  const doc = doctorById(p.doctor_id);
  const until = validUntil(p);
  const lastDay = istToMs(istDate(until), "23:59");
  const t = now();
  const sessions: Session[] = p.status === "active"
    ? sessionsOf(p.clinic_id, istDate(t), 14).filter((s) => s.doctor_id === p.doctor_id && s.planned_start <= lastDay
        && !["ended"].includes(s.status) && s.planned_end > t)
    : [];
  const used = p.used_visit_id ? get<{ public_id: string; token: number; status: string }>("SELECT public_id, token, status FROM visits WHERE id = ?", p.used_visit_id) : undefined;
  const from = get<{ public_id: string; token: number; ended_at: number | null }>("SELECT public_id, token, ended_at FROM visits WHERE id = ?", p.from_visit_id);
  return {
    publicId: p.public_id, status: p.status, name: p.name, note: p.note, createdAt: p.created_at, validUntil: until,
    leaveDaysAdded: Math.round((until - p.expires_at) / (24 * 60 * MIN)),
    doctor: { id: doc.id, name: doc.name, speciality: doc.speciality },
    clinic: { slug: clinic.slug, name: clinic.name, address: clinic.address, area: clinic.area, city: clinic.city, phone: clinic.phone },
    fromVisit: from ? { publicId: from.public_id, token: from.token, at: from.ended_at } : null,
    usedVisit: used ? { publicId: used.public_id, token: used.token, status: used.status } : null,
    sessions: sessions.slice(0, 8).map((s) => sessionCard(s, clinic)),
    serverNow: t,
  };
}

/** Short pass info for the token page of the visit that got it. */
export function passForVisit(visitId: number) {
  const p = get<ReportPass>("SELECT * FROM report_passes WHERE from_visit_id = ? ORDER BY id DESC LIMIT 1", visitId);
  if (!p) return null;
  const r = refresh(p);
  return { publicId: r.public_id, status: r.status, note: r.note, validUntil: validUntil(r) };
}

/** Reception: find active passes by name or phone (patients without a phone show their paper slip or say their name). */
export function searchPasses(clinicId: number, q: string, doctorId?: number) {
  const term = q.trim().toLowerCase();
  const digits = term.replace(/\D/g, "");
  const rows = all<ReportPass>(
    `SELECT * FROM report_passes WHERE clinic_id = ? AND status = 'active' ${doctorId ? "AND doctor_id = ?" : ""} ORDER BY created_at DESC LIMIT 200`,
    ...(doctorId ? [clinicId, doctorId] : [clinicId]));
  return rows.map(refresh).filter((p) => p.status === "active")
    .filter((p) => !term || p.name.toLowerCase().includes(term) || (digits.length >= 4 && p.phone.includes(digits)))
    .slice(0, 20)
    .map((p) => ({ id: p.id, publicId: p.public_id, name: p.name, phone: p.phone ? `•••••${p.phone.slice(-5)}` : "", note: p.note,
      doctor: doctorById(p.doctor_id).name, doctorId: p.doctor_id, createdAt: p.created_at, validUntil: validUntil(p) }));
}

/** Every 30 s: expire passes, remind a day before expiry. */
export function sweepPasses(): void {
  const t = now();
  for (const p of all<ReportPass>("SELECT * FROM report_passes WHERE status = 'active'")) {
    const until = validUntil(p);
    if (t > until) {
      run("UPDATE report_passes SET status = 'expired' WHERE id = ?", p.id);
      continue;
    }
    if (!p.reminded && until - t < 24 * 60 * MIN) {
      run("UPDATE report_passes SET reminded = 1 WHERE id = ?", p.id);
      tell(p.from_visit_id, "pass_reminder", "Your report pass ends tomorrow",
        `If your reports are ready, come back to ${doctorById(p.doctor_id).name} by ${istDate(until)}. After that a normal token is needed.`, `/p/${p.public_id}`);
    }
  }
}
