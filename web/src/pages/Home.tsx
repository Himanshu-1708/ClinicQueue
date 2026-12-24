import { useEffect, useState } from "preact/hooks";
import { Icon } from "../icons.tsx";
import { navigate } from "../lib.ts";
import { Footer, PublicTopbar } from "../ui.tsx";

/** Live-looking phone preview: the queue moves, the ring fills, then "It's your turn". */
function PhoneDemo() {
  const [step, setStep] = useState(0);
  useEffect(() => { const i = setInterval(() => setStep((s) => (s + 1) % 7), 2200); return () => clearInterval(i); }, []);
  const mine = 18;
  const serving = 12 + step;
  const ahead = Math.max(0, mine - serving);
  const called = ahead === 0;
  const pct = Math.min(1, step / 6);
  const C = 2 * Math.PI * 70;
  return (
    <div class="phone-mock floaty">
      <div class="phone-screen" data-tone={called ? "coral" : ahead <= 2 ? "amber" : "teal"}>
        <div style={{ padding: "16px 14px 18px" }} class="stack">
          <div class="row between tiny muted"><span class="strong" style={{ color: "var(--ink)" }}>Sunrise Clinic</span><span>Kothrud</span></div>
          <div class="token-hero" style={{ padding: 18, borderRadius: 24 }}>
            <div class="row between">
              <span class="label">Your token</span>
              <span class="chip" style={{ background: "rgb(255 255 255 / .18)", color: "#fff" }}><span class="dot dot-live" /> Doctor is in</span>
            </div>
            <div class="row between mt-2" style={{ alignItems: "center" }}>
              <div class="token-big" style={{ fontSize: "4.6rem" }}>{mine}</div>
              <div class="token-ring" style={{ width: 112, height: 112 }}>
                <svg viewBox="0 0 160 160"><circle class="ring-bg" cx="80" cy="80" r="70" fill="none" stroke-width="12" /><circle class="ring-fg" cx="80" cy="80" r="70" fill="none" stroke-width="12" stroke-linecap="round" stroke-dasharray={C} stroke-dashoffset={C * (1 - pct)} /></svg>
                <div class="ring-center"><div><div class="display" style={{ fontSize: "1.7rem", lineHeight: 1 }}>{called ? "Go" : ahead}</div><div class="tiny" style={{ opacity: .8 }}>{called ? "now" : "ahead"}</div></div></div>
              </div>
            </div>
            <div class="glass mt-2" style={{ padding: "10px 12px" }}>
              <div class="small strong">{called ? "It's your turn — please go in" : `About ${ahead * 6}–${ahead * 6 + 10} min`}</div>
              <div class="tiny" style={{ opacity: .85 }}>Now serving {Math.min(serving, mine)} · Dr. Asha Rao</div>
            </div>
          </div>
          <div class="card" style={{ padding: 12, borderRadius: 18 }}>
            <div class="row" style={{ "--gap": "10px" }}>
              <span class="tl-dot" data-tone={ahead <= 3 ? "amber" : "teal"}><Icon name="bell" size={16} /></span>
              <div class="grow"><div class="small strong">{ahead <= 3 && !called ? "3 patients ahead of you" : called ? "Token 18: it's your turn" : "Doctor has arrived"}</div><div class="tiny muted">Notification sent to your phone</div></div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

const KINDS = [
  ["stethoscope", "Family doctors"], ["users", "Polyclinics"], ["sparkles", "Dental clinics"], ["eye", "Eye clinics"],
  ["heart", "Children's clinics"], ["flask", "Labs & sample collection"], ["walk", "Physiotherapy"], ["hospital", "Visiting consultants"],
];

export function Home() {
  const [q, setQ] = useState("");
  return (
    <>
      <PublicTopbar />
      <main>
        <section class="hero">
          <div class="blob" style={{ width: 420, height: 420, background: "#bfe6d8", top: -120, right: -60 }} />
          <div class="blob" style={{ width: 320, height: 320, background: "#fde3da", bottom: -100, left: -80, animationDelay: "-6s" }} />
          <div class="wrap hero-grid" style={{ position: "relative" }}>
            <div class="stack" style={{ "--gap": "22px" }}>
              <span class="chip chip-soft rise" style={{ alignSelf: "flex-start" }}><span class="dot dot-live" /> Live queues for local clinics</span>
              <h1 class="display h1 rise d1">Know your wait <em style={{ color: "var(--teal)" }}>before</em> you leave home.</h1>
              <p class="lead rise d2">See if the doctor is in, running late or not coming today. Take a token from your phone, watch the queue move live, and get an alert when it's time to go.</p>
              <form class="search-box rise d3" onSubmit={(e) => { e.preventDefault(); navigate(`/clinics${q.trim() ? `?q=${encodeURIComponent(q.trim())}` : ""}`); }}>
                <Icon name="search" size={20} class="muted" />
                <input value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} placeholder="Clinic, doctor, area or speciality" aria-label="Search clinics" />
                <button class="btn btn-primary" type="submit">Find</button>
              </form>
              <div class="row wrap-row rise d4 small muted" style={{ "--gap": "18px" }}>
                <span class="row" style={{ "--gap": "6px" }}><Icon name="checkCircle" size={16} /> Free for patients</span>
                <span class="row" style={{ "--gap": "6px" }}><Icon name="checkCircle" size={16} /> No app to install</span>
                <span class="row" style={{ "--gap": "6px" }}><Icon name="checkCircle" size={16} /> No login needed</span>
              </div>
            </div>
            <div class="rise d2"><PhoneDemo /></div>
          </div>
        </section>

        <div style={{ overflow: "hidden", padding: "6px 0 10px" }} aria-hidden="true">
          <div class="clinic-kinds marquee">
            {[...KINDS, ...KINDS].map(([ic, label], i) => (
              <span key={i} class="chip chip-ghost" style={{ padding: ".55rem 1rem", fontSize: ".85rem" }}><Icon name={ic} size={16} /> {label}</span>
            ))}
          </div>
        </div>

        <section class="section">
          <div class="wrap grid grid-2" style={{ "--gap": "40px", alignItems: "center" }}>
            <div class="stack" style={{ "--gap": "16px" }}>
              <span class="eyebrow">Why this exists</span>
              <h2 class="display h2">A 1.5-hour trip. Then: “Doctor is not coming today.”</h2>
              <p class="lead">Most clinics still run on a register and a receptionist calling names. Patients can't know if the doctor has arrived, how many people are ahead, or whether today's tokens are already full — so they travel, wait, and sometimes go back home without seeing anyone.</p>
              <p class="muted">Big hospitals in China solved this years ago with live queues on the phone. ClinicQueue brings the same idea to the neighbourhood clinic — in a form a busy receptionist can run with one hand.</p>
            </div>
            <div class="grid" style={{ "--gap": "12px" }}>
              {[
                ["teal", "in", "Doctor is in", "Since 10:04 am · 7 waiting · about 35–50 min"],
                ["amber", "clock", "Running late", "Expected at 11:15 am — no need to come early"],
                ["red", "x", "Not available today", "Doctor on leave · booked patients already told"],
                ["slate", "ticket", "Today's tokens full", "Shown before you travel, not at the counter"],
              ].map(([tone, ic, t, d], i) => (
                <div key={t} class={`card card-pad row rise d${i + 1}`} data-tone={tone} style={{ "--gap": "14px", padding: 16 }}>
                  <span class="feature-ico"><Icon name={ic === "in" ? "stethoscope" : ic} /></span>
                  <div class="grow"><div class="strong">{t}</div><div class="small muted">{d}</div></div>
                  <span class="chip chip-soft"><span class={`dot ${ic === "in" ? "dot-live" : ""}`} />{tone === "teal" ? "Live" : "Updated"}</span>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section class="section" style={{ paddingTop: 20 }}>
          <div class="wrap stack" style={{ "--gap": "28px" }}>
            <div class="stack center" style={{ alignItems: "center", "--gap": "10px" }}>
              <span class="eyebrow">For patients</span>
              <h2 class="display h2">Wait at home, not in the waiting room.</h2>
            </div>
            <div class="grid grid-3">
              {[
                ["search", "Check before you go", "Find your clinic and see the doctor's status, people waiting and the wait for a new token — live."],
                ["ticket", "Take a token", "From home or by scanning the QR at the clinic door. Tell us how far you live; we'll say when to leave."],
                ["bell", "Get alerts", "“Leave now”, “3 patients ahead”, “It's your turn” — on your phone, even with the page closed."],
              ].map(([ic, t, d], i) => (
                <div key={t} class={`card card-pad stack rise d${i + 1}`} style={{ "--gap": "12px" }}>
                  <div class="row between"><span class="feature-ico"><Icon name={ic} /></span><span class="display" style={{ fontSize: "2.4rem", color: "rgb(14 42 44 / .12)" }}>0{i + 1}</span></div>
                  <h3 class="h3 display">{t}</h3>
                  <p class="muted">{d}</p>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section class="band section">
          <div class="wrap grid grid-2" style={{ "--gap": "40px", alignItems: "center" }}>
            <div class="stack" style={{ "--gap": "16px" }}>
              <span class="eyebrow" style={{ color: "#7fd1c0" }}>For clinics & doctors</span>
              <h2 class="display h2">Run the whole day from one screen.</h2>
              <p class="muted" style={{ fontSize: "1.05rem" }}>One big “Call next” button. Walk-ins in two taps. Late, break, emergency or leave — one tap tells every patient. A TV screen for the waiting room, and reports that show your busiest hours.</p>
              <div class="row wrap-row">
                <a href="/for-clinics" class="btn btn-coral btn-lg">How it works for clinics <Icon name="arrowRight" size={18} /></a>
                <a href="/staff/signup" class="btn btn-ghost btn-lg" style={{ background: "transparent", color: "var(--cream)", borderColor: "rgb(255 255 255 / .25)" }}>Register your clinic</a>
              </div>
            </div>
            <div class="grid grid-2" style={{ "--gap": "12px" }}>
              {[
                ["megaphone", "Call next", "Patient's phone, TV and voice call-out at once"],
                ["siren", "Emergencies", "Urgent patient goes first — others see why"],
                ["flask", "Sent for a test", "Comes back without a new token"],
                ["undo", "Undo", "Pressed the wrong button? Undo within 2 min"],
                ["tv", "Waiting-room TV", "Any old TV or tablet with a browser"],
                ["chart", "Reports", "Wait times, no-shows, busiest hours"],
              ].map(([ic, t, d]) => (
                <div key={t} style={{ padding: 16, borderRadius: 18, background: "rgb(255 255 255 / .06)", border: "1px solid rgb(255 255 255 / .08)" }}>
                  <Icon name={ic} size={20} />
                  <div class="strong mt-2">{t}</div>
                  <div class="small muted">{d}</div>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section class="section">
          <div class="wrap card card-pad stack center" style={{ alignItems: "center", padding: "48px 24px", "--gap": "16px" }} data-tone="coral">
            <h2 class="display h2">Going to the doctor today?</h2>
            <p class="lead">Check the queue first. It takes ten seconds and might save you two hours.</p>
            <div class="row wrap-row" style={{ justifyContent: "center" }}>
              <a href="/clinics" class="btn btn-primary btn-lg"><Icon name="search" size={18} /> Find your clinic</a>
              <a href="/my" class="btn btn-ghost btn-lg"><Icon name="ticket" size={18} /> My tokens</a>
            </div>
          </div>
        </section>
      </main>
      <Footer />
    </>
  );
}

export function ForClinics() {
  return (
    <>
      <PublicTopbar />
      <main>
        <section class="hero" style={{ paddingBottom: 40 }}>
          <div class="blob" style={{ width: 380, height: 380, background: "#bfe6d8", top: -120, left: -80 }} />
          <div class="wrap stack" style={{ "--gap": "20px", position: "relative", maxWidth: 860 }}>
            <span class="eyebrow rise">For clinics, doctors and receptionists</span>
            <h1 class="display h1 rise d1">A calmer waiting room in one afternoon.</h1>
            <p class="lead rise d2">Patients stop crowding the counter asking “how long?”. They wait at home or nearby and walk in when it's their turn. You keep full control of the order — the system just keeps everyone informed.</p>
            <div class="row wrap-row rise d3">
              <a href="/staff/signup" class="btn btn-primary btn-lg">Register your clinic — free <Icon name="arrowRight" size={18} /></a>
              <a href="/staff/login" class="btn btn-ghost btn-lg">Staff login</a>
            </div>
          </div>
        </section>
        <section class="section" style={{ paddingTop: 20 }}>
          <div class="wrap stack" style={{ "--gap": "26px" }}>
            <h2 class="display h2">Works the way your clinic already works</h2>
            <div class="grid grid-3">
              {[
                ["ticket", "Tokens", "First come, first served — like the register, but live. Walk-ins and online tokens in one line."],
                ["calendar", "Time slots", "For specialists who see patients by appointment: 10:00, 10:15, 10:30…"],
                ["users", "Mixed", "Some slots for booked patients, gaps kept free for walk-ins."],
                ["building", "Many doctors", "Each doctor has an own queue; two doctors can also share one queue."],
                ["flask", "Counters", "Lab sample collection, vaccination or vitals desks use the same queue."],
                ["calendar", "Any timetable", "Morning and evening sittings, visiting days, extra Sunday sittings, holidays."],
              ].map(([ic, t, d]) => (
                <div key={t} class="card card-pad stack" style={{ "--gap": "10px" }}>
                  <span class="feature-ico"><Icon name={ic} /></span>
                  <h3 class="h3 display">{t}</h3>
                  <p class="muted">{d}</p>
                </div>
              ))}
            </div>
            <h2 class="display h2 mt-4">Every real situation is handled</h2>
            <div class="grid grid-2">
              {[
                ["Doctor running late", "Tap “Late by 30 min” — every token holder is told and their wait shifts."],
                ["Doctor not coming", "Enter leave in advance or cancel today's sitting — patients are told before they travel; tokens can move to the next sitting with priority."],
                ["Called to an emergency", "One tap. Patients see “Doctor called away” instead of a wrong estimate."],
                ["Patient not there when called", "Moved back a few places (you choose how many), not thrown out. Second miss closes the token."],
                ["Emergency walks in", "Added at the front. Everyone else sees “1 urgent patient added”, so nobody feels cheated."],
                ["Sent for X-ray / eye drops", "Patient keeps their token and goes in again right after they return."],
                ["Elderly, pregnant, report-showing", "Priority and quick-visit rules you set — applied openly, the same for everyone."],
                ["Wrong button pressed", "Undo within two minutes. Two receptionists can't call the same patient twice."],
                ["Patient without a smartphone", "Add with just a name; print a token slip. The TV and voice call-out tell them when to go in."],
                ["End of the sitting", "Leftover patients move to the next sitting at the front, or are told politely — your choice."],
              ].map(([t, d]) => (
                <div key={t} class="card-flat row" style={{ padding: 16, alignItems: "flex-start", "--gap": "12px" }}>
                  <span class="tl-dot"><Icon name="check" size={16} /></span>
                  <div><div class="strong">{t}</div><div class="small muted">{d}</div></div>
                </div>
              ))}
            </div>
            <div class="card card-pad stack center mt-4" style={{ alignItems: "center", padding: "40px 24px" }} data-tone="teal">
              <h2 class="display h2">Free. No hardware. No SMS charges.</h2>
              <p class="lead">Use the phone or computer you already have. Alerts go to patients' phones as free notifications. Register, add your doctors and timetable, print the door QR — done.</p>
              <a href="/staff/signup" class="btn btn-teal btn-lg mt-2">Register your clinic <Icon name="arrowRight" size={18} /></a>
            </div>
          </div>
        </section>
      </main>
      <Footer />
    </>
  );
}
