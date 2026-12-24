// All times are stored as UTC milliseconds. Clinics are in India (IST = UTC+05:30, no daylight saving).
// The clock can be moved in tests and in the demo simulator.

export const IST_OFFSET_MS = 330 * 60_000;
export const MIN = 60_000;

let offset = 0;
let frozen: number | null = null;

export function now(): number {
  return frozen ?? Date.now() + offset;
}
/** Tests: freeze the clock at a given time (or null to unfreeze). */
export function setNow(ms: number | null): void {
  frozen = ms;
}
/** Demo mode: run the app on a clock shifted by this many ms (see tools/seed-demo.ts). */
export function setOffset(ms: number): void {
  offset = ms;
}
export function advance(ms: number): void {
  if (frozen !== null) frozen += ms;
  else offset += ms;
}

/** "2026-12-04" for the IST calendar day containing ms. */
export function istDate(ms: number = now()): string {
  return new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);
}
/** 0 = Sunday … 6 = Saturday, IST. */
export function istWeekday(ms: number = now()): number {
  return new Date(ms + IST_OFFSET_MS).getUTCDay();
}
export function istWeekdayOf(date: string): number {
  return new Date(date + "T00:00:00Z").getUTCDay();
}
/** "9:48 pm" in IST — how times are written in messages to people. */
export function istClock(ms: number): string {
  const d = new Date(ms + IST_OFFSET_MS);
  const h = d.getUTCHours(), m = d.getUTCMinutes();
  return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "am" : "pm"}`;
}
/** Hour of the day 0–23 in IST. */
export function istHour(ms: number): number {
  return new Date(ms + IST_OFFSET_MS).getUTCHours();
}
/** UTC ms for an IST date "YYYY-MM-DD" and time "HH:MM". */
export function istToMs(date: string, hhmm: string): number {
  return Date.parse(`${date}T${hhmm}:00Z`) - IST_OFFSET_MS;
}
export function addDays(date: string, days: number): string {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
export function isHHMM(s: unknown): s is string {
  return typeof s === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
}
export function isDate(s: unknown): s is string {
  return typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));
}
