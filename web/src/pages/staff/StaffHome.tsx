import { useState } from "preact/hooks";
import { Icon } from "../../icons.tsx";
import { clock, dayLabel, istToday, newTokenWait, useApi, useLive } from "../../lib.ts";
import type { SessionCard } from "../../types.ts";
import { Skeleton, StatusChip } from "../../ui.tsx";
import { StaffShell } from "./common.tsx";

/** Today's sittings for this staff member; pick one to run its queue. */
export function StaffHome() {
  return <StaffShell roles={["owner", "reception", "doctor"]}>{(u, clinic) => <Inner clinicSlug={clinic?.slug ?? ""} owner={u.role === "owner"} doctor={u.role === "doctor"} />}</StaffShell>;
}

function Inner({ clinicSlug, owner, doctor }: { clinicSlug: string; owner: boolean; doctor: boolean }) {
  const [days, setDays] = useState(1);
  const today = istToday();
  const { data, reload, loading } = useApi<SessionCard[]>(`/api/staff/sessions?days=${days}`);
  useLive(clinicSlug ? [`c:${clinicSlug}`] : [], reload);
  return (
    <div class="stack" style={{ "--gap": "18px" }}>
      <div class="row between wrap-row">
        <div><span class="eyebrow">{doctor ? "Doctor" : "Reception"}</span><h1 class="display h2">{days === 1 ? "Today's sittings" : "Next 7 days"}</h1></div>
        <div class="row wrap-row">
          <div class="seg"><button aria-pressed={days === 1} onClick={() => setDays(1)}>Today</button><button aria-pressed={days === 7} onClick={() => setDays(7)}>7 days</button></div>
          {owner && <a href="/staff/setup?tab=display" class="btn btn-ghost btn-sm"><Icon name="tv" size={15} /> TV & QR</a>}
        </div>
      </div>
      {loading && !data ? (
        <div class="grid grid-2">{[0, 1].map((i) => <div key={i} class="card card-pad stack"><Skeleton h={24} w="50%" /><Skeleton h={70} /></div>)}</div>
      ) : data && data.length === 0 ? (
        <div class="card card-pad empty stack" style={{ alignItems: "center" }}>
          <Icon name="calendar" size={28} />
          <p class="strong" style={{ color: "var(--ink)" }}>No sittings {days === 1 ? "today" : "this week"}.</p>
          <p class="small">{owner ? "Add your doctors and their weekly timetable in Clinic setup, or add an extra sitting." : "Ask the clinic owner to set up the timetable."}</p>
          {owner && <a class="btn btn-primary mt-2" href="/staff/setup?tab=doctors">Open clinic setup</a>}
        </div>
      ) : (
        <div class="grid grid-2">
          {data?.map((s, i) => (
            <a key={s.id} href={`/staff/${doctor ? "cabin" : "desk"}/${s.id}`} class={`card card-pad stack rise d${Math.min(5, i + 1)}`} style={{ textDecoration: "none", "--gap": "14px" }}>
              <div class="row between" style={{ alignItems: "flex-start" }}>
                <div>
                  <div class="label">{dayLabel(s.date, today)} · {clock(s.plannedStart)} – {clock(s.plannedEnd)}{s.label ? ` · ${s.label}` : ""}</div>
                  <h2 class="display h3">{s.substitute || s.doctor.name}</h2>
                  {s.substitute && <div class="tiny muted">in place of {s.doctor.name}</div>}
                </div>
                <StatusChip status={s.status} />
              </div>
              <div class="grid grid-3" style={{ "--gap": "8px" }}>
                <div class="stat" style={{ padding: 12 }}><div class="label">Waiting</div><div class="v" style={{ fontSize: "1.5rem" }}>{s.waiting}</div></div>
                <div class="stat" style={{ padding: 12 }}><div class="label">Now</div><div class="v" style={{ fontSize: "1.5rem" }}>{s.nowServing.join(", ") || "—"}</div></div>
                <div class="stat" style={{ padding: 12 }}><div class="label">New wait</div><div class="v" style={{ fontSize: "1.1rem", paddingTop: 6 }}>{newTokenWait(s)}</div></div>
              </div>
              <div class="row between">
                <span class="small muted">{s.booking.tokensLeft !== null ? `${s.booking.tokensLeft} tokens left` : "No token limit"}</span>
                <span class="btn btn-teal btn-sm">{doctor ? "Open my screen" : "Open queue"} <Icon name="arrowRight" size={15} /></span>
              </div>
            </a>
          ))}
        </div>
      )}
    </div>
  );
}
