// Tokens: taking one, checking in, calling, missing, parking, transferring, cancelling, undo (cases P-*, R-*).

import { all, get, run, tx } from "./db.ts";
import { istClock, MIN, now } from "./time.ts";
import {
  audit, bumpSession, checkVersion, cleanText, clinicById, doctorById, movePassTo, normPhone, randomId, releasePassOf, restore, sessionById,
  settingsOf, snapshot, UNDO_WINDOW, visitById, visitTypesOf, visitsOf, type Actor, type Snapshot, PATIENT,
} from "./common.ts";
import { activeVisits, takeToken } from "./sessions.ts";
import { insertKey, keyAfter, keyOf, missedKey, serveOrder } from "./engine.ts";
import { changed, tell } from "./notify.ts";
import { AppError, fail, readSettings, type Session, type Settings, type Visit } from "./types.ts";
import { estimatesFor, regularsSinceQuick, slotsFor } from "./views.ts";
import { checkOtp } from "./otp.ts";

export function quickChecker(clinicId: number): (v: Visit) => boolean {
  const quick = new Set(visitTypesOf(clinicId).filter((t) => t.quick).map((t) => t.id));
  // a report-pass visit already has its own place (after N patients), so the "one short visit after every N" rule skips it
  return (v) => v.pass_id === null && v.visit_type_id !== null && quick.has(v.visit_type_id);
}

export function orderedWaiting(s: Session, settings: Settings): Visit[] {
  return serveOrder(visitsOf(s.id), settings, quickChecker(s.clinic_id), regularsSinceQuick(s));
}

function countedTokens(sessionId: number, source?: string): number {
  const extra = source ? " AND source = ?" : "";
  const params: (number | string)[] = source ? [sessionId, source] : [sessionId];
  return get<{ n: number }>(`SELECT COUNT(*) AS n FROM visits WHERE session_id = ? AND status NOT IN ('cancelled','moved')${extra}`, ...params)!.n;
}

export interface JoinInput {
  name?: unknown; phone?: unknown; age?: unknown; visitTypeId?: unknown; slotAt?: unknown; travelMinutes?: unknown;
  priority?: unknown; priorityNote?: unknown; note?: unknown; otp?: unknown; checkinCode?: unknown;
}

/** Take a token. source: online (from home), qr (scanned at the clinic door = already arrived), walkin (added by reception). */
export function joinQueue(sessionId: number, source: "online" | "qr" | "walkin", input: JoinInput, actor: Actor, force = false): Visit {
  return tx(() => {
    const s = sessionById(sessionId);
    const clinic = clinicById(s.clinic_id);
    const settings = readSettings(clinic);
    const doc = doctorById(s.doctor_id);
    const staff = source === "walkin";
    const t = now();

    // ---- is this session taking tokens? (D-ABSENT, D-QUOTA, D-STOPNEW, D-CANCEL)
    if (!staff && clinic.status !== "approved") fail(403, "not_approved", "This clinic is not taking tokens online yet.");
    if (s.status === "cancelled") fail(409, "cancelled", `${doc.name} is not available for this session: ${s.cancel_note || "cancelled"}.`);
    if (s.status === "ended") fail(409, "ended", "This session has ended. Please choose the next session.");
    if (s.stop_new && !(staff && force)) fail(409, "stopped", "The doctor is not taking new tokens for this session.");
    if (!staff && s.planned_end <= t) fail(409, "over", "This session's time is over. Please choose the next session.");
    if (source === "online") {
      if (!settings.remote_booking) fail(403, "no_online", "This clinic gives tokens only at the clinic.");
      const opens = s.planned_start - settings.booking_opens_hours * 60 * MIN;
      if (t < opens) fail(409, "not_open", `Online tokens for this session open at ${istClock(opens)}.`);
    }
    if (source === "qr") {
      if (String(input.checkinCode ?? "") !== clinic.display_key.slice(0, 8))
        fail(403, "bad_code", "Please scan the QR code at the clinic to take a token there.");
    }
    const limit = s.token_limit;
    if (limit && !(staff && force)) {
      const used = countedTokens(s.id);
      if (used >= limit) fail(409, "full", `All ${limit} tokens for this session are taken.`);
      if (source === "online") {
        const cap = Math.floor(limit * settings.remote_share);
        if (countedTokens(s.id, "online") >= cap)
          fail(409, "online_full", "Online tokens are finished for this session. Remaining tokens are given at the clinic.");
      }
    }

    // ---- who (P-DUP, P-FAMILY, P-SPAM)
    const name = cleanText(input.name, 60, "the patient's name");
    const phone = staff ? normPhone(input.phone) : normPhone(input.phone || fail(400, "missing", "Please enter your mobile number."));
    if (!staff && settings.require_otp) checkOtp(phone, input.otp);
    if (phone) {
      const mine = all<Visit>(`SELECT * FROM visits WHERE session_id = ? AND phone = ? AND status IN ('waiting','called','in_consult','parked')`, s.id, phone);
      const same = mine.find((v) => v.name.toLowerCase() === name.toLowerCase());
      if (same) throw new AppError(409, "duplicate", `${name} already has token ${same.token} for this session.`, { publicId: same.public_id });
      if (!staff && mine.length >= settings.tokens_per_phone)
        fail(409, "phone_limit", `One mobile number can hold at most ${settings.tokens_per_phone} tokens for a session.`);
      if (source === "online") {
        const ns = get<{ n: number }>(
          "SELECT COUNT(*) AS n FROM visits WHERE clinic_id = ? AND phone = ? AND status = 'no_show' AND joined_at > ?",
          clinic.id, phone, t - 30 * 24 * 60 * MIN)!.n;
        if (ns >= 3) fail(403, "noshow_block", "This number missed 3 recent tokens, so online tokens are paused for it. Please take a token at the clinic.");
      }
    }

    // ---- what kind of visit
    const types = visitTypesOf(clinic.id).filter((x) => x.active);
    let typeId: number | null = null;
    if (input.visitTypeId !== undefined && input.visitTypeId !== null && input.visitTypeId !== "") {
      const vt = types.find((x) => x.id === Number(input.visitTypeId)) ?? fail(400, "bad_type", "Unknown visit type.");
      if (!staff && !vt.online) fail(400, "type_desk", `"${vt.name}" can only be booked at the clinic.`);
      typeId = vt.id;
    } else if (types.length) typeId = types[0].id;

    const age = input.age === undefined || input.age === null || input.age === "" ? null : Math.round(Number(input.age));
    if (age !== null && (!Number.isFinite(age) || age < 0 || age > 120)) fail(400, "bad_age", "Please enter a valid age.");
    const travel = input.travelMinutes === undefined || input.travelMinutes === null || input.travelMinutes === ""
      ? null : Math.min(300, Math.max(0, Math.round(Number(input.travelMinutes))));
    const priority = staff ? Math.min(2, Math.max(0, Math.round(Number(input.priority ?? 0)) || 0)) : 0;

    // ---- where in the line (slot mode / tokens / urgent / priority)
    let slotAt: number | null = null;
    if (doc.queue_mode !== "tokens" && input.slotAt !== undefined && input.slotAt !== null && input.slotAt !== "") {
      slotAt = Number(input.slotAt);
      const free = slotsFor(s).find((x) => x.at === slotAt) ?? fail(400, "bad_slot", "That time slot does not exist.");
      if (!free.free) fail(409, "slot_taken", "Sorry, that time slot was just taken. Please pick another.");
      if (source === "online" && !free.online) fail(409, "slot_desk", "That slot is kept for patients at the clinic.");
    } else if (doc.queue_mode === "slots" && source === "online") {
      fail(400, "need_slot", "Please choose a time slot.");
    }
    const snap = snapshot(s.id);
    const ordered = orderedWaiting(s, settings);
    const token = takeToken(s);
    const key = insertKey(ordered, priority, keyOf(slotAt ?? t, token), settings);
    const pub = randomId();
    run(
      `INSERT INTO visits(public_id, session_id, clinic_id, token, slot_at, name, phone, age, visit_type_id, source, priority, priority_note,
         status, order_key, travel_minutes, joined_at, arrived_at, note)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?, 'waiting', ?,?,?,?,?)`,
      pub, s.id, clinic.id, token, slotAt, name, phone, age, typeId, source, priority,
      cleanText(input.priorityNote, 80, "", false), key, travel, t, source === "online" ? null : t, cleanText(input.note, 200, "", false));
    const v = get<Visit>("SELECT * FROM visits WHERE public_id = ?", pub)!;
    const est = estimatesFor(s.id).get(v.id);
    if (est?.minutes !== null && est?.minutes !== undefined) run("UPDATE visits SET estimate_at_join = ? WHERE id = ?", est.minutes, v.id);

    const ver = bumpSession(s.id);
    const publicNote = priority === 2 ? `Urgent patient added at ${istClock(t)} — others may wait a little longer` : "";
    audit({ clinicId: clinic.id, sessionId: s.id, visitId: v.id, actor, action: `visit.join.${source}`, detail: `token ${token}`, publicNote, undo: staff ? snap : null, afterVersion: ver });
    tell(v.id, "joined", `Token ${token} confirmed`,
      `${doc.name}${s.substitute ? ` (today: ${s.substitute})` : ""} · ${clinic.name}. Keep this page; it updates live.`);
    changed(clinic.id, s.id);
    return visitById(v.id);
  });
}

type VisitAction =
  | "checkin" | "start" | "done" | "skip" | "recall" | "no_show" | "cancel" | "park" | "return" | "revisit" | "priority" | "move";

/** Staff (or the patient, for cancel / checkin) acting on one token. */
export function visitAction(
  visitId: number, action: VisitAction, actor: Actor,
  opts: { expect?: number; note?: string; priority?: number; position?: number; code?: string } = {},
): Visit {
  return tx(() => {
    const v = visitById(visitId);
    const s = sessionById(v.session_id);
    checkVersion(s, opts.expect);
    const settings = settingsOf(s.clinic_id);
    const snap = snapshot(s.id);
    const t = now();
    let publicNote = "";
    const need = (ok: boolean, msg: string) => { if (!ok) fail(409, "bad_state", msg); };

    switch (action) {
      case "checkin": { // P-ARRIVE
        need(v.status === "waiting" || v.status === "parked", "This token is not waiting.");
        if (actor === PATIENT) {
          const c = clinicById(s.clinic_id);
          if (opts.code !== c.display_key.slice(0, 8)) fail(403, "bad_code", "Scan the QR code at the clinic to check in.");
        }
        if (v.arrived_at) return v;
        run("UPDATE visits SET arrived_at = ?, version = version + 1 WHERE id = ?", t, v.id);
        tell(v.id, "checkin", "You're checked in", "Please wait in the clinic; we'll alert you when it's your turn.");
        break;
      }
      case "start": // patient entered the cabin
        need(v.status === "called", "Only a called patient can be started.");
        run("UPDATE visits SET status = 'in_consult', started_at = ?, arrived_at = COALESCE(arrived_at, ?), version = version + 1 WHERE id = ?", t, t, v.id);
        break;
      case "done": // R-DONE
        need(v.status === "called" || v.status === "in_consult", "This patient is not with the doctor.");
        run(`UPDATE visits SET status = 'done', started_at = COALESCE(started_at, called_at), ended_at = ?,
             end_reason = CASE WHEN note LIKE '%[revisit]%' THEN 'done_revisit' ELSE 'done' END, version = version + 1 WHERE id = ?`, t, v.id);
        tell(v.id, "done", "Visit complete", "Thank you for visiting. Get well soon!");
        break;
      case "recall": // R-RECALL
        need(v.status === "called", "Only a called patient can be called again.");
        run("UPDATE visits SET call_count = call_count + 1, called_at = ?, version = version + 1 WHERE id = ?", t, v.id);
        tell(v.id, "called", `Token ${v.token}: please go in now`, "You have been called again. Please go to the doctor's room.");
        break;
      case "skip": { // R-SKIP → P-LATE
        need(v.status === "called" || v.status === "waiting", "This patient cannot be skipped now.");
        applyMiss(v, s, settings, "Called but not present");
        break;
      }
      case "no_show": // P-NOSHOW
        need(v.status === "waiting" || v.status === "called" || v.status === "parked", "This token is not waiting.");
        run("UPDATE visits SET status = 'no_show', ended_at = ?, end_reason = 'no_show', version = version + 1 WHERE id = ?", t, v.id);
        tell(v.id, "no_show", "Token closed", "You were marked as not present. Please take a new token if you still need to see the doctor.");
        break;
      case "cancel": // P-CANCEL
        need(v.status === "waiting" || v.status === "parked" || (actor !== PATIENT && v.status === "called"), "This token can no longer be cancelled.");
        run("UPDATE visits SET status = 'cancelled', ended_at = ?, end_reason = ?, version = version + 1 WHERE id = ?",
          t, actor === PATIENT ? "patient_cancelled" : "staff_cancelled", v.id);
        releasePassOf(v.id, v.pass_id);
        tell(v.id, "cancelled", "Token cancelled", (actor === PATIENT ? "Your token is cancelled. The patients after you have moved up." : `The clinic cancelled your token${opts.note ? ": " + opts.note : "."}`)
          + (v.pass_id ? " Your report pass can be used again for another sitting." : ""));
        break;
      case "park": // P-PARK (sent for a test / eye drops)
        need(v.status === "called" || v.status === "in_consult" || v.status === "waiting", "This patient cannot be sent for a test now.");
        run("UPDATE visits SET status = 'parked', parked_at = ?, park_note = ?, called_at = NULL, started_at = NULL, version = version + 1 WHERE id = ?",
          t, (opts.note || "Sent for a test").slice(0, 80), v.id);
        tell(v.id, "parked", opts.note || "Sent for a test", "When you are back, tell the reception — you'll go in next without a new token.");
        break;
      case "return": { // P-PARK back
        need(v.status === "parked", "This patient is not away.");
        const ordered = orderedWaiting(s, settings);
        const key = keyAfter(ordered, settings.park_return_after, keyOf(t));
        run("UPDATE visits SET status = 'waiting', order_key = ?, arrived_at = COALESCE(arrived_at, ?), version = version + 1 WHERE id = ?", key, t, v.id);
        tell(v.id, "returned", "Welcome back", settings.park_return_after === 0 ? "You are next in line." : `You'll go in after ${settings.park_return_after} patient${settings.park_return_after > 1 ? "s" : ""}.`);
        break;
      }
      case "revisit": { // P-REVISIT
        need(v.status === "done", "Only a finished visit can come back.");
        const ordered = orderedWaiting(s, settings);
        const key = keyAfter(ordered, settings.park_return_after, keyOf(t));
        run("UPDATE visits SET status = 'waiting', order_key = ?, called_at = NULL, started_at = NULL, ended_at = NULL, end_reason = '', note = note || ' [revisit]', version = version + 1 WHERE id = ?", key, v.id);
        tell(v.id, "returned", "Back in the queue", "You'll see the doctor again shortly.");
        break;
      }
      case "priority": { // P-PRIORITY / P-EMERG for someone already waiting
        need(v.status === "waiting", "Only a waiting patient's priority can change.");
        const p = Math.min(2, Math.max(0, Math.round(opts.priority ?? 0)));
        const others = orderedWaiting(s, settings).filter((x) => x.id !== v.id);
        const key = p === 0 ? v.order_key : insertKey(others, p, v.order_key, settings);
        run("UPDATE visits SET priority = ?, priority_note = ?, order_key = ?, version = version + 1 WHERE id = ?", p, (opts.note ?? "").slice(0, 80), key, v.id);
        if (p === 2) publicNote = `Urgent patient moved ahead at ${istClock(t)} — others may wait a little longer`;
        break;
      }
      case "move": { // R-REORDER
        need(v.status === "waiting", "Only a waiting patient can be moved.");
        const note = (opts.note ?? "").trim();
        if (!note) fail(400, "need_reason", "Please give a short reason for changing the order.");
        const others = orderedWaiting(s, settings).filter((x) => x.id !== v.id);
        const pos = Math.max(0, Math.min(others.length, Math.round(opts.position ?? 0)));
        const key = keyAfter(others, pos, keyOf(t));
        run("UPDATE visits SET order_key = ?, version = version + 1 WHERE id = ?", key, v.id);
        tell(v.id, "moved", "Your place in the queue changed", `Reception moved you to place ${pos + 1}: ${note}.`);
        publicNote = `Order changed by reception: ${note}`;
        break;
      }
    }
    const ver = bumpSession(s.id);
    audit({ clinicId: s.clinic_id, sessionId: s.id, visitId: v.id, actor, action: `visit.${action}`, detail: opts.note ?? "", publicNote, undo: snap, afterVersion: ver });
    changed(s.clinic_id, s.id);
    return visitById(v.id);
  });
}

/** Missed turn: move back N places, or no-show after too many misses (P-LATE, P-NOTARRIVED). */
function applyMiss(v: Visit, s: Session, settings: Settings, why: string): void {
  const t = now();
  const misses = v.misses + 1;
  if (misses >= settings.max_misses) {
    run("UPDATE visits SET status = 'no_show', misses = ?, ended_at = ?, end_reason = 'no_show', version = version + 1 WHERE id = ?", misses, t, v.id);
    tell(v.id, "no_show", "Token closed — missed your turn again",
      "You were called but not present twice, so the token is closed. Please speak to reception if you are in the clinic.");
    return;
  }
  const others = orderedWaiting(s, settings).filter((x) => x.id !== v.id);
  const key = missedKey(others, settings.move_back_places, keyOf(t));
  run("UPDATE visits SET status = 'waiting', misses = ?, order_key = ?, called_at = NULL, version = version + 1 WHERE id = ?", misses, key, v.id);
  tell(v.id, "missed", "You missed your turn",
    `${why}. You have been moved back ${settings.move_back_places} places — please come to the clinic now. If you miss it again, the token will be closed.`);
}

/** Call the next patient (R-CALL). Finishes whoever is with this desk, starts the doctor's session if needed. */
export function callNext(sessionId: number, actor: Actor, opts: { expect?: number; desk?: string } = {}): Visit | null {
  return tx(() => {
    const s = sessionById(sessionId);
    checkVersion(s, opts.expect);
    if (s.status === "ended" || s.status === "cancelled") fail(409, "closed", "This session is closed.");
    const settings = settingsOf(s.clinic_id);
    const snap = snapshot(s.id);
    const t = now();
    const desk = (opts.desk ?? "").slice(0, 30);
    const doc = doctorById(s.doctor_id);

    if (s.status === "scheduled") {
      run("UPDATE sessions SET status = 'running', actual_start = COALESCE(actual_start, ?) WHERE id = ?", t, s.id);
      for (const w of activeVisits(s.id)) tell(w.id, "arrived", `${s.substitute || doc.name} has arrived`, "The queue has started moving.");
    } else if (s.status === "break" || s.status === "away") {
      run("UPDATE sessions SET status = 'running', break_until = NULL, away_note = '' WHERE id = ?", s.id);
    }
    // finish the patient(s) this desk was seeing (with one doctor: everyone with the doctor)
    const withDoc = visitsOf(s.id).filter((v) => (v.status === "called" || v.status === "in_consult") && (s.servers <= 1 || v.served_by === desk));
    for (const v of withDoc) {
      run(`UPDATE visits SET status = 'done', started_at = COALESCE(started_at, called_at), ended_at = ?,
           end_reason = CASE WHEN note LIKE '%[revisit]%' THEN 'done_revisit' ELSE 'done' END, version = version + 1 WHERE id = ?`, t, v.id);
    }

    let next: Visit | null = null;
    for (let guard = 0; guard < 500; guard++) {
      const ordered = orderedWaiting(s, settings);
      const cand = ordered[0];
      if (!cand) break;
      if (settings.not_arrived === "pass" && cand.source === "online" && !cand.arrived_at) {
        applyMiss(cand, s, settings, "Your turn came but you had not checked in at the clinic");
        continue;
      }
      next = cand;
      break;
    }
    if (next) {
      run("UPDATE visits SET status = 'called', called_at = ?, call_count = 1, served_by = ?, version = version + 1 WHERE id = ?", t, desk, next.id);
      const room = desk ? ` (${desk})` : "";
      tell(next.id, "called", `Token ${next.token}: it's your turn`,
        next.arrived_at ? `Please go to ${s.substitute || doc.name}${room} now.` : `Please go to ${s.substitute || doc.name}${room} now. You are not checked in — if you are not at the clinic, hurry: after ${settings.grace_minutes} min you will be moved back.`);
    }
    const ver = bumpSession(s.id);
    audit({ clinicId: s.clinic_id, sessionId: s.id, visitId: next?.id ?? null, actor, action: "visit.call", detail: next ? `token ${next.token}` : "queue empty", undo: snap, afterVersion: ver });
    changed(s.clinic_id, s.id);
    return next ? visitById(next.id) : null;
  });
}

/** Move a token to another doctor's session (P-TRANSFER: sent by doctor, goes near the front; P-WRONGDOC: keeps its place). */
export function transferVisit(visitId: number, toSessionId: number, actor: Actor, opts: { keepPlace?: boolean; note?: string; expect?: number } = {}): Visit {
  return tx(() => {
    const v = visitById(visitId);
    const from = sessionById(v.session_id);
    checkVersion(from, opts.expect);
    const to = sessionById(toSessionId);
    if (to.id === from.id) fail(400, "same", "That is the same session.");
    if (to.clinic_id !== from.clinic_id) fail(400, "other_clinic", "Tokens can only move within the same clinic.");
    if (to.status === "ended" || to.status === "cancelled") fail(409, "closed", "That session is closed.");
    if (!["waiting", "called", "in_consult", "parked", "done"].includes(v.status)) fail(409, "bad_state", "This token cannot be moved.");
    const settings = settingsOf(to.clinic_id);
    const snap = snapshot(from.id);
    const t = now();
    const ordered = orderedWaiting(to, settings);
    // wrong doctor: same place as if they had booked there at the same time; sent by the doctor: near the front
    const token = takeToken(to);
    const key = opts.keepPlace ? keyOf(v.joined_at, token) : keyAfter(ordered, settings.park_return_after, keyOf(t));
    const pub = randomId();
    run(
      `INSERT INTO visits(public_id, session_id, clinic_id, token, name, phone, age, visit_type_id, source, priority, priority_note,
         status, order_key, travel_minutes, joined_at, arrived_at, carried_from, note)
       VALUES(?,?,?,?,?,?,?,?,?,?,?, 'waiting', ?,?,?,?,?,?)`,
      pub, to.id, to.clinic_id, token, v.name, v.phone, v.age, v.visit_type_id, v.source, v.priority, v.priority_note,
      key, v.travel_minutes, v.joined_at, v.arrived_at ?? (v.status === "done" || v.status === "in_consult" || v.status === "called" ? t : null), v.id, v.note);
    const nv = get<Visit>("SELECT * FROM visits WHERE public_id = ?", pub)!;
    run("UPDATE push_subs SET visit_id = ? WHERE visit_id = ?", nv.id, v.id);
    if (v.status !== "done") movePassTo(v.id, nv.id, v.pass_id);
    if (v.status === "called" || v.status === "in_consult") {
      run("UPDATE visits SET started_at = COALESCE(started_at, called_at), ended_at = ?, status = 'moved', end_reason = 'transferred', version = version + 1 WHERE id = ?", t, v.id);
    } else {
      run("UPDATE visits SET status = 'moved', end_reason = 'transferred', ended_at = ?, version = version + 1 WHERE id = ?", t, v.id);
    }
    const doc = doctorById(to.doctor_id);
    tell(nv.id, "transferred", `Moved to ${doc.name}`,
      `${opts.note ? opts.note + ". " : ""}Your new token is ${token} with ${to.substitute || doc.name}${opts.keepPlace ? "" : " — you'll be seen soon"}.`);
    const v1 = bumpSession(from.id);
    bumpSession(to.id);
    audit({ clinicId: from.clinic_id, sessionId: from.id, visitId: v.id, actor, action: "visit.transfer", detail: `to session ${to.id} token ${token}`, undo: snap, afterVersion: v1 });
    changed(from.clinic_id, from.id);
    changed(to.clinic_id, to.id);
    return nv;
  });
}

/** Undo the last staff action on a session, if nothing else happened since and it is under 2 minutes old (R-UNDO). */
export function undoLast(sessionId: number, actor: Actor): string {
  return tx(() => {
    const s = sessionById(sessionId);
    const last = get<{ id: number; action: string; undo: string | null; after_version: number | null; at: number; undone: number }>(
      "SELECT id, action, undo, after_version, at, undone FROM audit WHERE session_id = ? AND after_version IS NOT NULL ORDER BY id DESC LIMIT 1", s.id);
    if (!last || !last.undo || last.undone) fail(409, "nothing", "There is nothing to undo.");
    if (now() - last!.at > UNDO_WINDOW) fail(409, "too_old", "Undo is only possible within 2 minutes.");
    if (last!.after_version !== s.version) fail(409, "changed", "Something else happened after that action, so it can't be undone.");
    const snap = JSON.parse(last!.undo!) as Snapshot;
    restore(snap);
    run("UPDATE audit SET undone = 1 WHERE id = ?", last!.id);
    const ver = bumpSession(s.id);
    audit({ clinicId: s.clinic_id, sessionId: s.id, actor, action: "undo", detail: last!.action, afterVersion: ver });
    // patients' pages show the restored state live
    changed(s.clinic_id, s.id);
    return last!.action;
  });
}

/** Lost link: tokens of a phone number at a clinic, today and later (P-LOSTLINK). */
export function lookupTokens(clinicId: number, phoneRaw: unknown): { publicId: string; token: number; date: string; doctor: string; status: string }[] {
  const phone = normPhone(phoneRaw) || fail(400, "missing", "Please enter your mobile number.");
  return all<{ public_id: string; token: number; date: string; doctor: string; status: string }>(
    `SELECT v.public_id, v.token, s.date, d.name AS doctor, v.status FROM visits v
       JOIN sessions s ON s.id = v.session_id JOIN doctors d ON d.id = s.doctor_id
     WHERE v.clinic_id = ? AND v.phone = ? AND s.planned_end > ? AND v.status IN ('waiting','called','in_consult','parked')
     ORDER BY s.planned_start`, clinicId, phone, now() - 6 * 60 * MIN,
  ).map((r) => ({ publicId: r.public_id, token: r.token, date: r.date, doctor: r.doctor, status: r.status }));
}

/** Patient sets / changes how far they live (P-ALERTS "leave now"). */
export function setTravel(visitId: number, minutes: unknown): void {
  const m = Math.min(300, Math.max(0, Math.round(Number(minutes))));
  if (!Number.isFinite(m)) fail(400, "bad", "Please enter minutes.");
  run("UPDATE visits SET travel_minutes = ?, version = version + 1 WHERE id = ?", m, visitId);
  run("DELETE FROM alerts_sent WHERE visit_id = ? AND key = 'leave'", visitId);
  const v = visitById(visitId);
  changed(v.clinic_id, v.session_id);
}

export { doctorById };
