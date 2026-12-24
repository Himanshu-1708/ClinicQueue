import { useEffect, useRef, useState } from "preact/hooks";
import { Icon } from "../icons.tsx";
import {
  ago, api, clock, copyText, cx, dayLabel, enablePush, lastPushError, forgetToken, istToday, mins, nowMs, pushEnabledFor, pushSupport, range,
  savePass, saveToken, syncClock, useApi, useLive, useTick,
} from "../lib.ts";
import type { TokenView } from "../types.ts";
import { ask, ErrorView, Footer, PageLoading, PublicTopbar, Sheet, Spinner, toast, TravelOther, useFlip } from "../ui.tsx";

type Mood = { tone: string; title: string; sub: string; icon: string; ring: "ahead" | "done" | "none" };

function moodOf(t: TokenView): Mood {
  const v = t.visit, s = t.session, code = s.status.code;
  const doc = s.substitute || s.doctor.name;
  switch (v.status) {
    case "called": return { tone: "coral", title: "It's your turn!", sub: `Please go to ${doc}${v.arrived ? "" : " now — you're not checked in yet"}.`, icon: "megaphone", ring: "done" };
    case "in_consult": return { tone: "teal", title: "You're with the doctor", sub: "Hope you feel better soon.", icon: "stethoscope", ring: "done" };
    case "done": return { tone: "teal", title: "Visit complete", sub: "Thank you for using the queue. Get well soon!", icon: "checkCircle", ring: "done" };
    case "parked": return { tone: "violet", title: v.parkNote || "Away for a test", sub: "Your token is kept. Tell the reception when you're back — you'll go in next.", icon: "flask", ring: "none" };
    case "cancelled": return { tone: "red", title: "Token cancelled", sub: v.endReason === "patient_cancelled" ? "You cancelled this token." : "The clinic cancelled this token. Please don't travel for it.", icon: "x", ring: "none" };
    case "no_show": return { tone: "red", title: "Token closed", sub: "You were not present when called. Take a new token if you still need the doctor.", icon: "x", ring: "none" };
    case "moved": return { tone: "slate", title: "Token moved", sub: "This token was moved.", icon: "arrowRight", ring: "none" };
  }
  if (code === "away") return { tone: "red", title: "Doctor called away", sub: `${s.status.detail}. We'll alert you the moment the queue moves again.`, icon: "siren", ring: "none" };
  if (code === "cancelled") return { tone: "red", title: "Session cancelled", sub: s.status.detail, icon: "x", ring: "none" };
  if (code === "late") return { tone: "amber", title: "Doctor running late", sub: s.status.detail, icon: "clock", ring: "ahead" };
  if (code === "break") return { tone: "amber", title: "Short break", sub: s.status.detail, icon: "coffee", ring: "ahead" };
  if (code === "unconfirmed") return { tone: "amber", title: "Doctor's arrival not confirmed", sub: s.status.detail, icon: "alert", ring: "ahead" };
  if (v.place === 1 && code === "in") return { tone: "amber", title: "You're next!", sub: v.arrived ? "Please stay close to the doctor's room." : "Please reach the clinic now.", icon: "bell", ring: "ahead" };
  if (code === "expected") return { tone: "slate", title: "Waiting for the doctor", sub: s.status.detail, icon: "hourglass", ring: "ahead" };
  if ((v.ahead ?? 99) <= 3) return { tone: "amber", title: "Almost your turn", sub: v.arrived ? "Stay close to the clinic." : "Time to head to the clinic.", icon: "walk", ring: "ahead" };
  return { tone: "teal", title: "You're in the queue", sub: "This page updates live. You can close it — we'll alert you.", icon: "ticket", ring: "ahead" };
}

/** Soft two-tone chime for "your turn" (Web Audio, no file needed). */
function chime() {
  try {
    const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
    [0, 0.28].forEach((t, i) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = i ? 784 : 1047; o.type = "sine";
      g.gain.setValueAtTime(0.0001, ctx.currentTime + t);
      g.gain.exponentialRampToValueAtTime(0.35, ctx.currentTime + t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + t + 0.6);
      o.connect(g).connect(ctx.destination); o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.65);
    });
  } catch { /* no audio */ }
}

export function TokenPage({ publicId, checkin }: { publicId: string; checkin: string | null }) {
  const { data, error, reload, setData } = useApi<TokenView>(`/api/t/${publicId}`);
  const [updatedAt, setUpdatedAt] = useState(nowMs());
  const [push, setPush] = useState(pushEnabledFor(publicId));
  const [pushIssue, setPushIssue] = useState<"denied" | "blocked-browser" | null>(
    "Notification" in window && Notification.permission === "denied" ? "denied" : null);
  const [travelOpen, setTravelOpen] = useState(false);
  const now = useTick(15000);
  const firstAhead = useRef<number | null>(null);
  const lastStatus = useRef<string | null>(null);
  const isNew = new URLSearchParams(location.search).has("new");
  const dotsRef = useRef<HTMLDivElement>(null);
  useFlip(dotsRef, [data?.session.version]);

  useEffect(() => {
    if (!data) return;
    syncClock(data.serverNow);
    setUpdatedAt(nowMs());
    // remember this token on the phone (no login needed)
    saveToken({ publicId: data.publicId, token: data.visit.token, clinic: data.clinic.name, clinicSlug: data.clinic.slug, doctor: data.session.substitute || data.session.doctor.name, date: data.session.date, savedAt: Date.now(), name: data.visit.name });
    if (data.pass?.status === "active") savePass({ publicId: data.pass.publicId, clinic: data.clinic.name, clinicSlug: data.clinic.slug, doctor: data.session.doctor.name, name: data.visit.name, validUntil: data.pass.validUntil });
    if (data.movedFrom && data.movedFrom === publicId) { forgetToken(publicId); history.replaceState(null, "", `/t/${data.publicId}`); }
    // progress ring: compare with how many were ahead when this phone first saw the token
    const key = `cq:first:${data.publicId}`;
    const stored = Number(localStorage.getItem(key) ?? NaN);
    if (Number.isFinite(stored)) firstAhead.current = stored;
    else if (data.visit.ahead !== null) { firstAhead.current = Math.max(1, data.visit.ahead); try { localStorage.setItem(key, String(firstAhead.current)); } catch { /* */ } }
    if (lastStatus.current && lastStatus.current !== "called" && data.visit.status === "called") {
      chime();
      navigator.vibrate?.([300, 120, 300, 120, 500]);
    }
    lastStatus.current = data.visit.status;
    document.title = data.visit.status === "called" ? `▶ Token ${data.visit.token} — your turn!` : `Token ${data.visit.token} · ${data.visit.ahead ?? "–"} ahead — ClinicQueue`;
  }, [data]);
  useEffect(() => () => { document.title = "ClinicQueue"; }, []);

  useLive(data ? [`s:${data.session.id}`] : [], reload);
  useEffect(() => { const i = setInterval(reload, 30000); return () => clearInterval(i); }, []);

  // arrived by scanning the door QR with an existing token
  useEffect(() => {
    if (!checkin || !data || data.visit.arrived || !["waiting", "parked"].includes(data.visit.status)) return;
    api<TokenView>(`/api/t/${data.publicId}/checkin`, { body: { code: checkin } })
      .then((d) => { setData(d); toast("Checked in — welcome!"); history.replaceState(null, "", `/t/${d.publicId}`); })
      .catch((e) => toast(e.message, { error: true }));
  }, [checkin, !!data]);

  if (error && !data) return <><PublicTopbar /><ErrorView error={error} retry={reload} /></>;
  if (!data) return <><PublicTopbar /><PageLoading /></>;

  const v = data.visit, s = data.session, e = v.estimate;
  const mood = moodOf(data);
  const active = ["waiting", "called", "in_consult", "parked"].includes(v.status);
  const waiting = v.status === "waiting";
  const C = 2 * Math.PI * 70;
  const fa = firstAhead.current ?? Math.max(1, v.ahead ?? 1);
  const pct = mood.ring === "done" ? 1 : mood.ring === "none" ? 0 : Math.max(0.04, Math.min(1, 1 - (v.ahead ?? fa) / (fa + 1)));
  const stale = now - updatedAt > 90_000;
  const support = pushSupport();

  return (
    <div data-tone={mood.tone}>
      <PublicTopbar />
      <main class="wrap stack mt-3" style={{ "--gap": "16px", maxWidth: 720 }}>
        {data.movedFrom && <div class="info-box row" style={{ "--gap": "8px" }}><Icon name="info" size={16} /> Your token was moved here: {data.messages.find((m) => m.kind === "carried" || m.kind === "transferred")?.body ?? "new session"}</div>}
        {isNew && active && <div class="ok-box row rise" style={{ "--gap": "8px" }}><Icon name="checkCircle" size={16} /> Token confirmed. Keep this page — or close it and turn on alerts below.</div>}

        <div class="row between wrap-row">
          <div>
            <a href={`/c/${data.clinic.slug}`} class="strong" style={{ textDecoration: "none" }}>{data.clinic.name}</a>
            <div class="small muted">{s.substitute || s.doctor.name} · {dayLabel(s.date, istToday())}, {clock(s.plannedStart)} – {clock(s.plannedEnd)}</div>
          </div>
          <span class={cx("tiny row", stale ? "" : "muted")} style={{ "--gap": "6px", color: stale ? "var(--amber-strong)" : undefined }}>
            <span class={cx("dot", !stale && "dot-live")} style={{ color: stale ? "var(--amber)" : "var(--teal)" }} />
            {stale ? `Last updated ${ago(updatedAt, now)}` : "Live"}
          </span>
        </div>

        {/* ---------------------------------------------------------- hero */}
        <section class={cx("token-hero rise", v.status === "called" && "ring-pulse")}>
          <div class="row between">
            <span class="label">Your token</span>
            <span class="chip" style={{ background: "rgb(255 255 255 / .18)", color: "#fff" }}><Icon name={mood.icon} size={14} /> {s.status.label}</span>
          </div>
          <div class="row between mt-2" style={{ alignItems: "center", "--gap": "14px" }}>
            <div style={{ flex: "1 1 auto", minWidth: 0 }}>
              <div class="token-big num">{v.token}</div>
              <div class="small" style={{ opacity: .85 }}>{v.name}{v.visitType ? ` · ${v.visitType}` : ""}{v.priority === 1 ? " · priority" : ""}{data.isReportVisit ? " · with report pass" : ""}</div>
            </div>
            {mood.ring !== "none" && (
              <div class="token-ring">
                <svg viewBox="0 0 160 160">
                  <circle class="ring-bg" cx="80" cy="80" r="70" fill="none" stroke-width="12" />
                  <circle class="ring-fg" cx="80" cy="80" r="70" fill="none" stroke-width="12" stroke-linecap="round" stroke-dasharray={C} stroke-dashoffset={C * (1 - pct)} />
                </svg>
                <div class="ring-center">
                  {waiting ? (
                    <div><div class="display num" style={{ fontSize: "2.6rem", lineHeight: 1 }}>{v.ahead ?? "–"}</div><div class="tiny" style={{ opacity: .85 }}>{v.ahead === 1 ? "person ahead" : "people ahead"}</div></div>
                  ) : (
                    <Icon name={mood.icon} size={46} />
                  )}
                </div>
              </div>
            )}
          </div>
          <div class="glass mt-3" style={{ padding: "14px 16px" }}>
            <div class="display" style={{ fontSize: "1.45rem", lineHeight: 1.15 }}>{mood.title}</div>
            <div class="small" style={{ opacity: .92 }}>{mood.sub}</div>
            {waiting && e && (
              <div class="row wrap-row mt-2" style={{ "--gap": "18px" }}>
                {e.minutes !== null ? (
                  <>
                    <div><div class="label">Expected wait</div><div class="strong" style={{ fontSize: "1.15rem" }}>{range(e.low, e.high)}</div></div>
                    <div><div class="label">Your turn around</div><div class="strong" style={{ fontSize: "1.15rem" }}>{clock(e.callAt)}</div></div>
                    {v.slotAt && <div><div class="label">Your slot</div><div class="strong" style={{ fontSize: "1.15rem" }}>{clock(v.slotAt)}</div></div>}
                  </>
                ) : (
                  <div class="small strong">We can't estimate right now — {e.unknown === "away" ? "the doctor is away" : "the session isn't running"}.</div>
                )}
              </div>
            )}
            {waiting && e?.callAt && e.callAt > s.plannedEnd && (
              <div class="small mt-2 row" style={{ "--gap": "6px", alignItems: "flex-start" }}>
                <Icon name="alert" size={14} />
                <span>Your expected turn is after this sitting's closing time ({clock(s.plannedEnd)}). Doctors usually finish the queue — if they can't, your token moves to the next sitting at the front and you'll be told.</span>
              </div>
            )}
          </div>
          {s.nowServing.length + s.next.length > 0 && active && (
            <div class="queue-dots mt-3" aria-label="Queue" ref={dotsRef}>
              {s.nowServing.map((t) => <span key={`n${t}`} data-flip={`t${t}`} class="qdot in" title="With the doctor">{t}</span>)}
              {s.nowServing.length > 0 && <Icon name="chevronRight" size={14} />}
              {s.next.map((n) => <span key={n.token} data-flip={`t${n.token}`} class={cx("qdot", n.token === v.token && "me")} title={n.urgent ? "Urgent" : undefined}>{n.token}</span>)}
              {waiting && v.place !== null && v.place > s.next.length && <><span style={{ opacity: .7 }}>…</span><span class="qdot me">{v.token}</span></>}
            </div>
          )}
        </section>

        {/* ---------------------------------------------------------- report pass (P-REPORTPASS) */}
        {data.pass && (
          <a href={`/p/${data.pass.publicId}`} class="card card-pad row between rise" data-tone={data.pass.status === "active" ? "violet" : "slate"} style={{ textDecoration: "none", "--gap": "14px" }}>
            <span class="row" style={{ "--gap": "14px" }}>
              <span class="feature-ico"><Icon name="flask" /></span>
              <span>
                <span class="strong" style={{ display: "block" }}>{data.pass.status === "active" ? "Come back with your reports" : data.pass.status === "used" ? "Report pass used" : "Report pass expired"}</span>
                <span class="small muted">{data.pass.note ? `${data.pass.note} · ` : ""}{data.pass.status === "active" ? `valid till ${new Date(data.pass.validUntil).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" })} — you won't wait in the full line again` : ""}</span>
              </span>
            </span>
            {data.pass.status === "active" && <span class="btn btn-accent btn-sm">I have my reports <Icon name="arrowRight" size={15} /></span>}
          </a>
        )}

        {/* ---------------------------------------------------------- actions */}
        {active && (
          <div class="grid grid-2" style={{ "--gap": "12px" }}>
            <div class="card card-pad stack" style={{ "--gap": "10px", padding: 18 }}>
              <div class="row" style={{ "--gap": "10px" }}><span class="feature-ico" style={{ width: 40, height: 40 }}><Icon name={push ? "bell" : "bellOff"} /></span><div class="strong">Phone alerts</div></div>
              {push ? (
                <p class="small muted">On. You'll get “leave now”, “a few patients ahead”, “you're next” and “your turn” — even with this page closed.</p>
              ) : support === "ios-install" ? (
                <p class="small muted">On iPhone: tap <b>Share</b> → <b>Add to Home Screen</b>, open ClinicQueue from there, then turn on alerts.</p>
              ) : support === "no" ? (
                <p class="small muted">This browser can't show alerts. Keep this page open — it updates live.</p>
              ) : pushIssue === "denied" ? (
                <div class="small stack" style={{ "--gap": "6px" }}>
                  <span class="strong" style={{ color: "var(--amber-strong)" }}>Notifications are blocked for this site.</span>
                  <span class="muted">Tap the <b>lock icon</b> left of the web address → <b>Notifications</b> → <b>Allow</b>, then reload this page and tap the button again.</span>
                  <button class="btn btn-ghost btn-sm" style={{ alignSelf: "flex-start" }} onClick={() => location.reload()}><Icon name="refresh" size={15} /> I've allowed it — reload</button>
                </div>
              ) : pushIssue === "blocked-browser" ? (
                <div class="small stack" style={{ "--gap": "6px" }}>
                  <span class="strong" style={{ color: "var(--amber-strong)" }}>Notifications are allowed, but this browser's alert service didn't respond.</span>
                  <span class="muted">This happens in private/incognito windows, in browsers built into other apps, and sometimes in Edge
                    (check Windows Settings → System → Notifications → Microsoft Edge is On; work-managed PCs, VPNs or ad-blockers can also block it).
                    Opening this page in <b>Chrome</b> usually works. Meanwhile this page keeps updating live.</span>
                  <div class="row wrap-row">
                    <button class="btn btn-ghost btn-sm" onClick={() => setPushIssue(null)}><Icon name="refresh" size={15} /> Try again</button>
                    <button class="btn btn-ghost btn-sm" onClick={async () => { (await copyText(location.origin + `/t/${data.publicId}`)) ? toast("Link copied") : toast("Couldn't copy", { error: true }); }}><Icon name="copy" size={15} /> Copy page link</button>
                  </div>
                  {lastPushError && <span class="tiny muted">Browser said: {lastPushError}</span>}
                </div>
              ) : (
                <>
                  <p class="small muted">Get a notification when it's time to leave and when it's your turn.</p>
                  <button class="btn btn-accent" onClick={async () => {
                    try {
                      const r = await enablePush(data.publicId);
                      if (r === "granted") { setPush(true); toast("Alerts are on"); }
                      else if (r === "denied") setPushIssue("denied");
                      else if (r === "blocked-browser") setPushIssue("blocked-browser");
                    } catch (x) { toast((x as Error).message, { error: true }); }
                  }}><Icon name="bell" size={16} /> Turn on alerts</button>
                </>
              )}
            </div>
            <div class="card card-pad stack" style={{ "--gap": "10px", padding: 18 }}>
              <div class="row" style={{ "--gap": "10px" }}><span class="feature-ico" style={{ width: 40, height: 40 }}><Icon name={v.arrived ? "checkCircle" : "car"} /></span><div class="strong">{v.arrived ? "Checked in at the clinic" : "Not at the clinic yet"}</div></div>
              {v.arrived ? (
                <p class="small muted">Wait comfortably — the TV and your phone will call your token.</p>
              ) : (
                <>
                  <p class="small muted">{v.travelMinutes !== null ? <>You need about <b>{mins(v.travelMinutes)}</b> to reach. </> : "Tell us your travel time and we'll say when to leave. "}When you arrive, scan the QR code at the clinic door to check in.</p>
                  <button class="btn btn-ghost btn-sm" style={{ alignSelf: "flex-start" }} onClick={() => setTravelOpen(true)}><Icon name="car" size={15} /> {v.travelMinutes !== null ? "Change travel time" : "Set travel time"}</button>
                </>
              )}
            </div>
          </div>
        )}

        {/* ---------------------------------------------------------- rules + doctor */}
        {waiting && (
          <div class="card-flat small row" style={{ padding: "12px 14px", "--gap": "10px", alignItems: "flex-start" }}>
            <Icon name="info" size={16} />
            <span>If you're not there when called, you'll have {data.settings.graceMinutes} min and then move back {data.settings.moveBack} places — you won't lose your token the first time.
              {data.accuracy ? <> Estimates at this clinic are within 10 min for {data.accuracy.within10}% of patients.</> : null}</span>
          </div>
        )}

        {s.notices.length > 0 && active && (
          <div class="card card-pad stack" style={{ "--gap": "8px", padding: 18 }}>
            <div class="label">Clinic updates</div>
            {s.notices.map((n, i) => <div key={i} class="row small" style={{ "--gap": "8px" }}><Icon name="info" size={14} /> {n.text} <span class="muted">· {clock(n.at)}</span></div>)}
          </div>
        )}

        <div class="card card-pad stack" style={{ "--gap": "14px" }}>
          <div class="row between"><div class="label">Updates for you</div><span class="tiny muted">{data.messages.length} message{data.messages.length === 1 ? "" : "s"}</span></div>
          <div class="timeline">
            {data.messages.map((m, i) => (
              <div key={i} class="tl-item slide-in" style={{ animationDelay: `${i * 0.04}s` }}>
                <span class="tl-dot" data-tone={["called", "next"].includes(m.kind) ? "coral" : ["late", "break", "unconfirmed", "missed", "ahead", "leave"].includes(m.kind) ? "amber" : ["cancelled", "away", "no_show"].includes(m.kind) ? "red" : "teal"}>
                  <Icon name={({ called: "megaphone", next: "bell", ahead: "users", leave: "car", late: "clock", break: "coffee", away: "siren", arrived: "stethoscope", cancelled: "x", missed: "alert", parked: "flask", checkin: "checkCircle", joined: "ticket", done: "checkCircle", carried: "arrowRight", transferred: "arrowRight", moved: "list", substitute: "user" } as Record<string, string>)[m.kind] ?? "info"} size={15} />
                </span>
                <div class="grow"><div class="small strong">{m.title}</div><div class="small muted">{m.body}</div><div class="tiny muted">{ago(m.at, now)}</div></div>
              </div>
            ))}
          </div>
        </div>

        <div class="row between wrap-row">
          <div class="row wrap-row">
            <button class="btn btn-ghost btn-sm" onClick={async () => { (await copyText(location.origin + `/t/${data.publicId}`)) ? toast("Link copied — share it with family") : toast("Couldn't copy", { error: true }); }}><Icon name="copy" size={15} /> Copy link</button>
            {data.clinic.phone && <a class="btn btn-ghost btn-sm" href={`tel:${data.clinic.phone}`}><Icon name="phone" size={15} /> Call clinic</a>}
          </div>
          {["waiting", "parked"].includes(v.status) && (
            <button class="btn btn-danger btn-sm" onClick={async () => {
              const ok = await ask({ title: "Cancel this token?", body: "The patients after you will move up. You'll need a new token if you change your mind.", confirm: "Yes, cancel token", danger: true });
              if (ok === null) return;
              try { setData(await api<TokenView>(`/api/t/${data.publicId}/cancel`, { body: {} })); toast("Token cancelled"); } catch (x) { toast((x as Error).message, { error: true }); }
            }}><Icon name="x" size={15} /> Cancel token</button>
          )}
          {!active && <a class="btn btn-primary btn-sm" href={`/c/${data.clinic.slug}`}>Take a new token <Icon name="arrowRight" size={15} /></a>}
        </div>
      </main>
      <Footer />
      {travelOpen && <TravelSheet publicId={data.publicId} current={v.travelMinutes} onDone={(d) => { setData(d); setTravelOpen(false); }} onClose={() => setTravelOpen(false)} />}
    </div>
  );
}

function TravelSheet({ publicId, current, onDone, onClose }: { publicId: string; current: number | null; onDone: (d: TokenView) => void; onClose: () => void }) {
  const [m, setM] = useState<number>(current ?? 20);
  const [busy, setBusy] = useState(false);
  return (
    <Sheet title="How far are you?" onClose={onClose} icon="car">
      <div class="stack">
        <p class="muted small">We'll send a “leave now” alert so you arrive a little before your turn.</p>
        <div class="row wrap-row" style={{ "--gap": "8px" }}>
          {[5, 10, 15, 20, 30, 45, 60, 90, 120].map((x) => <button key={x} class={cx("btn btn-sm", m === x ? "btn-teal" : "btn-ghost")} onClick={() => setM(x)}>{mins(x)}</button>)}
        </div>
        <TravelOther value={m} onChange={(x) => setM(x ?? 20)} />
        <button class="btn btn-primary btn-block mt-2" disabled={busy} onClick={async () => {
          setBusy(true);
          try { onDone(await api<TokenView>(`/api/t/${publicId}/travel`, { body: { minutes: m } })); toast("Saved"); } catch (x) { toast((x as Error).message, { error: true }); } finally { setBusy(false); }
        }}>{busy && <Spinner />} Save</button>
      </div>
    </Sheet>
  );
}
