import ContrailKit
import ContrailLook
import SwiftUI

/// The two digits that somebody types from the display.
@MainActor @Observable
final class DigitEntry {
    private(set) var digits = ""
    private(set) var isWrong = false
    @ObservationIgnored private var isAsking = false

    /// Takes what the field would hold now, and says what it holds. Two digits go out by themselves.
    func edit(_ raw: String, _ answer: @escaping @MainActor (String) async throws -> Void) -> String {
        guard !isAsking else { return digits }
        digits = String(raw.filter { ("0"..."9").contains($0) }.prefix(2))
        if !digits.isEmpty { isWrong = false }
        if digits.count == 2 {
            isAsking = true
            Task {
                do { try await answer(digits) } catch {
                    isWrong = (error as? ShareFailure)?.reason == .wrongNumber
                    digits = ""
                }
                isAsking = false
            }
        }
        return digits
    }

    #if DEBUG
    static func staged(_ digits: String, isWrong: Bool) -> DigitEntry {
        let entry = DigitEntry()
        (entry.digits, entry.isWrong) = (digits, isWrong)
        return entry
    }
    #endif
}

/// A thin picture of the display with its question on it, as the real one shows it.
struct AskPicture: View {
    let view: SendView, until: Date
    /// Where a number is typed, when the display wants one.
    let digits: DigitEntry?
    let answer: @MainActor (String) async throws -> Void

    var body: some View {
        VStack(spacing: 0) {
            Text(view.display ?? "The display").typed(Mona(12.5, weight: 560, width: 106), most: 1.3).lineLimit(1).foregroundStyle(.white.opacity(0.9))
                .frame(maxWidth: .infinity, alignment: .leading).padding(.leading, 18).padding(.top, 14)
            question.padding(.horizontal, 26).padding(.top, 16).padding(.bottom, 18).frame(maxHeight: .infinity, alignment: .bottom)
        }
        .frame(maxWidth: .infinity, minHeight: 184)
        .background { LinearGradient(colors: [Tokens.Colour.skyDeep, Tokens.Colour.ink], startPoint: .top, endPoint: .bottom).overlay(.black.opacity(0.22)) }
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .padding(4).background(Color(.sRGB, red: 10 / 255, green: 14 / 255, blue: 20 / 255), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: 16, style: .continuous).strokeBorder(.white.opacity(0.09), lineWidth: 1) }
        .accessibilityElement(children: digits == nil ? .ignore : .contain)
    }

    private var question: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text("SOMEONE NEW").typed(Mona(10.5, weight: 640, width: 112, spacing: 0.1), most: 1.3).foregroundStyle(.white.opacity(0.7))
            Text(view.me).typed(Mona(19, weight: 640, width: 112, cut: 40), most: 1.4).lineLimit(2).padding(.top, 5)
            Text("wants to share here").typed(Mona(13.5, weight: 440, width: 102), most: 1.4).foregroundStyle(.white.opacity(0.86)).padding(.top, 1)
            if let digits {
                Places(digits: digits.digits).padding(.top, 10).overlay {
                    UnseenField(text: digits.digits, keyboard: .numberPad, label: "Number on the display", isActive: true) { digits.edit($0, answer) }
                }
                if digits.isWrong {
                    Text("That is not the number. Look again.").typed(Mona(13, weight: 560), most: 1.6).foregroundStyle(Color(.sRGB, red: 1, green: 0.66, blue: 0.62)).padding(.top, 8)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            TimeTrail(until: until, line: .white.opacity(0.14), ink: .white).padding(.top, 14).padding(.bottom, 14)
        }
        .foregroundStyle(.white).padding(.horizontal, 18).padding(.top, 16).frame(maxWidth: .infinity, alignment: .leading)
        .smokedGlass(radius: 16, vmin: 5)
    }

    /// Where the next digit goes.
    private struct Caret: View {
        @State private var isOff = false
        var body: some View {
            Capsule().fill(Tokens.Colour.signal).frame(width: 2.5, height: 34).frame(maxHeight: .infinity).opacity(isOff ? 0 : 1)
                .animation(.linear(duration: 0.12).delay(0.45).repeatForever(autoreverses: true), value: isOff).onAppear { isOff = true }
        }
    }

    /// Two places, a digit in each. The one that the next digit goes to is lit.
    private struct Places: View {
        let digits: String
        var body: some View {
            HStack(spacing: 8) {
                ForEach(0..<2, id: \.self) { i in
                    let digit = Array(digits).dropFirst(i).first, isNext = i == digits.count
                    ZStack(alignment: .bottom) {
                        if isNext { Caret() }
                        if let digit { Text(String(digit)).mona(Mona(44, weight: 640, width: 112, cut: 72)).frame(maxHeight: .infinity) }
                        Capsule().fill(isNext ? Tokens.Colour.signal : .white.opacity(digit == nil ? 0.24 : 0.6)).frame(height: 3)
                    }
                    .frame(width: 44, height: 58)
                }
            }
        }
    }
}
