// Personal data clean-up (India's DPDP Act 2023: keep personal data only as long as it is needed).
// After a clinic's retention period (default 90 days) a visit's name, phone number, notes, patient messages and
// notification subscriptions are erased. Times, visit types and outcomes stay, so reports and wait estimates still work.

import { all, run, tx } from "./db.ts";
import { addDays, istDate, MIN, now } from "./time.ts";
import { readSettings, type Clinic } from "./types.ts";

export const ERASED_NAME = "Patient";

/** Erase old personal data for every clinic. Returns how many visits were cleaned. */
export function erasePersonalData(): number {
  let total = 0;
  for (const c of all<Clinic>("SELECT * FROM clinics")) {
    const days = readSettings(c).retention_days;
    const cutoffDate = addDays(istDate(now()), -days);
    total += tx(() => {
      const ids = all<{ id: number }>(
        `SELECT v.id FROM visits v JOIN sessions s ON s.id = v.session_id
         WHERE v.clinic_id = ? AND s.date < ? AND v.status IN ('done','no_show','cancelled','moved')
           AND (v.name != ? OR v.phone != '' OR v.note != '' OR v.priority_note != '' OR v.park_note != '')
         LIMIT 5000`, c.id, cutoffDate, ERASED_NAME).map((r) => r.id);
      for (const id of ids) {
        run("UPDATE visits SET name = ?, phone = '', age = NULL, note = '', priority_note = '', park_note = '', travel_minutes = NULL WHERE id = ?", ERASED_NAME, id);
        run("DELETE FROM messages WHERE visit_id = ?", id);
        run("DELETE FROM push_subs WHERE visit_id = ?", id);
        run("DELETE FROM alerts_sent WHERE visit_id = ?", id);
      }
      // report passes that are finished and older than the period
      run(`UPDATE report_passes SET name = ?, phone = '', note = '' WHERE clinic_id = ? AND status != 'active' AND created_at < ? AND name != ?`,
        ERASED_NAME, c.id, now() - days * 24 * 60 * MIN, ERASED_NAME);
      // free-text audit details can contain patient names
      run("UPDATE audit SET detail = '', undo = NULL WHERE clinic_id = ? AND at < ? AND (detail != '' OR undo IS NOT NULL)", c.id, now() - days * 24 * 60 * MIN);
      return ids.length;
    });
  }
  // expired logins and one-time codes
  run("DELETE FROM auth_sessions WHERE expires_at < ?", now());
  run("DELETE FROM otp_codes WHERE expires_at < ?", now());
  return total;
}
