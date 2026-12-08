<p align="center">
  <img src="assets/wordmark-dark.svg" alt="hop" width="240">
</p>

hop is a personal task server that holds every task, nested project, dependency, and mirrored GitHub issue in one place. It hides anything that cannot be done yet — tasks waiting on a date, blocked by another task, or parked in the icebox — and lets different views read and update the same state.

[The design](docs/HOP.md) describes how it works.

## Run it

In `docker/`, copy `server.example.toml` to `server.toml` and `web.example.toml` to `web.toml`, set `origin` in `web.toml` to the HTTPS address browsers open it at, and start both behind your HTTPS reverse proxy:

```sh
cd docker
docker compose up -d
```

On first start, the web app generates an Ed25519 key and prints its public key. Add it to `server.toml` under the same view name:

```toml
[views.web]
key = "ssh-ed25519 AAAA..."
acts = true
```

A view without `acts = true` only reads. Open the web app, register a passkey, and approve the first device with the code it shows:

```sh
docker compose exec web hop-web approve <code>
```

Later devices are approved from Settings.

In `server.toml`, `[mirrors.github]` optionally mirrors GitHub issues into projects, and `[psst]` sends daily digests and overdue alerts to a [psst](https://github.com/TagCopperLight/psst) server.

## CLI

Each release holds the `hop` binary with its SHA256 sum, and the `hop-server` and `hop-web` images on `ghcr.io`. Put `hop` in `/usr/local/bin`, generate a view key, and list the printed public key in `server.toml`:

```sh
hop keygen ~/.config/hop/view.key
```

Point `~/.config/hop/cli.toml` at your server:

```toml
server = "https://hop-server.example.com"
name = "laptop"
key = "~/.config/hop/view.key"
```

```sh
hop add "Renew domain certificate" -p homelab/network --due 2026-05-01
hop ready
hop due
hop done <id>
hop projects
```
