#!/bin/sh
# Makes the Swift package ContrailCore for this Linux machine, as core/build-bindings.sh apple does for a Mac, so
# that ContrailKit can be built and tested without one. Run core/build-bindings.sh first.
set -eu

root=$(cd "$(dirname "$0")/../../.." && pwd)
generated=$root/core/contrail-ffi/generated
library=${CARGO_TARGET_DIR:-$root/target}/debug
package=$generated/linux

[ -f "$generated/swift/ContrailCore.swift" ] || { echo 'Run core/build-bindings.sh first.' >&2; exit 1; }

rm -rf "$package"
mkdir -p "$package/Sources/ContrailCore" "$package/Sources/ContrailCoreFFI"
cp "$generated/swift/ContrailCore.swift" "$package/Sources/ContrailCore/"
cp "$generated/swift/ContrailCoreFFI.h" "$package/Sources/ContrailCoreFFI/"
cat > "$package/Sources/ContrailCoreFFI/module.modulemap" <<MAP
module ContrailCoreFFI {
    header "ContrailCoreFFI.h"
    link "contrail_ffi"
    export *
}
MAP
cat > "$package/Package.swift" <<PACKAGE
// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "ContrailCore",
    products: [.library(name: "ContrailCore", targets: ["ContrailCore"])],
    targets: [
        .systemLibrary(name: "ContrailCoreFFI"),
        .target(name: "ContrailCore", dependencies: ["ContrailCoreFFI"], linkerSettings: [
            .unsafeFlags(["-L$library", "-Xlinker", "-rpath", "-Xlinker", "$library"]),
        ]),
    ]
)
PACKAGE
echo "$package"
