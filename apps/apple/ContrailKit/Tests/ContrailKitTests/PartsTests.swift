import ContrailCore
import Foundation
import Testing
@testable import ContrailKit

@Suite struct DirectorTests {
    @Test func aCastFromStartToEnd() {
        var director = Director()
        director.castStarted(0)
        #expect(director.phase == .starting)
        director.shows(.black, 520)
        #expect(director.phase == .starting && !director.isVideoOn, "no picture yet")
        director.pictureReady(900)
        #expect(director.phase == .live && director.isVideoOn)
        director.shows(.cast, 1_200)
        #expect(director.deadline == nil)
        director.castEnded(5_000)
        #expect(director.phase == .ending && director.isVideoOn, "the picture stays until it is covered")
        director.shows(.black, 5_500)
        #expect(director.phase == .home && !director.isVideoOn)
    }

    @Test func aScreenThatHangsDoesNotStopACast() {
        var director = Director()
        director.castStarted(0)
        director.pictureReady(100)
        #expect(director.deadline == 1_600)
        director.tick(1_599)
        #expect(!director.isVideoOn)
        director.tick(1_600)
        #expect(director.phase == .live && director.isVideoOn)
    }

    @Test func soundAloneKeepsTheBlack() {
        var director = Director()
        director.castStarted(0)
        director.shows(.black, 500)
        director.soundOnly(600)
        #expect(director.phase == .starting && !director.isVideoOn && director.deadline == nil)
    }
}

@Suite struct WeatherTests {
    @Test func anAnswerIsRead() throws {
        let answer = Data("""
        {"utc_offset_seconds":-21600,"current":{"time":1798090200,"interval":900,"temperature_2m":18.4,"weather_code":2,"is_day":1,\
        "cloud_cover":55,"wind_speed_10m":14.2,"wind_direction_10m":240},"daily":{"time":[1798005600],"temperature_2m_max":[21.3],\
        "temperature_2m_min":[12.0]}}
        """.utf8)
        let report = try #require(WeatherReport(answer: answer))
        #expect(report == WeatherReport(code: 2, isDay: true, temperature: 18.4, high: 21.3, low: 12, cloud: 55, windSpeed: 14.2, windFrom: 240))
        #expect(WeatherReport(answer: Data("{}".utf8)) == nil)
    }

    @Test func townsAreRead() throws {
        let answer = Data(#"{"results":[{"name":"Chicago","latitude":41.85003,"longitude":-87.65005,"country_code":"US","country":"United States","admin1":"Illinois"}]}"#.utf8)
        let towns = try #require(Town.read(answer))
        #expect(towns.map(\.region) == ["Illinois, United States"])
        #expect(towns[0].place == Place(name: "Chicago", lat: 41.85, lon: -87.65, country: "US"))
        #expect(towns[0].place.unit == .fahrenheit)
        #expect(Town.read(Data("{}".utf8)) == [], "a name that matches nothing has no list")
        #expect(Town.read(Data("nonsense".utf8)) == nil)
    }

    @Test func numbersAreAPlace() {
        #expect(Place(numbers: "41.8781, -87.6298") == Place(name: "", lat: 41.88, lon: -87.63))
        #expect(Place(numbers: "91, 0") == nil)
        #expect(Place(numbers: "Chicago") == nil)
    }
}

@MainActor
@Suite struct SettingsTests {
    @Test func settingsFromAnotherVersionAreRead() throws {
        let read = try JSONDecoder().decode(DisplaySettings.self, from: Data(#"{"name":"Hall","approval":"sometimes","later":1}"#.utf8))
        #expect(read.name == "Hall" && read.approval == .ask && read.site == "contrail.sh")
    }

    @Test func settingsAreKept() {
        let drawer = Drawer(nil)
        var settings = DisplaySettings()
        settings.place = Place(name: "Lisbon", lat: 38.72, lon: -9.14, country: "PT")
        settings.weather = .detailed
        drawer.set(settings, "display")
        #expect(drawer.get(DisplaySettings.self, "display") == settings)
    }

    @Test func aDeviceKeepsItsKeys() {
        let vault = MemoryVault()
        let first = vault.identity(newIdentity)
        #expect(vault.identity(newIdentity) == first)
    }

    #if canImport(Security)
    @Test func theKeychainKeepsThem() {
        let vault = KeychainVault(service: "sh.contrail.test")
        defer { vault.write(nil, "identity") }
        #expect(vault.works)
        let first = vault.identity(newIdentity)
        #expect(KeychainVault(service: "sh.contrail.test").identity(newIdentity) == first)
    }
    #endif

    @Test func onlyAddressesAtHomeAreTrusted() {
        for host in ["192.168.1.5", "10.0.0.1", "172.20.0.1", "127.0.0.1", "localhost", "tv.local", "[::1]", "fe80::1", "fd00::2"] {
            #expect(isPrivateAddress(host), "\(host)")
        }
        for host in ["contrail.sh", "8.8.8.8", "172.32.0.1", "10.evil.org", "192.168.1.5.example.org", "fd.example.org"] {
            #expect(!isPrivateAddress(host), "\(host)")
        }
    }
}

@Suite struct WordsTests {
    /// Words that mean something to us and nothing to anybody else.
    static let ours = ["relay", "peer", "pairing", "session", "webrtc", "\u{2014}"]

    @Test func nothingOfOursIsSaid() {
        for reason in ShareFailure.Reason.allCases {
            let said = Words.explain(ShareFailure(reason, retryAfter: 90, owner: "Ana", site: "contrail.sh", mode: .url), display: "Kitchen TV")
            #expect(!said.title.isEmpty && !said.body.isEmpty)
            for word in Self.ours { #expect(!"\(said.title) \(said.body)".lowercased().contains(word), "\(reason): \(word)") }
        }
    }
}
