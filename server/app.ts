// HTTP API + WebSocket live updates + static web app.

import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import fastifyCookie from "@fastify/cookie";
import fastifyStatic from "@fastify/static";
import fastifyWebsocket from "@fastify/websocket";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { WebSocket } from "ws";
import { all, get, kvGet } from "./db.ts";
import { istDate, now } from "./time.ts";
import {
  actorOf, addException, auditLog, canManageClinic, canRunQueue, cancelSessionByStaff, changePassword, clinicSetup, login,
  logout, removeException, reports, saveDoctor, saveStaff, saveVisitType, setClinicStatus, setSchedule, signupClinic,
  updateClinic, updateSettings, userByToken, CLINIC_KINDS,
} from "./admin.ts";
import { clinicById, clinicBySlug, normPhone, PATIENT, sessionById, visitByPublic, visitById } from "./common.ts";
import { addSession, endSession, relevantPerDoctor, sessionAction, sessionsOf } from "./sessions.ts";
import { callNext, joinQueue, lookupTokens, setTravel, transferVisit, undoLast, visitAction } from "./visits.ts";
import { checkAlerts, clinicPublic, deskView, displayView, sessionCard, tokenView } from "./views.ts";
import { bus, subscribe, vapidPublicKey } from "./notify.ts";
import { requestOtp } from "./otp.ts";
import { givePass, passById, passByPublic, passView, searchPasses, usePass, validUntil } from "./passes.ts";
import { AppError, fail, type Clinic, type User } from "./types.ts";

const COOKIE = "cq_auth";

type Req = FastifyRequest<{ Params: Record<string, string>; Body: Record<string, unknown>; Querystring: Record<string, string> }>;

function staff(req: Req): User {
  return userByToken(req.cookies[COOKIE]) ?? fail(401, "login", "Please log in.");
}
function requireManage(u: User, clinicId: number) {
  if (!canManageClinic(u, clinicId)) fail(403, "forbidden", "Only the clinic owner can change this.");
}
function requireQueue(u: User, sessionId: number) {
  const s = sessionById(sessionId);
  if (!canRunQueue(u, s.clinic_id, s.doctor_id)) fail(403, "forbidden", "You cannot manage this queue.");
  return s;
}
const num = (x: unknown) => (x === undefined || x === null || x === "" ? undefined : Number(x));

// simple per-IP rate limit for public writes (P-SPAM)
const hits = new Map<string, number[]>();
function rateLimit(req: Req, max: number, perMs: number) {
  const key = `${req.ip}:${req.routeOptions.url}`;
  const t = now();
  const list = (hits.get(key) ?? []).filter((x) => x > t - perMs);
  if (list.length >= max) fail(429, "slow_down", "Too many tries. Please wait a little and try again.");
  list.push(t);
  hits.set(key, list);
}

export async function buildApp(opts: { webDir?: string; logger?: boolean } = {}) {
  const app = Fastify({ logger: opts.logger ?? false, trustProxy: true, bodyLimit: 64 * 1024 });
  await app.register(fastifyCookie);
  await app.register(fastifyWebsocket);

  app.setErrorHandler((err: Error & { statusCode?: number; validation?: unknown }, _req, reply) => {
    if (err instanceof AppError) return reply.status(err.status).send({ error: err.code, message: err.message, ...err.data });
    if (err.statusCode && err.statusCode < 500) return reply.status(err.statusCode).send({ error: "bad_request", message: err.message });
    app.log.error(err);
    console.error(err);
    return reply.status(500).send({ error: "server", message: "Something went wrong on our side. Please try again." });
  });

  // R-OFFLINE: the desk resends actions saved while the internet was down. Each carries an "x-op-id"; if the first try
  // did reach the server (only the answer was lost), the stored answer is returned instead of doing it twice.
  const ops = new Map<string, { status: number; body: string; at: number }>();
  app.addHook("preHandler", async (req, reply) => {
    const id = req.headers["x-op-id"];
    if (req.method !== "POST" || typeof id !== "string" || !id) return;
    const hit = ops.get(id);
    if (hit) return reply.status(hit.status).type("application/json").header("x-op-replayed", "1").send(hit.body);
  });
  app.addHook("onSend", async (req, reply, payload) => {
    const id = req.headers["x-op-id"];
    if (req.method === "POST" && typeof id === "string" && id && !reply.getHeader("x-op-replayed") && reply.statusCode < 500) {
      ops.set(id, { status: reply.statusCode, body: String(payload ?? ""), at: now() });
      if (ops.size > 5000) for (const [k, v] of ops) { if (now() - v.at > 60 * 60_000 || ops.size > 4000) ops.delete(k); else break; }
    }
    return payload;
  });

  const setAuth = (reply: FastifyReply, token: string) =>
    reply.setCookie(COOKIE, token, { path: "/", httpOnly: true, sameSite: "lax", secure: process.env.COOKIE_SECURE === "1", maxAge: 30 * 24 * 3600 });

  // ---------------------------------------------------------------- public: discovery (S-SEARCH, S-STATUS)
  app.get("/api/meta", async () => ({ vapidPublicKey, kinds: Object.fromEntries(Object.entries(CLINIC_KINDS).map(([k, v]) => [k, v.label])), today: istDate(), now: now(), demo: JSON.parse(kvGet("demo_logins") ?? "null") }));

  app.get("/api/clinics", async (req: Req) => {
    const q = String(req.query.q ?? "").trim().toLowerCase();
    const kind = String(req.query.kind ?? "");
    const clinics = all<Clinic>("SELECT * FROM clinics WHERE status = 'approved' ORDER BY name");
    const docs = all<{ clinic_id: number; name: string; speciality: string }>("SELECT clinic_id, name, speciality FROM doctors WHERE active = 1");
    return clinics
      .filter((c) => !kind || c.kind === kind)
      .filter((c) => {
        if (!q) return true;
        const hay = [c.name, c.area, c.city, c.address, ...docs.filter((d) => d.clinic_id === c.id).flatMap((d) => [d.name, d.speciality])].join(" ").toLowerCase();
        return q.split(/\s+/).every((w) => hay.includes(w));
      })
      .slice(0, 60)
      .map((c) => {
        // one row per doctor: the sitting running now, else the next one today, else the last one today
        const today = relevantPerDoctor(sessionsOf(c.id, istDate(), 1));
        return {
          slug: c.slug, name: c.name, kind: c.kind, area: c.area, city: c.city, lat: c.lat, lng: c.lng,
          doctors: docs.filter((d) => d.clinic_id === c.id).map((d) => ({ name: d.name, speciality: d.speciality })),
          today: today.map((s) => {
            const card = sessionCard(s, c);
            return { doctor: card.doctor.name, status: card.status, waiting: card.waiting, newPatientWait: card.newPatientWait, eta: card.eta, plannedStart: s.planned_start, plannedEnd: s.planned_end };
          }),
        };
      });
  });

  app.get("/api/c/:slug", async (req: Req) => {
    const c = clinicBySlug(req.params.slug);
    if (c.status !== "approved") {
      const u = userByToken(req.cookies[COOKIE]);
      if (!u || !canRunQueue(u, c.id, 0) && !canManageClinic(u, c.id)) fail(404, "no_clinic", "Clinic not found");
    }
    return clinicPublic(c);
  });

  app.get("/api/sessions/:id", async (req: Req) => sessionCard(sessionById(Number(req.params.id))));

  // ---------------------------------------------------------------- public: tokens (P-*)
  app.post("/api/otp", async (req: Req) => {
    rateLimit(req, 5, 10 * 60_000);
    return requestOtp(normPhone(req.body?.phone || fail(400, "missing", "Please enter your mobile number.")));
  });

  app.post("/api/sessions/:id/join", async (req: Req) => {
    rateLimit(req, 12, 10 * 60_000);
    const source = req.body?.checkinCode ? "qr" : "online";
    const v = joinQueue(Number(req.params.id), source, req.body ?? {}, PATIENT);
    return { publicId: v.public_id, token: v.token };
  });

  app.get("/api/t/:pid", async (req: Req) => tokenView(req.params.pid));

  app.post("/api/t/:pid/cancel", async (req: Req) => {
    const v = visitByPublic(req.params.pid);
    visitAction(v.id, "cancel", PATIENT);
    return tokenView(req.params.pid);
  });
  app.post("/api/t/:pid/checkin", async (req: Req) => {
    const v = visitByPublic(req.params.pid);
    visitAction(v.id, "checkin", PATIENT, { code: String(req.body?.code ?? "") });
    return tokenView(req.params.pid);
  });
  app.post("/api/t/:pid/travel", async (req: Req) => {
    const v = visitByPublic(req.params.pid);
    if (!["waiting", "parked"].includes(v.status)) fail(409, "bad_state", "This token is not waiting.");
    setTravel(v.id, req.body?.minutes);
    return tokenView(req.params.pid);
  });
  app.post("/api/t/:pid/push", async (req: Req) => {
    const v = visitByPublic(req.params.pid);
    const sub = req.body?.subscription as { endpoint?: string; keys?: { p256dh?: string; auth?: string } } | undefined;
    if (!sub?.endpoint || !sub.keys?.p256dh || !sub.keys?.auth || !/^https:\/\//.test(sub.endpoint)) fail(400, "bad_sub", "Invalid notification subscription.");
    subscribe(v.id, { endpoint: sub!.endpoint!, keys: { p256dh: sub!.keys!.p256dh!, auth: sub!.keys!.auth! } });
    return { ok: true };
  });
  // ---------------------------------------------------------------- report pass (P-REPORTPASS)
  app.get("/api/p/:pid", async (req: Req) => passView(req.params.pid));
  app.post("/api/p/:pid/use", async (req: Req) => {
    rateLimit(req, 12, 10 * 60_000);
    const p = passByPublic(req.params.pid);
    const v = usePass(p.id, Number(req.body?.sessionId), PATIENT, { checkinCode: req.body?.checkinCode ? String(req.body.checkinCode) : undefined });
    return { publicId: v.public_id, token: v.token };
  });
  app.get("/api/staff/passes", async (req: Req) => {
    const u = staff(req);
    const clinicId = u.role === "platform_admin" ? Number(req.query.clinic) : u.clinic_id!;
    if (!clinicId) fail(400, "need_clinic", "Choose a clinic.");
    return searchPasses(clinicId, String(req.query.q ?? ""), req.query.doctor ? Number(req.query.doctor) : undefined);
  });
  app.post("/api/staff/pass/:id/use", async (req: Req) => {
    const u = staff(req);
    const sid = Number(req.body?.sessionId);
    const s = requireQueue(u, sid);
    const p = passById(Number(req.params.id));
    if (p.clinic_id !== s.clinic_id) fail(404, "no_pass", "Report pass not found");
    const v = usePass(p.id, sid, actorOf(u));
    return { id: v.id, token: v.token, publicId: v.public_id };
  });

  app.post("/api/c/:slug/lookup", async (req: Req) => {
    rateLimit(req, 10, 10 * 60_000);
    return lookupTokens(clinicBySlug(req.params.slug).id, req.body?.phone);
  });

  // ---------------------------------------------------------------- waiting-room TV (A-DISPLAY)
  app.get("/api/display/:slug", async (req: Req) => {
    const c = clinicBySlug(req.params.slug);
    if (req.query.key !== c.display_key) fail(403, "bad_key", "This display link is not valid. Ask the clinic owner for the TV link.");
    return displayView(c);
  });

  // ---------------------------------------------------------------- staff auth
  app.post("/api/auth/login", async (req: Req, reply) => {
    const { token, user } = login(req.body?.login, req.body?.password);
    setAuth(reply, token);
    return { user: publicUser(user) };
  });
  app.post("/api/auth/logout", async (req: Req, reply) => {
    if (req.cookies[COOKIE]) logout(req.cookies[COOKIE]);
    reply.clearCookie(COOKIE, { path: "/" });
    return { ok: true };
  });
  app.get("/api/auth/me", async (req: Req) => {
    const u = userByToken(req.cookies[COOKIE]);
    if (!u) return { user: null };
    const clinic = u.clinic_id ? clinicById(u.clinic_id) : null;
    return { user: publicUser(u), clinic: clinic ? { id: clinic.id, slug: clinic.slug, name: clinic.name, status: clinic.status, statusNote: clinic.status_note } : null };
  });
  app.post("/api/auth/password", async (req: Req) => {
    changePassword(staff(req), req.body?.old, req.body?.new);
    return { ok: true };
  });

  app.post("/api/signup", async (req: Req, reply) => {
    rateLimit(req, 5, 60 * 60_000);
    const { clinic, owner } = signupClinic(req.body ?? {});
    const { token } = login(owner.login, req.body?.password);
    setAuth(reply, token);
    return { slug: clinic.slug };
  });

  // ---------------------------------------------------------------- staff: today's sessions + desk
  app.get("/api/staff/sessions", async (req: Req) => {
    const u = staff(req);
    const clinicId = u.role === "platform_admin" ? Number(req.query.clinic) : u.clinic_id!;
    if (!clinicId) fail(400, "need_clinic", "Choose a clinic.");
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date ?? "")) ? String(req.query.date) : istDate();
    const list = sessionsOf(clinicId, date, Number(req.query.days ?? 1) || 1)
      .filter((s) => canRunQueue(u, clinicId, s.doctor_id));
    return list.map((s) => sessionCard(s));
  });
  app.get("/api/staff/desk/:sid", async (req: Req) => {
    requireQueue(staff(req), Number(req.params.sid));
    return deskView(Number(req.params.sid));
  });

  app.post("/api/staff/desk/:sid/walkin", async (req: Req) => {
    const u = staff(req);
    const sid = Number(req.params.sid);
    requireQueue(u, sid);
    const v = joinQueue(sid, "walkin", req.body ?? {}, actorOf(u), !!req.body?.force);
    return { id: v.id, token: v.token, publicId: v.public_id };
  });
  app.post("/api/staff/desk/:sid/call", async (req: Req) => {
    const u = staff(req);
    const sid = Number(req.params.sid);
    requireQueue(u, sid);
    const v = callNext(sid, actorOf(u), { expect: num(req.body?.expect), desk: String(req.body?.desk ?? "") });
    return { called: v ? { id: v.id, token: v.token, name: v.name } : null };
  });
  app.post("/api/staff/desk/:sid/session", async (req: Req) => {
    const u = staff(req);
    const sid = Number(req.params.sid);
    requireQueue(u, sid);
    const action = String(req.body?.action);
    const expect = num(req.body?.expect);
    if (action === "end") return endSession(sid, actorOf(u), { leftover: req.body?.leftover === "cancel" ? "cancel" : req.body?.leftover === "carry" ? "carry" : undefined, note: String(req.body?.note ?? ""), expect });
    if (action === "cancel") return cancelSessionByStaff(sid, String(req.body?.note ?? ""), !!req.body?.carry, actorOf(u), expect);
    if (!["arrive", "late", "break", "away", "resume", "stop_new", "allow_new", "servers", "limit"].includes(action)) fail(400, "bad_action", "Unknown action.");
    sessionAction(sid, action as "arrive", actorOf(u), {
      minutes: num(req.body?.minutes), eta: num(req.body?.eta), note: req.body?.note as string | undefined,
      value: req.body?.value === null ? null : num(req.body?.value), expect,
    });
    return { ok: true };
  });
  app.post("/api/staff/visit/:vid", async (req: Req) => {
    const u = staff(req);
    const v = visitById(Number(req.params.vid));
    requireQueue(u, v.session_id);
    const action = String(req.body?.action);
    if (action === "transfer") {
      const to = sessionById(Number(req.body?.toSession));
      if (!canRunQueue(u, to.clinic_id, to.doctor_id) && u.role !== "doctor") fail(403, "forbidden", "You cannot add to that queue.");
      transferVisit(v.id, to.id, actorOf(u), { keepPlace: !!req.body?.keepPlace, note: String(req.body?.note ?? ""), expect: num(req.body?.expect) });
      return { ok: true };
    }
    if (action === "report_pass") {
      const p = givePass(v.id, actorOf(u), String(req.body?.note ?? ""));
      return { ok: true, pass: { publicId: p.public_id, validUntil: validUntil(p), name: p.name } };
    }
    if (!["checkin", "start", "done", "skip", "recall", "no_show", "cancel", "park", "return", "revisit", "priority", "move"].includes(action))
      fail(400, "bad_action", "Unknown action.");
    visitAction(v.id, action as "done", actorOf(u), {
      expect: num(req.body?.expect), note: req.body?.note as string | undefined, priority: num(req.body?.priority), position: num(req.body?.position),
    });
    return { ok: true };
  });
  app.post("/api/staff/desk/:sid/undo", async (req: Req) => {
    const u = staff(req);
    const sid = Number(req.params.sid);
    requireQueue(u, sid);
    return { undone: undoLast(sid, actorOf(u)) };
  });

  // ---------------------------------------------------------------- owner: clinic setup
  const clinicOf = (req: Req) => {
    const u = staff(req);
    const id = u.role === "platform_admin" && req.query.clinic ? Number(req.query.clinic) : u.clinic_id ?? fail(400, "need_clinic", "Choose a clinic.");
    requireManage(u, id as number);
    return { u, clinicId: id as number };
  };
  app.get("/api/owner/setup", async (req: Req) => clinicSetup(clinicOf(req).clinicId));
  app.post("/api/owner/clinic", async (req: Req) => { const { u, clinicId } = clinicOf(req); updateClinic(clinicId, req.body ?? {}, actorOf(u)); return clinicSetup(clinicId); });
  app.post("/api/owner/settings", async (req: Req) => { const { u, clinicId } = clinicOf(req); updateSettings(clinicId, req.body ?? {}, actorOf(u)); return clinicSetup(clinicId); });
  app.post("/api/owner/doctor", async (req: Req) => { const { u, clinicId } = clinicOf(req); saveDoctor(clinicId, req.body ?? {}, actorOf(u)); return clinicSetup(clinicId); });
  app.post("/api/owner/doctor/:id/schedule", async (req: Req) => {
    const { u, clinicId } = clinicOf(req);
    const d = get<{ clinic_id: number }>("SELECT clinic_id FROM doctors WHERE id = ?", Number(req.params.id));
    if (!d || d.clinic_id !== clinicId) fail(404, "no_doctor", "Doctor not found");
    setSchedule(Number(req.params.id), req.body?.rows, actorOf(u));
    return clinicSetup(clinicId);
  });
  app.post("/api/owner/visit-type", async (req: Req) => { const { u, clinicId } = clinicOf(req); saveVisitType(clinicId, req.body ?? {}, actorOf(u)); return clinicSetup(clinicId); });
  app.post("/api/owner/staff", async (req: Req) => { const { u, clinicId } = clinicOf(req); saveStaff(clinicId, req.body ?? {}, actorOf(u)); return clinicSetup(clinicId); });
  app.post("/api/owner/exception", async (req: Req) => { const { u, clinicId } = clinicOf(req); addException(clinicId, req.body ?? {}, actorOf(u)); return clinicSetup(clinicId); });
  app.delete("/api/owner/exception/:id", async (req: Req) => { const { u, clinicId } = clinicOf(req); removeException(clinicId, Number(req.params.id), actorOf(u)); return clinicSetup(clinicId); });
  app.post("/api/owner/extra-session", async (req: Req) => {
    const u = staff(req);
    const d = get<{ clinic_id: number }>("SELECT clinic_id FROM doctors WHERE id = ?", Number(req.body?.doctorId)) ?? fail(404, "no_doctor", "Doctor not found");
    if (!canRunQueue(u, d!.clinic_id, Number(req.body?.doctorId))) fail(403, "forbidden", "Not allowed.");
    const s = addSession(Number(req.body?.doctorId), String(req.body?.date), String(req.body?.start), String(req.body?.end), String(req.body?.label ?? ""), actorOf(u));
    return sessionCard(s);
  });
  app.get("/api/owner/reports", async (req: Req) => reports(clinicOf(req).clinicId, req.query.from, req.query.to));
  app.get("/api/owner/audit", async (req: Req) => auditLog(clinicOf(req).clinicId));

  // ---------------------------------------------------------------- platform admin (A-VERIFY)
  app.get("/api/admin/clinics", async (req: Req) => {
    const u = staff(req);
    if (u.role !== "platform_admin") fail(403, "forbidden", "Platform admin only.");
    return all<Clinic>("SELECT * FROM clinics ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, created_at DESC").map((c) => ({
      id: c.id, slug: c.slug, name: c.name, kind: c.kind, area: c.area, city: c.city, address: c.address, phone: c.phone,
      status: c.status, statusNote: c.status_note, createdAt: c.created_at,
      owner: get<{ name: string; login: string }>("SELECT name, login FROM users WHERE clinic_id = ? AND role = 'owner' ORDER BY id LIMIT 1", c.id),
      doctors: get<{ n: number }>("SELECT COUNT(*) AS n FROM doctors WHERE clinic_id = ?", c.id)!.n,
    }));
  });
  app.post("/api/admin/clinics/:id/status", async (req: Req) => {
    const u = staff(req);
    if (u.role !== "platform_admin") fail(403, "forbidden", "Platform admin only.");
    const c = setClinicStatus(Number(req.params.id), String(req.body?.status), String(req.body?.note ?? ""), actorOf(u));
    return { status: c.status };
  });

  // ---------------------------------------------------------------- live updates (WebSocket)
  // Clients subscribe to channels: "s:<sessionId>" (a queue), "c:<slug>" (a clinic page / TV). The server only says
  // "this changed"; clients then re-fetch what they are allowed to see.
  const subs = new Map<WebSocket, Set<string>>();
  app.get("/ws", { websocket: true }, (socket: WebSocket) => {
    subs.set(socket, new Set());
    socket.on("message", (raw: Buffer) => {
      try {
        const m = JSON.parse(String(raw)) as { sub?: string[] };
        if (Array.isArray(m.sub)) subs.set(socket, new Set(m.sub.slice(0, 40).map(String)));
      } catch { /* ignore */ }
    });
    socket.on("close", () => subs.delete(socket));
    socket.send(JSON.stringify({ t: "hello", now: now() }));
  });
  const slugCache = new Map<number, string>();
  const pending = new Map<string, NodeJS.Timeout>();
  const onChange = ({ clinicId, sessionId }: { clinicId: number; sessionId: number | null }) => {
    const key = `${clinicId}:${sessionId}`;
    if (pending.has(key)) return;
    pending.set(key, setTimeout(() => {
      pending.delete(key);
      try {
        if (!slugCache.has(clinicId)) slugCache.set(clinicId, clinicById(clinicId).slug);
        const chans = [`c:${slugCache.get(clinicId)}`];
        if (sessionId) chans.push(`s:${sessionId}`);
        const msg = JSON.stringify({ t: "change", clinic: slugCache.get(clinicId), session: sessionId });
        for (const [ws, set] of subs) if (chans.some((c) => set.has(c)) && ws.readyState === 1) ws.send(msg);
        if (sessionId) checkAlerts(sessionId);
      } catch (e) {
        console.error("live update failed", e);
      }
    }, 120));
  };
  bus.on("change", onChange);
  app.addHook("onClose", async () => {
    bus.off("change", onChange);
    for (const t of pending.values()) clearTimeout(t);
    pending.clear();
  });

  // ---------------------------------------------------------------- web app
  const webDir = opts.webDir;
  if (webDir && existsSync(webDir)) {
    await app.register(fastifyStatic, { root: webDir, prefix: "/", wildcard: false, cacheControl: false, setHeaders: (res, path) => {
      if (/\/(vendor|fonts)\//.test(path.replace(/\\/g, "/"))) res.header("Cache-Control", "public, max-age=604800");
      else res.header("Cache-Control", "no-cache");
    } });
    const index = join(webDir, "index.html");
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith("/api/") || req.method !== "GET") return reply.status(404).send({ error: "not_found", message: "Not found" });
      return reply.type("text/html").header("Cache-Control", "no-cache").send(readFileSync(index));
    });
  }
  return app;
}

function publicUser(u: User) {
  return { id: u.id, name: u.name, login: u.login, role: u.role, clinicId: u.clinic_id, doctorId: u.doctor_id };
}
