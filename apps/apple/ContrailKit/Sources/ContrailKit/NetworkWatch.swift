#if canImport(Network)
import Foundation
import Network

/// Tells when this device is on a network again, or on another one, so that nobody waits out a pause that was meant for a
/// network that is down.
@MainActor
public final class NetworkWatch {
    private let monitor = NWPathMonitor()

    /// - Parameter changed: told whether there is a network now.
    public init(_ changed: @escaping @MainActor (Bool) -> Void) {
        monitor.pathUpdateHandler = { path in
            let isThere = path.status == .satisfied
            MainActor.assumeIsolated { changed(isThere) }
        }
        monitor.start(queue: .main)
    }

    public func stop() { monitor.cancel() }
}
#endif
