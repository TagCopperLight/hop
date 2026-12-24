import { useEffect, useState } from "preact/hooks";
import type { ViewKind } from "./types";

export type Route =
  | { kind: "home" }
  | { kind: "view"; view: ViewKind }
  | { kind: "mirrors" }
  | { kind: "settings" }
  | { kind: "no-project" }
  | { kind: "project"; path: string };

export type Overlay =
  | { kind: "task"; id: string }
  | { kind: "issue"; id: string }
  | { kind: "menu" }
  | { kind: "capture" }
  | { kind: "add-device" };

export interface Place {
  route: Route;
  overlay: Overlay | null;
}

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

function parseOverlay(search: string): Overlay | null {
  const params = new URLSearchParams(search);
  for (const kind of ["task", "issue"] as const) {
    const id = params.get(kind);
    if (id) return { kind, id };
  }
  for (const kind of ["menu", "capture", "add-device"] as const) {
    if (params.has(kind)) return { kind };
  }
  return null;
}

const overlayQuery = (overlay: Overlay) =>
  `?${new URLSearchParams({ [overlay.kind]: "id" in overlay ? overlay.id : "" })}`;

const currentPlace = (): Place => ({
  route: parseRoute(window.location.pathname),
  overlay: parseOverlay(window.location.search),
});

const overlaysBelow = () => (history.state as { overlays?: number } | null)?.overlays ?? 0;

const listeners = new Set<(place: Place) => void>();
let closing = false;

function emit() {
  closing = false;
  const place = currentPlace();
  for (const fn of listeners) fn(place);
}

export function go(href: string) {
  if (currentPlace().overlay) history.replaceState(null, "", href);
  else history.pushState(null, "", href);
  emit();
  window.scrollTo(0, 0);
}

export function openOverlay(overlay: Overlay) {
  history.pushState({ overlays: overlaysBelow() + 1 }, "", window.location.pathname + overlayQuery(overlay));
  emit();
}

export function closeOverlay() {
  if (closing || !currentPlace().overlay) return;
  const overlays = overlaysBelow();
  if (overlays > 0) {
    closing = true;
    history.go(-overlays);
  } else {
    history.replaceState(null, "", window.location.pathname);
    emit();
  }
}

window.addEventListener("popstate", emit);

document.addEventListener("click", (event) => {
  const link = (event.target as Element | null)?.closest?.("a[href^='/']");
  if (!link || link.hasAttribute("download") || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
    return;
  }
  event.preventDefault();
  const href = link.getAttribute("href");
  if (!href) return;
  if (href !== window.location.pathname) go(href);
  else if (currentPlace().overlay) closeOverlay();
  else window.scrollTo({ top: 0, behavior: "smooth" });
});

export function usePlace(): Place {
  const [place, setPlace] = useState(currentPlace);
  useEffect(() => {
    listeners.add(setPlace);
    return () => {
      listeners.delete(setPlace);
    };
  }, []);
  return place;
}
