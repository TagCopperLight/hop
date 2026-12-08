import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { addDays, formatDue, formatWaitDate, nextMonday } from "./dates";

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

const WEEK_LABELS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];

function toIso(year: number, month: number, day: number): string {
  const m = String(month + 1).padStart(2, "0");
  const d = String(day).padStart(2, "0");
  return `${year}-${m}-${d}`;
}

function parseYm(iso: string): [number, number] {
  const [y, m] = iso.split("-").map(Number);
  return [y || new Date().getFullYear(), (m || 1) - 1];
}

export function CalendarPanel({
  value,
  today,
  mode = "due",
  onSelect,
}: {
  value: string;
  today: string;
  mode?: "due" | "wait";
  onSelect: (iso: string) => void;
}) {
  const initial = parseYm(value || today);
  const [year, setYear] = useState(initial[0]);
  const [month, setMonth] = useState(initial[1]);

  useEffect(() => {
    const [y, m] = parseYm(value || today);
    setYear(y);
    setMonth(m);
  }, [value, today]);

  const cells = useMemo(() => {
    const first = new Date(year, month, 1);
    const startOffset = (first.getDay() + 6) % 7;
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const out: { iso: string; day: number; outside: boolean }[] = [];

    const prevDays = new Date(year, month, 0).getDate();
    for (let i = startOffset - 1; i >= 0; i--) {
      const d = prevDays - i;
      const dt = new Date(year, month - 1, d);
      out.push({ iso: toIso(dt.getFullYear(), dt.getMonth(), dt.getDate()), day: d, outside: true });
    }
    for (let d = 1; d <= daysInMonth; d++) {
      out.push({ iso: toIso(year, month, d), day: d, outside: false });
    }
    const rem = (7 - (out.length % 7)) % 7;
    for (let d = 1; d <= rem; d++) {
      const dt = new Date(year, month + 1, d);
      out.push({ iso: toIso(dt.getFullYear(), dt.getMonth(), dt.getDate()), day: d, outside: true });
    }
    return out;
  }, [year, month]);

  const shiftMonth = (delta: number) => {
    const dt = new Date(year, month + delta, 1);
    setYear(dt.getFullYear());
    setMonth(dt.getMonth());
  };

  const presets =
    mode === "due"
      ? [
          { label: "Today", iso: today },
          { label: "Tomorrow", iso: addDays(today, 1) },
          { label: "Next Mon", iso: nextMonday(today) },
        ]
      : [
          { label: "Tomorrow", iso: addDays(today, 1) },
          { label: "Next Mon", iso: nextMonday(today) },
          { label: "+1 week", iso: addDays(today, 7) },
        ];

  return (
    <div class="cal">
      <div class="cal-presets">
        {presets.map((p) => (
          <button
            key={p.label}
            type="button"
            class={`cal-preset ${value === p.iso ? "on" : ""}`}
            onClick={() => onSelect(p.iso)}
          >
            {p.label}
          </button>
        ))}
      </div>

      <div class="cal-head">
        <button type="button" class="cal-nav" aria-label="Previous month" onClick={() => shiftMonth(-1)}>
          ‹
        </button>
        <span class="cal-month">
          {MONTH_NAMES[month]} {year}
        </span>
        <button type="button" class="cal-nav" aria-label="Next month" onClick={() => shiftMonth(1)}>
          ›
        </button>
      </div>

      <div class="cal-grid">
        {WEEK_LABELS.map((w) => (
          <span key={w} class="cal-dow">
            {w}
          </span>
        ))}
        {cells.map((cell) => {
          const isSelected = value === cell.iso;
          const isToday = today === cell.iso;
          return (
            <button
              key={cell.iso}
              type="button"
              class={`cal-day ${cell.outside ? "out" : ""} ${isToday ? "today" : ""} ${isSelected ? "selected" : ""}`}
              onClick={() => onSelect(cell.iso)}
            >
              {cell.day}
            </button>
          );
        })}
      </div>

      {value && (
        <button type="button" class="cal-clear" onClick={() => onSelect("")}>
          Clear date
        </button>
      )}
    </div>
  );
}

export function DateField({
  value,
  today,
  mode = "due",
  placeholder = "None",
  onChange,
}: {
  value: string;
  today: string;
  mode?: "due" | "wait";
  placeholder?: string;
  onChange: (iso: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const display = value
    ? mode === "due"
      ? `${formatDue(value, today).label} (${value})`
      : `${formatWaitDate(value, today)} (${value})`
    : placeholder;

  return (
    <div class="date-field" ref={wrapRef}>
      <button
        type="button"
        class={`field-input date-trigger ${value ? "" : "muted"}`}
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <span class="ellipsis">{display}</span>
      </button>
      {open && (
        <div class="popover cal-popover">
          <CalendarPanel
            value={value}
            today={today}
            mode={mode}
            onSelect={(iso) => {
              onChange(iso);
              setOpen(false);
            }}
          />
        </div>
      )}
    </div>
  );
}
