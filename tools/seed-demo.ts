// Demo data: five approved clinics of different kinds, staff logins, a month of past visits (so wait estimates,
// reports and "best time" have real history) and a live queue.
// The demo runs on its own clock, which starts at 10:45 am, so there is always a morning sitting to look at.
// Usage: node tools/seed-demo.ts         (DATA_DIR optional; refuses to run on a database that already has clinics)
//        node tools/seed-demo.ts --fresh (deletes the database first)
// Every name, phone number and clinic is made up. The logins are in DEMO.md.

import { rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { all, get, kvSet, openDb, run, tx } from "../server/db.ts";
import { ensurePlatformAdmin, saveDoctor, saveStaff, setClinicStatus, setSchedule, signupClinic, updateSettings } from "../server/admin.ts";
import { sessionsOf, sessionAction } from "../server/sessions.ts";
import { callNext, joinQueue, visitAction } from "../server/visits.ts";
import { slotsFor } from "../server/views.ts";
import { addDays, istDate, istToMs, MIN, now, setNow, setOffset } from "../server/time.ts";
import { keyOf } from "../server/engine.ts";
import { randomId, type Actor } from "../server/common.ts";
import type { Doctor } from "../server/types.ts";

const root = resolve(import.meta.dirname, "..");
const dataDir = resolve(process.env.DATA_DIR || join(root, "data", "demo"));
const dbFile = join(dataDir, "clinicqueue.db");
if (process.argv.includes("--fresh")) for (const f of [dbFile, dbFile + "-wal", dbFile + "-shm"]) rmSync(f, { force: true });
openDb(dbFile).exec("PRAGMA synchronous = OFF"); // demo data can always be made again, so speed matters more here
if (get("SELECT id FROM clinics LIMIT 1")) {
  console.log("The database already has clinics. Run with --fresh to start over (this deletes all data).");
  process.exit(1);
}
process.env.PUSH_DISABLED = "1";
const DEMO_PW = "demo1234";
process.env.ADMIN_LOGIN = "admin@demo.clinic";
process.env.ADMIN_PASSWORD = DEMO_PW;
const real = Date.now();
const offset = istToMs(istDate(real), "10:45") - real;
setOffset(offset);
kvSet("demo_offset", String(offset));
ensurePlatformAdmin(dataDir);
const SYS: Actor = { userId: null, who: "demo seed" };

// deterministic random numbers so the demo looks the same each time
let seed = 42;
const rnd = () => ((seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296);
const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];
const logn = (mean: number) => Math.max(1, mean * Math.exp((rnd() + rnd() + rnd() - 1.5) * 0.55));

const FIRST = ["Aarav", "Priya", "Rohan", "Sneha", "Vikram", "Anjali", "Kabir", "Meera", "Arjun", "Pooja", "Rahul", "Kavya", "Sanjay", "Neha", "Amit", "Divya", "Farhan", "Ishita", "Manoj", "Sunita", "Ravi", "Lakshmi", "Imran", "Geeta", "Harish", "Nisha"];
const LAST = ["Sharma", "Patil", "Kulkarni", "Deshmukh", "Joshi", "Iyer", "Khan", "Reddy", "Nair", "Gupta", "Shinde", "Pawar", "Mehta", "Das", "Singh", "Jadhav"];
const name = () => `${pick(FIRST)} ${pick(LAST)}`;
let phoneN = 1000;
const phone = () => `9${String(800000000 + phoneN++).slice(0, 9)}`;

// approximate centres of the Pune areas the demo clinics are in (for "Clinics near me")
const AREA_COORDS: Record<string, [number, number]> = {
  Kothrud: [18.5074, 73.8077], Baner: [18.5590, 73.7868], Aundh: [18.5580, 73.8075],
  Deccan: [18.5167, 73.8415], Shivajinagar: [18.5308, 73.8475], Wakad: [18.5984, 73.7638],
};

interface DemoClinic {
  name: string; kind: string; area: string; about: string; login: string;
  doctors: { name: string; speciality: string; mode?: string; avg: number; limit?: number; slot?: number; servers?: number; kind?: string;
    sched: { days: number[]; start: string; end: string; label: string }[] }[];
  settings?: Record<string, unknown>;
}
const ALL = [0, 1, 2, 3, 4, 5, 6];
const DAYTIME = (days = ALL) => [{ days, start: "09:00", end: "14:00", label: "Morning" }, { days, start: "16:30", end: "22:30", label: "Evening" }];

const CLINICS: DemoClinic[] = [
  {
    name: "Sunrise Family Clinic", kind: "single", area: "Kothrud", login: "sunrise@demo.clinic",
    about: "Family doctor since 1998. Ground floor, wheelchair accessible. Parking in the lane behind.",
    doctors: [{ name: "Dr. Asha Rao", speciality: "General physician", avg: 7, limit: 60, sched: DAYTIME(ALL) }],
  },
  {
    name: "CityCare Polyclinic", kind: "poly", area: "Baner", login: "citycare@demo.clinic",
    about: "Three doctors under one roof: general medicine, heart and children. Tests are done at nearby labs — bring your reports back with your report pass.",
    doctors: [
      { name: "Dr. Rahul Mehta", speciality: "Internal medicine", avg: 10, sched: DAYTIME() },
      { name: "Dr. Kavita Iyer", speciality: "Cardiologist", mode: "slots", slot: 15, avg: 14, sched: [{ days: ALL, start: "11:00", end: "14:00", label: "OPD" }, { days: ALL, start: "17:00", end: "22:00", label: "Evening OPD" }] },
      { name: "Dr. Sameer Khan", speciality: "Paediatrician", avg: 8, servers: 1, sched: DAYTIME(ALL) },
    ],
    settings: { quick_every: 3 },
  },
  {
    name: "Smile Dental Care", kind: "dental", area: "Aundh", login: "smile@demo.clinic",
    about: "Painless dentistry. Cleaning, fillings, root canal and braces.",
    doctors: [{ name: "Dr. Neha Kulkarni", speciality: "Dentist", mode: "hybrid", slot: 20, avg: 22, sched: DAYTIME() }],
  },
  {
    name: "Clear Vision Eye Clinic", kind: "eye", area: "Deccan", login: "clearvision@demo.clinic",
    about: "Eye tests, cataract and glaucoma care. Dilation takes about 30 minutes — your token is kept.",
    doctors: [{ name: "Dr. Vivek Joshi", speciality: "Ophthalmologist", avg: 9, limit: 45, sched: DAYTIME() }],
    settings: { park_return_after: 1 },
  },
  {
    name: "Precision Diagnostics", kind: "lab", area: "Shivajinagar", login: "precision@demo.clinic",
    about: "Blood and urine sample collection. Fasting samples before 10 am.",
    doctors: [{ name: "Sample collection", speciality: "Blood & urine samples", kind: "counter", avg: 4, servers: 2, sched: [{ days: ALL, start: "07:00", end: "21:00", label: "All day" }] }],
  },
];

const accounts: { label: string; login: string }[] = [{ label: "Platform admin", login: "admin@demo.clinic" }];
const t0 = now();
const today = istDate(t0);

for (const c of CLINICS) {
  const { clinic } = signupClinic({
    name: c.name, kind: c.kind, area: c.area, city: "Pune", address: `${10 + Math.floor(rnd() * 80)}, ${c.area} Main Road`,
    phone: phone(), ownerName: `${c.name.split(" ")[0]} Owner`, login: c.login, password: DEMO_PW, about: c.about,
    lat: AREA_COORDS[c.area]?.[0], lng: AREA_COORDS[c.area]?.[1],
  });
  setClinicStatus(clinic.id, "approved", "Demo clinic", SYS);
  // fixed TV / door-QR keys, so the links in DEMO.md always work
  run("UPDATE clinics SET display_key = ? WHERE id = ?", `demotv-${c.login.split("@")[0]}`, clinic.id);
  if (c.settings) updateSettings(clinic.id, c.settings, SYS);
  for (const [i, d] of c.doctors.entries()) {
    const doc = saveDoctor(clinic.id, { name: d.name, speciality: d.speciality, queueMode: d.mode ?? "tokens", slotMinutes: d.slot ?? 15, tokenLimit: d.limit ?? "", avgMinutes: d.avg, servers: d.servers ?? 1, kind: d.kind ?? "doctor" }, SYS);
    setSchedule(doc.id, d.sched.flatMap((s) => s.days.map((wd) => ({ weekday: wd, start: s.start, end: s.end, label: s.label }))), SYS);
    if (i === 0 && c.kind !== "lab") saveStaff(clinic.id, { name: d.name, login: `doctor.${c.login}`, role: "doctor", doctorId: doc.id, password: DEMO_PW }, SYS);
  }
  const reception = `reception.${c.login}`;
  saveStaff(clinic.id, { name: "Front desk", login: reception, role: "reception", password: DEMO_PW }, SYS);
  const short = c.name.split(" ").slice(0, c.name.startsWith("Clear") ? 2 : 1).join(" ");
  accounts.push({ label: `${short} reception`, login: reception });
  if (c.kind !== "lab") accounts.push({ label: `${short} doctor`, login: `doctor.${c.login}` });
  accounts.push({ label: `${short} owner`, login: c.login });

  // ---------------------------------------------------------------- history: 30 days of finished sittings
  const types = all<{ id: number; minutes: number; quick: number }>("SELECT id, minutes, quick FROM visit_types WHERE clinic_id = ?", clinic.id);
  tx(() => { for (let back = 30; back >= 1; back--) {
    const date = addDays(today, -back);
    for (const s of sessionsOf(clinic.id, date, 1)) {
      if (rnd() < 0.04) { run("UPDATE sessions SET status = 'cancelled', cancel_note = 'Doctor on leave' WHERE id = ?", s.id); continue; }
      const doc = get<{ avg_minutes: number; servers: number }>("SELECT avg_minutes, servers FROM doctors WHERE id = ?", s.doctor_id)!;
      const lateStart = rnd() < 0.3 ? Math.round(rnd() * 35) * MIN : Math.round(rnd() * 6) * MIN;
      let free = s.planned_start + lateStart;
      const hours = (s.planned_end - s.planned_start) / 60 / MIN;
      const n = Math.round(hours * (60 / doc.avg_minutes) * (0.45 + rnd() * 0.4) * doc.servers);
      let token = 1;
      const joins = Array.from({ length: n }, () => s.planned_start - 40 * MIN + rnd() * (s.planned_end - s.planned_start - 30 * MIN)).sort((a, b) => a - b);
      for (const joined of joins) {
        const type = types[rnd() < 0.15 ? types.length - 1 : rnd() < 0.6 ? 0 : Math.min(1, types.length - 1)];
        const src = rnd() < 0.45 ? "online" : rnd() < 0.5 ? "qr" : "walkin";
        const arrived = src === "online" ? joined + (10 + rnd() * 40) * MIN : joined;
        const noShow = src === "online" && rnd() < 0.08;
        const called = Math.max(free, arrived + rnd() * 2 * MIN);
        const dur = logn(type.minutes * (doc.avg_minutes / Math.max(1, types[0].minutes)));
        const ended = called + dur * MIN;
        if (!noShow) free = ended - (doc.servers > 1 ? dur * MIN * (1 - 1 / doc.servers) : 0);
        // what the patient was shown when joining: right on average, with realistic spread
        const actual = (called - joined) / MIN;
        const est = Math.max(0, Math.round(actual * (0.8 + rnd() * 0.4) + (rnd() + rnd() + rnd() - 1.5) * 12));
        run(`INSERT INTO visits(public_id, session_id, clinic_id, token, name, phone, visit_type_id, source, status, order_key, joined_at, arrived_at,
               called_at, call_count, started_at, ended_at, estimate_at_join, end_reason)
             VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?)`,
          randomId(), s.id, clinic.id, token, name(), src === "walkin" && rnd() < 0.4 ? "" : phone(), type.id, src,
          noShow ? "no_show" : "done", keyOf(joined, token), joined, noShow ? null : arrived, noShow ? null : called,
          noShow ? null : called + 0.5 * MIN, noShow ? s.planned_end : ended, est, noShow ? "no_show" : "done");
        token++;
      }
      run("UPDATE sessions SET status = 'ended', actual_start = ?, actual_end = ?, next_token = ? WHERE id = ?",
        s.planned_start + lateStart, Math.max(free, s.planned_end), token, s.id);
    }
  } });

  // ---------------------------------------------------------------- report passes: a few patients seen yesterday who were
  // told to come back with reports (so the "Patient with report pass" flow can be tried at once)
  if (["single", "poly", "eye"].includes(c.kind)) {
    const yesterday = addDays(today, -1);
    const seen = all<{ id: number; name: string; phone: string; doctor_id: number; ended_at: number }>(
      `SELECT v.id, v.name, v.phone, s.doctor_id, v.ended_at FROM visits v JOIN sessions s ON s.id = v.session_id
       WHERE v.clinic_id = ? AND s.date = ? AND v.status = 'done' ORDER BY v.id LIMIT 3`, clinic.id, yesterday);
    const notes = ["CBC + thyroid profile", "Chest X-ray", "Fasting sugar + HbA1c"];
    seen.forEach((v, i) => {
      run(`INSERT INTO report_passes(public_id, clinic_id, doctor_id, from_visit_id, name, phone, note, created_at, expires_at, created_by)
           VALUES(?,?,?,?,?,?,?,?,?, 'demo seed')`,
        randomId(), clinic.id, v.doctor_id, v.id, v.name, v.phone, notes[i % notes.length], v.ended_at,
        istToMs(addDays(yesterday, 7), "23:59"));
    });
  }

  // ---------------------------------------------------------------- today: play the morning up to 10:45, so the queue, the
  // waiting times and the messages look exactly as if the clinic had been running since it opened
  for (const s of sessionsOf(clinic.id, today, 1)) {
    if (s.planned_start - t0 > 60 * MIN) continue; // the evening sitting has not begun
    const doc = get<Doctor>("SELECT * FROM doctors WHERE id = ?", s.doctor_id)!;
    const late = s.planned_start > t0;
    const open = late ? t0 : s.planned_start + 4 * MIN;
    const waiting = late ? 4 : 7;
    const served = late ? 0 : Math.floor(((t0 - 3 * MIN - open) / MIN / doc.avg_minutes) * 0.85 * doc.servers);
    const total = served + waiting;
    const from = late ? t0 - 60 * MIN : s.planned_start - 25 * MIN;
    const events: { at: number; run: () => void }[] = [];
    for (let i = 0; i < total; i++) {
      const online = i % 3 === 0;
      const elderly = i === total - 3;
      const who = { name: name(), phone: phone(), travelMinutes: online ? pick([10, 20, 30]) : undefined, priority: elderly ? 1 : 0, priorityNote: elderly ? "Elderly" : "" };
      const comes = i !== total - 1 && i !== total - 4;
      events.push({ at: from + ((t0 - 2 * MIN - from) * i) / total, run: () => {
        const slotAt = online && doc.queue_mode === "slots" ? slotsFor(s).find((x) => x.free && x.online)?.at : undefined;
        const v = joinQueue(s.id, online ? "online" : "walkin", { ...who, slotAt }, online ? { userId: null, who: "patient" } : SYS, true);
        if (online && comes) visitAction(v.id, "checkin", SYS);
      } });
    }
    if (late) {
      // this doctor is late today: shows the "running late" case
      events.push({ at: t0 - 30 * MIN, run: () => sessionAction(s.id, "late", SYS, { minutes: 25, note: "Hospital round took longer" }) });
    } else {
      events.push({ at: open, run: () => sessionAction(s.id, "arrive", SYS) });
      const step = (t0 - 4 * MIN - open) / Math.max(1, served - 1);
      for (let i = 0; i < served; i++)
        events.push({ at: open + MIN + step * i, run: () => callNext(s.id, SYS, { desk: doc.servers > 1 ? `Desk ${(i % doc.servers) + 1}` : "" }) });
      if (clinic.kind === "eye") events.push({ at: t0 - 2.5 * MIN, run: () => {
        const inRoom = get<{ id: number }>("SELECT id FROM visits WHERE session_id = ? AND status = 'called'", s.id);
        if (inRoom) { visitAction(inRoom.id, "park", SYS, { note: "Eye drops, wait 30 min" }); callNext(s.id, SYS); }
      } });
    }
    for (const e of events.sort((x, y) => x.at - y.at)) { setNow(e.at); e.run(); }
    setNow(null);
  }
}

// a pending clinic so the approval screen has something to show
signupClinic({ name: "Green Leaf Physiotherapy", kind: "physio", area: "Wakad", city: "Pune", address: "5, Wakad Road", phone: phone(), lat: AREA_COORDS.Wakad[0], lng: AREA_COORDS.Wakad[1], ownerName: "Green Leaf Owner", login: "greenleaf@demo.clinic", password: DEMO_PW, doctorName: "Dr. Pooja Shinde", speciality: "Physiotherapist" });
accounts.push({ label: "Green Leaf owner (waiting for approval)", login: "greenleaf@demo.clinic" });
kvSet("demo_logins", JSON.stringify({ password: DEMO_PW, accounts }));

console.log(`Demo data created: ${CLINICS.length + 1} clinics, ${get<{ n: number }>("SELECT COUNT(*) AS n FROM visits")!.n} visits.`);
