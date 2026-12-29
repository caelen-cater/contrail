#!/bin/sh
# Writes the notices that go with the app into its resources: shared/src/main/res/raw/licences.txt.
# Run it after a change of a dependency. The Rust half comes from core/notices.sh.
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
repository=$(cd "$here/../.." && pwd)
out=$here/shared/src/main/res/raw/licences.txt
mkdir -p "$(dirname "$out")"

{
  cat <<'INTRO'
Contrail is under the Apache License 2.0, below. It contains the software and the works of others, under these licences.

Under the Apache License 2.0
  AndroidX, Jetpack Compose, CameraX and Media3, by The Android Open Source Project
  Kotlin, kotlinx.coroutines and kotlinx.serialization, by JetBrains s.r.o. and contributors
  OkHttp and Okio, by Square, Inc.
  ZXing, by the ZXing authors
  Java Native Access (JNA), by Timothy Wall and others, which can be had under this licence or the LGPL 2.1

Under the Mozilla Public License 2.0
  UniFFI, by Mozilla. Its source is at https://github.com/mozilla/uniffi-rs, and the licence at https://mozilla.org/MPL/2.0/

Under the SIL Open Font License 1.1, below
  Mona Sans and Mona Sans Mono, by GitHub
  The word in the logo is drawn from Geist, by The Geist Project Authors

Under the BSD licence below
  WebRTC, by The WebRTC project authors, as built by the webrtc-sdk project (https://github.com/webrtc-sdk/android).
  The parts of others in it are listed at https://webrtc.googlesource.com/src/+/refs/heads/main/LICENSE and in its third_party folder

In the public domain
  The map of the moon, by NASA (Lunar Reconnaissance Orbiter)
  The stars, from the Bright Star Catalogue of Yale University, 5th revised edition (D. Hoffleit and W. H. Warren Jr., 1991)

Weather data by Open-Meteo.com, under CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/)


================================================================
WebRTC

Copyright (c) 2011, The WebRTC project authors. All rights reserved.

Redistribution and use in source and binary forms, with or without modification, are permitted provided that the following conditions are met:

  * Redistributions of source code must retain the above copyright notice, this list of conditions and the following disclaimer.

  * Redistributions in binary form must reproduce the above copyright notice, this list of conditions and the following disclaimer in the documentation and/or other materials provided with the distribution.

  * Neither the name of Google nor the names of its contributors may be used to endorse or promote products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.

INTRO
  printf '\n================================================================\nMona Sans\n\n'
  cat "$repository/design/fonts/LICENSE-Mona-Sans.txt"
  printf '\n================================================================\nThe Apache License 2.0\n\n'
  cat "$repository/LICENSE"
  printf '\n================================================================\nThe core of Contrail\n\n'
  "$repository/core/notices.sh" contrail-ffi aarch64-linux-android
} | sed 's/[[:space:]]*$//' > "$out"
wc -c "$out"
