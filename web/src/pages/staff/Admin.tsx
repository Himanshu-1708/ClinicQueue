import { useState } from "preact/hooks";
import { Icon } from "../../icons.tsx";
import { api, useApi } from "../../lib.ts";
import { ask, PageLoading, toast } from "../../ui.tsx";
import { StaffShell } from "./common.tsx";

interface Row {
  id: number; slug: string; name: string; kind: string; area: string; city: string; address: string; phone: string;
  status: string; statusNote: string; createdAt: number; owner: { name: string; login: string } | null; doctors: number;
}

/** Platform admin: check and approve clinics before patients can see them (A-VERIFY). */
export function Admin() {
  return <StaffShell roles={["platform_admin"]}>{() => <Inner />}</StaffShell>;
}

function Inner() {
  const { data, reload } = useApi<Row[]>("/api/admin/clinics");
  const [filter, setFilter] = useState("pending");
  if (!data) return <PageLoading />;
  const list = data.filter((c) => filter === "all" || c.status === filter);
  const setStatus = async (c: Row, status: string) => {
    const note = status === "approved" ? "" : await ask({ title: `${status === "rejected" ? "Reject" : "Suspend"} ${c.name}?`, confirm: status === "rejected" ? "Reject" : "Suspend", danger: true, input: { label: "Reason (shown to the clinic)", required: true } });
    if (note === null) return;
    try { await api(`/api/admin/clinics/${c.id}/status`, { body: { status, note } }); toast(`${c.name}: ${status}`); reload(); } catch (e) { toast((e as Error).message, { error: true }); }
  };
  return (
    <div class="stack" style={{ "--gap": "16px" }}>
      <div><span class="eyebrow">Platform</span><h1 class="display h2">Clinic approvals</h1><p class="muted small">Check each clinic (call the phone number, look up the address) before approving. Only approved clinics are visible to patients.</p></div>
      <div class="tabs">{["pending", "approved", "suspended", "rejected", "all"].map((f) => <button key={f} aria-selected={filter === f} onClick={() => setFilter(f)}>{f[0].toUpperCase() + f.slice(1)} ({f === "all" ? data.length : data.filter((c) => c.status === f).length})</button>)}</div>
      {list.length === 0 && <div class="card card-pad empty">Nothing here.</div>}
      {list.map((c) => (
        <div key={c.id} class="card card-pad stack" style={{ "--gap": "10px" }}>
          <div class="row between wrap-row">
            <div><div class="strong">{c.name} <span class="chip chip-ghost">{c.kind}</span></div><div class="small muted">{c.address}, {c.area}, {c.city} · ☎ {c.phone}</div></div>
            <span class="chip chip-soft" data-tone={c.status === "approved" ? "teal" : c.status === "pending" ? "amber" : "red"}>{c.status}</span>
          </div>
          <div class="small">Owner: <b>{c.owner?.name}</b> ({c.owner?.login}) · {c.doctors} doctor(s) · registered {new Date(c.createdAt).toLocaleDateString("en-IN")}{c.statusNote ? ` · note: ${c.statusNote}` : ""}</div>
          <div class="row wrap-row">
            {c.status !== "approved" && <button class="btn btn-teal btn-sm" onClick={() => setStatus(c, "approved")}><Icon name="check" size={15} /> Approve</button>}
            {c.status === "pending" && <button class="btn btn-danger btn-sm" onClick={() => setStatus(c, "rejected")}>Reject</button>}
            {c.status === "approved" && <button class="btn btn-danger btn-sm" onClick={() => setStatus(c, "suspended")}>Suspend</button>}
            <a class="btn btn-ghost btn-sm" href={`/staff/setup?tab=clinic&clinic=${c.id}`}>Open setup</a>
            <a class="btn btn-ghost btn-sm" href={`/c/${c.slug}`} target="_blank">Patient page</a>
          </div>
        </div>
      ))}
    </div>
  );
}
