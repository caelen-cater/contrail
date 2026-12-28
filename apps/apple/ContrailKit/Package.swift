// swift-tools-version:6.0
import PackageDescription

// On a Mac the core is an XCFramework (core/build-bindings.sh apple). On Linux, where everything that does not need
// Apple's frameworks is built and tested too, it is the library of that machine (scripts/linux-core.sh).
#if os(macOS)
let core = Package.Dependency.package(name: "ContrailCore", path: "../../../core/contrail-ffi/generated/apple")
let webrtc: [Package.Dependency] = [.package(url: "https://github.com/livekit/webrtc-xcframework", exact: "150.7871.10")]
let media: [Target.Dependency] = [.product(name: "LiveKitWebRTC", package: "webrtc-xcframework")]
#else
let core = Package.Dependency.package(name: "ContrailCore", path: "../../../core/contrail-ffi/generated/linux")
let webrtc: [Package.Dependency] = []
let media: [Target.Dependency] = []
#endif

let package = Package(
    name: "ContrailKit",
    platforms: [.iOS(.v17), .tvOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "ContrailKit", targets: ["ContrailKit"]),
        .library(name: "ContrailSky", targets: ["ContrailSky"]),
        .library(name: "ContrailMedia", targets: ["ContrailMedia"]),
        .library(name: "ContrailLook", targets: ["ContrailLook"]),
    ],
    dependencies: [core] + webrtc,
    targets: [
        .target(name: "ContrailKit", dependencies: [.product(name: "ContrailCore", package: "ContrailCore")]),
        .target(name: "ContrailMedia", dependencies: ["ContrailKit"] + media),
        .target(name: "ContrailSky", resources: [.process("Resources")]),
        .target(name: "ContrailLook", dependencies: ["ContrailKit", "ContrailSky"], resources: [.process("Resources")]),
        .executableTarget(name: "contrail-probe", dependencies: ["ContrailKit"]),
        .testTarget(name: "ContrailKitTests", dependencies: ["ContrailKit"]),
        .testTarget(name: "ContrailSkyTests", dependencies: ["ContrailSky"], resources: [.copy("Fixtures")]),
    ]
)
