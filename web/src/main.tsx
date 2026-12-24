import { options, render } from "preact";

// Preact 11 no longer adds "px" to plain numbers in inline styles ({ height: 8 }). Add it back for every
// property that needs a unit, so all sizes written as numbers keep working.
const UNITLESS = /^(opacity|zIndex|flex|flexGrow|flexShrink|fontWeight|lineHeight|order|zoom|gridRow|gridColumn|animationIterationCount|--.*)$/;
const prevVnode = options.vnode;
options.vnode = (vnode) => {
  const props = vnode.props as { style?: unknown };
  if (props && props.style && typeof props.style === "object") {
    const st = props.style as Record<string, unknown>;
    for (const k in st) if (typeof st[k] === "number" && !UNITLESS.test(k)) st[k] = `${st[k]}px`;
  }
  prevVnode?.(vnode);
};
import { onLink, registerSW, useRoute } from "./lib.ts";
import { applyLargeText, AskHost, OfflineBar, Toasts } from "./ui.tsx";
import { Home, ForClinics } from "./pages/Home.tsx";
import { Clinics } from "./pages/Clinics.tsx";
import { ClinicPage } from "./pages/ClinicPage.tsx";
import { TokenPage } from "./pages/TokenPage.tsx";
import { MyTokens } from "./pages/MyTokens.tsx";
import { PassPage } from "./pages/PassPage.tsx";
import { Display } from "./pages/Display.tsx";
import { StaffLogin, StaffSignup } from "./pages/staff/Auth.tsx";
import { StaffHome } from "./pages/staff/StaffHome.tsx";
import { Desk } from "./pages/staff/Desk.tsx";
import { Cabin } from "./pages/staff/Cabin.tsx";
import { Setup } from "./pages/staff/Setup.tsx";
import { Admin } from "./pages/staff/Admin.tsx";
import { ErrorView } from "./ui.tsx";

function App() {
  const { path, query } = useRoute();
  const m = (re: RegExp) => path.match(re);
  let page;
  let r: RegExpMatchArray | null;
  if (path === "/") page = <Home />;
  else if (path === "/clinics") page = <Clinics />;
  else if (path === "/for-clinics") page = <ForClinics />;
  else if ((r = m(/^\/c\/([\w-]+)\/?$/))) page = <ClinicPage slug={r[1]} checkin={query.get("checkin")} />;
  else if ((r = m(/^\/t\/([\w-]+)\/?$/))) page = <TokenPage publicId={r[1]} checkin={query.get("checkin")} />;
  else if ((r = m(/^\/p\/([\w-]+)\/?$/))) page = <PassPage publicId={r[1]} checkin={query.get("checkin")} />;
  else if (path === "/my") page = <MyTokens />;
  else if ((r = m(/^\/tv\/([\w-]+)\/?$/))) page = <Display slug={r[1]} k={query.get("key") ?? ""} />;
  else if (path === "/staff/login") page = <StaffLogin />;
  else if (path === "/staff/signup") page = <StaffSignup />;
  else if (path === "/staff") page = <StaffHome />;
  else if ((r = m(/^\/staff\/desk\/(\d+)\/?$/))) page = <Desk sessionId={Number(r[1])} />;
  else if ((r = m(/^\/staff\/cabin\/(\d+)\/?$/))) page = <Cabin sessionId={Number(r[1])} />;
  else if (path === "/staff/setup") page = <Setup tab={query.get("tab") ?? "clinic"} clinicParam={query.get("clinic")} />;
  else if (path === "/admin") page = <Admin />;
  else page = <ErrorView error={{ status: 404, message: "This page does not exist." }} />;
  return (
    <div onClick={(e) => onLink(e as unknown as MouseEvent)}>
      <OfflineBar />
      {page}
      <Toasts />
      <AskHost />
    </div>
  );
}

applyLargeText();
render(<App />, document.getElementById("app")!);
registerSW();
