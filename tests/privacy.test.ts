// Personal data clean-up (PRIV-*) and repeated desk actions (R-OFFLINE).
import { test } from "node:test";
import assert from "node:assert/strict";
import { at, DAY, DESK, online, setNow, visit, walkin, world } from "./helpers.ts";
import { callNext } from "../server/visits.ts";
import { givePass } from "../server/passes.ts";
import { erasePersonalData, ERASED_NAME } from "../server/privacy.ts";
import { reports, updateSettings, hashPassword } from "../server/admin.ts";
import { all, get, run } from "../server/db.ts";
import { addDays } from "../server/time.ts";
import { buildApp } from "../server/app.ts";

test("PRIV-ERASE: names, phones and messages are erased after the retention period; statistics stay", () => {
  const w = world();
  setNow(at("10:00"));
  const a = online(w.session.id, "Ravi Kumar", { note: "" });
  walkin(w.session.id, "Sita");
  callNext(w.session.id, DESK);
  callNext(w.session.id, DESK);
  callNext(w.session.id, DESK);
  givePass(a.id, DESK, "CBC");
  const before = reports(w.clinicId, DAY, DAY).totals.seen;

  setNow(at("10:00", addDays(DAY, 89)));
  assert.equal(erasePersonalData(), 0, "nothing erased before 90 days");
  setNow(at("10:00", addDays(DAY, 91)));
  assert.equal(erasePersonalData(), 2);
  const v = visit(a.id);
  assert.equal(v.name, ERASED_NAME);
  assert.equal(v.phone, "");
  assert.equal(all("SELECT * FROM messages WHERE visit_id = ?", a.id).length, 0);
  assert.equal(reports(w.clinicId, DAY, DAY).totals.seen, before, "reports unchanged");
  assert.ok(v.started_at && v.ended_at, "durations kept for wait estimates");
  // second run finds nothing new
  assert.equal(erasePersonalData(), 0);
});

test("PRIV-SETTING: a clinic can keep data longer (30–730 days)", () => {
  const w = world();
  updateSettings(w.clinicId, { retention_days: 180 }, DESK);
  setNow(at("10:00"));
  const a = walkin(w.session.id, "A");
  callNext(w.session.id, DESK);
  callNext(w.session.id, DESK);
  setNow(at("10:00", addDays(DAY, 100)));
  erasePersonalData();
  assert.equal(visit(a.id).name, "A");
  assert.throws(() => updateSettings(w.clinicId, { retention_days: 5 }, DESK), /between/);
});

test("PRIV-ACTIVE: tokens still in the queue are never erased", () => {
  const w = world();
  setNow(at("10:00"));
  const a = walkin(w.session.id, "Still waiting");
  setNow(at("10:00", addDays(DAY, 200)));
  erasePersonalData();
  assert.equal(visit(a.id).name, "Still waiting");
});

test("R-OFFLINE: an action resent with the same op id is done only once", async () => {
  const w = world();
  setNow(at("10:00"));
  for (const n of ["A", "B", "C"]) walkin(w.session.id, n);
  run("INSERT INTO users(clinic_id, name, login, pass_hash, role, created_at) VALUES(?,?,?,?,?,?)", w.clinicId, "Desk", "9000000009", hashPassword("password1"), "reception", 0);
  const app = await buildApp();
  const login = await app.inject({ method: "POST", url: "/api/auth/login", payload: { login: "9000000009", password: "password1" } });
  const cookie = String(login.headers["set-cookie"]).split(";")[0];
  const call = () => app.inject({ method: "POST", url: `/api/staff/desk/${w.session.id}/call`, headers: { cookie, "x-op-id": "op-123" }, payload: {} });
  const r1 = await call();
  const r2 = await call();
  assert.equal(r1.json().called.name, "A");
  assert.equal(r2.json().called.name, "A", "replayed answer, not a second call");
  assert.equal(get<{ n: number }>("SELECT COUNT(*) AS n FROM visits WHERE status = 'called'")!.n, 1);
  assert.equal(get<{ n: number }>("SELECT COUNT(*) AS n FROM visits WHERE status = 'waiting'")!.n, 2);
  await app.close();
});
