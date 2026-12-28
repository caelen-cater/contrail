import Foundation

/// The numbers for what goes on the display.
enum Frame {
    static func numbers(
        _ old: Moment, _ fresh: Moment, mix: Double, turn: Vector2, t: Double, width: Int, height: Int
    ) -> [String: [SIMD4<Float>]] {
        func one(_ x: Double, _ y: Double = 0, _ z: Double = 0, _ w: Double = 0) -> [SIMD4<Float>] { [SIMD4(Float(x), Float(y), Float(z), Float(w))] }
        let aspect = Double(width) / Double(height), shade = fresh.colours.highShade
        return [
            "uMix": one(mix), "uHeight": one(Double(height)), "uRes": one(Double(width), Double(height)),
            "uShow": one(Double(width), Double(height), mix),
            "uView": one(1 / (Camera.half * aspect), 1 / Camera.half, Camera.up, Camera.level), "uTurn": one(turn.x, turn.y),
            "uTrail": one(t.truncatingRemainder(dividingBy: Moment.trailClock)), "uShade": one(shade.x, shade.y, shade.z),
        ]
    }
}
