import ContrailCore
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// Sockets and requests through `URLSession`.
@MainActor
public final class URLSessionWire: Wire {
    public var heard: (@MainActor (WireEvent) -> Void)?

    private struct Socket {
        let task: URLSessionWebSocketTask
        var unsent = 0
        var closeWith: Int32?
    }

    private let delegate = Delegate()
    private let session: URLSession
    private var sockets: [Int64: Socket] = [:]
    private var finishing = false

    public init() {
        let settings = URLSessionConfiguration.ephemeral
        settings.timeoutIntervalForRequest = 10
        #if canImport(Darwin)
        // Waiting for a network would keep the core from trying the next way.
        settings.waitsForConnectivity = false
        #endif
        session = URLSession(configuration: settings, delegate: delegate, delegateQueue: .main)
        delegate.wire = self
    }

    public func open(_ socket: Int64, url: String) {
        guard let address = URL(string: url), !finishing else {
            heard?(.closed(socket, nil))
            return
        }
        let task = session.webSocketTask(with: address)
        task.maximumMessageSize = 1 << 17
        task.taskDescription = String(socket)
        sockets[socket] = Socket(task: task)
        task.resume()
        receive(socket, task)
    }

    private func receive(_ socket: Int64, _ task: URLSessionWebSocketTask) {
        task.receive { [weak self] result in
            Task { @MainActor in
                // A failure is reported by the delegate, with the close code.
                guard let self, self.sockets[socket] != nil, case .success(let message) = result else { return }
                switch message {
                case .data(let data): self.heard?(.binary(socket, data))
                case .string(let text): self.heard?(.text(socket, text))
                @unknown default: break
                }
                if let entry = self.sockets[socket], entry.closeWith == nil { self.receive(socket, task) }
            }
        }
    }

    public func send(_ socket: Int64, _ message: WireMessage) {
        guard let task = sockets[socket]?.task, sockets[socket]?.closeWith == nil else { return }
        sockets[socket]?.unsent += 1
        let raw: URLSessionWebSocketTask.Message = switch message {
        case .binary(let data): .data(data)
        case .text(let text): .string(text)
        }
        task.send(raw) { [weak self] _ in
            Task { @MainActor in
                self?.sockets[socket]?.unsent -= 1
                self?.closeIfDone(socket)
            }
        }
    }

    public func close(_ socket: Int64, code: Int32) {
        sockets[socket]?.closeWith = code
        closeIfDone(socket)
    }

    /// Closing at once could lose what was sent just before.
    private func closeIfDone(_ socket: Int64) {
        guard let entry = sockets[socket], entry.unsent == 0, let code = entry.closeWith else { return }
        sockets[socket] = nil
        entry.task.cancel(with: .init(rawValue: Int(code)) ?? .normalClosure, reason: nil)
        endIfDone()
    }

    fileprivate func opened(_ socket: Int64) {
        if sockets[socket] != nil { heard?(.opened(socket)) }
    }

    fileprivate func closed(_ socket: Int64, _ code: Int32?) {
        guard let entry = sockets.removeValue(forKey: socket) else { return }
        if entry.closeWith == nil { heard?(.closed(socket, code)) }
        endIfDone()
    }

    public func fetch(_ request: HttpRequest) {
        let id = request.id
        Task { @MainActor in
            let answer = await self.answer(to: request)
            self.heard?(.answered(id, answer))
        }
    }

    /// Makes a request and waits for the answer. Nothing when there was none.
    public func answer(to request: HttpRequest) async -> HttpResponse? {
        guard let url = URL(string: request.url) else { return nil }
        var http = URLRequest(url: url, timeoutInterval: 10)
        http.httpMethod = request.method
        if let bearer = request.bearer { http.setValue("Bearer \(bearer)", forHTTPHeaderField: "Authorization") }
        if let body = request.body {
            http.httpBody = Data(body.utf8)
            http.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        guard let (data, response) = try? await session.data(for: http), let response = response as? HTTPURLResponse else {
            return nil
        }
        return HttpResponse(
            status: Int32(response.statusCode),
            retryAfter: response.value(forHTTPHeaderField: "Retry-After").flatMap(Int64.init),
            body: data
        )
    }

    public func finish() {
        finishing = true
        endIfDone()
    }

    private func endIfDone() {
        if finishing, sockets.isEmpty { session.finishTasksAndInvalidate() }
    }

    private final class Delegate: NSObject, URLSessionWebSocketDelegate, @unchecked Sendable {
        /// Only touched on the main queue, which is the delegate queue of the session.
        weak var wire: URLSessionWire?

        private func tell(_ task: URLSessionTask, _ news: @escaping @MainActor (URLSessionWire, Int64) -> Void) {
            guard let socket = task.taskDescription.flatMap(Int64.init) else { return }
            MainActor.assumeIsolated {
                if let wire { news(wire, socket) }
            }
        }

        func urlSession(_: URLSession, webSocketTask task: URLSessionWebSocketTask, didOpenWithProtocol _: String?) {
            tell(task) { $0.opened($1) }
        }

        func urlSession(
            _: URLSession, webSocketTask task: URLSessionWebSocketTask,
            didCloseWith code: URLSessionWebSocketTask.CloseCode, reason _: Data?
        ) {
            let code = Int32(code.rawValue)
            tell(task) { $0.closed($1, code) }
        }

        func urlSession(_: URLSession, task: URLSessionTask, didCompleteWithError _: Error?) {
            // The code of a close that came without the message above, such as one from a proxy.
            let code = (task as? URLSessionWebSocketTask).map(\.closeCode.rawValue).flatMap { $0 > 0 ? Int32($0) : nil }
            tell(task) { $0.closed($1, code) }
        }

        #if canImport(Security)
        func urlSession(
            _: URLSession, didReceive challenge: URLAuthenticationChallenge,
            completionHandler: @escaping @Sendable (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
        ) {
            let space = challenge.protectionSpace
            // A relay at home makes its own certificate. What it passes on is sealed, so it is believed there, and
            // nowhere else.
            if space.authenticationMethod == NSURLAuthenticationMethodServerTrust, isPrivateAddress(space.host),
               let trust = space.serverTrust {
                completionHandler(.useCredential, URLCredential(trust: trust))
            } else {
                completionHandler(.performDefaultHandling, nil)
            }
        }
        #endif
    }
}

/// Whether a host is a number on a private network, or a name that only such a network knows.
func isPrivateAddress(_ host: String) -> Bool {
    if host == "localhost" || host.hasSuffix(".local") { return true }
    let parts = host.split(separator: ".").compactMap { UInt8($0) }
    if parts.count == 4, host.split(separator: ".").count == 4 {
        switch (parts[0], parts[1]) {
        case (10, _), (127, _), (192, 168), (169, 254), (172, 16...31): return true
        default: return false
        }
    }
    let six = host.trimmingCharacters(in: ["[", "]"]).lowercased()
    return six == "::1" || six.contains(":") && (six.hasPrefix("fe80:") || six.hasPrefix("fc") || six.hasPrefix("fd"))
}
