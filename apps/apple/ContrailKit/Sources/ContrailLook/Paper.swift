import ContrailKit
import SwiftUI

/// The sheet of paper that everything at a display happens on: white in the light appearance and ink in the dark one. It is
/// the card of the web sender (apps/web/src/styles/send.css), with the same measures.
public enum Paper {
    public static let ground = both(Tokens.Colour.hazeRaised, Tokens.Colour.ink)
    public static let ink = both(Tokens.Colour.textOnHaze, Tokens.Colour.textOnInk), soft = both(Tokens.Colour.textOnHazeSoft, Tokens.Colour.textOnInkSoft)
    /// Under a control, under one that is pressed, between two parts, and under a trail.
    public static let tint = veil(0.06, 0.08), press = veil(0.12, 0.15), line = veil(0.12, 0.14), track = veil(0.16, 0.2)
    /// The tint as it looks on the ground, for what cannot be seen through.
    public static let tintOnGround = both(mix(Tokens.Colour.hazeRaised, Tokens.Colour.ink, 0.06), mix(Tokens.Colour.ink, .white, 0.08))
    /// The token is made for large marks. Text in it needs a little more contrast.
    public static let problem = both(mix(Tokens.Colour.bad, .black, 0.16), problemOnDark)
    public static let problemOnDark = mix(Tokens.Colour.bad, .white, 0.55)

    public static let radius: CGFloat = 28

    private static func veil(_ light: Double, _ dark: Double) -> Color { both(Tokens.Colour.ink.opacity(light), Color.white.opacity(dark)) }

    private static func mix(_ colour: Color, _ other: Color, _ part: Double) -> Color {
        let (a, b) = (colour.resolve(in: EnvironmentValues()), other.resolve(in: EnvironmentValues())), t = Float(part)
        // The browser mixes the values as they are written, so this does too.
        return Color(.sRGB, red: Double(a.red + (b.red - a.red) * t), green: Double(a.green + (b.green - a.green) * t), blue: Double(a.blue + (b.blue - a.blue) * t))
    }

    static func both(_ light: Color, _ dark: Color) -> Color {
        #if os(macOS)
        let (light, dark) = (NSColor(light), NSColor(dark))
        return Color(nsColor: NSColor(name: nil) { $0.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? dark : light })
        #elseif os(tvOS)
        return dark
        #else
        let (light, dark) = (UIColor(light), UIColor(dark))
        return Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? dark : light })
        #endif
    }
}

/// The kinds of type on the paper and on the sky. All of them grow with the size that a person has chosen for the system.
public enum TypeKind {
    case title, body, strong, label, small, button, row

    var mona: Mona {
        switch self {
        case .title: Mona(23, weight: 620, width: 101, cut: 40, spacing: -0.01)
        case .body: Mona(15.5, weight: 430, cut: 28)
        case .strong: Mona(16, weight: 600, cut: 28)
        case .label: Mona(13, weight: 560, cut: 28)
        case .small: Mona(13, weight: 430, cut: 28)
        case .button: Mona(16.5, weight: 600, width: 101, cut: 28)
        case .row: Mona(16.5, weight: 560, width: 102, cut: 28)
        }
    }

    /// From one line to the next, as a share of the size.
    var height: CGFloat {
        switch self {
        case .title: 1.18
        case .body, .small: 1.42
        default: 1.26
        }
    }
    /// A title is large already.
    var most: CGFloat { self == .title ? 1.5 : 2.4 }
}

private struct Scaled: ViewModifier {
    let mona: Mona, height: CGFloat, most: CGFloat
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1

    func body(content: Content) -> some View {
        let typed = content.mona(mona.with(size: mona.size * min(scale, most)))
        // The typeface asks for 1.43 of its size. Before these systems a view could only add to that.
        if #available(iOS 26, macOS 26, tvOS 26, *) { typed.lineHeight(.multiple(factor: height)) } else { typed }
    }
}

extension View {
    public func typed(_ kind: TypeKind) -> some View { modifier(Scaled(mona: kind.mona, height: kind.height, most: kind.most)) }
    /// Type of its own, which grows with the size that a person has chosen.
    public func typed(_ mona: Mona, height: CGFloat = 1.38, most: CGFloat = 2) -> some View { modifier(Scaled(mona: mona, height: height, most: most)) }

    /// The card itself.
    public func paper(radius: CGFloat = Paper.radius) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous), shade = Color(Tokens.Sheet.cardShadow)
        return background(Paper.ground, in: shape).clipShape(shape)
            .overlay { shape.strokeBorder(Paper.both(.clear, .white.opacity(0.08)), lineWidth: 1).allowsHitTesting(false) }
            .background { shape.fill(shade.opacity(0.4)).padding(.horizontal, 26).offset(y: 14).blur(radius: 24) }
            .background { shape.fill(shade.opacity(0.16)).offset(y: 3).blur(radius: 8) }
    }

    /// What to type, in a field that is empty. The system's own is as dark as what is typed.
    public func hint(_ words: String, for typed: String, alignment: Alignment = .leading, strength: Double = 0.6) -> some View {
        overlay(alignment: alignment) { if typed.isEmpty { Text(words).foregroundStyle(Paper.soft.opacity(strength)).allowsHitTesting(false).accessibilityHidden(true) } }
    }
}

/// The wide buttons. A card has one teal one at most.
public struct BroadStyle: ButtonStyle {
    public enum Look: Sendable { case main, quiet }
    private let look: Look, icon: Icon?, isStop: Bool
    public init(_ look: Look, icon: Icon? = nil) {
        self.look = look
        self.icon = icon
        isStop = icon == .stop
    }

    public func makeBody(configuration: Configuration) -> some View { Pill(configuration: configuration, look: look, icon: icon, isStop: isStop) }

    private struct Pill: View {
        let configuration: Configuration, look: Look, icon: Icon?, isStop: Bool
        @Environment(\.isEnabled) private var isEnabled
        @Environment(\.dynamicTypeSize) private var type
        @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1

        var body: some View {
            HStack(spacing: 9) {
                if let icon {
                    IconView(icon).frame(width: size(icon), height: size(icon)).foregroundStyle(isStop ? Paper.problem : colour)
                }
                configuration.label.typed(.button).multilineTextAlignment(.center).lineLimit(type.isAccessibilitySize ? 2 : 1).minimumScaleFactor(0.8)
            }
            .foregroundStyle(colour).padding(.horizontal, 12).padding(.vertical, 12).frame(maxWidth: .infinity, minHeight: 50)
            .background(look == .main ? Tokens.Colour.signal : configuration.isPressed ? Paper.press : Paper.tint, in: RoundedRectangle(cornerRadius: 25, style: .continuous))
            .brightness(look == .main && configuration.isPressed ? -0.05 : 0).opacity(isEnabled ? 1 : 0.45)
            .contentShape(RoundedRectangle(cornerRadius: 25, style: .continuous))
        }

        private var colour: Color { look == .main ? Tokens.Colour.textOnSignal : Paper.ink }
        private func size(_ icon: Icon) -> CGFloat { (isStop ? 17 : icon == .pause || icon == .play ? 20 : 22) * min(scale, 1.6) }
    }
}

/// A small tile with an icon over a word. With very large type it lies on its side.
public struct TileStyle: ButtonStyle {
    private let icon: Icon, isSmall: Bool
    public init(_ icon: Icon, isSmall: Bool = false) {
        self.icon = icon
        self.isSmall = isSmall
    }

    public func makeBody(configuration: Configuration) -> some View { Tile(configuration: configuration, icon: icon, isSmall: isSmall) }

    private struct Tile: View {
        let configuration: Configuration, icon: Icon, isSmall: Bool
        @Environment(\.dynamicTypeSize) private var type
        @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1

        var body: some View {
            let layout = type.isAccessibilitySize ? AnyLayout(HStackLayout(spacing: 14)) : AnyLayout(VStackLayout(spacing: isSmall ? 5 : 7)), side = (isSmall ? 21 : 23) * min(scale, 1.5)
            layout {
                IconView(icon).frame(width: side, height: side)
                configuration.label.typed(.label).lineLimit(1).minimumScaleFactor(0.75)
                if type.isAccessibilitySize { Spacer(minLength: 0) }
            }
            .foregroundStyle(Paper.ink).padding(.horizontal, type.isAccessibilitySize ? 18 : 4).padding(.vertical, 10)
            .frame(maxWidth: .infinity, minHeight: isSmall ? 60 : 72)
            .background(configuration.isPressed ? Paper.press : Paper.tint, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .contentShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
        }
    }
}

/// Tiles beside each other, or under each other where the type is very large.
public struct Tiles<Content: View>: View {
    private let content: Content
    @Environment(\.dynamicTypeSize) private var type
    public init(@ViewBuilder _ content: () -> Content) { self.content = content() }

    public var body: some View {
        let layout = type.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 10)) : AnyLayout(HStackLayout(spacing: 10))
        layout { content }
    }
}

/// A line of a list: what it is, what it is set to, and that there is more.
public struct RowStyle: ButtonStyle {
    private let value: String?, end: Icon?
    public init(value: String? = nil, end: Icon? = .next) {
        self.value = value
        self.end = end
    }

    public func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 10) {
            configuration.label.typed(.row).foregroundStyle(Paper.ink).multilineTextAlignment(.leading).layoutPriority(1)
            Spacer(minLength: 8)
            if let value { Text(value).typed(.body).foregroundStyle(Paper.soft).lineLimit(1).truncationMode(.middle) }
            if let end { IconView(end, weight: 2).frame(width: 17, height: 17).foregroundStyle(Paper.soft) }
        }
        .padding(.vertical, 12).padding(.horizontal, 22).frame(minHeight: 54).contentShape(Rectangle())
        .background(configuration.isPressed ? Paper.tint : .clear)
    }
}

/// A line between two parts of the card.
public struct Hair: View {
    public init() {}
    public var body: some View { Rectangle().fill(Paper.line).frame(height: 1) }
}

/// While something is on its way, the trail of that way: a thin line, and a light that goes along it.
public struct Way: View {
    private let line: Color
    @State private var isThere = false
    @Environment(\.accessibilityReduceMotion) private var isCalm
    public init(line: Color = Paper.track) { self.line = line }

    public var body: some View {
        GeometryReader { box in
            Capsule().fill(line).frame(height: 2).frame(maxHeight: .infinity)
            // A light that stands still at the end of its line says nothing. It rests in the middle.
            Circle().fill(Tokens.Colour.signal).shadow(color: Tokens.Colour.signal.opacity(0.7), radius: 5).frame(width: 8, height: 8)
                .offset(x: isCalm ? box.size.width / 2 - 4 : isThere ? box.size.width - 8 : 0)
                .animation(isCalm ? nil : .timingCurve(0.65, 0, 0.35, 1, duration: 1.5).repeatForever(autoreverses: true), value: isThere)
        }
        .frame(height: 8).onAppear { isThere = true }.accessibilityHidden(true)
    }
}

/// How long there is left to answer, as the display draws it: a trail that gets shorter, with its light at the head.
public struct TimeTrail: View {
    private let until: Date, whole: TimeInterval, line: Color, ink: Color
    public init(until: Date, whole: TimeInterval = 60, line: Color = Paper.track, ink: Color = Paper.ink) {
        (self.until, self.whole, self.line, self.ink) = (until, whole, line, ink)
    }

    public var body: some View {
        TimelineView(.periodic(from: .now, by: 0.2)) { time in
            let left = min(1, max(0, until.timeIntervalSince(time.date) / whole))
            GeometryReader { box in
                let head = 4 + (box.size.width - 8) * left
                ZStack(alignment: .leading) {
                    Capsule().fill(line).frame(height: 1.5)
                    Capsule().fill(LinearGradient(colors: [ink.opacity(0), ink.opacity(0.8)], startPoint: .leading, endPoint: .trailing)).frame(width: head, height: 2.5)
                    Circle().fill(Tokens.Colour.signal).frame(width: 8, height: 8).offset(x: head - 4)
                }
                .frame(maxHeight: .infinity).animation(.linear(duration: 0.2), value: left)
            }
        }
        .frame(height: 8).accessibilityHidden(true)
    }
}

/// A thin line that fills, with a round grip.
public struct Track: View {
    private let value: Double, label: String, said: String?
    private let moved: (Double) -> Void, done: (Double) -> Void
    @Environment(\.isEnabled) private var isEnabled
    @State private var isHeld = false

    public init(value: Double, label: String, said: String? = nil, moved: @escaping (Double) -> Void, done: @escaping (Double) -> Void) {
        (self.value, self.label, self.said, self.moved, self.done) = (value, label, said, moved, done)
    }

    public var body: some View {
        GeometryReader { box in
            let grip = Self.grip, reach = box.size.width - grip, x = reach * min(1, max(0, value))
            let share = { (at: CGFloat) in Double(min(1, max(0, (at - grip / 2) / max(1, reach)))) }
            ZStack(alignment: .leading) {
                Capsule().fill(Paper.track).frame(height: 4)
                Capsule().fill(Paper.ink).frame(width: x + grip / 2, height: 4)
                if isEnabled { Circle().fill(Paper.ink).frame(width: grip, height: grip).scaleEffect(isHeld ? 1.3 : 1).offset(x: x).animation(.easeOut(duration: Tokens.Motion.quick), value: isHeld) }
            }
            .frame(maxHeight: .infinity).contentShape(Rectangle())
            #if !os(tvOS)
            .gesture(DragGesture(minimumDistance: 0).onChanged {
                isHeld = true
                moved(share($0.location.x))
            }.onEnded {
                isHeld = false
                done(share($0.location.x))
            })
            .allowsHitTesting(isEnabled)
            #endif
            .accessibilityElement().accessibilityLabel(label).accessibilityValue(said ?? "\(Int(value * 100)) per cent")
            #if !os(tvOS)
            .accessibilityAdjustableAction { done(min(1, max(0, value + ($0 == .increment ? 0.05 : -0.05)))) }
            #endif
        }
        .frame(height: Self.height)
    }

    #if os(macOS)
    private static let grip: CGFloat = 14, height: CGFloat = 22
    #else
    private static let grip: CGFloat = 18, height: CGFloat = 44
    #endif
}
