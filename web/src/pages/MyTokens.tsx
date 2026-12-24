import { useEffect, useState } from "preact/hooks";
import { Icon } from "../icons.tsx";
import { api, dayLabel, forgetToken, istToday, nowMs, range, savedPasses, savedTokens, type SavedToken } from "../lib.ts";
import type { TokenView } from "../types.ts";
import { Footer, PublicTopbar, Skeleton } from "../ui.tsx";

/** Tokens remembered on this phone (no login). */
export function MyTokens() {
  const [list, setList] = useState<SavedToken[]>(savedTokens());
  const passes = savedPasses().filter((p) => p.validUntil > nowMs());
  const [live, setLive] = useState<Record<string, TokenView | "gone">>({});
  const today = istToday();
  useEffect(() => {
    list.forEach((t) => {
      api<TokenView>(`/api/t/${t.publicId}`)
        .then((d) => setLive((m) => ({ ...m, [t.publicId]: d })))
        .catch((e) => { if (e.status === 404) setLive((m) => ({ ...m, [t.publicId]: "gone" })); });
    });
  }, [list.length]);
  const active = list.filter((t) => { const d = live[t.publicId]; return d !== "gone" && (!d || ["waiting", "called", "in_consult", "parked"].includes(d.visit.status)); });
  const past = list.filter((t) => !active.includes(t));

  return (
    <>
      <PublicTopbar />
      <main class="wrap stack mt-4" style={{ "--gap": "18px", maxWidth: 720, minHeight: "65vh" }}>
        <div><span class="eyebrow">On this phone</span><h1 class="display h2">My tokens</h1></div>
        {list.length === 0 && passes.length === 0 && (
          <div class="card card-pad empty stack" style={{ alignItems: "center" }}>
            <Icon name="ticket" size={30} />
            <p class="strong" style={{ color: "var(--ink)" }}>No tokens on this phone yet.</p>
            <p class="small">Tokens you take are remembered here. Took one on another phone? Open the clinic and use “Find my token”.</p>
            <a href="/clinics" class="btn btn-primary mt-2"><Icon name="search" size={16} /> Find a clinic</a>
          </div>
        )}
        {passes.map((p) => (
          <a key={p.publicId} href={`/p/${p.publicId}`} class="card card-pad row rise" data-tone="violet" style={{ textDecoration: "none", "--gap": "16px" }}>
            <span class="feature-ico" style={{ width: 54, height: 54 }}><Icon name="flask" size={24} /></span>
            <div class="grow">
              <div class="strong">Report pass · {p.name}</div>
              <div class="small muted">{p.doctor} · {p.clinic} · valid till {new Date(p.validUntil).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" })}</div>
              <div class="small mt-1" style={{ color: "var(--violet)" }}>Reports ready? Tap to come back without waiting in the full line.</div>
            </div>
            <Icon name="chevronRight" class="muted" />
          </a>
        ))}
        {active.map((t) => {
          const d = live[t.publicId] as TokenView | undefined;
          return (
            <a key={t.publicId} href={`/t/${t.publicId}`} class="card card-pad row rise" style={{ textDecoration: "none", "--gap": "16px" }} data-tone={d?.visit.status === "called" ? "coral" : "teal"}>
              <div class="display num" style={{ fontSize: "2.8rem", minWidth: 70, color: "var(--accent)" }}>{d?.visit.token ?? t.token}</div>
              <div class="grow">
                <div class="strong">{t.clinic}</div>
                <div class="small muted">{t.doctor} · {dayLabel(t.date, today)}</div>
                {d ? (
                  <div class="small mt-1">
                    {d.visit.status === "called" ? <b style={{ color: "var(--coral-strong)" }}>It's your turn — go in now</b>
                      : d.visit.status === "waiting" ? <>{d.visit.ahead} ahead · {d.visit.estimate?.minutes !== null && d.visit.estimate ? range(d.visit.estimate.low, d.visit.estimate.high) : d.session.status.label}</>
                      : d.session.status.label}
                  </div>
                ) : <div class="mt-1"><Skeleton h={14} w={140} /></div>}
              </div>
              <Icon name="chevronRight" class="muted" />
            </a>
          );
        })}
        {past.length > 0 && (
          <div class="stack" style={{ "--gap": "8px" }}>
            <div class="label mt-3">Earlier</div>
            {past.map((t) => {
              const d = live[t.publicId];
              return (
                <div key={t.publicId} class="card-flat row between" style={{ padding: "10px 14px" }}>
                  <a href={d === "gone" ? `/c/${t.clinicSlug}` : `/t/${t.publicId}`} class="small" style={{ textDecoration: "none" }}>
                    <b>Token {t.token}</b> · {t.clinic} · {dayLabel(t.date, today)} {d && d !== "gone" ? <span class="muted">· {d.visit.status.replace("_", " ")}</span> : null}
                  </a>
                  <button class="icon-btn" style={{ width: 30, height: 30 }} aria-label="Remove" onClick={() => { forgetToken(t.publicId); setList(savedTokens()); }}><Icon name="x" size={14} /></button>
                </div>
              );
            })}
          </div>
        )}
      </main>
      <Footer />
    </>
  );
}
