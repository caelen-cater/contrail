import Foundation

// The sky is the one of the receiver for Linux (apps/receiver-linux/ui/screens/sky/scene), number for number: the same
// sun, the same colours, the same flights. Tests compare the two, so a change belongs in both.

let radian = Double.pi / 180

func clamp(_ value: Double, _ low: Double = 0, _ high: Double = 1) -> Double { min(high, max(low, value)) }
func mix(_ a: Double, _ b: Double, _ t: Double) -> Double { a + (b - a) * t }
func smooth(_ from: Double, _ to: Double, _ value: Double) -> Double {
    let t = clamp((value - from) / (to - from))
    return t * t * (3 - 2 * t)
}
func wrap(_ value: Double, _ by: Double) -> Double {
    let rest = value.truncatingRemainder(dividingBy: by)
    return (rest + by).truncatingRemainder(dividingBy: by)
}
/// An angle from -180 up to 180.
func half(_ angle: Double) -> Double { wrap(angle + 180, 360) - 180 }
func sine(_ degrees: Double) -> Double { sin(degrees * radian) }
func cosine(_ degrees: Double) -> Double { cos(degrees * radian) }
func fraction(_ value: Double) -> Double { value.truncatingRemainder(dividingBy: 1) }

typealias Vector2 = SIMD2<Double>
typealias Vector3 = SIMD3<Double>

func mix(_ a: Vector2, _ b: Vector2, _ t: Double) -> Vector2 { a + (b - a) * t }
func mix(_ a: Vector3, _ b: Vector3, _ t: Double) -> Vector3 { a + (b - a) * t }
func dot(_ a: Vector3, _ b: Vector3) -> Double { (a * b).sum() }
func length(_ a: Vector2) -> Double { (a * a).sum().squareRoot() }
func length(_ a: Vector3) -> Double { (a * a).sum().squareRoot() }
func luma(_ c: Vector3) -> Double { 0.2126 * c.x + 0.7152 * c.y + 0.0722 * c.z }

/// Random numbers that are the same for the same seed.
struct Dice {
    private var seed: UInt32
    init(_ seed: UInt32) { self.seed = seed }

    mutating func roll() -> Double {
        seed &+= 0x6d2b_79f5
        var t = seed
        t = (t ^ (t >> 15)) &* (t | 1)
        t ^= t &+ ((t ^ (t >> 7)) &* (t | 61))
        return Double(t ^ (t >> 14)) / 4_294_967_296
    }
}

/// The low 32 bits of a whole number, as the web's integer sums have them.
func bits(_ value: Int) -> UInt32 { UInt32(truncatingIfNeeded: value) }
func bits(_ value: Double) -> UInt32 { UInt32(truncatingIfNeeded: Int64(value)) }
