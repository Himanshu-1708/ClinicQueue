// Test helpers: a fresh in-memory database and a frozen clock for every test.

import { all, closeDb, get, openDb, run } from "../server/db.ts";
import { istToMs, MIN, setNow, advance } from "../server/time.ts";
import { hashPassword } from "../server/admin.ts";
import { sessionsOf } from "../server/sessions.ts";
import { joinQueue } from "../server/visits.ts";
import type { Actor } from "../server/common.ts";
import type { Session, Visit } from "../server/types.ts";

export const DESK: Actor = { userId: 1, who: "test desk" };
// Monday 7 Dec 2026
export const DAY = "2026-12-07";

export function at(hhmm: string, date = DAY): number {
  return istToMs(date, hhmm);
}

export interface World { clinicId: number; doctorId: number; session: Session; slug: string; code: string }

/** One approved clinic, one doctor with a 10:00–13:00 sitting every day, clock at 08:00 on DAY. */
export function world(opts: {
  settings?: Record<string, unknown>; mode?: "tokens" | "slots" | "hybrid"; limit?: number | null; servers?: number;
  avg?: number; slotMinutes?: number; kind?: string; start?: string; end?: string; status?: string;
} = {}): World {
  closeDb();
  openDb(":memory:");
  process.env.PUSH_DISABLED = "1";
  setNow(at("08:00"));
  const c = run(
    "INSERT INTO clinics(slug, name, kind, address, area, city, phone, status, settings, display_key, created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
    "sunrise-clinic", "Sunrise Clinic", opts.kind ?? "single", "12 MG Road", "Kothrud", "Pune", "9876543210", opts.status ?? "approved",
    JSON.stringify(opts.settings ?? {}), "DISPLAYKEY123456789", 0);
  run("INSERT INTO users(clinic_id, name, login, pass_hash, role, created_at) VALUES(?,?,?,?,?,?)", c.id, "Owner", "owner@test.in", hashPassword("password1"), "owner", 0);
  run("INSERT INTO visit_types(clinic_id, name, minutes, quick, sort) VALUES(?,?,?,?,?)", c.id, "New consultation", 10, 0, 0);
  run("INSERT INTO visit_types(clinic_id, name, minutes, quick, sort) VALUES(?,?,?,?,?)", c.id, "Follow-up", 6, 0, 1);
  run("INSERT INTO visit_types(clinic_id, name, minutes, quick, sort) VALUES(?,?,?,?,?)", c.id, "Showing reports", 3, 1, 2);
  const d = run(
    "INSERT INTO doctors(clinic_id, name, speciality, queue_mode, slot_minutes, token_limit, avg_minutes, servers) VALUES(?,?,?,?,?,?,?,?)",
    c.id, "Dr. Asha Rao", "General physician", opts.mode ?? "tokens", opts.slotMinutes ?? 15, opts.limit ?? null, opts.avg ?? 8, opts.servers ?? 1);
  for (let wd = 0; wd < 7; wd++)
    run("INSERT INTO schedules(doctor_id, weekday, start, end, label) VALUES(?,?,?,?,?)", d.id, wd, opts.start ?? "10:00", opts.end ?? "13:00", "Morning");
  const session = sessionsOf(c.id, DAY, 3).find((s) => s.date === DAY)!;
  return { clinicId: c.id, doctorId: d.id, session, slug: "sunrise-clinic", code: "DISPLAYK" };
}

let phoneN = 0;
export function phone(): string {
  phoneN = (phoneN + 1) % 1_000_000;
  return `98${String(phoneN).padStart(8, "0")}`;
}

export function walkin(sessionId: number, name: string, extra: Record<string, unknown> = {}): Visit {
  return joinQueue(sessionId, "walkin", { name, ...extra }, DESK);
}
export function online(sessionId: number, name: string, extra: Record<string, unknown> = {}): Visit {
  return joinQueue(sessionId, "online", { name, phone: phone(), ...extra }, { userId: null, who: "patient" });
}

export function visit(id: number): Visit {
  return get<Visit>("SELECT * FROM visits WHERE id = ?", id)!;
}
export function sess(id: number): Session {
  return get<Session>("SELECT * FROM sessions WHERE id = ?", id)!;
}
export function messages(visitId: number): { kind: string; title: string; body: string }[] {
  return all<{ kind: string; title: string; body: string }>("SELECT kind, title, body FROM messages WHERE visit_id = ? ORDER BY id", visitId);
}
export function kinds(visitId: number): string[] {
  return messages(visitId).map((m) => m.kind);
}

export { advance, MIN, setNow };
