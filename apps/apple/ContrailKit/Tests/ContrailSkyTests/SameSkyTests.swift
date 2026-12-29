import Foundation
import Testing
@testable import ContrailSky

/// The same pictures at the same time as on a display with the receiver for Linux, whose answers apps/android/tools/sky.mjs has
/// written down for every app that shows finished pictures.
@Suite struct SameSkyTests {
    private static let repository = URL(filePath: #filePath).deletingLastPathComponent().appending(path: "../../../../..").standardized
    nonisolated(unsafe) private static let said: [String: Any] = {
        let file = repository.appending(path: "apps/android/sky/src/test/resources/sky.json")
        return try! JSONSerialization.jsonObject(with: Data(contentsOf: file)) as! [String: Any]
    }()

    private func rows(_ name: String) -> [[Any]] { Self.said[name] as! [[Any]] }
    private func number(_ of: Any) -> Double { (of as! NSNumber).doubleValue }
    private func isNear(_ a: Double, _ b: Double, _ within: Double = 1e-5) -> Bool { abs(a - b) <= within }

    private var stills: SkyStills {
        SkyStills(rows("stills").map { SkyStill($0[0] as! String, isAbove: $0[1] as! String == "above", kind: SkyKind(rawValue: $0[2] as! String)!, height: number($0[3]), side: SkyStill.Side(rawValue: $0[4] as! String)) })
    }

    @Test func theSunStandsWhereItDoesThere() {
        for row in rows("suns") {
            let sun = Sun(at: Date(timeIntervalSince1970: number(row[0]) / 1000), lat: number(row[1]), lon: number(row[2]))
            #expect(isNear(sun.height, number(row[3])) && isNear(sun.past, number(row[4])), "\(row) is \(sun)")
        }
    }

    @Test func aZoneStandsForTheSamePlace() {
        let day = Date(timeIntervalSince1970: 1_798_156_800)
        for row in rows("zones") {
            let place = SkyWorld(zone: TimeZone(identifier: row[0] as! String)!).place(at: day)
            #expect(place == SIMD2(number(row[1]), number(row[2])), "\(row)")
        }
    }

    @Test func aCodeAndAShareOfCloudAreTheSameKindOfWeather() {
        for row in rows("kinds") { #expect(SkyKind(.init(code: Int(number(row[0])), cloud: number(row[1]))).rawValue == row[2] as? String, "\(row)") }
        #expect(SkyKind(nil) == .fair, "nobody knows the weather")
    }

    @Test func theViewsTakeTurnsAndAnHourOfTheModelDayIsTheSameMoment() {
        for row in rows("moments") {
            let world = SkyWorld(
                place: SIMD2(number(row[4]), 0), weather: .init(code: Int(number(row[2])), cloud: number(row[3])), outlook: Outlook(rawValue: row[1] as! String)!, hour: number(row[0])
            )
            let moment = world.moment(at: Date(timeIntervalSince1970: number(row[5]) / 1000))
            #expect(moment.isAbove == (row[6] as? String == "above") && moment.kind.rawValue == row[7] as? String, "\(row)")
            #expect(isNear(moment.sun.height, number(row[8])) && isNear(moment.sun.past, number(row[9])), "\(row) is \(moment.sun)")
        }
    }

    @Test func theSamePicturesAreMixedByTheSameShares() {
        for row in rows("mixtures") {
            let moment = SkyMoment(isAbove: row[0] as! String == "above", kind: SkyKind(rawValue: row[1] as! String)!, sun: Sun(height: number(row[2]), past: number(row[3])))
            let mixture = stills.mixture(moment), wanted = row[4] as! [[Any]]
            #expect(mixture.map(\.still.file) == wanted.map { $0[0] as! String }, "\(row)")
            for (one, other) in zip(mixture, wanted) { #expect(isNear(one.share, number(other[1])), "\(row)") }
        }
    }

    @Test func aPictureLooksTheSameToTheWordsInFrontOfIt() {
        let wanted = Self.said["look"] as! [String: Any]
        let pixels = (wanted["pixels"] as! [Any]).flatMap { one -> [UInt8] in
            let v = Int(number(one))
            return [UInt8(v >> 16 & 255), UInt8(v >> 8 & 255), UInt8(v & 255), 255]
        }
        let look = SkyLook(pixels: pixels, width: Int(number(wanted["width"]!)), height: Int(number(wanted["height"]!)), sunHeight: 30)
        func same(_ name: String, _ found: [Double]) { for (a, b) in zip(wanted[name] as! [Any], found) { #expect(isNear(number(a), b), "\(name)") } }
        #expect(isNear(look.light, number(wanted["light"]!)))
        same("ground", [look.ground.x, look.ground.y, look.ground.z])
        same("top", [look.top.x, look.top.y, look.top.z])
        same("name", [look.name.min, look.name.max, look.name.mean])
        same("left", [look.left.min, look.left.max, look.left.mean])
        same("right", [look.right.min, look.right.max, look.right.mean])
    }

    @Test func theListOfThePicturesIsRead() throws {
        let folder = Self.repository.appending(path: "apps/receiver-linux/ui/screens/sky/stills")
        let all = try SkyStills(list: Data(contentsOf: folder.appending(path: "list.js"))).all
        #expect(all.count > 50 && all.contains { $0.isTall } && all.contains { !$0.isTall } && all.contains { $0.isAbove })
        for still in all { #expect(FileManager.default.fileExists(atPath: folder.appending(path: still.file).path)) }
        for still in SkyStills.quiet.all { #expect(FileManager.default.fileExists(atPath: Self.repository.appending(path: "apps/web/skies/\(still.file)").path)) }
    }

    @Test func aDisplayThatStandsUprightHasPicturesOfItsOwnAndThoseOfTheOthersWhileThereAreNone() {
        let noon = SkyMoment(isAbove: false, kind: .clear, sun: Sun(height: 40, past: 0))
        let wide = SkyStill("wide", kind: .clear, height: 40), tall = SkyStill("tall", kind: .clear, height: 40, isTall: true)
        #expect(SkyStills([wide, tall]).mixture(noon, isTall: true).map(\.still) == [tall])
        #expect(SkyStills([wide, tall]).mixture(noon).map(\.still) == [wide])
        #expect(SkyStills([wide]).mixture(noon, isTall: true).map(\.still) == [wide])
    }

    @Test func aPictureFillsADisplayOfAnySizeUpToItsEdges() {
        for (wide, high) in [(1920.0, 1080.0), (1080, 2338)] {
            for width in stride(from: 200.0, to: 2600, by: 7) {
                for height in [180.0, 270, 1000, 1080, 1096, 1217, 1600, 1920, 2296, 2416, 3136] {
                    let at = Crop(width: width, height: height, pictureWidth: wide, pictureHeight: high)
                    #expect(at.left <= 0 && at.top <= 0 && at.left + at.width >= width - 1e-6 && at.top + at.height >= height - 1e-6)
                    #expect(isNear(at.width / at.height, wide / high, 1e-6))
                }
            }
        }
        // An upright display sees the low sun, a wide one the middle, and both the foot.
        #expect(Crop(width: 1920, height: 1080, pictureWidth: 1920, pictureHeight: 1080) == Crop(width: 1920, height: 1080, pictureWidth: 960, pictureHeight: 540))
        let upright = Crop(width: 1080, height: 1920, pictureWidth: 1920, pictureHeight: 1080)
        #expect(isNear((540 - upright.left) / upright.width, 0.42) && isNear(upright.top + upright.height, 1920))
    }

    @Test func glassBlursAndKeepsTheColours() {
        let flat = Glazing.blur([UInt8](repeating: 90, count: 40 * 30 * 4), width: 40, height: 30)
        #expect(Set(flat) == [90, 255])
        var edge = [UInt8](repeating: 0, count: 160 * 90 * 4)
        for i in 0..<160 * 90 where i % 160 >= 80 { edge[i * 4] = 200 }
        let soft = Glazing.blur(edge, width: 160, height: 90)
        let line = (0..<160).map { soft[(45 * 160 + $0) * 4] }
        #expect(line.first == 0 && line.last == 200 && zip(line, line.dropFirst()).allSatisfy { $0 <= $1 } && (80...120).contains(line[80]))
    }
}
