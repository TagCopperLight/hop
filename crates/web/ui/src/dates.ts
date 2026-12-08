export function todayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function parseIsoDate(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

function formatIsoDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function addDays(iso: string, days: number): string {
  const d = parseIsoDate(iso);
  d.setDate(d.getDate() + days);
  return formatIsoDate(d);
}

export function nextMonday(iso: string): string {
  const d = parseIsoDate(iso);
  const dow = d.getDay();
  const delta = dow === 0 ? 1 : 8 - dow;
  d.setDate(d.getDate() + delta);
  return formatIsoDate(d);
}

export function diffDays(targetIso: string, baseIso: string): number {
  const a = parseIsoDate(targetIso);
  const b = parseIsoDate(baseIso);
  return Math.round((a.getTime() - b.getTime()) / 86_400_000);
}

export type DueTone = "overdue" | "today" | "soon" | "later";

export function formatDue(due: string, today: string): { label: string; tone: DueTone } {
  const delta = diffDays(due, today);
  if (delta < -1) return { label: `${Math.abs(delta)}d overdue`, tone: "overdue" };
  if (delta === -1) return { label: "Yesterday", tone: "overdue" };
  if (delta === 0) return { label: "Today", tone: "today" };
  if (delta === 1) return { label: "Tomorrow", tone: "soon" };
  const date = parseIsoDate(due);
  const sameYear = date.getFullYear() === parseIsoDate(today).getFullYear();
  if (delta <= 6) {
    return {
      label: date.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" }),
      tone: "soon",
    };
  }
  return {
    label: date.toLocaleDateString(
      [],
      sameYear
        ? { month: "short", day: "numeric" }
        : { month: "short", day: "numeric", year: "numeric" },
    ),
    tone: "later",
  };
}

export function formatWaitDate(waitUntil: string, today: string): string {
  const delta = diffDays(waitUntil, today);
  if (delta <= 0) return "Ready";
  if (delta === 1) return "Tomorrow";
  const date = parseIsoDate(waitUntil);
  const sameYear = date.getFullYear() === parseIsoDate(today).getFullYear();
  if (delta <= 6) {
    return date.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
  }
  return date.toLocaleDateString(
    [],
    sameYear
      ? { month: "short", day: "numeric" }
      : { month: "short", day: "numeric", year: "numeric" },
  );
}

export function waitBucket(waitUntil: string, today: string): string {
  const delta = diffDays(waitUntil, today);
  if (delta <= 1) return "Tomorrow";
  if (delta <= 7) return "This week";
  if (delta <= 14) return "Next week";
  return "Later";
}

export function formatCompletedDay(timestamp: string | null, today: string): string {
  if (!timestamp) return "Earlier";
  const iso = timestamp.slice(0, 10);
  const delta = diffDays(iso, today);
  if (delta === 0) return "Today";
  if (delta === -1) return "Yesterday";
  const date = parseIsoDate(iso);
  const sameYear = date.getFullYear() === parseIsoDate(today).getFullYear();
  return date.toLocaleDateString(
    [],
    sameYear
      ? { weekday: "short", month: "short", day: "numeric" }
      : { month: "short", day: "numeric", year: "numeric" },
  );
}

export function formatTimestampShort(timestamp: string): string {
  const d = new Date(timestamp);
  if (Number.isNaN(d.getTime())) return timestamp.slice(0, 10);
  return d.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });
}

export function ago(timestamp: string): string {
  const at = Date.parse(timestamp.replace(/(\.\d{3})\d+/, "$1"));
  if (Number.isNaN(at)) return timestamp.slice(0, 10);
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

const WEEKDAY_NAMES: Record<string, string> = {
  mon: "Mon",
  tue: "Tue",
  wed: "Wed",
  thu: "Thu",
  fri: "Fri",
  sat: "Sat",
  sun: "Sun",
};

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function ordinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  switch (n % 10) {
    case 1:
      return `${n}st`;
    case 2:
      return `${n}nd`;
    case 3:
      return `${n}rd`;
    default:
      return `${n}th`;
  }
}

export function formatRecurrenceShort(rec: string): string {
  const trimmed = rec.trim().toLowerCase();
  if (trimmed === "daily") return "Daily";
  if (trimmed.startsWith("weekly:")) return "Weekly";
  if (trimmed.startsWith("monthly:")) return "Monthly";
  if (trimmed.startsWith("yearly:")) return "Yearly";
  return rec;
}

export function formatRecurrence(rec: string): string {
  const trimmed = rec.trim().toLowerCase();
  if (trimmed === "daily") return "Daily";
  if (trimmed.startsWith("weekly:")) {
    const day = WEEKDAY_NAMES[trimmed.slice(7)] ?? trimmed.slice(7);
    return `Weekly · ${day}`;
  }
  if (trimmed.startsWith("monthly:")) {
    const num = Number(trimmed.slice(8));
    return Number.isFinite(num) && num >= 1 ? `Monthly · ${ordinal(num)}` : `Monthly · ${trimmed.slice(8)}`;
  }
  if (trimmed.startsWith("yearly:")) {
    const [mm, dd] = trimmed.slice(7).split("-").map(Number);
    const mName = MONTH_NAMES[(mm || 1) - 1];
    if (mName && Number.isFinite(dd)) return `Yearly · ${mName} ${dd}`;
    return `Yearly · ${trimmed.slice(7)}`;
  }
  return rec;
}

export type RecurrenceKind = "none" | "daily" | "weekly" | "monthly" | "yearly";

export interface ParsedRecurrence {
  kind: RecurrenceKind;
  weekday: string;
  monthDay: number;
  yearMonth: number;
  yearDay: number;
}

export function parseRecurrence(rec: string | null): ParsedRecurrence {
  const base: ParsedRecurrence = {
    kind: "none",
    weekday: "mon",
    monthDay: 1,
    yearMonth: 1,
    yearDay: 1,
  };
  if (!rec) return base;
  const trimmed = rec.trim().toLowerCase();
  if (trimmed === "daily") return { ...base, kind: "daily" };
  if (trimmed.startsWith("weekly:")) {
    const weekday = trimmed.slice(7);
    return { ...base, kind: "weekly", weekday: WEEKDAY_NAMES[weekday] ? weekday : "mon" };
  }
  if (trimmed.startsWith("monthly:")) {
    const n = Number(trimmed.slice(8));
    return { ...base, kind: "monthly", monthDay: Number.isFinite(n) && n >= 1 && n <= 31 ? n : 1 };
  }
  if (trimmed.startsWith("yearly:")) {
    const [m, d] = trimmed.slice(7).split("-").map(Number);
    return {
      ...base,
      kind: "yearly",
      yearMonth: Number.isFinite(m) && m >= 1 && m <= 12 ? m : 1,
      yearDay: Number.isFinite(d) && d >= 1 && d <= 31 ? d : 1,
    };
  }
  return base;
}

export function buildRecurrence(parsed: ParsedRecurrence): string | null {
  switch (parsed.kind) {
    case "none":
      return null;
    case "daily":
      return "daily";
    case "weekly":
      return `weekly:${parsed.weekday}`;
    case "monthly":
      return `monthly:${Math.max(1, Math.min(31, parsed.monthDay))}`;
    case "yearly": {
      const mm = String(Math.max(1, Math.min(12, parsed.yearMonth))).padStart(2, "0");
      const dd = String(Math.max(1, Math.min(31, parsed.yearDay))).padStart(2, "0");
      return `yearly:${mm}-${dd}`;
    }
  }
}
