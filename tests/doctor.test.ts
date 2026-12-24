// Doctor / session cases (D-*) — the cause of wasted trips.
import { test } from "node:test";
import assert from "node:assert/strict";
import { advance, at, DAY, DESK, kinds, MIN, online, sess, setNow, visit, walkin, world } from "./helpers.ts";
import { cancelSession, endSession, sessionAction, sessionsOf, statusInfo, sweepSessions } from "../server/sessions.ts";
import { addException, removeException } from "../server/admin.ts";
import { callNext, joinQueue } from "../server/visits.ts";
import { sessionCard, tokenView } from "../server/views.ts";
import { all, get } from "../server/db.ts";
import { addDays } from "../server/time.ts";
import { AppError } from "../server/types.ts";

test("D-SCHED: timetable creates sessions for the coming week, status 'Expected'", () => {
  const w = world();
  const list = sessionsOf(w.clinicId, DAY, 7);
  assert.equal(list.length, 7);
  assert.equal(statusInfo(w.session).code, "expected");
  assert.match(statusInfo(w.session).detail, /10:00/);
});

test("D-NOTYET / W-NOTSTARTED: estimate counts from the planned start", () => {
  const w = world();
  setNow(at("09:00"));
  const a = walkin(w.session.id, "A");
  const e = tokenView(a.public_id).visit.estimate!;
  assert.equal(e.fromStart, true);
  assert.equal(e.minutes, 60); // first in line, doctor due at 10:00
});

test("D-LATE: late by 30 min → everyone told, estimate shifts", () => {
  const w = world();
  setNow(at("09:30"));
  const a = online(w.session.id, "A");
  sessionAction(w.session.id, "late", DESK, { minutes: 30, note: "stuck in traffic" });
  const s = sess(w.session.id);
  assert.equal(s.eta, at("10:30"));
  assert.equal(statusInfo(s).code, "late");
  assert.ok(kinds(a.id).includes("late"));
  assert.equal(tokenView(a.public_id).visit.estimate!.minutes, 60);
});

test("D-ARRIVED: arrival notifies patients and starts the clock", () => {
  const w = world();
  setNow(at("09:55"));
  const a = walkin(w.session.id, "A");
  sessionAction(w.session.id, "arrive", DESK);
  assert.equal(sess(w.session.id).status, "running");
  assert.ok(kinds(a.id).includes("arrived"));
  assert.throws(() => sessionAction(w.session.id, "arrive", DESK), /Already/);
});

test("D-NOARRIVE: 15 min past start without arrival → 'not confirmed', not a fake 'on time'", () => {
  const w = world();
  setNow(at("09:00"));
  const a = online(w.session.id, "A");
  setNow(at("10:16"));
  sweepSessions();
  const s = sess(w.session.id);
  assert.equal(statusInfo(s).code, "unconfirmed");
  assert.ok(kinds(a.id).includes("unconfirmed"));
  sweepSessions(); // only once
  assert.equal(kinds(a.id).filter((k) => k === "unconfirmed").length, 1);
});

test("D-ABSENT: leave entered in advance → session closed, booked patients told, booking refused", () => {
  const w = world();
  const a = online(w.session.id, "A");
  addException(w.clinicId, { kind: "leave", doctorId: w.doctorId, date: DAY, note: "family function" }, DESK);
  const s = sess(w.session.id);
  assert.equal(s.status, "cancelled");
  assert.equal(statusInfo(s).label, "Not available");
  assert.equal(visit(a.id).status, "cancelled");
  assert.ok(kinds(a.id).includes("cancelled"));
  assert.throws(() => online(w.session.id, "B"), (e: AppError) => e.code === "cancelled");
  assert.equal(sessionCard(s).booking.open, false);
});

test("D-ABSENT: removing the leave reopens the session", () => {
  const w = world();
  addException(w.clinicId, { kind: "leave", doctorId: w.doctorId, date: DAY }, DESK);
  const ex = get<{ id: number }>("SELECT id FROM exceptions")!;
  removeException(w.clinicId, ex.id, DESK);
  assert.equal(sess(w.session.id).status, "scheduled");
});

test("D-HOLIDAY: clinic-wide holiday closes every doctor's session for those days", () => {
  const w = world();
  addException(w.clinicId, { kind: "holiday", date: DAY, to: addDays(DAY, 1), note: "Diwali" }, DESK);
  const list = all<{ status: string; date: string }>("SELECT status, date FROM sessions WHERE date IN (?, ?)", DAY, addDays(DAY, 1));
  assert.ok(list.length >= 2 && list.every((s) => s.status === "cancelled"));
});

test("D-CANCEL: last-minute cancel → everyone told not to come; optional carry to next session", () => {
  const w = world();
  const a = online(w.session.id, "A");
  const b = walkin(w.session.id, "B");
  cancelSession(w.session.id, "Doctor unwell", DESK, { carry: true });
  assert.equal(visit(a.id).status, "moved");
  const moved = get<{ session_id: number; priority: number; token: number }>("SELECT session_id, priority, token FROM visits WHERE carried_from = ?", a.id)!;
  assert.notEqual(moved.session_id, w.session.id);
  assert.equal(moved.priority, 1);
  // the old link still works and follows the token
  assert.equal(tokenView(a.public_id).visit.token, moved.token);
  assert.ok(tokenView(a.public_id).movedFrom);
  assert.equal(visit(b.id).status, "moved");
});

test("D-BREAK: break adds remaining break time to estimates", () => {
  const w = world();
  setNow(at("10:00"));
  sessionAction(w.session.id, "arrive", DESK);
  const a = walkin(w.session.id, "A");
  sessionAction(w.session.id, "break", DESK, { minutes: 20 });
  assert.equal(statusInfo(sess(w.session.id)).code, "break");
  assert.equal(tokenView(a.public_id).visit.estimate!.minutes, 20);
  callNext(w.session.id, DESK); // calling ends the break
  assert.equal(sess(w.session.id).status, "running");
});

test("D-EMERG: doctor called away → estimate becomes 'unknown', not a fake number", () => {
  const w = world();
  setNow(at("10:00"));
  sessionAction(w.session.id, "arrive", DESK);
  const a = walkin(w.session.id, "A");
  sessionAction(w.session.id, "away", DESK, { note: "Called to hospital for surgery" });
  const e = tokenView(a.public_id).visit.estimate!;
  assert.equal(e.minutes, null);
  assert.equal(e.unknown, "away");
  assert.ok(kinds(a.id).includes("away"));
  sessionAction(w.session.id, "resume", DESK);
  assert.notEqual(tokenView(a.public_id).visit.estimate!.minutes, null);
});

test("D-LEFT / R-ENDDAY: doctor leaves early → leftovers carried to evening with priority, in order", () => {
  const w = world();
  // add an evening sitting the same day
  setNow(at("10:00"));
  sessionAction(w.session.id, "arrive", DESK);
  const a = walkin(w.session.id, "A");
  const b = walkin(w.session.id, "B");
  const c = walkin(w.session.id, "C");
  callNext(w.session.id, DESK); // A in
  const res = endSession(w.session.id, DESK, { note: "Doctor had to leave" });
  assert.equal(res.carried, 2);
  assert.equal(visit(a.id).status, "done");
  const next = all<{ name: string; order_key: number; session_id: number }>("SELECT name, order_key, session_id FROM visits WHERE carried_from IN (?, ?) ORDER BY order_key", b.id, c.id);
  assert.deepEqual(next.map((x) => x.name), ["B", "C"]);
  // they are ahead of someone who books there normally
  const later = walkin(next[0].session_id, "D");
  assert.ok(visit(later.id).order_key > next[1].order_key);
});

test("D-LEFT with leftover=cancel: leftovers cancelled and told", () => {
  const w = world({ settings: { leftover: "cancel" } });
  setNow(at("10:00"));
  const b = walkin(w.session.id, "B");
  endSession(w.session.id, DESK);
  assert.equal(visit(b.id).status, "cancelled");
  assert.ok(kinds(b.id).includes("cancelled"));
});

test("D-QUOTA: token limit reached → public page says so before travelling", () => {
  const w = world({ limit: 3 });
  walkin(w.session.id, "A");
  walkin(w.session.id, "B");
  walkin(w.session.id, "C");
  const card = sessionCard(sess(w.session.id));
  assert.equal(card.booking.open, false);
  assert.match(card.booking.reason, /All tokens/);
  assert.throws(() => walkin(w.session.id, "D"), (e: AppError) => e.code === "full");
  // reception can still squeeze in a real emergency
  assert.ok(joinQueue(w.session.id, "walkin", { name: "E", priority: 2 }, DESK, true));
});

test("D-STOPNEW: no new tokens, but existing tokens still served", () => {
  const w = world();
  setNow(at("10:00"));
  const a = walkin(w.session.id, "A");
  sessionAction(w.session.id, "stop_new", DESK);
  assert.throws(() => online(w.session.id, "B"), (e: AppError) => e.code === "stopped");
  assert.equal(callNext(w.session.id, DESK)!.id, a.id);
});

test("D-SUBST: substitute doctor → patients told, name shown", () => {
  const w = world();
  const a = online(w.session.id, "A");
  addException(w.clinicId, { kind: "substitute", doctorId: w.doctorId, date: DAY, substitute: "Dr. Mehta" }, DESK);
  assert.equal(sess(w.session.id).substitute, "Dr. Mehta");
  assert.ok(kinds(a.id).includes("substitute"));
});

test("D-SPLIT: two doctors on one queue → 'now serving' has two tokens, estimate halves", () => {
  const w = world({ servers: 2, avg: 10 });
  setNow(at("10:00"));
  sessionAction(w.session.id, "arrive", DESK);
  for (const n of ["A", "B", "C", "D", "E"]) walkin(w.session.id, n, { visitTypeId: null });
  const last = walkin(w.session.id, "F");
  const one = tokenView(last.public_id).visit.estimate!.minutes!;
  callNext(w.session.id, DESK, { desk: "Room 1" });
  callNext(w.session.id, DESK, { desk: "Room 2" });
  assert.equal(sessionCard(sess(w.session.id)).nowServing.length, 2);
  // Room 1 calling again only finishes Room 1's patient
  callNext(w.session.id, DESK, { desk: "Room 1" });
  assert.equal(sessionCard(sess(w.session.id)).nowServing.length, 2);
  assert.ok(one < 5 * 10, `estimate ${one} should be below single-doctor time`);
});

test("D-OVERRUN: session left running long after end is closed by the sweeper when nobody waits", () => {
  const w = world();
  setNow(at("10:00"));
  sessionAction(w.session.id, "arrive", DESK);
  setNow(at("17:30"));
  sweepSessions();
  assert.equal(sess(w.session.id).status, "ended");
});

test("Session that never happened: doctor never came, tokens carried/cancelled automatically", () => {
  const w = world({ settings: { leftover: "cancel" } });
  const a = online(w.session.id, "A");
  setNow(at("15:30"));
  sweepSessions();
  const s = sess(w.session.id);
  assert.equal(s.status, "ended");
  assert.equal(statusInfo(s).code, "noshow");
  assert.equal(visit(a.id).status, "cancelled");
});

test("Booking window: online tokens open N hours before start", () => {
  const w = world({ settings: { booking_opens_hours: 1 } });
  setNow(at("08:00"));
  assert.throws(() => online(w.session.id, "A"), (e: AppError) => e.code === "not_open");
  advance(61 * MIN);
  assert.ok(online(w.session.id, "A"));
});
