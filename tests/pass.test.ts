// "Come back with report" pass (P-REPORTPASS-*).
import { test } from "node:test";
import assert from "node:assert/strict";
import { at, DAY, DESK, kinds, MIN, online, setNow, visit, walkin, world } from "./helpers.ts";
import { callNext, visitAction } from "../server/visits.ts";
import { cancelSession, endSession, sessionAction, sessionsOf } from "../server/sessions.ts";
import { givePass, passById, passView, searchPasses, sweepPasses, usePass, validUntil } from "../server/passes.ts";
import { deskView, tokenView } from "../server/views.ts";
import { undoLast } from "../server/visits.ts";
import { addException, updateSettings } from "../server/admin.ts";
import { PATIENT } from "../server/common.ts";
import { get, run } from "../server/db.ts";
import { addDays } from "../server/time.ts";
import type { AppError } from "../server/types.ts";

const order = (sid: number) => deskView(sid).queue.map((v) => v.name);
const nextSession = (w: { clinicId: number }, date: string) => sessionsOf(w.clinicId, date, 1)[0];

/** Ravi is seen today, told to come back with reports. */
function seenWithPass(w: ReturnType<typeof world>, note = "CBC + X-ray") {
  setNow(at("10:00"));
  const ravi = online(w.session.id, "Ravi");
  callNext(w.session.id, DESK);
  const p = givePass(ravi.id, DESK, note);
  return { ravi, p };
}

test("P-REPORTPASS-GIVE: giving the pass finishes the visit, tells the patient, shows on the token page", () => {
  const w = world();
  const { ravi, p } = seenWithPass(w);
  assert.equal(visit(ravi.id).status, "done");
  assert.equal(p.status, "active");
  assert.ok(kinds(ravi.id).includes("pass"));
  const tv = tokenView(ravi.public_id);
  assert.equal(tv.pass?.status, "active");
  assert.equal(tv.pass?.note, "CBC + X-ray");
  // valid until the end of day 7 (default)
  assert.equal(new Date(validUntil(p) + 330 * MIN).toISOString().slice(0, 10), addDays(DAY, 7));
  // giving it twice returns the same pass
  assert.equal(givePass(ravi.id, DESK).id, p.id);
});

test("P-REPORTPASS-USE: next day the patient goes in after 2 waiting patients, as a short report visit", () => {
  const w = world();
  const { p } = seenWithPass(w);
  const tomorrow = nextSession(w, addDays(DAY, 1));
  setNow(at("10:00", addDays(DAY, 1)));
  sessionAction(tomorrow.id, "arrive", DESK);
  for (const n of ["A", "B", "C", "D"]) walkin(tomorrow.id, n);
  const v = usePass(p.id, tomorrow.id, PATIENT);
  assert.deepEqual(order(tomorrow.id), ["A", "B", "Ravi", "C", "D"]);
  assert.equal(v.pass_id, p.id);
  const row = deskView(tomorrow.id).queue.find((r) => r.name === "Ravi")!;
  assert.equal(row.reportPass, true);
  assert.match(row.visitType, /report/i);
  assert.equal(passById(p.id).status, "used");
});

test("P-REPORTPASS-UNDO: undoing the consult's 'done' withdraws the pass given with it", () => {
  const w = world();
  setNow(at("10:00"));
  const a = walkin(w.session.id, "A");
  callNext(w.session.id, DESK);
  const p = givePass(a.id, DESK);
  undoLast(w.session.id, DESK);
  assert.equal(visit(a.id).status, "called");
  assert.equal(get("SELECT id FROM report_passes WHERE id = ?", p.id), undefined);
});

test("P-REPORTPASS-PLACE: after a long run of regular patients the pass still goes in after 2, not first", () => {
  const w = world();
  const { p } = seenWithPass(w);
  for (const n of ["A", "B", "C", "D", "E", "F", "G"]) walkin(w.session.id, n);
  for (let i = 0; i < 4; i++) callNext(w.session.id, DESK); // 4 regular patients in a row: a short visit would be due
  usePass(p.id, w.session.id, PATIENT);
  assert.deepEqual(order(w.session.id), ["E", "F", "Ravi", "G"]);
});

test("P-REPORTPASS-SAME: reports ready the same day → pass works in the current sitting too", () => {
  const w = world();
  const { p } = seenWithPass(w);
  walkin(w.session.id, "X");
  assert.ok(usePass(p.id, w.session.id, PATIENT));
});

test("P-REPORTPASS-ONCE: one pass = one return visit", () => {
  const w = world();
  const { p } = seenWithPass(w);
  usePass(p.id, w.session.id, PATIENT);
  assert.throws(() => usePass(p.id, w.session.id, PATIENT), (e: AppError) => e.code === "pass_used");
});

test("P-REPORTPASS-CANCEL: cancelling the report visit gives the pass back; undo takes it again", () => {
  const w = world();
  const { p } = seenWithPass(w);
  const v = usePass(p.id, w.session.id, PATIENT);
  visitAction(v.id, "cancel", DESK);
  assert.equal(passById(p.id).status, "active");
  undoLast(w.session.id, DESK);
  assert.equal(visit(v.id).status, "waiting");
  assert.equal(passById(p.id).status, "used");
});

test("P-REPORTPASS-SESSIONCANCEL: clinic cancels the sitting → pass usable again; carried over → pass follows", () => {
  const w = world();
  const { p } = seenWithPass(w);
  const tomorrow = nextSession(w, addDays(DAY, 1));
  const v = usePass(p.id, tomorrow.id, PATIENT);
  cancelSession(tomorrow.id, "Doctor unwell", DESK, { carry: false });
  assert.equal(visit(v.id).status, "cancelled");
  assert.equal(passById(p.id).status, "active");

  // carry-over: the new token keeps the pass link
  const day3 = nextSession(w, addDays(DAY, 2));
  const v2 = usePass(p.id, day3.id, PATIENT);
  setNow(at("10:00", addDays(DAY, 2)));
  endSession(day3.id, DESK, { leftover: "carry", note: "Doctor had to leave" });
  const moved = get<{ id: number; pass_id: number }>("SELECT id, pass_id FROM visits WHERE carried_from = ?", v2.id)!;
  assert.equal(moved.pass_id, p.id);
  assert.equal(passById(p.id).used_visit_id, moved.id);
});

test("P-REPORTPASS-DOCTOR: the pass is only for the doctor who asked for the tests", () => {
  const w = world();
  const { p } = seenWithPass(w);
  const d2 = run("INSERT INTO doctors(clinic_id, name) VALUES(?,?)", w.clinicId, "Dr. Other").id;
  const s2 = run("INSERT INTO sessions(clinic_id, doctor_id, date, planned_start, planned_end) VALUES(?,?,?,?,?)", w.clinicId, d2, DAY, at("10:00"), at("13:00")).id;
  assert.throws(() => usePass(p.id, s2, PATIENT), (e: AppError) => e.code === "pass_doctor");
});

test("P-REPORTPASS-EXPIRY: reminder a day before, expired afterwards, normal token needed", () => {
  const w = world({ settings: { report_pass_days: 3 } });
  const { ravi, p } = seenWithPass(w);
  setNow(at("09:00", addDays(DAY, 3)));
  sweepPasses();
  assert.ok(kinds(ravi.id).includes("pass_reminder"));
  setNow(at("09:00", addDays(DAY, 4)));
  sweepPasses();
  assert.equal(passById(p.id).status, "expired");
  const s = nextSession(w, addDays(DAY, 4));
  assert.throws(() => usePass(p.id, s.id, PATIENT), (e: AppError) => e.code === "pass_expired");
});

test("P-REPORTPASS-LEAVE: days the doctor was on leave are added back to the pass", () => {
  const w = world({ settings: { report_pass_days: 3 } });
  const { p } = seenWithPass(w);
  addException(w.clinicId, { kind: "leave", doctorId: w.doctorId, date: addDays(DAY, 1), to: addDays(DAY, 2) }, DESK);
  assert.equal(new Date(validUntil(p) + 330 * MIN).toISOString().slice(0, 10), addDays(DAY, 5));
  // a sitting beyond the extended date is refused
  const late = nextSession(w, addDays(DAY, 6));
  assert.throws(() => usePass(p.id, late.id, PATIENT), (e: AppError) => e.code === "pass_too_late");
});

test("P-REPORTPASS-VIEW: pass page lists only this doctor's open sittings within validity", () => {
  const w = world({ settings: { report_pass_days: 2 } });
  const { p } = seenWithPass(w);
  const view = passView(p.public_id);
  assert.equal(view.status, "active");
  assert.ok(view.sessions.length >= 2 && view.sessions.length <= 3);
  assert.ok(view.sessions.every((s) => s.doctor.id === w.doctorId));
});

test("P-REPORTPASS-DESK: reception finds a pass by name (patient without phone) and adds them", () => {
  const w = world();
  setNow(at("10:00"));
  const g = walkin(w.session.id, "Kamala Bai");
  callNext(w.session.id, DESK);
  givePass(g.id, DESK, "Sugar test");
  const found = searchPasses(w.clinicId, "kamala");
  assert.equal(found.length, 1);
  const tomorrow = nextSession(w, addDays(DAY, 1));
  const v = usePass(found[0].id, tomorrow.id, DESK);
  assert.ok(visit(v.id).arrived_at, "added at the desk = already at the clinic");
  assert.deepEqual(searchPasses(w.clinicId, "kamala"), []);
});

test("P-REPORTPASS-FULL: a report visit is allowed even when the day's tokens are full", () => {
  const w = world({ limit: 2 });
  const { p } = seenWithPass(w);
  walkin(w.session.id, "A");
  assert.throws(() => walkin(w.session.id, "B"), (e: AppError) => e.code === "full");
  assert.ok(usePass(p.id, w.session.id, PATIENT));
});

test("P-REPORTPASS-NOREPORTTYPE: clinic without a 'Showing reports' visit type gets one created", () => {
  const w = world();
  run("UPDATE visit_types SET name = 'Quick look' WHERE name = 'Showing reports'");
  const { p } = seenWithPass(w);
  const v = usePass(p.id, w.session.id, PATIENT);
  const t = get<{ name: string; minutes: number }>("SELECT name, minutes FROM visit_types WHERE id = ?", v.visit_type_id)!;
  assert.equal(t.name, "Showing reports");
  assert.equal(t.minutes, 3);
});

test("P-REPORTPASS-SETTING: 'report_after' controls the place", () => {
  const w = world();
  updateSettings(w.clinicId, { report_after: 0 }, DESK);
  const { p } = seenWithPass(w);
  walkin(w.session.id, "A");
  walkin(w.session.id, "B");
  usePass(p.id, w.session.id, PATIENT);
  assert.deepEqual(order(w.session.id), ["Ravi", "A", "B"]);
});
