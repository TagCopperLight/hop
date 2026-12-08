import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import { get, HttpError, post } from "./api";
import { logInWithPasskey, pairWithExistingPasskey, registerPasskey } from "./passkey";
import { Button, toastErr, toastOk } from "./ui";

const POLL_MS = 2000;

const isAppleTouch = () =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

function guessDeviceName(): string {
  const ua = navigator.userAgent;
  const device = /iPhone/.test(ua)
    ? "iPhone"
    : /iPad/.test(ua) || isAppleTouch()
      ? "iPad"
      : /Android/.test(ua)
        ? "Android"
        : /Mac/.test(ua)
          ? "Mac"
          : /Windows/.test(ua)
            ? "Windows"
            : /Linux/.test(ua)
              ? "Linux"
              : "Device";
  const browser = /Firefox\//.test(ua)
    ? "Firefox"
    : /Edg\//.test(ua)
      ? "Edge"
      : /Chrome\//.test(ua)
        ? "Chrome"
        : /Safari\//.test(ua)
          ? "Safari"
          : "";
  return [device, browser].filter(Boolean).join(" ");
}

export function EntryFrame({ children }: { children?: ComponentChildren }) {
  return (
    <div class="entry">
      <img class="entry-logo" src="/wordmark-dark.svg" alt="hop" />
      {children && <div class="entry-body">{children}</div>}
    </div>
  );
}

export function LoginScreen({ onAuthenticated }: { onAuthenticated: () => void }) {
  return (
    <EntryFrame>
      <h1>Welcome back</h1>
      <Button class="primary" onClick={() => logInWithPasskey().then(onAuthenticated)}>
        Log in with passkey
      </Button>
    </EntryFrame>
  );
}

interface PairState {
  code: string;
  approved: boolean;
  has_passkey: boolean;
}

export function PairScreen({ onAuthenticated }: { onAuthenticated: () => void }) {
  const [pairing, setPairing] = useState<PairState | null>(null);
  const [expired, setExpired] = useState(false);

  const startPairing = () => {
    setExpired(false);
    return post<PairState>("/api/pair/start", { hint: guessDeviceName() })
      .then((res) => setPairing(res))
      .catch(toastErr);
  };

  useEffect(() => {
    startPairing();
  }, []);

  useEffect(() => {
    if (!pairing || expired || pairing.approved) return;
    const timer = window.setInterval(async () => {
      try {
        const st = await get<{ approved: boolean; has_passkey: boolean }>("/api/pair/status");
        setPairing((prev) => (prev ? { ...prev, approved: st.approved, has_passkey: st.has_passkey } : prev));
      } catch (err) {
        if (err instanceof HttpError && (err.status === 401 || err.status === 404)) {
          setExpired(true);
        }
      }
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [pairing?.code, expired, pairing?.approved]);

  if (pairing?.approved) {
    return (
      <EntryFrame>
        <h1>Approved</h1>
        {pairing.has_passkey ? (
          <>
            <Button class="primary" onClick={() => pairWithExistingPasskey().then(onAuthenticated)}>
              Use your passkey
            </Button>
            <Button class="quiet" onClick={() => registerPasskey().then(onAuthenticated)}>
              Create a passkey on this device instead
            </Button>
          </>
        ) : (
          <Button class="primary" onClick={() => registerPasskey().then(onAuthenticated)}>
            Create passkey
          </Button>
        )}
      </EntryFrame>
    );
  }

  if (!pairing) return <EntryFrame />;

  const parts = pairing.code.replace(/\s+/g, "");
  const formatted = parts.length >= 8 ? `${parts.slice(0, 4)} ${parts.slice(4)}` : pairing.code;
  const command = `hop-web approve ${formatted}`;

  return (
    <EntryFrame>
      <h1>{expired ? "This code expired" : "Approve this code from Settings"}</h1>
      <p class={`code ${expired ? "gone" : ""}`} aria-label="Approval code">
        <span>{parts.slice(0, 4)}</span>
        <span>{parts.slice(4)}</span>
      </p>
      {expired ? (
        <Button class="primary" onClick={startPairing}>
          New code
        </Button>
      ) : (
        <>
          <p class="or">or, for the first device</p>
          <div class="command">
            <code>{command}</code>
            <Button
              onClick={async () => {
                await navigator.clipboard.writeText(command);
                toastOk("Command copied");
              }}
            >
              Copy
            </Button>
          </div>
        </>
      )}
    </EntryFrame>
  );
}
