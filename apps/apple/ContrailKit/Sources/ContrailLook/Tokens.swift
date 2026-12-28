// Made from design/tokens.json by apps/apple/scripts/tokens.mjs. Change that file, not this one.
import SwiftUI

public enum Tokens {
    public enum Colour {
        public static let ink = Color(.sRGB, red: 0.0471, green: 0.0941, blue: 0.1490)
        public static let inkRaised = Color(.sRGB, red: 0.0824, green: 0.1529, blue: 0.2314)
        public static let inkLine = Color(.sRGB, red: 0.1647, green: 0.2510, blue: 0.3451)
        public static let haze = Color(.sRGB, red: 0.9176, green: 0.9451, blue: 0.9608)
        public static let hazeRaised = Color(.sRGB, red: 1.0000, green: 1.0000, blue: 1.0000)
        public static let hazeLine = Color(.sRGB, red: 0.7647, green: 0.8235, blue: 0.8627)
        public static let textOnInk = Color(.sRGB, red: 0.9490, green: 0.9686, blue: 0.9804)
        public static let textOnInkSoft = Color(.sRGB, red: 0.6627, green: 0.7373, blue: 0.7961)
        public static let textOnHaze = Color(.sRGB, red: 0.0471, green: 0.0941, blue: 0.1490)
        public static let textOnHazeSoft = Color(.sRGB, red: 0.2941, green: 0.3843, blue: 0.4549)
        public static let signal = Color(.sRGB, red: 0.0784, green: 0.7216, blue: 0.6510)
        public static let signalStrong = Color(.sRGB, red: 0.0588, green: 0.4627, blue: 0.4314)
        public static let textOnSignal = Color(.sRGB, red: 0.0118, green: 0.1255, blue: 0.1137)
        public static let sky = Color(.sRGB, red: 0.2902, green: 0.6392, blue: 0.8745)
        public static let skyDeep = Color(.sRGB, red: 0.0706, green: 0.3137, blue: 0.4980)
        public static let good = Color(.sRGB, red: 0.1216, green: 0.6157, blue: 0.4196)
        public static let warn = Color(.sRGB, red: 0.8863, green: 0.6314, blue: 0.0000)
        public static let bad = Color(.sRGB, red: 0.8392, green: 0.2000, blue: 0.1647)
        public static let black = Color(.sRGB, red: 0.0000, green: 0.0000, blue: 0.0000)
        public static let white = Color(.sRGB, red: 1.0000, green: 1.0000, blue: 1.0000)
    }

    /// The three streaks of the mark, from the top.
    public enum Mark {
        public static let onHaze = [
            Color(.sRGB, red: 0.1765, green: 0.8314, blue: 0.7490),
            Color(.sRGB, red: 0.0510, green: 0.5804, blue: 0.5333),
            Color(.sRGB, red: 0.0667, green: 0.3686, blue: 0.3490),
        ]
        public static let onInk = [
            Color(.sRGB, red: 0.6549, green: 0.9529, blue: 0.9176),
            Color(.sRGB, red: 0.1765, green: 0.8314, blue: 0.7490),
            Color(.sRGB, red: 0.0549, green: 0.6471, blue: 0.6275),
        ]
        public static let ground = Color(.sRGB, red: 0.0431, green: 0.1255, blue: 0.1490)
    }

    public enum Radius {
        public static let small = CGFloat(6)
        public static let medium = CGFloat(12)
        public static let large = CGFloat(22)
        public static let round = CGFloat(999)
    }

    public enum Motion {
        public static let quick = 0.14
        public static let base = 0.26
        public static let depart = 0.52
        public static let arrive = 0.62
        /// The two handles of the curve.
        public static let easeOut: (Double, Double, Double, Double) = (0.16, 1, 0.3, 1)
        /// The two handles of the curve.
        public static let easeIn: (Double, Double, Double, Double) = (0.7, 0, 0.84, 0)
        /// The two handles of the curve.
        public static let easeBoth: (Double, Double, Double, Double) = (0.65, 0, 0.35, 1)
    }
}
