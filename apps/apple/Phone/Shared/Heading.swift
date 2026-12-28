import ContrailKit
import ContrailLook
import SwiftUI

/// The margin of a card.
let margin: CGFloat = 22

/// What every card begins with.
struct Heading: View {
    let title: String, words: String, line: String?
    init(_ title: String, _ words: String = "", line: String? = nil) { (self.title, self.words, self.line) = (title, words, line) }
    init(_ view: SendView) {
        let said = Words.heading(view)
        self.init(said.title, said.body, line: Words.line(view))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            Text(title).typed(.title).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader)
            if !words.isEmpty { Text(words).typed(.body).foregroundStyle(Paper.soft).fixedSize(horizontal: false, vertical: true) }
            if let line { Text(line).typed(Mona(15, weight: 560), most: 2.4).lineSpacing(3).fixedSize(horizontal: false, vertical: true) }
        }
        .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, margin).padding(.top, 24)
    }
}
