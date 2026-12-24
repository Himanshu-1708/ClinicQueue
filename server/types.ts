// Row shapes as stored in SQLite, plus clinic settings with their defaults.

export interface Clinic {
  id: number; slug: string; name: string; kind: string; about: string; address: string; area: string; city: string;
  lat: number | null; lng: number | null; phone: string; status: string; status_note: string; settings: string;
  display_key: string; created_at: number;
}
export interface User {
  id: number; clinic_id: number | null; doctor_id: number | null; name: string; login: string; pass_hash: string;
  role: Role; active: number; created_at: number;
}
export type Role = "platform_admin" | "owner" | "reception" | "doctor";

export interface Doctor {
  id: number; clinic_id: number; name: string; speciality: string; kind: "doctor" | "counter";
  queue_mode: QueueMode; slot_minutes: number; hybrid_walkin_every: number; token_limit: number | null;
  avg_minutes: number; servers: number; active: number; sort: number;
}
export type QueueMode = "tokens" | "slots" | "hybrid";

export interface VisitType {
  id: number; clinic_id: number; name: string; minutes: number; quick: number; online: number; active: number; sort: number;
}
export interface Schedule { id: number; doctor_id: number; weekday: number; start: string; end: string; label: string }
export interface ExceptionRow {
  id: number; clinic_id: number; doctor_id: number | null; date: string; kind: "leave" | "holiday" | "substitute";
  substitute: string; note: string; created_at: number;
}

export type SessionStatus = "scheduled" | "running" | "break" | "away" | "ended" | "cancelled";
export interface Session {
  id: number; clinic_id: number; doctor_id: number; schedule_id: number | null; date: string; label: string;
  planned_start: number; planned_end: number; status: SessionStatus; eta: number | null; late_note: string;
  break_until: number | null; away_note: string; stop_new: number; token_limit: number | null; next_token: number;
  substitute: string; servers: number; cancel_note: string; cancel_by_leave: number; actual_start: number | null; actual_end: number | null;
  arrival_reminded: number; version: number;
}

export type VisitStatus = "waiting" | "called" | "in_consult" | "parked" | "done" | "no_show" | "cancelled" | "moved";
export const ACTIVE_STATUSES: VisitStatus[] = ["waiting", "called", "in_consult", "parked"];
export interface Visit {
  id: number; public_id: string; session_id: number; clinic_id: number; token: number; slot_at: number | null;
  name: string; phone: string; age: number | null; visit_type_id: number | null; source: "online" | "walkin" | "qr";
  priority: number; priority_note: string; status: VisitStatus; order_key: number; misses: number;
  travel_minutes: number | null; joined_at: number; arrived_at: number | null; called_at: number | null; call_count: number;
  started_at: number | null; ended_at: number | null; parked_at: number | null; park_note: string; served_by: string;
  estimate_at_join: number | null; carried_from: number | null; end_reason: string; note: string; version: number;
  pass_id: number | null;
}

export interface ReportPass {
  id: number; public_id: string; clinic_id: number; doctor_id: number; from_visit_id: number; name: string; phone: string;
  note: string; status: "active" | "used" | "expired"; created_at: number; expires_at: number; used_visit_id: number | null;
  reminded: number; created_by: string;
}

export interface Settings {
  /** patients may take tokens from home */
  remote_booking: boolean;
  /** share of the token limit that online tokens may take (rest kept for walk-ins) */
  remote_share: number;
  /** online booking opens this many hours before a session starts */
  booking_opens_hours: number;
  /** tokens one phone number may hold for one session (family members) */
  tokens_per_phone: number;
  /** minutes a called patient has before they can be marked missed */
  grace_minutes: number;
  /** a missed patient moves back this many places */
  move_back_places: number;
  /** after this many misses the token becomes a no-show */
  max_misses: number;
  /** online patients not yet checked in: call anyway, or pass over them (counts as a miss) */
  not_arrived: "call" | "pass";
  /** priority patients (elderly, pregnant, disabled) go to the front, or after N patients */
  priority_mode: "front" | "after";
  priority_after: number;
  /** after every N regular patients, one waiting quick visit ("show reports") goes in; 0 = off */
  quick_every: number;
  /** push alerts when this many patients are ahead */
  alert_ahead: number[];
  /** what happens to patients left at the end of a session / when the doctor leaves */
  leftover: "carry" | "cancel";
  /** token numbers restart every session or every day */
  token_reset: "session" | "day";
  /** minutes after planned start without "doctor arrived" before status says "not confirmed" */
  noarrive_minutes: number;
  /** returning from a test: put back at front, or after N patients */
  park_return_after: number;
  /** phone OTP before online tokens (needs an SMS provider, off by default) */
  require_otp: boolean;
  show_names_on_display: boolean;
  /** "come back with report" pass: valid for this many days (doctor's leave days are added back) */
  report_pass_days: number;
  /** a patient returning with reports goes in after this many waiting patients */
  report_after: number;
  /** patients' names, phone numbers and messages are erased this many days after the visit (statistics stay) */
  retention_days: number;
}

export const DEFAULT_SETTINGS: Settings = {
  remote_booking: true,
  remote_share: 0.6,
  booking_opens_hours: 14,
  tokens_per_phone: 3,
  grace_minutes: 5,
  move_back_places: 3,
  max_misses: 2,
  not_arrived: "call",
  priority_mode: "after",
  priority_after: 2,
  quick_every: 3,
  alert_ahead: [10, 3],
  leftover: "carry",
  token_reset: "session",
  noarrive_minutes: 15,
  park_return_after: 1,
  require_otp: false,
  show_names_on_display: false,
  report_pass_days: 7,
  report_after: 2,
  retention_days: 90,
};

export function readSettings(c: Pick<Clinic, "settings">): Settings {
  let raw: Partial<Settings> = {};
  try { raw = JSON.parse(c.settings || "{}"); } catch { raw = {}; }
  return { ...DEFAULT_SETTINGS, ...raw };
}

export class AppError extends Error {
  status: number;
  code: string;
  data: Record<string, unknown>;
  constructor(status: number, code: string, message: string, data: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.data = data;
  }
}
export const fail = (status: number, code: string, message: string): never => {
  throw new AppError(status, code, message);
};
