# hop

hop is a personal task server that holds every task and project in one place, hides anything that cannot be done yet, and lets different views read and update it.

## Docs

`docs/` is the contract only: requirements, concepts and what the user sees. Read the doc for the part you touch before changing it, and update it only when a requirement or user-visible behaviour changes. Never edit `docs/` for a bug fix, a refactor or internal mechanics, and never name source files there. [docs/HOP.md](docs/HOP.md) has the requirements, the concepts and the map. Each file in [docs/features/](docs/features/) holds the requirements and design of one part: [MODEL](docs/features/MODEL.md), [SERVER](docs/features/SERVER.md), [MIRRORS](docs/features/MIRRORS.md), [CLI](docs/features/CLI.md), [WEB](docs/features/WEB.md), [DESKTOP](docs/features/DESKTOP.md), [MOBILE](docs/features/MOBILE.md). Their numbered requirements are the contract; a change that breaks one needs the user's agreement first.

## Crates

| Crate | Role |
|---|---|
| `api` | Shared JSON types, Ed25519 key parsing and request signing |
| `server` | `hop-server` (container): SQLite store, HTTP API, live updates, mirrors and `psst` notifications |
| `cli` | `hop`: terminal client and machine-readable interface for agents |
| `web` | `hop-web` (container): passkey auth, device pairing, upstream proxy and embedded Preact UI |

The web app's front end is Preact and TypeScript in `crates/web/ui/`, built with bun. `rust-embed` compiles `ui/dist/` into the binary, so build the UI (`bun run build` there) before building or testing the `web` crate.

## Security

Every view authenticates to the server with an Ed25519 key pair. The server lists each view's public key and whether it only reads or also writes. Never let a read-only view mutate state.

## No comments

`lint/comments.py` fails CI on any comment in Rust, Python, shell, TOML, YAML or Dockerfiles. Write code that reads without them, and put the why in the docs. `lint/comments.py --fix` strips them.

## Tests

`./ci.sh` runs everything CI runs: the comment lint, fmt, clippy with `-D warnings` and the tests. Run it before saying something works.

`cargo run -p hop-web --example mock` serves the web app with made-up tasks covering every state, and prints a sign-in link for each kind of session. It takes an optional port. Add a task there when you add a state.
