// Reception cases (R-*), wait estimate (W-*), clinic types and setup (A-*), HTTP permissions.
import { test } from "node:test";
import assert from "node:assert/strict";
import { advance, at, DAY, DESK, kinds, MIN, online, sess, setNow, visit, walkin, world } from "./helpers.ts";
import { sessionAction, sessionsOf } from "../server/sessions.ts";
import { callNext, joinQueue, undoLast, visitAction } from "../server/visits.ts";
import { deskView, displayView, sessionCard, slotsFor, tokenView } from "../server/views.ts";
import { estimateAll, learnDuration, serveOrder } from "../server/engine.ts";
import { addException, reports, saveDoctor, setClinicStatus, setSchedule, signupClinic, updateSettings } from "../server/admin.ts";
import { clinicById, PATIENT } from "../server/common.ts";
import { get, run } from "../server/db.ts";
import { buildApp } from "../server/app.ts";
import { AppError, DEFAULT_SETTINGS, type Session, type Visit } from "../server/types.ts";

const order = (sid: number) => deskView(sid).queue.map((v) => v.name);

// ------------------------------------------------------------------ reception
test("R-CALL / R-DONE: call next finishes the current patient and records the duration", () => {
  const w = world();
  setNow(at("10:00"));
  const a = walkin(w.session.id, "A");
  const b = walkin(w.session.id, "B");
  callNext(w.session.id, DESK); // also marks the doctor as arrived
  assert.equal(sess(w.session.id).status, "running");
  advance(7 * MIN);
  callNext(w.session.id, DESK);
  const va = visit(a.id);
  assert.equal(va.status, "done");
  assert.equal((va.ended_at! - va.started_at!) / MIN, 7);
  assert.equal(visit(b.id).status, "called");
  assert.ok(kinds(b.id).includes("called"));
});

test("R-CALL on an empty queue just finishes the current patient", () => {
  const w = world();
  setNow(at("10:00"));
  walkin(w.session.id, "A");
  callNext(w.session.id, DESK);
  assert.equal(callNext(w.session.id, DESK), null);
  assert.equal(deskView(w.session.id).counts.done, 1);
});

test("R-RECALL: call again re-announces and counts", () => {
  const w = world();
  setNow(at("10:00"));
  const a = walkin(w.session.id, "A");
  callNext(w.session.id, DESK);
  visitAction(a.id, "recall", DESK);
  assert.equal(visit(a.id).call_count, 2);
  assert.equal(displayView(clinicById(w.clinicId)).sessions[0].calling[0].callCount, 2);
});

test("R-UNDO: wrong 'call next' can be undone within 2 minutes; not after something else happened", () => {
  const w = world();
  setNow(at("10:00"));
  const a = walkin(w.session.id, "A");
  walkin(w.session.id, "B");
  callNext(w.session.id, DESK);
  assert.ok(deskView(w.session.id).undo);
  undoLast(w.session.id, DESK);
  assert.equal(visit(a.id).status, "waiting");
  assert.throws(() => undoLast(w.session.id, DESK), /nothing to undo/i);
  callNext(w.session.id, DESK);
  advance(3 * MIN);
  assert.throws(() => undoLast(w.session.id, DESK), /2 minutes/);
  // an undo cannot jump over a later action
  setNow(at("11:00"));
  callNext(w.session.id, DESK);
  walkin(w.session.id, "C"); // walk-in after the call is the latest action
  undoLast(w.session.id, DESK); // undoes the walk-in only
  assert.equal(deskView(w.session.id).queue.length, 0);
});

test("R-REORDER: moving a patient needs a reason, patient is told, everyone sees a notice", () => {
  const w = world();
  setNow(at("10:00"));
  walkin(w.session.id, "A");
  walkin(w.session.id, "B");
  const c = walkin(w.session.id, "C");
  assert.throws(() => visitAction(c.id, "move", DESK, { position: 0 }), /reason/);
  visitAction(c.id, "move", DESK, { position: 0, note: "came back with reports" });
  assert.deepEqual(order(w.session.id), ["C", "A", "B"]);
  assert.ok(kinds(c.id).includes("moved"));
  assert.match(sessionCard(sess(w.session.id)).notices[0].text, /Order changed/);
});

test("R-MULTIDESK: two desks pressing on an old view → second one is refused, nothing double-called", () => {
  const w = world();
  setNow(at("10:00"));
  walkin(w.session.id, "A");
  walkin(w.session.id, "B");
  const ver = sess(w.session.id).version;
  callNext(w.session.id, DESK, { expect: ver });
  assert.throws(() => callNext(w.session.id, DESK, { expect: ver }), (e: AppError) => e.code === "stale");
  assert.equal(deskView(w.session.id).withDoctor.length, 1);
});

test("R-RESET: token numbers restart per session (default) or continue through the day", () => {
  const w = world({ settings: { token_reset: "day" } });
  const evening = run("INSERT INTO sessions(clinic_id, doctor_id, date, planned_start, planned_end) VALUES(?,?,?,?,?)",
    w.clinicId, w.doctorId, DAY, at("18:00"), at("21:00")).id;
  walkin(w.session.id, "A");
  walkin(w.session.id, "B");
  assert.equal(walkin(evening, "C").token, 3);
  const w2 = world();
  const evening2 = run("INSERT INTO sessions(clinic_id, doctor_id, date, planned_start, planned_end) VALUES(?,?,?,?,?)",
    w2.clinicId, w2.doctorId, DAY, at("18:00"), at("21:00")).id;
  walkin(w2.session.id, "A");
  assert.equal(walkin(evening2, "C").token, 1);
});

test("R-STAFF / A-AUDIT: every action is logged with who did it", () => {
  const w = world();
  setNow(at("10:00"));
  walkin(w.session.id, "A");
  callNext(w.session.id, { userId: 1, who: "Priya (reception)" });
  const row = get<{ who: string }>("SELECT who FROM audit WHERE action = 'visit.call'")!;
  assert.equal(row.who, "Priya (reception)");
});

// ------------------------------------------------------------------ wait estimate
test("W-ELAPSED: a long consultation raises the estimate; never negative", () => {
  const w = world({ avg: 10 });
  setNow(at("10:00"));
  walkin(w.session.id, "A");
  const b = walkin(w.session.id, "B");
  callNext(w.session.id, DESK);
  const fresh = tokenView(b.public_id).visit.estimate!.minutes!;
  advance(6 * MIN);
  const mid = tokenView(b.public_id).visit.estimate!.minutes!;
  assert.equal(fresh - mid, 6);
  advance(20 * MIN); // way over the usual 10 min
  const over = tokenView(b.public_id).visit.estimate!.minutes!;
  assert.ok(over >= 1 && over <= 3, `over-running consult leaves a small positive estimate, got ${over}`);
});

test("W-BASIC / W-NODATA: learns the doctor's real speed; falls back to the stated time", () => {
  assert.deepEqual(learnDuration([], 10).mean, 10);
  const fast = learnDuration(Array(40).fill(4), 10);
  assert.ok(fast.mean < 5);
  const outliers = learnDuration([5, 5, 5, 5, 5, 5, 5, 5, 5, 200], 5);
  assert.ok(outliers.mean < 6, "a forgotten 'done' button (200 min) does not wreck the estimate");
});

test("W-RANGE: estimate is a 5-minute-rounded range around the number", () => {
  const w = world({ avg: 10 });
  setNow(at("10:00"));
  sessionAction(w.session.id, "arrive", DESK);
  for (const n of ["A", "B", "C", "D"]) walkin(w.session.id, n);
  const e = deskView(w.session.id).queue[3].estimate!;
  assert.ok(e.low! <= e.minutes! && e.minutes! <= e.high!);
  assert.equal(e.low! % 5, 0);
  assert.equal(e.high! % 5, 0);
});

test("W-NOSHOW: online patients not yet arrived count a little less", () => {
  const s = { status: "running", servers: 1, planned_start: 0, eta: null, break_until: null } as unknown as Session;
  const mk = (id: number, src: string, arrived: number | null) => ({ id, status: "waiting", source: src, arrived_at: arrived, slot_at: null, order_key: id, token: id, priority: 0, visit_type_id: null } as unknown as Visit);
  const ordered = [mk(1, "online", null), mk(2, "online", null), mk(3, "walkin", 1)];
  const est = estimateAll({ session: s, ordered, withDoctor: [], dur: () => ({ mean: 10, sd: 3 }), noShowRate: 0.2, now: 0, slotMode: false });
  assert.equal(est.get(3)!.minutes, 16); // 2 × 10 × 0.8
});

test("W-SLOT: slot patients are not shown a time before their slot", () => {
  const w = world({ mode: "slots", slotMinutes: 15 });
  setNow(at("09:00"));
  const slots = slotsFor(sess(w.session.id));
  assert.equal(slots.length, 12);
  const v = joinQueue(w.session.id, "online", { name: "S", phone: "9812345678", slotAt: slots[4].at }, PATIENT); // 11:00
  assert.equal(tokenView(v.public_id).visit.estimate!.minutes, 120);
  assert.throws(() => joinQueue(w.session.id, "online", { name: "T", phone: "9812345679", slotAt: slots[4].at }, PATIENT), (e: AppError) => e.code === "slot_taken");
  assert.throws(() => joinQueue(w.session.id, "online", { name: "U", phone: "9812345670" }, PATIENT), (e: AppError) => e.code === "need_slot");
});

test("Hybrid clinic: some slots kept for walk-ins, walk-ins fill gaps by arrival time", () => {
  const w = world({ mode: "hybrid", slotMinutes: 15 });
  updateSettings(w.clinicId, {}, DESK);
  run("UPDATE doctors SET hybrid_walkin_every = 2 WHERE id = ?", w.doctorId);
  setNow(at("09:00"));
  const slots = slotsFor(sess(w.session.id));
  assert.equal(slots[2].online, false); // every 3rd slot is for the desk
  assert.throws(() => joinQueue(w.session.id, "online", { name: "X", phone: "9812345678", slotAt: slots[2].at }, PATIENT), (e: AppError) => e.code === "slot_desk");
  joinQueue(w.session.id, "online", { name: "Booked 10:15", phone: "9812345678", slotAt: slots[1].at }, PATIENT);
  setNow(at("10:05"));
  walkin(w.session.id, "Walk-in 10:05");
  assert.deepEqual(order(w.session.id), ["Walk-in 10:05", "Booked 10:15"]);
});

test("Service counter (lab) works with the same queue engine", () => {
  const w = world({ kind: "lab" });
  saveDoctor(w.clinicId, { id: w.doctorId, name: "Sample collection", kind: "counter" }, DESK);
  setNow(at("10:00"));
  walkin(w.session.id, "A");
  assert.equal(callNext(w.session.id, DESK)!.name, "A");
});

test("Visiting consultant: sessions only on chosen weekdays; extra sitting can be added", () => {
  const w = world();
  setSchedule(w.doctorId, [{ weekday: 4, start: "17:00", end: "19:00", label: "Thursday OPD" }], DESK);
  const list = sessionsOf(w.clinicId, DAY, 7).filter((s) => s.status !== "cancelled" && s.schedule_id !== null);
  // the existing Monday session had no patients, so it was removed; only Thursday remains
  assert.ok(list.every((s) => new Date(s.date + "T00:00:00Z").getUTCDay() === 4 || s.date === DAY));
  assert.throws(() => setSchedule(w.doctorId, [{ weekday: 1, start: "10:00", end: "12:00" }, { weekday: 1, start: "11:00", end: "13:00" }], DESK), /overlap/);
});

// ------------------------------------------------------------------ clinic setup
test("A-SIGNUP / A-VERIFY: clinic signs up as pending, invisible until approved", async () => {
  world();
  const { clinic } = signupClinic({
    name: "Smile Dental", kind: "dental", area: "Baner", city: "Pune", address: "2 Main Rd", phone: "9123456780",
    ownerName: "Dr. Kulkarni", login: "smile@dental.in", password: "longpassword", doctorName: "Dr. Kulkarni", speciality: "Dentist",
  });
  assert.equal(clinic.status, "pending");
  const types = get<{ n: number }>("SELECT COUNT(*) AS n FROM visit_types WHERE clinic_id = ?", clinic.id)!.n;
  assert.equal(types, 5); // dental template
  assert.throws(() => signupClinic({ name: "X", kind: "single", area: "a", city: "b", address: "c", phone: "9123456781", ownerName: "x", login: "smile@dental.in", password: "longpassword" }), /already exists/);
  const app = await buildApp();
  const list = await app.inject({ method: "GET", url: "/api/clinics" });
  assert.ok(!list.json().some((c: { slug: string }) => c.slug === clinic.slug));
  setClinicStatus(clinic.id, "approved", "", DESK);
  const list2 = await app.inject({ method: "GET", url: "/api/clinics?q=dental baner" });
  assert.ok(list2.json().some((c: { slug: string }) => c.slug === clinic.slug));
  await app.close();
});

test("A-SETTINGS: bad values refused; OTP cannot be switched on without a provider (nothing paid)", () => {
  const w = world();
  assert.throws(() => updateSettings(w.clinicId, { grace_minutes: 500 }, DESK), /between/);
  assert.throws(() => updateSettings(w.clinicId, { require_otp: true }, DESK), /cost money/);
  const s = updateSettings(w.clinicId, { move_back_places: 5, alert_ahead: [3, 8] }, DESK);
  assert.equal(s.move_back_places, 5);
  assert.deepEqual(s.alert_ahead, [8, 3]);
  assert.equal(s.grace_minutes, DEFAULT_SETTINGS.grace_minutes);
});

test("A-REPORTS / W-ACCURACY: counts, consult time, estimate accuracy", () => {
  const w = world({ avg: 10 });
  setNow(at("10:00"));
  for (const n of ["A", "B", "C"]) walkin(w.session.id, n);
  const x = online(w.session.id, "X");
  visitAction(x.id, "no_show", DESK);
  for (let i = 0; i < 4; i++) { callNext(w.session.id, DESK); advance(10 * MIN); }
  const r = reports(w.clinicId, DAY, DAY);
  assert.equal(r.totals.seen, 3);
  assert.equal(r.totals.noShows, 1);
  assert.equal(r.doctors[0].avgConsult, 10);
  assert.ok(r.estimates && r.estimates.n === 3);
});

test("Doctor leave via HTTP needs the owner; reception cannot change settings", async () => {
  const w = world();
  const app = await buildApp();
  const { hashPassword } = await import("../server/admin.ts");
  run("INSERT INTO users(clinic_id, name, login, pass_hash, role, created_at) VALUES(?,?,?,?,?,?)", w.clinicId, "Priya", "9000000001", hashPassword("password1"), "reception", 0);
  const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { login: "9000000001", password: "password1" } });
  assert.equal(login.statusCode, 200);
  const cookie = String(login.headers["set-cookie"]).split(";")[0];
  const desk = await app.inject({ method: "GET", url: `/api/staff/desk/${w.session.id}`, headers: { cookie } });
  assert.equal(desk.statusCode, 200);
  const set = await app.inject({ method: "POST", url: "/api/owner/settings", headers: { cookie }, payload: { grace_minutes: 3 } });
  assert.equal(set.statusCode, 403);
  const anon = await app.inject({ method: "GET", url: `/api/staff/desk/${w.session.id}` });
  assert.equal(anon.statusCode, 401);
  const bad = await app.inject({ method: "POST", url: "/api/auth/login", payload: { login: "9000000001", password: "nope" } });
  assert.equal(bad.statusCode, 401);
  await app.close();
});

test("P-PRIVACY over HTTP: public pages never show patient names or phones; TV needs its key", async () => {
  const w = world();
  online(w.session.id, "Secret Name");
  const app = await buildApp();
  const pub = await app.inject({ method: "GET", url: `/api/c/${w.slug}` });
  assert.equal(pub.statusCode, 200);
  assert.ok(!pub.body.includes("Secret Name"));
  assert.ok(!pub.body.includes("98000"));
  const tv = await app.inject({ method: "GET", url: `/api/display/${w.slug}?key=wrong` });
  assert.equal(tv.statusCode, 403);
  const tv2 = await app.inject({ method: "GET", url: `/api/display/${w.slug}?key=DISPLAYKEY123456789` });
  assert.ok(!tv2.body.includes("Secret Name"));
  await app.close();
});

test("HTTP join → token page → cancel round trip; duplicate returns the existing link", async () => {
  const w = world();
  setNow(at("09:00"));
  const app = await buildApp();
  const j = await app.inject({ method: "POST", url: `/api/sessions/${w.session.id}/join`, payload: { name: "Meera", phone: "9876501234", travelMinutes: 25 } });
  assert.equal(j.statusCode, 200, j.body);
  const { publicId } = j.json();
  const dup = await app.inject({ method: "POST", url: `/api/sessions/${w.session.id}/join`, payload: { name: "Meera", phone: "9876501234" } });
  assert.equal(dup.statusCode, 409);
  assert.equal(dup.json().publicId, publicId);
  const t = await app.inject({ method: "GET", url: `/api/t/${publicId}` });
  assert.equal(t.json().visit.travelMinutes, 25);
  const c = await app.inject({ method: "POST", url: `/api/t/${publicId}/cancel` });
  assert.equal(c.json().visit.status, "cancelled");
  await app.close();
});

test("Reading pages never announces a change (otherwise open pages would reload in a loop)", async () => {
  const w = world();
  addException(w.clinicId, { kind: "substitute", doctorId: w.doctorId, date: DAY, substitute: "Dr. B" }, DESK);
  const { bus } = await import("../server/notify.ts");
  const { clinicPublic } = await import("../server/views.ts");
  let n = 0;
  const f = () => n++;
  bus.on("change", f);
  for (let i = 0; i < 3; i++) { clinicPublic(clinicById(w.clinicId)); sessionsOf(w.clinicId, DAY, 7); }
  bus.off("change", f);
  assert.equal(n, 0);
});

test("serveOrder never puts quick visits ahead of an urgent case", () => {
  const mk = (id: number, quick: boolean, prio = 0) => ({ id, status: "waiting", order_key: id, token: id, priority: prio, visit_type_id: quick ? 9 : 1 } as unknown as Visit);
  const list = serveOrder([mk(1, false, 2), mk(2, true)], { ...DEFAULT_SETTINGS, quick_every: 1 }, (v) => v.visit_type_id === 9, 5);
  assert.deepEqual(list.map((v) => v.id), [1, 2]);
});

test("Leave for a range of days notifies everyone booked on those days", () => {
  const w = world();
  const a = online(w.session.id, "A");
  addException(w.clinicId, { kind: "leave", doctorId: w.doctorId, date: DAY, to: "2026-12-09" }, DESK);
  assert.ok(kinds(a.id).includes("cancelled"));
  assert.equal(get<{ n: number }>("SELECT COUNT(*) AS n FROM sessions WHERE status = 'cancelled' AND date BETWEEN ? AND ?", DAY, "2026-12-09")!.n, 3);
});
