interface HopApp {
  signedOut(): void;
  insets(): string;
}

declare global {
  interface Window {
    hopApp?: HopApp;
  }
}

export function signOutOfApp() {
  window.hopApp?.signedOut();
}

function applyInsets(app: HopApp) {
  const [top, bottom] = app.insets().split(",");
  document.documentElement.style.setProperty("--safe-top", `${top}px`);
  document.documentElement.style.setProperty("--safe-bottom", `${bottom}px`);
}

export function fitApp() {
  const app = window.hopApp;
  if (!app) return;
  for (const side of ["left", "right"]) document.documentElement.style.setProperty(`--safe-${side}`, "0px");
  applyInsets(app);
  window.addEventListener("hop-insets", () => applyInsets(app));
}
