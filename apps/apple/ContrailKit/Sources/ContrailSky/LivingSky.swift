import Foundation
#if canImport(UIKit)
import UIKit
public typealias PlatformView = UIView
#elseif canImport(AppKit)
import AppKit
public typealias PlatformView = NSView
#endif

/// Something that draws the living sky, says how it does, and can be closed at any time. What the app says to it and what it
/// says to the app is JSON, in the words of `page.js` (apps/android/shared/src/main/assets/sky): `SkyOrder` and `SkyWord`.
@MainActor
public protocol LivingSky: AnyObject {
    #if canImport(UIKit) || canImport(AppKit)
    /// What is put on the screen. It fills the display and is behind a picture until there is something to see.
    var view: PlatformView { get }
    #endif
    func tell(_ order: String)
    /// Ends it and gives back everything that it had.
    func close()
}

/// Whether this device is given the living sky. What can be told beforehand is asked here, and costs nothing. The rest is found
/// out by whoever draws it, behind a finished picture.
@MainActor
public protocol SkyJudge: AnyObject {
    /// Why there will be no living sky here, or nothing.
    func never() -> String?
    /// What speaks against a sky that moves just now, or nothing.
    ///
    /// - Parameter moves: leave out that somebody has asked for less motion.
    func notNow(moves: Bool) -> String?
    /// The graphics card cannot keep up, which is worth remembering.
    func isTooSlow()
}

/// A rectangle in front of the sky with round corners, in points from the top left. Where it is glass, the sky behind it is
/// frosted. The low sun keeps out from behind all of them.
public struct SkyPane: Equatable, Sendable {
    public var frame: CGRect, radius: CGFloat, isGlass: Bool
    public init(frame: CGRect, radius: CGFloat, isGlass: Bool) {
        self.frame = frame
        self.radius = radius
        self.isGlass = isGlass
    }
}

/// What the app says.
struct SkyOrder: Encodable {
    struct World: Encodable {
        struct Place: Encodable { let lat, lon: Double }
        struct Wind: Encodable { let speed, from: Double }
        struct Clouds: Encodable { let low, mid, high, sight, depth: Double? }
        struct Weather: Encodable { let code: Int, cloud: Double, wind: Wind, unit = "C", temp, at: Double?, sky: Clouds }
        let hour: Double?, place: Place, weather: Weather?, view: String
        /// Given when a test wants something.
        let motion, quality: String?

        init(_ world: SkyWorld, now: Date, wish: SkyStage.Wish?) {
            hour = world.hour
            let at = world.place(at: now)
            place = Place(lat: at.x, lon: at.y)
            weather = world.weather.map {
                Weather(
                    code: $0.code, cloud: $0.cloud, wind: Wind(speed: $0.windSpeed, from: $0.windFrom), temp: $0.celsius, at: $0.at.map { ($0.timeIntervalSince1970 * 1000).rounded() },
                    sky: Clouds(low: $0.low, mid: $0.mid, high: $0.high, sight: $0.sight, depth: $0.depth)
                )
            }
            view = world.outlook.rawValue
            motion = wish == .living || wish == .moving ? "full" : nil
            // The engine finds its own step unless it is told one.
            quality = wish == .living ? "least" : wish == .moving ? "auto" : nil
        }
    }
    struct Pane: Encodable {
        let x, y, width, height, radius: Double, opacity: Int
        init(_ pane: SkyPane) {
            (x, y, width, height) = (Double(pane.frame.minX), Double(pane.frame.minY), Double(pane.frame.width), Double(pane.frame.height))
            radius = Double(min(pane.radius, pane.frame.width / 2, pane.frame.height / 2))
            opacity = pane.isGlass ? 1 : 0
        }
    }

    var `do`: String
    var on: Bool?
    /// How many points wide the display is, in which the panes are measured.
    var width: Double?
    var world: World?
    var panes: [Pane]?
    var forced: Bool?

    var text: String { (try? JSONEncoder().encode(self)).map { String(decoding: $0, as: UTF8.self) } ?? "{}" }
}

/// What the living sky says.
struct SkyWord: Decodable {
    struct Look: Decodable {
        struct Place: Decodable { let min, max, mean: Double }
        struct Corners: Decodable { let name, left, right: Place }
        let light: Double, ground, top: [Double], corners: Corners

        func seen(sunHeight: Double) -> SkyLook {
            func colour(_ of: [Double]) -> SIMD3<Double> { of.count == 3 ? SIMD3(of[0], of[1], of[2]) : SIMD3() }
            func place(_ of: Place) -> SkyLook.Place { .init(min: of.min, max: of.max, mean: of.mean) }
            return SkyLook(
                light: light, ground: colour(ground), top: colour(top), name: place(corners.name), left: place(corners.left), right: place(corners.right), sunHeight: sunHeight
            )
        }
    }
    let what: String
    let card, step, mode, why, detail: String?
    let cost: Double?
    /// Milliseconds from one picture to the next.
    let pace: Double?
    let look: Look?
}
