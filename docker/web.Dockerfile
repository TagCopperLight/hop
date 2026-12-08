FROM oven/bun:1.4-slim AS ui
WORKDIR /ui
COPY crates/web/ui/package.json crates/web/ui/bun.lock ./
RUN bun install --frozen-lockfile
COPY crates/web/ui ./
RUN bun run build

FROM rust:1-slim-trixie AS build
WORKDIR /src
COPY . .
COPY --from=ui /ui/dist crates/web/ui/dist
RUN cargo build --release --locked -p hop-web

FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
RUN useradd --system --uid 10001 hop && mkdir /var/lib/hop-web && chown hop /var/lib/hop-web
COPY --from=build /src/target/release/hop-web /usr/local/bin/hop-web
USER hop
VOLUME /var/lib/hop-web
EXPOSE 8081
HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 CMD ["hop-web", "health"]
ENTRYPOINT ["hop-web"]
CMD ["serve"]
