// swift-tools-version:6.0
import Foundation
import PackageDescription

// On a Mac the core is an XCFramework (core/build-bindings.sh apple), and there is a screen and a player. On Linux,
// where everything that does not need Apple's frameworks is built and tested too, the core is the library of that
// machine (scripts/linux-core.sh).
#if os(macOS)
let core = "../../../core/contrail-ffi/generated/apple"
let onMac: [Target.Dependency] = ["ContrailMedia"]
#else
let core = "../../../core/contrail-ffi/generated/linux"
let onMac: [Target.Dependency] = []
#endif

let package = Package(
    name: "ContrailKit",
    platforms: [.iOS(.v17), .tvOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "ContrailKit", targets: ["ContrailKit"]),
        .library(name: "ContrailSky", targets: ["ContrailSky"]),
    ],
    dependencies: [.package(name: "ContrailCore", path: core)],
    targets: [
        .target(name: "ContrailKit", dependencies: [.product(name: "ContrailCore", package: "ContrailCore")]),
        .target(name: "ContrailSky", resources: [.process("Resources")]),
        .executableTarget(name: "contrail-probe", dependencies: ["ContrailKit", "ContrailSky"] + onMac),
        .testTarget(name: "ContrailKitTests", dependencies: ["ContrailKit"]),
        .testTarget(name: "ContrailSkyTests", dependencies: ["ContrailSky"], resources: [.copy("Fixtures")]),
    ]
)

#if os(macOS)
package.products += [
    .library(name: "ContrailMedia", targets: ["ContrailMedia"]),
    .library(name: "ContrailLook", targets: ["ContrailLook"]),
]
// The one build of WebRTC that also runs on Apple TV. Its classes begin with LK.
package.dependencies.append(.package(url: "https://github.com/livekit/webrtc-xcframework", exact: "150.7871.10"))
package.targets += [
    .target(
        name: "ContrailMedia",
        dependencies: ["ContrailKit", .product(name: "LiveKitWebRTC", package: "webrtc-xcframework")],
        // WebRTC calls back on threads of its own and says nothing about it in its headers.
        swiftSettings: ProcessInfo.processInfo.environment["CONTRAIL_STRICT"] == nil ? [.swiftLanguageMode(.v5)] : []
    ),
    .target(name: "ContrailLook", dependencies: ["ContrailKit", "ContrailSky"], resources: [.process("Resources")]),
]
#endif
