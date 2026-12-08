use std::collections::HashMap;
use std::sync::{Arc, Mutex};

use anyhow::{Context, Result, anyhow};
use hop_api::keys::own_key;
use uuid::Uuid;
use webauthn_rs::prelude::{
    PasskeyAuthentication, PasskeyRegistration, Url, Webauthn, WebauthnBuilder,
};

use crate::settings::WebSettings;
use crate::store::WebStore;
use crate::upstream::Upstream;

pub struct App {
    pub settings: WebSettings,
    pub store: Mutex<WebStore>,
    pub webauthn: Webauthn,
    pub upstream: Upstream,
    pub registrations: Mutex<HashMap<Uuid, PasskeyRegistration>>,
    pub authentications: Mutex<HashMap<Uuid, PasskeyAuthentication>>,
}

impl App {
    pub fn start(settings: WebSettings) -> Result<Arc<Self>> {
        std::fs::create_dir_all(&settings.data_dir)?;
        let key_path = settings.data_dir.join("web.key");
        let key = own_key(&key_path)?;
        eprintln!("hop-web public key: {}", key.public_key().to_openssh()?);
        let store = WebStore::open(&settings.data_dir.join("web.db"))?;
        Self::with_parts(settings, store, key)
    }

    pub fn with_parts(
        settings: WebSettings,
        store: WebStore,
        key: hop_api::keys::PrivateKey,
    ) -> Result<Arc<Self>> {
        let origin = Url::parse(&settings.origin)
            .with_context(|| format!("parsing origin {:?}", settings.origin))?;
        let rp_id = origin
            .host_str()
            .ok_or_else(|| anyhow!("origin {:?} has no host", settings.origin))?;
        let webauthn = WebauthnBuilder::new(rp_id, &origin)?
            .rp_name("hop")
            .build()?;
        let upstream = Upstream::new(settings.server.clone(), settings.name.clone(), key)?;
        Ok(Arc::new(Self {
            settings,
            store: Mutex::new(store),
            webauthn,
            upstream,
            registrations: Mutex::new(HashMap::new()),
            authentications: Mutex::new(HashMap::new()),
        }))
    }

    pub fn secure_cookies(&self) -> bool {
        self.settings.origin.starts_with("https://")
    }
}
