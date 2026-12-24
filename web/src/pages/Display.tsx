import { useEffect, useRef, useState } from "preact/hooks";
import { Icon } from "../icons.tsx";
import { clock, cx, nowMs, syncClock, useApi, useLive, useTick } from "../lib.ts";
import type { Status } from "../types.ts";
import { ErrorView, QR } from "../ui.tsx";

interface DisplayData {
  clinic: { name: string; area: string };
  sessions: {
    id: number; doctor: string; speciality: string; status: Status; rawStatus: string;
    calling: { token: number; name: string; calledAt: number; callCount: number; desk: string }[];
    next: number[]; waiting: number; plannedStart: number; plannedEnd: number; version: number;
  }[];
  serverNow: number;
}

/** Waiting-room TV: who is being called, who is next, doctor status, sound + voice call-out (A-DISPLAY, P-NOPHONE). */
export function Display({ slug, k }: { slug: string; k: string }) {
  const { data, error, reload } = useApi<DisplayData>(`/api/display/${slug}?key=${encodeURIComponent(k)}`);
  useLive([`c:${slug}`], reload);
  useEffect(() => { const i = setInterval(reload, 20000); return () => clearInterval(i); }, []);
  const now = useTick(1000);
  const [sound, setSound] = useState(false);
  const heard = useRef(new Map<string, number>());
  const [fresh, setFresh] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!data) return;
    syncClock(data.serverNow);
    const newly: string[] = [];
    for (const s of data.sessions) for (const c of s.calling) {
      const key = `${s.id}:${c.token}`;
      const seen = heard.current.get(key);
      if (seen === undefined || seen < c.callCount) {
        if (seen !== undefined || nowMs() - c.calledAt < 60_000) newly.push(key);
        heard.current.set(key, c.callCount);
        if (sound && (seen !== undefined || nowMs() - c.calledAt < 60_000)) announce(c.token, c.desk || s.doctor);
      }
    }
    if (newly.length) { setFresh(new Set(newly)); setTimeout(() => setFresh(new Set()), 4500); }
  }, [data]);

  if (error && !data) return <ErrorView error={error} retry={reload} />;
  if (!data) return <div class="tv" />;
  const live = data.sessions.filter((s) => !["cancelled"].includes(s.rawStatus) || s.plannedEnd > now);
  const cols = live.length >= 3 ? 3 : live.length || 1;
  const code = k.slice(0, 8);

  return (
    <div class="tv">
      <div class="row between">
        <div>
          <div style={{ fontSize: "4.2vh", fontWeight: 750, letterSpacing: "-.01em" }}>{data.clinic.name}</div>
          <div style={{ fontSize: "2.2vh", opacity: .65 }}>{data.clinic.area} · Please wait for your token to be called</div>
        </div>
        <div class="row" style={{ "--gap": "2vw" }}>
          <button class="btn btn-ghost btn-sm" style={{ background: "rgb(255 255 255 / .08)", color: "#fff", borderColor: "rgb(255 255 255 / .2)" }}
            onClick={() => { setSound(!sound); if (!sound) announceTest(); }}>
            <Icon name="volume" size={16} /> {sound ? "Sound on" : "Turn on sound"}
          </button>
          <button class="btn btn-ghost btn-sm" style={{ background: "rgb(255 255 255 / .08)", color: "#fff", borderColor: "rgb(255 255 255 / .2)" }} onClick={() => document.documentElement.requestFullscreen?.()}>Full screen</button>
          <div class="display num" style={{ fontSize: "6vh", fontWeight: 600 }}>{clock(now)}</div>
        </div>
      </div>

      {live.length === 0 ? (
        <div class="tv-card grow" style={{ display: "grid", placeItems: "center", fontSize: "4vh", opacity: .7 }}>No doctor sittings today.</div>
      ) : (
        <div class="grid grow" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, "--gap": "2vw" }}>
          {live.map((s) => (
            <div key={s.id} class="stack" style={{ "--gap": "2vh" }}>
              <div class="tv-card">
                <div style={{ fontSize: "3.2vh", fontWeight: 700 }}>{s.doctor}</div>
                <div class="row between" style={{ fontSize: "2.2vh", opacity: .8 }}>
                  <span>{s.speciality}</span>
                  <span class="row" style={{ "--gap": ".6vw", color: s.status.code === "in" ? "#7fe0c8" : ["away", "cancelled", "noshow"].includes(s.status.code) ? "#ff9d8a" : "#ffd27a" }}>
                    <span class="dot dot-live" /> {s.status.label}
                  </span>
                </div>
                {s.status.code !== "in" && <div style={{ fontSize: "2vh", opacity: .7, marginTop: ".6vh" }}>{s.status.detail}</div>}
              </div>
              {s.calling.length ? s.calling.map((c) => (
                <div key={c.token} class={cx("tv-calling", fresh.has(`${s.id}:${c.token}`) && "fresh")} data-tone="coral">
                  <div style={{ fontSize: "2.4vh", fontWeight: 700, textTransform: "uppercase", letterSpacing: ".14em", opacity: .9 }}>Now calling{c.desk ? ` · ${c.desk}` : ""}</div>
                  <div class="tv-token">{c.token}</div>
                  {c.name && <div style={{ fontSize: "2.6vh", opacity: .9 }}>{c.name}</div>}
                </div>
              )) : (
                <div class="tv-card" style={{ minHeight: "22vh", display: "grid", placeItems: "center", fontSize: "3vh", opacity: .6 }}>
                  {s.status.code === "in" ? "Waiting for next call" : s.status.label}
                </div>
              )}
              <div class="tv-card">
                <div style={{ fontSize: "2vh", textTransform: "uppercase", letterSpacing: ".14em", opacity: .6, marginBottom: "1.2vh" }}>Next · {s.waiting} waiting</div>
                <div class="row wrap-row" style={{ "--gap": "1vh" }}>
                  {s.next.length ? s.next.map((t) => <span key={t} class="tv-next">{t}</span>) : <span style={{ fontSize: "2.4vh", opacity: .6 }}>—</span>}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      <div class="row between" style={{ fontSize: "2.1vh", opacity: .85 }}>
        <div class="row" style={{ "--gap": "1.4vw" }}>
          <div style={{ background: "#fff", padding: ".8vh", borderRadius: "1.2vh" }}><QR text={`${location.origin}/c/${slug}?checkin=${code}`} size={Math.round(window.innerHeight * 0.13)} /></div>
          <div><div style={{ fontWeight: 700, fontSize: "2.6vh" }}>Scan to take a token or check in</div><div style={{ opacity: .7 }}>Track your turn live on your phone — no app needed</div></div>
        </div>
        <div style={{ opacity: .5 }}>ClinicQueue</div>
      </div>
    </div>
  );
}

function speak(text: string) {
  try {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "en-IN"; u.rate = 0.92;
    const v = speechSynthesis.getVoices().find((x) => x.lang === "en-IN") ?? speechSynthesis.getVoices().find((x) => x.lang.startsWith("en"));
    if (v) u.voice = v;
    speechSynthesis.speak(u);
  } catch { /* no voice */ }
}
function ding() {
  try {
    const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
    [0, 0.32].forEach((t, i) => {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = i ? 659 : 880; o.type = "sine";
      g.gain.setValueAtTime(0.0001, ctx.currentTime + t);
      g.gain.exponentialRampToValueAtTime(0.4, ctx.currentTime + t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + t + 0.8);
      o.connect(g).connect(ctx.destination); o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.85);
    });
  } catch { /* no audio */ }
}
function announce(token: number, where: string) {
  ding();
  setTimeout(() => speak(`Token number ${token}. Please go to ${where.replace(/^Dr\.?\s/i, "Doctor ")}.`), 900);
}
function announceTest() {
  ding();
  setTimeout(() => speak("Sound is on."), 800);
}
