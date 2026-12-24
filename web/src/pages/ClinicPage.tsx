import { useEffect, useState } from "preact/hooks";
import { Icon } from "../icons.tsx";
import {
  api, ApiError, clock, cx, dayLabel, istToday, mins, navigate, newTokenWait, nowMs, savedPasses, rememberedPatient, rememberPatient, savedTokens, saveToken,
  useApi, useLive, WEEKDAYS,
} from "../lib.ts";
import type { ClinicPublic, SessionCard, TokenView } from "../types.ts";
import { ErrorView, Field, Footer, PageLoading, PublicTopbar, Sheet, Spinner, StatusChip, toast, TravelOther } from "../ui.tsx";

export function ClinicPage({ slug, checkin }: { slug: string; checkin: string | null }) {
  const { data, error, reload } = useApi<ClinicPublic>(`/api/c/${slug}`);
  useLive([`c:${slug}`], reload);
  const [book, setBook] = useState<{ session: SessionCard; doctor: string } | null>(null);
  const [lookup, setLookup] = useState(false);
  // tokens taken in this browser for this clinic: check which are still active and whose they are
  const [mine, setMine] = useState<{ publicId: string; token: number; name: string; doctor: string; date: string; called: boolean }[]>([]);
  useEffect(() => {
    const saved = savedTokens().filter((t) => t.clinicSlug === slug && t.date >= istToday());
    Promise.all(saved.map((t) => api<TokenView>(`/api/t/${t.publicId}`).then((d) => d, () => null))).then((list) => {
      const seen = new Set<string>();
      setMine(list.flatMap((d) => {
        if (!d || !["waiting", "called", "in_consult", "parked"].includes(d.visit.status) || seen.has(d.publicId)) return [];
        seen.add(d.publicId);
        return [{ publicId: d.publicId, token: d.visit.token, name: d.visit.name, doctor: d.session.substitute || d.session.doctor.name, date: d.session.date, called: d.visit.status === "called" }];
      }));
    });
  }, [slug, data?.doctors.map((x) => x.sessions.map((s) => s.version).join()).join()]);
  if (error && !data) return <><PublicTopbar /><ErrorView error={error} retry={reload} /></>;
  if (!data) return <><PublicTopbar /><PageLoading /></>;
  const c = data.clinic;
  const today = istToday();
  const mineHere = mine;
  const passesHere = savedPasses().filter((p) => p.clinicSlug === slug && p.validUntil > nowMs());
  const mapUrl = c.lat && c.lng ? `https://www.google.com/maps/search/?api=1&query=${c.lat},${c.lng}` : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${c.name} ${c.address} ${c.city}`)}`;

  return (
    <>
      <PublicTopbar />
      <main class="wrap stack mt-3" style={{ "--gap": "20px", maxWidth: 980 }}>
        {checkin && (
          <div class="card card-pad row rise" data-tone="teal" style={{ "--gap": "14px" }}>
            <span class="feature-ico"><Icon name="qr" /></span>
            <div class="grow">
              <div class="strong">You're at {c.name}</div>
              <div class="small muted">{mineHere.length ? "Open your token below to check in, or take a new token." : "Take a token below — you'll be marked as arrived automatically."}</div>
            </div>
          </div>
        )}
        {!c.approved && <div class="info-box">This clinic is waiting for approval. Patients can't take tokens online yet — staff can already try the queue.</div>}

        <div class="card card-pad stack rise" style={{ "--gap": "14px" }}>
          <div class="row between wrap-row" style={{ alignItems: "flex-start" }}>
            <div class="stack" style={{ "--gap": "6px" }}>
              <h1 class="display h2">{c.name}</h1>
              <div class="muted row wrap-row" style={{ "--gap": "6px" }}><Icon name="pin" size={15} /> {c.address}, {c.area}, {c.city}</div>
              {c.about && <p class="small" style={{ maxWidth: 560 }}>{c.about}</p>}
            </div>
            <div class="row wrap-row">
              {c.phone && <a class="btn btn-ghost btn-sm" href={`tel:${c.phone}`}><Icon name="phone" size={15} /> Call clinic</a>}
              <a class="btn btn-ghost btn-sm" href={mapUrl} target="_blank" rel="noopener"><Icon name="pin" size={15} /> Directions</a>
            </div>
          </div>
          {passesHere.length > 0 && (
            <div class="stack" style={{ "--gap": "8px" }}>
              <div class="label">Report passes on this device</div>
              {passesHere.map((p) => (
                <a key={p.publicId} href={`/p/${p.publicId}${checkin ? `?checkin=${checkin}` : ""}`} class="card-flat row between" style={{ padding: "12px 14px", textDecoration: "none" }} data-tone="violet">
                  <span class="row wrap-row" style={{ "--gap": "10px" }}>
                    <span class="chip chip-solid"><Icon name="flask" size={13} /> Report pass</span>
                    <span class="small"><b>{p.name}</b> <span class="muted">· {p.doctor}</span></span>
                  </span>
                  <span class="row small strong" style={{ color: "var(--violet)" }}>I have my reports <Icon name="arrowRight" size={16} /></span>
                </a>
              ))}
            </div>
          )}
          {mineHere.length > 0 && (
            <div class="stack" style={{ "--gap": "8px" }}>
              <div class="label">Active tokens taken on this device</div>
              {mineHere.map((t) => (
                <a key={t.publicId} href={`/t/${t.publicId}${checkin ? `?checkin=${checkin}` : ""}`} class="card-flat row between" style={{ padding: "12px 14px", textDecoration: "none" }} data-tone="coral">
                  <span class="row wrap-row" style={{ "--gap": "10px" }}>
                    <span class="chip chip-solid">Token {t.token}</span>
                    <span class="small"><b>{t.name}</b> <span class="muted">· {t.doctor} · {dayLabel(t.date, today)}</span></span>
                    {t.called && <span class="chip chip-soft">Called now</span>}
                  </span>
                  <span class="row small strong" style={{ color: "var(--coral-strong)" }}>{checkin ? "Check in" : "Open"} <Icon name="arrowRight" size={16} /></span>
                </a>
              ))}
            </div>
          )}
        </div>

        {data.doctors.length === 0 && <div class="card card-pad empty">No doctors listed yet.</div>}
        {data.doctors.map((d, i) => (
          <DoctorCard key={d.id} d={d} index={i} today={today} onBook={(s) => setBook({ session: s, doctor: d.name })} />
        ))}

        <div class="row between wrap-row card-flat" style={{ padding: 16 }}>
          <div class="small muted">
            {data.accuracy ? <>Wait estimates here were within 10 minutes for <b>{data.accuracy.within10}%</b> of the last {data.accuracy.n} patients.</> : "Wait estimates learn from this clinic's real consultation times and get more accurate every day."}
          </div>
          <button class="btn btn-ghost btn-sm" onClick={() => setLookup(true)}><Icon name="search" size={15} /> Find my token</button>
        </div>
      </main>
      <Footer />
      {book && <BookSheet data={data} session={book.session} doctor={book.doctor} checkin={checkin} onClose={() => setBook(null)} />}
      {lookup && <LookupSheet slug={slug} onClose={() => setLookup(false)} />}
    </>
  );
}

function DoctorCard({ d, index, today, onBook }: { d: ClinicPublic["doctors"][number]; index: number; today: string; onBook: (s: SessionCard) => void }) {
  const [sel, setSel] = useState(0);
  const s = d.sessions[sel] ?? d.sessions[0];
  const byDay = new Map<number, string[]>();
  d.weekly.forEach((w) => byDay.set(w.weekday, [...(byDay.get(w.weekday) ?? []), `${w.start}–${w.end}`]));
  const tone = s ? (s.status.code === "in" ? "teal" : ["late", "break", "unconfirmed"].includes(s.status.code) ? "amber" : ["away", "cancelled", "noshow"].includes(s.status.code) ? "red" : "slate") : "slate";
  return (
    <section class={`card rise d${Math.min(5, index + 1)}`} style={{ overflow: "hidden" }}>
      <div class="card-pad stack" style={{ "--gap": "16px" }}>
        <div class="row between wrap-row" style={{ alignItems: "flex-start" }}>
          <div class="row" style={{ "--gap": "14px" }}>
            <span class="feature-ico" style={{ width: 52, height: 52, borderRadius: 18 }}><Icon name={d.kind === "counter" ? "flask" : "stethoscope"} size={24} /></span>
            <div>
              <h2 class="display h3">{d.name}</h2>
              <div class="small muted">{d.speciality || (d.kind === "counter" ? "Service counter" : "Doctor")}{d.queueMode !== "tokens" ? ` · ${d.queueMode === "slots" ? "by appointment slot" : "slots + walk-ins"}` : ""}</div>
            </div>
          </div>
          {s && <StatusChip status={s.status} />}
        </div>

        {d.sessions.length > 1 && (
          <div class="tabs">
            {d.sessions.map((x, i) => (
              <button key={x.id} aria-selected={i === sel} onClick={() => setSel(i)}>
                {dayLabel(x.date, today)} · {clock(x.plannedStart)}{x.label ? ` · ${x.label}` : ""}
              </button>
            ))}
          </div>
        )}

        {!s ? (
          <div class="card-flat small muted" style={{ padding: 14 }}>No sittings in the next 7 days.</div>
        ) : (
          <div class="card tint card-pad stack" data-tone={tone} style={{ "--gap": "14px", boxShadow: "none" }}>
            <div class="row between wrap-row">
              <div>
                <div class="label">{dayLabel(s.date, today)} · {clock(s.plannedStart)} – {clock(s.plannedEnd)}</div>
                <div class="strong" style={{ color: "var(--accent-strong)" }}>{s.status.detail}</div>
                {s.substitute && <div class="small strong" style={{ color: "var(--amber-strong)" }}>Today seeing patients: {s.substitute}</div>}
              </div>
            </div>
            <div class="grid" style={{ "--gap": "8px", gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1.9fr)" }}>
              <Mini label="Now serving" value={s.nowServing.length ? s.nowServing.join(", ") : "—"} />
              <Mini label="Waiting" value={String(s.waiting)} />
              <Mini label="New token wait" value={s.newPatientWait && !["cancelled", "ended", "noshow", "away"].includes(s.status.code) ? newTokenWait(s) : s.status.code === "away" ? "unknown" : "—"} />
            </div>
            {s.notices.length > 0 && (
              <div class="stack" style={{ "--gap": "6px" }}>
                {s.notices.slice(0, 2).map((n, i) => <div key={i} class="small row" style={{ "--gap": "8px" }}><Icon name="info" size={14} /> <span>{n.text} <span class="muted">· {clock(n.at)}</span></span></div>)}
              </div>
            )}
            <div class="row between wrap-row">
              <div class="small muted">
                {s.booking.tokensLeft !== null ? <><b style={{ color: "var(--ink)" }}>{s.booking.tokensLeft}</b> tokens left{s.booking.onlineLeft !== null ? ` · ${s.booking.onlineLeft} online` : ""}</> : "No token limit"}
              </div>
              {s.booking.open ? (
                <button class="btn btn-coral" onClick={() => onBook(s)}><Icon name="ticket" size={17} /> Take a token</button>
              ) : (
                <span class="chip chip-ghost" style={{ whiteSpace: "normal" }}><Icon name="lock" size={13} /> {s.booking.reason}</span>
              )}
            </div>
          </div>
        )}

        <div class="row between wrap-row small">
          <div class="row wrap-row" style={{ "--gap": "6px" }}>
            {[1, 2, 3, 4, 5, 6, 0].map((wd) => (
              <span key={wd} class={cx("chip", byDay.has(wd) ? "chip-soft" : "chip-ghost")} title={byDay.get(wd)?.join(", ") ?? "Closed"} style={{ opacity: byDay.has(wd) ? 1 : .55 }}>
                {WEEKDAYS[wd]}{byDay.has(wd) ? ` ${byDay.get(wd)!.join(" · ")}` : ""}
              </span>
            ))}
          </div>
          {d.bestTime && d.bestTime.length > 1 && (() => {
            const best = [...d.bestTime].sort((a, b) => a.avgWait - b.avgWait)[0];
            return <span class="muted row" style={{ "--gap": "6px" }}><Icon name="sparkles" size={14} /> Usually shortest around {best.hour % 12 || 12} {best.hour < 12 ? "am" : "pm"}</span>;
          })()}
        </div>
      </div>
    </section>
  );
}

function Mini({ label, value }: { label: string; value: string }) {
  return (
    <div style={{ background: "rgb(255 255 255 / .7)", borderRadius: 14, padding: "10px 12px", minWidth: 0 }}>
      <div class="label" style={{ fontSize: ".62rem" }}>{label}</div>
      <div class="display num" style={{ fontSize: "clamp(1rem, 4.2vw, 1.35rem)", lineHeight: 1.2 }}>{value}</div>
    </div>
  );
}

function BookSheet({ data, session, doctor, checkin, onClose }: { data: ClinicPublic; session: SessionCard; doctor: string; checkin: string | null; onClose: () => void }) {
  const me = rememberedPatient();
  const types = data.visitTypes.filter((t) => t.online);
  const [name, setName] = useState(me.name);
  const [phone, setPhone] = useState(me.phone);
  const [typeId, setTypeId] = useState<number | null>(types[0]?.id ?? null);
  const [slot, setSlot] = useState<number | null>(null);
  const [travel, setTravel] = useState<number | null>(checkin ? 0 : null);
  const [otp, setOtp] = useState("");
  const [otpInfo, setOtpInfo] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<ApiError | null>(null);
  const slots = session.slots.filter((s) => s.online);
  const needSlot = session.doctor.queueMode === "slots";

  const submit = async (e: Event) => {
    e.preventDefault();
    setBusy(true); setErr(null);
    try {
      const r = await api<{ publicId: string; token: number }>(`/api/sessions/${session.id}/join`, {
        body: { name, phone, visitTypeId: typeId, slotAt: slot, travelMinutes: travel, otp: otp || undefined, checkinCode: checkin || undefined },
      });
      rememberPatient({ name, phone });
      saveToken({ publicId: r.publicId, token: r.token, clinic: data.clinic.name, clinicSlug: data.clinic.slug, doctor: session.substitute || doctor, date: session.date, savedAt: Date.now(), name });
      toast(`Token ${r.token} confirmed`);
      navigate(`/t/${r.publicId}?new=1`);
    } catch (e) {
      setErr(e as ApiError);
    } finally { setBusy(false); }
  };
  const askOtp = async () => {
    try {
      const r = await api<{ testCode?: string }>("/api/otp", { body: { phone } });
      setOtpInfo(r.testCode ? `Test mode — your code is ${r.testCode}` : "Code sent by SMS.");
    } catch (e) { setErr(e as ApiError); }
  };

  return (
    <Sheet title={`Token for ${session.substitute || doctor}`} onClose={onClose} icon="ticket">
      <form class="stack" style={{ "--gap": "14px" }} onSubmit={submit}>
        <div class="card-flat small" style={{ padding: "10px 12px" }}>
          {dayLabel(session.date, istToday())}, {clock(session.plannedStart)} – {clock(session.plannedEnd)} · {session.status.label}
          {session.newPatientWait && !needSlot ? <> · expected wait <b>{newTokenWait(session)}</b></> : null}
        </div>
        <Field label="Patient's name"><input class="input input-lg" required maxLength={60} value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} placeholder="Full name" autoComplete="name" /></Field>
        <Field label="Mobile number" hint={`Used to find your token again. One number can hold up to ${data.clinic.tokensPerPhone} tokens (family members).`}>
          <input class="input input-lg" required inputMode="tel" maxLength={14} value={phone} onInput={(e) => setPhone((e.target as HTMLInputElement).value)} placeholder="10-digit mobile" autoComplete="tel" />
        </Field>
        {types.length > 1 && (
          <Field label="Reason for visit">
            <div class="row wrap-row" style={{ "--gap": "8px" }}>
              {types.map((t) => (
                <button type="button" key={t.id} class={cx("btn btn-sm", typeId === t.id ? "btn-primary" : "btn-ghost")} onClick={() => setTypeId(t.id)}>{t.name}</button>
              ))}
            </div>
          </Field>
        )}
        {slots.length > 0 && (
          <Field label={needSlot ? "Choose a time" : "Pick a time (optional)"} hint={!needSlot ? "Without a time you join the line in order of booking." : undefined}>
            <div class="row wrap-row" style={{ "--gap": "6px" }}>
              {slots.map((s) => (
                <button type="button" key={s.at} disabled={!s.free} class={cx("btn btn-xs", slot === s.at ? "btn-teal" : "btn-ghost")} style={!s.free ? { textDecoration: "line-through" } : undefined} onClick={() => setSlot(slot === s.at ? null : s.at)}>{s.label}</button>
              ))}
            </div>
          </Field>
        )}
        {!checkin && (
          <Field label="How long does it take you to reach the clinic?" hint="We'll send a “leave now” alert at the right time.">
            <div class="row wrap-row" style={{ "--gap": "6px" }}>
              {[5, 10, 20, 30, 45, 60, 90].map((m) => (
                <button type="button" key={m} class={cx("btn btn-xs", travel === m ? "btn-teal" : "btn-ghost")} onClick={() => setTravel(travel === m ? null : m)}>{mins(m)}</button>
              ))}
            </div>
            <TravelOther value={travel} onChange={setTravel} />
          </Field>
        )}
        {data.clinic.requireOtp && (
          <Field label="Verification code">
            <div class="row"><input class="input" inputMode="numeric" maxLength={6} value={otp} onInput={(e) => setOtp((e.target as HTMLInputElement).value)} placeholder="6-digit code" /><button type="button" class="btn btn-ghost" onClick={askOtp} disabled={phone.length < 10}>Get code</button></div>
            {otpInfo && <span class="hint">{otpInfo}</span>}
          </Field>
        )}
        {err && (
          <div class="error-box">
            {err.message}
            {err.code === "duplicate" && typeof err.data.publicId === "string" && (
              <div class="mt-1"><a class="btn btn-link" href={`/t/${err.data.publicId}`} onClick={() => saveToken({ publicId: err.data.publicId as string, token: 0, clinic: data.clinic.name, clinicSlug: data.clinic.slug, doctor, date: session.date, savedAt: Date.now() })}>Open that token</a></div>
            )}
          </div>
        )}
        <button class="btn btn-coral btn-lg btn-block" disabled={busy || (needSlot && !slot)}>{busy ? <Spinner /> : <Icon name="ticket" size={18} />} {checkin ? "Take token — I'm at the clinic" : "Confirm token"}</button>
        <p class="tiny muted center">No login, no charges. Your name is only shown to the clinic staff.</p>
      </form>
    </Sheet>
  );
}

function LookupSheet({ slug, onClose }: { slug: string; onClose: () => void }) {
  const [phone, setPhone] = useState(rememberedPatient().phone);
  const [res, setRes] = useState<{ publicId: string; token: number; date: string; doctor: string; status: string }[] | null>(null);
  const [err, setErr] = useState("");
  return (
    <Sheet title="Find my token" onClose={onClose} icon="search">
      <form class="stack" onSubmit={async (e) => {
        e.preventDefault(); setErr("");
        try { setRes(await api(`/api/c/${slug}/lookup`, { body: { phone } })); } catch (x) { setErr((x as Error).message); }
      }}>
        <Field label="Mobile number used for the token"><input class="input input-lg" inputMode="tel" value={phone} onInput={(e) => setPhone((e.target as HTMLInputElement).value)} /></Field>
        {err && <div class="error-box">{err}</div>}
        <button class="btn btn-primary btn-block">Search</button>
        {res && (res.length === 0 ? <div class="info-box">No active tokens for this number here.</div> : res.map((t) => (
          <a key={t.publicId} href={`/t/${t.publicId}`} class="card-flat row between" style={{ padding: 12, textDecoration: "none" }}>
            <span><b>Token {t.token}</b> · {t.doctor} · {dayLabel(t.date, istToday())}</span><Icon name="arrowRight" size={16} />
          </a>
        )))}
      </form>
    </Sheet>
  );
}
