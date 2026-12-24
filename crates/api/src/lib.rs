pub mod keys;

use std::fmt;
use std::str::FromStr;

use anyhow::{Result, anyhow, bail, ensure};
use jiff::civil::Date;
use serde::{Deserialize, Serialize};
use uuid::Uuid;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TaskStatus {
    Open,
    Done,
    Icebox,
}

impl TaskStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Open => "open",
            Self::Done => "done",
            Self::Icebox => "icebox",
        }
    }
}

impl fmt::Display for TaskStatus {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for TaskStatus {
    type Err = anyhow::Error;

    fn from_str(s: &str) -> Result<Self> {
        match s {
            "open" => Ok(Self::Open),
            "done" => Ok(Self::Done),
            "icebox" => Ok(Self::Icebox),
            _ => bail!("unknown task status: {s}"),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ViewKind {
    Inbox,
    Ready,
    Due,
    Waiting,
    Blocked,
    Icebox,
    Done,
    All,
}

impl ViewKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Inbox => "inbox",
            Self::Ready => "ready",
            Self::Due => "due",
            Self::Waiting => "waiting",
            Self::Blocked => "blocked",
            Self::Icebox => "icebox",
            Self::Done => "done",
            Self::All => "all",
        }
    }
}

impl FromStr for ViewKind {
    type Err = anyhow::Error;

    fn from_str(s: &str) -> Result<Self> {
        match s {
            "inbox" => Ok(Self::Inbox),
            "ready" => Ok(Self::Ready),
            "due" => Ok(Self::Due),
            "waiting" => Ok(Self::Waiting),
            "blocked" => Ok(Self::Blocked),
            "icebox" => Ok(Self::Icebox),
            "done" => Ok(Self::Done),
            "all" => Ok(Self::All),
            _ => bail!("unknown view: {s}"),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Recurrence {
    Daily,
    Weekly { weekday: i8 },
    Monthly { day: i8 },
    Yearly { month: i8, day: i8 },
}

impl Recurrence {
    pub fn next_after(self, date: Date) -> Result<Date> {
        match self {
            Self::Daily => Ok(date.tomorrow()?),
            Self::Weekly { weekday } => {
                let current = date.weekday().to_monday_one_offset();
                let mut diff = weekday - current;
                if diff <= 0 {
                    diff += 7;
                }
                Ok(date.checked_add(jiff::Span::new().days(diff))?)
            }
            Self::Monthly { day } => {
                let (year, month) = if date.day() < day {
                    (date.year(), date.month())
                } else if date.month() == 12 {
                    (date.year() + 1, 1)
                } else {
                    (date.year(), date.month() + 1)
                };
                clamped_date(year, month, day)
            }
            Self::Yearly { month, day } => {
                let target = clamped_date(date.year(), month, day)?;
                if target > date {
                    Ok(target)
                } else {
                    clamped_date(date.year() + 1, month, day)
                }
            }
        }
    }
}

fn clamped_date(year: i16, month: i8, day: i8) -> Result<Date> {
    let first = Date::new(year, month, 1)?;
    let max_day = first.days_in_month();
    Ok(Date::new(year, month, day.min(max_day))?)
}

impl fmt::Display for Recurrence {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match *self {
            Self::Daily => f.write_str("daily"),
            Self::Weekly { weekday } => {
                let name = match weekday {
                    1 => "mon",
                    2 => "tue",
                    3 => "wed",
                    4 => "thu",
                    5 => "fri",
                    6 => "sat",
                    7 => "sun",
                    _ => "mon",
                };
                write!(f, "weekly:{name}")
            }
            Self::Monthly { day } => write!(f, "monthly:{day}"),
            Self::Yearly { month, day } => write!(f, "yearly:{month:02}-{day:02}"),
        }
    }
}

impl FromStr for Recurrence {
    type Err = anyhow::Error;

    fn from_str(s: &str) -> Result<Self> {
        let lower = s.trim().to_ascii_lowercase();
        if lower == "daily" {
            return Ok(Self::Daily);
        }
        if let Some(rest) = lower.strip_prefix("weekly:") {
            let Some(weekday) = parse_weekday(rest)
                .or_else(|| rest.parse().ok().filter(|day| (1..=7).contains(day)))
            else {
                bail!("invalid weekly recurrence weekday: {rest}");
            };
            return Ok(Self::Weekly { weekday });
        }
        if let Some(rest) = lower.strip_prefix("monthly:") {
            let day: i8 = rest.parse()?;
            ensure!((1..=31).contains(&day), "monthly day must be 1..=31");
            return Ok(Self::Monthly { day });
        }
        if let Some(rest) = lower.strip_prefix("yearly:") {
            let Some((m, d)) = rest.split_once('-') else {
                bail!("yearly recurrence must be yearly:MM-DD");
            };
            let month: i8 = m.parse()?;
            let day: i8 = d.parse()?;
            ensure!((1..=12).contains(&month), "yearly month must be 1..=12");
            ensure!((1..=31).contains(&day), "yearly day must be 1..=31");
            return Ok(Self::Yearly { month, day });
        }
        bail!("invalid recurrence: {s} (expected daily, weekly:mon, monthly:1, or yearly:01-15)")
    }
}

impl Serialize for Recurrence {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&self.to_string())
    }
}

impl<'de> Deserialize<'de> for Recurrence {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let s = String::deserialize(deserializer)?;
        s.parse().map_err(serde::de::Error::custom)
    }
}

pub fn normalize_project_path(raw: &str) -> Result<String> {
    let parts: Vec<&str> = raw
        .trim()
        .split('/')
        .map(str::trim)
        .filter(|segment| !segment.is_empty())
        .collect();
    ensure!(!parts.is_empty(), "project path cannot be empty");
    for part in &parts {
        ensure!(
            !part.contains(".."),
            "project path segment cannot contain .."
        );
    }
    Ok(parts.join("/"))
}

fn parse_weekday(name: &str) -> Option<i8> {
    match name {
        "mon" | "monday" => Some(1),
        "tue" | "tuesday" => Some(2),
        "wed" | "wednesday" => Some(3),
        "thu" | "thursday" => Some(4),
        "fri" | "friday" => Some(5),
        "sat" | "saturday" => Some(6),
        "sun" | "sunday" => Some(7),
        _ => None,
    }
}

pub fn parse_date(raw: &str) -> Result<Date> {
    let s = raw.trim();
    if let Ok(date) = s.parse::<Date>() {
        return Ok(date);
    }
    bail!("invalid date {raw:?}, expected YYYY-MM-DD")
}

pub fn resolve_date(raw: &str, today: Date) -> Result<Date> {
    let lower = raw.trim().to_ascii_lowercase();
    match lower.as_str() {
        "today" => return Ok(today),
        "tomorrow" => return Ok(today.tomorrow()?),
        _ => {}
    }
    if let Some(weekday) = parse_weekday(&lower) {
        return Recurrence::Weekly { weekday }.next_after(today);
    }
    if let Some(offset) = lower.strip_prefix('+') {
        let span = if let Some(days) = offset.strip_suffix('d') {
            jiff::Span::new().days(i64::from(days.parse::<u16>()?))
        } else if let Some(weeks) = offset.strip_suffix('w') {
            jiff::Span::new().weeks(i64::from(weeks.parse::<u16>()?))
        } else {
            bail!("invalid date offset {raw:?}, expected +Nd or +Nw");
        };
        return Ok(today.checked_add(span)?);
    }
    parse_date(raw).map_err(|_| {
        anyhow!("invalid date {raw:?}, expected YYYY-MM-DD, today, tomorrow, a weekday, +Nd or +Nw")
    })
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Project {
    pub id: Uuid,
    pub path: String,
    pub archived: bool,
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Task {
    pub id: Uuid,
    pub title: String,
    pub body: Option<String>,
    pub status: TaskStatus,
    pub project_id: Option<Uuid>,
    pub project_path: Option<String>,
    pub due: Option<String>,
    pub wait_until: Option<String>,
    pub recurrence: Option<Recurrence>,
    pub depends_on: Vec<Uuid>,
    pub blocked_by: Vec<Uuid>,
    pub ready: bool,
    pub created_at: String,
    pub updated_at: String,
    pub completed_at: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CreateTask {
    pub id: Option<Uuid>,
    pub title: String,
    pub body: Option<String>,
    pub status: Option<TaskStatus>,
    pub project: Option<String>,
    pub due: Option<String>,
    pub wait_until: Option<String>,
    pub recurrence: Option<Recurrence>,
    #[serde(default)]
    pub depends_on: Vec<Uuid>,
}

fn deserialize_double_option<'de, T, D>(
    deserializer: D,
) -> std::result::Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    Deserialize::deserialize(deserializer).map(Some)
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct UpdateTask {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_double_option"
    )]
    pub body: Option<Option<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<TaskStatus>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_double_option"
    )]
    pub project: Option<Option<String>>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_double_option"
    )]
    pub due: Option<Option<String>>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_double_option"
    )]
    pub wait_until: Option<Option<String>>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_double_option"
    )]
    pub recurrence: Option<Option<Recurrence>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompleteTaskResponse {
    pub task: Task,
    pub next_occurrence: Option<Task>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CreateProject {
    pub path: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct UpdateProject {
    pub path: Option<String>,
    pub archived: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AddDependency {
    pub blocker_id: Uuid,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HealthResponse {
    pub ok: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChangeEvent {
    pub kind: String,
    pub id: Uuid,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub task: Option<Task>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MirrorDependency {
    pub mirror_id: String,
    pub blocker_id: Uuid,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MirroredItem {
    pub id: String,
    pub source: String,
    pub repo: String,
    pub number: u64,
    pub title: String,
    #[serde(default)]
    pub body: Option<String>,
    pub url: String,
    pub project_path: Option<String>,
    #[serde(default)]
    pub due: Option<String>,
    #[serde(default)]
    pub wait_until: Option<String>,
    #[serde(default)]
    pub icebox: bool,
    #[serde(default)]
    pub depends_on: Vec<Uuid>,
    #[serde(default)]
    pub blocked_by: Vec<Uuid>,
    #[serde(default)]
    pub ready: bool,
    pub updated_at: String,
    pub synced_at: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct UpdateMirror {
    pub id: String,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_double_option"
    )]
    pub project: Option<Option<String>>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_double_option"
    )]
    pub due: Option<Option<String>>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "deserialize_double_option"
    )]
    pub wait_until: Option<Option<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icebox: Option<bool>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::keys::{generate_key, sign_request, verify_request};
    use jiff::Timestamp;

    #[test]
    fn recurrence_roundtrip_and_advance() {
        let cases = [
            ("daily", "2026-12-08", "2026-12-09"),
            ("weekly:mon", "2026-12-08", "2026-12-14"),
            ("weekly:tue", "2026-12-08", "2026-12-15"),
            ("monthly:1", "2026-12-08", "2027-01-01"),
            ("monthly:31", "2026-01-31", "2026-02-28"),
            ("yearly:03-15", "2026-03-10", "2026-03-15"),
            ("yearly:03-15", "2026-03-15", "2027-03-15"),
        ];
        for (spec, from, expected) in cases {
            let rec: Recurrence = spec.parse().unwrap();
            assert_eq!(rec.to_string(), spec);
            let next = rec.next_after(from.parse().unwrap()).unwrap();
            assert_eq!(next.to_string(), expected);
        }
    }

    #[test]
    fn resolve_relative_dates() {
        let thursday: Date = "2026-12-17".parse().unwrap();
        let cases = [
            ("today", "2026-12-17"),
            ("Tomorrow", "2026-12-18"),
            ("fri", "2026-12-18"),
            ("thursday", "2026-12-24"),
            ("+3d", "2026-12-20"),
            ("+2w", "2026-12-31"),
            ("2027-01-12", "2027-01-12"),
        ];
        for (raw, expected) in cases {
            assert_eq!(resolve_date(raw, thursday).unwrap().to_string(), expected);
        }
        for raw in ["someday", "+3", "+xd", "+-1d", "12/18"] {
            assert!(resolve_date(raw, thursday).is_err(), "{raw} should fail");
        }
    }

    #[test]
    fn normalize_project_paths() {
        assert_eq!(
            normalize_project_path(" /homelab//hop/ ").unwrap(),
            "homelab/hop"
        );
        assert!(normalize_project_path("   ").is_err());
        assert!(normalize_project_path("a/../b").is_err());
    }

    #[test]
    fn sign_and_verify_http_request() {
        let dir = tempfile::tempdir().unwrap();
        let key = generate_key(&dir.path().join("view.key")).unwrap();
        let now = Timestamp::from_second(1_700_000_000).unwrap();
        let sig = sign_request(&key, now.as_second(), "POST", "/v1/tasks", b"{\"a\":1}").unwrap();
        verify_request(
            key.public_key(),
            now,
            now.as_second(),
            "POST",
            "/v1/tasks",
            b"{\"a\":1}",
            &sig,
        )
        .unwrap();
        assert!(
            verify_request(
                key.public_key(),
                now,
                now.as_second(),
                "POST",
                "/v1/tasks",
                b"{\"a\":2}",
                &sig,
            )
            .is_err()
        );
        assert!(
            verify_request(
                key.public_key(),
                Timestamp::from_second(1_700_000_200).unwrap(),
                now.as_second(),
                "POST",
                "/v1/tasks",
                b"{\"a\":1}",
                &sig,
            )
            .is_err()
        );
    }
}
