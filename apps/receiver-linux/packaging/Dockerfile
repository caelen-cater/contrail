# Builds the kiosk receiver for Debian 13 and Raspberry Pi OS (trixie), for arm64
# and amd64, on either. From the root of the repository:
#
#   docker buildx build -f apps/receiver-linux/packaging/Dockerfile \
#     --platform linux/arm64 --output dist .
#
# It leaves dist/contrail-receiver-<architecture>.tar.gz, which holds the program and
# install.sh. The compiler runs on the machine that builds, so there is no emulation.

FROM --platform=$BUILDPLATFORM rust:1-trixie AS build
ARG TARGETARCH

RUN set -eu; \
    case "$TARGETARCH" in \
      arm64) triple=aarch64-linux-gnu; rust=aarch64-unknown-linux-gnu ;; \
      amd64) triple=x86_64-linux-gnu; rust=x86_64-unknown-linux-gnu ;; \
      *) echo "there is no kiosk for $TARGETARCH" >&2; exit 1 ;; \
    esac; \
    dpkg --add-architecture "$TARGETARCH"; \
    apt-get update; \
    apt-get install -y --no-install-recommends \
      pkgconf "gcc-$(echo "$triple" | tr _ -)" "libc6-dev:$TARGETARCH" \
      "libgstreamer1.0-dev:$TARGETARCH" "libgstreamer-plugins-base1.0-dev:$TARGETARCH" \
      "libgstreamer-plugins-bad1.0-0:$TARGETARCH" \
      "libwayland-dev:$TARGETARCH" "libxkbcommon-dev:$TARGETARCH"; \
    # Only its headers for WebRTC are needed. Installed, it brings all of OpenCV. \
    cd /tmp; \
    apt-get download "libgstreamer-plugins-bad1.0-dev:$TARGETARCH"; \
    dpkg-deb -x libgstreamer-plugins-bad1.0-dev_*.deb /; \
    rm -r /tmp/*.deb /var/lib/apt/lists/*; \
    rustup target add "$rust"; \
    printf 'export TRIPLE=%s RUST_TARGET=%s\n' "$triple" "$rust" > /target.env; \
    { \
      echo "[target.$rust]"; \
      echo "linker = \"$triple-gcc\""; \
    } >> "$CARGO_HOME/config.toml"

WORKDIR /src
COPY . .

ARG CARGO_BUILD_JOBS
RUN --mount=type=cache,target=/usr/local/cargo/registry \
    --mount=type=cache,target=/src/target,id=contrail-kiosk-$TARGETARCH \
    set -eu; . /target.env; \
    export PKG_CONFIG_ALLOW_CROSS=1 PKG_CONFIG_LIBDIR="/usr/lib/$TRIPLE/pkgconfig:/usr/share/pkgconfig"; \
    export "CC_$(echo "$RUST_TARGET" | tr - _)=$TRIPLE-gcc"; \
    core/without-paths.sh cargo build --release --locked -p contrail-receiver --no-default-features --features airplay,kiosk --target "$RUST_TARGET"; \
    out="/out/contrail-receiver-$TARGETARCH"; \
    mkdir -p "$out"; \
    cp "target/$RUST_TARGET/release/contrail-receiver" "$out/"; \
    cd apps/receiver-linux/packaging; \
    cp -R install.sh README.md cec cursor labwc pam systemd "$out/"; \
    cp /src/LICENSE "$out/"; \
    cp ../assets/fonts/LICENSE-*.txt "$out/"; \
    /src/core/notices.sh contrail-receiver "$RUST_TARGET" --no-default-features --features airplay,kiosk > "$out/THIRD-PARTY.txt"; \
    tar -C /out -czf "/out/contrail-receiver-$TARGETARCH.tar.gz" "contrail-receiver-$TARGETARCH"; \
    rm -r "$out"

FROM scratch
COPY --from=build /out /
