use std::path::Path;

use anyhow::{Context, Result, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use jiff::Timestamp;
use ssh_key::{Algorithm, HashAlg, LineEnding, SshSig, rand_core::OsRng};
pub use ssh_key::{PrivateKey, PublicKey};

pub const HEADER_VIEW: &str = "x-hop-view";
pub const HEADER_TIMESTAMP: &str = "x-hop-timestamp";
pub const HEADER_SIGNATURE: &str = "x-hop-signature";
pub const REQUEST_NAMESPACE: &str = "hop-request";
pub const MAX_CLOCK_SKEW_SECS: i64 = 60;

pub fn read_key(path: &Path) -> Result<PrivateKey> {
    let key = PrivateKey::read_openssh_file(path)
        .with_context(|| format!("reading the key {}", path.display()))?;
    ensure!(
        !key.is_encrypted(),
        "the key {} has a passphrase",
        path.display()
    );
    ensure_ed25519(key.algorithm(), path.display())?;
    Ok(key)
}

pub fn generate_key(path: &Path) -> Result<PrivateKey> {
    if let Some(parent) = path.parent()
        && !parent.as_os_str().is_empty()
    {
        std::fs::create_dir_all(parent)?;
    }
    let key = PrivateKey::random(&mut OsRng, Algorithm::Ed25519)?;
    key.write_openssh_file(path, LineEnding::LF)
        .with_context(|| format!("writing the key {}", path.display()))?;
    Ok(key)
}

pub fn own_key(path: &Path) -> Result<PrivateKey> {
    if path.exists() {
        read_key(path)
    } else {
        generate_key(path)
    }
}

pub fn parse_public_key(text: &str) -> Result<PublicKey> {
    let key = PublicKey::from_openssh(text).with_context(|| format!("reading the key {text:?}"))?;
    ensure_ed25519(key.algorithm(), text)?;
    Ok(key)
}

fn ensure_ed25519(algorithm: Algorithm, what: impl std::fmt::Display) -> Result<()> {
    if algorithm != Algorithm::Ed25519 {
        bail!("{what} is a {algorithm} key, hop takes only Ed25519");
    }
    Ok(())
}

pub fn signing_payload(timestamp: i64, method: &str, path_and_query: &str, body: &[u8]) -> Vec<u8> {
    let mut buf = Vec::with_capacity(64 + path_and_query.len() + body.len());
    buf.extend_from_slice(timestamp.to_string().as_bytes());
    buf.push(b'\n');
    buf.extend_from_slice(method.to_ascii_uppercase().as_bytes());
    buf.push(b'\n');
    buf.extend_from_slice(path_and_query.as_bytes());
    buf.push(b'\n');
    buf.extend_from_slice(body);
    buf
}

pub fn sign_request(
    key: &PrivateKey,
    timestamp: i64,
    method: &str,
    path_and_query: &str,
    body: &[u8],
) -> Result<String> {
    let payload = signing_payload(timestamp, method, path_and_query, body);
    let sig = key.sign(REQUEST_NAMESPACE, HashAlg::Sha512, &payload)?;
    Ok(STANDARD.encode(sig.to_string().as_bytes()))
}

pub fn verify_request(
    key: &PublicKey,
    now: Timestamp,
    timestamp: i64,
    method: &str,
    path_and_query: &str,
    body: &[u8],
    signature_b64: &str,
) -> Result<()> {
    let skew = (now.as_second() - timestamp).abs();
    ensure!(
        skew <= MAX_CLOCK_SKEW_SECS,
        "request timestamp out of range"
    );
    let sig_bytes = STANDARD
        .decode(signature_b64)
        .context("invalid signature encoding")?;
    let sig_str = std::str::from_utf8(&sig_bytes).context("signature is not utf-8")?;
    let sig: SshSig = sig_str.parse().context("invalid ssh signature")?;
    let payload = signing_payload(timestamp, method, path_and_query, body);
    key.verify(REQUEST_NAMESPACE, &payload, &sig)
        .context("signature verification failed")?;
    Ok(())
}
