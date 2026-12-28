import CoreText
import SwiftUI

/// Mona Sans, which everything is set in. It is a variable font: weight 200 to 900, width 75 to 125, and an optical size
/// that is named wherever type is set, because the size in points says nothing about how far away a display is.
public struct Mona: Hashable, Sendable {
    public var size: CGFloat
    public var weight: CGFloat
    public var width: CGFloat
    /// 28 for labels, 44 for text, 72 for large type, 100 for the clock.
    public var cut: CGFloat
    /// Between letters, as a share of the size.
    public var spacing: CGFloat
    public var isMono: Bool

    public init(_ size: CGFloat, weight: CGFloat = 430, width: CGFloat = 100, cut: CGFloat = 28, spacing: CGFloat = 0, isMono: Bool = false) {
        self.size = size
        self.weight = weight
        self.width = width
        self.cut = cut
        self.spacing = spacing
        self.isMono = isMono
    }

    /// How tall a capital is, as a share of the size.
    public static let capital: CGFloat = 0.729

    // Core Text's descriptors never change once they are made.
    nonisolated(unsafe) private static let plain = descriptor("MonaSans")
    nonisolated(unsafe) private static let mono = descriptor("MonaSansMono")

    private static func descriptor(_ name: String) -> CTFontDescriptor {
        guard let file = Bundle.module.url(forResource: name, withExtension: "ttf"),
              let found = (CTFontManagerCreateFontDescriptorsFromURL(file as CFURL) as? [CTFontDescriptor])?.first
        else { return CTFontDescriptorCreateWithNameAndSize("Helvetica" as CFString, 0) }
        return found
    }

    public var ct: CTFont {
        func axis(_ tag: String) -> NSNumber { NSNumber(value: tag.utf8.reduce(UInt32(0)) { $0 << 8 | UInt32($1) }) }
        var axes: [NSNumber: NSNumber] = [axis("wght"): NSNumber(value: weight)]
        if !isMono {
            axes[axis("wdth")] = NSNumber(value: width)
            axes[axis("opsz")] = NSNumber(value: cut)
        }
        var attributes: [CFString: Any] = [kCTFontVariationAttribute: axes]
        // An address is copied letter by letter, so nothing in it is drawn together.
        if isMono {
            attributes[kCTFontFeatureSettingsAttribute] = ["liga", "calt"].map { [kCTFontOpenTypeFeatureTag: $0, kCTFontOpenTypeFeatureValue: 0] as [CFString: Any] }
        }
        let wanted = CTFontDescriptorCreateCopyWithAttributes(isMono ? Self.mono : Self.plain, attributes as CFDictionary)
        return CTFontCreateWithFontDescriptor(wanted, size, nil)
    }

    /// How wide a line of text is.
    public func measure(_ text: String) -> CGFloat {
        let set = NSAttributedString(string: text, attributes: [
            NSAttributedString.Key(kCTFontAttributeName as String): ct, NSAttributedString.Key(kCTKernAttributeName as String): spacing * size,
        ])
        return CGFloat(CTLineGetTypographicBounds(CTLineCreateWithAttributedString(set), nil, nil, nil)) - spacing * size
    }

    public func with(size: CGFloat? = nil, width: CGFloat? = nil) -> Mona {
        var other = self
        if let size { other.size = size }
        if let width { other.width = width }
        return other
    }
}

extension Text {
    public func mona(_ mona: Mona) -> Text { font(Font(mona.ct)).tracking(mona.spacing * mona.size) }
}

extension AttributedString {
    init(_ words: String, _ mona: Mona, _ colour: Color) {
        self.init(words)
        self.font = Font(mona.ct)
        self.tracking = mona.spacing * mona.size
        self.foregroundColor = colour
    }
}

extension View {
    public func mona(_ mona: Mona) -> some View { font(Font(mona.ct)).tracking(mona.spacing * mona.size) }
}

/// A line of type in a box that reaches from the top of its capitals to its baseline, so that distances are between
/// letters and not between line boxes.
public struct CapitalBox: Layout {
    let size: CGFloat
    public init(_ size: CGFloat) { self.size = size }

    public func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard let text = subviews.first else { return .zero }
        let box = text.dimensions(in: proposal), more = box[.lastTextBaseline] - box[.firstTextBaseline]
        return CGSize(width: box.width, height: size * Mona.capital + more)
    }

    public func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        guard let text = subviews.first else { return }
        let box = text.dimensions(in: proposal)
        text.place(at: CGPoint(x: bounds.minX, y: bounds.minY + size * Mona.capital - box[.firstTextBaseline]), proposal: proposal)
    }

    public func explicitAlignment(of guide: VerticalAlignment, in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGFloat? {
        guide == .firstTextBaseline ? bounds.minY + size * Mona.capital : guide == .lastTextBaseline ? bounds.maxY : nil
    }
}

extension Text {
    /// The text in a box from its capitals to its baseline.
    public func capitals(_ mona: Mona) -> some View { CapitalBox(mona.size) { self.mona(mona) } }
}

extension Animation {
    static func curve(_ handles: (Double, Double, Double, Double), _ duration: Double) -> Animation {
        .timingCurve(handles.0, handles.1, handles.2, handles.3, duration: duration)
    }
}
