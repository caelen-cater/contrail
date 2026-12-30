import ContrailKit
import ContrailSky
import SwiftUI

/// What the home screen shows in front of the sky.
public struct FaceContent: Equatable, Sendable {
    public var name: String?
    public var showsClock = true, showsDate = false
    public var weather: WeatherReport?
    public var showsMoreWeather = false, unit = DegreeUnit.celsius, place: String?
    public var card = DisplaySettings.CardShape.tall
    public var invitation = DisplayModel.Invitation()
    /// Holds the clock there, for pictures: hours, as in 18.5.
    public var hour: Double?

    public init() {}

    @MainActor
    public init(_ model: DisplayModel) {
        let settings = model.settings
        name = settings.showsName ? model.name : nil
        showsClock = settings.showsClock
        showsDate = settings.showsDate
        weather = settings.weather == .off ? nil : model.weather
        showsMoreWeather = settings.weather == .detailed
        unit = settings.degreeUnit
        place = settings.place?.name
        card = settings.card
        invitation = model.invitation
        #if DEBUG
        hour = Staging.hour
        if let site = Staging.site { invitation.site = site }
        #endif
    }
}

/// The face of the home screen. Three things stand on the picture and nothing else: the display's name at the top left,
/// the time with the weather next to it low on the left, and the way in as one small card low on the right. Its measures
/// are those of the receiver for Linux (apps/receiver-linux/ui/screens/sky/face/face.css), in hundredths of the display's
/// shorter side.
struct HomeFace: View {
    let content: FaceContent
    let ink: FaceInk
    /// Comes in from a little below, and goes the same way.
    let isIn: Bool
    /// Whether the time and the card at the foot are there as well.
    let hasFoot: Bool
    /// Told what stands in front of the sky at its foot, and whether that is glass. The low sun keeps out from behind it.
    let stands: ([SkyPane]) -> Void

    @Environment(\.displayScale) private var scale
    @Environment(\.displayInset) private var inset
    @State private var card = CGRect.zero
    @State private var now = CGRect.zero

    var body: some View {
        GeometryReader { box in
            // A phone is looked at from nearer than a television, but its hundredths make letters that nobody can read. There is not
            // room for much larger ones beside the card.
            let whole = min(box.size.width, box.size.height) / 100, vmin = min(whole * 1.15, max(whole, 4.6)), edge = (7 * whole * scale).rounded() / scale
            ZStack {
                if let name = content.name, !name.isEmpty {
                    let mona = Mona(2.4 * vmin, weight: 560, width: 106, cut: 28, spacing: 0.012)
                    Text(name).capitals(mona).lineLimit(1).truncationMode(.tail)
                        .standsOnSky(isLight: ink.isNameLight, halo: ink.nameHalo, size: mona.size, shade: ink.nameShade, reach: CGSize(width: 8 * vmin, height: 3.5 * vmin), isSmall: true)
                        .animation(.linear(duration: 1.4), value: ink.isNameLight)
                        .frame(maxWidth: min(96 * vmin, box.size.width - 2 * edge), alignment: .leading)
                        // A capital's stem starts a little inside its box: moved out, the name starts where the time starts.
                        .offset(x: -0.065 * mona.size).modifier(Entrance(isIn: isIn, from: -1 * vmin, to: -0.8 * vmin, delay: 0))
                        // Under the camera of a phone that is held upright, a long name would lose its middle.
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading).padding(edge).padding(.top, max(0, inset - edge))
                }
                NowBlock(content: content, ink: ink, vmin: vmin, room: max(20 * vmin, box.size.width - 2 * edge - card.width - 3 * vmin)).onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { now = $0 }
                    .modifier(Entrance(isIn: hasFoot, from: 1.2 * vmin, to: 0.8 * vmin, delay: 0.04))
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomLeading).padding(edge)
                InviteCard(content: content, ink: ink, vmin: vmin, room: box.size.width - 2 * edge).onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { card = $0 }
                    .modifier(Entrance(isIn: hasFoot, from: 1.8 * vmin, to: 1.2 * vmin, delay: 0.08))
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomTrailing).padding(edge)
            }
            .onChange(of: panes(box.size.height, vmin), initial: true) { _, panes in stands(panes) }
        }
        .ignoresSafeArea()
    }

    private func panes(_ height: CGFloat, _ vmin: CGFloat) -> [SkyPane] {
        guard hasFoot, !card.isEmpty else { return [] }
        // In large steps: a digit that is a little wider than the last is no reason to move the sun.
        let grid = 100 / 12 * vmin, reach = (now.maxX / grid).rounded(.up) * grid
        func half(_ v: CGFloat) -> CGFloat { (v * 2).rounded() / 2 }
        return [
            SkyPane(frame: CGRect(x: half(card.minX), y: half(card.minY), width: half(card.width), height: half(card.height)), radius: InviteCard.radius * vmin, isGlass: ink.isDark),
            SkyPane(frame: CGRect(x: 0, y: height - 2 * grid, width: max(0, reach), height: 2 * grid), radius: 0, isGlass: false),
        ]
    }
}

extension EnvironmentValues {
    /// How far a camera reaches down into the display.
    @Entry public var displayInset: CGFloat = 0
}

private struct Entrance: ViewModifier {
    let isIn: Bool, from: CGFloat, to: CGFloat, delay: Double
    @Environment(\.accessibilityReduceMotion) private var isCalm

    func body(content: Content) -> some View {
        content.opacity(isIn ? 1 : 0).offset(y: isIn || isCalm ? 0 : from)
            .animation(isIn ? .curve(Tokens.Motion.easeOut, 0.52).delay(delay) : .curve(Tokens.Motion.easeIn, 0.4), value: isIn)
    }
}

/// The time, the weather next to it, and what else an owner can ask for.
private struct NowBlock: View {
    let content: FaceContent, ink: FaceInk, vmin: CGFloat
    /// How much there is beside the card.
    let room: CGFloat

    var body: some View {
        let more = Mona(2.4 * vmin, weight: 500, width: 104, cut: 28, spacing: 0.012)
        TimelineView(.everyMinute) { line in
            let now = moment(line.date)
            Within(width: room) {
                VStack(alignment: .leading, spacing: 0) {
                    if content.showsDate {
                        Text(now, format: .dateTime.weekday(.wide).day().month(.wide)).capitals(more).lineLimit(1).padding(.bottom, 2.5 * vmin)
                    }
                    HStack(alignment: .lastTextBaseline, spacing: 0) {
                        if content.showsClock { ClockText(now, size: 7 * vmin, isLight: ink.isDark, small: 2.4 * vmin) }
                        if let weather = content.weather { weatherView(weather).padding(.leading, content.showsClock ? 2.9 * vmin : 0) }
                    }
                    if content.showsMoreWeather, let weather = content.weather {
                        let range = [weather.high.map { "\u{2191}\(degrees($0))" }, weather.low.map { "\u{2193}\(degrees($0))" }].compactMap { $0 }.joined(separator: "  ")
                        let words = Group {
                            if let words = WeatherMark.words(code: weather.code, isDay: weather.isDay) { Text(words).capitals(more) }
                            if !range.isEmpty { Text(range).capitals(more).opacity(0.82) }
                        }
                        let place = Group { if let place = content.place, !place.isEmpty { Text(place).capitals(more).opacity(0.82) } }
                        // One line where there is room beside the card, and two on an upright display.
                        ViewThatFits(in: .horizontal) {
                            HStack(spacing: 1.5 * vmin) { words; place }
                            VStack(alignment: .leading, spacing: 1.1 * vmin) { HStack(spacing: 1.5 * vmin) { words }; place }
                            VStack(alignment: .leading, spacing: 1.1 * vmin) { words; place }
                        }
                        .lineLimit(1).padding(.top, 2.6 * vmin)
                    }
                }
            }
        }
        .standsOnSky(isLight: ink.isDark, halo: ink.isDark ? 0.36 : 0.5, size: 3.2 * vmin, shade: ink.shade, reach: CGSize(width: 16 * vmin, height: 11 * vmin))
        .animation(.easeInOut(duration: 0.9), value: ink.isDark)
    }

    private func moment(_ date: Date) -> Date {
        guard let hour = content.hour else { return date }
        return Calendar.current.startOfDay(for: date).addingTimeInterval((hour * 60).rounded() * 60)
    }

    private func degrees(_ value: Double) -> String { "\(Int(value.rounded()))°".replacingOccurrences(of: "-", with: "\u{2212}") }

    private func weatherView(_ weather: WeatherReport) -> some View {
        let mona = Mona(3.8 * vmin, weight: 430, cut: 44, spacing: -0.005)
        return HStack(alignment: .lastTextBaseline, spacing: 0.8 * vmin) {
            if let mark = WeatherMark(code: weather.code, isDay: weather.isDay, colour: Color(ink.isDark ? FaceInk.light : FaceInk.dark)) {
                // Its middle is the middle of the capitals beside it.
                mark.frame(width: 4.8 * vmin, height: 4.8 * vmin).alignmentGuide(.lastTextBaseline) { $0.height / 2 + mona.size * Mona.capital / 2 }
                    .padding(.vertical, -1.4 * vmin).padding(.leading, -0.5 * vmin)
            }
            Text(degrees(weather.temperature)).capitals(mona)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([WeatherMark.words(code: weather.code, isDay: weather.isDay), degrees(weather.temperature)].compactMap { $0 }.joined(separator: ", "))
    }
}

/// Gives something no more than so much room, and is only as wide as it is.
private struct Within: Layout {
    let width: CGFloat
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache _: inout ()) -> CGSize {
        subviews.first?.sizeThatFits(ProposedViewSize(width: min(width, proposal.width ?? width), height: nil)) ?? .zero
    }
    func placeSubviews(in bounds: CGRect, proposal _: ProposedViewSize, subviews: Subviews, cache _: inout ()) {
        subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(width: bounds.width, height: bounds.height))
    }
}

/// The time in the family's own figures, each in the room of a nought and a one in its own: 11:11 is set, not spaced out.
private struct ClockText: View {
    private let hours: String, minutes: String, half: String?
    private let mona: Mona, small: CGFloat

    init(_ date: Date, size: CGFloat, isLight: Bool, small: CGFloat) {
        // Light type on a dark ground looks heavier than it is.
        mona = Mona(size, weight: isLight ? 300 : 320, cut: 100)
        self.small = small
        let parts = Calendar.current.dateComponents([.hour, .minute], from: date), hour = parts.hour ?? 0, minute = parts.minute ?? 0
        let isTwelve = DateFormatter.dateFormat(fromTemplate: "j", options: 0, locale: .current)?.contains("a") == true
        hours = isTwelve ? "\((hour + 11) % 12 + 1)" : hour < 10 ? "0\(hour)" : "\(hour)"
        minutes = minute < 10 ? "0\(minute)" : "\(minute)"
        half = isTwelve ? (hour < 12 ? "am" : "pm") : nil
    }

    private func room(_ digit: Character) -> CGFloat { (digit == "1" ? 0.37 : 0.58) * mona.size }

    var body: some View {
        // A one is narrower than the other figures. What stands after the time must not hop when a minute ends in one.
        let least = hours.reduce(0) { $0 + room($1) } + (0.22 + 2 * 0.58) * mona.size
        HStack(alignment: .lastTextBaseline, spacing: 0) {
            HStack(alignment: .lastTextBaseline, spacing: 0) {
                ForEach(Array(hours.enumerated()), id: \.offset) { digit($0.element) }
                Text(":").capitals(mona).fixedSize().frame(width: 0.22 * mona.size).offset(y: -0.09 * mona.size)
                ForEach(Array(minutes.enumerated()), id: \.offset) { digit($0.element) }
            }
            .frame(minWidth: least, alignment: .leading)
            // A figure starts a little inside its room: the first is moved out to the edge the name starts at.
            .padding(.leading, (hours.first == "1" ? -0.045 : -0.035) * mona.size)
            if let half { Text(half).capitals(Mona(small, weight: 560, width: 106, cut: 28, spacing: 0.03)).padding(.leading, 0.42 * small) }
        }
        .fixedSize()
        .accessibilityElement()
        .accessibilityLabel("\(hours):\(minutes)\(half.map { " \($0)" } ?? "")")
    }

    private func digit(_ digit: Character) -> some View { Text(String(digit)).capitals(mona).fixedSize().frame(width: room(digit)) }
}

/// The way in: the QR code, a dividing bar, where to go, and the code. By day one sheet of paper whose margin is the quiet
/// zone of the QR code. From dusk only the QR code stands on paper and the words on smoked glass.
private struct InviteCard: View {
    let content: FaceContent, ink: FaceInk, vmin: CGFloat
    /// How much there is for it and for the time beside it.
    let room: CGFloat
    /// Of its corners, in hundredths of the display's shorter side.
    static let radius = 2.8

    @Environment(\.displayScale) private var scale
    @State private var matrix: QRMatrix?

    private var words: Reading { Reading(content.invitation, hasMatrix: matrix != nil) }

    var body: some View {
        let words = words, modules = CGFloat(matrix?.size ?? 37) + 8
        // A module is 1/180 of the display's shorter side, six pixels at 1080, and always whole pixels: a camera reads
        // edges. A longer link has more modules, and they get smaller before the card would take over the corner.
        let dots = max(2, min((vmin / 1.8 * scale).rounded(), (32 * vmin / modules * scale).rounded(.down))), m = dots / scale, pad = 4 * m
        // A display too narrow for the time beside a wide card gets the tall one.
        let isWide = content.card == .wide && matrix != nil && (modules + 53) * m + (content.showsDate ? 51 : 45) * vmin <= room, radius = Self.radius * vmin
        let layout = isWide ? AnyLayout(HStackLayout(spacing: 0)) : AnyLayout(VStackLayout(spacing: 0))
        layout {
            if let matrix {
                QRTrails(matrix, pixels: Int(dots)).fill(Color(FaceInk.dark), style: FillStyle(eoFill: true))
                    .frame(width: m * CGFloat(matrix.size), height: m * CGFloat(matrix.size)).padding(pad).background(Color(ink.paper))
                    .accessibilityElement().accessibilityLabel("QR code to share to this display")
            }
            how(words, room: isWide ? 53 * m - 2 * pad : modules * m - 2 * pad)
                .padding(.horizontal, pad).padding(.bottom, pad).padding(.top, isWide || matrix == nil ? pad : pad - 0.1 * vmin)
                .frame(width: isWide ? 53 * m : modules * m, alignment: .leading)
                .frame(maxHeight: isWide ? .infinity : nil)
                .background(ink.isDark ? Color(Tokens.Sheet.faceGlass).opacity(0.78) : Color(ink.paper))
                .overlay(alignment: isWide ? .leading : .top) {
                    // The dividing bar is as long as the QR code. Where paper meets glass, that edge is the bar.
                    if matrix != nil, !ink.isDark {
                        let thin = max(1 / scale, 0.1 * vmin)
                        Rectangle().fill(Color(FaceInk.dark).opacity(0.17)).frame(width: isWide ? thin : nil, height: isWide ? nil : thin)
                            .padding(isWide ? .vertical : .horizontal, pad)
                    }
                }
        }
        .fixedSize()
        .clipShape(RoundedRectangle(cornerRadius: radius, style: .continuous))
        .shadow(color: Color(ink.isDark ? Tokens.Sheet.faceShadowDark : Tokens.Sheet.faceShadow).opacity(ink.isDark ? 0.3 : 0.16), radius: 1.8 * vmin, y: 1.2 * vmin)
        .animation(.easeInOut(duration: 0.9), value: ink.isDark)
        .onChange(of: content.invitation.link, initial: true) { _, link in matrix = link.flatMap(QRMatrix.init) }
    }

    private func how(_ words: Reading, room: CGFloat) -> some View {
        let colour = Color(ink.isDark ? FaceInk.light : FaceInk.dark), small = 2.4 * vmin
        return VStack(alignment: .leading, spacing: 0) {
            if let sign = words.sign { WaitingMark(isWaiting: sign == .waiting, colour: colour).frame(width: 3.6 * vmin, height: 3.6 * vmin).padding(.bottom, 1.7 * vmin) }
            if let title = words.title {
                Text(title).mona(Mona(small, weight: 640, width: 106, cut: 28, spacing: 0.004)).foregroundStyle(colour)
                    .padding(.top, -0.316 * small + 0.06 * small).padding(.bottom, 1.42 * vmin - 0.275 * small)
            }
            sentence(words, small, colour, room)
            if let code = words.code { CodeText(code, size: 4.67 * vmin, room: room).foregroundStyle(colour).padding(.top, 2.1 * vmin) }
        }
    }

    /// The sentence, whose address and whose strong words stand out. Its box reaches from its capitals to its last baseline.
    private func sentence(_ words: Reading, _ size: CGFloat, _ colour: Color, _ room: CGFloat) -> some View {
        /// "Go to contrail.sh" stays on one line: it gives way a little before the sentence takes a line more.
        func text(_ size: CGFloat) -> Text {
            let plain = Mona(size, weight: 460, width: 102, cut: 28, spacing: 0.008), strong = Mona(size, weight: 640, width: 106, cut: 28)
            let address = Mona(size * 0.86, weight: 560, spacing: -0.02, isMono: true)
            var all = AttributedString()
            for (i, line) in words.lines.enumerated() {
                if i > 0 { all += AttributedString(words.breaks ? "\n" : " ", plain, colour) }
                for piece in line {
                    switch piece {
                    case .plain(let words): all += AttributedString(words, plain, colour.opacity(0.76))
                    case .strong(let words): all += AttributedString(words, strong, colour)
                    case .site(let site): all += AttributedString(site, Reading.isAddress(site) ? address : strong, colour)
                    }
                }
            }
            return Text(all)
        }
        let first = words.lines.first?.reduce(0) { sum, piece in
            switch piece {
            case .plain(let words): sum + Mona(size, weight: 460, width: 102, cut: 28, spacing: 0.008).measure(words)
            case .strong(let words), .site(let words): sum + Mona(size, weight: 640, width: 106, cut: 28).measure(words)
            }
        } ?? 0
        let fitted = first > room && first * 0.84 <= room ? size * room / first * 0.995 : size
        return CapitalBox(fitted) { text(fitted).lineSpacing(0.12 * fitted).fixedSize(horizontal: false, vertical: true) }.frame(width: room, alignment: .leading)
    }
}

/// What the card says.
struct Reading: Equatable {
    enum Piece: Equatable { case plain(String), strong(String), site(String) }
    enum Sign { case off, waiting }
    var sign: Sign?, title: String?, lines: [[Piece]], code: [String]?
    /// Whether each part has a line of its own.
    var breaks = true

    /// With a scheme, a port or numbers it is an address to copy letter by letter, without them a name.
    static func isAddress(_ site: String) -> Bool { site.contains { $0 == ":" || $0 == "/" } || site.wholeMatch(of: /[\d.]+/) != nil }

    init(_ invitation: DisplayModel.Invitation, hasMatrix: Bool) {
        let soon: [[Piece]] = [[.plain("The code will be here in a moment.")]]
        switch invitation.problem {
        case .offline: (sign, title, lines, breaks) = (.off, "No connection", [[.plain("\(invitation.site ?? "The server") can’t be reached.")]], false)
        case .connecting: (sign, title, lines) = (.waiting, "Connecting", soon)
        case .locked: (title, lines) = ("Too many tries", [[.plain(hasMatrix ? "Scan instead, or type again later." : "Type again later.")]])
        case nil:
            code = invitation.code
            if let site = invitation.site, code != nil { lines = [[.plain("Go to "), .site(site)], [.plain("and enter")]] }
            // Without the internet there is nowhere to type a code but in the app, which would rather scan.
            else if hasMatrix, invitation.site == nil { (lines, code) = ([[.plain("Scan with the "), .strong("Contrail app")], [.plain("on this network")]], nil) }
            else if hasMatrix { lines = [[.plain("Scan to share")], [.plain("your screen here")]] }
            else { (sign, title, lines) = (.waiting, "Getting ready", soon) }
        }
    }
}

/// The mark while there is nothing to scan. Its three streaks light up one after the other, in steps.
private struct WaitingMark: View {
    let isWaiting: Bool, colour: Color
    var body: some View {
        if isWaiting {
            TimelineView(.periodic(from: .now, by: 0.3)) { line in
                let beat = Int(line.date.timeIntervalSinceReferenceDate / 0.3) % 6
                ContrailMark((0..<3).map { colour.opacity(beat == $0 || beat == $0 + 1 || beat == $0 + 2 ? 1 : 0.3) })
            }
        } else {
            ContrailMark([colour.opacity(0.38)])
        }
    }
}
