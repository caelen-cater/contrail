#if DEBUG && canImport(Network)
import Foundation
import Network

/// How a test starts an app, from the environment. Only debug builds look.
///
/// `CONTRAIL_PUPPET` a port of this machine to take commands on (`Puppet`), `CONTRAIL_FORGET` keep nothing,
/// `CONTRAIL_SITE`, `CONTRAIL_NAME`, `CONTRAIL_PLACE` (`41.88,-87.63`, or with a name `41.88,-87.63,Chicago`), and for pictures `CONTRAIL_WEATHER` (the code, the
/// cloud and the temperature: `2,48,14`), `CONTRAIL_HOUR`, which holds the time and the sky there, `CONTRAIL_VIEW` (`ground`,
/// `above` or `turns`, and `ground` where an hour is held), `CONTRAIL_SKY` (`living` draws it with whatever there is, `pictures` never tries, and `moving` lets the app decide, but not by whether the system is to move less), `CONTRAIL_SHOWN` for the site on the card, `CONTRAIL_CARD` and `CONTRAIL_DETAIL`. `CONTRAIL_QUESTION` lets somebody of
/// that name ask to share. On a Mac, `CONTRAIL_ROLE=display` makes it a display, `CONTRAIL_WINDOW` puts the panel or, with
/// `settings`, the settings in a window, `CONTRAIL_DARK` makes them dark, and `CONTRAIL_SCENE` shows `which`, `hidden` or
/// `blocked` in the panel. An iPhone or iPad becomes a display the same
/// way, and with `CONTRAIL_PATTERN` it sends a made-up picture in place of its screen, which `wide` lays on its side.
/// `CONTRAIL_SHARE` opens the system's share sheet there with a link, and `CONTRAIL_PANEL` the settings of the display.
@MainActor
public final class Staged {
    private let given = ProcessInfo.processInfo.environment
    private var listener: NWListener?
    private static var kept: Staged?

    public init() {}

    public var forgets: Bool { given["CONTRAIL_FORGET"] != nil }
    public var hour: Double? { given["CONTRAIL_HOUR"].flatMap(Double.init) }
    public func value(_ name: String) -> String? { given["CONTRAIL_\(name)"] }

    public func prepare(_ model: DisplayModel) {
        model.change {
            if let name = given["CONTRAIL_NAME"] { $0.name = name }
            if let site = given["CONTRAIL_SITE"] { $0.site = site }
            let at = given["CONTRAIL_PLACE"]?.split(separator: ",").map(String.init) ?? []
            if at.count > 1, let lat = Double(at[0]), let lon = Double(at[1]) { $0.place = Place(name: at.count > 2 ? at[2] : "", lat: lat, lon: lon) }
            if let view = given["CONTRAIL_VIEW"].flatMap(DisplaySettings.View.init) ?? (hour == nil ? nil : .ground) { $0.view = view }
            if let card = given["CONTRAIL_CARD"].flatMap(DisplaySettings.CardShape.init) { $0.card = card }
            if let shown = given["CONTRAIL_DETAIL"].flatMap(DisplaySettings.WeatherShown.init) {
                $0.weather = shown
                $0.showsDate = shown == .detailed
            }
        }
        if let name = given["CONTRAIL_QUESTION"] { model.stage(question: name) }
        let weather = given["CONTRAIL_WEATHER"]?.split(separator: ",").compactMap { Double($0) } ?? []
        if weather.count == 3 {
            let isDay = hour.map { $0 > 6 && $0 < 19 } ?? true
            model.stage(WeatherReport(
                code: Int(weather[0]), isDay: isDay, temperature: weather[2], high: weather[2] + 3, low: weather[2] - 6, cloud: weather[1]
            ))
        }
    }

    public func obey(_ puppet: Puppet) {
        guard let port = given["CONTRAIL_PUPPET"].flatMap(UInt16.init).flatMap(NWEndpoint.Port.init) else { return }
        let parameters = NWParameters.tcp
        parameters.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: port)
        guard let listener = try? NWListener(using: parameters) else { return }
        listener.newConnectionHandler = { connection in
            connection.start(queue: .main)
            MainActor.assumeIsolated { Self.read(connection, puppet, Data()) }
        }
        listener.start(queue: .main)
        self.listener = listener
        Self.kept = self
    }

    private static func read(_ connection: NWConnection, _ puppet: Puppet, _ before: Data) {
        connection.receive(minimumIncompleteLength: 1, maximumLength: 1 << 16) { data, _, isOver, error in
            MainActor.assumeIsolated {
                var text = before + (data ?? Data())
                while let end = text.firstIndex(of: 10) {
                    let line = String(decoding: text[text.startIndex..<end], as: UTF8.self)
                    text = Data(text[(end + 1)...])
                    Task { connection.send(content: Data((await puppet.obey(line) + "\n").utf8), completion: .contentProcessed { _ in }) }
                }
                if isOver || error != nil { connection.cancel() } else { read(connection, puppet, text) }
            }
        }
    }
}
#endif
