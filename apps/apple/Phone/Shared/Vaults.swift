import ContrailKit
import UIKit

/// What the app and its extensions have in common: they are one device to every display.
@MainActor
enum Vaults {
    static let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "0"

    /// The keychain that the extensions can read as well. An app that nobody has signed has only its own.
    static let shared: any Vault = {
        let group = Bundle.main.infoDictionary?["ContrailKeychainGroup"] as? String, vault = KeychainVault(group: group)
        return vault.works ? vault : KeychainVault()
    }()

    static func profile(part: String) -> DeviceProfile {
        DeviceProfile(
            name: UIDevice.current.name, kind: UIDevice.current.userInterfaceIdiom == .pad ? .tablet : .phone, app: "contrail-\(part)/\(version)",
            capabilities: Capabilities(modes: [.url, .mirror, .file], video: [VideoCapability(codec: "h264", width: 1920, height: 1080, fps: 60)], audio: [])
        )
    }
}
