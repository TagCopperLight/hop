FROM rust:1-slim-trixie AS build
WORKDIR /src
COPY . .
RUN cargo build --release --locked -p hop-server

FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
RUN useradd --system --uid 10001 hop && mkdir /var/lib/hop && chown hop /var/lib/hop
COPY --from=build /src/target/release/hop-server /usr/local/bin/hop-server
USER hop
VOLUME /var/lib/hop
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 CMD ["hop-server", "health", "/etc/hop/server.toml"]
ENTRYPOINT ["hop-server", "/etc/hop/server.toml"]
