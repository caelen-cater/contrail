import Foundation

// From flights to what is drawn: each trail becomes a ribbon of corners that follows its line across the layer, wide
// enough for everything the trail's shader paints inside it, and each aircraft a few soft dots. All of it is worked out
// again for every frame, at the size of the display.

/// What `trail_corners` in the shader reads: place, lie, air and light, 12 numbers.
typealias TrailCorner = (SIMD4<Float>, SIMD4<Float>, SIMD4<Float>)
/// What `dot_corners` reads: a place in pixels, where in the dot, and the ink.
typealias DotCorner = (SIMD4<Float>, SIMD4<Float>)

struct Ribbons {
    /// A ribbon: which of the corners are its, and the trail's own numbers in one.
    struct Run { var first: Int, count: Int, mark: Double }
    var corners: [Float] = [], runs: [Run] = [], dots: [Float] = []
    static let trailFloats = 12, dotFloats = 8
}

struct FlightLight {
    /// The colour of what is far up (used at night, when it is the moon's), the colour the sun adds near itself, and a
    /// colour darker than the sky overhead.
    var lit, sun, dark: Vector3
    var sunDirection: Vector3
    /// How much of a trail shows, the clock, and whether lights blink.
    var seen: Double, t: Double, blinks: Bool
}

// How a trail is drawn, in hundredths of the shorter side of the display where it says vmin.
private let line = 0.3, farLine = 0.13       // least width of a trail overhead, and near the horizon
private let fine = 0.075, apart = 0.21       // the two lines close behind the aircraft, and how far each is from the middle
private let gapFrom = 1.2, gapTo = 4.6       // seconds behind the aircraft over which its trail appears
private let mergeFrom = 7.0, mergeTo = 16.0  // seconds over which the two lines become one
private let pixel = 0.7                      // the finest line that is drawn, in pixels
private let clear = 1.6                      // the gap is never shorter than this in the picture
private let gone = 0.93                      // the share of its time after which nothing of a trail is left
private let oldFrom = 10.0, oldTo = 60.0     // seconds over which a line turns into a streak of cloud
private let youngFor = 22.0, stepOf = 6.0    // corners stand close behind the aircraft, and after that stay with the air
private let grow = 0.00023, swingOf = 0.00023
private let edgeYoung = 2.2, edgeOld = 1.5, leeReach = 1.3, stray = 0.65
private let unit = 0.02                      // what an aircraft flies in a second
private let terminator = 0.16                // degrees the sun stands higher for every layer unit towards it
private let flashEvery = 1.15
private let near = 0.35

/// The light of the sun on a trail by how high the sun stands where the trail is: height, red, green, blue, and how much of
/// it still arrives. Far up the sun sets later than on the ground, and its last light is gold, then salmon, then rose.
private let sunlight: [(Double, SIMD4<Double>)] = [
    (-9.5, [0.5, 0.24, 0.34, 0]), (-8, [0.66, 0.31, 0.38, 0.5]), (-6.5, [0.92, 0.41, 0.4, 0.85]), (-5, [1, 0.5, 0.42, 1]),
    (-3, [1, 0.58, 0.45, 1]), (-1.2, [1, 0.65, 0.44, 1]), (0.5, [1, 0.75, 0.48, 1]), (2.5, [1, 0.85, 0.58, 1]), (5, [1, 0.93, 0.76, 1]),
    (9, [1, 0.975, 0.91, 1]), (16, [1, 1, 1, 1]),
]
private func sunlightAt(_ height: Double) -> SIMD4<Double> {
    var i = 1
    while i < sunlight.count - 1, sunlight[i].0 < height { i += 1 }
    let (a, b) = (sunlight[i - 1], sunlight[i]), t = clamp((height - a.0) / (b.0 - a.0))
    return a.1 + (b.1 - a.1) * t
}

/// A number between -1 and 1 for a whole number and a seed, and one that wanders smoothly as `x` grows.
private func lot(_ i: Int, _ seed: UInt32) -> Double {
    var h = (bits(i) ^ seed) &* 0x9e37_79b1
    h ^= h >> 15
    h = h &* 0x85eb_ca6b
    h ^= h >> 13
    return Double(h) / 2_147_483_648 - 1
}
private func wander(_ x: Double, _ seed: UInt32) -> Double {
    let i = x.rounded(.down), f = x - i, a = lot(Int(i), seed)
    return a + (lot(Int(i) + 1, seed) - a) * f * f * f * (f * (f * 6 - 15) + 10)
}

/// The picture that flights are laid out for.
private struct Lens {
    let width, height, focal: Double, turn: Vector2

    init(_ width: Double, _ height: Double, _ turn: Vector2) {
        (self.width, self.height, self.turn) = (width, height, turn)
        focal = height / (2 * Camera.half)
    }

    /// A place on the layer: across and away from the camera, how deep in the picture, and its pixel.
    struct Spot { var across, away, depth, x, y: Double }

    func locate(_ place: Vector2) -> Spot? {
        let seen = Camera.toCamera(place, turn), depth = Camera.up + seen.y * Camera.level
        if depth < 0.03 { return nil }
        return Spot(
            across: seen.x, away: seen.y, depth: depth, x: width / 2 + seen.x / depth * focal,
            y: height / 2 - (Camera.level - seen.y * Camera.up) / depth * focal
        )
    }

    /// How many pixels one unit of the layer covers at a place, along a direction on the layer.
    func pixels(_ spot: Spot, along direction: Vector2) -> Double {
        let d = Camera.toCamera(direction, turn), slant = d.x * spot.depth - spot.across * Camera.level * d.y
        return focal * (slant * slant + d.y * d.y).squareRoot() / (spot.depth * spot.depth)
    }

    /// The ages between which a trail, taken as a straight line, is in or near the picture.
    func between(_ least: Double, _ most: Double, _ trail: Trail, _ margin: Double) -> (Double, Double) {
        let head = Camera.toCamera(trail.head, turn), perAge = Camera.toCamera(trail.axis, turn) * -trail.pace
        let depth = Camera.up + head.y * Camera.level, depthPerAge = perAge.y * Camera.level
        let up = (Camera.level - head.y * Camera.up) * focal, upPerAge = -perAge.y * Camera.up * focal
        let wide = width / 2 + margin, tall = height / 2 + margin
        var from = least, to = most
        // In front of the camera, right of the left edge, left of the right, below the top, above the foot.
        for (now, change) in [
            (depth - 0.03, depthPerAge), (head.x * focal + wide * depth, perAge.x * focal + wide * depthPerAge),
            (wide * depth - head.x * focal, wide * depthPerAge - perAge.x * focal), (tall * depth - up, tall * depthPerAge - upPerAge),
            (tall * depth + up, tall * depthPerAge + upPerAge),
        ] {
            if change > 1e-12 { from = max(from, -now / change) } else if change < -1e-12 { to = min(to, -now / change) } else if now < 0 { to = -1 }
        }
        return (from, to)
    }
}

/// One part of a trail: how old, where, and whether it is near enough to the picture to be worth corners.
private struct Node { var age: Double, at: Vector2, spot: Lens.Spot?, isNear: Bool }

extension Ribbons {
    init(_ traffic: (trails: [Trail], craft: [Craft]), width: Double, height: Double, turn: Vector2, light: FlightLight) {
        let lens = Lens(width, height, turn), vmin = min(width, height) / 100, margin = near * max(width, height)
        let sun = light.sunDirection, sunHeight = asin(clamp(sun.y, -1, 1)) / radian
        let level = Vector2(sun.x, sun.z), sunWay = level / { $0 == 0 ? 1 : $0 }(length(level))
        // What lights a trail the sun no longer reaches: the sky itself, so a slate a little lighter and greyer than the
        // sky behind it, and in the night whatever the palette says the moon gives.
        let dim = light.dark, grey = luma(dim), slate = mix(dim, Vector3(repeating: grey), 0.45) * 2 + 0.085
        let rest = mix(light.lit, slate, smooth(-14, -9, sunHeight))
        corners.reserveCapacity(12_000)

        var nodes: [Node] = []
        for trail in traffic.trails {
            let most = min(trail.age, trail.life * gone), seed = bits((trail.mark * 8191).rounded(.down))
            let bend = swingOf * trail.spread * (0.55 + 0.9 * fraction(trail.mark * 13))
            // Far away an aircraft crosses few pixels a second, and the gap and the two lines behind it would be too short
            // to see: there they are drawn as if the air took longer over them.
            let slow = lens.locate(trail.head).map { clamp(clear * vmin / (gapTo * trail.pace * lens.pixels($0, along: trail.axis)), 1, 12) } ?? 1
            let span = lens.between(0.9 * slow, most, trail, margin), first = span.0 - stepOf, last = span.1 + stepOf, young = min(most, youngFor * slow)

            nodes.removeAll(keepingCapacity: true)
            func note(_ age: Double) {
                // Every part of a trail drifts with the air it was left in, and no two stretches of air drift quite
                // alike: the longer ago, the further from the line.
                let left = trail.age - age, off = age * bend * (0.7 * wander(left / 190, seed) + 0.38 * wander(left / 61, seed &+ 7919))
                let at = trail.head - trail.axis * (trail.pace * age) + Vector2(trail.axis.y, -trail.axis.x) * off, spot = lens.locate(at)
                let isNear = spot.map { $0.x > -margin && $0.x < width + margin && $0.y > -margin && $0.y < height + margin } ?? false
                nodes.append(Node(age: age, at: at, spot: spot, isNear: isNear))
            }
            if first <= last {
                var age = 0.9 * slow
                while age < young, age <= last {
                    if age >= first { note(age) }
                    age = age * 1.14 + 0.3 * slow
                }
                var step = ((trail.age - max(young, first)) / stepOf).rounded(.down)
                while step >= 0 {
                    let age = trail.age - step * stepOf
                    if age >= most || age > last { break }
                    if age > young { note(age) }
                    step -= 1
                }
                if most <= last { note(most) }
            }

            let tilt = fraction(trail.mark * 7) < 0.5 ? -0.6 : 0.6
            let mark = trail.mark.rounded(.down) + 200 * clamp((trail.pace / unit * 80).rounded(), 8, 240) + clamp(trail.life / 1024, 0.002, 0.998)
            var begun = corners.count / Self.trailFloats
            for i in 0...nodes.count {
                let isWanted = i < nodes.count && nodes[i].spot != nil
                    && (nodes[i].isNear || (i > 0 && nodes[i - 1].isNear) || (i < nodes.count - 1 && nodes[i + 1].isNear))
                let corner = corners.count / Self.trailFloats
                guard isWanted, let spot = nodes[i].spot else {
                    if corner - begun >= 4 { runs.append(Run(first: begun, count: corner - begun, mark: mark)) }
                    else { corners.removeLast((corner - begun) * Self.trailFloats) }
                    begun = corners.count / Self.trailFloats
                    continue
                }
                let age = nodes[i].age
                // Which way the trail runs here, from its neighbours, and so which way is across it.
                let before = i > 0 && nodes[i - 1].spot != nil ? i - 1 : i, after = i < nodes.count - 1 && nodes[i + 1].spot != nil ? i + 1 : i
                var run = nodes[after].at - nodes[before].at
                let way = length(run)
                run = way > 1e-9 ? run / way : -trail.axis
                let side = Vector2(-run.y, run.x)
                let per = lens.pixels(spot, along: side), far = (spot.across * spot.across + 1 + spot.away * spot.away).squareRoot(), high = 1 / far
                let wide = 0.0011 + grow * trail.spread * age * age / (age + 60), fresh = 1 - smooth(mergeFrom, mergeTo, age / slow), old = smooth(oldFrom, oldTo, age)
                // A trail that goes while it is still a line gets finer towards its end.
                let taper = 1 - 0.55 * smooth(trail.life * 0.4, trail.life, age) * (1 - old)
                let natural = mix(max(wide * per, vmin * mix(farLine, line, smooth(0.1, 0.42, high))), max(0.0011 * per, fine * vmin), fresh) * taper
                // Never finer than the display can draw: it is fainter instead.
                let broad = max(natural, pixel), gap = max(0.0032 * per, apart * vmin) * fresh
                var strength = 3.2 * pow(0.0013 / wide, 0.56) * smooth(gapFrom, gapTo, age / slow) * (1 - smooth(trail.life * 0.7, trail.life * gone, age))
                strength *= smooth(0.012, 0.15, high) * light.seen * natural / broad
                // The side it is drawn out to: the one the wind below carries its falling ice to, and the one towards the
                // horizon, because what has fallen out of a trail is seen below it.
                let out = { $0 == 0 ? 1 : $0 }((spot.across * spot.across + spot.away * spot.away).squareRoot())
                let outward = Camera.toWorld(Vector2(spot.across, spot.away), turn) / out + trail.lee * 0.7
                let lean = clamp(1.8 * (side * outward).sum() / { $0 == 0 ? 1 : $0 }(length(outward)) + tilt, -1, 1), drawn = abs(lean) * old
                // Its light: the sun as it stands where this part of the trail is, or what is left when it is gone, and more
                // near the sun.
                let shine = sunlightAt(sunHeight + terminator * (spot.across * sunWay.x + spot.away * sunWay.y))
                let glow = exp(-max(0, 2 - 2 * (spot.across * sun.x + sun.y + spot.away * sun.z) / far).squareRoot() * 3.4) * 0.3
                let ink = mix(rest, Vector3(shine.x, shine.y, shine.z), shine.w) + light.sun * glow
                // The grain of a trail is laid out in lengths of the air: the shader is told how wide the trail is in that
                // measure, and how many pixels the measure comes to where it is seen most slanted.
                let measure = broad / per / unit, pixels = unit * min(per, lens.pixels(spot, along: run))
                for side in [(-1.0, side), (1.0, side)] {
                    let lees = side.0 * lean > 0 ? 1 + leeReach * drawn : 1 - 0.2 * drawn
                    let reach = ((mix(edgeYoung, edgeOld, old) * lees + stray * old) * broad + gap + 1.5) * side.0
                    let at = nodes[i].at + side.1 * (reach / per)
                    corners.append(contentsOf: [
                        Float(at.x), Float(at.y), Float(reach / broad), Float(gap / broad), Float(lean), Float(measure),
                        Float(age), Float(strength), Float(pixels), Float(ink.x), Float(ink.y), Float(ink.z),
                    ])
                }
            }
        }

        // The aircraft: a few pixels, long the way it flies and with wings swept back. By day pale, with a glint of sun on
        // it. When the sun has left it, dark against a sky that is still light, and then only its lights: a steady one and
        // a white one that flashes about once a second.
        for craft in traffic.craft {
            guard let spot = lens.locate(craft.at), spot.x > -0.03 * width, spot.x < 1.03 * width, spot.y > -0.05 * height else { continue }
            let seen = smooth(0.93, 0.8, spot.y / height) * light.seen
            if seen <= 0 { continue }
            let at = Vector2(spot.x, spot.y), close = clamp(2.1 / (spot.across * spot.across + 1 + spot.away * spot.away).squareRoot(), 0.3, 1.5)
            let long = max(2.6, 0.0075 * lens.pixels(spot, along: craft.heading))
            let span = max(2.2, 0.0062 * lens.pixels(spot, along: Vector2(-craft.heading.y, craft.heading.x)))
            let shine = sunlightAt(sunHeight + terminator * (spot.across * sunWay.x + spot.away * sunWay.y)), colour = Vector3(shine.x, shine.y, shine.z)
            let day = shine.w * smooth(-9, -4, sunHeight)
            // Which way it points in the picture.
            var way = Vector2(1, 0)
            if let ahead = lens.locate(craft.at + craft.heading * 0.02) {
                let d = Vector2(ahead.x, ahead.y) - at
                if length(d) > 1e-6 { way = d / length(d) }
            }
            let solid = (0.6 + 0.4 * day) * seen, thin = max(0.95, 0.075 * vmin * close), body = mix(dim, colour * 0.5 + 0.5, day) * solid
            dot(at, way, long, thin, body, solid)
            for wing in [-1.0, 1.0] {
                let out = Vector2(-way.y, way.x) * (wing * 0.88) - way * 0.47
                dot(at - way * (long * 0.1) + out * (span * 0.5), out, span * 0.56, thin * 0.9, body, solid)
            }
            if day > 0.02 {
                let r = max(1.8, 0.2 * vmin * close)
                dot(at + way * (long * 0.2), Vector2(1, 0), r, r, colour * (0.85 * day * seen), 0)
            }
            let night = (1 - smooth(-7.5, -4, sunHeight)) * seen
            if night > 0.03 {
                let r = max(1.6, 0.24 * vmin * close)
                dot(at, Vector2(1, 0), r, r, Vector3(1, 0.9, 0.74) * (0.62 * night), 0)
                if light.blinks {
                    let beat = fraction(light.t / flashEvery + craft.beat) * flashEvery
                    let flash = (beat < 0.1 ? 1 : pow(max(0, 1 - (beat - 0.1) / 0.24), 2)) * night, r = max(2.4, 0.5 * vmin * close)
                    if flash > 0.02 { dot(at, Vector2(1, 0), r, r, Vector3(0.95, 0.97, 1) * flash, 0) }
                }
            }
        }
    }

    /// A soft ellipse, `long` pixels each way along `way` and `wide` across it. One that is not solid at all is a light,
    /// and adds.
    private mutating func dot(_ at: Vector2, _ way: Vector2, _ long: Double, _ wide: Double, _ ink: Vector3, _ solid: Double) {
        for (a, b) in [(-1.0, -1.0), (1, -1), (-1, 1), (1, -1), (1, 1), (-1, 1)] {
            let place = at + way * (long * a) + Vector2(-way.y, way.x) * (wide * b)
            dots.append(contentsOf: [
                Float(place.x), Float(place.y), Float(a), Float(b), Float(ink.x), Float(ink.y), Float(ink.z), Float(solid),
            ])
        }
    }
}
