// Shapes returned by the server API.

export interface Status { code: string; label: string; detail: string }
export interface Wait { minutes: number; low: number | null; high: number | null; callAt: number | null; fromStart: boolean }
export interface SessionCard {
  id: number; date: string; label: string; plannedStart: number; plannedEnd: number;
  doctor: { id: number; name: string; speciality: string; kind: string; queueMode: "tokens" | "slots" | "hybrid" };
  substitute: string; status: Status; rawStatus: string; eta: number | null; breakUntil: number | null;
  nowServing: number[]; waiting: number; parked: number; next: { token: number; urgent: boolean }[];
  newPatientWait: Wait | null;
  booking: { open: boolean; reason: string; tokensLeft: number | null; onlineLeft: number | null };
  servers: number; stopNew: boolean; tokenLimit: number | null; notices: { at: number; text: string }[]; version: number;
  slots: { at: number; label: string; free: boolean; online: boolean }[];
}
export interface ClinicPublic {
  clinic: {
    slug: string; name: string; kind: string; about: string; address: string; area: string; city: string;
    lat: number | null; lng: number | null; phone: string; status: string; approved: boolean;
    remoteBooking: boolean; requireOtp: boolean; tokensPerPhone: number;
  };
  visitTypes: { id: number; name: string; minutes: number; quick: boolean; online: boolean }[];
  doctors: {
    id: number; name: string; speciality: string; kind: string; queueMode: string;
    weekly: { weekday: number; start: string; end: string; label: string }[];
    sessions: SessionCard[]; bestTime: { hour: number; avgWait: number }[] | null;
  }[];
  accuracy: { n: number; within10: number; medianError: number } | null;
}
export interface Estimate { minutes: number | null; low: number | null; high: number | null; callAt: number | null; unknown: string; fromStart: boolean }
export interface TokenView {
  publicId: string; movedFrom: string | null;
  visit: {
    token: number; name: string; status: string; priority: number; source: string; visitType: string; arrived: boolean; misses: number;
    slotAt: number | null; joinedAt: number; calledAt: number | null; parkNote: string; travelMinutes: number | null; endReason: string;
    place: number | null; ahead: number | null; estimate: Estimate | null;
  };
  session: SessionCard;
  clinic: { slug: string; name: string; address: string; area: string; city: string; phone: string; lat: number | null; lng: number | null };
  settings: { graceMinutes: number; moveBack: number };
  messages: { kind: string; title: string; body: string; at: number }[];
  accuracy: { n: number; within10: number; medianError: number } | null;
  serverNow: number;
  pass: { publicId: string; status: "active" | "used" | "expired"; note: string; validUntil: number } | null;
  isReportVisit: boolean;
}
export interface PassView {
  publicId: string; status: "active" | "used" | "expired"; name: string; note: string; createdAt: number; validUntil: number; leaveDaysAdded: number;
  doctor: { id: number; name: string; speciality: string };
  clinic: { slug: string; name: string; address: string; area: string; city: string; phone: string };
  fromVisit: { publicId: string; token: number; at: number | null } | null;
  usedVisit: { publicId: string; token: number; status: string } | null;
  sessions: SessionCard[];
  serverNow: number;
}
export interface DeskRow {
  id: number; publicId: string; token: number; name: string; phone: string; age: number | null; status: string; source: string;
  priority: number; priorityNote: string; visitType: string; visitTypeId: number | null; quick: boolean; arrived: boolean; misses: number;
  slotAt: number | null; joinedAt: number; calledAt: number | null; callCount: number; startedAt: number | null; endedAt: number | null;
  parkNote: string; parkedAt: number | null; servedBy: string; note: string; endReason: string; carried: boolean;
  reportPass: boolean; passGiven: boolean;
  estimate: Estimate & { ahead: number } | null;
}
export interface DeskView {
  session: SessionCard; queue: DeskRow[]; withDoctor: DeskRow[]; parked: DeskRow[]; finished: DeskRow[];
  counts: { waiting: number; done: number; noShow: number; cancelled: number; notArrived: number };
  undo: { action: string; who: string; at: number } | null;
  settings: Record<string, any>; serverNow: number;
}
export interface Me {
  user: { id: number; name: string; login: string; role: "platform_admin" | "owner" | "reception" | "doctor"; clinicId: number | null; doctorId: number | null } | null;
  clinic?: { id: number; slug: string; name: string; status: string; statusNote: string } | null;
}
