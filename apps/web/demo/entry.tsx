import { useEffect, type ComponentType } from "react";
import { createRoot } from "react-dom/client";
import "../app/globals.css";
import { installDemoBackend } from "./backend";
import { navigate, setFromHash, setRoutes, useLocation, hashOf } from "./navigation";

import Home from "../app/page";
import Login from "../app/login/page";
import Invite from "../app/invite/page";
import ResetPassword from "../app/reset-password/page";
import VerifyEmail from "../app/verify-email/page";
import ConfirmAccountRemoval from "../app/confirm-account-removal/page";
import Overview from "../app/dashboard/page";
import Accounts from "../app/dashboard/accounts/page";
import Analytics from "../app/dashboard/analytics/page";
import Billing from "../app/dashboard/billing/page";
import Calendar from "../app/dashboard/calendar/page";
import Carousel from "../app/dashboard/carousel/page";
import Create from "../app/dashboard/create/page";
import ImportLinks from "../app/dashboard/import/page";
import Media from "../app/dashboard/media/page";
import Members from "../app/dashboard/members/page";
import Posts from "../app/dashboard/posts/page";
import PagePosts from "../app/dashboard/page-posts/page";
import Scheduled from "../app/dashboard/scheduled/page";
import Reply from "../app/dashboard/reply/page";
import Security from "../app/dashboard/security/page";
import Admin from "../app/admin/page";

const PAGES: Record<string, ComponentType> = {
  "/": Home, "/login": Login, "/invite": Invite, "/reset-password": ResetPassword, "/verify-email": VerifyEmail, "/confirm-account-removal": ConfirmAccountRemoval,
  "/dashboard": Overview, "/dashboard/accounts": Accounts, "/dashboard/analytics": Analytics, "/dashboard/billing": Billing,
  "/dashboard/calendar": Calendar, "/dashboard/carousel": Carousel, "/dashboard/create": Create, "/dashboard/import": ImportLinks,
  "/dashboard/media": Media, "/dashboard/members": Members, "/dashboard/posts": Posts, "/dashboard/page-posts": PagePosts, "/dashboard/scheduled": Scheduled, "/dashboard/reply": Reply,
  "/dashboard/security": Security, "/admin": Admin,
};
const ROUTES = Object.keys(PAGES);
setRoutes(ROUTES);

// Browser storage can be missing in a sandboxed frame: fall back to memory so sign-in state still works.
try { localStorage.setItem("__t", "1"); localStorage.removeItem("__t"); } catch {
  const mem = new Map<string, string>();
  const store = { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, String(v)), removeItem: (k: string) => void mem.delete(k), clear: () => mem.clear(), key: (i: number) => [...mem.keys()][i] ?? null, get length() { return mem.size; } };
  Object.defineProperty(window, "localStorage", { value: store, configurable: true });
}
// The demo starts signed in to the sample workspace.
localStorage.setItem("sf_access", "demo-access");
localStorage.setItem("sf_refresh", "demo-refresh");
if (!localStorage.getItem("sf_workspace")) localStorage.setItem("sf_workspace", "11111111-1111-4111-8111-111111111111");
installDemoBackend();

// Internal links (<a href="/dashboard/…">) route inside the page instead of leaving it.
document.addEventListener("click", (e) => {
  const a = (e.target as Element | null)?.closest?.("a");
  const href = a?.getAttribute("href");
  if (!a || !href || a.target === "_blank" || e.defaultPrevented || e.metaKey || e.ctrlKey) return;
  if (href.startsWith("/")) { e.preventDefault(); navigate(href, ROUTES); }
}, true);
window.addEventListener("hashchange", () => setFromHash(ROUTES));
setFromHash(ROUTES);

function Banner() {
  return (
    <div style={{ background: "var(--warn-soft)", color: "var(--warn)", borderBottom: "1px solid var(--border)", padding: "7px 14px", fontSize: 13, fontWeight: 600, textAlign: "center" }} role="note">
      Demo with sample data — nothing is sent to Facebook, Instagram, YouTube, TikTok or Meta Ads, and nothing is downloaded. Changes last until you reload.
    </div>
  );
}

function App() {
  const loc = useLocation();
  useEffect(() => { document.title = `adstools demo — ${loc.path}`; }, [loc.path]);
  const Page = PAGES[loc.path] ?? Overview;
  return (<><Banner /><Page key={`${loc.path}#${loc.n}`} /></>);
}
if (!location.hash) { try { history.replaceState(null, "", `${location.pathname}#${hashOf("/dashboard")}`); } catch { /* */ } }
createRoot(document.getElementById("root")!).render(<App />);
