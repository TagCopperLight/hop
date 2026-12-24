import type { ButtonHTMLAttributes, ComponentChildren, InputHTMLAttributes } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";

export interface ToastItem {
  id: number;
  text: string;
  good: boolean;
  actionLabel?: string;
  onAction?: () => Promise<unknown> | unknown;
}

type ToastListener = (items: ToastItem[]) => void;
let toastItems: ToastItem[] = [];
let nextToastId = 0;
const MAX_TOASTS = 3;
const toastListeners = new Set<ToastListener>();

function emitToasts() {
  for (const fn of toastListeners) fn(toastItems);
}

export function dismissToast(id: number) {
  toastItems = toastItems.filter((item) => item.id !== id);
  emitToasts();
}

export function toastOk(text: string, action?: { label: string; run: () => Promise<unknown> | unknown }) {
  const id = ++nextToastId;
  toastItems = [
    ...toastItems.slice(1 - MAX_TOASTS),
    {
      id,
      text,
      good: true,
      actionLabel: action?.label,
      onAction: action?.run,
    },
  ];
  emitToasts();
  window.setTimeout(() => dismissToast(id), action ? 7000 : 4500);
}

export function toastErr(error: unknown) {
  const id = ++nextToastId;
  const text = error instanceof Error ? error.message : String(error);
  toastItems = [...toastItems.slice(1 - MAX_TOASTS), { id, text, good: false }];
  emitToasts();
}

export function Toasts() {
  const [items, setItems] = useState<ToastItem[]>(toastItems);
  useEffect(() => {
    toastListeners.add(setItems);
    return () => {
      toastListeners.delete(setItems);
    };
  }, []);
  if (items.length === 0) return null;
  return (
    <div class="toasts" aria-live="polite">
      {items.map((item) =>
        item.good ? (
          <div class="toast" role="status" key={item.id}>
            <span class="toast-text">{item.text}</span>
            {item.actionLabel && item.onAction && (
              <button
                type="button"
                class="toast-action"
                onClick={async () => {
                  dismissToast(item.id);
                  try {
                    await item.onAction?.();
                  } catch (err) {
                    toastErr(err);
                  }
                }}
              >
                {item.actionLabel}
              </button>
            )}
          </div>
        ) : (
          <div class="toast bad" role="alert" key={item.id}>
            <button type="button" title="Dismiss" onClick={() => dismissToast(item.id)}>
              {item.text}
            </button>
          </div>
        ),
      )}
    </div>
  );
}

export const CheckIcon = ({ size = 14 }: { size?: number }) => (
  <svg viewBox="0 0 20 20" width={size} height={size} aria-hidden="true">
    <path
      d="M4.5 10.5l3.5 3.5 7.5-8"
      fill="none"
      stroke="currentColor"
      stroke-width="2.1"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
  </svg>
);

export const CloseIcon = () => (
  <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true">
    <path d="M5 5l10 10M15 5L5 15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
  </svg>
);

export const NoteIcon = () => (
  <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
    <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h7" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
  </svg>
);

export const ChevronIcon = ({ open }: { open: boolean }) => (
  <svg viewBox="0 0 12 12" width="11" height="11" class={`chev ${open ? "open" : ""}`} aria-hidden="true">
    <path d="M4.5 2.5L8 6l-3.5 3.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
  </svg>
);

export const ExternalIcon = () => (
  <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
    <path
      d="M6.5 3.5h6v6M12.5 3.5l-7 7"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
  </svg>
);

export const GitHubIssueIcon = () => (
  <svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true">
    <circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.4" />
    <circle cx="8" cy="8" r="1.7" fill="currentColor" />
  </svg>
);

const TabIcon = ({ path }: { path: string }) => (
  <svg viewBox="0 0 20 20" width="22" height="22" aria-hidden="true">
    <path d={path} fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
  </svg>
);

export const HomeIcon = () => <TabIcon path="M3.5 9L10 3.5 16.5 9v7.5H12V12H8v4.5H3.5z" />;
export const ReadyIcon = () => <TabIcon path="M10 3a7 7 0 110 14 7 7 0 010-14M7 10.2l2.1 2.1 4-4.4" />;
export const IceboxIcon = () => <TabIcon path="M10 3v14M3.9 6.5l12.2 7M16.1 6.5l-12.2 7" />;
export const MoreIcon = () => <TabIcon path="M3.5 6h13M3.5 10h13M3.5 14h13" />;
export const PlusIcon = () => <TabIcon path="M10 4v12M4 10h12" />;

export const RepeatIcon = () => (
  <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
    <path
      d="M12.5 5.5A4.5 4.5 0 004.3 4.2M3.5 10.5a4.5 4.5 0 008.2 1.3M11.8 2.8l.8 2.8-2.8.5M4.2 13.2l-.8-2.8 2.8-.5"
      fill="none"
      stroke="currentColor"
      stroke-width="1.4"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
  </svg>
);

export const ClockIcon = () => (
  <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
    <circle cx="8" cy="8" r="5.8" fill="none" stroke="currentColor" stroke-width="1.4" />
    <path d="M8 4.8v3.4l2.2 1.4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" />
  </svg>
);

export const SnowIcon = () => (
  <svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
    <path d="M8 2.5v11M3.2 5.2l9.6 5.6M12.8 5.2l-9.6 5.6" fill="none" stroke="currentColor" stroke-width="1.35" stroke-linecap="round" />
  </svg>
);

export const PenIcon = () => (
  <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
    <path
      d="M4 16l1-4 8-8 3 3-8 8zM11.5 5.5l3 3"
      fill="none"
      stroke="currentColor"
      stroke-width="1.6"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
  </svg>
);

export const EyeIcon = () => (
  <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
    <path
      d="M2 10s3-5.5 8-5.5S18 10 18 10s-3 5.5-8 5.5S2 10 2 10z"
      fill="none"
      stroke="currentColor"
      stroke-width="1.6"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
    <circle cx="10" cy="10" r="2.5" fill="none" stroke="currentColor" stroke-width="1.6" />
  </svg>
);

export const SettingsIcon = () => (
  <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
    <path
      d="M12 15a3 3 0 100-6 3 3 0 000 6z"
      fill="none"
      stroke="currentColor"
      stroke-width="1.7"
    />
    <path
      d="M19.4 15a1.65 1.65 0 00.33 1.82l.06.06a2 2 0 01-2.83 2.83l-.06-.06a1.65 1.65 0 00-1.82-.33 1.65 1.65 0 00-1 1.51V21a2 2 0 01-4 0v-.09a1.65 1.65 0 00-1-1.51 1.65 1.65 0 00-1.82.33l-.06.06a2 2 0 01-2.83-2.83l.06-.06a1.65 1.65 0 00.33-1.82 1.65 1.65 0 00-1.51-1H3a2 2 0 010-4h.09a1.65 1.65 0 001.51-1 1.65 1.65 0 00-.33-1.82l-.06-.06a2 2 0 012.83-2.83l.06.06a1.65 1.65 0 001.82.33H9a1.65 1.65 0 001-1.51V3a2 2 0 014 0v.09a1.65 1.65 0 001 1.51 1.65 1.65 0 001.82-.33l.06-.06a2 2 0 012.83 2.83l-.06.06a1.65 1.65 0 00-.33 1.82V9a1.65 1.65 0 001.51 1H21a2 2 0 010 4h-.09a1.65 1.65 0 00-1.51 1z"
      fill="none"
      stroke="currentColor"
      stroke-width="1.7"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
  </svg>
);

export function KeyText({ path }: { path: string }) {
  const slash = path.lastIndexOf("/");
  if (slash === -1) return <span class="key-leaf">{path}</span>;
  return (
    <>
      <span class="key-prefix">{path.slice(0, slash + 1)}</span>
      <span class="key-leaf">{path.slice(slash + 1)}</span>
    </>
  );
}

type ButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, "onClick"> & {
  onClick?: () => Promise<unknown> | unknown;
};

export function Button({ onClick, disabled, children, class: extra, type = "button", ...props }: ButtonProps) {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (!onClick) return;
    setBusy(true);
    try {
      await onClick();
    } catch (error) {
      toastErr(error);
    } finally {
      setBusy(false);
    }
  };
  return (
    <button
      type={type}
      {...props}
      class={`button ${extra ?? ""}`}
      disabled={Boolean(disabled) || busy}
      aria-busy={busy}
      onClick={onClick ? run : undefined}
    >
      {children}
    </button>
  );
}

export function Confirm({
  onClick,
  children,
  confirmLabel,
}: {
  onClick: () => Promise<unknown> | unknown;
  children: ComponentChildren;
  confirmLabel?: string;
}) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <button type="button" class="button danger" onClick={() => setAsking(true)}>
        {children}
      </button>
    );
  }
  return (
    <span class="confirm">
      <Button
        class="danger sure"
        onClick={async () => {
          await onClick();
          setAsking(false);
        }}
      >
        {confirmLabel ?? <>Confirm {children}</>}
      </Button>
      <button type="button" class="button" onClick={() => setAsking(false)}>
        Cancel
      </button>
    </span>
  );
}

export function Switch({
  label,
  on,
  onChange,
  disabled = false,
}: {
  label: string;
  on: boolean;
  onChange: (on: boolean) => unknown;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      class={`switch ${on ? "on" : ""}`}
      disabled={disabled}
      onClick={() => onChange(!on)}
    >
      <span />
    </button>
  );
}

export function Seg<T extends string>({
  label,
  options,
  value,
  onChange,
  disabled = false,
}: {
  label: string;
  options: [T, string][];
  value: T;
  onChange: (value: T) => unknown;
  disabled?: boolean;
}) {
  return (
    <span class="seg" role="radiogroup" aria-label={label}>
      {options.map(([option, text]) => (
        <button
          key={option}
          type="button"
          role="radio"
          aria-checked={option === value}
          class={option === value ? "on" : ""}
          disabled={disabled}
          onClick={() => onChange(option)}
        >
          {text}
        </button>
      ))}
    </span>
  );
}

const FOCUSABLE = "a[href], button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [tabindex='0']";

function isScrolled(target: EventTarget | null, root: HTMLElement) {
  let node = target instanceof HTMLElement ? target : null;
  while (node) {
    if (node.scrollTop > 0) return true;
    if (node === root) break;
    node = node.parentElement;
  }
  return root.scrollTop > 0;
}

export function AutoFocusInput(props: InputHTMLAttributes<HTMLInputElement>) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return <input {...props} ref={ref} />;
}

export function Sheet({
  label,
  close,
  bare = false,
  children,
}: {
  label: string;
  close: () => unknown;
  bare?: boolean;
  children: ComponentChildren;
}) {
  const sheetRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(close);
  closeRef.current = close;

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    if (!sheetRef.current?.contains(document.activeElement)) {
      sheetRef.current?.focus();
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        closeRef.current();
        return;
      }
      if (event.key !== "Tab" || !sheetRef.current) return;
      const inside = [...sheetRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (inside.length === 0) return;
      const edge = event.shiftKey ? inside[0] : inside[inside.length - 1];
      if (document.activeElement === edge || !sheetRef.current.contains(document.activeElement)) {
        event.preventDefault();
        (event.shiftKey ? inside[inside.length - 1] : inside[0])?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    document.body.classList.add("sheet-open");
    return () => {
      document.removeEventListener("keydown", onKey);
      document.body.classList.remove("sheet-open");
      opener?.focus();
    };
  }, []);

  useEffect(() => {
    const el = sheetRef.current;
    const bg = backdropRef.current;
    if (!el || !bg) return;
    const narrow = window.matchMedia("(max-width: 760px), (max-height: 500px) and (pointer: coarse)");
    let startY = 0;
    let startTime = 0;
    let canDrag = false;
    let dragging = false;
    let dy = 0;
    let timer = 0;
    const onStart = (event: TouchEvent) => {
      if (!narrow.matches || event.touches.length !== 1) return;
      startY = event.touches[0].clientY;
      startTime = Date.now();
      canDrag = !isScrolled(event.target, el);
      dragging = false;
      dy = 0;
    };
    const onMove = (event: TouchEvent) => {
      if (!canDrag || event.touches.length !== 1) return;
      const delta = event.touches[0].clientY - startY;
      if (!dragging) {
        if (delta < -6) {
          canDrag = false;
          return;
        }
        if (delta <= 6) return;
        dragging = true;
        el.style.transition = "none";
        bg.style.transition = "none";
      }
      dy = Math.max(0, delta);
      event.preventDefault();
      el.style.transform = `translateY(${dy}px)`;
      bg.style.opacity = String(Math.max(0, 1 - dy / Math.max(el.offsetHeight, 1)));
    };
    const onEnd = (event: TouchEvent) => {
      if (!dragging) return;
      dragging = false;
      canDrag = false;
      const velocity = dy / Math.max(1, Date.now() - startTime);
      if (event.type === "touchend" && (dy > 80 || (velocity > 0.45 && dy > 24))) {
        el.style.transition = "transform 160ms ease";
        el.style.transform = "translateY(100%)";
        bg.style.transition = "opacity 160ms ease";
        bg.style.opacity = "0";
        timer = window.setTimeout(() => closeRef.current(), 160);
      } else {
        el.style.transition = "transform 180ms ease";
        el.style.transform = "";
        bg.style.transition = "opacity 180ms ease";
        bg.style.opacity = "";
      }
    };
    el.addEventListener("touchstart", onStart, { passive: true });
    el.addEventListener("touchmove", onMove, { passive: false });
    el.addEventListener("touchend", onEnd);
    el.addEventListener("touchcancel", onEnd);
    return () => {
      window.clearTimeout(timer);
      el.removeEventListener("touchstart", onStart);
      el.removeEventListener("touchmove", onMove);
      el.removeEventListener("touchend", onEnd);
      el.removeEventListener("touchcancel", onEnd);
    };
  }, []);

  return (
    <div class="sheet-layer">
      <div class="sheet-backdrop" ref={backdropRef} onClick={close} />
      <div
        class={`sheet ${bare ? "bare" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        tabIndex={-1}
        ref={sheetRef}
      >
        <div class="sheet-handle" aria-hidden="true" />
        {!bare && (
          <button type="button" class="sheet-close" aria-label="Close" onClick={close}>
            <CloseIcon />
          </button>
        )}
        {children}
      </div>
    </div>
  );
}

function renderInlineMarkdown(text: string): ComponentChildren[] {
  const parts: ComponentChildren[] = [];
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*|~~[^~]+~~|\*[^*]+\*|\[[^\]]+\]\(https?:\/\/[^)]+\))/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) {
      parts.push(text.slice(last, match.index));
    }
    const token = match[0];
    if (token.startsWith("`")) {
      parts.push(<code>{token.slice(1, -1)}</code>);
    } else if (token.startsWith("**")) {
      parts.push(<strong>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith("~~")) {
      parts.push(<del>{token.slice(2, -2)}</del>);
    } else if (token.startsWith("*")) {
      parts.push(<em>{token.slice(1, -1)}</em>);
    } else if (token.startsWith("[")) {
      const m = /^\[([^\]]+)\]\((https?:\/\/[^)]+)\)$/.exec(token);
      if (m) {
        parts.push(
          <a href={m[2]} target="_blank" rel="noreferrer" class="md-link">
            {m[1]}
          </a>,
        );
      } else {
        parts.push(token);
      }
    }
    last = match.index + token.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

export function MarkdownPreview({ text }: { text: string }) {
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const blocks: ComponentChildren[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === "") {
      i++;
      continue;
    }
    if (line.startsWith("```")) {
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith("```")) {
        codeLines.push(lines[i]);
        i++;
      }
      i++;
      blocks.push(
        <pre class="md-pre">
          <code>{codeLines.join("\n")}</code>
        </pre>,
      );
      continue;
    }
    if (/^#{1,6}\s+/.test(line)) {
      const content = line.replace(/^#{1,6}\s+/, "");
      blocks.push(<h4 class="md-h">{renderInlineMarkdown(content)}</h4>);
      i++;
      continue;
    }
    if (/^>\s?/.test(line)) {
      const quoteLines: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) {
        quoteLines.push(lines[i].replace(/^>\s?/, ""));
        i++;
      }
      blocks.push(<blockquote class="md-quote">{renderInlineMarkdown(quoteLines.join(" "))}</blockquote>);
      continue;
    }
    if (/^[-*]\s+/.test(line)) {
      const items: ComponentChildren[] = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i])) {
        const content = lines[i].replace(/^[-*]\s+/, "");
        const check = /^\[([ xX])\]\s+(.*)$/.exec(content);
        if (check) {
          const checked = check[1].toLowerCase() === "x";
          items.push(
            <li class="md-check-item">
              <span class={`md-check ${checked ? "done" : ""}`}>{checked ? "✓" : "○"}</span>
              <span>{renderInlineMarkdown(check[2])}</span>
            </li>,
          );
        } else {
          items.push(<li>{renderInlineMarkdown(content)}</li>);
        }
        i++;
      }
      blocks.push(<ul class="md-list">{items}</ul>);
      continue;
    }
    if (/^\d+\.\s+/.test(line)) {
      const items: ComponentChildren[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
        const content = lines[i].replace(/^\d+\.\s+/, "");
        items.push(<li>{renderInlineMarkdown(content)}</li>);
        i++;
      }
      blocks.push(<ol class="md-list">{items}</ol>);
      continue;
    }
    const para: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !lines[i].startsWith("```") &&
      !/^[-*]\s+/.test(lines[i]) &&
      !/^\d+\.\s+/.test(lines[i]) &&
      !/^>\s?/.test(lines[i]) &&
      !/^#{1,6}\s+/.test(lines[i])
    ) {
      para.push(lines[i]);
      i++;
    }
    blocks.push(<p class="md-p">{renderInlineMarkdown(para.join(" "))}</p>);
  }
  return <div class="md-body">{blocks}</div>;
}
