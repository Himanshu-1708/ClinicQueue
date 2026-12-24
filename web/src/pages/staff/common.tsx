import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { Icon } from "../../icons.tsx";
import { api, navigate, useApi } from "../../lib.ts";
import type { Me } from "../../types.ts";
import { Field, PageLoading, Sheet, Spinner, toast, Topbar } from "../../ui.tsx";

let meCache: Me | null = null;
export function useMe() {
  const r = useApi<Me>("/api/auth/me");
  if (r.data) meCache = r.data;
  return { me: r.data ?? meCache, loading: r.loading && !meCache, reload: r.reload };
}

/** Page frame for staff screens; sends people to the login page when they are not logged in. */
export function StaffShell({ children, roles, wide }: { children: (me: NonNullable<Me["user"]>, clinic: Me["clinic"]) => ComponentChildren; roles?: string[]; wide?: boolean }) {
  const { me, loading } = useMe();
  const [pw, setPw] = useState(false);
  useEffect(() => {
    if (!loading && me && !me.user) navigate(`/staff/login?next=${encodeURIComponent(location.pathname + location.search)}`, true);
  }, [loading, me?.user?.id]);
  if (loading || !me?.user) return <><Topbar /><PageLoading /></>;
  const u = me.user;
  const allowed = !roles || roles.includes(u.role);
  const links = [
    ...(u.role !== "platform_admin" ? [{ href: "/staff", label: "Today" }] : []),
    ...(u.role === "owner" ? [{ href: "/staff/setup", label: "Clinic setup" }] : []),
    ...(u.role === "platform_admin" ? [{ href: "/admin", label: "Approvals" }] : []),
  ];
  return (
    <>
      <Topbar links={links} right={
        <div class="row" style={{ "--gap": "8px" }}>
          <button class="chip chip-ghost sm-hide" style={{ border: 0, cursor: "pointer" }} title="Change password" onClick={() => setPw(true)}><Icon name="user" size={13} /> {u.name} · {roleLabel(u.role)}</button>
          <button class="icon-btn lg-hide" title="Change password" aria-label="Change password" onClick={() => setPw(true)}><Icon name="lock" size={16} /></button>
          <button class="icon-btn" title="Log out" aria-label="Log out" onClick={async () => { await api("/api/auth/logout", { body: {} }); meCache = null; navigate("/staff/login"); }}><Icon name="logout" size={17} /></button>
        </div>
      } />
      <main class="wrap" style={{ maxWidth: wide ? 1240 : 1100, paddingTop: 18, paddingBottom: 60 }}>
        {me.clinic && me.clinic.status !== "approved" && (
          <div class="info-box row mb" style={{ "--gap": "10px", marginBottom: 16 }}>
            <Icon name="info" size={16} />
            <span>{me.clinic.status === "pending" ? "Your clinic is waiting for approval. You can set everything up and try the queue; patients will see the clinic once it's approved." : `Clinic ${me.clinic.status}${me.clinic.statusNote ? `: ${me.clinic.statusNote}` : ""}.`}</span>
          </div>
        )}
        {allowed ? children(u, me.clinic) : <div class="card card-pad empty">You don't have access to this page.</div>}
      </main>
      {pw && <PasswordSheet onClose={() => setPw(false)} />}
    </>
  );
}

/** Change your own password. All your other logged-in devices are logged out afterwards. */
function PasswordSheet({ onClose }: { onClose: () => void }) {
  const [old, setOld] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const mismatch = again.length > 0 && next !== again;
  return (
    <Sheet title="Change password" onClose={onClose} icon="lock">
      <form class="stack" onSubmit={async (e) => {
        e.preventDefault(); setErr("");
        if (next !== again) return setErr("The two new passwords don't match.");
        setBusy(true);
        try {
          await api("/api/auth/password", { body: { old, new: next } });
          toast("Password changed — please log in again");
          meCache = null;
          navigate("/staff/login", true);
        } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
      }}>
        <Field label="Current password"><input class="input" type="password" required autoComplete="current-password" value={old} onInput={(e) => setOld((e.target as HTMLInputElement).value)} /></Field>
        <Field label="New password" hint="At least 8 characters. Avoid your name or phone number."><input class="input" type="password" required minLength={8} autoComplete="new-password" value={next} onInput={(e) => setNext((e.target as HTMLInputElement).value)} /></Field>
        <Field label="New password again"><input class="input" type="password" required autoComplete="new-password" value={again} onInput={(e) => setAgain((e.target as HTMLInputElement).value)} /></Field>
        {mismatch && <div class="tiny" style={{ color: "var(--red-strong)" }}>The two new passwords don't match yet.</div>}
        {err && <div class="error-box">{err}</div>}
        <button class="btn btn-primary btn-block" disabled={busy || next.length < 8 || mismatch}>{busy && <Spinner />} Change password</button>
        <p class="tiny muted center">You'll be logged out on all devices and log in again with the new password.</p>
      </form>
    </Sheet>
  );
}

export function roleLabel(r: string): string {
  return ({ platform_admin: "Platform admin", owner: "Owner", reception: "Reception", doctor: "Doctor" } as Record<string, string>)[r] ?? r;
}
