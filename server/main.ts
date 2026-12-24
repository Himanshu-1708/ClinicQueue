// Start the server: node server/main.ts  (PORT, DATA_DIR, OTP_PROVIDER, ADMIN_LOGIN, ADMIN_PASSWORD, VAPID_SUBJECT are optional)

import { join, resolve } from "node:path";
import { all, kvGet, openDb } from "./db.ts";
import { ensurePlatformAdmin } from "./admin.ts";
import { initPush } from "./notify.ts";
import { sweepSessions } from "./sessions.ts";
import { sweepPasses } from "./passes.ts";
import { erasePersonalData } from "./privacy.ts";
import { checkAlerts } from "./views.ts";
import { buildApp } from "./app.ts";
import { istClock, now, MIN, setOffset } from "./time.ts";

const root = resolve(import.meta.dirname, "..");
const dataDir = resolve(process.env.DATA_DIR || join(root, "data"));
openDb(join(dataDir, "clinicqueue.db"));
// demo database (tools/seed-demo.ts): keep the clock it was made with, so the demo is always in the middle of a morning
const demo = kvGet("demo_offset");
if (demo) setOffset(Number(demo));
ensurePlatformAdmin(dataDir);
initPush(dataDir);

const app = await buildApp({ webDir: join(root, "web", "dist") });
const port = Number(process.env.PORT || 8080);
try {
  await app.listen({ port, host: process.env.HOST || "0.0.0.0" });
} catch (e) {
  if ((e as { code?: string }).code !== "EADDRINUSE") throw e;
  console.error(`Port ${port} is already in use. Close the other ClinicQueue window, or set PORT to another number.`);
  process.exit(1);
}
console.log(`ClinicQueue running on http://localhost:${port}`);
if (demo) console.log(`Demo mode: the app's clock shows ${istClock(now())}. The logins are in DEMO.md and on the staff login page.`);

// every 30 s: doctor-arrival reminders, sessions that never happened, overruns; and time-based alerts ("leave now")
setInterval(() => {
  try {
    sweepSessions();
    sweepPasses();
    const live = all<{ id: number }>(
      "SELECT id FROM sessions WHERE status IN ('scheduled','running','break') AND planned_start < ? AND planned_end > ?", now() + 6 * 60 * MIN, now() - 6 * 60 * MIN);
    for (const s of live) checkAlerts(s.id);
  } catch (e) {
    console.error("sweep failed", e);
  }
}, 30_000);

// once at start and then every 6 hours: erase personal data past each clinic's retention period
const privacySweep = () => {
  try {
    const n = erasePersonalData();
    if (n) console.log(`privacy: erased personal data of ${n} old visits`);
  } catch (e) {
    console.error("privacy sweep failed", e);
  }
};
privacySweep();
setInterval(privacySweep, 6 * 60 * 60_000);
