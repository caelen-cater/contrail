#!/bin/sh
# Builds the core for Swift and Kotlin into core/contrail-ffi/generated.
#
#   core/build-bindings.sh                   the library for this machine, and the sources
#   core/build-bindings.sh android [folder]  also the libraries for Android, as jniLibs
#   core/build-bindings.sh apple             also a Swift package with an XCFramework (on a Mac)
set -eu

# The oldest systems that the libraries run on.
ANDROID_API=${ANDROID_API:-23}
export IPHONEOS_DEPLOYMENT_TARGET="${IPHONEOS_DEPLOYMENT_TARGET:-16.0}"
export TVOS_DEPLOYMENT_TARGET="${TVOS_DEPLOYMENT_TARGET:-16.0}"
export MACOSX_DEPLOYMENT_TARGET="${MACOSX_DEPLOYMENT_TARGET:-13.0}"
ANDROID_TARGETS='aarch64-linux-android armv7-linux-androideabi x86_64-linux-android i686-linux-android'
APPLE_TARGETS='aarch64-apple-ios aarch64-apple-ios-sim x86_64-apple-ios aarch64-apple-tvos aarch64-apple-tvos-sim aarch64-apple-darwin x86_64-apple-darwin'

root=$(cd "$(dirname "$0")/.." && pwd)
target=${CARGO_TARGET_DIR:-$root/target}
out=$root/core/contrail-ffi/generated
platform=${1:-}

need() { # program, what to do about it
  command -v "$1" >/dev/null || { echo "$1 is not installed. $2" >&2; exit 1; }
}

need_targets() {
  for triple in "$@"; do
    rustup target list --installed | grep -qx "$triple" || { echo "A target is missing. Run: rustup target add $*" >&2; exit 1; }
  done
}

case $platform in
  '') ;;
  android)
    jni=${2:-$out/android/jniLibs}
    case $jni in /*) ;; *) jni=$PWD/$jni ;; esac
    need cargo-ndk 'Run: cargo install --locked cargo-ndk --version 4.1.2'
    # shellcheck disable=SC2086
    need_targets $ANDROID_TARGETS
    ;;
  apple)
    [ "$(uname -s)" = Darwin ] || { echo 'An XCFramework can only be built on a Mac.' >&2; exit 1; }
    need xcodebuild 'Install Xcode.'
    # shellcheck disable=SC2086
    need_targets $APPLE_TARGETS
    ;;
  *) sed -n '2,6s/^# \{0,1\}//p' "$0" >&2; exit 2 ;;
esac

cd "$root"

# The generators go first: building them writes the library too, with other features.
cargo build --locked -p contrail-ffi --features bindgen --bins
cargo build --locked -p contrail-ffi --lib

case "$(uname -s)" in
  Darwin) library=$target/debug/libcontrail_ffi.dylib ;;
  *) library=$target/debug/libcontrail_ffi.so ;;
esac

# The sources are read from a library with its symbols, which a release build lacks.
rm -rf "$out/kotlin" "$out/swift"
mkdir -p "$out/kotlin" "$out/swift"
"$target/debug/uniffi-bindgen" generate --language kotlin --no-format --out-dir "$out/kotlin" "$library"
"$target/debug/uniffi-bindgen-swift" "$library" "$out/swift" --swift-sources --headers --modulemap \
  --module-name ContrailCoreFFI --modulemap-filename module.modulemap

echo "core/contrail-ffi/generated/kotlin and swift, from $library"

if [ "$platform" = android ]; then
  rm -rf "$jni/arm64-v8a/libcontrail_ffi.so" "$jni/armeabi-v7a/libcontrail_ffi.so" "$jni/x86_64/libcontrail_ffi.so" "$jni/x86/libcontrail_ffi.so"
  mkdir -p "$jni"
  core/without-paths.sh cargo ndk --platform "$ANDROID_API" -t arm64-v8a -t armeabi-v7a -t x86_64 -t x86 -o "$jni" \
    build --locked --release -p contrail-ffi --lib
  core/without-paths.sh --check "$jni"/*/libcontrail_ffi.so
  echo "$jni"
fi

if [ "$platform" = apple ]; then
  for triple in $APPLE_TARGETS; do
    core/without-paths.sh cargo rustc --locked --release -p contrail-ffi --lib --crate-type staticlib --target "$triple"
    core/without-paths.sh --check "$target/$triple/release/libcontrail_ffi.a"
  done
  built() { echo "$target/$1/release/libcontrail_ffi.a"; }

  package=$out/apple
  work=$target/xcframework
  rm -rf "$package" "$work"
  mkdir -p "$package/Sources/ContrailCore" "$work/ios-simulator" "$work/macos" "$work/headers/ContrailCoreFFI"

  # One slice holds every processor of a platform.
  lipo -create "$(built aarch64-apple-ios-sim)" "$(built x86_64-apple-ios)" -output "$work/ios-simulator/libcontrail_ffi.a"
  lipo -create "$(built aarch64-apple-darwin)" "$(built x86_64-apple-darwin)" -output "$work/macos/libcontrail_ffi.a"

  # Xcode puts the headers of every such framework in one folder, so ours have a folder
  # of their own, with the name of the module.
  cp "$out/swift/ContrailCoreFFI.h" "$out/swift/module.modulemap" "$work/headers/ContrailCoreFFI/"
  xcodebuild -create-xcframework \
    -library "$(built aarch64-apple-ios)" -headers "$work/headers" \
    -library "$work/ios-simulator/libcontrail_ffi.a" -headers "$work/headers" \
    -library "$(built aarch64-apple-tvos)" -headers "$work/headers" \
    -library "$(built aarch64-apple-tvos-sim)" -headers "$work/headers" \
    -library "$work/macos/libcontrail_ffi.a" -headers "$work/headers" \
    -output "$package/ContrailCoreFFI.xcframework"

  cp "$out/swift/ContrailCore.swift" "$package/Sources/ContrailCore/"
  cat > "$package/Package.swift" <<PACKAGE
// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "ContrailCore",
    platforms: [.iOS("$IPHONEOS_DEPLOYMENT_TARGET"), .tvOS("$TVOS_DEPLOYMENT_TARGET"), .macOS("$MACOSX_DEPLOYMENT_TARGET")],
    products: [.library(name: "ContrailCore", targets: ["ContrailCore"])],
    targets: [
        .binaryTarget(name: "ContrailCoreFFI", path: "ContrailCoreFFI.xcframework"),
        .target(name: "ContrailCore", dependencies: ["ContrailCoreFFI"]),
    ]
)
PACKAGE
  echo "$package"
fi
