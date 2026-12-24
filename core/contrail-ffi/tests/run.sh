#!/bin/sh
# Compiles and runs the test program of one language, and compiles the example in
# README.md. Build the sources first, with core/build-bindings.sh.
#
#   core/contrail-ffi/tests/run.sh kotlin    needs a JDK and kotlinc, or KOTLINC
#   core/contrail-ffi/tests/run.sh swift     needs swiftc, or SWIFTC
set -eu

here=$(cd "$(dirname "$0")" && pwd)
crate=$(dirname "$here")
root=$(cd "$crate/../.." && pwd)
generated=$crate/generated
target=${CARGO_TARGET_DIR:-$root/target}
library=$target/debug
work=$target/ffi-tests
cache=${CONTRAIL_CACHE:-${XDG_CACHE_HOME:-$HOME/.cache}/contrail}

[ -d "$generated/kotlin" ] && [ -d "$generated/swift" ] || { echo 'Run core/build-bindings.sh first.' >&2; exit 1; }

maven() { # path under the repository, checksum; prints where the file is
  file=$cache/maven/$(basename "$1")
  if ! echo "$2  $file" | sum >/dev/null 2>&1; then
    mkdir -p "$cache/maven"
    # Maven Central answers build machines with "429 Too Many Requests" at times. Google keeps a copy of it.
    # Whoever answers, the checksum below decides whether the file is the right one.
    for from in https://repo.maven.apache.org/maven2 https://maven-central.storage-download.googleapis.com/maven2; do
      rm -f "$file.part"
      curl -fsSL --retry 2 --retry-delay 3 -o "$file.part" "$from/$1" && break
    done
    [ -s "$file.part" ] || { echo "$1 could not be fetched" >&2; exit 1; }
    echo "$2  $file.part" | sum >/dev/null || { echo "$1 is not what it should be" >&2; rm -f "$file.part"; exit 1; }
    mv "$file.part" "$file"
  fi
  echo "$file"
}

sum() {
  if command -v sha256sum >/dev/null; then sha256sum -c -; else shasum -a 256 -c -; fi
}

example() { # language; prints the only block of code after its marker
  awk -v marker="<!-- example: $1 -->" '
    $0 == marker { found = 1; next }
    found && /^```/ { if (inside) exit; inside = 1; next }
    inside { print }
  ' "$crate/README.md"
}

case ${1:-} in
  kotlin)
    kotlinc=${KOTLINC:-kotlinc}
    jna=$(maven net/java/dev/jna/jna/5.19.1/jna-5.19.1.jar 4fb141dd8ef6b0585ffceea4bc49602fbc6312fa977e2c488794ea3e6aafecae)
    okhttp=$(maven com/squareup/okhttp3/okhttp-jvm/5.5.1/okhttp-jvm-5.5.1.jar 4039527bd1f2e40b66e20b0e52c689cf56074b938ea02678141495f5160f1047)
    okio=$(maven com/squareup/okio/okio-jvm/3.19.0/okio-jvm-3.19.0.jar 66035b05da4b8f6b60840bd0abaedc2b317ffa456d89312bec3382b1501adbda)
    rm -rf "$work/kotlin"
    mkdir -p "$work/kotlin"
    example kotlin > "$work/kotlin/Example.kt"
    [ -s "$work/kotlin/Example.kt" ] || { echo 'README.md has no Kotlin example.' >&2; exit 1; }
    "$kotlinc" -include-runtime -cp "$jna:$okhttp:$okio" -d "$work/kotlin/test.jar" \
      "$generated/kotlin" "$here/kotlin" "$work/kotlin/Example.kt"
    java -Djna.library.path="$library" -cp "$work/kotlin/test.jar:$jna" ConversationKt
    ;;
  swift)
    swiftc=${SWIFTC:-swiftc}
    rm -rf "$work/swift"
    mkdir -p "$work/swift"
    example swift > "$work/swift/Example.swift"
    [ -s "$work/swift/Example.swift" ] || { echo 'README.md has no Swift example.' >&2; exit 1; }
    # A module of its own, as in an app: that shows what is not public.
    "$swiftc" -parse-as-library -module-name ContrailCore -I "$generated/swift" \
      -emit-library -static -emit-module -emit-module-path "$work/swift/ContrailCore.swiftmodule" \
      -o "$work/swift/libContrailCore.a" "$generated/swift/ContrailCore.swift"
    "$swiftc" -parse-as-library -typecheck -swift-version 6 -I "$work/swift" -I "$generated/swift" "$work/swift/Example.swift"
    "$swiftc" -module-name Conversation -I "$work/swift" -I "$generated/swift" \
      -L "$work/swift" -lContrailCore -L "$library" -lcontrail_ffi -Xlinker -rpath -Xlinker "$library" \
      -o "$work/swift/test" "$here/swift/main.swift"
    "$work/swift/test"
    ;;
  *) sed -n '2,6s/^# \{0,1\}//p' "$0" >&2; exit 2 ;;
esac
