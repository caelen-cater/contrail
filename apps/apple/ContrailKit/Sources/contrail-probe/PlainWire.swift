#if os(Linux)
import ContrailCore
import ContrailKit
import Foundation
import Glibc

/// WebSockets without encryption, for this program only: Foundation has none on Linux. Requests go through
/// `URLSession`, as they do on Apple's platforms.
@MainActor
final class PlainWire: Wire {
    var heard: (@MainActor (WireEvent) -> Void)?
    private var sockets: [Int64: PlainSocket] = [:]
    private let http = URLSessionWire()

    init() {
        http.heard = { [weak self] event in self?.heard?(event) }
    }

    func open(_ socket: Int64, url: String) {
        guard let address = URL(string: url), address.scheme == "ws", let host = address.host() else {
            heard?(.closed(socket, nil))
            return
        }
        let path = address.path() + (address.query().map { "?\($0)" } ?? "")
        sockets[socket] = PlainSocket(host: host, port: address.port ?? 80, path: path) { [weak self] news in
            guard let self, self.sockets[socket] != nil else { return }
            switch news {
            case .opened: self.heard?(.opened(socket))
            case .binary(let data): self.heard?(.binary(socket, data))
            case .text(let text): self.heard?(.text(socket, text))
            case .closed(let code):
                self.sockets[socket] = nil
                self.heard?(.closed(socket, code))
            }
        }
    }

    func send(_ socket: Int64, _ message: WireMessage) {
        switch message {
        case .binary(let data): sockets[socket]?.write(2, data)
        case .text(let text): sockets[socket]?.write(1, Data(text.utf8))
        }
    }

    func close(_ socket: Int64, code: Int32) {
        sockets.removeValue(forKey: socket)?.write(8, Data([UInt8(code >> 8 & 255), UInt8(code & 255)]))
    }

    func fetch(_ request: HttpRequest) { http.fetch(request) }
    func finish() {}
}

private final class PlainSocket: @unchecked Sendable {
    enum News: Sendable { case opened, binary(Data), text(String), closed(Int32?) }

    private let out = DispatchQueue(label: "contrail.probe.out")
    private var file: Int32 = -1
    private let told: @MainActor @Sendable (News) -> Void

    init(host: String, port: Int, path: String, told: @escaping @MainActor @Sendable (News) -> Void) {
        self.told = told
        out.suspend()
        Thread.detachNewThread { [self] in
            file = Self.connect(host, port)
            let key = Data((0..<16).map { _ in UInt8.random(in: 0...255) }).base64EncodedString()
            let hello = "GET \(path) HTTP/1.1\r\nHost: \(host):\(port)\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: \(key)\r\nSec-WebSocket-Version: 13\r\n\r\n"
            put(Data(hello.utf8))
            var head = Data()
            while !head.suffix(4).elementsEqual(Data("\r\n\r\n".utf8)), let byte = take(1) { head += byte }
            out.resume()
            guard head.starts(with: Data("HTTP/1.1 101".utf8)) else { return end(nil) }
            tell(.opened)
            read()
        }
    }

    private func tell(_ news: News) { DispatchQueue.main.async { [told] in MainActor.assumeIsolated { told(news) } } }

    private func end(_ code: Int32?) {
        tell(.closed(code))
        out.async { [self] in
            if file >= 0 { Glibc.close(file) }
            file = -1
        }
    }

    private static func connect(_ host: String, _ port: Int) -> Int32 {
        var hints = addrinfo(), found: UnsafeMutablePointer<addrinfo>?
        hints.ai_family = AF_INET
        hints.ai_socktype = Int32(SOCK_STREAM.rawValue)
        guard getaddrinfo(host, String(port), &hints, &found) == 0, let first = found else { return -1 }
        defer { freeaddrinfo(found) }
        let file = socket(first.pointee.ai_family, first.pointee.ai_socktype, 0)
        return Glibc.connect(file, first.pointee.ai_addr, first.pointee.ai_addrlen) == 0 ? file : -1
    }

    private func put(_ data: Data) {
        data.withUnsafeBytes { bytes in
            var sent = 0
            while file >= 0, sent < bytes.count {
                let more = Glibc.send(file, bytes.baseAddress! + sent, bytes.count - sent, Int32(MSG_NOSIGNAL))
                if more <= 0 { return }
                sent += more
            }
        }
    }

    private func take(_ count: Int) -> Data? {
        var data = Data(count: count), got = 0
        while got < count {
            let more = data.withUnsafeMutableBytes { recv(file, $0.baseAddress! + got, count - got, 0) }
            if more <= 0 { return nil }
            got += more
        }
        return data
    }

    func write(_ kind: UInt8, _ body: Data) {
        out.async { [self] in
            var frame = Data([0x80 | kind])
            if body.count < 126 { frame.append(0x80 | UInt8(body.count)) }
            else { frame += [0x80 | 126, UInt8(body.count >> 8), UInt8(body.count & 255)] }
            let mask = (0..<4).map { _ in UInt8.random(in: 0...255) }
            frame += mask
            frame += body.enumerated().map { $1 ^ mask[$0 % 4] }
            put(frame)
            if kind == 8 { shutdown(file, Int32(SHUT_WR)) }
        }
    }

    private func read() {
        while true {
            guard let head = take(2) else { return end(nil) }
            var length = Int(head[1] & 127)
            if length > 125 {
                guard let more = take(length == 126 ? 2 : 8) else { return end(nil) }
                length = more.reduce(0) { $0 << 8 | Int($1) }
            }
            guard let body = length == 0 ? Data() : take(length) else { return end(nil) }
            switch head[0] & 15 {
            case 1: tell(.text(String(decoding: body, as: UTF8.self)))
            case 2: tell(.binary(body))
            case 8: return end(body.count >= 2 ? Int32(body[0]) << 8 | Int32(body[1]) : 1005)
            case 9: write(10, body)
            default: break
            }
        }
    }
}
#endif
