// What each screen sees: public session cards, the patient's token page, the reception desk; plus wait estimates and alerts.

import { all, get } from "./db.ts";
import { istClock, istDate, istHour, MIN, now } from "./time.ts";
import {
  clinicById, doctorById, maskName, sessionById, settingsOf, UNDO_WINDOW, visitByPublic, visitsOf, visitTypesOf,
} from "./common.ts";
import { estimateAll, learnDuration, serveOrder, type Dur, type Estimate } from "./engine.ts";
import { messagesFor, once, tell } from "./notify.ts";
import { activeVisits, relevantPerDoctor, sessionsOf, statusInfo } from "./sessions.ts";
import { passForVisit } from "./passes.ts";
import { readSettings, type Clinic, type Doctor, type Session, type Visit } from "./types.ts";

// ------------------------------------------------------------------ learning from history

/** Expected consult time per visit type for a doctor, learned from their recent visits (W-BASIC, W-NODATA). */
export function durationModel(doctor: Doctor): (v: Visit) => Dur {
  const types = visitTypesOf(doctor.clinic_id);
  const rows = all<{ visit_type_id: number | null; mins: number }>(
    `SELECT v.visit_type_id, (v.ended_at - v.started_at) / 60000.0 AS mins FROM visits v JOIN sessions s ON s.id = v.session_id
     WHERE s.doctor_id = ? AND v.end_reason = 'done' AND v.started_at IS NOT NULL AND v.ended_at IS NOT NULL AND v.ended_at > ?
     ORDER BY v.ended_at DESC LIMIT 400`, doctor.id, now() - 60 * 24 * 60 * MIN);
  const cache = new Map<number | null, Dur>();
  const forType = (typeId: number | null): Dur => {
    if (cache.has(typeId)) return cache.get(typeId)!;
    const vt = types.find((t) => t.id === typeId);
    const prior = vt ? vt.minutes : doctor.avg_minutes;
    const samples = rows.filter((r) => r.visit_type_id === typeId).slice(0, 40).map((r) => r.mins);
    const d = learnDuration(samples, prior);
    cache.set(typeId, d);
    return d;
  };
  return (v) => forType(v.visit_type_id);
}

/** Share of online tokens that never come (W-NOSHOW), learned per clinic. */
export function noShowRate(clinicId: number): number {
  const r = get<{ ns: number; n: number }>(
    `SELECT SUM(CASE WHEN status = 'no_show' THEN 1 ELSE 0 END) AS ns, COUNT(*) AS n FROM visits
     WHERE clinic_id = ? AND source = 'online' AND status IN ('done','no_show') AND joined_at > ?`,
    clinicId, now() - 60 * 24 * 60 * MIN)!;
  const k = 20, prior = 0.08;
  return Math.min(0.6, ((r.ns ?? 0) + prior * k) / ((r.n ?? 0) + k));
}

/** Regular (not quick) patients seen since the last quick visit — keeps the "1 quick after every N" rhythm going. */
export function regularsSinceQuick(s: Session): number {
  const quick = new Set(visitTypesOf(s.clinic_id).filter((t) => t.quick).map((t) => t.id));
  const served = all<Visit>("SELECT * FROM visits WHERE session_id = ? AND called_at IS NOT NULL ORDER BY called_at DESC", s.id);
  let n = 0;
  for (const v of served) {
    if (v.visit_type_id !== null && quick.has(v.visit_type_id)) break;
    n++;
  }
  return n;
}

function orderAndEstimate(s: Session, extraNew = false) {
  const settings = settingsOf(s.clinic_id);
  const doctor = doctorById(s.doctor_id);
  const visits = visitsOf(s.id);
  const quick = new Set(visitTypesOf(s.clinic_id).filter((t) => t.quick).map((t) => t.id));
  const isQuick = (v: Visit) => !v.pass_id && v.visit_type_id !== null && quick.has(v.visit_type_id);
  const ordered = serveOrder(visits, settings, isQuick, regularsSinceQuick(s));
  const withDoctor = visits.filter((v) => v.status === "called" || v.status === "in_consult");
  const dur = durationModel(doctor);
  let list = ordered;
  if (extraNew) {
    const types = visitTypesOf(s.clinic_id).filter((t) => t.active);
    const fake = { id: -1, status: "waiting", source: "walkin", arrived_at: now(), visit_type_id: types[0]?.id ?? null, slot_at: null } as unknown as Visit;
    list = [...ordered, fake];
  }
  const est = estimateAll({ session: s, ordered: list, withDoctor, dur, noShowRate: noShowRate(s.clinic_id), now: now(), slotMode: doctor.queue_mode === "slots" });
  return { ordered, withDoctor, est, visits, doctor, settings };
}

export function estimatesFor(sessionId: number): Map<number, Estimate> {
  return orderAndEstimate(sessionById(sessionId)).est;
}

// ------------------------------------------------------------------ slots (slot / hybrid doctors)

export interface Slot { at: number; label: string; free: boolean; online: boolean }
export function slotsFor(s: Session): Slot[] {
  const doc = doctorById(s.doctor_id);
  if (doc.queue_mode === "tokens") return [];
  const taken = new Set(all<{ slot_at: number }>(
    "SELECT slot_at FROM visits WHERE session_id = ? AND slot_at IS NOT NULL AND status NOT IN ('cancelled','moved')", s.id).map((r) => r.slot_at));
  const out: Slot[] = [];
  const step = Math.max(5, doc.slot_minutes) * MIN;
  const t = now();
  let i = 0;
  for (let at = s.planned_start; at + step <= s.planned_end + 1; at += step, i++) {
    const online = doc.queue_mode === "slots" || (i % (doc.hybrid_walkin_every + 1)) !== doc.hybrid_walkin_every;
    out.push({ at, label: istClock(at), free: !taken.has(at) && at > t - step / 2, online });
  }
  return out;
}

// ------------------------------------------------------------------ public session card (S-STATUS)

export function bookingState(s: Session, c: Clinic): { open: boolean; reason: string; tokensLeft: number | null; onlineLeft: number | null } {
  const settings = readSettings(c);
  const t = now();
  const used = get<{ n: number; o: number }>(
    "SELECT COUNT(*) AS n, SUM(CASE WHEN source = 'online' THEN 1 ELSE 0 END) AS o FROM visits WHERE session_id = ? AND status NOT IN ('cancelled','moved')", s.id)!;
  const tokensLeft = s.token_limit ? Math.max(0, s.token_limit - used.n) : null;
  const onlineLeft = s.token_limit ? Math.max(0, Math.min(tokensLeft!, Math.floor(s.token_limit * settings.remote_share) - (used.o ?? 0))) : null;
  const opens = s.planned_start - settings.booking_opens_hours * 60 * MIN;
  let reason = "";
  if (c.status !== "approved") reason = "This clinic is not taking online tokens yet";
  else if (!settings.remote_booking) reason = "Tokens are given only at the clinic";
  else if (s.status === "cancelled") reason = s.cancel_note || "Session cancelled";
  else if (s.status === "ended") reason = "Session has ended";
  else if (s.planned_end <= t) reason = "Session time is over";
  else if (s.stop_new) reason = "Doctor is not taking new tokens";
  else if (tokensLeft === 0) reason = "All tokens are taken";
  else if (onlineLeft === 0) reason = "Online tokens finished — remaining tokens at the clinic";
  else if (t < opens) reason = `Online tokens open at ${istClock(opens)}${istDate(opens) !== istDate(t) ? ` on ${istDate(opens)}` : ""}`;
  return { open: reason === "", reason, tokensLeft, onlineLeft };
}

function notices(sessionId: number): { at: number; text: string }[] {
  return all<{ at: number; public_note: string }>(
    "SELECT at, public_note FROM audit WHERE session_id = ? AND public_note != '' AND undone = 0 AND at > ? ORDER BY id DESC LIMIT 5",
    sessionId, now() - 4 * 60 * MIN).map((r) => ({ at: r.at, text: r.public_note }));
}

export function sessionCard(s: Session, c: Clinic = clinicById(s.clinic_id)) {
  const { ordered, withDoctor, est, doctor } = orderAndEstimate(s, true);
  const newEst = est.get(-1);
  const b = bookingState(s, c);
  const parked = visitsOf(s.id).filter((v) => v.status === "parked").length;
  return {
    id: s.id, date: s.date, label: s.label, plannedStart: s.planned_start, plannedEnd: s.planned_end,
    doctor: { id: doctor.id, name: doctor.name, speciality: doctor.speciality, kind: doctor.kind, queueMode: doctor.queue_mode },
    substitute: s.substitute, status: statusInfo(s), rawStatus: s.status, eta: s.eta, breakUntil: s.break_until,
    nowServing: withDoctor.map((v) => v.token), waiting: ordered.length, parked,
    next: ordered.slice(0, 6).map((v) => ({ token: v.token, urgent: v.priority === 2 })),
    newPatientWait: newEst && newEst.minutes !== null ? { minutes: newEst.minutes, low: newEst.low, high: newEst.high, callAt: newEst.callAt, fromStart: newEst.fromStart } : null,
    booking: b, servers: s.servers, stopNew: !!s.stop_new, tokenLimit: s.token_limit, notices: notices(s.id), version: s.version,
    slots: doctor.queue_mode === "tokens" ? [] : slotsFor(s).map(({ at, label, free, online }) => ({ at, label, free, online })),
  };
}

// ------------------------------------------------------------------ clinic page

export function clinicPublic(c: Clinic) {
  const settings = readSettings(c);
  const doctors = all<Doctor>("SELECT * FROM doctors WHERE clinic_id = ? AND active = 1 ORDER BY sort, id", c.id);
  const sessions = sessionsOf(c.id, istDate(), 7);
  const t = now();
  return {
    clinic: {
      slug: c.slug, name: c.name, kind: c.kind, about: c.about, address: c.address, area: c.area, city: c.city,
      lat: c.lat, lng: c.lng, phone: c.phone, status: c.status, approved: c.status === "approved",
      remoteBooking: settings.remote_booking, requireOtp: settings.require_otp, tokensPerPhone: settings.tokens_per_phone,
    },
    visitTypes: visitTypesOf(c.id).filter((t) => t.active).map((t) => ({ id: t.id, name: t.name, minutes: t.minutes, quick: !!t.quick, online: !!t.online })),
    doctors: doctors.map((d) => {
      const mine = sessions.filter((s) => s.doctor_id === d.id);
      // today's sessions that are not over, then the next upcoming ones
      const relevant = mine.filter((s) => s.planned_end + 60 * MIN > t || ["running", "break", "away"].includes(s.status));
      return {
        id: d.id, name: d.name, speciality: d.speciality, kind: d.kind, queueMode: d.queue_mode,
        weekly: all<{ weekday: number; start: string; end: string; label: string }>(
          "SELECT weekday, start, end, label FROM schedules WHERE doctor_id = ? ORDER BY weekday, start", d.id),
        sessions: relevant.slice(0, 4).map((s) => sessionCard(s, c)),
        bestTime: bestTime(d.id),
      };
    }),
    accuracy: accuracy(c.id),
  };
}

// ------------------------------------------------------------------ patient token page

export function tokenView(publicId: string) {
  let v = visitByPublic(publicId);
  // a carried / transferred token: follow it to its new home
  let movedFrom: string | null = null;
  for (let i = 0; i < 5 && v.status === "moved"; i++) {
    const nv = get<Visit>("SELECT * FROM visits WHERE carried_from = ? ORDER BY id DESC LIMIT 1", v.id);
    if (!nv) break;
    movedFrom = movedFrom ?? v.public_id;
    v = nv;
  }
  const s = sessionById(v.session_id);
  const c = clinicById(s.clinic_id);
  const { ordered, est } = orderAndEstimate(s);
  const e = est.get(v.id);
  const place = ordered.findIndex((x) => x.id === v.id);
  const types = visitTypesOf(c.id);
  return {
    publicId: v.public_id, movedFrom,
    visit: {
      token: v.token, name: v.name, status: v.status, priority: v.priority, source: v.source,
      visitType: types.find((t) => t.id === v.visit_type_id)?.name ?? "",
      arrived: !!v.arrived_at, misses: v.misses, slotAt: v.slot_at, joinedAt: v.joined_at, calledAt: v.called_at,
      parkNote: v.status === "parked" ? v.park_note : "", travelMinutes: v.travel_minutes, endReason: v.end_reason,
      place: place >= 0 ? place + 1 : null, ahead: e?.ahead ?? null,
      estimate: e ? { minutes: e.minutes, low: e.low, high: e.high, callAt: e.callAt, unknown: e.unknown, fromStart: e.fromStart } : null,
    },
    session: sessionCard(s, c),
    clinic: { slug: c.slug, name: c.name, address: c.address, area: c.area, city: c.city, phone: c.phone, lat: c.lat, lng: c.lng },
    settings: { graceMinutes: settingsOf(c.id).grace_minutes, moveBack: settingsOf(c.id).move_back_places },
    messages: messagesFor(v.id).map((m) => ({ kind: m.kind, title: m.title, body: m.body, at: m.at })),
    pass: passForVisit(v.id),
    isReportVisit: v.pass_id !== null,
    accuracy: accuracy(c.id),
    serverNow: now(),
  };
}

// ------------------------------------------------------------------ reception / doctor desk

export function deskView(sessionId: number) {
  const s = sessionById(sessionId);
  const c = clinicById(s.clinic_id);
  const { ordered, withDoctor, est, visits } = orderAndEstimate(s);
  const types = visitTypesOf(c.id);
  const typeName = (id: number | null) => types.find((t) => t.id === id)?.name ?? "";
  const row = (v: Visit) => ({
    id: v.id, publicId: v.public_id, token: v.token, name: v.name, phone: v.phone, age: v.age, status: v.status,
    source: v.source, priority: v.priority, priorityNote: v.priority_note, visitType: typeName(v.visit_type_id),
    visitTypeId: v.visit_type_id, quick: !!types.find((t) => t.id === v.visit_type_id)?.quick,
    arrived: !!v.arrived_at, misses: v.misses, slotAt: v.slot_at, joinedAt: v.joined_at, calledAt: v.called_at,
    callCount: v.call_count, startedAt: v.started_at, endedAt: v.ended_at, parkNote: v.park_note, parkedAt: v.parked_at,
    servedBy: v.served_by, note: v.note, endReason: v.end_reason, carried: v.carried_from !== null,
    reportPass: v.pass_id !== null,
    passGiven: !!get("SELECT 1 FROM report_passes WHERE from_visit_id = ? AND status != 'expired'", v.id),
    estimate: est.get(v.id) ?? null,
  });
  const lastUndo = get<{ action: string; at: number; after_version: number; who: string }>(
    "SELECT action, at, after_version, who FROM audit WHERE session_id = ? AND after_version IS NOT NULL ORDER BY id DESC LIMIT 1", s.id);
  const lastUndoable = get<{ undo: string | null; undone: number }>(
    "SELECT undo, undone FROM audit WHERE session_id = ? AND after_version IS NOT NULL ORDER BY id DESC LIMIT 1", s.id);
  const canUndo = !!lastUndo && !!lastUndoable?.undo && !lastUndoable.undone && lastUndo.after_version === s.version && now() - lastUndo.at < UNDO_WINDOW;
  return {
    session: sessionCard(s, c),
    queue: ordered.map(row),
    withDoctor: withDoctor.map(row),
    parked: visits.filter((v) => v.status === "parked").map(row),
    finished: visits.filter((v) => ["done", "no_show", "cancelled", "moved"].includes(v.status))
      .sort((a, b) => (b.ended_at ?? 0) - (a.ended_at ?? 0)).map(row),
    counts: {
      waiting: ordered.length, done: visits.filter((v) => v.status === "done").length,
      noShow: visits.filter((v) => v.status === "no_show").length, cancelled: visits.filter((v) => v.status === "cancelled").length,
      notArrived: ordered.filter((v) => !v.arrived_at).length,
    },
    undo: canUndo ? { action: lastUndo!.action, who: lastUndo!.who, at: lastUndo!.at } : null,
    settings: settingsOf(c.id),
    serverNow: now(),
  };
}

// ------------------------------------------------------------------ waiting-room TV (A-DISPLAY)

export function displayView(c: Clinic) {
  const settings = readSettings(c);
  const sessions = relevantPerDoctor(sessionsOf(c.id, istDate(), 1));
  return {
    clinic: { name: c.name, area: c.area },
    sessions: sessions.map((s) => {
      const doc = doctorById(s.doctor_id);
      const visits = visitsOf(s.id);
      const { ordered } = orderAndEstimate(s);
      const withDoc = visits.filter((v) => v.status === "called" || v.status === "in_consult");
      return {
        id: s.id, doctor: s.substitute || doc.name, speciality: doc.speciality, status: statusInfo(s), rawStatus: s.status,
        calling: withDoc.map((v) => ({ token: v.token, name: settings.show_names_on_display ? maskName(v.name) : "", calledAt: v.called_at, callCount: v.call_count, desk: v.served_by })),
        next: ordered.slice(0, 5).map((v) => v.token),
        waiting: ordered.length, plannedStart: s.planned_start, plannedEnd: s.planned_end, version: s.version,
      };
    }),
    serverNow: now(),
  };
}

// ------------------------------------------------------------------ alerts (P-ALERTS)

/** Send position alerts after a change: N ahead, you're next, leave now. Each alert goes once per token. */
export function checkAlerts(sessionId: number): void {
  const s = sessionById(sessionId);
  if (!["scheduled", "running", "break"].includes(s.status)) return;
  const settings = settingsOf(s.clinic_id);
  const { ordered, est } = orderAndEstimate(s);
  const thresholds = [...settings.alert_ahead].filter((n) => n > 0).sort((a, b) => a - b);
  const doc = doctorById(s.doctor_id);
  for (const [i, v] of ordered.entries()) {
    const e = est.get(v.id);
    if (!e) continue;
    const running = s.status !== "scheduled" || s.eta !== null || now() >= s.planned_start;
    if (i === 0 && running) { // first in the waiting line = the next one to be called
      if (once(v.id, "next")) {
        thresholds.forEach((n) => once(v.id, `ahead:${n}`));
        tell(v.id, "next", "You're next!", v.arrived_at ? "Please be ready near the doctor's room." : "You are next in line — please reach the clinic now.");
      }
      continue;
    }
    // smallest threshold that applies; mark the bigger ones as sent too, so a jump does not send a burst
    const hit = thresholds.find((n) => e.ahead <= n);
    if (hit !== undefined && running && once(v.id, `ahead:${hit}`)) {
      thresholds.filter((n) => n > hit).forEach((n) => once(v.id, `ahead:${n}`));
      const when = e.low !== null && e.high !== null ? ` About ${e.low}–${e.high} min.` : "";
      tell(v.id, "ahead", `${e.ahead} patient${e.ahead === 1 ? "" : "s"} ahead of you`,
        `${v.arrived_at ? "Stay close to the clinic." : "Time to start moving towards the clinic."}${when}`);
    }
    if (!v.arrived_at && v.travel_minutes !== null && e.low !== null && e.low - v.travel_minutes <= 5 && once(v.id, "leave")) {
      tell(v.id, "leave", "Leave now", `Your turn with ${s.substitute || doc.name} is expected in about ${e.low}–${e.high} min and you said you need ${v.travel_minutes} min to reach.`);
    }
  }
}

// ------------------------------------------------------------------ history-based hints

/** Is the wait estimate trustworthy? (W-ACCURACY) */
export function accuracy(clinicId: number): { n: number; within10: number; medianError: number } | null {
  const rows = all<{ est: number; joined: number; called: number }>(
    `SELECT estimate_at_join AS est, joined_at AS joined, called_at AS called FROM visits
     WHERE clinic_id = ? AND estimate_at_join IS NOT NULL AND called_at IS NOT NULL AND end_reason = 'done' AND misses = 0 AND priority < 2
       AND carried_from IS NULL AND joined_at > ? ORDER BY id DESC LIMIT 500`, clinicId, now() - 30 * 24 * 60 * MIN);
  if (rows.length < 20) return null;
  const errs = rows.map((r) => Math.abs((r.called - r.joined) / MIN - r.est)).sort((a, b) => a - b);
  return {
    n: rows.length,
    within10: Math.round((errs.filter((e) => e <= 10).length / errs.length) * 100),
    medianError: Math.round(errs[Math.floor(errs.length / 2)]),
  };
}

/** When is this doctor's queue usually shortest? (S-BEST) Average wait by hour of joining, last 30 days. */
export function bestTime(doctorId: number): { hour: number; avgWait: number }[] | null {
  const rows = all<{ joined: number; called: number }>(
    `SELECT v.joined_at AS joined, v.called_at AS called FROM visits v JOIN sessions s ON s.id = v.session_id
     WHERE s.doctor_id = ? AND v.called_at IS NOT NULL AND v.source != 'online' AND v.joined_at > ?`, doctorId, now() - 30 * 24 * 60 * MIN);
  if (rows.length < 30) return null;
  const byHour = new Map<number, number[]>();
  for (const r of rows) {
    const h = istHour(r.joined);
    byHour.set(h, [...(byHour.get(h) ?? []), (r.called - r.joined) / MIN]);
  }
  return [...byHour.entries()].filter(([, w]) => w.length >= 5)
    .map(([hour, w]) => ({ hour, avgWait: Math.round(w.reduce((a, b) => a + b, 0) / w.length) }))
    .sort((a, b) => a.hour - b.hour);
}

export { activeVisits };
