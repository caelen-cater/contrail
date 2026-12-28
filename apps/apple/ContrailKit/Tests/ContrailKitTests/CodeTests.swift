import Testing
@testable import ContrailKit

/// The web sender's own tests (apps/web/test/code.test.ts): both fields read a code the same way.
@Suite struct CodeTests {
    /// Types like a person: one key at a time at the end of the field, `<` for backspace.
    private func type(_ keys: String, longest: Int? = 6) -> (code: TypedCode, rejected: TypedCode.Rejected?, sentAfter: String?) {
        var code = TypedCode(), rejected: TypedCode.Rejected?, sentAfter: String?, typed = ""
        for key in keys {
            typed.append(key)
            let raw = key == "<" ? String(code.shown.dropLast()) : code.shown + String(key)
            let read = TypedCode.read(raw, caret: raw.count, before: code)
            (code, rejected) = (read.code, read.rejected)
            if code.isComplete(longest: longest) == .yes, sentAfter == nil { sentAfter = typed }
        }
        return (code, rejected, sentAfter)
    }
    private func paste(_ text: String) -> TypedCode { TypedCode.read(text, caret: text.count, before: TypedCode()).code }

    @Test func itIsGroupedWhileItIsTyped() {
        #expect((1...6).map { type(String("K74M9X".prefix($0))).code.shown } == ["K", "K7", "K7 4", "K7 4M", "K7 4M9", "K7 4M9X"])
        #expect(type("K7Q4M9X").code.shown == "K7Q 4M9X")
        #expect(type("K7QR4M9X").code.shown == "K7QR 4M9X")
    }

    @Test(arguments: ["k7 4m9x", "K7-4M9X", "k-7-4-m-9-x", " K7  4M9X ", "K7\u{2013}4M9X", "k7.4m9x", "\u{ff2b}\u{ff17}\u{3000}\u{ff14}\u{ff4d}\u{ff19}\u{ff38}"])
    func itTakesAnyCaseAndAnyGap(_ text: String) { #expect(paste(text).shown == "K7 4M9X") }

    @Test func lettersThatLookLikeOthersAreThose() { #expect(type("bszu").code.characters == "852V") }

    @Test func whatIsNeverInACodeIsLeftOut() {
        for (key, kind) in [("0", TypedCode.Rejected.o), ("o", .o), ("1", .i), ("i", .i), ("l", .i), ("é", .other), ("%", .other)] {
            let read = type("K7\(key)")
            #expect(read.code.shown == "K7" && read.rejected == kind)
        }
        #expect(type("K7o4").rejected == nil)
    }

    @Test func backspaceTakesTheGapToo() {
        #expect(type("K74<").code.shown == "K7")
        #expect(type("K74<<").code.shown == "K")
    }

    @Test func theCaretStaysWhereItIsWanted() {
        #expect(TypedCode.read("K7 4", caret: 4, before: type("K7").code).caret == 4)
        let middle = TypedCode.read("K7 4QM9", caret: 5, before: type("K74M9").code)
        #expect(middle.code.shown == "K7 4QM9" && middle.caret == 5)
        let erased = TypedCode.read("K7 M9", caret: 3, before: type("K74M9").code)
        #expect(erased.code.shown == "K7 M9" && erased.caret == 2)
        let refused = TypedCode.read("K7 4oM9", caret: 5, before: type("K74M9").code)
        #expect(refused.code.shown == "K7 4M9" && refused.caret == 4)
    }

    @Test func aCodeGoesOutByItselfOnlyWhenNothingCanFollow() {
        #expect(type("k74m9x", longest: 6).sentAfter == "k74m9x")
        #expect(type("k7q4m9", longest: 7).sentAfter == nil)
        #expect(type("k7q4m9x", longest: 7).sentAfter == "k7q4m9x")
        #expect(type("k74m9x", longest: nil).sentAfter == nil)
        #expect(type("k74m9x", longest: nil).code.isComplete(longest: nil) == .maybe)
        for longest in [nil, 8] { for keys in ["k7 4m9x", "k7-4m9x", "k7q 4m9x", "k7qr 4m9x"] { #expect(type(keys, longest: longest).sentAfter == keys) } }
        for text in ["K74M9X", "k7q4m9x", "K7QR 4M9X"] { #expect(paste(text).isComplete(longest: nil) == .yes) }
        for keys in ["", "k7", "k7 4m9", "k7 4 m9"] { #expect(type(keys).code.isComplete(longest: 6) == .no) }
        #expect(type("k7 4m9xq", longest: nil).code.isComplete(longest: nil) == .maybe)
    }

    @Test func theGapThatItShowsIsNotOneThatWasTyped() {
        #expect(type("k74").code.gap == nil)
        #expect(type("k74<<7").code.gap == nil)
        #expect(type("k74m9x ").code.gap == nil)
        #expect(type("k7 4m9x ").code.gap == 2)
        #expect(type("k7 <<").code.gap == nil)
        let earlier = TypedCode.read("K94 M", caret: 2, before: type("K4M").code)
        #expect(earlier.code.shown == "K9 4M" && earlier.caret == 3 && earlier.code.gap == nil)
    }
}

@Suite struct AddressTests {
    @Test func aDisplaysLinkIsFoundInAText() {
        let link = "https://contrail.sh/c/bpeftl7a5d5t5i6cpoil#k=vslxU_KtQ8I3MqkkEu011Q"
        #expect(Address.link(in: "Look: \(link) there") == link)
        #expect(Address.link(in: "contrail://c/bpeftl7a5d5t5i6cpoil?r=contrail.sh#k=x") == "contrail://c/bpeftl7a5d5t5i6cpoil?r=contrail.sh#k=x")
        #expect(Address.link(in: "https://example.org/film.mp4") == nil)
        #expect(Address.link(in: "K7 4M9X") == nil)
    }

    @Test func aTypedAddressIsMadeWhole() {
        #expect(Address.media("example.org/film.mp4") == "https://example.org/film.mp4")
        #expect(Address.media(" http://10.0.0.2:8080/a b.mp4 ")?.hasPrefix("http://10.0.0.2:8080/a") == true)
        #expect(Address.media("localhost:8080/film.mp4") == "https://localhost:8080/film.mp4")
        for text in ["", "film", "ftp://example.org/film.mp4", "javascript:alert(1)"] { #expect(Address.media(text) == nil, "\(text)") }
    }

    @Test func itsTitleIsTheLastPart() {
        #expect(Address.title("https://example.org/films/Big%20Buck_Bunny.mp4") == "Big Buck Bunny")
        #expect(Address.title("https://example.org/") == "example.org")
        #expect(Address.withoutEnding("Harbour.mp4") == "Harbour")
        #expect(Address.withoutEnding(".profile") == ".profile")
    }
}
