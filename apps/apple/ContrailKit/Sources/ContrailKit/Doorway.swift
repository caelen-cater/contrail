#if canImport(Network)
import ContrailCore
import Foundation
import Network

/// Takes connections from devices on the same network, and tells that network that this display is here.
@MainActor
public final class Doorway {
    /// The port that is open. It is the usual one, unless something else has it.
    public private(set) var port: UInt16?
    /// Told when there is a port, and when there is another one.
    public var opened: ((UInt16) -> Void)?

    private let wire: DisplayWire
    private let accept: () -> Int64?
    private var listener: NWListener?
    private var service: NWListener.Service?
    private var visitors: [ObjectIdentifier: NWConnection] = [:]

    private static let mostVisitors = 64, mostFromOne = 16

    /// - Parameter accept: gives the name of the socket to the core.
    public init(wire: DisplayWire, accept: @escaping () -> Int64?) {
        self.wire = wire
        self.accept = accept
    }

    public func open(on wanted: UInt16? = UInt16(defaultPort())) {
        close()
        let socket = NWProtocolWebSocket.Options()
        socket.autoReplyPing = true
        socket.maximumMessageSize = 1 << 17
        let parameters = NWParameters(tls: nil, tcp: NWProtocolTCP.Options())
        parameters.allowLocalEndpointReuse = true
        parameters.defaultProtocolStack.applicationProtocols.insert(socket, at: 0)
        guard let listener = try? NWListener(using: parameters, on: wanted.flatMap(NWEndpoint.Port.init) ?? .any) else {
            if wanted != nil { open(on: nil) }
            return
        }
        listener.service = service
        listener.stateUpdateHandler = { [weak self, weak listener] state in
            guard let self, let listener else { return }
            MainActor.assumeIsolated {
                guard listener === self.listener else { return }
                switch state {
                case .ready:
                    port = listener.port?.rawValue
                    if let port { opened?(port) }
                case .failed:
                    // The port is taken, or the network went away while the device slept.
                    if port == nil, wanted != nil { return open(on: nil) }
                    close()
                    Task { @MainActor [weak self] in
                        try? await Task.sleep(for: .seconds(2))
                        if let self, self.listener == nil { open() }
                    }
                default: break
                }
            }
        }
        listener.newConnectionHandler = { [weak self] connection in
            guard let self else { return connection.cancel() }
            MainActor.assumeIsolated { greet(connection) }
        }
        self.listener = listener
        listener.start(queue: .main)
    }

    public func close() {
        listener?.cancel()
        listener = nil
        port = nil
    }

    public func advertise(_ advertisement: Advertisement) {
        let service = NWListener.Service(
            name: advertisement.instance, type: serviceType(), domain: nil, txtRecord: NWTXTRecord(advertisement.txt)
        )
        self.service = service
        listener?.service = service
    }

    private func greet(_ connection: NWConnection) {
        func host(_ endpoint: NWEndpoint) -> String { if case .hostPort(let host, _) = endpoint { "\(host)" } else { "" } }
        let from = host(connection.endpoint)
        guard visitors.count < Self.mostVisitors, visitors.values.count(where: { host($0.endpoint) == from }) < Self.mostFromOne
        else { return connection.cancel() }
        let key = ObjectIdentifier(connection)
        visitors[key] = connection
        connection.stateUpdateHandler = { [weak self, weak connection] state in
            guard let self, let connection else { return }
            MainActor.assumeIsolated {
                switch state {
                case .ready:
                    guard let socket = accept() else { return connection.cancel() }
                    wire.adopt(connection, as: socket)
                case .failed, .cancelled:
                    visitors[key] = nil
                    wire.lost(connection)
                default: break
                }
            }
        }
        connection.start(queue: .main)
    }
}

/// The sockets of a display: the one to its site, and those of devices that came straight to it.
@MainActor
public final class DisplayWire: Wire {
    public var heard: (@MainActor (WireEvent) -> Void)?

    private let site = URLSessionWire()
    private var visitors: [Int64: NWConnection] = [:]
    /// Those that have not said anything yet.
    private var silent: Set<Int64> = []

    public init() {
        site.heard = { [weak self] event in self?.heard?(event) }
    }

    func adopt(_ connection: NWConnection, as socket: Int64) {
        visitors[socket] = connection
        silent.insert(socket)
        receive(socket, connection)
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(10))
            guard let self, silent.remove(socket) != nil else { return }
            visitors.removeValue(forKey: socket)?.cancel()
            heard?(.closed(socket, nil))
        }
    }

    func lost(_ connection: NWConnection) {
        guard let socket = visitors.first(where: { $0.value === connection })?.key else { return }
        end(socket, nil)
    }

    private func end(_ socket: Int64, _ code: Int32?) {
        silent.remove(socket)
        guard let connection = visitors.removeValue(forKey: socket) else { return }
        connection.cancel()
        heard?(.closed(socket, code))
    }

    private func receive(_ socket: Int64, _ connection: NWConnection) {
        connection.receiveMessage { [weak self] data, context, _, error in
            guard let self else { return }
            MainActor.assumeIsolated {
                guard self.visitors[socket] === connection else { return }
                let kind = context?.protocolMetadata(definition: NWProtocolWebSocket.definition) as? NWProtocolWebSocket.Metadata
                guard error == nil, let kind else { return self.end(socket, nil) }
                switch kind.opcode {
                case .binary: self.heard?(.binary(socket, data ?? Data()))
                case .text: self.heard?(.text(socket, String(decoding: data ?? Data(), as: UTF8.self)))
                case .close: return self.end(socket, Self.number(kind.closeCode))
                default: break
                }
                self.silent.remove(socket)
                if self.visitors[socket] === connection { self.receive(socket, connection) }
            }
        }
    }

    public func open(_ socket: Int64, url: String) { site.open(socket, url: url) }

    public func send(_ socket: Int64, _ message: WireMessage) {
        guard let connection = visitors[socket] else { return site.send(socket, message) }
        let (data, opcode): (Data, NWProtocolWebSocket.Opcode) = switch message {
        case .binary(let data): (data, .binary)
        case .text(let text): (Data(text.utf8), .text)
        }
        put(data, NWProtocolWebSocket.Metadata(opcode: opcode), on: connection)
    }

    private func put(
        _ data: Data?, _ kind: NWProtocolWebSocket.Metadata, on connection: NWConnection,
        then: @escaping @Sendable () -> Void = {}
    ) {
        let context = NWConnection.ContentContext(identifier: "contrail", metadata: [kind])
        connection.send(content: data, contentContext: context, isComplete: true, completion: .contentProcessed { _ in then() })
    }

    public func close(_ socket: Int64, code: Int32) {
        guard let connection = visitors.removeValue(forKey: socket) else { return site.close(socket, code: code) }
        silent.remove(socket)
        let goodbye = NWProtocolWebSocket.Metadata(opcode: .close)
        goodbye.closeCode = code == 1000 ? .protocolCode(.normalClosure)
            : code == 1001 ? .protocolCode(.goingAway) : .privateCode(UInt16(clamping: code))
        put(nil, goodbye, on: connection) { connection.cancel() }
    }

    private static func number(_ code: NWProtocolWebSocket.CloseCode) -> Int32? {
        switch code {
        case .protocolCode(let code): Int32(code.rawValue)
        case .applicationCode(let code), .privateCode(let code): Int32(code)
        @unknown default: nil
        }
    }

    public func fetch(_ request: HttpRequest) { site.fetch(request) }

    public func finish() {
        for (socket, _) in visitors { close(socket, code: 1001) }
        site.finish()
    }
}

/// The addresses of this device on its own networks, for the link that others open.
public enum HomeNetwork {
    public static func addresses(port: UInt16) -> [String] {
        var first: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&first) == 0 else { return [] }
        defer { freeifaddrs(first) }
        var found: [String] = []
        for entry in sequence(first: first, next: { $0?.pointee.ifa_next }) {
            guard let entry, let address = entry.pointee.ifa_addr, address.pointee.sa_family == UInt8(AF_INET),
                  entry.pointee.ifa_flags & UInt32(IFF_LOOPBACK) == 0, entry.pointee.ifa_flags & UInt32(IFF_UP) != 0
            else { continue }
            // Wired and wireless networks are `en`. What else there is belongs to tunnels, phones and virtual machines.
            guard String(cString: entry.pointee.ifa_name).hasPrefix("en") else { continue }
            var text = [CChar](repeating: 0, count: Int(NI_MAXHOST))
            guard getnameinfo(address, socklen_t(address.pointee.sa_len), &text, socklen_t(text.count), nil, 0, NI_NUMERICHOST) == 0
            else { continue }
            let ip = text.withUnsafeBufferPointer { String(cString: $0.baseAddress!) }
            if !ip.hasPrefix("169.254.") { found.append("\(ip):\(port)") }
        }
        return found
    }
}

/// Everything that makes a display one that can be found: the open door, the announcement, and the addresses in the link.
@MainActor
public final class DisplayHost {
    public let model: DisplayModel
    private let doorway: Doorway
    private var network: NetworkWatch?

    public init(profile: DeviceProfile, player: any CastPlayer, vault: any Vault, drawer: Drawer) {
        let wire = DisplayWire()
        let model = DisplayModel(profile: profile, player: player, vault: vault, drawer: drawer) { wire }
        self.model = model
        doorway = Doorway(wire: wire) { [weak model] in model?.acceptDirect() }
    }

    public func start() {
        model.advertise = { [weak self] in self?.doorway.advertise($0) }
        doorway.opened = { [weak self] _ in self?.look() }
        model.start()
        doorway.open()
        network = NetworkWatch { [weak self] isThere in
            self?.look()
            if isThere { self?.model.hurry() }
        }
    }

    /// The app is in front again, after the system had stopped its sockets.
    public func wake() {
        if doorway.port == nil { doorway.open() }
        look()
        model.hurry()
    }

    private func look() {
        if let port = doorway.port { model.listens(at: HomeNetwork.addresses(port: port)) }
    }

    public func stop() {
        network?.stop()
        network = nil
        doorway.close()
        model.stop()
    }
}
#endif
