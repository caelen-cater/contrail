import ContrailCore
import Foundation

/// What happened on a socket or to a request. The core names its sockets with numbers.
public enum WireEvent: Sendable {
    case opened(Int64)
    case binary(Int64, Data)
    case text(Int64, String)
    /// The code is missing when the socket never opened or just broke.
    case closed(Int64, Int32?)
    case answered(Int64, HttpResponse?)
}

/// The sockets and the requests that the core asks for. The core opens none itself, because the platform knows about
/// certificates, proxies and permissions.
@MainActor
public protocol Wire: AnyObject {
    var heard: (@MainActor (WireEvent) -> Void)? { get set }

    func open(_ socket: Int64, url: String)
    func send(_ socket: Int64, _ message: WireMessage)
    /// Closes after what was sent before. Nothing is reported about this socket any more.
    func close(_ socket: Int64, code: Int32)
    func fetch(_ request: HttpRequest)
    /// Lets everything go, once what was sent is out.
    func finish()
}

public enum WireMessage: Sendable {
    case binary(Data)
    case text(String)
}
