import { useEffect, useState } from "preact/hooks";
import { Icon } from "../../icons.tsx";
import { api, clock, copyText, istToday, navigate, useApi, WEEKDAYS } from "../../lib.ts";
import { ActionButton, ask, Field, PageLoading, QR, qrSvg, Seg, Sheet, toast } from "../../ui.tsx";
import { roleLabel, StaffShell } from "./common.tsx";

interface Doctor {
  id: number; name: string; speciality: string; kind: string; queue_mode: string; slot_minutes: number; hybrid_walkin_every: number;
  token_limit: number | null; avg_minutes: number; servers: number; active: number; schedule: { weekday: number; start: string; end: string; label: string }[];
}
interface SetupData {
  clinic: { id: number; slug: string; name: string; kind: string; about: string; address: string; area: string; city: string; phone: string; lat: number | null; lng: number | null; status: string; display_key: string; checkinCode: string; settings: Record<string, any> };
  kinds: Record<string, string>;
  doctors: Doctor[];
  visitTypes: { id: number; name: string; minutes: number; quick: number; online: number; active: number }[];
  staff: { id: number; name: string; login: string; role: string; doctor_id: number | null; active: number }[];
  exceptions: { id: number; date: string; kind: string; substitute: string; note: string; doctor: string | null; doctor_id: number | null }[];
  otpAvailable: boolean;
}

const TABS: [string, string, string][] = [
  ["clinic", "Clinic", "building"], ["doctors", "Doctors & timetable", "stethoscope"], ["visits", "Visit types", "list"], ["rules", "Queue rules", "settings"],
  ["leave", "Leave & holidays", "calendar"], ["staff", "Staff", "users"], ["display", "TV & door QR", "tv"], ["reports", "Reports", "chart"], ["activity", "Activity", "clock"],
];

export function Setup({ tab, clinicParam }: { tab: string; clinicParam: string | null }) {
  return <StaffShell roles={["owner", "platform_admin"]}>{() => <SetupInner tab={tab} clinicParam={clinicParam} />}</StaffShell>;
}

function SetupInner({ tab, clinicParam }: { tab: string; clinicParam: string | null }) {
  const q = clinicParam ? `?clinic=${clinicParam}` : "";
  const { data, setData, error } = useApi<SetupData>(`/api/owner/setup${q}`);
  const welcome = new URLSearchParams(location.search).has("welcome");
  if (error && !data) return <div class="error-box">{error.message}</div>;
  if (!data) return <PageLoading />;
  const save = async (path: string, body: unknown, ok = "Saved") => {
    const d = await api<SetupData>(`${path}${q}`, { body });
    setData(d); toast(ok);
  };
  const go = (t: string) => navigate(`/staff/setup?tab=${t}${clinicParam ? `&clinic=${clinicParam}` : ""}`, true);
  return (
    <div class="stack" style={{ "--gap": "18px" }}>
      <div class="row between wrap-row">
        <div><span class="eyebrow">Clinic setup</span><h1 class="display h2">{data.clinic.name}</h1></div>
        <a class="btn btn-ghost btn-sm" href={`/c/${data.clinic.slug}`} target="_blank"><Icon name="eye" size={15} /> See patient page</a>
      </div>
      {welcome && (
        <div class="ok-box stack" style={{ "--gap": "6px" }}>
          <b>Welcome! Three steps to go live:</b>
          <span>1. Add each doctor and their weekly timetable (below). 2. Check the queue rules. 3. Print the door QR and open the TV screen. Patients will see your clinic once it's approved.</span>
        </div>
      )}
      <div class="tabs">{TABS.map(([k, label, ic]) => <button key={k} aria-selected={tab === k} onClick={() => go(k)}><span class="row" style={{ "--gap": "6px" }}><Icon name={ic} size={15} />{label}</span></button>)}</div>
      {tab === "clinic" && <ClinicTab d={data} save={save} />}
      {tab === "doctors" && <DoctorsTab d={data} save={save} q={q} setData={setData} />}
      {tab === "visits" && <VisitsTab d={data} save={save} />}
      {tab === "rules" && <RulesTab d={data} save={save} />}
      {tab === "leave" && <LeaveTab d={data} save={save} q={q} setData={setData} />}
      {tab === "staff" && <StaffTab d={data} save={save} />}
      {tab === "display" && <DisplayTab d={data} />}
      {tab === "reports" && <ReportsTab q={q} />}
      {tab === "activity" && <ActivityTab q={q} />}
    </div>
  );
}

type Save = (path: string, body: unknown, ok?: string) => Promise<void>;

// ------------------------------------------------------------------ clinic info
function ClinicTab({ d, save }: { d: SetupData; save: Save }) {
  const [f, setF] = useState({ ...d.clinic });
  const set = (k: string) => (e: Event) => setF({ ...f, [k]: (e.target as HTMLInputElement).value });
  return (
    <form class="card card-pad stack" style={{ "--gap": "14px" }} onSubmit={(e) => { e.preventDefault(); save("/api/owner/clinic", f).catch((x) => toast(x.message, { error: true })); }}>
      <div class="grid grid-2">
        <Field label="Clinic name"><input class="input" value={f.name} onInput={set("name")} /></Field>
        <Field label="Phone shown to patients"><input class="input" value={f.phone} onInput={set("phone")} /></Field>
        <Field label="Area"><input class="input" value={f.area} onInput={set("area")} /></Field>
        <Field label="City"><input class="input" value={f.city} onInput={set("city")} /></Field>
      </div>
      <Field label="Address"><input class="input" value={f.address} onInput={set("address")} /></Field>
      <Field label="About (optional)" hint="Shown on your clinic page, e.g. facilities, parking, languages spoken."><textarea class="textarea" value={f.about} onInput={set("about")} /></Field>
      <div class="row wrap-row">
        <button type="button" class="btn btn-ghost btn-sm" onClick={() => navigator.geolocation?.getCurrentPosition((p) => { setF({ ...f, lat: p.coords.latitude, lng: p.coords.longitude }); toast("Location set — press Save"); }, () => toast("Couldn't get location", { error: true }))}><Icon name="pin" size={15} /> Use my current location</button>
        <span class="small muted">{f.lat ? `${Number(f.lat).toFixed(4)}, ${Number(f.lng).toFixed(4)}` : "No map location"}</span>
      </div>
      <button class="btn btn-primary" style={{ alignSelf: "flex-start" }}>Save</button>
    </form>
  );
}

// ------------------------------------------------------------------ doctors + timetable
function DoctorsTab({ d, save, q, setData }: { d: SetupData; save: Save; q: string; setData: (x: SetupData) => void }) {
  const [edit, setEdit] = useState<Partial<Doctor> | null>(null);
  const [sched, setSched] = useState<Doctor | null>(null);
  const [extra, setExtra] = useState<Doctor | null>(null);
  return (
    <div class="stack" style={{ "--gap": "12px" }}>
      {d.doctors.length === 0 && <div class="card card-pad empty">No doctors yet. Add the first one.</div>}
      {d.doctors.map((doc) => (
        <div key={doc.id} class="card card-pad stack" style={{ "--gap": "12px", opacity: doc.active ? 1 : .6 }}>
          <div class="row between wrap-row">
            <div class="row" style={{ "--gap": "12px" }}>
              <span class="feature-ico"><Icon name={doc.kind === "counter" ? "flask" : "stethoscope"} /></span>
              <div>
                <div class="strong">{doc.name} {!doc.active && <span class="chip chip-ghost">inactive</span>}</div>
                <div class="small muted">{[doc.speciality, ({ tokens: "Tokens (first come)", slots: `Time slots of ${doc.slot_minutes} min`, hybrid: `Slots of ${doc.slot_minutes} min + walk-in gaps` } as Record<string, string>)[doc.queue_mode], `~${doc.avg_minutes} min per patient`, doc.token_limit ? `max ${doc.token_limit} tokens` : "", doc.servers > 1 ? `${doc.servers} doctors share the queue` : ""].filter(Boolean).join(" · ")}</div>
              </div>
            </div>
            <div class="row wrap-row">
              <button class="btn btn-ghost btn-sm" onClick={() => setEdit(doc)}><Icon name="edit" size={15} /> Edit</button>
              <button class="btn btn-ghost btn-sm" onClick={() => setSched(doc)}><Icon name="calendar" size={15} /> Timetable</button>
              <button class="btn btn-ghost btn-sm" onClick={() => setExtra(doc)}><Icon name="plus" size={15} /> Extra sitting</button>
            </div>
          </div>
          <div class="row wrap-row" style={{ "--gap": "6px" }}>
            {doc.schedule.length === 0 ? <span class="chip chip-soft" data-tone="amber"><Icon name="alert" size={13} /> No timetable yet — patients can't book</span> :
              doc.schedule.map((s, i) => <span key={i} class="chip chip-soft">{WEEKDAYS[s.weekday]} {s.start}–{s.end}{s.label ? ` · ${s.label}` : ""}</span>)}
          </div>
        </div>
      ))}
      <button class="btn btn-teal" style={{ alignSelf: "flex-start" }} onClick={() => setEdit({ queue_mode: "tokens", kind: d.clinic.kind === "lab" ? "counter" : "doctor", slot_minutes: 15, avg_minutes: 8, servers: 1, hybrid_walkin_every: 2 })}><Icon name="plus" size={16} /> Add doctor / counter</button>
      {edit && <DoctorSheet doc={edit} onClose={() => setEdit(null)} onSave={async (body) => { await save("/api/owner/doctor", body); setEdit(null); }} />}
      {sched && <ScheduleSheet doc={sched} onClose={() => setSched(null)} onSave={async (rows) => { const r = await api<SetupData>(`/api/owner/doctor/${sched.id}/schedule${q}`, { body: { rows } }); setData(r); toast("Timetable saved"); setSched(null); }} />}
      {extra && <ExtraSheet doc={extra} onClose={() => setExtra(null)} />}
    </div>
  );
}

function DoctorSheet({ doc, onClose, onSave }: { doc: Partial<Doctor>; onClose: () => void; onSave: (b: Record<string, unknown>) => Promise<void> }) {
  const [f, setF] = useState<Record<string, any>>({
    id: doc.id, name: doc.name ?? "", speciality: doc.speciality ?? "", kind: doc.kind ?? "doctor", queueMode: doc.queue_mode ?? "tokens",
    slotMinutes: doc.slot_minutes ?? 15, hybridWalkinEvery: doc.hybrid_walkin_every ?? 2, tokenLimit: doc.token_limit ?? "", avgMinutes: doc.avg_minutes ?? 8,
    servers: doc.servers ?? 1, active: doc.active === undefined ? true : !!doc.active,
  });
  const [err, setErr] = useState("");
  const set = (k: string) => (e: Event) => setF({ ...f, [k]: (e.target as HTMLInputElement).value });
  return (
    <Sheet title={doc.id ? `Edit ${doc.name}` : "Add doctor / counter"} onClose={onClose} icon="stethoscope" wide>
      <form class="stack" style={{ "--gap": "14px" }} onSubmit={async (e) => { e.preventDefault(); setErr(""); try { await onSave(f); } catch (x) { setErr((x as Error).message); } }}>
        <Seg value={f.kind} onChange={(v) => setF({ ...f, kind: v })} options={[{ value: "doctor", label: "Doctor" }, { value: "counter", label: "Service counter (lab, vaccination…)" }]} />
        <div class="grid grid-2">
          <Field label="Name"><input class="input" required value={f.name} onInput={set("name")} placeholder={f.kind === "doctor" ? "Dr. …" : "Sample collection"} /></Field>
          <Field label="Speciality"><input class="input" value={f.speciality} onInput={set("speciality")} /></Field>
        </div>
        <Field label="How patients are lined up">
          <Seg value={f.queueMode} onChange={(v) => setF({ ...f, queueMode: v })} options={[{ value: "tokens", label: "Tokens" }, { value: "slots", label: "Time slots" }, { value: "hybrid", label: "Slots + walk-ins" }]} />
          <span class="hint">{f.queueMode === "tokens" ? "First come, first served — most clinics." : f.queueMode === "slots" ? "Patients pick a time (appointments)." : "Some slots bookable online, regular gaps kept for walk-ins."}</span>
        </Field>
        <div class="grid grid-3">
          <Field label="Usual minutes per patient" hint="Starting point; the system learns the real time."><input class="input" type="number" min={1} max={120} value={f.avgMinutes} onInput={set("avgMinutes")} /></Field>
          <Field label="Token limit per sitting" hint="Empty = no limit."><input class="input" type="number" min={1} value={f.tokenLimit} onInput={set("tokenLimit")} /></Field>
          <Field label="Doctors sharing this queue"><input class="input" type="number" min={1} max={6} value={f.servers} onInput={set("servers")} /></Field>
          {f.queueMode !== "tokens" && <Field label="Slot length (min)"><input class="input" type="number" min={5} max={120} value={f.slotMinutes} onInput={set("slotMinutes")} /></Field>}
          {f.queueMode === "hybrid" && <Field label="Walk-in gap after every … slots"><input class="input" type="number" min={1} max={10} value={f.hybridWalkinEvery} onInput={set("hybridWalkinEvery")} /></Field>}
        </div>
        {doc.id && <label class="check"><input type="checkbox" checked={f.active} onChange={(e) => setF({ ...f, active: (e.target as HTMLInputElement).checked })} /> Active (shown to patients)</label>}
        {err && <div class="error-box">{err}</div>}
        <button class="btn btn-primary">Save</button>
      </form>
    </Sheet>
  );
}

function ScheduleSheet({ doc, onClose, onSave }: { doc: Doctor; onClose: () => void; onSave: (rows: unknown[]) => Promise<void> }) {
  const [rows, setRows] = useState(doc.schedule.map((r) => ({ ...r })));
  const [err, setErr] = useState("");
  const add = (wd: number) => setRows([...rows, { weekday: wd, start: rows.find((r) => r.weekday === wd) ? "18:00" : "10:00", end: rows.find((r) => r.weekday === wd) ? "21:00" : "13:00", label: rows.find((r) => r.weekday === wd) ? "Evening" : "Morning" }]);
  const copyMon = () => {
    const mon = rows.filter((r) => r.weekday === 1);
    if (!mon.length) return toast("Add Monday's sittings first", { error: true });
    setRows([...rows.filter((r) => r.weekday === 1 || r.weekday === 0), ...[2, 3, 4, 5, 6].flatMap((wd) => mon.map((m) => ({ ...m, weekday: wd })))]);
  };
  return (
    <Sheet title={`Weekly timetable — ${doc.name}`} onClose={onClose} icon="calendar" wide>
      <div class="stack" style={{ "--gap": "10px" }}>
        <p class="small muted">Add one row per sitting (e.g. morning and evening). Visiting doctors: only add their days. Future sittings without patients are updated; sittings that already have patients stay as they are.</p>
        <button class="btn btn-ghost btn-sm" style={{ alignSelf: "flex-start" }} onClick={copyMon}><Icon name="copy" size={14} /> Copy Monday to Tue–Sat</button>
        {[1, 2, 3, 4, 5, 6, 0].map((wd) => (
          <div key={wd} class="card-flat row wrap-row" style={{ padding: "10px 12px", alignItems: "center" }}>
            <span class="strong" style={{ width: 44 }}>{WEEKDAYS[wd]}</span>
            <div class="stack grow" style={{ "--gap": "6px" }}>
              {rows.map((r, i) => r.weekday !== wd ? null : (
                <div key={i} class="row wrap-row" style={{ "--gap": "6px" }}>
                  <input class="input" type="time" style={{ width: 130 }} value={r.start} onInput={(e) => { const n = [...rows]; n[i] = { ...r, start: (e.target as HTMLInputElement).value }; setRows(n); }} />
                  <span class="muted">to</span>
                  <input class="input" type="time" style={{ width: 130 }} value={r.end} onInput={(e) => { const n = [...rows]; n[i] = { ...r, end: (e.target as HTMLInputElement).value }; setRows(n); }} />
                  <input class="input" style={{ width: 120 }} placeholder="Label" value={r.label} onInput={(e) => { const n = [...rows]; n[i] = { ...r, label: (e.target as HTMLInputElement).value }; setRows(n); }} />
                  <button class="icon-btn" aria-label="Remove" onClick={() => setRows(rows.filter((_, j) => j !== i))}><Icon name="trash" size={15} /></button>
                </div>
              ))}
              {!rows.some((r) => r.weekday === wd) && <span class="small muted">Closed</span>}
            </div>
            <button class="btn btn-ghost btn-xs" onClick={() => add(wd)}><Icon name="plus" size={13} /> Sitting</button>
          </div>
        ))}
        {err && <div class="error-box">{err}</div>}
        <button class="btn btn-primary" onClick={async () => { setErr(""); try { await onSave(rows); } catch (x) { setErr((x as Error).message); } }}>Save timetable</button>
      </div>
    </Sheet>
  );
}

function ExtraSheet({ doc, onClose }: { doc: Doctor; onClose: () => void }) {
  const [f, setF] = useState({ date: istToday(), start: "10:00", end: "13:00", label: "Extra sitting" });
  const [err, setErr] = useState("");
  return (
    <Sheet title={`Extra sitting — ${doc.name}`} onClose={onClose} icon="plus">
      <form class="stack" onSubmit={async (e) => {
        e.preventDefault(); setErr("");
        try { await api("/api/owner/extra-session", { body: { doctorId: doc.id, ...f } }); toast("Extra sitting added"); onClose(); } catch (x) { setErr((x as Error).message); }
      }}>
        <p class="small muted">For a one-time sitting outside the weekly timetable (e.g. a Sunday camp).</p>
        <div class="grid grid-3">
          <Field label="Date"><input class="input" type="date" value={f.date} min={istToday()} onInput={(e) => setF({ ...f, date: (e.target as HTMLInputElement).value })} /></Field>
          <Field label="From"><input class="input" type="time" value={f.start} onInput={(e) => setF({ ...f, start: (e.target as HTMLInputElement).value })} /></Field>
          <Field label="To"><input class="input" type="time" value={f.end} onInput={(e) => setF({ ...f, end: (e.target as HTMLInputElement).value })} /></Field>
        </div>
        <Field label="Label"><input class="input" value={f.label} onInput={(e) => setF({ ...f, label: (e.target as HTMLInputElement).value })} /></Field>
        {err && <div class="error-box">{err}</div>}
        <button class="btn btn-primary">Add sitting</button>
      </form>
    </Sheet>
  );
}

// ------------------------------------------------------------------ visit types
function VisitsTab({ d, save }: { d: SetupData; save: Save }) {
  const [edit, setEdit] = useState<Record<string, any> | null>(null);
  return (
    <div class="card card-pad stack" style={{ "--gap": "12px" }}>
      <p class="small muted">Reasons for visiting and their usual length. The wait estimate uses these until it has learned the real times. <b>Quick</b> visits (like showing reports) can be slotted in between regular patients — see Queue rules.</p>
      <table class="table">
        <thead><tr><th>Visit</th><th>Usual minutes</th><th>Quick</th><th>Online</th><th></th></tr></thead>
        <tbody>
          {d.visitTypes.map((t) => (
            <tr key={t.id} style={{ opacity: t.active ? 1 : .5 }}>
              <td class="strong">{t.name}</td><td>{t.minutes}</td><td>{t.quick ? "Yes" : "—"}</td><td>{t.online ? "Yes" : "Desk only"}</td>
              <td><button class="btn btn-ghost btn-xs" onClick={() => setEdit({ ...t, quick: !!t.quick, online: !!t.online, active: !!t.active })}>Edit</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <button class="btn btn-teal btn-sm" style={{ alignSelf: "flex-start" }} onClick={() => setEdit({ name: "", minutes: 10, quick: false, online: true, active: true })}><Icon name="plus" size={15} /> Add visit type</button>
      {edit && (
        <Sheet title={edit.id ? "Edit visit type" : "Add visit type"} onClose={() => setEdit(null)} icon="list">
          <form class="stack" onSubmit={async (e) => { e.preventDefault(); try { await save("/api/owner/visit-type", edit); setEdit(null); } catch (x) { toast((x as Error).message, { error: true }); } }}>
            <Field label="Name"><input class="input" required value={edit.name} onInput={(e) => setEdit({ ...edit, name: (e.target as HTMLInputElement).value })} /></Field>
            <Field label="Usual minutes"><input class="input" type="number" min={1} value={edit.minutes} onInput={(e) => setEdit({ ...edit, minutes: (e.target as HTMLInputElement).value })} /></Field>
            <label class="check"><input type="checkbox" checked={edit.quick} onChange={(e) => setEdit({ ...edit, quick: (e.target as HTMLInputElement).checked })} /> Quick visit (can be slotted in between)</label>
            <label class="check"><input type="checkbox" checked={edit.online} onChange={(e) => setEdit({ ...edit, online: (e.target as HTMLInputElement).checked })} /> Patients may choose it online</label>
            {edit.id && <label class="check"><input type="checkbox" checked={edit.active} onChange={(e) => setEdit({ ...edit, active: (e.target as HTMLInputElement).checked })} /> Active</label>}
            <button class="btn btn-primary">Save</button>
          </form>
        </Sheet>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ queue rules
function RulesTab({ d, save }: { d: SetupData; save: Save }) {
  const [s, setS] = useState<Record<string, any>>({ ...d.clinic.settings });
  useEffect(() => setS({ ...d.clinic.settings }), [d]);
  const num = (k: string, label: string, hint: string, min: number, max: number, step = 1) => (
    <Field label={label} hint={hint}><input class="input" type="number" min={min} max={max} step={step} value={s[k]} onInput={(e) => setS({ ...s, [k]: Number((e.target as HTMLInputElement).value) })} /></Field>
  );
  return (
    <form class="stack" style={{ "--gap": "14px" }} onSubmit={(e) => { e.preventDefault(); save("/api/owner/settings", s, "Queue rules saved").catch((x) => toast(x.message, { error: true })); }}>
      <div class="card card-pad stack" style={{ "--gap": "14px" }}>
        <div class="label">Online tokens</div>
        <label class="check"><input type="checkbox" checked={s.remote_booking} onChange={(e) => setS({ ...s, remote_booking: (e.target as HTMLInputElement).checked })} /> Patients can take tokens from home</label>
        <div class="grid grid-3">
          {num("booking_opens_hours", "Online booking opens (hours before)", "e.g. 14 = the evening before a morning sitting", 0, 168)}
          {num("remote_share", "Share of tokens for online (0–1)", "With a token limit: the rest stays for walk-ins. 0.6 = 60%", 0, 1, 0.05)}
          {num("tokens_per_phone", "Tokens per mobile number", "For family members", 1, 10)}
        </div>
      </div>
      <div class="card card-pad stack" style={{ "--gap": "14px" }}>
        <div class="label">Missed turns</div>
        <div class="grid grid-3">
          {num("grace_minutes", "Grace minutes after calling", "Shown to staff before “Not here”", 0, 60)}
          {num("move_back_places", "Moved back by (places)", "When not present", 0, 50)}
          {num("max_misses", "Misses before closing token", "", 1, 5)}
        </div>
        <Field label="Online patient not checked in when their turn comes">
          <Seg value={s.not_arrived} onChange={(v) => setS({ ...s, not_arrived: v })} options={[{ value: "call", label: "Call anyway (staff decides)" }, { value: "pass", label: "Pass over automatically (counts as a miss)" }]} />
        </Field>
      </div>
      <div class="card card-pad stack" style={{ "--gap": "14px" }}>
        <div class="label">Fairness</div>
        <Field label="Priority patients (elderly, pregnant, disabled)">
          <Seg value={s.priority_mode} onChange={(v) => setS({ ...s, priority_mode: v })} options={[{ value: "after", label: "After a few patients" }, { value: "front", label: "Straight to the front" }]} />
        </Field>
        <div class="grid grid-3">
          {s.priority_mode === "after" && num("priority_after", "…after how many patients", "", 0, 20)}
          {num("quick_every", "One quick visit after every … patients", "0 = off. Quick = e.g. showing reports", 0, 20)}
          {num("park_return_after", "Back from a test: goes in after … patients", "0 = straight next", 0, 10)}
        </div>
        <div class="label mt-2">Come back with report (report pass)</div>
        <div class="grid grid-3">
          {num("report_pass_days", "Pass valid for (days)", "Doctor's leave days are added back", 1, 60)}
          {num("report_after", "Returning with reports: goes in after … patients", "0 = straight next", 0, 20)}
        </div>
      </div>
      <div class="card card-pad stack" style={{ "--gap": "14px" }}>
        <div class="label">Day & alerts</div>
        <Field label="Patients still waiting when a sitting ends / doctor leaves">
          <Seg value={s.leftover} onChange={(v) => setS({ ...s, leftover: v })} options={[{ value: "carry", label: "Move to next sitting, at the front" }, { value: "cancel", label: "Cancel and tell them" }]} />
        </Field>
        <Field label="Token numbers">
          <Seg value={s.token_reset} onChange={(v) => setS({ ...s, token_reset: v })} options={[{ value: "session", label: "Restart every sitting" }, { value: "day", label: "Continue through the day" }]} />
        </Field>
        <div class="grid grid-3">
          {num("noarrive_minutes", "“Arrival not confirmed” after (min)", "If nobody marks the doctor as arrived", 5, 120)}
          <Field label="Alert when this many are ahead" hint="Comma separated, e.g. 10, 3"><input class="input" value={(s.alert_ahead ?? []).join(", ")} onInput={(e) => setS({ ...s, alert_ahead: (e.target as HTMLInputElement).value.split(",").map((x) => Number(x.trim())).filter((x) => x > 0) })} /></Field>
        </div>
        <div class="grid grid-3">
          {num("retention_days", "Erase patients' names & phone numbers after (days)", "30–730. Visit times stay for reports. India's DPDP Act asks to keep personal data only as long as needed.", 30, 730)}
        </div>
        <label class="check"><input type="checkbox" checked={s.show_names_on_display} onChange={(e) => setS({ ...s, show_names_on_display: (e.target as HTMLInputElement).checked })} /> Show short names on the TV (e.g. “R••• K•••”) — off keeps it to token numbers only</label>
        <label class="check" style={{ opacity: d.otpAvailable ? 1 : .55 }}>
          <input type="checkbox" disabled={!d.otpAvailable} checked={s.require_otp} onChange={(e) => setS({ ...s, require_otp: (e.target as HTMLInputElement).checked })} />
          Verify mobile numbers with an OTP {d.otpAvailable ? "" : "— switched off on this system (SMS would cost money)"}
        </label>
      </div>
      <button class="btn btn-primary" style={{ alignSelf: "flex-start" }}>Save queue rules</button>
    </form>
  );
}

// ------------------------------------------------------------------ leave & holidays
function LeaveTab({ d, save, q, setData }: { d: SetupData; save: Save; q: string; setData: (x: SetupData) => void }) {
  const [f, setF] = useState<Record<string, any>>({ kind: "leave", doctorId: d.doctors[0]?.id ?? "", date: istToday(), to: istToday(), note: "", substitute: "" });
  return (
    <div class="grid grid-2" style={{ alignItems: "start" }}>
      <form class="card card-pad stack" style={{ "--gap": "14px" }} onSubmit={async (e) => {
        e.preventDefault();
        const ok = await ask({ title: "Save and tell patients?", body: f.kind === "substitute" ? "Patients with tokens on those days are told who will see them." : "Sittings on those days close and every patient with a token is told not to come.", confirm: "Save" });
        if (ok === null) return;
        save("/api/owner/exception", f, "Saved — patients told").catch((x) => toast(x.message, { error: true }));
      }}>
        <div class="label">Plan ahead</div>
        <Seg value={f.kind} onChange={(v) => setF({ ...f, kind: v })} options={[{ value: "leave", label: "Doctor on leave" }, { value: "substitute", label: "Substitute doctor" }, { value: "holiday", label: "Clinic holiday" }]} />
        {f.kind !== "holiday" && <Field label="Doctor"><select class="select" value={f.doctorId} onChange={(e) => setF({ ...f, doctorId: (e.target as HTMLSelectElement).value })}>{d.doctors.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>}
        <div class="grid grid-2">
          <Field label="From"><input class="input" type="date" min={istToday()} value={f.date} onInput={(e) => setF({ ...f, date: (e.target as HTMLInputElement).value, to: f.to < (e.target as HTMLInputElement).value ? (e.target as HTMLInputElement).value : f.to })} /></Field>
          <Field label="To"><input class="input" type="date" min={f.date} value={f.to} onInput={(e) => setF({ ...f, to: (e.target as HTMLInputElement).value })} /></Field>
        </div>
        {f.kind === "substitute" && <Field label="Substitute doctor's name"><input class="input" required value={f.substitute} onInput={(e) => setF({ ...f, substitute: (e.target as HTMLInputElement).value })} /></Field>}
        <Field label="Note for patients (optional)"><input class="input" value={f.note} placeholder={f.kind === "holiday" ? "e.g. Diwali" : "e.g. attending a conference"} onInput={(e) => setF({ ...f, note: (e.target as HTMLInputElement).value })} /></Field>
        <button class="btn btn-primary">Save</button>
      </form>
      <div class="card card-pad stack" style={{ "--gap": "10px" }}>
        <div class="label">Coming up</div>
        {d.exceptions.length === 0 && <div class="small muted">Nothing planned.</div>}
        {d.exceptions.map((x) => (
          <div key={x.id} class="card-flat row between" style={{ padding: "10px 12px" }}>
            <div class="small"><b>{x.date}</b> · {x.kind === "holiday" ? "Clinic holiday" : x.kind === "leave" ? `${x.doctor} on leave` : `${x.substitute} instead of ${x.doctor}`}{x.note ? ` · ${x.note}` : ""}</div>
            <ActionButton class="icon-btn" title="Remove" run={async () => { const r = await api<SetupData>(`/api/owner/exception/${x.id}${q}`, { method: "DELETE" }); setData(r); toast("Removed — sitting reopened"); }}><Icon name="trash" size={15} /></ActionButton>
          </div>
        ))}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ staff
function StaffTab({ d, save }: { d: SetupData; save: Save }) {
  const [edit, setEdit] = useState<Record<string, any> | null>(null);
  return (
    <div class="card card-pad stack" style={{ "--gap": "12px" }}>
      <p class="small muted"><b>Reception</b> runs all queues. <b>Doctor</b> runs only their own queue (or all, if no doctor is linked). <b>Owner</b> can also change setup.</p>
      <table class="table">
        <thead><tr><th>Name</th><th>Login</th><th>Role</th><th></th></tr></thead>
        <tbody>
          {d.staff.map((u) => (
            <tr key={u.id} style={{ opacity: u.active ? 1 : .5 }}>
              <td class="strong">{u.name}</td><td>{u.login}</td>
              <td>{roleLabel(u.role)}{u.doctor_id ? ` · ${d.doctors.find((x) => x.id === u.doctor_id)?.name ?? ""}` : ""}{!u.active ? " (off)" : ""}</td>
              <td><button class="btn btn-ghost btn-xs" onClick={() => setEdit({ ...u, doctorId: u.doctor_id ?? "", active: !!u.active, password: "" })}>Edit</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <button class="btn btn-teal btn-sm" style={{ alignSelf: "flex-start" }} onClick={() => setEdit({ name: "", login: "", role: "reception", doctorId: "", password: "", active: true })}><Icon name="plus" size={15} /> Add staff member</button>
      {edit && (
        <Sheet title={edit.id ? `Edit ${edit.name}` : "Add staff member"} onClose={() => setEdit(null)} icon="users">
          <form class="stack" onSubmit={async (e) => { e.preventDefault(); try { await save("/api/owner/staff", edit); setEdit(null); } catch (x) { toast((x as Error).message, { error: true }); } }}>
            <Field label="Name"><input class="input" required value={edit.name} onInput={(e) => setEdit({ ...edit, name: (e.target as HTMLInputElement).value })} /></Field>
            {!edit.id && <Field label="Login (mobile or e-mail)"><input class="input" required value={edit.login} onInput={(e) => setEdit({ ...edit, login: (e.target as HTMLInputElement).value })} /></Field>}
            <Field label="Role"><Seg value={edit.role} onChange={(v) => setEdit({ ...edit, role: v })} options={[{ value: "reception", label: "Reception" }, { value: "doctor", label: "Doctor" }, { value: "owner", label: "Owner" }]} /></Field>
            {edit.role === "doctor" && <Field label="Linked doctor"><select class="select" value={edit.doctorId} onChange={(e) => setEdit({ ...edit, doctorId: (e.target as HTMLSelectElement).value })}><option value="">All doctors</option>{d.doctors.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></Field>}
            <Field label={edit.id ? "New password (leave empty to keep)" : "Password"} hint="At least 8 characters."><input class="input" type="password" required={!edit.id} value={edit.password} onInput={(e) => setEdit({ ...edit, password: (e.target as HTMLInputElement).value })} autoComplete="new-password" /></Field>
            {edit.id && <label class="check"><input type="checkbox" checked={edit.active} onChange={(e) => setEdit({ ...edit, active: (e.target as HTMLInputElement).checked })} /> Can log in</label>}
            <button class="btn btn-primary">Save</button>
          </form>
        </Sheet>
      )}
    </div>
  );
}

// ------------------------------------------------------------------ TV + door QR
function DisplayTab({ d }: { d: SetupData }) {
  const tv = `${location.origin}/tv/${d.clinic.slug}?key=${d.clinic.display_key}`;
  const door = `${location.origin}/c/${d.clinic.slug}?checkin=${d.clinic.checkinCode}`;
  const page = `${location.origin}/c/${d.clinic.slug}`;
  const poster = () => {
    const w = window.open("", "_blank");
    if (!w) return toast("Allow pop-ups to print", { error: true });
    w.document.write(`<!doctype html><html><head><title>Door QR — ${d.clinic.name}</title><style>body{font-family:system-ui,sans-serif;text-align:center;color:#0e2a2c;padding:40px}h1{font-size:40px;margin:0}p{font-size:20px}svg{margin:24px auto;display:block}.s{font-size:15px;color:#556}</style></head><body>
      <h1>${d.clinic.name.replace(/</g, "&lt;")}</h1><p><b>Scan to take a token</b> or to check in if you already have one</p>${qrSvg(door, 360)}
      <p>Watch your turn live on your phone — no app, no login.</p><p class="s">Booking from home: ${page.replace(/</g, "&lt;")}</p>
      <script>window.onload=()=>window.print()<\/script></body></html>`);
    w.document.close();
  };
  return (
    <div class="grid grid-2" style={{ alignItems: "start" }}>
      <div class="card card-pad stack" style={{ "--gap": "12px" }}>
        <span class="feature-ico"><Icon name="tv" /></span>
        <h3 class="display h3">Waiting-room TV</h3>
        <p class="small muted">Open this link on any TV, old laptop or tablet with a browser and press “Full screen”. It shows who is being called and who is next, and can announce tokens by voice. Keep the link private.</p>
        <div class="row wrap-row">
          <a class="btn btn-primary btn-sm" href={tv} target="_blank"><Icon name="tv" size={15} /> Open TV screen</a>
          <button class="btn btn-ghost btn-sm" onClick={async () => toast((await copyText(tv)) ? "TV link copied" : "Couldn't copy")}><Icon name="copy" size={15} /> Copy link</button>
        </div>
      </div>
      <div class="card card-pad stack" style={{ "--gap": "12px", alignItems: "flex-start" }}>
        <span class="feature-ico"><Icon name="qr" /></span>
        <h3 class="display h3">Door QR code</h3>
        <p class="small muted">Stick this at the entrance. Patients who scan it at the clinic take a token that is already “arrived”, or check in with the token they booked from home.</p>
        <div class="qr-box"><QR text={door} size={180} /></div>
        <div class="row wrap-row">
          <button class="btn btn-primary btn-sm" onClick={poster}><Icon name="printer" size={15} /> Print poster</button>
          <button class="btn btn-ghost btn-sm" onClick={async () => toast((await copyText(page)) ? "Clinic link copied — share it on WhatsApp" : "Couldn't copy")}><Icon name="share" size={15} /> Copy booking link</button>
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ reports
interface Reports {
  from: string; to: string;
  reportPasses: { given: number; used: number; medianWait: number | null };
  totals: { tokens: number; seen: number; noShows: number; cancelled: number; online: number; walkin: number; qr: number; onlineNoShowRate: number | null; medianWaitInClinic: number | null; avgConsult: number | null; urgent: number };
  estimates: { n: number; within10: number; medianAbsError: number | null; bias: number | null } | null;
  doctors: { id: number; name: string; patients: number; avgConsult: number | null; medianWaitInClinic: number | null; noShows: number; avgLateStart: number | null; sessionsCancelled: number }[];
  byHour: { hour: number; patients: number }[];
  byDate: { date: string; patients: number }[];
}
function ReportsTab({ q }: { q: string }) {
  const [days, setDays] = useState(30);
  const to = istToday();
  const from = new Date(Date.parse(to) - (days - 1) * 86400000).toISOString().slice(0, 10);
  const { data } = useApi<Reports>(`/api/owner/reports${q ? q + "&" : "?"}from=${from}&to=${to}`);
  if (!data) return <PageLoading />;
  const t = data.totals;
  const maxH = Math.max(1, ...data.byHour.map((h) => h.patients));
  const hours = data.byHour.filter((h) => h.hour >= 7 && h.hour <= 22);
  return (
    <div class="stack" style={{ "--gap": "14px" }}>
      <Seg value={days} onChange={setDays} options={[{ value: 7, label: "7 days" }, { value: 30, label: "30 days" }, { value: 90, label: "90 days" }]} />
      <div class="grid grid-4">
        <div class="stat"><div class="label">Patients seen</div><div class="v">{t.seen}</div><div class="tiny muted">{t.tokens} tokens</div></div>
        <div class="stat"><div class="label">Median wait at clinic</div><div class="v">{t.medianWaitInClinic ?? "—"}<span class="small"> min</span></div><div class="tiny muted">from arrival to call</div></div>
        <div class="stat"><div class="label">Avg consultation</div><div class="v">{t.avgConsult ?? "—"}<span class="small"> min</span></div></div>
        <div class="stat"><div class="label">Not present</div><div class="v">{t.noShows}</div><div class="tiny muted">{t.onlineNoShowRate !== null ? `${t.onlineNoShowRate}% of online tokens` : ""}</div></div>
      </div>
      <div class="grid grid-2">
        <div class="card card-pad stack">
          <div class="label">Busiest hours (patients called)</div>
          <div class="bar-chart">{hours.map((h) => <div key={h.hour} class="bar" title={`${h.hour}:00 — ${h.patients}`} style={{ height: `${(h.patients / maxH) * 100}%` }} />)}</div>
          <div class="row between tiny muted">{hours.filter((_, i) => i % 3 === 0).map((h) => <span key={h.hour}>{h.hour % 12 || 12}{h.hour < 12 ? "am" : "pm"}</span>)}</div>
        </div>
        <div class="card card-pad stack" style={{ "--gap": "10px" }}>
          <div class="label">How tokens were taken</div>
          {[["Online from home", t.online], ["QR at the door", t.qr], ["Walk-in at desk", t.walkin]].map(([label, n]) => (
            <div key={label as string}>
              <div class="row between small"><span>{label}</span><b>{n}</b></div>
              <div style={{ height: 8, borderRadius: 99, background: "rgb(14 42 44 / .07)" }}><div style={{ height: 8, borderRadius: 99, background: "var(--teal)", width: `${t.tokens ? ((n as number) / t.tokens) * 100 : 0}%`, transition: "width .6s" }} /></div>
            </div>
          ))}
          <div class="divider" />
          <div class="label">Report passes</div>
          <p class="small"><b>{data.reportPasses.given}</b> given · <b>{data.reportPasses.used}</b> used{data.reportPasses.medianWait !== null ? <> · patients returning with reports waited <b>{data.reportPasses.medianWait} min</b> (median)</> : ""}</p>
          <div class="divider" />
          <div class="label">Wait estimate accuracy</div>
          {data.estimates ? <p class="small"><b>{data.estimates.within10}%</b> of {data.estimates.n} patients were called within 10 min of the time shown when they took the token (typical error {data.estimates.medianAbsError} min{data.estimates.bias !== null ? `, ${data.estimates.bias > 0 ? "a bit later" : "a bit earlier"} on average` : ""}).</p> : <p class="small muted">Not enough data yet.</p>}
        </div>
      </div>
      <div class="card card-pad" style={{ overflowX: "auto" }}>
        <div class="label">By doctor</div>
        <table class="table mt-2">
          <thead><tr><th>Doctor</th><th>Seen</th><th>Avg consult</th><th>Median wait</th><th>Not present</th><th>Avg late start</th><th>Sittings cancelled</th></tr></thead>
          <tbody>{data.doctors.map((x) => <tr key={x.id}><td class="strong">{x.name}</td><td>{x.patients}</td><td>{x.avgConsult ?? "—"} min</td><td>{x.medianWaitInClinic ?? "—"} min</td><td>{x.noShows}</td><td>{x.avgLateStart ?? "—"} min</td><td>{x.sessionsCancelled}</td></tr>)}</tbody>
        </table>
      </div>
    </div>
  );
}

function ActivityTab({ q }: { q: string }) {
  const { data } = useApi<{ at: number; who: string; action: string; detail: string; public_note: string; undone: number }[]>(`/api/owner/audit${q}`);
  if (!data) return <PageLoading />;
  return (
    <div class="card card-pad" style={{ overflowX: "auto" }}>
      <table class="table">
        <thead><tr><th>When</th><th>Who</th><th>What</th></tr></thead>
        <tbody>{data.map((r, i) => (
          <tr key={i} style={{ opacity: r.undone ? .5 : 1 }}>
            <td class="nowrap">{new Date(r.at).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" })} {clock(r.at)}</td>
            <td>{r.who}</td>
            <td>{r.action.replace(/\./g, " › ").replace(/_/g, " ")}{r.public_note ? ` — ${r.public_note}` : ""}{r.undone ? " (undone)" : ""}</td>
          </tr>
        ))}</tbody>
      </table>
    </div>
  );
}
