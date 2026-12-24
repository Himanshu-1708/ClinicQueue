import { useEffect, useRef, useState } from "preact/hooks";
import { Icon } from "../../icons.tsx";
import { api, ApiError, clock, cx, deskAction, mins, syncClock, useApi, useLive, useTick } from "../../lib.ts";
import type { DeskRow, DeskView } from "../../types.ts";
import { ask, ErrorView, PageLoading, printPass, Spinner, StatusChip, toast } from "../../ui.tsx";
import { StaffShell, useMe } from "./common.tsx";

/** Doctor's cabin: who is with me, who is next, one big "Next patient" button. Reception keeps the full desk. */
export function Cabin({ sessionId }: { sessionId: number }) {
  return <StaffShell roles={["owner", "reception", "doctor", "platform_admin"]}>{() => <CabinInner sessionId={sessionId} />}</StaffShell>;
}

function CabinInner({ sessionId }: { sessionId: number }) {
  const { data, error, reload } = useApi<DeskView>(`/api/staff/desk/${sessionId}`);
  const { me } = useMe();
  useLive([`s:${sessionId}`], reload);
  const now = useTick(15000);
  const [busy, setBusy] = useState(false);
  const desk = localStorage.getItem("cq:desk") ?? "";
  const keys = useRef<Record<string, () => void>>({});
  useEffect(() => { if (data) syncClock(data.serverNow); }, [data]);
  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || document.querySelector(".backdrop")) return;
      const run = keys.current[e.key === " " ? "space" : e.key.toLowerCase()];
      if (run) { e.preventDefault(); run(); }
    };
    document.addEventListener("keydown", f);
    return () => document.removeEventListener("keydown", f);
  }, []);

  if (error && !data) return <ErrorView error={error} retry={reload} />;
  if (!data) return <PageLoading />;
  const s = data.session;
  const closed = ["ended", "cancelled"].includes(s.rawStatus);
  const mine = s.servers > 1 ? data.withDoctor.filter((v) => v.servedBy === desk) : data.withDoctor;
  const cur = mine[0];
  const next = data.queue.slice(0, 4);

  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    try {
      const r = await fn();
      if (r && typeof r === "object" && "queued" in r) toast("No internet — saved, it will be sent when the connection is back.");
      else if (ok) toast(ok);
      reload();
    } catch (e) { toast((e as ApiError).message, { error: true }); if ((e as ApiError).code === "stale") reload(); } finally { setBusy(false); }
  };
  const callNext = () => act(() => deskAction(`/api/staff/desk/${sessionId}/call`, { desk: s.servers > 1 ? desk : "" }, "Call next"));
  const visitDo = (v: DeskRow, action: string, extra: Record<string, unknown> = {}, ok?: string) =>
    act(() => deskAction(`/api/staff/visit/${v.id}`, { action, ...extra }, `${action} (token ${v.token})`), ok);
  const sessionDo = (action: string, extra: Record<string, unknown> = {}, ok?: string) =>
    act(() => deskAction(`/api/staff/desk/${sessionId}/session`, { action, ...extra }, `Doctor: ${action}`), ok);
  const givePass = async (v: DeskRow) => {
    const note = await ask({ title: `Come back with report — ${v.name}`, body: `They return within ${data.settings.report_pass_days} days and go in after ${data.settings.report_after} patients. This finishes the consultation.`, confirm: "Give report pass", input: { label: "Tests awaited (optional)", placeholder: "e.g. CBC, chest X-ray" } });
    if (note === null) return;
    await act(async () => {
      const r = await api<{ pass: { publicId: string; validUntil: number; name: string } }>(`/api/staff/visit/${v.id}`, { body: { action: "report_pass", note } });
      if (!v.phone) printPass({ clinic: me?.clinic?.name ?? "", doctor: s.doctor.name, name: r.pass.name, note, validUntil: r.pass.validUntil, publicId: r.pass.publicId });
    }, `Report pass given to ${v.name}`);
  };
  keys.current = closed ? {} : {
    space: () => { if (!busy) callNext(); },
    n: () => { if (!busy) callNext(); },
    r: () => { if (cur?.status === "called") visitDo(cur, "recall", {}, "Called again"); },
  };

  const seeing = cur ? Math.max(0, (now - (cur.startedAt ?? cur.calledAt ?? now)) / 60000) : 0;
  return (
    <div class="stack" style={{ "--gap": "16px", maxWidth: 880, margin: "0 auto" }}>
      <div class="row between wrap-row">
        <div>
          <a href={`/staff/desk/${sessionId}`} class="small muted row" style={{ textDecoration: "none", "--gap": "4px" }}><Icon name="list" size={14} /> Full reception desk</a>
          <h1 class="display h2">{s.substitute || s.doctor.name}</h1>
          <div class="small muted">{clock(s.plannedStart)} – {clock(s.plannedEnd)} · {data.counts.done} seen · {data.counts.waiting} waiting</div>
        </div>
        <StatusChip status={s.status} />
      </div>

      {closed ? <div class="info-box">{s.status.label}: {s.status.detail}.</div> : (
        <>
          <section class={cx("now-card rise", !cur && "tint")} style={!cur ? { background: "var(--paper)", color: "var(--ink)", border: "1px solid var(--line)", boxShadow: "var(--shadow)" } : { padding: 24 }}>
            {cur ? (
              <>
                <div class="row between">
                  <span class="label" style={{ color: "rgb(255 255 255 / .8)" }}>{cur.status === "called" ? "Called — coming in" : "With you"} · {mins(seeing)}</span>
                  {cur.reportPass && <span class="chip" style={{ background: "rgb(255 255 255 / .2)", color: "#fff" }}><Icon name="flask" size={13} /> Showing reports</span>}
                </div>
                <div class="row" style={{ "--gap": "18px", alignItems: "flex-end" }}>
                  <div class="token-big num">{cur.token}</div>
                  <div class="grow" style={{ paddingBottom: 12, minWidth: 0 }}>
                    <div class="display" style={{ fontSize: "1.8rem", lineHeight: 1.1 }}>{cur.name}</div>
                    <div style={{ opacity: .9 }}>{[cur.age ? `${cur.age} years` : "", cur.visitType, cur.priority === 2 ? "URGENT" : cur.priority === 1 ? cur.priorityNote || "priority" : "", cur.misses ? `missed ${cur.misses}×` : ""].filter(Boolean).join(" · ")}</div>
                    {cur.note && <div class="small mt-1" style={{ opacity: .9 }}>{cur.note}</div>}
                  </div>
                </div>
                <div class="row wrap-row mt-2" style={{ "--gap": "8px" }}>
                  {cur.status === "called" && <button class="btn btn-sm" style={{ background: "rgb(255 255 255 / .18)", color: "#fff" }} disabled={busy} onClick={() => visitDo(cur, "recall", {}, "Called again")}><Icon name="megaphone" size={15} /> Call again</button>}
                  <button class="btn btn-sm" style={{ background: "rgb(255 255 255 / .18)", color: "#fff" }} disabled={busy} onClick={() => givePass(cur)}><Icon name="calendar" size={15} /> Come back with report</button>
                  <button class="btn btn-sm" style={{ background: "rgb(255 255 255 / .18)", color: "#fff" }} disabled={busy} onClick={async () => {
                    const note = await ask({ title: `Send ${cur.name} for a test?`, body: "They keep the token and come back in right after they return.", confirm: "Send for test", input: { label: "What for", value: "Sent for a test" } });
                    if (note !== null) visitDo(cur, "park", { note }, "Sent for a test");
                  }}><Icon name="flask" size={15} /> Test now, back today</button>
                  <button class="btn btn-sm" style={{ background: "rgb(255 255 255 / .18)", color: "#fff" }} disabled={busy} onClick={() => visitDo(cur, "done", {}, "Done")}><Icon name="check" size={15} /> Done (no next)</button>
                </div>
              </>
            ) : (
              <div class="stack center" style={{ alignItems: "center", padding: "18px 0", "--gap": "6px" }}>
                <Icon name="stethoscope" size={30} />
                <div class="display h3">No patient with you</div>
                <div class="small muted">{data.queue.length ? `${data.queue.length} waiting — press Next patient.` : "Nobody is waiting right now."}</div>
              </div>
            )}
          </section>

          <button class="call-btn" style={{ padding: 24, fontSize: "1.35rem" }} disabled={busy || (!data.queue.length && !cur)} onClick={callNext}>
            {busy ? <Spinner size={22} /> : <Icon name="arrowRight" size={24} />}
            {data.queue.length ? <>Next patient<span style={{ opacity: .85, fontWeight: 600 }}> · token {data.queue[0].token}</span></> : cur ? "Finish — nobody waiting" : "Nobody waiting"}
            <span class="kbd-hint sm-hide">Space</span>
          </button>

          <div class="grid grid-2" style={{ alignItems: "start" }}>
            <div class="card card-pad stack" style={{ "--gap": "8px" }}>
              <div class="label">Next</div>
              {next.length === 0 && <div class="small muted">Nobody waiting.</div>}
              {next.map((v, i) => (
                <div key={v.id} class="row" style={{ "--gap": "12px", opacity: i === 0 ? 1 : .8 }}>
                  <span class="chip chip-soft num" data-tone={v.priority === 2 ? "red" : v.reportPass ? "violet" : "teal"} style={{ minWidth: 44, justifyContent: "center" }}>{v.token}</span>
                  <span class="grow small"><b>{v.name}</b> <span class="muted">· {[v.visitType, v.age ? `${v.age} y` : "", v.arrived ? "" : "not here yet"].filter(Boolean).join(" · ")}</span></span>
                </div>
              ))}
              {data.queue.length > next.length && <div class="tiny muted">+ {data.queue.length - next.length} more</div>}
            </div>
            <div class="card card-pad stack" style={{ "--gap": "10px" }}>
              <div class="label">Me</div>
              {s.rawStatus === "running" && (
                <div class="row wrap-row" style={{ "--gap": "8px" }}>
                  {[10, 15, 30].map((m) => <button key={m} class="btn btn-soft btn-sm" data-tone="amber" disabled={busy} onClick={() => sessionDo("break", { minutes: m }, `Break ${m} min — patients told`)}><Icon name="coffee" size={14} /> Break {m} min</button>)}
                  <button class="btn btn-soft btn-sm" data-tone="red" disabled={busy} onClick={async () => {
                    const note = await ask({ title: "Called away?", body: "Patients are told the queue is paused.", confirm: "Tell patients", danger: true, input: { label: "Reason", value: "Called away for an emergency" } });
                    if (note !== null) sessionDo("away", { note }, "Patients told");
                  }}><Icon name="siren" size={14} /> Emergency — away</button>
                </div>
              )}
              {(s.rawStatus === "break" || s.rawStatus === "away") && <button class="btn btn-teal" disabled={busy} onClick={() => sessionDo("resume", {}, "Patients told: doctor is back")}><Icon name="play" size={15} /> I'm back</button>}
              {s.rawStatus === "scheduled" && <button class="btn btn-teal" disabled={busy} onClick={() => sessionDo("arrive", {}, "Patients told: doctor has arrived")}><Icon name="stethoscope" size={15} /> I've arrived</button>}
              <div class="tiny muted">Patients see these on their phones and on the TV.</div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
