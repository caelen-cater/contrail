import ContrailKit
import ContrailLook
import SwiftUI

/// Which display, and then how it goes. The sheet that the system gives us is the card.
struct ShareView: View {
    let parcel: Parcel

    var body: some View {
        let view = parcel.view
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 10) {
                IconView(.send).frame(width: 22, height: 22)
                Text("Send to Contrail").typed(.strong)
                Spacer()
                Button { parcel.leave() } label: { IconView(.close, weight: 2.2).frame(width: 18, height: 18).frame(width: 34, height: 34).background(Paper.tint, in: Circle()).frame(width: 44, height: 44).contentShape(Rectangle()) }
                    .buttonStyle(.plain).padding(.trailing, -5).accessibilityLabel("Close")
            }
            .padding(.horizontal, margin).padding(.top, 14)
            ScrollView { content(view).padding(.bottom, margin).frame(maxWidth: .infinity, alignment: .leading) }.scrollBounceBehavior(.basedOnSize)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .foregroundStyle(Paper.ink).background(Paper.ground)
    }

    @ViewBuilder
    private func content(_ view: SendView) -> some View {
        if parcel.isUseless {
            Heading("This cannot be sent", "Contrail shows links, videos, pictures and music.")
            quiet("Close", nil, parcel.leave)
        } else {
            switch view.scene {
            case .home:
                if view.choices.contains(where: \.isKnown) {
                    Heading("Where should it go?", parcel.name)
                    VStack(spacing: 0) {
                        ForEach(Array(view.choices.filter(\.isKnown).enumerated()), id: \.element.id) { i, choice in
                            if i > 0 { Hair().padding(.horizontal, margin) }
                            Button(choice.name) { parcel.send(to: choice) }.buttonStyle(RowStyle()).disabled(parcel.content == nil).accessibilityIdentifier("where it goes")
                        }
                    }
                    .padding(.top, 10)
                } else {
                    Heading("No display yet", "Open Contrail and scan the code on a display. From then on it is listed here.")
                    quiet("Close", nil, parcel.leave)
                }
            case .finding, .which, .asking, .queue, .approve, .number, .ready, .sending:
                waiting(view)
                Way().padding(.horizontal, margin).padding(.top, 20)
                quiet("Cancel", nil, parcel.leave)
            case .replace:
                Heading(view)
                VStack(spacing: 10) {
                    Button("Replace it") { parcel.sharing.replace() }.buttonStyle(BroadStyle(.main, icon: .send))
                    Button("Leave it on", action: parcel.leave).buttonStyle(BroadStyle(.quiet))
                }
                .padding(.horizontal, margin).padding(.top, 20)
            case .remote(let playing) where playing.owner == nil && !playing.needsUs:
                Heading(Words.heading(view).title, "You can close this. It goes on without this \(Parcel.device).")
                Button("Done", action: parcel.leave).buttonStyle(BroadStyle(.main)).padding(.horizontal, margin).padding(.top, 20)
            case .remote, .mirror:
                Heading(Words.heading(view).title, "Keep this open. It comes from this \(Parcel.device).", line: Words.line(view))
                quiet("Stop", .stop, parcel.leave)
            case .trouble(let failure):
                Heading(view)
                VStack(spacing: 10) {
                    if failure.reason != .outOfDate, failure.reason != .format { Button("Try again") { again(view) }.buttonStyle(BroadStyle(.main)) }
                    Button("Close", action: parcel.leave).buttonStyle(BroadStyle(.quiet))
                }
                .padding(.horizontal, margin).padding(.top, 20)
            }
        }
    }

    /// A display that has forgotten this device may ask about it again.
    private func waiting(_ view: SendView) -> Heading {
        switch view.scene {
        case .approve, .asking, .queue: Heading(view)
        default: Heading("Putting it on \(view.display ?? "the display")", "This takes a moment.")
        }
    }

    private func quiet(_ words: String, _ icon: Icon?, _ act: @escaping @MainActor () -> Void) -> some View {
        Button(words, action: act).buttonStyle(BroadStyle(.quiet, icon: icon)).padding(.horizontal, margin).padding(.top, 20)
    }

    private func again(_ view: SendView) {
        if parcel.sharing.display?.ended == nil, parcel.sharing.display != nil { parcel.sharing.again() }
        else if let choice = view.choices.first(where: { $0.id == parcel.sharing.display?.id }) ?? view.choices.first { parcel.send(to: choice) }
    }
}
