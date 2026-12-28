import SwiftUI

/// The mark of the product (design/icons/contrail-mark.svg): three streaks that climb to the upper right, cut to its edges.
public struct ContrailMark: View {
    private let colours: [Color]
    /// One colour for all three, or one for each from the top.
    public init(_ colours: [Color]) { self.colours = colours }

    public var body: some View {
        Canvas { context, size in
            context.scaleBy(x: size.width / 138, y: size.height / 138)
            context.translateBy(x: -31, y: -31)
            context.translateBy(x: 100, y: 100)
            context.rotate(by: .degrees(-45))
            context.translateBy(x: -100, y: -100)
            for (i, box) in Self.streaks.enumerated() {
                context.fill(Path(roundedRect: box, cornerRadius: 13), with: .color(colours[min(i, colours.count - 1)]))
            }
        }
        .aspectRatio(1, contentMode: .fit)
        .accessibilityHidden(true)
    }

    static let streaks = [CGRect(x: 72, y: 47, width: 80, height: 26), CGRect(x: 28, y: 87, width: 144, height: 26), CGRect(x: 72, y: 127, width: 80, height: 26)]
}

/// The dash of the product: a short trail with a teal dot at its head. As tall as a capital, so that it runs through the
/// middle of the letters beside it.
public struct TrailDash: View {
    let size: CGFloat
    public init(size: CGFloat) { self.size = size }

    public var body: some View {
        ZStack(alignment: .leading) {
            Path { path in
                path.move(to: CGPoint(x: 0, y: size * 0.0525))
                path.addLine(to: CGPoint(x: size * 0.47, y: 0))
                path.addLine(to: CGPoint(x: size * 0.47, y: size * 0.105))
                path.closeSubpath()
            }
            .frame(width: size * 0.47, height: size * 0.105)
            Circle().fill(Tokens.Colour.signal).frame(width: size * 0.235, height: size * 0.235).offset(x: size * 0.365)
        }
        .frame(width: size * 0.6, height: size * Mona.capital, alignment: .leading)
        .accessibilityHidden(true)
    }
}

/// A code, as the whole product sets one: wide capitals, and between its groups a trail. It fills the width that it is
/// given in as wide a cut as fits.
public struct CodeText: View {
    private let groups: [String], room: CGFloat?, size: CGFloat
    public init(_ groups: [String], size: CGFloat, room: CGFloat? = nil) {
        self.groups = groups
        self.size = size
        self.room = room
    }

    private static let widest: CGFloat = 112, narrowest: CGFloat = 75

    private func cut(_ width: CGFloat, spacing: CGFloat = 0.03) -> Mona { Mona(size, weight: 640, width: width, cut: 72, spacing: spacing) }
    private func length(_ mona: Mona) -> CGFloat {
        groups.reduce(0) { $0 + mona.measure($1) } + CGFloat(groups.count - 1) * size * (0.6 + 0.17 + 0.13)
    }

    /// The widest cut that fits, found by halving: letters do not grow in a straight line.
    private var fitted: Mona {
        guard let room, length(cut(Self.widest)) > room else { return cut(Self.widest) }
        if length(cut(Self.narrowest)) > room { return cut(Self.narrowest, spacing: 0.012) }
        var low = Self.narrowest, high = Self.widest
        for _ in 0..<7 {
            let middle = (low + high) / 2
            if length(cut(middle)) <= room { low = middle } else { high = middle }
        }
        return cut(low)
    }

    public var body: some View {
        let mona = fitted
        HStack(alignment: .lastTextBaseline, spacing: 0) {
            ForEach(Array(groups.enumerated()), id: \.offset) { i, group in
                if i > 0 {
                    TrailDash(size: size).padding(.leading, size * (0.13 - mona.spacing)).padding(.trailing, size * 0.17)
                        .alignmentGuide(.lastTextBaseline) { $0.height }
                }
                Text(group).capitals(mona)
            }
        }
        .fixedSize()
        .accessibilityElement()
        .accessibilityLabel(groups.joined().map(String.init).joined(separator: " "))
    }
}
