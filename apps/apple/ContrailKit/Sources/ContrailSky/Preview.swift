#if DEBUG
import Foundation

/// Everything that one frame of a sky is painted from, in a file, for scripts/sky-preview.
public enum SkyPreview {
    public static func write(_ world: SkyWorld, t: Double?, width: Int, height: Int, moon: Data, to file: URL) throws {
        let aspect = Double(width) / Double(height), t = t ?? world.now.timeIntervalSince1970 - SkyClock.epoch, shapes = Shapes()
        var drift = Drift(), out = Data()
        let moment = Moment(Sky(world, aspect: aspect), at: t, aspect: aspect, drift: &drift, shapes: shapes), sky = moment.sky
        func put(_ name: String, _ numbers: [Float]) {
            out += Data("numbers \(name) \(numbers.count)\n".utf8)
            numbers.withUnsafeBytes { out += Data($0) }
        }
        func put(_ name: String, _ order: [(String, Int)], _ numbers: [String: [SIMD4<Float>]]) {
            put(name, Moment.packed(order, numbers).flatMap { [$0.x, $0.y, $0.z, $0.w] })
        }
        func put(_ name: String, _ pixels: some Collection<UInt8>, _ width: Int, _ height: Int) {
            out += Data("picture \(name) \(pixels.count) \(width) \(height)\n".utf8) + Data(pixels)
        }
        put("size", [Float(width), Float(height)])
        put("sky", moment.packed(width: width, height: height).flatMap { [$0.x, $0.y, $0.z, $0.w] })
        put("noise", Noise.grain(), Noise.side, Noise.side)
        put("shape", shapes.picture, Shapes.width, Shapes.height)
        put("moon", moon, 256, 256)
        var frame = Frame.numbers(moment, moment, mix: 1, turn: sky.turn, t: t, width: width, height: height)
        put("show", ShaderNumbers.show, frame)
        if let falls = moment.falls {
            frame.merge(Falling.numbers(falls, sky, t: t, moves: true, width: Double(width), height: Double(height))) { $1 }
            put("wet", ShaderNumbers.wet, frame)
            let tile = Falling.tile(falls)
            put("fall", tile.pixels, tile.width, tile.height)
        }
        let flights = moment.flights(Traffic(), at: t, turn: sky.turn, width: Double(width), height: Double(height), blinks: true)
        put("trail", ShaderNumbers.trail, frame)
        put("dot", ShaderNumbers.dot, frame)
        put("corners", flights.corners)
        put("dots", flights.dots)
        put("runs", flights.runs.flatMap { [Float($0.first), Float($0.count), Float($0.mark)] })
        try out.write(to: file)
    }
}
#endif
