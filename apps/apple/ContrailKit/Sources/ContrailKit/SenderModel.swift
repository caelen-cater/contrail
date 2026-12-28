import ContrailCore
import Foundation
import Observation

/// A display that this device has shared to before.
public struct KnownDisplay: Codable, Equatable, Identifiable, Sendable {
    public var id: String
    public var name: String
    var data: Data
    public var usedAt: Date
}

/// A device that shows things on displays: the displays it knows, those on its network, and the one it is talking to.
@MainActor @Observable
public final class SenderModel {
    /// The displays to choose from, the last one used first.
    public private(set) var known: [KnownDisplay] = []
    public private(set) var nearby: [DiscoveredReceiver] = []
    /// The display we are talking to, or have just been talking to.
    public private(set) var display: DisplayLink?
    /// Whether a display is being looked for.
    public private(set) var isFinding = false
    /// What went wrong with the last display that was looked for.
    public var failure: ShareFailure?
    /// Where typed codes are looked up.
    public var site: String { didSet { drawer.set(site, "site") } }
    /// The site as a display shows it.
    public var siteName: String { site.replacing(/^https?:\/\//, with: "") }

    private let device: DeviceProfile
    private let vault: any Vault
    private let drawer: Drawer
    private let makeWire: () -> any Wire
    private let http = URLSessionWire()
    private let identity: Data
    /// Guests are kept only for as long as the app runs.
    private var guests: [String: KnownDisplay] = [:]
    private var turn = 0

    public init(profile: DeviceProfile, vault: any Vault, drawer: Drawer, wire: @escaping () -> any Wire) {
        device = profile
        self.vault = vault
        self.drawer = drawer
        makeWire = wire
        site = drawer.get(String.self, "site") ?? DisplaySettings.usualSite
        identity = vault.identity(newIdentity)
        chosenName = vault.read("name").map { String(decoding: $0, as: UTF8.self) } ?? ""
        refresh()
    }

    /// Reads again what another part of the app may have changed: extensions have the same vault.
    public func refresh() {
        let kept = vault.read("displays").flatMap { try? JSONDecoder().decode([KnownDisplay].self, from: $0) } ?? []
        if kept != known { known = kept }
    }

    /// What displays call this device: what its owner has chosen, or else its own name.
    public var name: String { chosenName.isEmpty ? device.name : chosenName }
    public private(set) var chosenName = ""
    public func rename(_ name: String) {
        chosenName = String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(60))
        vault.write(chosenName.isEmpty ? nil : Data(chosenName.utf8), "name")
        display?.rename(self.name)
    }
    private var profile: DeviceProfile { DeviceProfile(name: name, kind: device.kind, app: device.app, capabilities: device.capabilities) }

    /// What discovery has found on this network.
    public func found(_ receivers: [DiscoveredReceiver]) {
        nearby = receivers.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        if let display, let here = receivers.first(where: { $0.receiver == display.id }) {
            display.hurry(addresses: here.addresses)
        }
    }

    // MARK: Finding a display

    /// Opens what a QR code holds.
    public func open(link: String) async {
        await find { [self] in
            guard let read = try? readLink(link: link.trimmingCharacters(in: .whitespacesAndNewlines)) else {
                throw ShareFailure(.badLink)
            }
            if let known = saved(read.receiver) {
                // The display may have forgotten us. Its code has just been read, so that is the other way in.
                do { return try await reach(known) } catch let failure as ShareFailure where failure.reason == .forgotten {
                    forget(known.id, tellsDisplay: false)
                }
            }
            return try await reach(.link(link: link), read.receiver, nil)
        }
    }

    /// Finds the display whose code this is, on this network or through the site.
    public func open(code: String) async {
        await find { [self] in
            guard let read = try? readCode(code: code) else { throw ShareFailure(.badCode) }
            var receivers = nearby.filter { $0.publicHalf == read.publicHalf && $0.compatible }
            let relay = (try? readRelayAddress(text: site))?.address
            if receivers.isEmpty {
                let id = try await lookUp(code)
                return try await reach(.code(code: code, receiver: id, relay: relay, addresses: addresses(id)), id, nil)
            }
            // Two displays without a site can have made up the same half. Only a person can say which one it is.
            if receivers.count > 1 { throw ShareFailure(.badCode, detail: "two displays here have this code") }
            let found = receivers.removeFirst()
            return try await reach(
                .code(code: code, receiver: found.receiver, relay: found.relay ?? relay, addresses: found.addresses),
                found.receiver, found.name
            )
        }
    }

    public func open(_ known: KnownDisplay) async {
        await find { [self] in try await reach(known) }
    }

    public func leave() {
        turn += 1
        display?.leave()
        display = nil
        isFinding = false
        failure = nil
    }

    /// Leaves the display that is in use for the extension that sends the screen: that is a process of its own, and goes its
    /// own way there.
    @discardableResult
    public func lend() -> Bool {
        guard let id = display?.id, let entry = saved(id), let data = try? JSONEncoder().encode(Loan(display: entry, addresses: addresses(id)))
        else { return false }
        vault.write(data, "lent")
        return true
    }

    private struct Loan: Codable { var display: KnownDisplay, addresses: [String] }

    /// The other end of `lend`.
    public func openLent() async {
        guard let loan = vault.read("lent").flatMap({ try? JSONDecoder().decode(Loan.self, from: $0) }) else {
            failure = ShareFailure(.forgotten)
            return
        }
        let entry = loan.display
        // Kept for as long as this runs, as a guest's is.
        guests[entry.id] = entry
        await find { [self] in
            try await reach(.paired(pairing: entry.data, addresses: loan.addresses), entry.id, entry.name)
        }
    }

    /// Whether somebody who is nearby has to type a code first.
    public func isKnown(_ receiver: DiscoveredReceiver) -> Bool { saved(receiver.receiver) != nil }

    public func open(_ receiver: DiscoveredReceiver) async {
        if let known = saved(receiver.receiver) { await open(known) }
    }

    public func forget(_ display: KnownDisplay) { forget(display.id, tellsDisplay: true) }

    /// How many characters the codes of the site have, if it says so. A code of that length is complete.
    public func codeLength() async -> Int? {
        guard let request = try? relayInfoRequest(relay: site), let answer = await http.answer(to: request) else { return nil }
        return readRelayInfo(response: answer)?.codeLength.map(Int.init)
    }

    private func find(_ work: @escaping @MainActor () async throws -> DisplayLink) async {
        turn += 1
        let mine = turn
        display?.leave()
        display = nil
        failure = nil
        isFinding = true
        do {
            let link = try await work()
            guard mine == turn else { return link.leave() }
            display = link
        } catch {
            guard mine == turn else { return }
            failure = .from(error)
        }
        isFinding = false
    }

    private func reach(_ known: KnownDisplay) async throws -> DisplayLink {
        let link = try await reach(.paired(pairing: known.data, addresses: addresses(known.id)), known.id, known.name)
        if let at = self.known.firstIndex(where: { $0.id == known.id }) {
            self.known[at].usedAt = Date()
            store()
        }
        return link
    }

    private func reach(_ target: LinkTarget, _ receiver: String, _ name: String?) async throws -> DisplayLink {
        let link: DisplayLink
        do {
            link = try DisplayLink(
                identity: identity, profile: profile, target: target, receiver: receiver, name: name, wire: makeWire()
            )
        } catch {
            throw ShareFailure(.unexpected, detail: "\(error)")
        }
        link.saved = { [weak self] pairing in self?.save(pairing) }
        link.forgotten = { [weak self] receiver in self?.forget(receiver, tellsDisplay: false) }
        try await link.reach(holds: false)
        return link
    }

    private func addresses(_ receiver: String) -> [String] {
        nearby.first { $0.receiver == receiver }?.addresses ?? []
    }

    private func lookUp(_ code: String) async throws -> String {
        guard let request = try? codeLookup(code: code, relay: site) else { throw ShareFailure(.badCode) }
        do {
            return try readCodeLookup(response: await http.answer(to: request))
        } catch LookupError.NoSuchCode {
            throw ShareFailure(.codeUnknown, site: site)
        } catch LookupError.RateLimited(let retryAfter) {
            throw ShareFailure(.siteBusy, retryAfter: retryAfter, site: site)
        } catch {
            throw ShareFailure(.noConnection, site: site)
        }
    }

    // MARK: What is remembered

    private func saved(_ id: String) -> KnownDisplay? { guests[id] ?? known.first { $0.id == id } }

    private func save(_ pairing: StoredPairing) {
        let entry = KnownDisplay(id: pairing.receiver, name: pairing.name, data: pairing.data, usedAt: Date())
        if pairing.guest {
            guests[entry.id] = entry
        } else {
            guests[entry.id] = nil
            known.removeAll { $0.id == entry.id }
            known.insert(entry, at: 0)
            store()
        }
    }

    private func forget(_ id: String, tellsDisplay: Bool) {
        guard let entry = saved(id) else { return }
        guests[id] = nil
        known.removeAll { $0.id == id }
        store()
        guard tellsDisplay else { return }
        Task {
            // It may be off. Then it keeps an entry that nobody has the keys for.
            guard let link = try? DisplayLink(
                identity: identity, profile: profile, target: .paired(pairing: entry.data, addresses: addresses(id)),
                receiver: id, name: entry.name, wire: makeWire()
            ), (try? await link.reach(holds: false)) != nil else { return }
            link.forget()
        }
    }

    private func store() {
        known.sort { $0.usedAt > $1.usedAt }
        vault.write(try? JSONEncoder().encode(known), "displays")
    }
}
