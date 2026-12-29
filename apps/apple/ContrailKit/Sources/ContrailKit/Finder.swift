#if canImport(Network)
import ContrailCore
import dnssd
import Foundation
import Network

/// Finds displays on the network that this device is on. The system asks the person for permission the first time.
@MainActor
public final class Finder {
    public var changed: (([DiscoveredReceiver]) -> Void)?
    /// Whether the person, or whoever manages the device, does not let the app look around.
    public private(set) var isBlocked = false { didSet { if isBlocked != oldValue { blocked?(isBlocked) } } }
    /// Told when that changes.
    public var blocked: ((Bool) -> Void)?

    private var browser: NWBrowser?
    private var found: [NWEndpoint: Found] = [:]

    private struct Found {
        var name: String
        var txt: [String: String]
        var resolver: Resolver?
        var addresses: [String] = []
    }

    public init() {}

    public func start() {
        guard browser == nil else { return }
        let browser = NWBrowser(for: .bonjourWithTXTRecord(type: serviceType(), domain: nil), using: NWParameters())
        browser.browseResultsChangedHandler = { [weak self] results, _ in
            MainActor.assumeIsolated { self?.take(results) }
        }
        browser.stateUpdateHandler = { [weak self] state in
            guard let self else { return }
            MainActor.assumeIsolated {
                switch state {
                case .waiting(.dns(DNSServiceErrorType(kDNSServiceErr_PolicyDenied))): isBlocked = true
                case .ready: isBlocked = false
                case .failed:
                    // It does not begin again by itself.
                    stop()
                    Task { @MainActor [weak self] in
                        try? await Task.sleep(for: .seconds(2))
                        self?.start()
                    }
                default: break
                }
            }
        }
        self.browser = browser
        browser.start(queue: .main)
    }

    /// The person may have been in the settings and allowed it.
    public func wake() {
        guard isBlocked else { return }
        stop()
        start()
    }

    public func stop() {
        browser?.cancel()
        browser = nil
        for one in found.values { one.resolver?.stop() }
        found = [:]
        tell()
    }

    private func take(_ results: Set<NWBrowser.Result>) {
        var still: Set<NWEndpoint> = []
        for result in results {
            guard case .service(let name, let type, let domain, _) = result.endpoint else { continue }
            still.insert(result.endpoint)
            var txt: [String: String] = [:]
            if case .bonjour(let record) = result.metadata { txt = record.dictionary }
            if found[result.endpoint]?.txt == txt { continue }
            var entry = found[result.endpoint] ?? Found(name: name, txt: txt)
            entry.txt = txt
            if entry.resolver == nil {
                let endpoint = result.endpoint
                entry.resolver = Resolver(name: name, type: type, domain: domain) { [weak self] addresses in
                    guard let self, found[endpoint] != nil else { return }
                    found[endpoint]?.addresses = addresses
                    tell()
                }
            }
            found[result.endpoint] = entry
        }
        for (endpoint, gone) in found where !still.contains(endpoint) {
            gone.resolver?.stop()
            found[endpoint] = nil
        }
        tell()
    }

    private func tell() {
        var seen: [String: DiscoveredReceiver] = [:]
        for one in found.values {
            guard let receiver = readDiscovered(instance: one.name, txt: one.txt, addresses: one.addresses) else { continue }
            // One display on two networks is still one display.
            if let other = seen[receiver.receiver], other.addresses.count >= receiver.addresses.count { continue }
            seen[receiver.receiver] = receiver
        }
        changed?(Array(seen.values))
    }
}

/// Where a service listens, as `<address>:<port>`, for as long as it is asked to look. `NWBrowser` gives names only, and
/// the core wants addresses.
@MainActor
private final class Resolver {
    private var service: DNSServiceRef?
    private var lookUp: DNSServiceRef?
    private var port: UInt16 = 0
    private var addresses: Set<String> = []
    private let told: ([String]) -> Void

    init(name: String, type: String, domain: String, told: @escaping ([String]) -> Void) {
        self.told = told
        let context = Unmanaged.passUnretained(self).toOpaque()
        let status = DNSServiceResolve(&service, 0, 0, name, type, domain, { _, _, interface, error, _, host, port, _, _, context in
            guard error == kDNSServiceErr_NoError, let host, let context else { return }
            let name = String(cString: host), port = UInt16(bigEndian: port), resolver = Unmanaged<Resolver>.fromOpaque(context)
            MainActor.assumeIsolated { resolver.takeUnretainedValue().find(name, port, interface) }
        }, context)
        if status == kDNSServiceErr_NoError { DNSServiceSetDispatchQueue(service, .main) }
    }

    private func find(_ host: String, _ port: UInt16, _ interface: UInt32) {
        if let lookUp { DNSServiceRefDeallocate(lookUp) }
        lookUp = nil
        self.port = port
        addresses = []
        let context = Unmanaged.passUnretained(self).toOpaque()
        let status = DNSServiceGetAddrInfo(
            &lookUp, 0, interface, DNSServiceProtocol(kDNSServiceProtocol_IPv4), host, { _, flags, _, error, _, address, _, context in
                guard error == kDNSServiceErr_NoError, let address, let context else { return }
                var text = [CChar](repeating: 0, count: Int(NI_MAXHOST))
                guard getnameinfo(address, socklen_t(address.pointee.sa_len), &text, socklen_t(text.count), nil, 0, NI_NUMERICHOST) == 0
                else { return }
                let isThere = flags & DNSServiceFlags(kDNSServiceFlagsAdd) != 0, ip = text.withUnsafeBufferPointer { String(cString: $0.baseAddress!) }
                let resolver = Unmanaged<Resolver>.fromOpaque(context)
                MainActor.assumeIsolated { resolver.takeUnretainedValue().hear(ip, isThere) }
            }, context
        )
        if status == kDNSServiceErr_NoError { DNSServiceSetDispatchQueue(lookUp, .main) }
    }

    private func hear(_ address: String, _ isThere: Bool) {
        if isThere { addresses.insert("\(address):\(port)") } else { addresses.remove("\(address):\(port)") }
        told(addresses.sorted())
    }

    func stop() {
        if let service { DNSServiceRefDeallocate(service) }
        if let lookUp { DNSServiceRefDeallocate(lookUp) }
        (service, lookUp) = (nil, nil)
    }
}
#endif
