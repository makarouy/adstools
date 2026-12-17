/**
 * Stand-in for "next/navigation" in the demo bundle: one page, hash routing
 * (#dashboard-carousel ↔ /dashboard/carousel). Query strings are kept in
 * memory and mirrored into location.search where the browser allows it.
 */
import { useSyncExternalStore } from "react";

type Loc = { path: string; query: string; n: number };
let loc: Loc = { path: "/dashboard", query: "", n: 0 };
const subs = new Set<() => void>();
const emit = () => subs.forEach((f) => f());

export const hashOf = (path: string) => (path.replace(/^\/+|\/+$/g, "").replace(/\//g, "-") || "home");
export function pathOfHash(hash: string, routes: string[]): string {
  const h = hash.replace(/^#/, "");
  return routes.find((r) => hashOf(r) === h) ?? "/dashboard";
}

export function navigate(href: string, routes: string[]): void {
  const u = new URL(href, "https://demo.invalid");
  const path = routes.includes(u.pathname.replace(/\/$/, "") || "/") ? (u.pathname.replace(/\/$/, "") || "/") : "/dashboard";
  loc = { path, query: u.search.replace(/^\?/, ""), n: loc.n + 1 };
  try { history.replaceState(null, "", `${location.pathname}${loc.query ? "?" + loc.query : ""}#${hashOf(path)}`); } catch { /* sandboxed: keep it in memory */ }
  window.scrollTo(0, 0);
  emit();
}
export function setFromHash(routes: string[]): void {
  const path = pathOfHash(location.hash, routes);
  if (path !== loc.path) { loc = { path, query: "", n: loc.n + 1 }; emit(); }
}
export const useLocation = () => useSyncExternalStore((f) => { subs.add(f); return () => subs.delete(f); }, () => loc, () => loc);

let ROUTES: string[] = [];
export const setRoutes = (r: string[]) => { ROUTES = r; };
/** Demo-only: open a page the way an emailed link would. */
export const openDemoLink = (href: string) => navigate(href, ROUTES);

// One stable object, like Next's router: pages list it in effect dependencies.
const ROUTER = {
  push: (href: string) => navigate(href, ROUTES),
  replace: (href: string) => navigate(href, ROUTES),
  back: () => history.back(),
  forward: () => history.forward(),
  refresh: () => { loc = { ...loc, n: loc.n + 1 }; emit(); },
  prefetch: () => undefined,
};
export function useRouter() { return ROUTER; }
export function usePathname() { return useLocation().path; }
export function useSearchParams() { return new URLSearchParams(useLocation().query); }
export function redirect(href: string) { navigate(href, ROUTES); }
export function notFound() { navigate("/dashboard", ROUTES); }
