import Foundation

// The aircraft and the trails they leave. Nothing is remembered from one frame to the next: which flights there are,
// where each one is and how old every part of its trail is all follow from the time and a number for the place. A
// display that has just been switched on therefore shows the same sky as one that has been watching all afternoon.

struct Trail {
    var id: Int
    /// Where the aircraft is, along which line the trail streams away from it, and to which side the wind draws it out.
    var head, axis, lee: Vector2
    var pace, age, life, spread, mark: Double
}

struct Craft {
    var at, heading: Vector2
    var speed: Double
    /// Every aircraft blinks to its own count.
    var beat: Double
}

/// Finds the flights of a moment. It keeps the last few dozen, because a frame asks for the same ones again and again.
final class Traffic {
    /// One flight comes into the picture in every stretch of this many seconds, and stays in it for at least `stay` of
    /// them. Every second flight leaves a trail that outlasts the next two: that is the old, spread trail that is always
    /// there as well.
    private static let every = 160.0, stay = 1.45
    /// Seconds an aircraft has been flying before it reaches the start of its way.
    private static let lead = 70.0
    /// How many flights ago a trail can still be from.
    private static let back = 9
    /// The wind a little further down blows this far round from the wind up there.
    private static let shear = Vector2(cos(0.7), sin(0.7))

    private struct Flight {
        var enters: Double, start, heading: Vector2, speed, crossing: Double
        var lasts: Vector3, spread, mark: Double
    }
    private struct Name: Hashable { var number: Int, sky: String, aspect: Int }
    private var kept: [Name: Flight] = [:]

    /// Where a flight crosses the picture: two points, 0 to 1 from the top left.
    private static func course(_ dice: inout Dice) -> (Vector2, Vector2) {
        let kind = dice.roll(), flip = dice.roll() < 0.5
        var from, to: Vector2
        if kind < 0.6 {
            // From one side of the picture to the other, well above the lower corners.
            from = Vector2(-0.05, mix(0.1, 0.52, dice.roll()))
            to = Vector2(1.05, mix(0.06, 0.5, dice.roll()))
            if abs(to.y - from.y) < 0.09 { to.y = from.y > 0.3 ? from.y - 0.14 : from.y + 0.14 }
        } else if kind < 0.8 {
            // In from the side and out through the top, which is overhead.
            from = Vector2(-0.05, mix(0.2, 0.56, dice.roll()))
            to = Vector2(mix(0.35, 0.95, dice.roll()), -0.05)
        } else {
            // Out of the distance: it comes up from the horizon, where its trail narrows to a point, between the clock
            // and the right edge, and no part of its way lies behind the clock.
            let low = mix(0.74, 0.84, dice.roll())
            from = Vector2(mix(0.44, 0.9, dice.roll()), low)
            to = Vector2(mix(0.12, 0.9, dice.roll()), -0.05)
            let reach = (low - 0.62) / (low + 0.05)
            if from.x + (to.x - from.x) * reach < 0.39 { to.x = from.x + (0.39 - from.x) / reach }
            return dice.roll() < 0.5 ? (from, to) : (to, from)
        }
        return flip ? (Vector2(1 - from.x, from.y), Vector2(1 - to.x, to.y)) : (from, to)
    }

    private func flight(_ number: Int, _ sky: Sky, _ at: Double, _ aspect: Double) -> Flight {
        let name = Name(number: number, sky: sky.key, aspect: Int((aspect * 1000).rounded()))
        if let known = kept[name] { return known }
        var dice = Dice((bits(number + 20011) &* 2_246_822_519) ^ sky.spot)
        let (a, b) = { (Camera.onLayer($0.0, aspect), Camera.onLayer($0.1, aspect)) }(Self.course(&dice))
        let way = length(b - a)
        // The part of its way on which it is in the picture, a little inside the edges.
        var first = 1.0, last = 0.0
        for i in 0...64 {
            let share = Double(i) / 64
            guard let spot = Camera.layerSpot(a + (b - a) * share, aspect), spot.x > 0.03, spot.x < 0.97, spot.y > 0.03, spot.y < 0.9
            else { continue }
            first = min(first, share)
            last = max(last, share)
        }
        // As fast as aircraft are. One whose way is short flies it slowly enough to be seen for as long as the others.
        let crossing = max(way / mix(0.016, 0.022, dice.roll()), Self.stay * Self.every / max(0.2, last - first)), speed = way / crossing
        let enters = Double(number) * Self.every + (dice.roll() - 0.5) * 0.3 * Self.every - first * crossing
        // The camera's bearing when the flight is half way picks the patch of sky it crosses.
        let bearing = sky.bearingIn(enters + crossing / 2 - at) * radian, turn = Vector2(cos(bearing), sin(bearing))
        let start = Camera.toWorld(a, turn), end = Camera.toWorld(b, turn)
        let lasts = Vector3(dice.roll(), dice.roll(), dice.roll())
        let made = Flight(
            enters: enters, start: start, heading: (end - start) / way, speed: speed, crossing: crossing, lasts: lasts,
            spread: mix(0.75, 1.3, dice.roll()), mark: dice.roll() * 200
        )
        if kept.count > 60 { kept.removeAll() }
        kept[name] = made
        return made
    }

    /// Every flight whose trail can still be seen. `t` is the sky's clock in seconds, and `at` when `sky` was worked out.
    func at(_ t: Double, _ sky: Sky, from at: Double, aspect: Double) -> (trails: [Trail], craft: [Craft]) {
        let slot = Int((t / Self.every).rounded(.down))
        var trails: [Trail] = [], craft: [Craft] = []
        // Seen from below, a trail is drawn out towards the side the wind beneath it blows to.
        let wind = { $0 == 0 ? 1 : $0 }(length(sky.stream)), shear = Self.shear
        let lee = Vector2(sky.stream.x * shear.x - sky.stream.y * shear.y, sky.stream.x * shear.y + sky.stream.y * shear.x) / wind
        for number in stride(from: slot + 1, through: slot - Self.back, by: -1) {
            let f = flight(number, sky, at, aspect), isEven = number.isMultiple(of: 2)
            // Most trails stay for minutes and spread. In dry air they are gone a few lengths behind the aircraft.
            let isLasting = isEven || f.lasts.x < 0.2 + sky.damp * 0.5
            let life = isLasting
                ? Self.every * (isEven ? mix(3, 3.8, f.lasts.y) : mix(1.4, 2.8, f.lasts.y)) * (0.85 + 0.3 * sky.damp) : mix(14, 42, f.lasts.z)
            let flown = t - f.enters
            if flown < -Self.lead || flown > f.crossing + life + 40 { continue }
            let place = f.start + f.heading * (f.speed * flown)
            // Each part of the trail stays in the air it was left in, and that air moves: seen from the aircraft the
            // trail streams away along its own line, a little off the line of flight.
            let away = f.heading * f.speed - sky.stream, pace = length(away)
            trails.append(Trail(
                id: number, head: place, axis: away / pace, lee: lee, pace: pace, age: flown + Self.lead, life: life, spread: f.spread, mark: f.mark
            ))
            if flown > -8, flown < f.crossing + 8 {
                craft.append(Craft(at: place, heading: f.heading, speed: f.speed, beat: (f.mark * 37).truncatingRemainder(dividingBy: 1300) / 1300))
            }
        }
        return (trails, craft)
    }
}
