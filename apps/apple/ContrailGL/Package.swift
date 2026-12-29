// swift-tools-version:6.0
import PackageDescription

// The sky's engine without a browser: JavaScriptCore runs it, and what it asks WebGL for is drawn by Metal. README.md says how.
let package = Package(
    name: "ContrailGL",
    platforms: [.tvOS(.v17), .iOS(.v17), .macOS(.v14)],
    products: [.library(name: "ContrailGL", targets: ["ContrailGL"])],
    targets: [
        .target(name: "ContrailGL", swiftSettings: [.swiftLanguageMode(.v5)]),
        .executableTarget(name: "gl-try", dependencies: ["ContrailGL"], swiftSettings: [.swiftLanguageMode(.v5)]),
        .testTarget(name: "ContrailGLTests", dependencies: ["ContrailGL"], swiftSettings: [.swiftLanguageMode(.v5)]),
    ]
)
