import { useState } from "preact/hooks";
import { Icon } from "../../icons.tsx";
import { api, navigate, useApi } from "../../lib.ts";
import { Field, Footer, PublicTopbar, Spinner } from "../../ui.tsx";

/** Sent by the server only for the demo database. */
interface DemoLogins { password: string; accounts: { label: string; login: string }[] }

export function StaffLogin() {
  const [login, setLogin] = useState("");
  const [pw, setPw] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const next = new URLSearchParams(location.search).get("next");
  const demo = useApi<{ demo: DemoLogins | null }>("/api/meta").data?.demo;
  const enter = async (id: string, password: string) => {
    setErr(""); setBusy(true);
    try {
      const r = await api<{ user: { role: string } }>("/api/auth/login", { body: { login: id, password } });
      navigate(next && next.startsWith("/") ? next : r.user.role === "platform_admin" ? "/admin" : "/staff", true);
    } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  };
  return (
    <>
      <PublicTopbar />
      <main class="wrap" style={{ maxWidth: 460, minHeight: "72vh", paddingTop: 48 }}>
        <form class="card card-pad stack rise" style={{ "--gap": "16px", padding: 28 }} onSubmit={(e) => { e.preventDefault(); enter(login, pw); }}>
          <span class="feature-ico"><Icon name="lock" /></span>
          <div><h1 class="display h2">Staff login</h1><p class="muted small">For doctors, reception and clinic owners.</p></div>
          <Field label="Mobile number or e-mail"><input class="input input-lg" autoFocus autoComplete="username" value={login} onInput={(e) => setLogin((e.target as HTMLInputElement).value)} /></Field>
          <Field label="Password"><input class="input input-lg" type="password" autoComplete="current-password" value={pw} onInput={(e) => setPw((e.target as HTMLInputElement).value)} /></Field>
          {err && <div class="error-box">{err}</div>}
          <button class="btn btn-primary btn-lg btn-block" disabled={busy || !login || !pw}>{busy && <Spinner />} Log in</button>
          <p class="small muted center">New clinic? <a href="/staff/signup" class="btn-link">Register here</a> · Forgot password? Ask your clinic owner to reset it.</p>
        </form>
        {demo && (
          <div class="card card-pad stack mt-3" data-tone="amber" style={{ "--gap": "10px" }}>
            <div class="label">Demo accounts: click to log in</div>
            <div class="row wrap-row" style={{ "--gap": "6px" }}>
              {demo.accounts.map((a) => <button key={a.login} type="button" class="btn btn-ghost btn-sm" disabled={busy} title={a.login} onClick={() => enter(a.login, demo.password)}>{a.label}</button>)}
            </div>
            <p class="tiny muted">Made-up clinics on your own computer. Password of every account: <b>{demo.password}</b></p>
          </div>
        )}
      </main>
      <Footer />
    </>
  );
}

export function StaffSignup() {
  const meta = useApi<{ kinds: Record<string, string> }>("/api/meta");
  const [f, setF] = useState<Record<string, string>>({ kind: "single", city: "" });
  const [iAmDoctor, setIAmDoctor] = useState(true);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const set = (k: string) => (e: Event) => setF({ ...f, [k]: (e.target as HTMLInputElement).value });
  const [locating, setLocating] = useState(false);
  return (
    <>
      <PublicTopbar />
      <main class="wrap" style={{ maxWidth: 760, paddingTop: 32 }}>
        <form class="card card-pad stack rise" style={{ "--gap": "18px", padding: 28 }} onSubmit={async (e) => {
          e.preventDefault(); setErr(""); setBusy(true);
          try {
            await api("/api/signup", { body: { ...f, doctorName: iAmDoctor ? f.ownerName : f.doctorName } });
            navigate("/staff/setup?tab=doctors&welcome=1", true);
          } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
        }}>
          <div><span class="eyebrow">Free for clinics</span><h1 class="display h2">Register your clinic</h1><p class="muted">Takes 2 minutes. We check every clinic before patients can see it, so fake clinics can't appear.</p></div>
          <div class="label">Clinic</div>
          <div class="grid grid-2">
            <Field label="Clinic name"><input class="input" required value={f.name ?? ""} onInput={set("name")} placeholder="e.g. Sunrise Clinic" /></Field>
            <Field label="Type of clinic">
              <select class="select" value={f.kind} onChange={set("kind")}>{Object.entries(meta.data?.kinds ?? { single: "Single-doctor clinic" }).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
            </Field>
            <Field label="Area / locality"><input class="input" required value={f.area ?? ""} onInput={set("area")} placeholder="e.g. Kothrud" /></Field>
            <Field label="City"><input class="input" required value={f.city ?? ""} onInput={set("city")} /></Field>
          </div>
          <Field label="Full address"><input class="input" required value={f.address ?? ""} onInput={set("address")} /></Field>
          <div class="grid grid-2">
            <Field label="Clinic phone (shown to patients)"><input class="input" required inputMode="tel" value={f.phone ?? ""} onInput={set("phone")} /></Field>
            <Field label="Map location" hint={f.lat ? `Saved: ${Number(f.lat).toFixed(4)}, ${Number(f.lng).toFixed(4)}` : "Optional — helps patients find you."}>
              <button type="button" class="btn btn-ghost" disabled={locating} onClick={() => {
                if (!navigator.geolocation) return setErr("This device can't share its location.");
                setLocating(true);
                navigator.geolocation.getCurrentPosition((p) => { setF({ ...f, lat: String(p.coords.latitude), lng: String(p.coords.longitude) }); setLocating(false); },
                  () => { setErr("Couldn't get the location. You can skip this."); setLocating(false); }, { timeout: 10000 });
              }}>{locating ? <Spinner /> : <Icon name="pin" size={16} />} I'm at the clinic — use my location</button>
            </Field>
          </div>
          <div class="label mt-2">You</div>
          <div class="grid grid-2">
            <Field label="Your name"><input class="input" required value={f.ownerName ?? ""} onInput={set("ownerName")} /></Field>
            <Field label="Login (mobile number or e-mail)"><input class="input" required value={f.login ?? ""} onInput={set("login")} autoComplete="username" /></Field>
            <Field label="Password" hint="At least 8 characters."><input class="input" type="password" required minLength={8} value={f.password ?? ""} onInput={set("password")} autoComplete="new-password" /></Field>
          </div>
          <label class="check"><input type="checkbox" checked={iAmDoctor} onChange={(e) => setIAmDoctor((e.target as HTMLInputElement).checked)} /> I am also the doctor at this clinic</label>
          <div class="grid grid-2">
            {!iAmDoctor && <Field label="Doctor's name (optional, add more later)"><input class="input" value={f.doctorName ?? ""} onInput={set("doctorName")} placeholder="Dr. …" /></Field>}
            <Field label="Speciality (optional)"><input class="input" value={f.speciality ?? ""} onInput={set("speciality")} placeholder="e.g. General physician" /></Field>
          </div>
          {err && <div class="error-box">{err}</div>}
          <button class="btn btn-teal btn-lg btn-block" disabled={busy}>{busy && <Spinner />} Create clinic account</button>
          <p class="small muted center">Already registered? <a class="btn-link" href="/staff/login">Log in</a></p>
        </form>
      </main>
      <Footer />
    </>
  );
}
