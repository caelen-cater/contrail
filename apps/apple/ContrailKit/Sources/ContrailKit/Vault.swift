import Foundation
#if canImport(Security)
import Security
#endif

/// Where keys and pairings are kept.
@MainActor
public protocol Vault: AnyObject {
    func read(_ name: String) -> Data?
    func write(_ data: Data?, _ name: String)
}

/// For tests and for a device whose keychain does not work.
@MainActor
public final class MemoryVault: Vault {
    private var kept: [String: Data] = [:]
    public init() {}
    public func read(_ name: String) -> Data? { kept[name] }
    public func write(_ data: Data?, _ name: String) { kept[name] = data }
}

/// A part of a vault with names of its own. The keys of the display that a device can be are not those of the sender: the
/// two are different devices to everybody else.
@MainActor
public final class Shelf: Vault {
    private let vault: any Vault, name: String
    public init(_ vault: any Vault, _ name: String = "display") { (self.vault, self.name) = (vault, name) }
    public func read(_ name: String) -> Data? { vault.read("\(self.name).\(name)") }
    public func write(_ data: Data?, _ name: String) { vault.write(data, "\(self.name).\(name)") }
}

#if canImport(Security)
/// The keychain, for this device only: nothing in it goes into a backup or to another device.
///
/// A Mac has two. The one that keeps that promise is open to apps with a signature that allows it (Signed.yml). An app that
/// nobody has signed, as in tests, has to make do with the old one, a file that is copied along with everything else.
@MainActor
public final class KeychainVault: Vault {
    private let service: String
    /// The keychain group that the app shares with its extensions.
    private let group: String?
    #if os(macOS)
    /// Whether this is the keychain that stays on this Mac.
    public private(set) var isBound = false
    #endif

    public init(service: String = "sh.contrail", group: String? = nil) {
        self.service = service
        self.group = group
        #if os(macOS)
        isBound = true
        // Only writing says whether the app may. Reading finds nothing, and does not say why.
        let status = SecItemAdd(query("probe").merging([kSecValueData: Data()]) { $1 } as CFDictionary, nil)
        isBound = status == errSecSuccess || status == errSecDuplicateItem
        if isBound { write(nil, "probe") }
        #endif
    }

    private func query(_ name: String) -> [CFString: Any] {
        var query: [CFString: Any] = [
            kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: name,
        ]
        if let group { query[kSecAttrAccessGroup] = group }
        #if os(macOS)
        if isBound { query[kSecUseDataProtectionKeychain] = true }
        #endif
        return query
    }

    public func read(_ name: String) -> Data? {
        var query = query(name)
        query[kSecReturnData] = true
        query[kSecMatchLimit] = kSecMatchLimitOne
        var found: CFTypeRef?
        guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess else { return nil }
        return found as? Data
    }

    public func write(_ data: Data?, _ name: String) {
        guard let data else {
            SecItemDelete(query(name) as CFDictionary)
            return
        }
        let change: [CFString: Any] = [
            kSecValueData: data, kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]
        let status = SecItemUpdate(query(name) as CFDictionary, change as CFDictionary)
        if status == errSecItemNotFound {
            SecItemAdd(query(name).merging(change) { $1 } as CFDictionary, nil)
        }
    }

    /// Whether what is written can be read again. An app that is not signed may have no keychain.
    public var works: Bool {
        let probe = Data("contrail".utf8)
        write(probe, "probe")
        defer { write(nil, "probe") }
        return read("probe") == probe
    }
}
#endif

extension Vault {
    /// The keys of this device, made the first time that somebody asks.
    public func identity(_ make: () -> Data) -> Data {
        if let known = read("identity") { return known }
        let fresh = make()
        write(fresh, "identity")
        return fresh
    }
}
