import Foundation
import Testing
@testable import ContrailSky

/// What the sky of the receiver for Linux gives for the same moments (scripts/sky-fixtures.mjs).
private struct Fixture: Decodable {
    struct Zone: Decodable { let zone: String, lat, lon: Double }
    struct Moment: Decodable {
        struct Weather: Decodable { let code: Int, cloud, speed, from: Double }
        struct Place: Decodable { let lat, lon: Double }
        struct Shown: Decodable {
            let sun, moon, stars, amounts: [Double], rising: Bool, camera, later: Double, spot: UInt32
        }
        struct Flights: Decodable { let ids: [Int], heads: [Double], craft: Int }
        struct Drawn: Decodable { let runs: [[Double]], corners: Int, some: [Double], sum: Double, dots: Int, dotSum: Double }
        let now: Double, hour: Double?, place: Place?, weather: Weather?, sky: Shown, colours: [Double], flights: Flights, ribbons: Drawn
    }
    let noise, shapes: UInt32, levels: [[Double]], zones: [Zone], moments: [Moment]

    static let all: Fixture = {
        let file = Bundle.module.url(forResource: "sky", withExtension: "json", subdirectory: "Fixtures")!
        return try! JSONDecoder().decode(Fixture.self, from: Data(contentsOf: file))
    }()
}

private func isNear(_ a: [Double], _ b: [Double], _ within: Double = 1e-6) -> Bool {
    a.count == b.count && zip(a, b).allSatisfy { abs($0 - $1) <= within * max(1, abs($1)) }
}

private extension SIMD3<Double> { var list: [Double] { [x, y, z] } }
private extension SIMD2<Double> { var list: [Double] { [x, y] } }

@Suite struct SkyTests {
    private static let utc = TimeZone(identifier: "UTC")!

    private func sky(_ moment: Fixture.Moment) -> Sky {
        Sky(SkyWorld(
            now: Date(timeIntervalSince1970: moment.now), hour: moment.hour, place: moment.place.map { .init(lat: $0.lat, lon: $0.lon) },
            weather: moment.weather.map { .init(code: $0.code, cloud: $0.cloud, windSpeed: $0.speed, windFrom: $0.from) }
        ), zone: Self.utc)
    }

    @Test(arguments: 0..<Fixture.all.moments.count)
    func theSkyIsTheOneOfTheWeb(_ number: Int) {
        let moment = Fixture.all.moments[number], want = moment.sky, sky = sky(moment)
        #expect(isNear([sky.sun.height, sky.sun.bearing] + sky.sun.direction.list, want.sun))
        #expect(isNear([sky.moon.height, sky.moon.bearing] + sky.moon.direction.list + [sky.phase, sky.lit], want.moon))
        #expect(sky.isRising == want.rising && sky.spot == want.spot)
        #expect(isNear([sky.bearing, sky.bearingIn(600)], [want.camera, want.later]))
        #expect(isNear(sky.stars.list, want.stars))
        let amounts = [sky.cover, sky.closed, sky.high, sky.rain, sky.snow, sky.fog, sky.storm] + sky.wind.list + sky.stream.list + [sky.damp]
        #expect(isNear(amounts, want.amounts))

        let c = Colours(sky)
        var colours = c.sky.flatMap(\.list) + c.ground.list + c.glow.list + [c.glowAmount, c.glowHeight] + c.lowLit.list + c.lowShade.list
        colours += c.highLit.list + c.highShade.list + c.sun.list + [c.stars, c.moonlight, c.daylight, c.dark, c.closed] + c.foot.list + [c.light]
        #expect(isNear(colours, moment.colours))
    }

    @Test(arguments: 0..<Fixture.all.moments.count)
    func theSameAircraftFly(_ number: Int) {
        let moment = Fixture.all.moments[number], sky = sky(moment), t = moment.now - SkyClock.epoch
        let flights = Traffic().at(t, sky, from: t, aspect: 16.0 / 9)
        #expect(flights.trails.map(\.id) == moment.flights.ids && flights.craft.count == moment.flights.craft)
        #expect(isNear(flights.trails.flatMap { $0.head.list + [$0.age, $0.life] }, moment.flights.heads, 1e-5))

        let c = Colours(sky), want = moment.ribbons
        let drawn = Ribbons(flights, width: 1920, height: 1080, turn: sky.turn, light: FlightLight(
            lit: c.highLit, sun: c.sun * 0.7, dark: c.sky[3] * 0.6, sunDirection: sky.sun.direction, seen: 1, t: t, blinks: true
        ))
        #expect(isNear(drawn.runs.flatMap { [Double($0.first), Double($0.count), $0.mark] }, want.runs.flatMap { $0 }))
        #expect(drawn.corners.count == want.corners && drawn.dots.count == want.dots)
        #expect(isNear(stride(from: 0, to: drawn.corners.count, by: 97).map { Double(drawn.corners[$0]) }, want.some, 2e-3))
        #expect(abs(drawn.dots.reduce(0) { $0 + Double($1) } - want.dotSum) <= 1e-3 * abs(want.dotSum))
    }

    @Test func theNoiseIsTheSame() {
        #expect(fingerprint(Noise.grain()) == Fixture.all.noise)
        let shapes = Shapes()
        #expect(fingerprint(shapes.picture) == Fixture.all.shapes)
        #expect(Fixture.all.levels.allSatisfy { abs(shapes.strength(for: $0[0]) - $0[1]) < 1e-9 })
    }

    @Test func aTimeZoneIsAPlace() {
        for want in Fixture.all.zones {
            let place = placeOf(TimeZone(identifier: want.zone)!, year: 2026)
            #expect(isNear([place.lat, place.lon], [want.lat, want.lon]), "\(want.zone)")
        }
    }
}

/// FNV-1a: enough to say whether two pictures are the same.
private func fingerprint(_ bytes: [UInt8]) -> UInt32 { bytes.reduce(2_166_136_261) { ($0 ^ UInt32($1)) &* 16_777_619 } }
