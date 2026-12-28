import ContrailKit
import SwiftUI

/// The line drawings of the product, on a field of 24 by 24. Those that the web sender has are its own
/// (apps/web/src/ui/icons.ts), and the others are those of the app for Android.
public enum Icon: String, CaseIterable, Sendable {
    /// Our own sign for casting: a display with the mark in its corner.
    case send
    case photo, file, camera, link, play, pause, stop, loud, muted, next, back, go, close, scan, keys, display, settings, turn, torch, check, power

    var lines: String {
        switch self {
        case .send: "M3 8.5v-2A2.5 2.5 0 0 1 5.5 4h13A2.5 2.5 0 0 1 21 6.5v9a2.5 2.5 0 0 1-2.5 2.5h-3"
        case .photo: "M5 4.5h14a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-11a2 2 0 0 1 2-2zM4 17l5-5.5 4 4.5 2.5-2.5 4.5 4"
        case .file: "M7 3.5h6.5L19 9v9.5a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2zM13.3 3.8V9.2h5.4"
        case .camera: "M4.5 6.5h9a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2zM15.5 10.8l6-3.3v9l-6-3.3"
        case .link: "M10 14a4 4 0 0 0 5.7 0l3.6-3.6a4 4 0 0 0-5.7-5.7L12.5 5.8M14 10a4 4 0 0 0-5.7 0l-3.6 3.6a4 4 0 0 0 5.7 5.7l1.1-1.1"
        case .loud: "M4 9.5h3L11.5 5.5v13L7 14.5H4zM15 9.3a4 4 0 0 1 0 5.4M17.7 6.7a7.6 7.6 0 0 1 0 10.6"
        case .muted: "M4 9.5h3L11.5 5.5v13L7 14.5H4zM15.5 9.7l5 5M20.5 9.7l-5 5"
        case .next: "M9 5l7 7-7 7"
        case .back: "M15 5l-7 7 7 7"
        case .go: "M5 12h13M12.5 6l6 6-6 6"
        case .close: "M6 6l12 12M18 6L6 18"
        case .scan: "M4 8.5V6a2 2 0 0 1 2-2h2.5M15.5 4H18a2 2 0 0 1 2 2v2.5M20 15.5V18a2 2 0 0 1-2 2h-2.5M8.5 20H6a2 2 0 0 1-2-2v-2.5M8.5 8.5h2.7v2.7H8.5zM15.5 8.5v3M8.5 15.5h3M15.5 15.5h.01"
        case .keys: "M5 6h14a2.5 2.5 0 0 1 2.5 2.5v7A2.5 2.5 0 0 1 19 18H5a2.5 2.5 0 0 1-2.5-2.5v-7A2.5 2.5 0 0 1 5 6zM8.5 14.5h7"
        case .display: "M5 4.5h14a2 2 0 0 1 2 2V15a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6.5a2 2 0 0 1 2-2zM8.5 20.5h7"
        case .settings: "M4 7.5h8.5M17.5 7.5H20M4 16.5h2.5M11.5 16.5H20M15 5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5zM9 14a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z"
        case .turn: "M4 11a8 8 0 0 1 13.7-4.7L20 8.5M20 4v4.5h-4.5M20 13a8 8 0 0 1-13.7 4.7L4 15.5M4 20v-4.5h4.5"
        case .torch: "M13 3L6 13.5h5L10 21l8-11h-5.5z"
        case .check: "M5 12.5l4.5 4.5L19 7.5"
        case .power: "M12 3.5v8M7.2 6.6a7.5 7.5 0 1 0 9.6 0"
        case .play, .pause, .stop: ""
        }
    }

    var solid: String {
        switch self {
        case .play: "M7 4.2v15.6L19.5 12z"
        case .pause: "M6 4.5h4.2v15H6zM13.8 4.5H18v15h-4.2z"
        case .stop: "M6.5 5h11A1.5 1.5 0 0 1 19 6.5v11a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 17.5v-11A1.5 1.5 0 0 1 6.5 5z"
        default: ""
        }
    }

    var dots: [CGPoint] {
        switch self {
        case .photo: [CGPoint(x: 15.5, y: 9)]
        case .keys: [6.8, 10.3, 13.8, 17.3].map { CGPoint(x: $0, y: 10) }
        default: []
        }
    }
}

/// An icon says nothing by itself. The words next to it do.
public struct IconView: View {
    private let icon: Icon, weight: CGFloat
    /// - Parameter weight: how strong its lines are, on its field of 24.
    public init(_ icon: Icon, weight: CGFloat = 1.9) {
        self.icon = icon
        self.weight = weight
    }

    public var body: some View {
        Canvas { context, size in
            context.scaleBy(x: size.width / 24, y: size.height / 24)
            // The colour is that of the text around it.
            context.stroke(Path(vector: icon.lines), with: .foreground, style: StrokeStyle(lineWidth: weight, lineCap: .round, lineJoin: .round))
            context.fill(Path(vector: icon.solid), with: .foreground)
            for dot in icon.dots { context.fill(Path(ellipseIn: CGRect(x: dot.x - weight * 0.68, y: dot.y - weight * 0.68, width: weight * 1.36, height: weight * 1.36)), with: .foreground) }
            guard icon == .send else { return }
            context.translateBy(x: 7.9, y: 15.9)
            context.rotate(by: .degrees(-45))
            for (x, y, width) in [(-2.3, -3.95, 6.3), (-5.6, -0.95, 11.2), (-2.3, 2.05, 6.3)] {
                context.fill(Path(roundedRect: CGRect(x: x, y: y, width: width, height: 1.9), cornerRadius: 0.95), with: .foreground)
            }
        }
        .aspectRatio(1, contentMode: .fit).accessibilityHidden(true)
    }
}

/// The mark with the name beside it (design/icons/contrail-logo.svg), in the colour of the text around it.
public struct Logo: View {
    private let height: CGFloat
    public init(height: CGFloat) { self.height = height }

    public var body: some View {
        Canvas { context, size in
            context.scaleBy(x: size.height / 64, y: size.height / 64)
            context.fill(Self.word, with: .foreground)
            context.scaleBy(x: 0.32, y: 0.32)
            context.translateBy(x: 100, y: 100)
            context.rotate(by: .degrees(-45))
            context.translateBy(x: -100, y: -100)
            for box in ContrailMark.streaks { context.fill(Path(roundedRect: box, cornerRadius: 13), with: .foreground) }
        }
        .frame(width: height * 252 / 64, height: height)
        .accessibilityElement().accessibilityLabel("Contrail")
    }

    private static let word = Path(vector: """
        M95.84 49.81Q91.2 49.81 87.64 47.68Q84.08 45.56 82.07 41.58Q80.06 37.61 80.06 32.05Q80.06 26.59 82.02 22.58Q83.98 18.57 87.55 16.38Q91.12 14.19 95.91 \
        14.19Q102.43 14.19 106.04 17.43Q109.65 20.66 110.73 26.5L104.21 26.81Q103.58 23.45 101.52 21.54Q99.46 19.63 95.91 19.63Q93.01 19.63 90.91 21.15Q88.8 2\
        2.67 87.66 25.46Q86.52 28.25 86.52 32.05Q86.52 35.89 87.68 38.65Q88.84 41.42 90.95 42.9Q93.05 44.37 95.88 44.37Q99.67 44.37 101.75 42.3Q103.83 40.22 1\
        04.38 36.58L110.92 36.89Q110.26 40.89 108.34 43.78Q106.42 46.67 103.28 48.24Q100.15 49.81 95.84 49.81ZM125.32 49.62Q121.53 49.62 118.68 47.96Q115.84 4\
        6.31 114.28 43.29Q112.71 40.28 112.71 36.22Q112.71 32.14 114.28 29.15Q115.84 26.15 118.68 24.49Q121.53 22.83 125.32 22.83Q129.11 22.83 131.94 24.49Q13\
        4.76 26.15 136.33 29.15Q137.89 32.14 137.89 36.22Q137.89 40.28 136.33 43.29Q134.76 46.31 131.94 47.96Q129.11 49.62 125.32 49.62ZM125.32 44.64Q128.28 4\
        4.64 129.91 42.42Q131.54 40.2 131.54 36.22Q131.54 32.27 129.91 30.04Q128.28 27.8 125.32 27.8Q122.35 27.8 120.71 30.04Q119.07 32.27 119.07 36.22Q119.07\
         40.2 120.71 42.42Q122.35 44.64 125.32 44.64ZM141.24 49.04V23.41H146.79L147.03 30.6L146.28 30.3Q146.69 27.62 147.88 25.99Q149.07 24.35 150.81 23.59Q15\
        2.55 22.83 154.62 22.83Q157.45 22.83 159.38 24.07Q161.32 25.31 162.32 27.49Q163.32 29.68 163.32 32.56V49.04H157.18V34.53Q157.18 32.37 156.76 30.88Q156\
        .35 29.39 155.37 28.61Q154.39 27.82 152.74 27.82Q150.27 27.82 148.82 29.55Q147.38 31.27 147.38 34.53V49.04ZM178.4 49.04Q174.58 49.04 172.78 47.27Q170.\
        98 45.51 170.98 41.71V17.4H177.12V41.11Q177.12 42.92 177.9 43.6Q178.68 44.28 180.28 44.28H183.89V49.04ZM166.96 28.17V23.41H183.89V28.17ZM186.74 49.04V\
        23.41H192.48L192.71 30.53L192.21 30.41Q192.79 26.72 194.39 25.06Q195.98 23.41 198.75 23.41H201.13V28.67H198.74Q196.76 28.67 195.47 29.25Q194.18 29.83 \
        193.53 31.05Q192.88 32.28 192.88 34.28V49.04ZM211.85 49.62Q207.86 49.62 205.41 47.77Q202.95 45.93 202.95 42.63Q202.95 39.29 205.02 37.42Q207.08 35.56 \
        211.28 34.74L219.8 33.08Q219.8 30.34 218.55 28.97Q217.3 27.59 214.87 27.59Q212.63 27.59 211.35 28.62Q210.08 29.64 209.64 31.58L203.39 31.26Q204.12 27.\
        22 207.11 25.03Q210.09 22.83 214.87 22.83Q220.34 22.83 223.14 25.58Q225.95 28.33 225.95 33.47V42.81Q225.95 43.83 226.3 44.2Q226.65 44.57 227.37 44.57H\
        228.18V49.04Q227.89 49.13 227.25 49.19Q226.61 49.25 225.96 49.25Q224.36 49.25 223.12 48.73Q221.88 48.2 221.18 46.95Q220.49 45.7 220.49 43.49L221.05 43\
        .86Q220.64 45.55 219.38 46.86Q218.12 48.17 216.19 48.89Q214.26 49.62 211.85 49.62ZM213.12 45.14Q215.16 45.14 216.66 44.34Q218.15 43.54 218.98 42.08Q21\
        9.8 40.63 219.8 38.69V37.25L213.16 38.6Q211.12 39 210.22 39.85Q209.31 40.7 209.31 42.05Q209.31 43.52 210.3 44.33Q211.3 45.14 213.12 45.14ZM230.37 49.0\
        4V23.41H236.52V49.04ZM230.26 19.98V14.55H236.63V19.98ZM247.51 49.04Q244.68 49.04 243.02 47.6Q241.36 46.16 241.36 42.97V14.96H247.51V42.35Q247.51 43.35\
         248 43.81Q248.5 44.28 249.42 44.28H251.3V49.04Z
        """)
}

extension Path {
    init(vector text: String) {
        self.init { path in
            for step in VectorPath.read(text) {
                switch step {
                case .move(let to): path.move(to: to)
                case .line(let to): path.addLine(to: to)
                case .curve(let one, let two, let to): path.addCurve(to: to, control1: one, control2: two)
                case .close: path.closeSubpath()
                }
            }
        }
    }
}
