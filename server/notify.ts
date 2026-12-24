// Patient messages (shown on the token page) and phone notifications (Web Push, free).
// Every message is stored first, then pushed; a phone that is offline gets it when it comes back (P-OFFLINE).

import * as webpush from "web-push";
import { EventEmitter } from "node:events";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { all, get, kvGet, kvSet, run } from "./db.ts";
import { now } from "./time.ts";

/** Fired after any change to a clinic's queues; the WebSocket hub and alert checker listen. */
export const bus = new EventEmitter();
bus.setMaxListeners(0);
export function changed(clinicId: number, sessionId: number | null): void {
  bus.emit("change", { clinicId, sessionId });
}

let pushReady = false;
export let vapidPublicKey = "";

/** Push keys live in data/vapid.json (outside the database), so resetting the demo data doesn't break phones that
 *  already turned alerts on. */
export function initPush(dataDir?: string): void {
  const file = dataDir ? join(dataDir, "vapid.json") : null;
  let pub = kvGet("vapid_public");
  let priv = kvGet("vapid_private");
  if (file && existsSync(file)) {
    try { ({ publicKey: pub, privateKey: priv } = JSON.parse(readFileSync(file, "utf8"))); } catch { /* use database copy */ }
  }
  if (!pub || !priv) {
    const k = webpush.generateVAPIDKeys();
    pub = k.publicKey;
    priv = k.privateKey;
  }
  kvSet("vapid_public", pub);
  kvSet("vapid_private", priv);
  if (file && !existsSync(file)) writeFileSync(file, JSON.stringify({ publicKey: pub, privateKey: priv }));
  vapidPublicKey = pub;
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || "mailto:clinicqueue@example.com", pub, priv);
  pushReady = process.env.PUSH_DISABLED !== "1";
}

export interface Message { id: number; visit_id: number; kind: string; title: string; body: string; at: number }

/** Store a message for a patient and push it to their phone(s). */
export function tell(visitId: number, kind: string, title: string, body: string, url?: string): void {
  run("INSERT INTO messages(visit_id, kind, title, body, at) VALUES(?,?,?,?,?)", visitId, kind, title, body, now());
  if (!pushReady) return;
  const subs = all<{ id: number; endpoint: string; p256dh: string; auth: string }>(
    "SELECT id, endpoint, p256dh, auth FROM push_subs WHERE visit_id = ?", visitId);
  if (subs.length === 0) return;
  const v = get<{ public_id: string }>("SELECT public_id FROM visits WHERE id = ?", visitId);
  const payload = JSON.stringify({ title, body, kind, url: url ?? (v ? `/t/${v.public_id}` : "/"), tag: `cq-${visitId}` });
  for (const s of subs) {
    webpush
      .sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 3600, urgency: kind === "called" ? "high" : "normal" })
      .catch((err: { statusCode?: number }) => {
        // the browser dropped this subscription: forget it
        if (err?.statusCode === 404 || err?.statusCode === 410) run("DELETE FROM push_subs WHERE id = ?", s.id);
      });
  }
}

/** Send an alert only once per visit (alert key like "ahead:3", "next", "leave"). Returns true if it was new. */
export function once(visitId: number, key: string): boolean {
  const r = run("INSERT OR IGNORE INTO alerts_sent(visit_id, key, at) VALUES(?,?,?)", visitId, key, now());
  return r.changes > 0;
}

export function messagesFor(visitId: number): Message[] {
  return all<Message>("SELECT * FROM messages WHERE visit_id = ? ORDER BY id DESC LIMIT 30", visitId);
}

export function subscribe(visitId: number, sub: { endpoint: string; keys: { p256dh: string; auth: string } }): void {
  run(
    "INSERT INTO push_subs(visit_id, endpoint, p256dh, auth, created_at) VALUES(?,?,?,?,?) ON CONFLICT(visit_id, endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth",
    visitId, sub.endpoint, sub.keys.p256dh, sub.keys.auth, now());
}
