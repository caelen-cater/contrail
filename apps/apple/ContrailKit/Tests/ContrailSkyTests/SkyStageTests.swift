import Foundation
import Testing
@testable import ContrailSky
#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

/// Seconds that pass when a test says so.
@MainActor
private final class Time {
    private(set) var now = 1_798_156_810.0
    private struct Waiter { let until: Double, go: CheckedContinuation<Void, any Error> }
    private var waiting: [Int: Waiter] = [:]
    private var count = 0

    var pace: SkyStage.Pace {
        SkyStage.Pace(now: { self.now }, sleep: { seconds in try await self.sleep(seconds) })
    }

    private func sleep(_ seconds: Double) async throws {
        count += 1
        let mine = count
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (go: CheckedContinuation<Void, any Error>) in
                if Task.isCancelled { go.resume(throwing: CancellationError()) } else { waiting[mine] = Waiter(until: now + seconds, go: go) }
            }
        } onCancel: {
            Task { @MainActor in self.waiting.removeValue(forKey: mine)?.go.resume(throwing: CancellationError()) }
        }
    }

    /// Lets everything run that can run without the clock.
    func settle() async { for _ in 0..<60 { await Task.yield() } }

    func pass(_ seconds: Double) async {
        await settle()
        let end = now + seconds
        while let (id, next) = waiting.min(by: { $0.value.until < $1.value.until }), next.until <= end {
            now = max(now, next.until)
            waiting.removeValue(forKey: id)?.go.resume()
            await settle()
        }
        now = end
        await settle()
    }
}

/// When the living sky comes out from behind the finished picture, and when it goes, with a page that a test speaks for.
@MainActor @Suite(.serialized) final class SkyStageTests {
    private final class Page: LivingSky {
        let hear: @MainActor (String) -> Void, gone: @MainActor (String, String) -> Void
        var told: [[String: Any]] = [], isClosed = false
        #if canImport(UIKit) || canImport(AppKit)
        let view = PlatformView()
        #endif
        init(_ hear: @escaping @MainActor (String) -> Void, _ gone: @escaping @MainActor (String, String) -> Void) { (self.hear, self.gone) = (hear, gone) }

        var runs: Bool? { told.last { $0["do"] as? String == "run" }?["on"] as? Bool }
        func tell(_ order: String) { told.append(try! JSONSerialization.jsonObject(with: Data(order.utf8)) as! [String: Any]) }
        func close() { isClosed = true }

        /// The way that it goes on a device that can draw it.
        func comesUp(step: String = "good") {
            hear(#"{"what":"here","card":"A card","cost":4}"#)
            hear(#"{"what":"note","mode":"full","step":"\#(step)","cost":9}"#)
            hear(#"{"what":"look","look":{"light":0.7,"ground":[0.7,0.7,0.7],"top":[0.2,0.3,0.5],"corners":{"name":{"min":0.3,"max":0.4,"mean":0.35},"left":{"min":0.6,"max":0.7,"mean":0.65},"right":{"min":0.6,"max":0.7,"mean":0.65}}}}"#)
            hear(#"{"what":"shown"}"#)
        }
    }

    private final class Ruling: SkyJudge {
        var why: String?, whyNot: String?, slow = 0
        func never() -> String? { why }
        func notNow(moves: Bool) -> String? { whyNot }
        func isTooSlow() { slow += 1 }
    }

    /// Paints nothing, and says of what.
    private struct Brush: SkyPainter {
        /// On the main actor like everything else here, so that `settle` need not wait for another thread.
        @MainActor func paint(_ moment: SkyMoment, width: Double, height: Double, scale: Double, last: SkyPicture?) async -> SkyPicture? {
            let key = "\(moment.isAbove) \(moment.kind) \(width) \(height)"
            guard last?.key != key else { return nil }
            #if canImport(CoreGraphics)
            let dot = CGContext(data: nil, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!.makeImage()!
            return SkyPicture(image: dot, blurred: dot, look: .guess(sunHeight: 0), sort: key, key: key)
            #else
            return SkyPicture(look: .guess(sunHeight: 0), sort: key, key: key)
            #endif
        }
    }

    private let time = Time(), judge = Ruling()
    private var pages: [Page] = []
    private lazy var stage = SkyStage(.display, painter: Brush(), judge: judge, pace: time.pace) { hear, gone in
        let page = Page(hear, gone)
        self.pages.append(page)
        return page
    }

    private func start() async {
        SkyStage.forget()
        stage.resize(width: 320, height: 180, scale: 2)
        stage.show(true)
        await time.settle()
        #expect(stage.picture != nil && stage.look != nil && pages.isEmpty, "there is a picture at once, and nothing is opened in the first seconds")
    }

    /// Until so many pages have been opened, which is on some minute.
    private func page(_ number: Int) async throws -> Page {
        for _ in 0..<120 where pages.count < number { await time.pass(1) }
        #expect(pages.count == number)
        return try #require(pages.last)
    }

    @Test func itComesOutOnceThereIsSomethingToSeeAndACastHasAllOfItsMemory() async {
        await start()
        await time.pass(6)
        #expect(pages.count == 1 && !stage.isLiving, "the picture is in front of it")
        pages[0].comesUp()
        #expect(stage.isLiving && stage.picture != nil && stage.look?.light == 0.7)
        await time.pass(2)
        #expect(stage.picture == nil, "nobody sees the picture any more")
        stage.show(false)
        #expect(pages[0].isClosed && !stage.isLiving && stage.living == nil && stage.look == nil)
        // After the cast the picture is there at once, and the living sky a while later.
        stage.show(true)
        await time.pass(5)
        #expect(stage.picture != nil && pages.count == 1)
        await time.pass(20)
        #expect(pages.count == 2)
    }

    @Test func itIsToldWhatTheDisplayKnows() async {
        await start()
        stage.set(SkyWorld(place: SIMD2(41.88, -87.63), weather: .init(code: 63, cloud: 100, windSpeed: 20, windFrom: 200, celsius: 7, low: 90, at: Date(timeIntervalSince1970: 1_798_156_000)), outlook: .ground))
        stage.panes = [SkyPane(frame: CGRect(x: 200, y: 90, width: 100, height: 80), radius: 6, isGlass: true)]
        await time.pass(6)
        #expect(pages[0].told.compactMap { $0["do"] as? String } == ["run", "begin"])
        let world = pages[0].told[1]["world"] as? [String: Any], weather = world?["weather"] as? [String: Any], pane = (pages[0].told[1]["panes"] as? [[String: Any]])?.first
        #expect(world?["view"] as? String == "ground" && (world?["place"] as? [String: Double])?["lat"] == 41.88 && world?["motion"] == nil)
        #expect(weather?["code"] as? Int == 63 && weather?["temp"] as? Double == 7 && weather?["unit"] as? String == "C" && weather?["at"] as? Double == 1_798_156_000_000)
        #expect((weather?["wind"] as? [String: Double]) == ["speed": 20, "from": 200] && (weather?["sky"] as? [String: Double]) == ["low": 90])
        #expect(pane?["x"] as? Double == 200 && pane?["opacity"] as? Int == 1 && pages[0].told[0]["width"] as? Double == 320)
        stage.panes = []
        #expect(pages[0].told.last?["do"] as? String == "panes" && (pages[0].told.last?["panes"] as? [Any])?.isEmpty == true)
        let before = pages[0].told.count
        stage.set(SkyWorld(place: SIMD2(41.88, -87.63), outlook: .above))
        #expect(pages[0].told.count == before + 1 && (pages[0].told.last?["world"] as? [String: Any])?["view"] as? String == "above")
    }

    @Test func aCardThatIsLostGetsAnotherTryAndNotAFourth() async throws {
        await start()
        for i in 0..<3 {
            let page = try await page(i + 1)
            page.comesUp()
            await time.pass(2)
            page.gone("lost", "its process has ended")
            #expect(stage.isLiving && !page.isClosed, "the picture comes first")
            await time.settle()
            #expect(!stage.isLiving && stage.picture != nil && !page.isClosed, "it is over the sky before that goes")
            await time.pass(1)
            #expect(page.isClosed && stage.living == nil)
        }
        await time.pass(200)
        #expect(pages.count == 3 && judge.slow == 0, "nobody says that it is slow")
    }

    @Test func oneThatIsTooSlowIsRememberedAndOneThatOnlyManagesThePlainestStepIsNotShown() async throws {
        await start()
        for i in 1...2 {
            #expect(judge.slow == 0, "something else may have kept the card busy")
            let page = try await page(i)
            page.hear(#"{"what":"here","card":"A card"}"#)
            page.hear(#"{"what":"gone","why":"slow"}"#)
            #expect(page.isClosed && stage.picture != nil)
        }
        #expect(judge.slow == 1)
        await time.pass(200)
        #expect(pages.count == 2)

        SkyStage.forget()
        try await page(3).comesUp(step: "least")
        #expect(!stage.isLiving && pages[2].isClosed && judge.slow == 1, "in other weather it may manage more")
        await time.pass(200)
        #expect(pages.count == 3)
    }

    @Test func aPageThatSaysNothingAndOneThatNeverHasAnythingToShowAreGivenUp() async throws {
        await start()
        await time.pass(6)
        await time.pass(20)
        #expect(!pages[0].isClosed)
        await time.pass(10)
        #expect(pages[0].isClosed, "the page cannot be read")

        SkyStage.forget()
        try await page(2).hear(#"{"what":"here","card":"A card"}"#)
        await time.pass(60)
        #expect(!pages[1].isClosed)
        await time.pass(60)
        #expect(pages[1].isClosed)
    }

    @Test func itStandsStillWhileNobodySeesItAndGoesWhenThatLasts() async {
        await start()
        await time.pass(6)
        pages[0].comesUp()
        await time.pass(2)
        stage.hold(true)
        #expect(pages[0].runs == false)
        await time.pass(10)
        #expect(stage.picture != nil, "the system may take a picture of the app")
        stage.hold(false)
        #expect(pages[0].runs == true && stage.picture == nil)
        await time.pass(60)
        #expect(stage.isLiving)
        stage.hold(true)
        await time.pass(50)
        #expect(!stage.isLiving && stage.picture != nil && pages[0].isClosed)
        await time.pass(90)
        #expect(pages.count == 1, "not while nobody sees it")
        stage.hold(false)
        await time.pass(25)
        #expect(pages.count == 2)
    }

    @Test func aSkyThatIsOnlyBeingTriedBeginsAgainLater() async {
        await start()
        await time.pass(6)
        stage.hold(true)
        #expect(pages[0].isClosed && stage.picture != nil)
        stage.hold(false)
        await time.pass(25)
        #expect(pages.count == 2 && judge.slow == 0)
    }

    @Test func aBatteryThatIsToBeSavedEndsItAndItComesBackLater() async {
        await start()
        await time.pass(6)
        pages[0].comesUp()
        await time.pass(2)
        judge.whyNot = "the battery is being saved"
        stage.reconsider()
        await time.pass(1)
        #expect(!stage.isLiving && stage.picture != nil && pages[0].isClosed && stage.said == "finished pictures again, rest: the battery is being saved")
        judge.whyNot = nil
        stage.reconsider()
        await time.pass(25)
        #expect(pages.count == 2)
        pages[1].comesUp()
        await time.pass(2)
        judge.whyNot = "the device is too hot"
        await time.pass(65)
        #expect(!stage.isLiving && pages[1].isClosed, "it is looked at on every minute as well")
    }

    @Test func aDeviceThatIsNotMadeForItIsNeverBothered() async {
        await start()
        judge.why = "it has 1900 MB of memory"
        await time.pass(200)
        #expect(pages.isEmpty && stage.said == "finished pictures, because it has 1900 MB of memory")
    }

    @Test func anAppThatIsNotOnTheDisplayKeepsNoPage() async {
        await start()
        await time.pass(6)
        pages[0].comesUp()
        await time.pass(2)
        stage.front(false)
        #expect(pages[0].isClosed)
        await time.pass(200)
        #expect(pages.count == 1 && stage.picture != nil)
        stage.front(true)
        await time.pass(25)
        #expect(pages.count == 2)
    }

    @Test func quietSkiesAreAlwaysPictures() async {
        SkyStage.forget()
        let quiet = SkyStage(.quiet, painter: Brush(), judge: nil, pace: time.pace) { hear, gone in
            let page = Page(hear, gone)
            self.pages.append(page)
            return page
        }
        quiet.resize(width: 320, height: 180, scale: 2)
        quiet.set(SkyWorld(weather: .init(code: 95, cloud: 100), outlook: .above))
        quiet.show(true)
        await time.pass(100)
        #expect(pages.isEmpty && quiet.picture?.key == "false fair 320.0 180.0")
    }
}
