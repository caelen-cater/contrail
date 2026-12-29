#if canImport(UIKit) || canImport(AppKit)
import Foundation
#if canImport(UIKit)
import UIKit
#else
import AppKit
#endif

/// Asks the system whether this is a device for a living sky, and whether this is the time for one. Once a graphics card has
/// turned out to be too slow it remembers that, so that a display is not kept busy with the same question every evening.
@MainActor
final class DeviceJudge: SkyJudge {
    /// Something of `notNow` has changed, or, with `true`, the system has no memory left.
    var changed: ((_ isShort: Bool) -> Void)?
    private var watched: [any NSObjectProtocol] = []

    /// Devices sold as having 3 GB say a little less. The sky takes some 200 MB, and its process 100 more.
    private static let enough: UInt64 = 2_600 << 20
    private static let found = "sky is too slow"

    init() {
        func watch(_ name: Notification.Name, _ center: NotificationCenter = .default, isShort: Bool = false) {
            watched.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in MainActor.assumeIsolated { self?.changed?(isShort) } })
        }
        watch(.NSProcessInfoPowerStateDidChange)
        watch(ProcessInfo.thermalStateDidChangeNotification)
        #if canImport(UIKit)
        watch(UIAccessibility.reduceMotionStatusDidChangeNotification)
        watch(UIApplication.didReceiveMemoryWarningNotification, isShort: true)
        #else
        watch(NSWorkspace.accessibilityDisplayOptionsDidChangeNotification, NSWorkspace.shared.notificationCenter)
        #endif
    }

    func notNow(moves: Bool) -> String? {
        #if canImport(UIKit)
        let isCalm = UIAccessibility.isReduceMotionEnabled
        #else
        let isCalm = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion
        #endif
        if isCalm, !moves { return "somebody has asked for less motion" }
        if ProcessInfo.processInfo.isLowPowerModeEnabled { return "the battery is being saved" }
        if [.serious, .critical].contains(ProcessInfo.processInfo.thermalState) { return "the device is too hot" }
        return nil
    }

    func never() -> String? {
        let memory = ProcessInfo.processInfo.physicalMemory
        if memory < Self.enough { return "it has \(memory >> 20) MB of memory" }
        return UserDefaults.standard.string(forKey: Self.found) == Self.mark ? "it was too slow when it was tried" : nil
    }

    /// It holds until the app or the system is another one.
    func isTooSlow() { UserDefaults.standard.set(Self.mark, forKey: Self.found) }

    private static var mark: String {
        "\(Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? "") \(Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "") \(ProcessInfo.processInfo.operatingSystemVersionString)"
    }
}

extension SkyStage {
    /// The folder that scripts/sky.sh puts into the apps.
    public static var folder: URL { Bundle.main.resourceURL!.appendingPathComponent("sky") }

    /// - Parameter opens: what draws a living sky here. On an iPhone, an iPad and a Mac it is a page in a web view.
    public convenience init(_ pack: Pack = .display, wish: Wish? = nil, opens: Opening? = SkyStage.window) {
        // Quiet skies never move, so there is nothing to judge.
        let judge = pack == .display ? DeviceJudge() : nil
        self.init(pack, painter: Self.painter(pack), judge: judge, pace: Pace(), opens: opens)
        self.wish = wish
        judge?.changed = { [weak self] isShort in isShort ? self?.isShort() : self?.reconsider() }
    }

    #if os(tvOS)
    /// There is no web view on an Apple TV.
    public static let window: Opening? = nil
    #else
    public static let window: Opening? = { SkyWindow(folder, hear: $0, gone: $1) }
    #endif

    private static func painter(_ pack: Pack) -> any SkyPainter {
        do { return try Pictures(pack, in: folder) } catch {
            // Without the pictures there are the colours of the hour.
            print("sky: there are no finished pictures, \(error)")
            return Nobody()
        }
    }

    private struct Nobody: SkyPainter {
        func paint(_: SkyMoment, width _: Double, height _: Double, scale _: Double, last _: SkyPicture?) async -> SkyPicture? { nil }
    }
}
#endif
