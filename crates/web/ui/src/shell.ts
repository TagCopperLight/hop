const busy = () => window.location.search !== "" || document.activeElement?.matches("input, textarea");

export function keepShell() {
  const workers = navigator.serviceWorker as ServiceWorkerContainer | undefined;
  if (!workers) return;
  let outdated = false;
  const replacing = workers.controller !== null;
  workers.addEventListener("controllerchange", () => {
    outdated = replacing;
  });
  void workers.register("/sw.js").then((registration) => {
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) void registration.update().catch(() => undefined);
      else if (outdated && !busy()) window.location.reload();
    });
  });
}
