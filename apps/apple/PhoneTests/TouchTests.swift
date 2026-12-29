import XCTest

/// What somebody does with an iPhone or iPad and a display beside it. scripts/try-phone.sh starts the display and the server
/// that these need.
@MainActor
final class TouchTests: XCTestCase {
    private let display = Display(port: 9100)
    private static let films = "http://127.0.0.1:8392"

    private func start(_ more: [String: String] = ["CONTRAIL_FORGET": "1"]) -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchEnvironment = ["CONTRAIL_SITE": "http://localhost:8391", "CONTRAIL_NAME": "Ada’s phone", "CONTRAIL_PATTERN": "1", "CONTRAIL_HOUR": "13", "CONTRAIL_SKY": "pictures"].merging(more) { $1 }
        app.launch()
        return app
    }

    private func picture(_ name: String) {
        let picture = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        picture.name = name
        picture.lifetime = .keepAlways
        add(picture)
    }

    private func wait(for element: XCUIElement, _ seconds: Double = 30, _ line: UInt = #line) {
        if !element.waitForExistence(timeout: seconds) {
            picture("missing-\(line)")
            XCTFail("\(element) did not come. The display: \(String(describing: try? display.tell("state")))", line: line)
        }
    }

    /// Something may be there before it has come to its place.
    private func tap(_ element: XCUIElement, _ line: UInt = #line) {
        wait(for: element, 30, line)
        let isReady = XCTNSPredicateExpectation(predicate: NSPredicate(format: "isHittable == true"), object: element)
        _ = XCTWaiter().wait(for: [isReady], timeout: 20)
        element.tap()
    }

    /// Types once the keyboard is up.
    private func type(_ words: String, into field: XCUIElement, _ app: XCUIApplication, _ line: UInt = #line) {
        wait(for: field, 30, line)
        if !app.keyboards.firstMatch.waitForExistence(timeout: 15) { field.tap() }
        field.typeText(words)
    }

    private func text(_ app: XCUIApplication, _ words: String) -> XCUIElement { app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", words)).firstMatch }

    /// Types the code of the display, and says yes there.
    private func letIn(_ app: XCUIApplication) throws {
        let code = try XCTUnwrap(try display.until("a code") { $0["code"] as? String })
        tap(app.buttons["Type the code"].firstMatch)
        wait(for: app.textFields["Code on the display"])
        sleep(1)
        picture("typing")
        type(code, into: app.textFields["Code on the display"], app)
        // Until the site has said how long its codes are, one that is typed waits for the button.
        let go = app.buttons["Go to the display"]
        if go.waitForExistence(timeout: 3) { go.tap() }
        do { _ = try display.until("the question") { $0["question"] as? [String: Any] } } catch {
            picture("missing-question")
            throw error
        }
        wait(for: text(app, "Say yes on"))
        sleep(1)
        picture("asking")
        try display.tell("allow")
        wait(for: text(app, "Share to"))
    }

    func testACodeThenAScreenThenALink() throws {
        let app = start()
        wait(for: app.buttons["Type the code"])
        sleep(2)
        picture("start")
        try letIn(app)
        sleep(1)
        picture("ready")

        app.buttons["Share this screen"].tap()
        wait(for: text(app, "Your screen is on"), 45)
        _ = try display.until("the mirror") { $0["phase"] as? String == "live" && $0["video"] as? Bool == true ? true : nil }
        sleep(2)
        picture("mirror")
        app.buttons["Pause"].tap()
        wait(for: text(app, "Paused on"))
        app.buttons["Go on"].tap()
        wait(for: text(app, "Your screen is on"))
        app.buttons["Stop sharing"].tap()
        wait(for: text(app, "Share to"))

        app.buttons["Link"].tap()
        let address = app.textFields["Address"]
        wait(for: address)
        type("\(Self.films)/film.mp4", into: address, app)
        sleep(1)
        picture("address")
        app.buttons["Play it"].tap()
        wait(for: text(app, "Playing on"), 45)
        sleep(1)
        picture("playing")
        app.buttons["Pause"].tap()
        wait(for: text(app, "Paused on"))
        app.sliders["Position"].exists ? app.sliders["Position"].adjust(toNormalizedSliderPosition: 0.5) : app.otherElements["Position"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        let there = try display.until("the middle of the film") { (($0["cast"] as? [String: Any])?["position"] as? Int).flatMap { $0 > 20_000 ? $0 : nil } }
        XCTAssertGreaterThan(there, 20_000)
        app.buttons["Play"].tap()
        wait(for: text(app, "Playing on"))
        app.buttons["Stop"].tap()
        wait(for: text(app, "Share to"))
        app.buttons["Back"].tap()
        wait(for: text(app, "Your displays"))
        sleep(1)
        picture("home")
    }

    /// One of the photos that every simulator has, through the system's own picker.
    func testAPhoto() throws {
        let app = start()
        try letIn(app)
        tap(app.buttons["Photo"].firstMatch)
        let photo = app.images.matching(NSPredicate(format: "label BEGINSWITH 'Photo'")).firstMatch
        if !photo.waitForExistence(timeout: 40) { print(app.debugDescription) }
        sleep(1)
        picture("photos")
        // The picker is another program's too, and shows its pictures before it hears a finger.
        for _ in 0..<4 where photo.exists {
            photo.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            if text(app, "Showing on").waitForExistence(timeout: 12) { break }
        }
        wait(for: text(app, "Showing on"), 60)
        _ = try display.until("the photo") { $0["phase"] as? String == "live" && $0["video"] as? Bool == true ? true : nil }
        sleep(1)
        picture("photo")
        tap(app.buttons["Stop"].firstMatch)
        wait(for: text(app, "Share to"))
    }

    func testAWrongCodeAndTheWayBack() {
        let app = start()
        tap(app.buttons["Type the code"].firstMatch)
        type("RR4M9X", into: app.textFields["Code on the display"], app)
        wait(for: text(app, "does not know this code"))
        sleep(1)
        picture("wrong-code")
        app.buttons["Back"].tap()
        wait(for: app.buttons["Scan the code"])
    }

    func testSettings() {
        let app = start()
        wait(for: app.buttons["Settings"])
        app.buttons["Settings"].tap()
        wait(for: app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Name'")).firstMatch)
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Name'")).firstMatch.tap()
        let name = app.textFields["Name"]
        wait(for: name)
        type(" 2\n", into: name, app)
        wait(for: app.buttons.matching(NSPredicate(format: "label CONTAINS 'Ada’s phone 2'")).firstMatch)
        sleep(1)
        picture("settings")
        app.buttons.matching(NSPredicate(format: "label ENDSWITH 'as a display'")).firstMatch.tap()
        wait(for: app.buttons["Stop being a display"])
        sleep(6)
        picture("being-a-display")
        app.otherElements.firstMatch.tap()
        app.buttons["Stop being a display"].tap()
        wait(for: app.buttons["Scan the code"])
    }

    /// The page that sends offers "Open in the app", which is a link like this one.
    func testALinkOpensTheApp() throws {
        let app = start()
        wait(for: app.buttons["Scan the code"])
        let link = try XCTUnwrap(URLComponents(string: try display.until("a link") { $0["link"] as? String }))
        var ours = URLComponents()
        (ours.scheme, ours.host, ours.path, ours.fragment) = ("contrail", "c", "/" + (link.path as NSString).lastPathComponent, link.fragment)
        ours.queryItems = [URLQueryItem(name: "r", value: "http://localhost:8391")]
        app.open(try XCTUnwrap(ours.url))
        _ = try display.until("the question") { $0["question"] as? [String: Any] }
        wait(for: text(app, "Say yes on"))
        try display.tell("allow")
        wait(for: text(app, "Share to"))
    }

    /// The system's share sheet, and "Send to Contrail" in it. The extension is a process of its own and finds the display in
    /// the keychain that it shares with the app.
    func testSendToContrail() throws {
        let first = start([:])
        if first.buttons["Type the code"].waitForExistence(timeout: 20) { try letIn(first) }
        first.terminate()

        let app = start(["CONTRAIL_SHARE": "\(Self.films)/film.mp4"])
        let send = app.cells.matching(NSPredicate(format: "label CONTAINS 'Contrail'")).firstMatch
        if !send.waitForExistence(timeout: 40) { print(app.debugDescription) }
        sleep(2)
        picture("share-sheet")
        // The sheet is another program's, and says of nothing in it that it can be pressed.
        send.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.35)).tap()
        if !app.staticTexts["Send to Contrail"].waitForExistence(timeout: 40) {
            picture("missing-extension")
            print(app.debugDescription)
        }
        sleep(1)
        picture("send-choose")
        app.buttons["where it goes"].firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.5)).tap()
        _ = try display.until("the film") { $0["phase"] as? String == "live" && ($0["cast"] as? [String: Any])?["state"] as? String == "playing" ? true : nil }
        wait(for: app.buttons["Done"].firstMatch)
        sleep(1)
        picture("send-done")
        app.buttons["Done"].firstMatch.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        sleep(3)
        XCTAssertEqual((try display.tell("state")["cast"] as? [String: Any])?["state"] as? String, "playing", "the film goes on without the sheet")
        try display.tell("end")
    }
}

/// Not tests: an iPad only turns when somebody turns it, and this is the one way to do that to a simulator.
@MainActor
final class Turn: XCTestCase {
    func testAcross() { XCUIDevice.shared.orientation = .landscapeLeft; sleep(2) }
    func testUpright() { XCUIDevice.shared.orientation = .portrait; sleep(2) }
}

/// The other end: an app that takes commands on a port of this machine (ContrailKit/Sources/ContrailKit/Puppet.swift).
final class Display {
    private let port: UInt16
    init(port: UInt16) { self.port = port }

    struct Failed: Error, CustomStringConvertible { let description: String }

    @discardableResult
    func tell(_ command: String) throws -> [String: Any] {
        let end = socket(AF_INET, SOCK_STREAM, 0)
        defer { close(end) }
        var address = sockaddr_in()
        address.sin_family = sa_family_t(AF_INET)
        address.sin_port = port.bigEndian
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        let isThere = withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(end, $0, socklen_t(MemoryLayout<sockaddr_in>.size)) } }
        guard isThere == 0 else { throw Failed(description: "nobody listens on port \(port)") }
        var limit = timeval(tv_sec: 20, tv_usec: 0)
        setsockopt(end, SOL_SOCKET, SO_RCVTIMEO, &limit, socklen_t(MemoryLayout<timeval>.size))
        let line = Array("1 \(command)\n".utf8)
        guard send(end, line, line.count, 0) == line.count else { throw Failed(description: "\(command) could not be sent") }
        var answer = Data(), buffer = [UInt8](repeating: 0, count: 65_536)
        while !answer.contains(10) {
            let count = recv(end, &buffer, buffer.count, 0)
            guard count > 0 else { throw Failed(description: "\(command): no answer") }
            answer.append(contentsOf: buffer[0..<count])
        }
        let read = try JSONSerialization.jsonObject(with: answer) as? [String: Any] ?? [:]
        guard read["ok"] as? Bool == true else { throw Failed(description: "\(command): \(read)") }
        return read["state"] as? [String: Any] ?? [:]
    }

    func until<T>(_ what: String, _ look: ([String: Any]) -> T?) throws -> T {
        let end = Date().addingTimeInterval(45)
        while Date() < end {
            if let state = try? tell("state"), let found = look(state) { return found }
            Thread.sleep(forTimeInterval: 0.4)
        }
        throw Failed(description: "waited in vain for \(what)")
    }
}
