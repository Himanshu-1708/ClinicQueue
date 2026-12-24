// API client, tiny router, live updates over WebSocket, phone notifications, formatting helpers.

import { useEffect, useRef, useState } from "preact/hooks";

// ------------------------------------------------------------------ API
export class ApiError extends Error {
  status: number; code: string; data: Record<string, unknown>;
  constructor(status: number, code: string, message: string, data: Record<string, unknown>) {
    super(message); this.status = status; this.code = code; this.data = data;
  }
}

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown; headers?: Record<string, string> } = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: opts.method ?? (opts.body !== undefined ? "POST" : "GET"),
      headers: { ...(opts.body !== undefined ? { "content-type": "application/json" } : {}), ...(opts.headers ?? {}) },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      credentials: "same-origin",
    });
  } catch {
    throw new ApiError(0, "offline", "No internet connection.", {});
  }
  const text = await res.text();
  let data: any = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!res.ok) throw new ApiError(res.status, data?.error ?? "error", data?.message ?? "Something went wrong.", data ?? {});
  return data as T;
}

/** Load data and reload on demand; keeps the last good data while reloading or offline. */
export function useApi<T>(path: string | null, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiError | null>(null);
  const [loading, setLoading] = useState(true);
  const [stamp, setStamp] = useState(0);
  const seq = useRef(0);
  const reload = () => setStamp((s) => s + 1);
  useEffect(() => {
    if (!path) { setLoading(false); return; }
    const my = ++seq.current;
    setLoading(true);
    api<T>(path)
      .then((d) => { if (my === seq.current) { setData(d); setError(null); setLastOk(path, d); } })
      .catch((e: ApiError) => {
        if (my !== seq.current) return;
        setError(e);
        if (e.code === "offline" && !data) { const c = getLastOk<T>(path); if (c) setData(c); }
      })
      .finally(() => { if (my === seq.current) setLoading(false); });
  }, [path, stamp, ...deps]);
  return { data, error, loading, reload, setData };
}

// last good response, so a page still shows something when the internet drops (P-OFFLINE)
function setLastOk(path: string, d: unknown) {
  if (!path.startsWith("/api/t/")) return;
  try { localStorage.setItem(`cq:last:${path}`, JSON.stringify({ at: Date.now(), d })); } catch { /* ignore */ }
}
function getLastOk<T>(path: string): T | null {
  try { const r = localStorage.getItem(`cq:last:${path}`); return r ? (JSON.parse(r).d as T) : null; } catch { return null; }
}

// ------------------------------------------------------------------ desk outbox (R-OFFLINE)
// Desk actions pressed while the internet is down are saved on this device and sent, in order, when it is back.
// Each has an id, so if a "lost" request actually reached the server it is not done twice.
export interface OutboxItem { id: string; path: string; body: Record<string, unknown>; label: string; at: number }
const OUTBOX = "cq:outbox";
const outboxSubs = new Set<(items: OutboxItem[], event?: { ok: boolean; label: string; message?: string }) => void>();
function readOutbox(): OutboxItem[] { try { return JSON.parse(localStorage.getItem(OUTBOX) || "[]"); } catch { return []; } }
function writeOutbox(items: OutboxItem[], event?: { ok: boolean; label: string; message?: string }) {
  try { localStorage.setItem(OUTBOX, JSON.stringify(items)); } catch { /* ignore */ }
  outboxSubs.forEach((f) => f(items, event));
}
export function outbox(): OutboxItem[] { return readOutbox(); }
export function onOutbox(f: (items: OutboxItem[], event?: { ok: boolean; label: string; message?: string }) => void): () => void {
  outboxSubs.add(f); return () => { outboxSubs.delete(f); };
}
const newOpId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** Send a desk action; if offline, keep it in the outbox and return { queued: true }. */
export async function deskAction<T = any>(path: string, body: Record<string, unknown>, label: string): Promise<T | { queued: true }> {
  const id = newOpId();
  if (readOutbox().length) { // keep the order: anything pressed after an unsent action waits behind it
    writeOutbox([...readOutbox(), { id, path, body, label, at: Date.now() }]);
    flushOutbox();
    return { queued: true };
  }
  try {
    return await api<T>(path, { body, headers: { "x-op-id": id } });
  } catch (e) {
    if ((e as ApiError).code !== "offline") throw e;
    writeOutbox([...readOutbox(), { id, path, body, label, at: Date.now() }]);
    return { queued: true };
  }
}
let flushing = false;
export async function flushOutbox(): Promise<void> {
  if (flushing) return;
  flushing = true;
  try {
    for (let items = readOutbox(); items.length; items = readOutbox()) {
      const it = items[0];
      // the screen it was pressed on is old now: send without the "expected version" check, in the order pressed
      const { expect: _old, ...body } = it.body;
      try {
        await api(it.path, { body, headers: { "x-op-id": it.id } });
        writeOutbox(readOutbox().filter((x) => x.id !== it.id), { ok: true, label: it.label });
      } catch (e) {
        if ((e as ApiError).code === "offline") break; // still offline: try again later
        writeOutbox(readOutbox().filter((x) => x.id !== it.id), { ok: false, label: it.label, message: (e as Error).message });
      }
    }
  } finally { flushing = false; }
}
window.addEventListener("online", () => flushOutbox());
setInterval(() => { if (readOutbox().length) flushOutbox(); }, 5000);

// ------------------------------------------------------------------ router
const listeners = new Set<() => void>();
export function navigate(to: string, replace = false) {
  if (to === location.pathname + location.search) return;
  const go = () => {
    if (replace) history.replaceState(null, "", to); else history.pushState(null, "", to);
    listeners.forEach((l) => l());
    if (!replace) window.scrollTo({ top: 0 });
  };
  // soft cross-fade between pages where the browser supports it (Chrome, Edge, Safari 18+)
  const vt = (document as Document & { startViewTransition?: (cb: () => Promise<void>) => unknown }).startViewTransition;
  if (vt && !replace && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    vt.call(document, async () => { go(); await new Promise((r) => setTimeout(r, 0)); });
  } else go();
}
window.addEventListener("popstate", () => listeners.forEach((l) => l()));
export function useRoute(): { path: string; query: URLSearchParams } {
  const [, set] = useState(0);
  useEffect(() => { const l = () => set((x) => x + 1); listeners.add(l); return () => { listeners.delete(l); }; }, []);
  return { path: location.pathname, query: new URLSearchParams(location.search) };
}
/** Plain <a> that routes inside the app. */
export function onLink(e: MouseEvent) {
  const a = (e.target as HTMLElement).closest("a");
  if (!a || a.target || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
  const href = a.getAttribute("href");
  if (!href || !href.startsWith("/") || href.startsWith("//") || href.startsWith("/api/")) return;
  e.preventDefault();
  navigate(href);
}

// ------------------------------------------------------------------ live updates
type LiveFn = (m: { clinic: string; session: number | null }) => void;
let ws: WebSocket | null = null;
let wsReady = false;
const liveSubs = new Map<number, { chans: string[]; fn: LiveFn }>();
let liveId = 0;
const statusSubs = new Set<(ok: boolean) => void>();
let retry = 0;

function sendSubs() {
  if (ws && wsReady) ws.send(JSON.stringify({ sub: [...new Set([...liveSubs.values()].flatMap((s) => s.chans))] }));
}
function connect() {
  if (ws) return;
  const proto = location.protocol === "https:" ? "wss" : "ws";
  ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.onopen = () => {
    wsReady = true; retry = 0; sendSubs(); statusSubs.forEach((f) => f(true));
    // anything may have changed while we were away: tell everyone to refresh
    liveSubs.forEach((s) => s.fn({ clinic: "", session: null }));
  };
  ws.onmessage = (ev) => {
    try {
      const m = JSON.parse(ev.data);
      if (m.t === "hello") syncClock(m.now);
      if (m.t === "change") liveSubs.forEach((s) => {
        if (s.chans.includes(`c:${m.clinic}`) || (m.session && s.chans.includes(`s:${m.session}`))) s.fn(m);
      });
    } catch { /* ignore */ }
  };
  ws.onclose = () => {
    ws = null; wsReady = false; statusSubs.forEach((f) => f(false));
    if (liveSubs.size) setTimeout(connect, Math.min(15000, 800 * 2 ** retry++));
  };
}
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && !ws && liveSubs.size) connect(); });

/** Re-run `fn` whenever one of the channels changes ("s:12", "c:sunrise-clinic"). Also polls every 60 s as a safety net. */
export function useLive(chans: string[], fn: () => void) {
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const key = chans.join("|");
  useEffect(() => {
    if (!chans.length) return;
    const id = ++liveId;
    let t: number | undefined;
    liveSubs.set(id, { chans, fn: () => { clearTimeout(t); t = window.setTimeout(() => fnRef.current(), 80); } });
    connect();
    sendSubs();
    const poll = window.setInterval(() => fnRef.current(), 60_000);
    return () => { liveSubs.delete(id); clearInterval(poll); clearTimeout(t); sendSubs(); };
  }, [key]);
}
export function useOnline(): boolean {
  const [ok, setOk] = useState(navigator.onLine);
  useEffect(() => {
    const on = () => setOk(true), off = () => setOk(false);
    window.addEventListener("online", on); window.addEventListener("offline", off);
    statusSubs.add(setOk);
    return () => { window.removeEventListener("online", on); window.removeEventListener("offline", off); statusSubs.delete(setOk); };
  }, []);
  return ok;
}

// ------------------------------------------------------------------ clock (server-synced)
let skew = 0;
export function syncClock(serverNow: number) { skew = serverNow - Date.now(); }
export const nowMs = () => Date.now() + skew;
export function useTick(ms = 1000): number {
  const [t, set] = useState(nowMs());
  useEffect(() => { const i = setInterval(() => set(nowMs()), ms); return () => clearInterval(i); }, [ms]);
  return t;
}

// ------------------------------------------------------------------ phone notifications (Web Push, free)
export function pushSupport(): "ok" | "ios-install" | "no" {
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  const standalone = matchMedia("(display-mode: standalone)").matches || (navigator as any).standalone === true;
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return ios && !standalone ? "ios-install" : "no";
  return "ok";
}
export async function registerSW(): Promise<ServiceWorkerRegistration | null> {
  if (!("serviceWorker" in navigator)) return null;
  try { return await navigator.serviceWorker.register("/sw.js"); } catch { return null; }
}
function b64ToBytes(b64: string): Uint8Array {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}
/** Ask permission and attach this phone to a token. Returns the final permission state. */
/** The browser's own error from the last failed push sign-up, shown to help fix it. */
export let lastPushError = "";
export async function enablePush(publicId: string): Promise<NotificationPermission | "unsupported" | "blocked-browser"> {
  if (pushSupport() !== "ok") return "unsupported";
  const perm = await Notification.requestPermission();
  if (perm !== "granted") return perm;
  const reg = (await registerSW()) ?? (await navigator.serviceWorker.ready);
  const meta = await api<{ vapidPublicKey: string }>("/api/meta");
  const key = b64ToBytes(meta.vapidPublicKey);
  let sub = await reg.pushManager.getSubscription();
  // a subscription made with an older server key (e.g. after the server's data was reset) no longer works: replace it
  if (sub) {
    const old = sub.options?.applicationServerKey ? new Uint8Array(sub.options.applicationServerKey) : null;
    if (!old || old.length !== key.length || old.some((b, i) => b !== key[i])) { await sub.unsubscribe(); sub = null; }
  }
  // permission is "granted" but the browser's push service may still refuse: incognito windows, browsers built into
  // apps, Brave with Google push off, Edge when Windows' push service (WNS) is unreachable. Edge sometimes fails only
  // the first time, so try twice.
  for (let attempt = 0; !sub && attempt < 2; attempt++) {
    try {
      sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key as BufferSource });
    } catch (e) {
      lastPushError = `${(e as Error).name}: ${(e as Error).message}`;
      if (attempt === 0) await new Promise((r) => setTimeout(r, 1200));
    }
  }
  if (!sub) return "blocked-browser";
  await api(`/api/t/${publicId}/push`, { body: { subscription: sub.toJSON() } });
  try { localStorage.setItem(`cq:push:${publicId}`, "1"); } catch { /* ignore */ }
  return "granted";
}
export function pushEnabledFor(publicId: string): boolean {
  try { return "Notification" in window && Notification.permission === "granted" && localStorage.getItem(`cq:push:${publicId}`) === "1"; } catch { return false; }
}

// ------------------------------------------------------------------ my tokens (no login: kept on this phone)
export interface SavedToken { publicId: string; token: number; clinic: string; clinicSlug: string; doctor: string; date: string; savedAt: number; name?: string }
export function savedTokens(): SavedToken[] {
  try { return JSON.parse(localStorage.getItem("cq:tokens") || "[]"); } catch { return []; }
}
export function saveToken(t: SavedToken) {
  const list = savedTokens().filter((x) => x.publicId !== t.publicId);
  list.unshift(t);
  try { localStorage.setItem("cq:tokens", JSON.stringify(list.slice(0, 30))); } catch { /* ignore */ }
}
export function forgetToken(publicId: string) {
  try { localStorage.setItem("cq:tokens", JSON.stringify(savedTokens().filter((x) => x.publicId !== publicId))); } catch { /* ignore */ }
}
/** Report passes remembered on this phone. */
export interface SavedPass { publicId: string; clinic: string; clinicSlug: string; doctor: string; name: string; validUntil: number }
export function savedPasses(): SavedPass[] {
  try { return JSON.parse(localStorage.getItem("cq:passes") || "[]"); } catch { return []; }
}
export function savePass(p: SavedPass) {
  const list = savedPasses().filter((x) => x.publicId !== p.publicId);
  list.unshift(p);
  try { localStorage.setItem("cq:passes", JSON.stringify(list.slice(0, 20))); } catch { /* ignore */ }
}
export function forgetPass(publicId: string) {
  try { localStorage.setItem("cq:passes", JSON.stringify(savedPasses().filter((x) => x.publicId !== publicId))); } catch { /* ignore */ }
}

export function rememberPatient(p: { name: string; phone: string }) {
  try { localStorage.setItem("cq:me", JSON.stringify(p)); } catch { /* ignore */ }
}
export function rememberedPatient(): { name: string; phone: string } {
  try { return JSON.parse(localStorage.getItem("cq:me") || "null") ?? { name: "", phone: "" }; } catch { return { name: "", phone: "" }; }
}

// ------------------------------------------------------------------ formatting (IST)
const IST = "Asia/Kolkata";
export function clock(ms: number | null | undefined): string {
  if (!ms) return "—";
  return new Date(ms).toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit", hour12: true, timeZone: IST }).replace(" ", " ").toLowerCase();
}
export function dayLabel(date: string, today: string): string {
  if (date === today) return "Today";
  const d = new Date(date + "T00:00:00Z");
  const t = new Date(today + "T00:00:00Z");
  const diff = Math.round((d.getTime() - t.getTime()) / 86400000);
  if (diff === 1) return "Tomorrow";
  return d.toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
}
export function istToday(): string {
  return new Date(nowMs() + 330 * 60000).toISOString().slice(0, 10);
}
export function mins(m: number | null | undefined): string {
  if (m === null || m === undefined) return "—";
  if (m < 1) return "now";
  if (m < 60) return `${Math.round(m)} min`;
  const h = Math.floor(m / 60), r = Math.round(m % 60);
  return r ? `${h} h ${r} min` : `${h} h`;
}
export function range(low: number | null | undefined, high: number | null | undefined): string {
  if (low === null || low === undefined || high === null || high === undefined) return "—";
  if (high <= 5) return "under 5 min";
  if (high >= 120) return `${mins(low)} – ${mins(high)}`;
  return `${low}–${high} min`;
}
export function ago(ms: number, now: number): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 45) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  return clock(ms);
}
/** Wait for a new token in words. Before the doctor starts, say "~20 min after start" instead of "14 h". */
export function newTokenWait(s: { newPatientWait: { low: number | null; high: number | null; fromStart: boolean } | null; eta: number | null; plannedStart: number }): string {
  const w = s.newPatientWait;
  if (!w) return "—";
  if (!w.fromStart) return range(w.low, w.high);
  const toStart = Math.max(0, ((s.eta ?? s.plannedStart) - nowMs()) / 60000);
  const lo = Math.max(0, Math.floor(((w.low ?? 0) - toStart) / 5) * 5);
  const hi = Math.max(lo + 5, Math.ceil(((w.high ?? 0) - toStart) / 5) * 5);
  return hi <= 5 ? "first in line" : `${range(lo, hi)} after start`;
}
export const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export function cx(...c: (string | false | null | undefined)[]): string { return c.filter(Boolean).join(" "); }

/** Tone (colour family) for a session status code. */
export function toneOf(code: string): string {
  switch (code) {
    case "in": return "teal";
    case "late": case "break": case "unconfirmed": return "amber";
    case "away": case "cancelled": case "noshow": return "red";
    case "ended": return "slate";
    default: return "slate";
  }
}

export async function copyText(s: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(s); return true; } catch { return false; }
}
