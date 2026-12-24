// Patient / token cases (P-*).
import { test } from "node:test";
import assert from "node:assert/strict";
import { advance, at, DESK, kinds, MIN, online, phone, sess, setNow, visit, walkin, world } from "./helpers.ts";
import { sessionAction } from "../server/sessions.ts";
import { callNext, joinQueue, lookupTokens, setTravel, transferVisit, visitAction } from "../server/visits.ts";
import { checkAlerts, deskView, tokenView } from "../server/views.ts";
import { PATIENT } from "../server/common.ts";
import { get, run } from "../server/db.ts";
import { AppError } from "../server/types.ts";

const order = (sid: number) => deskView(sid).queue.map((v) => v.name);

test("P-REMOTE: token from home, live page, not yet arrived", () => {
  const w = world();
  const a = online(w.session.id, "Ravi");
  const t = tokenView(a.public_id);
  assert.equal(t.visit.token, 1);
  assert.equal(t.visit.arrived, false);
  assert.equal(t.visit.place, 1);
  assert.ok(kinds(a.id).includes("joined"));
});

test("P-REMOTE needs a valid mobile number; P-PRIVACY token links are unguessable", () => {
  const w = world();
  assert.throws(() => joinQueue(w.session.id, "online", { name: "X", phone: "12345" }, PATIENT), (e: AppError) => e.code === "bad_phone");
  assert.throws(() => joinQueue(w.session.id, "online", { name: "X" }, PATIENT), (e: AppError) => e.code === "missing");
  const a = online(w.session.id, "A");
  assert.ok(a.public_id.length >= 20);
});

test("P-QR: scanning the clinic QR gives a token that is already checked in; wrong code refused", () => {
  const w = world();
  setNow(at("10:05"));
  const v = joinQueue(w.session.id, "qr", { name: "Q", phone: phone(), checkinCode: w.code }, PATIENT);
  assert.ok(visit(v.id).arrived_at);
  assert.throws(() => joinQueue(w.session.id, "qr", { name: "R", phone: phone(), checkinCode: "nope" }, PATIENT), (e: AppError) => e.code === "bad_code");
});

test("P-WALKIN / P-NOPHONE: reception adds a patient with only a name", () => {
  const w = world();
  const v = walkin(w.session.id, "Grandma Kamala");
  assert.equal(v.phone, "");
  assert.ok(v.arrived_at);
});

test("P-ARRIVE: patient checks in with the door code; from home it is refused", () => {
  const w = world();
  const a = online(w.session.id, "A");
  assert.throws(() => visitAction(a.id, "checkin", PATIENT, { code: "wrong" }), (e: AppError) => e.code === "bad_code");
  visitAction(a.id, "checkin", PATIENT, { code: w.code });
  assert.ok(visit(a.id).arrived_at);
});

test("P-NOTARRIVED (pass): online patient not checked in is passed over and moved back", () => {
  const w = world({ settings: { not_arrived: "pass", move_back_places: 2 } });
  setNow(at("10:00"));
  const a = online(w.session.id, "A");
  walkin(w.session.id, "B");
  walkin(w.session.id, "C");
  walkin(w.session.id, "D");
  const called = callNext(w.session.id, DESK)!;
  assert.equal(called.name, "B");
  assert.equal(visit(a.id).misses, 1);
  assert.ok(kinds(a.id).includes("missed"));
  // A was moved 2 places back (behind B and C); B has now been called
  assert.deepEqual(order(w.session.id), ["C", "A", "D"]);
});

test("P-NOTARRIVED (call): default calls them anyway and warns them", () => {
  const w = world();
  setNow(at("10:00"));
  const a = online(w.session.id, "A");
  walkin(w.session.id, "B");
  assert.equal(callNext(w.session.id, DESK)!.id, a.id);
  assert.match(get<{ body: string }>("SELECT body FROM messages WHERE visit_id = ? AND kind = 'called'", a.id)!.body, /not checked in/);
});

test("P-LATE: called but not present → moved back 3 places; second miss → no-show", () => {
  const w = world({ settings: { move_back_places: 3, max_misses: 2 } });
  setNow(at("10:00"));
  const a = walkin(w.session.id, "A");
  for (const n of ["B", "C", "D", "E"]) walkin(w.session.id, n);
  callNext(w.session.id, DESK);
  visitAction(a.id, "skip", DESK);
  assert.deepEqual(order(w.session.id), ["B", "C", "D", "A", "E"]);
  assert.ok(kinds(a.id).includes("missed"));
  // called again later and missed again
  callNext(w.session.id, DESK); // B
  callNext(w.session.id, DESK); // C
  callNext(w.session.id, DESK); // D
  callNext(w.session.id, DESK); // A
  visitAction(a.id, "skip", DESK);
  assert.equal(visit(a.id).status, "no_show");
});

test("P-NOSHOW: marking no-show closes the token", () => {
  const w = world();
  const a = walkin(w.session.id, "A");
  visitAction(a.id, "no_show", DESK);
  assert.equal(visit(a.id).status, "no_show");
});

test("P-CANCEL: patient cancels; people behind move up and their estimate improves", () => {
  const w = world({ avg: 10 });
  setNow(at("10:00"));
  sessionAction(w.session.id, "arrive", DESK);
  const a = online(w.session.id, "A");
  const b = online(w.session.id, "B");
  const before = tokenView(b.public_id).visit.estimate!.minutes!;
  visitAction(a.id, "cancel", PATIENT);
  const after = tokenView(b.public_id).visit;
  assert.equal(after.place, 1);
  assert.ok(after.estimate!.minutes! < before);
  assert.throws(() => visitAction(a.id, "cancel", PATIENT), /no longer/);
});

test("P-DUP: same phone + same name twice → shows the existing token", () => {
  const w = world();
  const p = phone();
  const a = joinQueue(w.session.id, "online", { name: "Ravi Kumar", phone: p }, PATIENT);
  try {
    joinQueue(w.session.id, "online", { name: "ravi kumar", phone: p }, PATIENT);
    assert.fail("should refuse");
  } catch (e) {
    assert.equal((e as AppError).code, "duplicate");
    assert.equal((e as AppError).data.publicId, a.public_id);
  }
});

test("P-FAMILY: one phone may book for family members up to the limit", () => {
  const w = world({ settings: { tokens_per_phone: 2 } });
  const p = phone();
  joinQueue(w.session.id, "online", { name: "Mother", phone: p }, PATIENT);
  joinQueue(w.session.id, "online", { name: "Child", phone: p }, PATIENT);
  assert.throws(() => joinQueue(w.session.id, "online", { name: "Father", phone: p }, PATIENT), (e: AppError) => e.code === "phone_limit");
});

test("P-SPAM: online share cap keeps tokens for walk-ins; repeat no-shows blocked online", () => {
  const w = world({ limit: 10, settings: { remote_share: 0.3 } });
  online(w.session.id, "A"); online(w.session.id, "B"); online(w.session.id, "C");
  assert.throws(() => online(w.session.id, "D"), (e: AppError) => e.code === "online_full");
  assert.ok(walkin(w.session.id, "E")); // walk-ins still possible

  const w2 = world();
  const p = phone();
  for (let i = 0; i < 3; i++)
    run("INSERT INTO visits(public_id, session_id, clinic_id, token, name, phone, source, status, order_key, joined_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
      `old${i}`, w2.session.id, w2.clinicId, 100 + i, "X", p, "online", "no_show", 0, at("07:00"));
  assert.throws(() => joinQueue(w2.session.id, "online", { name: "Y", phone: p }, PATIENT), (e: AppError) => e.code === "noshow_block");
});

test("P-EMERG: urgent patient goes to the front; everyone sees why", () => {
  const w = world();
  setNow(at("10:00"));
  walkin(w.session.id, "A");
  walkin(w.session.id, "B");
  joinQueue(w.session.id, "walkin", { name: "Accident", priority: 2 }, DESK);
  assert.deepEqual(order(w.session.id), ["Accident", "A", "B"]);
  assert.match(tokenView(deskView(w.session.id).queue[1].publicId).session.notices[0].text, /Urgent/);
  // a second urgent case goes behind the first urgent one
  joinQueue(w.session.id, "walkin", { name: "Burn", priority: 2 }, DESK);
  assert.deepEqual(order(w.session.id), ["Accident", "Burn", "A", "B"]);
});

test("P-PRIORITY: elderly patient placed after 2 patients (setting), never behind their own place", () => {
  const w = world({ settings: { priority_mode: "after", priority_after: 2 } });
  setNow(at("10:00"));
  for (const n of ["A", "B", "C", "D"]) walkin(w.session.id, n);
  joinQueue(w.session.id, "walkin", { name: "Elder", priority: 1, priorityNote: "80 years" }, DESK);
  assert.deepEqual(order(w.session.id), ["A", "B", "Elder", "C", "D"]);
  const w2 = world({ settings: { priority_mode: "front" } });
  setNow(at("10:00"));
  for (const n of ["A", "B"]) walkin(w2.session.id, n);
  joinQueue(w2.session.id, "walkin", { name: "Pregnant", priority: 1 }, DESK);
  assert.deepEqual(order(w2.session.id), ["Pregnant", "A", "B"]);
});

test("P-REPORT: one 'showing reports' visit goes in after every 3 regular patients", () => {
  const w = world({ settings: { quick_every: 3 } });
  setNow(at("10:00"));
  const rep = get<{ id: number }>("SELECT id FROM visit_types WHERE quick = 1")!.id;
  walkin(w.session.id, "R1", { visitTypeId: rep });
  for (const n of ["A", "B", "C", "D", "E"]) walkin(w.session.id, n);
  walkin(w.session.id, "R2", { visitTypeId: rep });
  // R1 joined first so goes first; then 3 regulars, then R2 jumps ahead of D, E
  assert.deepEqual(order(w.session.id), ["R1", "A", "B", "C", "R2", "D", "E"]);
});

test("P-PARK: sent for a test, comes back and goes in after 1 patient without a new token", () => {
  const w = world({ settings: { park_return_after: 1 } });
  setNow(at("10:00"));
  const a = walkin(w.session.id, "A");
  for (const n of ["B", "C", "D"]) walkin(w.session.id, n);
  callNext(w.session.id, DESK); // A in
  visitAction(a.id, "park", DESK, { note: "Eye drops — wait 30 min" });
  assert.equal(visit(a.id).status, "parked");
  assert.equal(tokenView(a.public_id).visit.parkNote, "Eye drops — wait 30 min");
  callNext(w.session.id, DESK); // B in
  advance(30 * MIN);
  visitAction(a.id, "return", DESK);
  assert.deepEqual(order(w.session.id), ["C", "A", "D"]);
  assert.equal(visit(a.id).token, a.token);
});

test("P-TRANSFER: doctor sends patient to another doctor → near the front there, link follows", () => {
  const w = world();
  setNow(at("10:00"));
  const d2 = run("INSERT INTO doctors(clinic_id, name, speciality) VALUES(?,?,?)", w.clinicId, "Dr. Iyer", "Cardiology").id;
  const s2 = run("INSERT INTO sessions(clinic_id, doctor_id, date, planned_start, planned_end) VALUES(?,?,?,?,?)", w.clinicId, d2, w.session.date, at("10:00"), at("13:00")).id;
  walkin(s2, "X"); walkin(s2, "Y"); walkin(s2, "Z");
  const a = walkin(w.session.id, "A");
  callNext(w.session.id, DESK);
  const nv = transferVisit(a.id, s2, DESK, { note: "Needs ECG review" });
  assert.equal(visit(a.id).status, "moved");
  assert.deepEqual(order(s2), ["X", "A", "Y", "Z"]);
  assert.equal(tokenView(a.public_id).publicId, nv.public_id);
});

test("P-WRONGDOC: booked the wrong doctor → moved keeping the place by booking time", () => {
  const w = world();
  setNow(at("09:00"));
  const d2 = run("INSERT INTO doctors(clinic_id, name) VALUES(?,?)", w.clinicId, "Dr. B").id;
  const s2 = run("INSERT INTO sessions(clinic_id, doctor_id, date, planned_start, planned_end) VALUES(?,?,?,?,?)", w.clinicId, d2, w.session.date, at("10:00"), at("13:00")).id;
  const a = online(w.session.id, "Early");
  advance(20 * MIN);
  walkin(s2, "Later1");
  walkin(s2, "Later2");
  transferVisit(a.id, s2, DESK, { keepPlace: true });
  assert.deepEqual(order(s2), ["Early", "Later1", "Later2"]);
});

test("P-REVISIT: after the consult, needs to show something again → back near the front", () => {
  const w = world({ settings: { park_return_after: 0 } });
  setNow(at("10:00"));
  const a = walkin(w.session.id, "A");
  walkin(w.session.id, "B");
  walkin(w.session.id, "C");
  callNext(w.session.id, DESK);
  callNext(w.session.id, DESK); // A done, B in
  visitAction(a.id, "revisit", DESK);
  assert.deepEqual(order(w.session.id), ["A", "C"]);
  callNext(w.session.id, DESK); // B done, A in
  callNext(w.session.id, DESK); // A done (revisit, not used for learning)
  assert.equal(visit(a.id).end_reason, "done_revisit");
});

test("P-LOSTLINK: find tokens again by phone number", () => {
  const w = world();
  const p = phone();
  const a = joinQueue(w.session.id, "online", { name: "A", phone: p }, PATIENT);
  const found = lookupTokens(w.clinicId, `+91 ${p}`);
  assert.equal(found.length, 1);
  assert.equal(found[0].publicId, a.public_id);
  assert.deepEqual(lookupTokens(w.clinicId, phone()), []);
});

test("P-ALERTS: N-ahead, you're-next and leave-now alerts, each only once", () => {
  const w = world({ avg: 10, settings: { alert_ahead: [10, 3] } });
  setNow(at("10:00"));
  sessionAction(w.session.id, "arrive", DESK);
  for (let i = 0; i < 4; i++) walkin(w.session.id, `W${i}`);
  const me = online(w.session.id, "Me");
  setTravel(me.id, 20);
  checkAlerts(w.session.id);
  assert.ok(kinds(me.id).includes("ahead")); // 4 ahead ≤ 10
  callNext(w.session.id, DESK);
  callNext(w.session.id, DESK);
  checkAlerts(w.session.id); // 3 ahead (2 waiting + 1 with doctor)
  const aheadAlerts = kinds(me.id).filter((k) => k === "ahead").length;
  assert.equal(aheadAlerts, 2);
  assert.ok(kinds(me.id).includes("leave"));
  checkAlerts(w.session.id);
  assert.equal(kinds(me.id).filter((k) => k === "ahead").length, 2);
  callNext(w.session.id, DESK); // W2 in
  checkAlerts(w.session.id);
  assert.ok(!kinds(me.id).includes("next"));
  callNext(w.session.id, DESK); // W3 in → Me is first in line
  checkAlerts(w.session.id);
  assert.ok(kinds(me.id).includes("next"));
});

test("P-ALERTS: no 'you are next' before the doctor has even started", () => {
  const w = world();
  setNow(at("08:30"));
  const a = online(w.session.id, "A");
  checkAlerts(w.session.id);
  assert.ok(!kinds(a.id).includes("next"));
});

test("Booking refused when the session time is over / ended / cancelled", () => {
  const w = world();
  setNow(at("13:30"));
  assert.throws(() => online(w.session.id, "A"), (e: AppError) => e.code === "over");
  sess(w.session.id);
});

test("Clinic not yet approved: patients cannot take tokens online", () => {
  const w = world({ status: "pending" });
  assert.throws(() => online(w.session.id, "A"), (e: AppError) => e.code === "not_approved");
  assert.ok(walkin(w.session.id, "B")); // staff can still try the system out
});
