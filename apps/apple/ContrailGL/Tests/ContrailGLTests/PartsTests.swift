import Foundation
import Metal
import Testing
@testable import ContrailGL

@Suite struct Parts {
    /// The same three as in tools/translate.test.mjs: a program is found by this name, or not at all.
    @Test(arguments: [("", "", "08328807b4eb6fed"), ("a", "b", "ab40d7820d408076"), ("hello wörld …", String(repeating: "void main() {}", count: 50), "4099992f43a8f910")])
    func fingerprintIsTheOneOfTheTools(corners: String, points: String, name: String) {
        var own = Fingerprint()
        for text in [corners, points] { Array(text.utf16).withUnsafeBufferPointer { own.take($0) } }
        #expect(own.name == name)
    }

    @Test func floatsBecomeHalves() {
        let floats: [Float] = [0, 1, -2, 0.5, 65504, 1e-8]
        var halves = [UInt16](repeating: 1, count: 6)
        Halves.from(floats, into: &halves, count: 6)
        #expect(halves == [0, 0x3c00, 0xc000, 0x3800, 0x7bff, 0])
    }

    @Test func roomForUniformsComesBack() throws {
        let device = try #require(MTLCreateSystemDefaultDevice()), memory = Memory(device)
        memory.begin()
        let (first, at) = memory.put([UInt8](repeating: 7, count: 100)), (second, then) = memory.put([UInt8](repeating: 8, count: 100))
        #expect(first === second && at == 0 && then == 256)
        memory.end()
        memory.begin()
        #expect(memory.put([1]).0 !== first)
        memory.end()
        memory.giveBack()
        memory.begin()
        #expect(memory.put([1]).0 === first)
    }
}
