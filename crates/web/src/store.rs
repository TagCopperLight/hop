use std::path::Path;

use anyhow::{Context, Result, anyhow};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use jiff::Timestamp;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Serialize;
use sha2::{Digest, Sha256};
use uuid::Uuid;
use webauthn_rs::prelude::Passkey;

const CODE_ALPHABET: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

#[derive(Debug, Clone)]
pub struct Pairing {
    pub id: Uuid,
    pub code: String,
    pub hint: String,
    pub approved: bool,
    pub approved_name: Option<String>,
    pub approved_acts: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct Device {
    pub id: Uuid,
    pub name: String,
    pub acts: bool,
    pub created_at: String,
}

pub struct WebStore {
    conn: Connection,
}

impl WebStore {
    pub fn open(path: &Path) -> Result<Self> {
        if let Some(parent) = path.parent()
            && !parent.as_os_str().is_empty()
        {
            std::fs::create_dir_all(parent)?;
        }
        let conn = Connection::open(path)
            .with_context(|| format!("opening web database {}", path.display()))?;
        let store = Self { conn };
        store.init()?;
        Ok(store)
    }

    pub fn open_in_memory() -> Result<Self> {
        let conn = Connection::open_in_memory()?;
        let store = Self { conn };
        store.init()?;
        Ok(store)
    }

    fn init(&self) -> Result<()> {
        self.conn.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA foreign_keys = ON;
             CREATE TABLE IF NOT EXISTS pairings (
                 id TEXT PRIMARY KEY,
                 code TEXT NOT NULL UNIQUE,
                 hint TEXT NOT NULL,
                 approved INTEGER NOT NULL DEFAULT 0,
                 approved_name TEXT,
                 approved_acts INTEGER NOT NULL DEFAULT 1,
                 expires_at INTEGER NOT NULL
             );
             CREATE TABLE IF NOT EXISTS devices (
                 id TEXT PRIMARY KEY,
                 name TEXT NOT NULL,
                 acts INTEGER NOT NULL DEFAULT 1,
                 token_hash TEXT NOT NULL UNIQUE,
                 created_at TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS passkeys (
                 id TEXT PRIMARY KEY,
                 passkey_json TEXT NOT NULL,
                 created_at TEXT NOT NULL
             );
             CREATE TABLE IF NOT EXISTS sessions (
                 token_hash TEXT PRIMARY KEY,
                 device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
                 expires_at INTEGER NOT NULL
             );",
        )?;
        Ok(())
    }

    pub fn health(&self) -> Result<()> {
        let _: i64 = self.conn.query_row("SELECT 1", [], |r| r.get(0))?;
        Ok(())
    }

    pub fn create_pairing(&self, hint: &str) -> Result<Pairing> {
        let now = now_secs();
        self.conn
            .execute("DELETE FROM pairings WHERE expires_at < ?1", params![now])?;
        let id = Uuid::now_v7();
        let code = random_code()?;
        let expires = now + 600;
        self.conn.execute(
            "INSERT INTO pairings (id, code, hint, approved, approved_acts, expires_at)
             VALUES (?1, ?2, ?3, 0, 1, ?4)",
            params![id.to_string(), code, hint, expires],
        )?;
        Ok(Pairing {
            id,
            code,
            hint: hint.to_string(),
            approved: false,
            approved_name: None,
            approved_acts: true,
        })
    }

    pub fn get_pairing(&self, id: Uuid) -> Result<Option<Pairing>> {
        let now = now_secs();
        self.conn
            .query_row(
                "SELECT id, code, hint, approved, approved_name, approved_acts
                 FROM pairings WHERE id = ?1 AND expires_at >= ?2",
                params![id.to_string(), now],
                row_to_pairing,
            )
            .optional()
            .map_err(Into::into)
    }

    pub fn waiting_pairing(&self, raw_code: &str) -> Result<Option<Pairing>> {
        let code = normalize_code(raw_code);
        let now = now_secs();
        self.conn
            .query_row(
                "SELECT id, code, hint, approved, approved_name, approved_acts
                 FROM pairings WHERE code = ?1 AND approved = 0 AND expires_at >= ?2",
                params![code, now],
                row_to_pairing,
            )
            .optional()
            .map_err(Into::into)
    }

    pub fn approve_pairing(&self, raw_code: &str, name: &str, acts: bool) -> Result<bool> {
        let code = normalize_code(raw_code);
        let now = now_secs();
        let rows = self.conn.execute(
            "UPDATE pairings SET approved = 1, approved_name = ?1, approved_acts = ?2
             WHERE code = ?3 AND approved = 0 AND expires_at >= ?4",
            params![name, i64::from(acts), code, now],
        )?;
        Ok(rows > 0)
    }

    pub fn consume_pairing(&self, id: Uuid) -> Result<()> {
        self.conn.execute(
            "DELETE FROM pairings WHERE id = ?1",
            params![id.to_string()],
        )?;
        Ok(())
    }

    pub fn create_device(&self, name: &str, acts: bool) -> Result<(Device, String)> {
        let id = Uuid::now_v7();
        let token = random_token()?;
        let hash = sha256_hex(&token);
        let created_at = Timestamp::now().to_string();
        self.conn.execute(
            "INSERT INTO devices (id, name, acts, token_hash, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![id.to_string(), name, i64::from(acts), hash, created_at],
        )?;
        Ok((
            Device {
                id,
                name: name.to_string(),
                acts,
                created_at,
            },
            token,
        ))
    }

    pub fn device_by_token(&self, token: &str) -> Result<Option<Device>> {
        let hash = sha256_hex(token);
        self.conn
            .query_row(
                "SELECT id, name, acts, created_at FROM devices WHERE token_hash = ?1",
                params![hash],
                row_to_device,
            )
            .optional()
            .map_err(Into::into)
    }

    pub fn list_devices(&self) -> Result<Vec<Device>> {
        let mut stmt = self
            .conn
            .prepare("SELECT id, name, acts, created_at FROM devices ORDER BY created_at ASC")?;
        let rows = stmt.query_map([], row_to_device)?;
        let mut out = Vec::new();
        for row in rows {
            out.push(row?);
        }
        Ok(out)
    }

    pub fn delete_device(&self, id: Uuid) -> Result<bool> {
        let rows = self
            .conn
            .execute("DELETE FROM devices WHERE id = ?1", params![id.to_string()])?;
        Ok(rows > 0)
    }

    pub fn open_session(&self, device_id: Uuid, ttl_secs: u64) -> Result<String> {
        let token = random_token()?;
        let hash = sha256_hex(&token);
        let expires = now_secs() + ttl_secs as i64;
        self.conn.execute(
            "INSERT INTO sessions (token_hash, device_id, expires_at) VALUES (?1, ?2, ?3)",
            params![hash, device_id.to_string(), expires],
        )?;
        Ok(token)
    }

    pub fn session_device(&self, token: &str, ttl_secs: u64) -> Result<Option<Device>> {
        let hash = sha256_hex(token);
        let now = now_secs();
        let row: Option<(Device, i64)> = self
            .conn
            .query_row(
                "SELECT d.id, d.name, d.acts, d.created_at, s.expires_at
                 FROM sessions s
                 JOIN devices d ON d.id = s.device_id
                 WHERE s.token_hash = ?1 AND s.expires_at >= ?2",
                params![hash, now],
                |row| Ok((row_to_device(row)?, row.get(4)?)),
            )
            .optional()?;
        let Some((device, expires_at)) = row else {
            return Ok(None);
        };
        let half = (ttl_secs / 2) as i64;
        if expires_at < now + half {
            let new_expires = now + ttl_secs as i64;
            self.conn.execute(
                "UPDATE sessions SET expires_at = ?1 WHERE token_hash = ?2",
                params![new_expires, hash],
            )?;
        }
        Ok(Some(device))
    }

    pub fn add_passkey(&self, passkey: &Passkey) -> Result<()> {
        let id = URL_SAFE_NO_PAD.encode(passkey.cred_id().as_slice());
        let json = serde_json::to_string(passkey)?;
        let now = Timestamp::now().to_string();
        self.conn.execute(
            "INSERT OR REPLACE INTO passkeys (id, passkey_json, created_at) VALUES (?1, ?2, ?3)",
            params![id, json, now],
        )?;
        Ok(())
    }

    pub fn list_passkeys(&self) -> Result<Vec<Passkey>> {
        let mut stmt = self
            .conn
            .prepare("SELECT passkey_json FROM passkeys ORDER BY created_at ASC")?;
        let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
        let mut out = Vec::new();
        for row in rows {
            let json = row?;
            let pk: Passkey = serde_json::from_str(&json)?;
            out.push(pk);
        }
        Ok(out)
    }

    pub fn has_passkeys(&self) -> Result<bool> {
        let count: i64 = self
            .conn
            .query_row("SELECT COUNT(*) FROM passkeys", [], |r| r.get(0))?;
        Ok(count > 0)
    }
}

pub fn normalize_code(raw: &str) -> String {
    raw.chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_uppercase())
        .collect()
}

pub fn format_code(code: &str) -> String {
    if code.len() == 8 {
        format!("{} {}", &code[..4], &code[4..])
    } else {
        code.to_string()
    }
}

fn random_code() -> Result<String> {
    let mut bytes = [0u8; 8];
    getrandom::fill(&mut bytes).map_err(|e| anyhow!("random failed: {e}"))?;
    let mut out = String::with_capacity(8);
    for b in bytes {
        out.push(CODE_ALPHABET[(b as usize) % CODE_ALPHABET.len()] as char);
    }
    Ok(out)
}

fn random_token() -> Result<String> {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).map_err(|e| anyhow!("random failed: {e}"))?;
    Ok(URL_SAFE_NO_PAD.encode(bytes))
}

fn sha256_hex(input: &str) -> String {
    let digest = Sha256::digest(input.as_bytes());
    let mut out = String::with_capacity(64);
    for byte in digest {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

fn now_secs() -> i64 {
    Timestamp::now().as_second()
}

fn row_to_pairing(row: &rusqlite::Row<'_>) -> rusqlite::Result<Pairing> {
    let id_str: String = row.get(0)?;
    let id = id_str.parse::<Uuid>().map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
    })?;
    Ok(Pairing {
        id,
        code: row.get(1)?,
        hint: row.get(2)?,
        approved: row.get::<_, i64>(3)? != 0,
        approved_name: row.get(4)?,
        approved_acts: row.get::<_, i64>(5)? != 0,
    })
}

fn row_to_device(row: &rusqlite::Row<'_>) -> rusqlite::Result<Device> {
    let id_str: String = row.get(0)?;
    let id = id_str.parse::<Uuid>().map_err(|e| {
        rusqlite::Error::FromSqlConversionFailure(0, rusqlite::types::Type::Text, Box::new(e))
    })?;
    Ok(Device {
        id,
        name: row.get(1)?,
        acts: row.get::<_, i64>(2)? != 0,
        created_at: row.get(3)?,
    })
}
