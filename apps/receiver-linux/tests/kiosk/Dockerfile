# What the kiosk needs to run, and what its test needs to look at it.
FROM debian:trixie
RUN apt-get update && apt-get install -y --no-install-recommends \
      labwc cog dbus dbus-user-session ca-certificates fonts-noto-core libgl1-mesa-dri \
      gstreamer1.0-plugins-base gstreamer1.0-plugins-good gstreamer1.0-plugins-bad \
      gstreamer1.0-libav gstreamer1.0-nice grim wtype procps \
    && rm -rf /var/lib/apt/lists/*
