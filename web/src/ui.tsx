// Shared building blocks: top bar, sheets, toasts, confirm dialog, form fields, status chips, QR code.

import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import qrcode from "qrcode-generator";
import { BrandMark, Icon } from "./icons.tsx";
import { cx, toneOf, useOnline } from "./lib.ts";

// ------------------------------------------------------------------ top bar
export function Topbar({ links, right }: { links?: { href: string; label: string }[]; right?: ComponentChildren }) {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const f = () => setScrolled(window.scrollY > 6);
    window.addEventListener("scroll", f, { passive: true });
    return () => window.removeEventListener("scroll", f);
  }, []);
  return (
    <header class={cx("topbar no-print", scrolled && "scrolled")}>
      <div class="wrap topbar-in">
        <a href="/" class="brand"><BrandMark /> <span>ClinicQueue</span></a>
        <nav class="nav-links">
          {links?.map((l) => <a key={l.href} href={l.href} class={cx(location.pathname === l.href && "active", "sm-hide")}>{l.label}</a>)}
          <LargeTextButton />
          {right}
        </nav>
      </div>
    </header>
  );
}

/** "Aa" button: bigger text everywhere, for elderly patients; remembered on this device. */
export function applyLargeText() {
  let on = false;
  try { on = localStorage.getItem("cq:large") === "1"; } catch { /* ignore */ }
  document.documentElement.classList.toggle("large-text", on);
}
function LargeTextButton() {
  const [on, setOn] = useState(document.documentElement.classList.contains("large-text"));
  return (
    <button class={cx("icon-btn", on && "tint")} aria-pressed={on} title={on ? "Normal text size" : "Bigger text"} aria-label="Bigger text"
      style={{ fontWeight: 750, fontSize: on ? ".95rem" : ".8rem", width: 38, borderColor: on ? "var(--teal)" : undefined }}
      onClick={() => {
        const v = !on;
        setOn(v);
        try { localStorage.setItem("cq:large", v ? "1" : "0"); } catch { /* ignore */ }
        document.documentElement.classList.toggle("large-text", v);
      }}>Aa</button>
  );
}

export function PublicTopbar() {
  return (
    <Topbar
      links={[{ href: "/clinics", label: "Find a clinic" }, { href: "/my", label: "My tokens" }, { href: "/for-clinics", label: "For clinics" }]}
      right={<a href="/my" class="btn btn-ghost btn-sm lg-hide"><Icon name="ticket" size={16} /> My tokens</a>}
    />
  );
}

export function Footer() {
  return (
    <footer class="footer no-print">
      <div class="wrap row between wrap-row" style={{ "--gap": "18px" }}>
        <div class="row"><BrandMark size={26} /><span class="strong" style={{ color: "var(--ink)" }}>ClinicQueue</span><span>· no more wasted trips to the clinic</span></div>
        <div class="row wrap-row" style={{ "--gap": "16px" }}>
          <a href="/clinics">Find a clinic</a><a href="/for-clinics">For clinics</a><a href="/staff">Staff login</a>
        </div>
      </div>
    </footer>
  );
}

export function OfflineBar() {
  const ok = useOnline();
  if (ok) return null;
  return <div class="offline-bar"><span class="row" style={{ justifyContent: "center", "--gap": "8px" }}><Icon name="wifiOff" size={15} /> You're offline — showing the last update. It will refresh by itself.</span></div>;
}

// ------------------------------------------------------------------ sheet / modal
export function Sheet({ title, onClose, children, wide, icon }: { title: ComponentChildren; onClose: () => void; children: ComponentChildren; wide?: boolean; icon?: string }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    document.addEventListener("keydown", k);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.removeEventListener("keydown", k); document.body.style.overflow = prev; };
  }, []);
  return (
    <div class="backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div class={cx("sheet", wide && "sheet-wide")} role="dialog" aria-modal="true">
        <div class="sheet-head">
          {icon && <span class="feature-ico" style={{ width: 38, height: 38, borderRadius: 12 }}><Icon name={icon} size={18} /></span>}
          <h3 class="display h3 grow">{title}</h3>
          <button class="icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" size={18} /></button>
        </div>
        <div class="sheet-body">{children}</div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ toasts
type Toast = { id: number; text: string; error?: boolean; action?: { label: string; run: () => void } };
let toastList: Toast[] = [];
const toastSubs = new Set<(t: Toast[]) => void>();
let toastId = 0;
export function toast(text: string, opts: { error?: boolean; action?: Toast["action"]; ms?: number } = {}) {
  const t: Toast = { id: ++toastId, text, error: opts.error, action: opts.action };
  toastList = [...toastList.slice(-2), t];
  toastSubs.forEach((f) => f(toastList));
  setTimeout(() => { toastList = toastList.filter((x) => x.id !== t.id); toastSubs.forEach((f) => f(toastList)); }, opts.ms ?? (opts.action ? 7000 : 3800));
}
export function Toasts() {
  const [list, set] = useState<Toast[]>(toastList);
  useEffect(() => { toastSubs.add(set); return () => { toastSubs.delete(set); }; }, []);
  return (
    <div class="toasts" aria-live="polite">
      {list.map((t) => (
        <div key={t.id} class={cx("toast", t.error && "error")}>
          <Icon name={t.error ? "alert" : "checkCircle"} size={17} />
          <span>{t.text}</span>
          {t.action && <button onClick={() => { t.action!.run(); toastList = toastList.filter((x) => x.id !== t.id); toastSubs.forEach((f) => f(toastList)); }}>{t.action.label}</button>}
        </div>
      ))}
    </div>
  );
}

// ------------------------------------------------------------------ confirm / prompt dialog
type Ask = { title: string; body?: string; confirm: string; danger?: boolean; input?: { label: string; placeholder?: string; required?: boolean; value?: string }; resolve: (v: string | null) => void };
let askSet: ((a: Ask | null) => void) | null = null;
/** Promise-based confirm. Returns the typed text ("" if no input) or null if cancelled. */
export function ask(opts: Omit<Ask, "resolve">): Promise<string | null> {
  return new Promise((resolve) => askSet?.({ ...opts, resolve }));
}
export function AskHost() {
  const [a, setA] = useState<Ask | null>(null);
  const [val, setVal] = useState("");
  useEffect(() => { askSet = (x) => { setA(x); setVal(x?.input?.value ?? ""); }; return () => { askSet = null; }; }, []);
  if (!a) return null;
  const close = (v: string | null) => { a.resolve(v); setA(null); };
  return (
    <Sheet title={a.title} onClose={() => close(null)} icon={a.danger ? "alert" : "info"}>
      <form class="stack" onSubmit={(e) => { e.preventDefault(); if (a.input?.required && !val.trim()) return; close(val.trim()); }}>
        {a.body && <p class="muted">{a.body}</p>}
        {a.input && (
          <label class="field"><span>{a.input.label}</span>
            <input class="input" autoFocus value={val} placeholder={a.input.placeholder} onInput={(e) => setVal((e.target as HTMLInputElement).value)} />
          </label>
        )}
        <div class="row mt-2" style={{ justifyContent: "flex-end" }}>
          <button type="button" class="btn btn-ghost" onClick={() => close(null)}>Go back</button>
          <button type="submit" class={cx("btn", a.danger ? "btn-coral" : "btn-primary")} disabled={!!a.input?.required && !val.trim()}>{a.confirm}</button>
        </div>
      </form>
    </Sheet>
  );
}

// ------------------------------------------------------------------ fields
export function Field({ label, hint, children }: { label: ComponentChildren; hint?: ComponentChildren; children: ComponentChildren }) {
  // a <label> belongs to one input; around a set of buttons it would give its own text to the first button
  const first = (Array.isArray(children) ? children[0] : children) as { type?: unknown } | null;
  const inner = <><span>{label}</span>{children}{hint && <span class="hint">{hint}</span>}</>;
  if (first?.type === Seg || first?.type === "div" || first?.type === "button")
    return <div class="field" role="group" aria-label={typeof label === "string" ? label : undefined}>{inner}</div>;
  return <label class="field">{inner}</label>;
}
export function Seg<T extends string | number>({ value, options, onChange }: { value: T; options: { value: T; label: ComponentChildren }[]; onChange: (v: T) => void }) {
  return (
    <div class="seg" role="group">
      {options.map((o) => <button type="button" key={String(o.value)} aria-pressed={o.value === value} onClick={() => onChange(o.value)}>{o.label}</button>)}
    </div>
  );
}

// ------------------------------------------------------------------ status
export function StatusChip({ status, live = true, solid = false }: { status: { code: string; label: string }; live?: boolean; solid?: boolean }) {
  return (
    <span class={cx("chip", solid ? "chip-solid" : "chip-soft")} data-tone={toneOf(status.code)}>
      <span class={cx("dot", live && ["in", "late", "break", "away"].includes(status.code) && "dot-live")} />
      {status.label}
    </span>
  );
}

export function Spinner({ size = 18 }: { size?: number }) {
  return <svg class="spin" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"><path d="M21 12a9 9 0 1 1-6.2-8.6" /></svg>;
}
export function Skeleton({ h = 16, w = "100%", r }: { h?: number; w?: string | number; r?: number }) {
  return <div class="skeleton" style={{ height: h, width: w, borderRadius: r }} />;
}
export function PageLoading() {
  return (
    <div class="wrap wrap-narrow stack mt-4" style={{ "--gap": "14px" }}>
      <Skeleton h={34} w="60%" /><Skeleton h={18} w="40%" /><Skeleton h={180} r={24} /><Skeleton h={120} r={24} />
    </div>
  );
}
export function ErrorView({ error, retry }: { error: { message: string; status?: number }; retry?: () => void }) {
  return (
    <div class="wrap wrap-narrow mt-5">
      <div class="card card-pad stack center" style={{ alignItems: "center" }}>
        <span class="feature-ico" data-tone="red"><Icon name={error.status === 404 ? "search" : "alert"} /></span>
        <h2 class="display h3">{error.status === 404 ? "We couldn't find that" : "Something went wrong"}</h2>
        <p class="muted">{error.message}</p>
        <div class="row">
          {retry && <button class="btn btn-primary" onClick={retry}><Icon name="refresh" size={16} /> Try again</button>}
          <a class="btn btn-ghost" href="/">Home</a>
        </div>
      </div>
    </div>
  );
}

/** A busy-aware button that runs an async action and shows errors as toasts. */
export function ActionButton({ run, children, class: c, disabled, title }: { run: () => Promise<unknown>; children: ComponentChildren; class?: string; disabled?: boolean; title?: string }) {
  const [busy, setBusy] = useState(false);
  return (
    <button class={c} title={title} disabled={disabled || busy} onClick={async () => {
      setBusy(true);
      try { await run(); } catch (e) { toast((e as Error).message, { error: true }); } finally { setBusy(false); }
    }}>
      {busy ? <Spinner size={16} /> : null}{children}
    </button>
  );
}

// ------------------------------------------------------------------ QR code
export function qrSvg(text: string, size: number): string {
  const qr = (qrcode as unknown as (t: number, e: string) => { addData(s: string): void; make(): void; getModuleCount(): number; isDark(r: number, c: number): boolean })(0, "M");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  let d = "";
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-2 -2 ${n + 4} ${n + 4}" width="${size}" height="${size}" shape-rendering="crispEdges"><rect x="-2" y="-2" width="${n + 4}" height="${n + 4}" fill="#fff"/><path d="${d}" fill="#0e2a2c"/></svg>`;
}
export function QR({ text, size = 200 }: { text: string; size?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (ref.current) ref.current.innerHTML = qrSvg(text, size); }, [text, size]);
  return <div ref={ref} style={{ width: size, height: size }} />;
}

/** Print a small paper token slip for a walk-in patient (R-PRINT, P-NOPHONE). */
export function printSlip(o: { clinic: string; doctor: string; token: number; publicId: string; when: string }) {
  const w = window.open("", "_blank", "width=380,height=560");
  if (!w) { toast("Allow pop-ups to print the token slip.", { error: true }); return; }
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  w.document.write(`<!doctype html><html><head><title>Token ${o.token}</title><style>
    body{font-family:system-ui,sans-serif;text-align:center;margin:0;padding:18px;color:#0e2a2c}
    .t{font-size:84px;font-weight:800;line-height:1;margin:8px 0}.s{font-size:13px;color:#445}.b{font-weight:700;font-size:16px}
    svg{margin:10px auto;display:block}@page{margin:6mm}</style></head><body>
    <div class="b">${esc(o.clinic)}</div><div class="s">${esc(o.doctor)} · ${esc(o.when)}</div>
    <div class="s" style="margin-top:12px">YOUR TOKEN</div><div class="t">${o.token}</div>
    ${qrSvg(`${location.origin}/t/${o.publicId}`, 150)}
    <div class="s">Scan to see your wait live on your phone.<br/>Please watch the TV screen for your number.</div>
    <script>window.onload=()=>{window.print();setTimeout(()=>window.close(),400)}<\/script></body></html>`);
  w.document.close();
}

/** Paper report pass for patients without a phone. */
export function printPass(o: { clinic: string; doctor: string; name: string; note: string; validUntil: number; publicId: string }) {
  const w = window.open("", "_blank", "width=380,height=560");
  if (!w) { toast("Allow pop-ups to print the pass.", { error: true }); return; }
  const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  const until = new Date(o.validUntil).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
  w.document.write(`<!doctype html><html><head><title>Report pass</title><style>
    body{font-family:system-ui,sans-serif;text-align:center;margin:0;padding:18px;color:#0e2a2c}
    .t{font-size:26px;font-weight:800;margin:10px 0 4px}.s{font-size:13px;color:#445}.b{font-weight:700;font-size:16px}
    svg{margin:10px auto;display:block}@page{margin:6mm}</style></head><body>
    <div class="b">${esc(o.clinic)}</div><div class="s">${esc(o.doctor)}</div>
    <div class="t">REPORT PASS</div><div class="b">${esc(o.name)}</div>
    ${o.note ? `<div class="s">Tests: ${esc(o.note)}</div>` : ""}
    <div class="s" style="margin-top:8px">Valid till <b>${esc(until)}</b></div>
    ${qrSvg(`${location.origin}/p/${o.publicId}`, 140)}
    <div class="s">Bring this slip with your reports. You will be seen after a few patients — no need to wait in the full line.</div>
    <script>window.onload=()=>{window.print();setTimeout(()=>window.close(),400)}<\/script></body></html>`);
  w.document.close();
}

/** Travel time longer than the buttons (people coming from villages / other towns): hours + minutes, up to 5 h. */
export function TravelOther({ value, onChange }: { value: number | null; onChange: (m: number | null) => void }) {
  const presets = [5, 10, 15, 20, 30, 45, 60, 90, 120];
  const custom = value !== null && !presets.includes(value);
  const [h, setH] = useState(custom && value ? String(Math.floor(value / 60)) : "");
  const [mm, setMm] = useState(custom && value ? String(value % 60) : "");
  const apply = (hs: string, ms: string) => {
    const total = (Number(hs) || 0) * 60 + (Number(ms) || 0);
    onChange(total > 0 ? Math.min(300, total) : null);
  };
  return (
    <div class="row wrap-row small" style={{ "--gap": "6px", alignItems: "center" }}>
      <span class="muted">Other:</span>
      <input class="input" style={{ width: 64, padding: ".4rem .55rem" }} inputMode="numeric" maxLength={1} placeholder="0" value={h}
        onInput={(e) => { const v = (e.target as HTMLInputElement).value.replace(/\D/g, ""); setH(v); apply(v, mm); }} aria-label="Hours" />
      <span class="muted">h</span>
      <input class="input" style={{ width: 64, padding: ".4rem .55rem" }} inputMode="numeric" maxLength={2} placeholder="0" value={mm}
        onInput={(e) => { const v = (e.target as HTMLInputElement).value.replace(/\D/g, ""); setMm(v); apply(h, v); }} aria-label="Minutes" />
      <span class="muted">min</span>
      {custom && <span class="chip chip-soft" data-tone="teal">{Math.floor(value! / 60) ? `${Math.floor(value! / 60)} h ` : ""}{value! % 60 ? `${value! % 60} min` : ""}</span>}
      {(Number(h) || 0) * 60 + (Number(mm) || 0) > 300 && <span class="tiny" style={{ color: "var(--amber-strong)" }}>Max 5 h — for longer trips, book closer to the day</span>}
    </div>
  );
}

/** Rows inside `ref` with a data-flip="key" glide from their old place to their new one when the order changes
 *  (urgent patient inserted, someone moved back). Skipped when the user prefers less motion. */
export function useFlip(ref: { current: HTMLElement | null }, deps: unknown[]) {
  const last = useRef(new Map<string, { x: number; y: number }>());
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const origin = box.getBoundingClientRect();
    const next = new Map<string, { x: number; y: number }>();
    box.querySelectorAll<HTMLElement>("[data-flip]").forEach((el) => {
      const key = el.dataset.flip!;
      const r = el.getBoundingClientRect();
      const pos = { x: r.left - origin.left, y: r.top - origin.top };
      next.set(key, pos);
      const before = last.current.get(key);
      if (reduce || !before) return;
      const dx = before.x - pos.x, dy = before.y - pos.y;
      if (Math.abs(dx) < 2 && Math.abs(dy) < 2) return;
      el.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "translate(0, 0)" }],
        { duration: Math.min(600, 260 + Math.hypot(dx, dy) * 0.6), easing: "cubic-bezier(.2,.8,.2,1)" });
    });
    last.current = next;
  }, deps);
}

/** Number that animates when it changes. */
export function Tick({ value }: { value: string | number }) {
  return <span class="tick-in" key={String(value)}>{value}</span>;
}
