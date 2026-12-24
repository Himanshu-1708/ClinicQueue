import { useEffect, useRef, useState } from "preact/hooks";
import { Icon } from "../../icons.tsx";
import {
  api, ApiError, clock, cx, dayLabel, deskAction, istToday, mins, newTokenWait, nowMs, onOutbox, outbox, syncClock, useApi, useLive, useTick,
  flushOutbox, type OutboxItem,
} from "../../lib.ts";
import type { DeskRow, DeskView, SessionCard } from "../../types.ts";
import { ask, ErrorView, Field, PageLoading, printPass, printSlip, Seg, Sheet, Spinner, StatusChip, toast, useFlip } from "../../ui.tsx";
import { StaffShell, useMe } from "./common.tsx";

export function Desk({ sessionId }: { sessionId: number }) {
  return <StaffShell roles={["owner", "reception", "doctor", "platform_admin"]} wide>{() => <DeskInner sessionId={sessionId} />}</StaffShell>;
}

function DeskInner({ sessionId }: { sessionId: number }) {
  const { data, error, reload } = useApi<DeskView>(`/api/staff/desk/${sessionId}`);
  const { me } = useMe();
  useLive([`s:${sessionId}`], reload);
  const now = useTick(5000);
  const [desk, setDesk] = useState(() => localStorage.getItem("cq:desk") ?? "");
  const [busy, setBusy] = useState(false);
  const [walkin, setWalkin] = useState(false);
  const [late, setLate] = useState(false);
  const [moveRow, setMoveRow] = useState<DeskRow | null>(null);
  const [transferRow, setTransferRow] = useState<DeskRow | null>(null);
  const [showDone, setShowDone] = useState(false);
  const [passSheet, setPassSheet] = useState(false);
  const [help, setHelp] = useState(false);
  const [pending, setPending] = useState<OutboxItem[]>(outbox());
  const queueRef = useRef<HTMLDivElement>(null);
  useFlip(queueRef, [data?.session.version]);
  useEffect(() => { if (data) syncClock(data.serverNow); }, [data]);
  // actions saved while offline: show them, and say when each one was sent (or couldn't be done)
  useEffect(() => onOutbox((items, ev) => {
    setPending(items);
    if (!ev) return;
    if (ev.ok) toast(`Sent: ${ev.label}`);
    else toast(`Couldn't do “${ev.label}”: ${ev.message}`, { error: true, ms: 9000 });
    reload();
  }), []);
  // keyboard shortcuts for a reception PC (ignored while typing or when a dialog is open)
  const keys = useRef<Record<string, () => void>>({});
  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.ctrlKey || e.metaKey || e.altKey || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable || document.querySelector(".backdrop")) return;
      const k = e.key === " " ? "space" : e.key.toLowerCase();
      const run = keys.current[k];
      if (run) { e.preventDefault(); run(); }
    };
    document.addEventListener("keydown", f);
    return () => document.removeEventListener("keydown", f);
  }, []);

  if (error && !data) return <ErrorView error={error} retry={reload} />;
  if (!data) return <PageLoading />;
  const s = data.session;
  const closed = ["ended", "cancelled"].includes(s.rawStatus);
  const clinicName = me?.clinic?.name ?? "";

  const QUEUED = "No internet — saved on this device. It will be sent by itself when the connection is back.";
  const isQueued = (r: unknown) => !!r && typeof r === "object" && (r as { queued?: boolean }).queued === true;
  /** Run a queue action; on "someone else changed it" refresh and explain; offline → kept in the outbox. */
  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    try {
      const r = await fn();
      if (isQueued(r)) { toast(QUEUED); return; }
      if (ok) toast(ok, { action: { label: "Undo", run: () => undo() } });
      reload();
    } catch (e) {
      const err = e as ApiError;
      toast(err.message, { error: true });
      if (err.code === "stale") reload();
    } finally { setBusy(false); }
  };
  // undo is never saved for later: undoing something minutes afterwards could undo the wrong thing
  const undo = () => act(() => api(`/api/staff/desk/${sessionId}/undo`, { body: {} }), undefined).then(() => toast("Undone"));
  const sessionDo = (action: string, extra: Record<string, unknown> = {}, ok?: string) =>
    act(() => deskAction(`/api/staff/desk/${sessionId}/session`, { action, expect: s.version, ...extra }, ok ?? `Doctor: ${action.replace("_", " ")}`), ok);
  const visitDo = (r: DeskRow, action: string, extra: Record<string, unknown> = {}, ok?: string) =>
    act(() => deskAction(`/api/staff/visit/${r.id}`, { action, expect: s.version, ...extra }, `${ok ?? action.replace("_", " ")} (token ${r.token})`), ok);
  const callNext = () => act(async () => {
    const r = await deskAction<{ called: { token: number; name: string } | null }>(`/api/staff/desk/${sessionId}/call`, { expect: s.version, desk: s.servers > 1 ? desk : "" }, "Call next");
    if (isQueued(r)) return r;
    const c = (r as { called: { token: number; name: string } | null }).called;
    if (c) toast(`Calling token ${c.token} — ${c.name}`, { action: { label: "Undo", run: () => undo() } });
    else toast("No one is waiting");
    return null;
  });

  /** "Come back with report": finishes the consultation and gives a return pass (P-REPORTPASS). */
  const givePass = async (v: DeskRow) => {
    const note = await ask({ title: `Report pass for ${v.name}`, body: `They can come back to ${s.doctor.name} with the reports within ${data.settings.report_pass_days} days and go in after ${data.settings.report_after} patients.${v.status !== "done" ? " This also finishes the current consultation." : ""}`, confirm: "Give report pass", input: { label: "Tests / reports awaited (optional)", placeholder: "e.g. CBC, chest X-ray" } });
    if (note === null) return;
    await act(async () => {
      const r = await api<{ pass: { publicId: string; validUntil: number; name: string } }>(`/api/staff/visit/${v.id}`, { body: { action: "report_pass", note } });
      toast(`Report pass given to ${v.name}`, { action: { label: "Print pass", run: () => printPass({ clinic: clinicName, doctor: s.doctor.name, name: r.pass.name, note, validUntil: r.pass.validUntil, publicId: r.pass.publicId }) } });
      if (!v.phone) printPass({ clinic: clinicName, doctor: s.doctor.name, name: r.pass.name, note, validUntil: r.pass.validUntil, publicId: r.pass.publicId });
    });
  };
  const mine = s.servers > 1 ? data.withDoctor.filter((v) => v.servedBy === desk) : data.withDoctor;
  const nextUp = data.queue[0];
  const current = mine[0];
  keys.current = closed ? { "?": () => setHelp(true) } : {
    space: () => { if (!busy && (data.queue.length || mine.length)) callNext(); },
    n: () => { if (!busy && (data.queue.length || mine.length)) callNext(); },
    r: () => { if (current?.status === "called") visitDo(current, "recall", {}, "Called again"); },
    d: () => { if (current) visitDo(current, "done", {}, `Token ${current.token} done`); },
    x: () => { if (current?.status === "called") visitDo(current, "skip", {}, `Token ${current.token} moved back`); },
    u: () => { if (data.undo) undo(); },
    w: () => setWalkin(true),
    p: () => setPassSheet(true),
    "?": () => setHelp(true),
  };

  return (
    <div class="stack desk-page" style={{ "--gap": "16px" }}>
      {/* ------------------------------------------------ header + doctor status */}
      <div class="row between wrap-row" style={{ alignItems: "flex-start" }}>
        <div>
          <a href="/staff" class="small muted row" style={{ textDecoration: "none", "--gap": "4px" }}><Icon name="chevronLeft" size={14} /> All sittings</a>
          <h1 class="display h2">{s.substitute || s.doctor.name}</h1>
          <div class="small muted">{dayLabel(s.date, istToday())} · {clock(s.plannedStart)} – {clock(s.plannedEnd)}{s.label ? ` · ${s.label}` : ""}{s.substitute ? ` · in place of ${s.doctor.name}` : ""}</div>
        </div>
        <div class="stack" style={{ alignItems: "flex-end", "--gap": "8px" }}>
          <StatusChip status={s.status} />
          <span class="tiny muted">{s.status.detail}</span>
          <div class="row" style={{ "--gap": "6px" }}>
            <a class="btn btn-ghost btn-xs" href={`/staff/cabin/${sessionId}`}><Icon name="stethoscope" size={13} /> Doctor's screen</a>
            <button class="btn btn-ghost btn-xs sm-hide" onClick={() => setHelp(true)} title="Keyboard shortcuts"><span class="kbd">?</span> Shortcuts</button>
          </div>
        </div>
      </div>

      {pending.length > 0 && (
        <div class="card card-pad stack" data-tone="amber" style={{ padding: 14, "--gap": "6px", background: "var(--amber-soft)", borderColor: "transparent" }}>
          <div class="row between wrap-row">
            <span class="strong row" style={{ "--gap": "8px", color: "var(--amber-strong)" }}><Icon name="wifiOff" size={16} /> {pending.length} action{pending.length > 1 ? "s" : ""} waiting for the internet</span>
            <button class="btn btn-ghost btn-xs" onClick={() => flushOutbox()}><Icon name="refresh" size={13} /> Try now</button>
          </div>
          <div class="small">{pending.map((p) => p.label).join(" → ")}</div>
          <div class="tiny muted">They are saved on this device and will be sent in this order as soon as the connection is back. Meanwhile call patients by token number from the waiting list.</div>
        </div>
      )}

      {!closed && (
        <div class="card card-pad status-bar" style={{ padding: 14 }}>
          <span class="label" style={{ marginRight: 4 }}>Doctor</span>
          {s.rawStatus === "scheduled" && <>
            <button class="btn btn-teal btn-sm" disabled={busy} onClick={() => sessionDo("arrive", {}, "Patients told: doctor has arrived")}><Icon name="stethoscope" size={15} /> Doctor arrived</button>
            <button class="btn btn-soft btn-sm" data-tone="amber" disabled={busy} onClick={() => setLate(true)}><Icon name="clock" size={15} /> Running late</button>
          </>}
          {s.rawStatus === "running" && <>
            <BreakButton busy={busy} onPick={(m) => sessionDo("break", { minutes: m }, `Break for ${m} min — patients told`)} />
            <button class="btn btn-soft btn-sm" data-tone="red" disabled={busy} onClick={async () => {
              const note = await ask({ title: "Doctor called away?", body: "Patients will be told the queue is paused and that the return time isn't known yet.", confirm: "Tell patients", danger: true, input: { label: "Reason shown to patients", value: "Called away for an emergency" } });
              if (note !== null) sessionDo("away", { note }, "Patients told: doctor called away");
            }}><Icon name="siren" size={15} /> Emergency — away</button>
          </>}
          {(s.rawStatus === "break" || s.rawStatus === "away") && (
            <button class="btn btn-teal btn-sm" disabled={busy} onClick={() => sessionDo("resume", {}, "Patients told: doctor is back")}><Icon name="play" size={15} /> Doctor is back</button>
          )}
          <span class="grow" />
          {s.stopNew ? (
            <button class="btn btn-ghost btn-sm" disabled={busy} onClick={() => sessionDo("allow_new", {}, "Tokens open again")}>Open tokens again</button>
          ) : (
            <button class="btn btn-ghost btn-sm" disabled={busy} onClick={async () => {
              const ok = await ask({ title: "Stop new tokens?", body: "Patients already in the queue will still be seen. Nobody can take a new token for this sitting.", confirm: "Stop new tokens" });
              if (ok !== null) sessionDo("stop_new", {}, "No new tokens for this sitting");
            }}><Icon name="lock" size={15} /> Stop new tokens</button>
          )}
          <MoreMenu items={[
            { icon: "users", label: `Doctors on this queue: ${s.servers}`, run: async () => {
              const v = await ask({ title: "Doctors sharing this queue", body: "If two doctors see patients from one line, set 2. Each desk then calls its own patients.", confirm: "Save", input: { label: "Number of doctors (1–6)", value: String(s.servers) } });
              if (v !== null) sessionDo("servers", { value: Number(v) });
            } },
            { icon: "ticket", label: `Token limit: ${s.tokenLimit ?? "none"}`, run: async () => {
              const v = await ask({ title: "Token limit for this sitting", body: "Leave empty for no limit. Patients see when tokens are full before they travel.", confirm: "Save", input: { label: "Maximum tokens", value: s.tokenLimit ? String(s.tokenLimit) : "" } });
              if (v !== null) sessionDo("limit", { value: v === "" ? null : Number(v) }, "Limit saved");
            } },
            "-",
            { icon: "stop", label: "End this sitting", run: async () => {
              const left = data.queue.length + data.parked.length;
              const choice = await ask({ title: "End this sitting?", body: left ? `${left} patient${left > 1 ? "s are" : " is"} still waiting. Type "carry" to move them to the doctor's next sitting at the front, or "cancel" to cancel their tokens. Everyone is told.` : "Nobody is waiting.", confirm: "End sitting", danger: true, input: left ? { label: 'Type "carry" or "cancel"', value: "carry", required: true } : undefined });
              if (choice === null) return;
              const leftover = choice.toLowerCase().startsWith("can") ? "cancel" : "carry";
              act(async () => { const r = await api<{ carried: number; cancelled: number }>(`/api/staff/desk/${sessionId}/session`, { body: { action: "end", leftover, expect: s.version } }); toast(`Sitting ended · ${r.carried} moved, ${r.cancelled} cancelled`); });
            } },
            { icon: "x", label: "Cancel this sitting (doctor not coming)", danger: true, run: async () => {
              const note = await ask({ title: "Cancel the whole sitting?", body: "Every token holder is told not to come. Their tokens move to the next sitting with priority.", confirm: "Cancel sitting & tell patients", danger: true, input: { label: "Reason shown to patients", value: "Doctor is not available today", required: true } });
              if (note !== null) act(() => api(`/api/staff/desk/${sessionId}/session`, { body: { action: "cancel", note, carry: true, expect: s.version } }), "Sitting cancelled — patients told");
            } },
          ]} />
        </div>
      )}
      {closed && <div class="info-box">{s.status.label}: {s.status.detail}.</div>}

      <div class="desk-grid">
        {/* ------------------------------------------------ left: now + queue */}
        <div class="stack" style={{ "--gap": "14px" }}>
          {s.servers > 1 && (
            <div class="card-flat row wrap-row" style={{ padding: "10px 14px" }}>
              <span class="small strong">This desk:</span>
              <input class="input" style={{ maxWidth: 200, padding: ".45rem .7rem" }} placeholder="e.g. Room 1" value={desk} onInput={(e) => { const v = (e.target as HTMLInputElement).value; setDesk(v); localStorage.setItem("cq:desk", v); }} />
              <span class="tiny muted">Each doctor's desk calls its own next patient.</span>
            </div>
          )}

          {mine.map((v) => (
            <div key={v.id} class="now-card rise">
              <div class="row between">
                <span class="label" style={{ color: "rgb(255 255 255 / .8)" }}>{v.status === "called" ? `Called ${v.callCount > 1 ? `${v.callCount}× ` : ""}· ${clock(v.calledAt)}` : "With the doctor"}{v.servedBy ? ` · ${v.servedBy}` : ""}</span>
                <span class="chip" style={{ background: "rgb(255 255 255 / .16)", color: "#fff" }}>{v.status === "called" ? <CalledTimer since={v.calledAt!} now={now} grace={data.settings.grace_minutes} /> : mins(((now - (v.startedAt ?? v.calledAt ?? now)) / 60000))}</span>
              </div>
              <div class="row" style={{ "--gap": "16px", alignItems: "flex-end" }}>
                <div class="token-big num">{v.token}</div>
                <div class="grow" style={{ paddingBottom: 10 }}>
                  <div class="strong" style={{ fontSize: "1.15rem" }}>{v.name}</div>
                  <div class="small" style={{ opacity: .85 }}>{[v.visitType, v.age ? `${v.age} y` : "", v.phone ? `•••${v.phone.slice(-4)}` : "", !v.arrived ? "not checked in" : ""].filter(Boolean).join(" · ")}</div>
                </div>
              </div>
              <div class="row wrap-row mt-2" style={{ "--gap": "8px" }}>
                {v.status === "called" && <button class="btn btn-sm" style={{ background: "#fff", color: "var(--teal-strong)" }} disabled={busy} onClick={() => visitDo(v, "start")}><Icon name="door" size={15} /> Came in</button>}
                <button class="btn btn-sm" style={{ background: "rgb(255 255 255 / .16)", color: "#fff" }} disabled={busy} onClick={() => visitDo(v, "done", {}, `Token ${v.token} done`)}><Icon name="check" size={15} /> Done</button>
                {v.status === "called" && <button class="btn btn-sm" style={{ background: "rgb(255 255 255 / .16)", color: "#fff" }} disabled={busy} onClick={() => visitDo(v, "recall", {}, "Called again")}><Icon name="megaphone" size={15} /> Call again</button>}
                {v.status === "called" && <button class="btn btn-sm" style={{ background: "rgb(255 255 255 / .16)", color: "#fff" }} disabled={busy} onClick={() => visitDo(v, "skip", {}, `Token ${v.token} moved back ${data.settings.move_back_places} places`)}><Icon name="arrowDown" size={15} /> Not here</button>}
                <button class="btn btn-sm" style={{ background: "rgb(255 255 255 / .16)", color: "#fff" }} disabled={busy} onClick={async () => {
                  const note = await ask({ title: `Send token ${v.token} for a test?`, body: "They keep the token and go in again right after they return.", confirm: "Send for test", input: { label: "What for (shown to patient)", value: "Sent for a test" } });
                  if (note !== null) visitDo(v, "park", { note }, "Patient sent for a test");
                }}><Icon name="flask" size={15} /> Sent for test</button>
                <button class="btn btn-sm" style={{ background: "rgb(255 255 255 / .16)", color: "#fff" }} disabled={busy} onClick={() => setTransferRow(v)}><Icon name="arrowRight" size={15} /> Other doctor</button>
                <button class="btn btn-sm" style={{ background: "rgb(255 255 255 / .16)", color: "#fff" }} disabled={busy} onClick={() => givePass(v)}><Icon name="calendar" size={15} /> Come back with report</button>
              </div>
            </div>
          ))}

          {!closed && (
            <button class="call-btn desk-call-inline" disabled={busy || (data.queue.length === 0 && mine.length === 0)} onClick={callNext}>
              {busy ? <Spinner size={20} /> : <Icon name="megaphone" size={22} />}
              {data.queue.length === 0 ? (mine.length ? "Finish — nobody waiting" : "Nobody waiting") : <>Call next{nextUp ? <span style={{ opacity: .85, fontWeight: 600 }}> · token {nextUp.token}{nextUp.arrived ? "" : " (not checked in)"}</span> : null}</>}
              <span class="kbd-hint sm-hide">Space</span>
            </button>
          )}

          <div class="row between">
            <h2 class="display h3">Waiting <span class="muted num">({data.queue.length})</span></h2>
            {data.counts.notArrived > 0 && <span class="chip chip-ghost">{data.counts.notArrived} not checked in yet</span>}
          </div>
          {data.queue.length === 0 && <div class="card-flat empty">The queue is empty. Add a walk-in, or patients can take tokens online.</div>}
          <div class="stack" style={{ "--gap": "8px" }} ref={queueRef}>
            {data.queue.map((v, i) => (
              <QueueRow key={v.id} v={v} i={i} busy={busy} onAction={(a, extra, ok) => visitDo(v, a, extra, ok)} onMove={() => setMoveRow(v)} onTransfer={() => setTransferRow(v)} />
            ))}
          </div>

          {data.parked.length > 0 && (
            <>
              <h2 class="display h3 mt-2">Away for a test <span class="muted num">({data.parked.length})</span></h2>
              {data.parked.map((v) => (
                <div key={v.id} class="qrow away" data-tone="violet">
                  <div class="tok" style={{ background: "var(--violet-soft)", color: "#4e3db0" }}>{v.token}</div>
                  <div><div class="strong">{v.name}</div><div class="small muted">{v.parkNote} · since {clock(v.parkedAt)}</div></div>
                  <div class="row">
                    <button class="btn btn-teal btn-sm" disabled={busy} onClick={() => visitDo(v, "return", {}, `Token ${v.token} back in line`)}><Icon name="arrowUp" size={15} /> Back</button>
                    <button class="btn btn-ghost btn-sm" disabled={busy} onClick={() => visitDo(v, "no_show", {}, "Marked as not present")}>Left</button>
                  </div>
                </div>
              ))}
            </>
          )}

          <button class="btn btn-ghost btn-sm mt-2" style={{ alignSelf: "flex-start" }} onClick={() => setShowDone(!showDone)}>
            <Icon name={showDone ? "chevronDown" : "chevronRight"} size={15} /> Finished ({data.finished.length})
          </button>
          {showDone && data.finished.map((v) => (
            <div key={v.id} class="qrow" style={{ opacity: .85 }}>
              <div class="tok" style={{ background: "rgb(14 42 44 / .06)", color: "var(--muted)" }}>{v.token}</div>
              <div><div class="strong small">{v.name}</div><div class="tiny muted">{({ done: "Seen", no_show: "Not present", cancelled: "Cancelled", moved: v.endReason === "transferred" ? "Sent to another doctor" : "Moved to next sitting" } as Record<string, string>)[v.status] ?? v.status}{v.endedAt ? ` · ${clock(v.endedAt)}` : ""}{v.startedAt && v.endedAt && v.status === "done" ? ` · ${mins((v.endedAt - v.startedAt) / 60000)}` : ""}</div></div>
              {v.status === "done" && (
                <div class="row" style={{ "--gap": "6px" }}>
                  {v.passGiven ? <span class="chip chip-soft" data-tone="violet">Report pass given</span>
                    : <button class="btn btn-ghost btn-xs" disabled={busy} onClick={() => givePass(v)}><Icon name="calendar" size={13} /> Report pass</button>}
                  {!closed && <button class="btn btn-ghost btn-xs" disabled={busy} onClick={() => visitDo(v, "revisit", {}, "Back in the queue")}><Icon name="undo" size={13} /> Came back</button>}
                </div>
              )}
            </div>
          ))}
        </div>

        {/* ------------------------------------------------ right: add + summary */}
        <aside class="stack" style={{ "--gap": "14px", position: "sticky", top: 80 }}>
          {!closed && <button class="btn btn-primary btn-lg btn-block" onClick={() => setWalkin(true)}><Icon name="plus" size={18} /> Add walk-in patient</button>}
          {!closed && <button class="btn btn-ghost btn-block" data-tone="violet" onClick={() => setPassSheet(true)}><Icon name="flask" size={16} /> Patient with report pass</button>}
          {data.undo && (
            <button class="btn btn-ghost btn-block" disabled={busy} onClick={undo}><Icon name="undo" size={16} /> Undo last action <span class="tiny muted">({data.undo.action.replace(/^(visit|session)\./, "").replace("_", " ")})</span></button>
          )}
          <div class="card card-pad stack" style={{ "--gap": "10px", padding: 18 }}>
            <div class="label">This sitting</div>
            <div class="grid grid-2" style={{ "--gap": "8px" }}>
              <div class="stat"><div class="label">Waiting</div><div class="v">{data.counts.waiting}</div></div>
              <div class="stat"><div class="label">Seen</div><div class="v">{data.counts.done}</div></div>
              <div class="stat"><div class="label">Not present</div><div class="v">{data.counts.noShow}</div></div>
              <div class="stat"><div class="label">Cancelled</div><div class="v">{data.counts.cancelled}</div></div>
            </div>
            <div class="small muted">New token now waits about <b style={{ color: "var(--ink)" }}>{newTokenWait(s)}</b>{s.booking.tokensLeft !== null ? ` · ${s.booking.tokensLeft} tokens left` : ""}.</div>
            {!s.booking.open && <div class="tiny" style={{ color: "var(--amber-strong)" }}>Online tokens: {s.booking.reason}</div>}
          </div>
          {s.notices.length > 0 && (
            <div class="card card-pad stack" style={{ "--gap": "6px", padding: 18 }}>
              <div class="label">Shown to patients</div>
              {s.notices.map((n, i) => <div key={i} class="small">{n.text} <span class="muted">· {clock(n.at)}</span></div>)}
            </div>
          )}
          <div class="card-flat small muted" style={{ padding: 14 }}>
            <b style={{ color: "var(--ink)" }}>Rules:</b> not here when called → back {data.settings.move_back_places} places after {data.settings.grace_minutes} min; {data.settings.max_misses} misses → closed.
            {data.settings.quick_every > 0 ? ` One quick visit after every ${data.settings.quick_every} patients.` : ""}
          </div>
        </aside>
      </div>

      {/* phones: the two most used buttons stay at the bottom of the screen */}
      {!closed && (
        <div class="desk-mobilebar">
          <button class="btn btn-primary" onClick={() => setWalkin(true)} aria-label="Add walk-in"><Icon name="plus" size={18} /></button>
          <button class="call-btn" style={{ padding: 14 }} disabled={busy || (data.queue.length === 0 && mine.length === 0)} onClick={callNext}>
            {busy ? <Spinner size={18} /> : <Icon name="megaphone" size={20} />}
            {data.queue.length === 0 ? (mine.length ? "Finish" : "Nobody waiting") : <>Call next{nextUp ? <span style={{ opacity: .85, fontWeight: 600 }}> · {nextUp.token}</span> : null}</>}
          </button>
        </div>
      )}
      {help && (
        <Sheet title="Keyboard shortcuts" onClose={() => setHelp(false)} icon="grip">
          <table class="table">
            <tbody>
              {[["Space or N", "Call next patient"], ["R", "Call the current patient again"], ["D", "Current patient done"], ["X", "Current patient not here (moves back)"],
                ["U", "Undo last action (within 2 min)"], ["W", "Add walk-in patient"], ["P", "Patient with report pass"], ["?", "This list"]].map(([k, d]) => (
                <tr key={k}><td style={{ width: 120 }}><span class="kbd">{k}</span></td><td>{d}</td></tr>
              ))}
            </tbody>
          </table>
          <p class="tiny muted mt-2">Shortcuts don't work while typing in a box or when a window like this one is open.</p>
        </Sheet>
      )}
      {passSheet && <PassSheet sessionId={sessionId} doctorId={s.doctor.id} doctorName={s.doctor.name} onClose={() => setPassSheet(false)} onAdded={() => { setPassSheet(false); reload(); }} />}
      {walkin && <WalkinSheet sessionId={sessionId} session={s} clinicName={clinicName} onClose={() => setWalkin(false)} onAdded={() => { reload(); }} />}
      {late && <LateSheet session={s} onClose={() => setLate(false)} onSave={(extra) => { setLate(false); sessionDo("late", extra, "Patients told: doctor running late"); }} />}
      {moveRow && <MoveSheet row={moveRow} max={data.queue.length - 1} onClose={() => setMoveRow(null)} onSave={(position, note) => { setMoveRow(null); visitDo(moveRow, "move", { position, note }, `Token ${moveRow.token} moved`); }} />}
      {transferRow && <TransferSheet row={transferRow} fromSession={sessionId} onClose={() => setTransferRow(null)} onSave={(toSession, keepPlace, note) => { const r = transferRow; setTransferRow(null); act(() => deskAction(`/api/staff/visit/${r.id}`, { action: "transfer", toSession, keepPlace, note, expect: s.version }, `Send token ${r.token} to another doctor`), `Token ${r.token} sent to the other doctor`); }} />}
    </div>
  );
}

function CalledTimer({ since, now, grace }: { since: number; now: number; grace: number }) {
  const m = Math.max(0, Math.floor((now - since) / 60000));
  return <span>{m < 1 ? "just now" : `${m} min`}{m >= grace ? " · grace over" : ""}</span>;
}

function QueueRow({ v, i, busy, onAction, onMove, onTransfer }: {
  v: DeskRow; i: number; busy: boolean;
  onAction: (a: string, extra?: Record<string, unknown>, ok?: string) => void; onMove: () => void; onTransfer: () => void;
}) {
  const e = v.estimate;
  return (
    <div data-flip={v.id} class={cx("qrow slide-in", v.priority === 2 && "urgent", v.priority === 1 && "prio")} style={{ animationDelay: `${Math.min(i, 10) * 0.02}s` }}>
      <div class="tok">{v.token}</div>
      <div style={{ minWidth: 0 }}>
        <div class="row wrap-row" style={{ "--gap": "6px" }}>
          <span class="strong" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{v.name}</span>
          {v.priority === 2 && <span class="chip chip-soft" data-tone="red">Urgent</span>}
          {v.priority === 1 && <span class="chip chip-soft" data-tone="violet">{v.priorityNote || "Priority"}</span>}
          {v.quick && <span class="chip chip-ghost">Quick</span>}
          {v.misses > 0 && <span class="chip chip-soft" data-tone="amber">Missed {v.misses}×</span>}
          {v.carried && <span class="chip chip-ghost">From earlier sitting</span>}
          {v.reportPass && <span class="chip chip-soft" data-tone="violet"><Icon name="flask" size={12} /> Report pass</span>}
        </div>
        <div class="tiny muted">
          {[v.visitType, v.age ? `${v.age} y` : "", v.source === "online" ? "online" : v.source === "qr" ? "QR" : "walk-in",
            v.arrived ? "" : "not checked in", v.slotAt ? `slot ${clock(v.slotAt)}` : "",
            e && e.minutes !== null ? `≈ ${clock(e.callAt)}` : ""].filter(Boolean).join(" · ")}
        </div>
      </div>
      <div class="row" style={{ "--gap": "6px" }}>
        {!v.arrived && <button class="btn btn-soft btn-xs sm-hide" disabled={busy} onClick={() => onAction("checkin", {}, `Token ${v.token} checked in`)}><Icon name="check" size={13} /> Arrived</button>}
        <MoreMenu items={[
          ...(!v.arrived ? [{ icon: "checkCircle", label: "Patient has arrived", run: () => onAction("checkin", {}, `Token ${v.token} checked in`) }] : []),
          { icon: "list", label: "Move in the queue…", run: onMove },
          ...(v.priority !== 2 ? [{ icon: "siren", label: "Mark urgent (goes first)", run: () => onAction("priority", { priority: 2, note: "Urgent" }, "Marked urgent") }] : []),
          ...(v.priority !== 1 ? [{ icon: "heart", label: "Priority (elderly, pregnant…)", run: async () => { const n = await ask({ title: "Give priority", confirm: "Give priority", input: { label: "Reason (shown to staff)", value: "Elderly" } }); if (n !== null) onAction("priority", { priority: 1, note: n }, "Priority given"); } }] : []),
          ...(v.priority !== 0 ? [{ icon: "user", label: "Remove priority", run: () => onAction("priority", { priority: 0 }, "Priority removed") }] : []),
          { icon: "arrowRight", label: "Send to another doctor…", run: onTransfer },
          { icon: "flask", label: "Away for a test", run: () => onAction("park", { note: "Away for a test" }, "Marked away") },
          "-",
          { icon: "alert", label: "Not present (no-show)", danger: true, run: async () => { if ((await ask({ title: `Close token ${v.token}?`, body: "Mark as not present. The patient is told.", confirm: "Mark not present", danger: true })) !== null) onAction("no_show", {}, "Marked not present"); } },
          { icon: "x", label: "Cancel token", danger: true, run: async () => { const n = await ask({ title: `Cancel token ${v.token}?`, body: "The patient is told their token was cancelled.", confirm: "Cancel token", danger: true, input: { label: "Reason (optional, shown to patient)" } }); if (n !== null) onAction("cancel", { note: n }, "Token cancelled"); } },
        ]} />
      </div>
    </div>
  );
}

type MenuItem = { icon: string; label: string; run: () => void; danger?: boolean } | "-";
function MoreMenu({ items }: { items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const f = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("click", f);
    return () => document.removeEventListener("click", f);
  }, [open]);
  return (
    <div ref={ref} style={{ position: "relative" }}>
      <button class="icon-btn" aria-label="More actions" onClick={() => setOpen(!open)}><Icon name="more" size={18} /></button>
      {open && (
        <div class="menu">
          {items.map((it, i) => it === "-" ? <hr key={i} /> : (
            <button key={i} class={cx(it.danger && "danger")} onClick={() => { setOpen(false); it.run(); }}><Icon name={it.icon} size={16} /> {it.label}</button>
          ))}
        </div>
      )}
    </div>
  );
}

function BreakButton({ busy, onPick }: { busy: boolean; onPick: (m: number) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div style={{ position: "relative" }}>
      <button class="btn btn-soft btn-sm" data-tone="amber" disabled={busy} onClick={() => setOpen(!open)}><Icon name="coffee" size={15} /> Break</button>
      {open && (
        <div class="menu" style={{ left: 0, right: "auto", minWidth: 160 }}>
          {[5, 10, 15, 20, 30, 45, 60].map((m) => <button key={m} onClick={() => { setOpen(false); onPick(m); }}>{mins(m)}</button>)}
        </div>
      )}
    </div>
  );
}

function WalkinSheet({ sessionId, session, clinicName, onClose, onAdded }: { sessionId: number; session: SessionCard; clinicName: string; onClose: () => void; onAdded: () => void }) {
  const [types, setTypes] = useState<{ id: number; name: string }[]>([]);
  useEffect(() => {
    api<{ clinic?: { slug: string } }>("/api/auth/me").then((m) => m.clinic && api<{ visitTypes: { id: number; name: string }[] }>(`/api/c/${m.clinic.slug}`).then((c) => { setTypes(c.visitTypes); setTypeId(c.visitTypes[0]?.id ?? null); })).catch(() => {});
  }, []);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [age, setAge] = useState("");
  const [typeId, setTypeId] = useState<number | null>(null);
  const [priority, setPriority] = useState(0);
  const [prioNote, setPrioNote] = useState("");
  const [slot, setSlot] = useState<number | null>(null);
  const [print, setPrint] = useState(() => localStorage.getItem("cq:print") === "1");
  const [err, setErr] = useState<ApiError | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (force = false) => {
    setBusy(true); setErr(null);
    try {
      const res = await deskAction<{ token: number; publicId: string }>(`/api/staff/desk/${sessionId}/walkin`, { name, phone, age, visitTypeId: typeId, priority, priorityNote: prioNote, slotAt: slot, force }, `Add walk-in ${name}`);
      if ("queued" in res) {
        // offline: the token number is only known once it is sent — write the name on paper for now
        toast(`No internet — ${name} is saved and will be added when the connection is back. Note the name on paper meanwhile.`, { ms: 8000 });
        setName(""); setPhone(""); setAge(""); setPriority(0); setPrioNote(""); setSlot(null);
        return;
      }
      const r = res;
      toast(`Token ${r.token} for ${name}`, { action: { label: "Print slip", run: () => printSlip({ clinic: clinicName, doctor: session.substitute || session.doctor.name, token: r.token, publicId: r.publicId, when: `${dayLabel(session.date, istToday())} ${clock(session.plannedStart)}` }) } });
      if (print) printSlip({ clinic: clinicName, doctor: session.substitute || session.doctor.name, token: r.token, publicId: r.publicId, when: `${dayLabel(session.date, istToday())} ${clock(session.plannedStart)}` });
      onAdded();
      setName(""); setPhone(""); setAge(""); setPriority(0); setPrioNote(""); setSlot(null);
    } catch (e) { setErr(e as ApiError); } finally { setBusy(false); }
  };
  return (
    <Sheet title="Add walk-in patient" onClose={onClose} icon="plus">
      <form class="stack" style={{ "--gap": "14px" }} onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <Field label="Name"><input class="input input-lg" autoFocus required value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} /></Field>
        <div class="grid grid-2">
          <Field label="Mobile (optional)" hint="Lets the patient track the queue on their phone."><input class="input" inputMode="tel" value={phone} onInput={(e) => setPhone((e.target as HTMLInputElement).value)} /></Field>
          <Field label="Age (optional)"><input class="input" inputMode="numeric" value={age} onInput={(e) => setAge((e.target as HTMLInputElement).value)} /></Field>
        </div>
        {types.length > 1 && (
          <Field label="Visit">
            <div class="row wrap-row" style={{ "--gap": "6px" }}>{types.map((t) => <button type="button" key={t.id} class={cx("btn btn-sm", typeId === t.id ? "btn-primary" : "btn-ghost")} onClick={() => setTypeId(t.id)}>{t.name}</button>)}</div>
          </Field>
        )}
        {session.slots.length > 0 && (
          <Field label="Time slot (optional)">
            <div class="row wrap-row" style={{ "--gap": "6px" }}>{session.slots.filter((s) => s.free).map((s) => <button type="button" key={s.at} class={cx("btn btn-xs", slot === s.at ? "btn-teal" : "btn-ghost")} onClick={() => setSlot(slot === s.at ? null : s.at)}>{s.label}</button>)}</div>
          </Field>
        )}
        <Field label="Priority">
          <Seg value={priority} onChange={setPriority} options={[{ value: 0, label: "Normal" }, { value: 1, label: "Priority" }, { value: 2, label: "Urgent / emergency" }]} />
        </Field>
        {priority === 1 && <Field label="Reason"><input class="input" value={prioNote} placeholder="Elderly / pregnant / disabled…" onInput={(e) => setPrioNote((e.target as HTMLInputElement).value)} /></Field>}
        {priority === 2 && <div class="info-box small">Goes to the front. Other patients see “urgent patient added” so the delay is explained.</div>}
        <label class="check"><input type="checkbox" checked={print} onChange={(e) => { const v = (e.target as HTMLInputElement).checked; setPrint(v); localStorage.setItem("cq:print", v ? "1" : "0"); }} /> Print a token slip automatically</label>
        {err && (
          <div class="error-box">
            {err.message}
            {(err.code === "full" || err.code === "stopped") && <div class="mt-1"><button type="button" class="btn btn-danger btn-sm" onClick={() => submit(true)}>Add anyway</button></div>}
          </div>
        )}
        <button class="btn btn-teal btn-lg btn-block" disabled={busy || !name.trim()}>{busy && <Spinner />} Give token</button>
      </form>
    </Sheet>
  );
}

/** Reception: a patient arrives with reports (often without a phone) — find their pass by name or number. */
function PassSheet({ sessionId, doctorId, doctorName, onClose, onAdded }: { sessionId: number; doctorId: number; doctorName: string; onClose: () => void; onAdded: () => void }) {
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => { const t = setTimeout(() => setQuery(q), 250); return () => clearTimeout(t); }, [q]);
  const list = useApi<{ id: number; name: string; phone: string; note: string; doctor: string; createdAt: number; validUntil: number }[]>(
    `/api/staff/passes?doctor=${doctorId}&q=${encodeURIComponent(query)}`);
  const [busy, setBusy] = useState<number | null>(null);
  const short = (ms: number) => new Date(ms).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
  return (
    <Sheet title="Patient with report pass" onClose={onClose} icon="flask">
      <div class="stack">
        <p class="small muted">Active passes for {doctorName}. The patient goes in after a few patients as a short “showing reports” visit.</p>
        <input class="input input-lg" autoFocus placeholder="Search name or last digits of mobile" value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} />
        {list.loading && !list.data ? <Spinner /> : list.data && list.data.length === 0 ? (
          <div class="info-box">No active report pass{query ? ` for “${query}”` : ""}. If the pass expired, add the patient as a normal walk-in.</div>
        ) : list.data?.map((p) => (
          <div key={p.id} class="card-flat row between" style={{ padding: 12 }}>
            <div>
              <div class="strong">{p.name} <span class="small muted">{p.phone}</span></div>
              <div class="tiny muted">{p.note ? `${p.note} · ` : ""}given {short(p.createdAt)} · valid till {short(p.validUntil)}</div>
            </div>
            <button class="btn btn-teal btn-sm" disabled={busy !== null} onClick={async () => {
              setBusy(p.id);
              try { const r = await api<{ token: number }>(`/api/staff/pass/${p.id}/use`, { body: { sessionId } }); toast(`Token ${r.token} for ${p.name} — showing reports`); onAdded(); }
              catch (e) { toast((e as Error).message, { error: true }); } finally { setBusy(null); }
            }}>{busy === p.id ? <Spinner size={15} /> : <Icon name="plus" size={15} />} Add to queue</button>
          </div>
        ))}
      </div>
    </Sheet>
  );
}

function LateSheet({ session, onClose, onSave }: { session: SessionCard; onClose: () => void; onSave: (x: Record<string, unknown>) => void }) {
  const [m, setM] = useState(30);
  const [note, setNote] = useState("");
  const base = Math.max(nowMs(), session.eta ?? session.plannedStart);
  return (
    <Sheet title="Doctor running late" onClose={onClose} icon="clock">
      <div class="stack">
        <p class="small muted">Every token holder gets a message with the new time, and their wait is updated — so they don't come early.</p>
        <div class="row wrap-row" style={{ "--gap": "6px" }}>{[10, 15, 20, 30, 45, 60, 90, 120].map((x) => <button key={x} class={cx("btn btn-sm", m === x ? "btn-primary" : "btn-ghost")} onClick={() => setM(x)}>+{mins(x)}</button>)}</div>
        <div class="ok-box">New expected arrival: <b>{clock(base + m * 60000)}</b></div>
        <Field label="Reason (optional, shown to patients)"><input class="input" value={note} placeholder="e.g. emergency at the hospital" onInput={(e) => setNote((e.target as HTMLInputElement).value)} /></Field>
        <button class="btn btn-primary btn-block" onClick={() => onSave({ minutes: m, note })}>Tell patients</button>
      </div>
    </Sheet>
  );
}

function MoveSheet({ row, max, onClose, onSave }: { row: DeskRow; max: number; onClose: () => void; onSave: (pos: number, note: string) => void }) {
  const [pos, setPos] = useState(0);
  const [note, setNote] = useState("");
  return (
    <Sheet title={`Move token ${row.token}`} onClose={onClose} icon="list">
      <div class="stack">
        <Field label="New place in the line">
          <div class="row wrap-row" style={{ "--gap": "6px" }}>{Array.from({ length: Math.max(1, max + 1) }, (_, i) => i).slice(0, 15).map((i) => <button key={i} class={cx("btn btn-sm", pos === i ? "btn-primary" : "btn-ghost")} onClick={() => setPos(i)}>{i + 1}</button>)}</div>
        </Field>
        <Field label="Reason" hint="The patient is told, and other patients see that the order was changed and why."><input class="input" value={note} placeholder="e.g. came back with reports" onInput={(e) => setNote((e.target as HTMLInputElement).value)} /></Field>
        <button class="btn btn-primary btn-block" disabled={!note.trim()} onClick={() => onSave(pos, note)}>Move</button>
      </div>
    </Sheet>
  );
}

function TransferSheet({ row, fromSession, onClose, onSave }: { row: DeskRow; fromSession: number; onClose: () => void; onSave: (to: number, keepPlace: boolean, note: string) => void }) {
  const list = useApi<SessionCard[]>("/api/staff/sessions?days=1");
  const [to, setTo] = useState<number | null>(null);
  const [keep, setKeep] = useState(row.status === "waiting");
  const [note, setNote] = useState("");
  const others = (list.data ?? []).filter((s) => s.id !== fromSession && !["ended", "cancelled"].includes(s.rawStatus));
  return (
    <Sheet title={`Send token ${row.token} to another doctor`} onClose={onClose} icon="arrowRight">
      <div class="stack">
        {list.loading && !list.data ? <Spinner /> : others.length === 0 ? <div class="info-box">No other doctor has an open sitting today.</div> : (
          <div class="stack" style={{ "--gap": "8px" }}>
            {others.map((s) => (
              <button key={s.id} class={cx("card-flat row between", to === s.id && "tint")} data-tone="teal" style={{ padding: 12, textAlign: "left", border: to === s.id ? "2px solid var(--teal)" : undefined }} onClick={() => setTo(s.id)}>
                <span><b>{s.substitute || s.doctor.name}</b> <span class="small muted">· {s.doctor.speciality} · {s.waiting} waiting</span></span>
                <StatusChip status={s.status} live={false} />
              </button>
            ))}
          </div>
        )}
        <Seg value={keep ? "keep" : "front"} onChange={(v) => setKeep(v === "keep")} options={[{ value: "front", label: "Doctor referred — near the front" }, { value: "keep", label: "Wrong doctor — keep place by booking time" }]} />
        <Field label="Note for the patient (optional)"><input class="input" value={note} onInput={(e) => setNote((e.target as HTMLInputElement).value)} placeholder="e.g. Please see the cardiologist" /></Field>
        <button class="btn btn-primary btn-block" disabled={!to} onClick={() => to && onSave(to, keep, note)}>Send</button>
      </div>
    </Sheet>
  );
}
