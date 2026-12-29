import XCTest

/// What somebody does with the remote. scripts/try-tv.sh starts the server that these need.
@MainActor
final class RemoteTests: XCTestCase {
    private let remote = XCUIRemote.shared

    private func start(_ more: [String: String] = [:]) -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment = [
            "CONTRAIL_FORGET": "1", "CONTRAIL_NAME": "Living room", "CONTRAIL_SITE": "http://localhost:8391", "CONTRAIL_SHOWN": "contrail.sh",
            "CONTRAIL_HOUR": "18.5", "CONTRAIL_SKY": "pictures", "CONTRAIL_WEATHER": "2,48,14",
        ].merging(more) { $1 }
        app.launch()
        return app
    }

    private func hasFocus(_ element: XCUIElement, _ line: UInt = #line) {
        let focus = XCTNSPredicateExpectation(predicate: NSPredicate(format: "hasFocus == true"), object: element)
        XCTAssertEqual(XCTWaiter().wait(for: [focus], timeout: 10), .completed, "\(element) has no focus", line: line)
    }

    private func picture(_ name: String) {
        let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        picture.name = name
        picture.lifetime = .keepAlways
        add(picture)
    }

    private func row(_ app: XCUIApplication, _ name: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch
    }

    func testSettingsOpenChangeAndClose() {
        let app = start()
        XCTAssertTrue(app.buttons["Settings"].waitForExistence(timeout: 30))
        sleep(3)
        remote.press(.select)
        hasFocus(row(app, "Name,"))
        sleep(1)
        picture("settings")
        let clock = row(app, "Clock")
        for _ in 0..<12 where !clock.hasFocus { remote.press(.down) }
        hasFocus(clock)
        let before = clock.label
        remote.press(.select)
        sleep(1)
        XCTAssertNotEqual(clock.label, before)
        picture("settings-clock")
        remote.press(.menu)
        XCTAssertTrue(app.buttons["Settings"].waitForExistence(timeout: 10))
    }

    func testSomebodyNewIsLetIn() {
        let app = start(["CONTRAIL_QUESTION": "Ada’s MacBook"])
        XCTAssertTrue(app.buttons["Allow"].waitForExistence(timeout: 30))
        hasFocus(app.buttons["Allow"])
        sleep(1)
        picture("question")
        remote.press(.right)
        hasFocus(app.buttons["Just this once"])
        picture("question-once")
        remote.press(.select)
        XCTAssertTrue(app.buttons["Allow"].waitForNonExistence(timeout: 10))
    }
}
