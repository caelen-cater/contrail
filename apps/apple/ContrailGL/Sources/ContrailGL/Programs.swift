import Foundation

/// What tools/translate.mjs has written down of a program.
struct Program: Decodable {
    /// One picture that a program asks for: which of its uniforms it is, of what kind, and where each stage wants it and its sampler (-1: not at all).
    struct Image { let place, kind, corners, cornersSampler, points, pointsSampler: Int }

    let id, name, vertex, fragment: String
    let images: [Image]
    /// Where each stage wants the block with all other uniforms, -1 where it asks for none.
    let blocks: [Int]
    /// The values of a corner that the vertex shader reads: place and how many floats.
    let corners: [(place: Int, size: Int)]
    /// It paints all that it is given to paint on, and leaves no pixel out.
    let covers: Bool

    private enum Key: String, CodingKey { case id, name, vertex, fragment, images, blocks, corners, covers }
    init(from decoder: any Decoder) throws {
        let all = try decoder.container(keyedBy: Key.self)
        id = try all.decode(String.self, forKey: .id)
        name = try all.decode(String.self, forKey: .name)
        vertex = try all.decode(String.self, forKey: .vertex)
        fragment = try all.decode(String.self, forKey: .fragment)
        images = try all.decode([[Int]].self, forKey: .images).map { Image(place: $0[0], kind: $0[1], corners: $0[2], cornersSampler: $0[3], points: $0[4], pointsSampler: $0[5]) }
        blocks = try all.decode([Int].self, forKey: .blocks)
        corners = try all.decode([[Int]].self, forKey: .corners).map { ($0[0], $0[1]) }
        covers = try all.decode(Bool.self, forKey: .covers)
    }
}

/// The name of a program is a number made of the letters of its two texts: FNV-1a in 64 bits, as `named` in tools/translate.mjs.
struct Fingerprint {
    private(set) var value: UInt64 = 0xcbf2_9ce4_8422_2325
    mutating func take(_ letter: UInt16) { value = (value ^ UInt64(letter)) &* 0x100_0000_01b3 }
    mutating func take(_ letters: UnsafeBufferPointer<UInt16>) { for letter in letters { take(letter) }; take(0) }
    var name: String { let hex = String(value, radix: 16); return String(repeating: "0", count: 16 - hex.count) + hex }
}
