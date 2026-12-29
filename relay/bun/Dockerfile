# The relay with the web sender, for amd64 and arm64. Build it from the root of the repository:
#
#   docker build -f relay/bun/Dockerfile -t contrail-relay .
#
# `--target relay-only` leaves out the web sender and needs no Rust.

ARG BUN_VERSION=1.4.5
ARG RUST_VERSION=1.97

# Everything up to the last stage gives the same result on every platform, so it
# runs on the one that builds.
FROM --platform=$BUILDPLATFORM rust:${RUST_VERSION}-slim-trixie AS wasm
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl \
 && rm -rf /var/lib/apt/lists/* \
 && rustup target add wasm32-unknown-unknown
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY core core
# Cargo reads the manifest of every member of the workspace.
COPY apps/receiver-linux apps/receiver-linux
COPY apps/desktop apps/desktop
COPY interop interop
RUN core/build-wasm.sh

# Bun wants the package.json of every member of the workspace, also of those that are not built here.
FROM --platform=$BUILDPLATFORM oven/bun:${BUN_VERSION} AS manifests
WORKDIR /all
COPY . .
RUN mkdir /manifests && find . -name package.json -exec cp --parents {} /manifests \;

FROM --platform=$BUILDPLATFORM oven/bun:${BUN_VERSION} AS dependencies
WORKDIR /src
COPY bun.lock tsconfig.base.json ./
COPY --from=manifests /manifests ./

FROM dependencies AS web-build
RUN bun install --frozen-lockfile --filter @contrail/web
COPY LICENSE ./
COPY design design
COPY apps/web apps/web
COPY sdk/js sdk/js
# The sky and the type that the page has in common with the landing page (site/shared.ts).
COPY site/shared.ts site/shared.ts
COPY site/src/first.ts site/src/hours.ts site/src/wear.ts site/src/veil.css site/src/
COPY site/assets site/assets
COPY sky/painted sky/painted
COPY sky/src sky/src
COPY apps/receiver-linux/ui/screens/sky/scene apps/receiver-linux/ui/screens/sky/scene
COPY --from=wasm /src/core/contrail-wasm/pkg core/contrail-wasm/pkg
# Its tests compare it with the other apps, which are not here.
RUN rm -r apps/web/test && bun run --cwd apps/web build

# A stage of its own, so that `--build-context web=<folder>` can put another page in its place.
FROM scratch AS web
COPY --from=web-build /src/apps/web/dist /

FROM dependencies AS server
RUN bun install --frozen-lockfile --production --filter @contrail/relay-bun
COPY relay/core/src relay/core/src
COPY relay/bun/src relay/bun/src
COPY LICENSE /app/licences/contrail.txt
RUN bun build relay/bun/src/main.ts relay/bun/src/health.ts --target=bun --outdir=/app \
 && cp -L relay/core/node_modules/hono/LICENSE /app/licences/hono.txt \
 && cp -L relay/core/node_modules/@noble/curves/LICENSE /app/licences/noble-curves.txt \
 && cp -L relay/core/node_modules/@noble/hashes/LICENSE /app/licences/noble-hashes.txt \
 && mkdir -m 700 /data /turn

FROM oven/bun:${BUN_VERSION}-alpine AS relay-only
COPY --from=server /app /app
# Volumes take their owner from these folders.
COPY --from=server --chown=1000:1000 /data /data
COPY --from=server --chown=1000:1000 /turn /turn
ENV NODE_ENV=production DATA_DIR=/data WEB_DIR=/app/web
WORKDIR /app
USER 1000:1000
VOLUME /data
EXPOSE 8080 8443
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --start-interval=1s CMD ["bun", "/app/health.js"]
STOPSIGNAL SIGTERM
ENTRYPOINT ["bun", "/app/main.js"]

FROM relay-only
COPY --from=web / /app/web
