import { useEffect, useState } from "preact/hooks";
import { Icon } from "../icons.tsx";
import { api, clock, dayLabel, forgetPass, istToday, navigate, newTokenWait, savePass, saveToken, syncClock, useApi, useLive } from "../lib.ts";
import type { PassView } from "../types.ts";
import { ErrorView, Footer, PageLoading, PublicTopbar, Spinner, StatusChip, toast } from "../ui.tsx";

function longDate(ms: number): string {
  return new Date(ms).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
}

/** "Come back with report" pass: pick a sitting of the same doctor and go in after a few patients (P-REPORTPASS). */
export function PassPage({ publicId, checkin }: { publicId: string; checkin: string | null }) {
  const { data, error, reload } = useApi<PassView>(`/api/p/${publicId}`);
  useLive(data ? [`c:${data.clinic.slug}`] : [], reload);
  const [busy, setBusy] = useState<number | null>(null);
  useEffect(() => {
    if (!data) return;
    syncClock(data.serverNow);
    if (data.status === "active") savePass({ publicId: data.publicId, clinic: data.clinic.name, clinicSlug: data.clinic.slug, doctor: data.doctor.name, name: data.name, validUntil: data.validUntil });
    else forgetPass(data.publicId);
  }, [data]);

  if (error && !data) return <><PublicTopbar /><ErrorView error={error} retry={reload} /></>;
  if (!data) return <><PublicTopbar /><PageLoading /></>;
  const today = istToday();
  const tone = data.status === "active" ? "violet" : data.status === "used" ? "teal" : "slate";

  const join = async (sessionId: number) => {
    setBusy(sessionId);
    try {
      const r = await api<{ publicId: string; token: number }>(`/api/p/${data.publicId}/use`, { body: { sessionId, checkinCode: checkin || undefined } });
      const s = data.sessions.find((x) => x.id === sessionId)!;
      saveToken({ publicId: r.publicId, token: r.token, clinic: data.clinic.name, clinicSlug: data.clinic.slug, doctor: s.substitute || data.doctor.name, date: s.date, savedAt: Date.now(), name: data.name });
      forgetPass(data.publicId);
      toast(`Token ${r.token} — showing reports`);
      navigate(`/t/${r.publicId}?new=1`);
    } catch (e) { toast((e as Error).message, { error: true }); reload(); } finally { setBusy(null); }
  };

  return (
    <div data-tone={tone}>
      <PublicTopbar />
      <main class="wrap stack mt-3" style={{ "--gap": "16px", maxWidth: 720 }}>
        <section class="token-hero rise">
          <div class="row between"><span class="label">Report pass</span>
            <span class="chip" style={{ background: "rgb(255 255 255 / .18)", color: "#fff" }}>
              <Icon name={data.status === "active" ? "ticket" : data.status === "used" ? "checkCircle" : "clock"} size={14} />
              {data.status === "active" ? "Valid" : data.status === "used" ? "Used" : "Expired"}
            </span>
          </div>
          <div class="display mt-2" style={{ fontSize: "clamp(1.9rem, 6vw, 2.6rem)", lineHeight: 1.1 }}>Come back with your reports</div>
          <div class="small mt-1" style={{ opacity: .9 }}>{data.name} · {data.doctor.name}{data.doctor.speciality ? `, ${data.doctor.speciality}` : ""} · {data.clinic.name}</div>
          <div class="glass mt-3" style={{ padding: "14px 16px" }}>
            {data.note && <div class="small"><b>Tests:</b> {data.note}</div>}
            <div class="row wrap-row mt-1" style={{ "--gap": "18px" }}>
              <div><div class="label">Valid until</div><div class="strong" style={{ fontSize: "1.1rem" }}>{longDate(data.validUntil)}</div></div>
              <div><div class="label">Your place</div><div class="strong" style={{ fontSize: "1.1rem" }}>after a few patients</div></div>
            </div>
            {data.leaveDaysAdded > 0 && <div class="tiny mt-1" style={{ opacity: .85 }}>{data.leaveDaysAdded} day{data.leaveDaysAdded > 1 ? "s" : ""} added because the doctor was not available.</div>}
          </div>
        </section>

        {data.status === "used" && data.usedVisit && (
          <a class="card card-pad row between" style={{ textDecoration: "none" }} href={`/t/${data.usedVisit.publicId}`}>
            <span><b>Already used</b> — token {data.usedVisit.token}</span><span class="row small strong">Open token <Icon name="arrowRight" size={16} /></span>
          </a>
        )}
        {data.status === "expired" && (
          <div class="card card-pad stack" style={{ "--gap": "10px" }}>
            <div class="strong">This pass has expired.</div>
            <p class="small muted">Please take a normal token. If the reports were delayed, the reception can still help you.</p>
            <a class="btn btn-primary" style={{ alignSelf: "flex-start" }} href={`/c/${data.clinic.slug}`}>Take a token <Icon name="arrowRight" size={16} /></a>
          </div>
        )}

        {data.status === "active" && (
          <>
            <div class="card-flat small row" style={{ padding: "12px 14px", "--gap": "10px", alignItems: "flex-start" }}>
              <Icon name="info" size={16} />
              <span>When your reports are ready, pick a sitting below{checkin ? " — you're at the clinic, so you'll be marked as arrived" : ""}. You'll be seen as a short “showing reports” visit after a few patients, not at the end of the line. One pass is for one return visit.</span>
            </div>
            <h2 class="display h3">I have my reports — choose a sitting</h2>
            {data.sessions.length === 0 && <div class="card card-pad empty">No open sittings of {data.doctor.name} before your pass ends. Please call the clinic{data.clinic.phone ? <> at <a href={`tel:${data.clinic.phone}`}>{data.clinic.phone}</a></> : ""}.</div>}
            <div class="stack" style={{ "--gap": "10px" }}>
              {data.sessions.map((s) => {
                const closed = s.rawStatus === "cancelled" || s.stopNew;
                return (
                  <div key={s.id} class="card card-pad row between wrap-row" style={{ padding: 16, "--gap": "12px" }}>
                    <div>
                      <div class="strong">{dayLabel(s.date, today)} · {clock(s.plannedStart)} – {clock(s.plannedEnd)}</div>
                      <div class="small muted">{s.substitute ? `${s.substitute} (in place of ${data.doctor.name}) · ` : ""}{s.waiting} waiting{s.newPatientWait && !closed ? ` · normal token wait ${newTokenWait(s)}` : ""}</div>
                    </div>
                    <div class="row" style={{ "--gap": "10px" }}>
                      <StatusChip status={s.status} />
                      <button class="btn btn-accent btn-sm" disabled={closed || busy !== null} onClick={() => join(s.id)}>
                        {busy === s.id ? <Spinner size={15} /> : <Icon name="ticket" size={15} />} {closed ? (s.rawStatus === "cancelled" ? "Not available" : "Closed") : "Join this sitting"}
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
        <div class="row wrap-row">
          {data.fromVisit && <a class="btn btn-ghost btn-sm" href={`/t/${data.fromVisit.publicId}`}><Icon name="ticket" size={15} /> Earlier visit (token {data.fromVisit.token})</a>}
          {data.clinic.phone && <a class="btn btn-ghost btn-sm" href={`tel:${data.clinic.phone}`}><Icon name="phone" size={15} /> Call clinic</a>}
        </div>
      </main>
      <Footer />
    </div>
  );
}
