use std::path::PathBuf;

use anyhow::{Result, bail};
use clap::{Parser, Subcommand};
use hop_web::app::App;
use hop_web::settings::WebSettings;
use hop_web::store::{WebStore, normalize_code};

#[derive(Parser)]
#[command(name = "hop-web", about = "Serve hop to browsers")]
struct Cli {
    #[arg(long, default_value = "/etc/hop/web.toml")]
    settings: PathBuf,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    #[command(about = "Serve the web app")]
    Serve,
    #[command(about = "Check health of the running web app")]
    Health,
    #[command(about = "Approve the browser showing this code")]
    Approve {
        #[arg(required = true)]
        code: Vec<String>,
        #[arg(long)]
        name: Option<String>,
    },
}

#[tokio::main]
async fn main() -> Result<()> {
    let cli = Cli::parse();
    let _ = rustls::crypto::aws_lc_rs::default_provider().install_default();
    let settings = WebSettings::load(&cli.settings)?;
    match cli.command {
        Command::Serve => {
            let app = App::start(settings)?;
            hop_web::serve(app).await
        }
        Command::Health => {
            let url = format!("http://{}/health", settings.listen);
            let resp = ureq::get(&url).call()?;
            if !resp.status().is_success() {
                bail!("unhealthy status {}", resp.status());
            }
            Ok(())
        }
        Command::Approve { code, name } => approve(&settings, &code.concat(), name),
    }
}

fn approve(settings: &WebSettings, raw_code: &str, name: Option<String>) -> Result<()> {
    let store = WebStore::open(&settings.data_dir.join("web.db"))?;
    let code = normalize_code(raw_code);
    let Some(waiting) = store.waiting_pairing(&code)? else {
        bail!("no browser is waiting with the code {code}");
    };
    let device_name = name.unwrap_or(waiting.hint);
    store.approve_pairing(&code, &device_name, true)?;
    println!("Approved {device_name}: its browser now asks for a passkey.");
    Ok(())
}
