// Phone OTP — built but OFF by default, so nothing is ever paid for.
// OTP_PROVIDER=off    : no OTP is ever sent (default). Clinics cannot switch "require OTP" on.
// OTP_PROVIDER=screen : test mode — the code is returned to the page instead of an SMS (free).
// A paid SMS provider could be added here later; that would be the clinic's own choice and cost.

import { randomInt } from "node:crypto";
import { get, run } from "./db.ts";
import { MIN, now } from "./time.ts";
import { fail } from "./types.ts";

export function otpProvider(): "off" | "screen" {
  return process.env.OTP_PROVIDER === "screen" ? "screen" : "off";
}

export function requestOtp(phone: string): { sent: boolean; testCode?: string } {
  if (otpProvider() === "off") fail(503, "otp_off", "Phone verification is not switched on for this system.");
  const prev = get<{ expires_at: number }>("SELECT expires_at FROM otp_codes WHERE phone = ?", phone);
  if (prev && prev.expires_at - 4 * MIN > now()) fail(429, "otp_wait", "Please wait a minute before asking for a new code.");
  const code = String(randomInt(100000, 1000000));
  run("INSERT INTO otp_codes(phone, code, expires_at, tries) VALUES(?,?,?,0) ON CONFLICT(phone) DO UPDATE SET code = excluded.code, expires_at = excluded.expires_at, tries = 0",
    phone, code, now() + 5 * MIN);
  return { sent: true, testCode: code };
}

export function checkOtp(phone: string, codeRaw: unknown): void {
  if (otpProvider() === "off") return; // setting cannot be enforced without a provider
  const row = get<{ code: string; expires_at: number; tries: number }>("SELECT * FROM otp_codes WHERE phone = ?", phone);
  if (!row || row.expires_at < now()) fail(400, "otp_needed", "Please verify your mobile number with the code first.");
  if (row!.tries >= 5) fail(429, "otp_tries", "Too many wrong codes. Please ask for a new code.");
  if (String(codeRaw ?? "").trim() !== row!.code) {
    run("UPDATE otp_codes SET tries = tries + 1 WHERE phone = ?", phone);
    fail(400, "otp_wrong", "That code is not right. Please check and try again.");
  }
  run("DELETE FROM otp_codes WHERE phone = ?", phone);
}
