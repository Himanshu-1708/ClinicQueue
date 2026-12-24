import { useEffect, useState } from "preact/hooks";
import { Icon } from "../icons.tsx";
import { clock, navigate, newTokenWait, useApi, useLive } from "../lib.ts";
import type { Status, Wait } from "../types.ts";
import { Footer, PublicTopbar, Skeleton, Spinner, StatusChip } from "../ui.tsx";

interface ClinicRow {
  slug: string; name: string; kind: string; area: string; city: string; lat: number | null; lng: number | null;
  doctors: { name: string; speciality: string }[];
  today: { doctor: string; status: Status; waiting: number; newPatientWait: Wait | null; eta: number | null; plannedStart: number; plannedEnd: number }[];
}

/** Straight-line distance between two points on Earth (haversine), in km. */
function distanceKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
  return 6371 * 2 * Math.asin(Math.sqrt(a));
}
const fmtKm = (k: number) => (k < 1 ? `${Math.round(k * 1000 / 50) * 50} m` : k < 20 ? `${k.toFixed(1)} km` : `${Math.round(k)} km`);

export function Clinics() {
  const params = new URLSearchParams(location.search);
  const [q, setQ] = useState(params.get("q") ?? "");
  const [kind, setKind] = useState(params.get("kind") ?? "");
  const [query, setQuery] = useState(q);
  useEffect(() => { const t = setTimeout(() => setQuery(q), 250); return () => clearTimeout(t); }, [q]);
  useEffect(() => {
    const p = new URLSearchParams();
    if (query) p.set("q", query);
    if (kind) p.set("kind", kind);
    history.replaceState(null, "", `/clinics${p.toString() ? `?${p}` : ""}`);
  }, [query, kind]);
  const meta = useApi<{ kinds: Record<string, string> }>("/api/meta");
  const list = useApi<ClinicRow[]>(`/api/clinics?q=${encodeURIComponent(query)}&kind=${kind}`);
  useLive((list.data ?? []).slice(0, 30).map((c) => `c:${c.slug}`), list.reload);
  // "near me": sort by straight-line distance from the phone's location (asked only when tapped, never stored)
  const [here, setHere] = useState<{ lat: number; lng: number } | null>(null);
  const [locating, setLocating] = useState(false);
  const [locErr, setLocErr] = useState("");
  const km = (c: ClinicRow) => here && c.lat !== null && c.lng !== null ? distanceKm(here.lat, here.lng, c.lat, c.lng) : null;
  const rows = here ? [...(list.data ?? [])].sort((a, b) => (km(a) ?? 1e9) - (km(b) ?? 1e9)) : list.data;
  const nearMe = () => {
    if (here) { setHere(null); return; }
    if (!navigator.geolocation) { setLocErr("This device can't share its location."); return; }
    setLocating(true); setLocErr("");
    navigator.geolocation.getCurrentPosition(
      (p) => { setHere({ lat: p.coords.latitude, lng: p.coords.longitude }); setLocating(false); },
      () => { setLocErr("Location is off or not allowed — search by area name instead."); setLocating(false); },
      { timeout: 10000, maximumAge: 5 * 60_000 });
  };

  return (
    <>
      <PublicTopbar />
      <main class="wrap stack mt-4" style={{ "--gap": "20px", minHeight: "70vh" }}>
        <div class="stack" style={{ "--gap": "8px" }}>
          <span class="eyebrow">Find a clinic</span>
          <h1 class="display h2">Check the queue before you go</h1>
        </div>
        <div class="search-box" style={{ maxWidth: "none" }}>
          <Icon name="search" size={20} class="muted" />
          <input autoFocus value={q} onInput={(e) => setQ((e.target as HTMLInputElement).value)} placeholder="Clinic, doctor, area or speciality" aria-label="Search" />
          {q && <button class="icon-btn" style={{ border: 0 }} onClick={() => setQ("")} aria-label="Clear"><Icon name="x" size={16} /></button>}
        </div>
        <div class="row wrap-row" style={{ "--gap": "10px" }}>
          <button class={here ? "btn btn-teal btn-sm" : "btn btn-ghost btn-sm"} onClick={nearMe} disabled={locating}>
            {locating ? <Spinner size={15} /> : <Icon name="pin" size={15} />} {here ? "Nearest first ✓" : "Clinics near me"}
          </button>
          {locErr && <span class="small" style={{ color: "var(--amber-strong)" }}>{locErr}</span>}
        </div>
        <div class="tabs">
          <button aria-selected={kind === ""} onClick={() => setKind("")}>All</button>
          {Object.entries(meta.data?.kinds ?? {}).map(([k, label]) => <button key={k} aria-selected={kind === k} onClick={() => setKind(k)}>{label}</button>)}
        </div>
        {list.loading && !list.data ? (
          <div class="grid grid-2">{[0, 1, 2, 3].map((i) => <div key={i} class="card card-pad stack"><Skeleton h={22} w="60%" /><Skeleton h={14} w="40%" /><Skeleton h={60} /></div>)}</div>
        ) : list.data && list.data.length === 0 ? (
          <div class="card card-pad empty">
            <Icon name="search" size={28} class="muted" />
            <p class="mt-2 strong" style={{ color: "var(--ink)" }}>No clinic found{query ? ` for “${query}”` : ""}.</p>
            <p class="small">Try the area name or the doctor's name. If your clinic isn't here yet, tell them about ClinicQueue — it's free for clinics.</p>
          </div>
        ) : (
          <div class="grid grid-2">
            {rows?.map((c, i) => (
              <a key={c.slug} href={`/c/${c.slug}`} class={`card card-pad stack rise d${Math.min(5, i + 1)}`} style={{ textDecoration: "none", "--gap": "12px" }}>
                <div class="row between" style={{ alignItems: "flex-start" }}>
                  <div class="grow">
                    <h3 class="display h3">{c.name}</h3>
                    <div class="small muted row" style={{ "--gap": "6px" }}><Icon name="pin" size={14} /> {c.area}, {c.city} · {meta.data?.kinds[c.kind] ?? c.kind}</div>
                  </div>
                  {km(c) !== null ? <span class="chip chip-soft" data-tone="teal">{fmtKm(km(c)!)}</span> : <Icon name="chevronRight" class="muted" />}
                </div>
                {c.today.length === 0 ? (
                  <div class="card-flat small muted" style={{ padding: "10px 12px" }}>No sittings today{c.doctors.length ? ` · ${c.doctors.map((d) => d.name).join(", ")}` : ""}</div>
                ) : (
                  <div class="stack" style={{ "--gap": "8px" }}>
                    {c.today.slice(0, 3).map((s, j) => (
                      <div key={j} class="card-flat row between" style={{ padding: "10px 12px", "--gap": "10px" }}>
                        <div class="grow" style={{ minWidth: 0 }}>
                          <div class="small strong" style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{s.doctor}</div>
                          <div class="tiny muted">{clock(s.plannedStart)} – {clock(s.plannedEnd)} · {s.waiting} waiting{s.newPatientWait && ["in", "expected", "late", "break"].includes(s.status.code) ? ` · new token ≈ ${newTokenWait(s)}` : ""}</div>
                        </div>
                        <StatusChip status={s.status} />
                      </div>
                    ))}
                  </div>
                )}
              </a>
            ))}
          </div>
        )}
        <div class="card-flat row between wrap-row" style={{ padding: 16 }}>
          <span class="small muted">Lost your token page? Open your clinic and use “Find my token”.</span>
          <button class="btn btn-ghost btn-sm" onClick={() => navigate("/my")}><Icon name="ticket" size={15} /> My tokens</button>
        </div>
      </main>
      <Footer />
    </>
  );
}
