import { useEffect, useState } from "preact/hooks";
import type { ViewKind } from "./types";

export type Route =
  | { kind: "home" }
  | { kind: "view"; view: ViewKind }
  | { kind: "mirrors" }
  | { kind: "settings" }
  | { kind: "no-project" }
  | { kind: "project"; path: string };

const VIEWS: ViewKind[] = ["ready", "inbox", "due", "waiting", "blocked", "icebox", "done"];

export function parseRoute(pathname: string): Route {
  const clean = pathname.replace(/\/+$/, "") || "/";
  if (clean === "/" || clean === "/home") return { kind: "home" };
  if (clean === "/github" || clean === "/mirrors") return { kind: "mirrors" };
  if (clean === "/settings" || clean === "/devices") return { kind: "settings" };
  if (clean === "/no-project" || clean === "/inbox") return { kind: "no-project" };
  if (clean.startsWith("/project/")) {
    const raw = clean.slice("/project/".length);
    const decoded = raw
      .split("/")
      .filter(Boolean)
      .map((seg) => decodeURIComponent(seg))
      .join("/");
    if (decoded) return { kind: "project", path: decoded };
  }
  const slug = clean.slice(1) as ViewKind;
  if (VIEWS.includes(slug)) return { kind: "view", view: slug };
  return { kind: "home" };
}

export function routeHref(route: Route): string {
  switch (route.kind) {
    case "home":
      return "/";
    case "view":
      return `/${route.view}`;
    case "mirrors":
      return "/github";
    case "settings":
      return "/settings";
    case "no-project":
      return "/no-project";
    case "project":
      return `/project/${route.path.split("/").map(encodeURIComponent).join("/")}`;
  }
}

type Listener = (pathname: string) => void;
const listeners = new Set<Listener>();

function emit() {
  const path = window.location.pathname;
  for (const fn of listeners) fn(path);
}

export function go(href: string, replace = false) {
  if (replace) history.replaceState(null, "", href);
  else history.pushState(null, "", href);
  emit();
  if (!replace) window.scrollTo(0, 0);
}

window.addEventListener("popstate", emit);

document.addEventListener("click", (event) => {
  const link = (event.target as Element | null)?.closest?.("a[href^='/']");
  if (!link || link.hasAttribute("download") || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
    return;
  }
  event.preventDefault();
  const href = link.getAttribute("href");
  if (href && href !== window.location.pathname) {
    go(href);
  }
});

export function useRoute(): Route {
  const [pathname, setPathname] = useState(() => window.location.pathname);
  useEffect(() => {
    listeners.add(setPathname);
    return () => {
      listeners.delete(setPathname);
    };
  }, []);
  return parseRoute(pathname);
}
