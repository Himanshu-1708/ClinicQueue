// Pure queue rules: who is next, where a new / missed / priority / returning patient goes, and the wait estimate.
// No database here, so every rule can be tested on its own.

import type { Session, Settings, Visit } from "./types.ts";
import { MIN } from "./time.ts";

export interface Dur { mean: number; sd: number } // minutes

// Queue position keys are seconds since 2026-01-01 plus a tiny token-number tie-break, so two patients who join in the
// same millisecond still get different keys, and the numbers stay small enough that "half-way between" stays exact.
const KEY_EPOCH = Date.UTC(2026, 0, 1);
export function keyOf(ms: number, token = 0): number {
  return (ms - KEY_EPOCH) / 1000 + token * 1e-4;
}

/** Waiting patients (not parked) in the order the doctor will see them (case R-CALL, P-REPORT). */
export function serveOrder(
  visits: Visit[],
  settings: Settings,
  isQuick: (v: Visit) => boolean,
  regularsSinceQuick: number,
): Visit[] {
  const waiting = visits.filter((v) => v.status === "waiting").sort((a, b) => a.order_key - b.order_key || a.token - b.token);
  if (settings.quick_every <= 0) return waiting;
  // Quick visits ("only showing reports") get one place after every N regular patients, unless an urgent case is first.
  const out: Visit[] = [];
  const rest = [...waiting];
  let regulars = regularsSinceQuick;
  while (rest.length) {
    const head = rest[0];
    if (head.priority < 2 && !isQuick(head) && regulars >= settings.quick_every) {
      const qi = rest.findIndex((v) => isQuick(v));
      if (qi > 0) {
        out.push(rest.splice(qi, 1)[0]);
        regulars = 0;
        continue;
      }
    }
    const v = rest.shift()!;
    if (isQuick(v)) regulars = 0;
    else regulars++;
    out.push(v);
  }
  return out;
}

/** order_key that puts a patient right after the first `n` patients of `ordered` (n = 0 → front). */
export function keyAfter(ordered: Visit[], n: number, fallback: number): number {
  if (ordered.length === 0) return fallback;
  const keys = ordered.map((v) => v.order_key).sort((a, b) => a - b);
  if (n <= 0) return keys[0] - 1;
  if (n >= keys.length) return Math.max(keys[keys.length - 1] + 1, fallback);
  return (keys[n - 1] + keys[n]) / 2;
}

/** Key for a newly added patient (P-EMERG, P-PRIORITY). Base key is the join time (tokens) or slot time (slots). */
export function insertKey(
  waitingOrdered: Visit[],
  priority: number,
  baseKey: number,
  settings: Settings,
): number {
  if (priority >= 2) {
    // urgent: in front of everyone, behind earlier urgent cases
    const urgent = waitingOrdered.filter((v) => v.priority >= 2).length;
    return keyAfter(waitingOrdered, urgent, baseKey);
  }
  if (priority === 1) {
    const before = waitingOrdered.filter((v) => v.priority >= 1).length;
    const n = settings.priority_mode === "front" ? before : Math.max(before, settings.priority_after);
    const pos = Math.min(n, waitingOrdered.filter((v) => v.order_key < baseKey).length);
    return keyAfter(waitingOrdered, pos, baseKey);
  }
  return baseKey;
}

/** Missed turn (P-LATE): move back N places among waiting patients. */
export function missedKey(waitingOrderedWithout: Visit[], places: number, fallback: number): number {
  return keyAfter(waitingOrderedWithout, places, fallback);
}

export interface Estimate {
  /** patients ahead of this one, including those with the doctor now */
  ahead: number;
  minutes: number | null;
  low: number | null;
  high: number | null;
  /** expected time of being called (ms) */
  callAt: number | null;
  /** why there is no number, if minutes is null */
  unknown: "" | "away" | "ended" | "cancelled" | "parked" | "done";
  /** the estimate counts from the doctor's expected arrival (not yet arrived) */
  fromStart: boolean;
}

export interface EstimateInput {
  session: Session;
  ordered: Visit[];       // serveOrder result
  withDoctor: Visit[];    // called + in_consult
  dur: (v: Visit) => Dur;
  noShowRate: number;
  now: number;
  slotMode: boolean;
}

/** Start point for the queue: now, end of break, or the doctor's expected arrival (W-NOTSTARTED, W-BREAK). */
export function queueStart(s: Session, now: number): { at: number | null; fromStart: boolean; unknown: Estimate["unknown"] } {
  switch (s.status) {
    case "running": return { at: now, fromStart: false, unknown: "" };
    case "break": return { at: Math.max(now, s.break_until ?? now + 10 * MIN), fromStart: false, unknown: "" };
    case "away": return { at: null, fromStart: false, unknown: "away" };
    case "ended": return { at: null, fromStart: false, unknown: "ended" };
    case "cancelled": return { at: null, fromStart: false, unknown: "cancelled" };
    default: return { at: Math.max(now, s.eta ?? s.planned_start), fromStart: true, unknown: "" };
  }
}

const round5down = (m: number) => Math.max(0, Math.floor(m / 5) * 5);
const round5up = (m: number) => Math.ceil(m / 5) * 5;

/** Wait estimate for every waiting patient at once (W-*). Returns a map visit id → estimate. */
export function estimateAll(inp: EstimateInput): Map<number, Estimate> {
  const out = new Map<number, Estimate>();
  const { session, ordered, withDoctor, dur, noShowRate, now } = inp;
  const servers = Math.max(1, session.servers);
  const start = queueStart(session, now);

  // remaining time of the patients with the doctor now (W-ELAPSED)
  let work = 0;
  let variance = 0;
  for (const v of withDoctor) {
    const d = dur(v);
    const began = v.started_at ?? v.called_at ?? now;
    const elapsed = Math.max(0, (now - began) / MIN);
    const remaining = elapsed >= d.mean ? Math.max(1, d.mean * 0.2) : d.mean - elapsed;
    work += remaining;
    variance += (d.sd * Math.min(1, remaining / Math.max(d.mean, 1))) ** 2;
  }
  // with several doctors on one queue, only the busiest free-up matters roughly once per server
  let ahead = withDoctor.length;

  for (const v of ordered) {
    let minutes: number | null = null, low: number | null = null, high: number | null = null, callAt: number | null = null;
    if (start.at !== null) {
      const delay = (start.at - now) / MIN;
      const wait = delay + work / servers;
      const sd = Math.sqrt(variance) / servers;
      let m = wait;
      if (inp.slotMode && v.slot_at) m = Math.max(m, (v.slot_at - now) / MIN);
      minutes = Math.max(0, Math.round(m));
      low = round5down(m - 0.8 * sd);
      high = Math.max(low + 5, round5up(m + 1.2 * sd + 2));
      callAt = now + Math.max(0, m) * MIN;
    }
    out.set(v.id, { ahead, minutes, low, high, callAt, unknown: start.unknown, fromStart: start.fromStart });
    // this patient's own visit adds to the wait of everyone behind (W-NOSHOW: not-yet-arrived online patients may not come)
    const d = dur(v);
    const pShow = v.arrived_at || v.source !== "online" ? 1 : 1 - noShowRate;
    work += d.mean * pShow;
    variance += d.sd * d.sd * pShow;
    ahead++;
  }
  return out;
}

/** Learned visit duration (W-BASIC, W-NODATA): recent real durations blended with the clinic's stated time. */
export function learnDuration(samples: number[], prior: number): Dur {
  const k = 5; // the stated time counts like 5 real visits
  const clean = samples.filter((x) => x > 0.2 && x < 240);
  if (clean.length === 0) return { mean: prior, sd: Math.max(1.5, prior * 0.5) };
  const sorted = [...clean].sort((a, b) => a - b);
  const cut = Math.floor(sorted.length * 0.1);
  const trimmed = sorted.slice(cut, sorted.length - cut || undefined);
  const sum = trimmed.reduce((s, x) => s + x, 0);
  const mean = (prior * k + sum) / (k + trimmed.length);
  const varSample = trimmed.reduce((s, x) => s + (x - mean) ** 2, 0) / Math.max(1, trimmed.length - 1);
  const varPrior = (prior * 0.5) ** 2;
  const sd = Math.sqrt((varPrior * k + varSample * trimmed.length) / (k + trimmed.length));
  return { mean, sd: Math.max(1, sd) };
}
