import ContrailCore
import Foundation
import Observation

/// A display that this device has shared to before.
public struct KnownDisplay: Codable, Equatable, Identifiable, Sendable {
    public var id: String
    public var name: String
    var data: Data
    public var usedAt: Date
    /// It has no site, so it can only be reached on its own network.
    var isOnlyNearby: Bool?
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
    /// The displays that have the code which was typed, when there is more than one.
    public private(set) var several: [SendView.Choice] = []
    /// What went wrong with the last display that was looked for.
    public var failure: ShareFailure?
    /// The person, or whoever manages the device, does not let the app use the network that it is on.
    public var isNetworkBlocked = false
    /// Where typed codes are looked up.
    public var site: String { didSet { drawer.set(site, "site") } }
    /// The site as a display shows it.
    public var siteName: String { site.replacing(/^https?:\/\//, with: "") }

    private let device: DeviceProfile
    private let vault: any Vault
    private let drawer: Drawer
    private let makeWire: () -> any Wire
    private let ask: @MainActor (HttpRequest) async -> HttpResponse?
    private let identity: Data
    /// Guests are kept only for as long as the app runs.
    private var guests: [String: KnownDisplay] = [:]
    private var turn = 0
    private var hasLent = false
    private var severalCode = ""
    /// On its way to a display. It may still have to hear where that is.
    @ObservationIgnored private weak var coming: DisplayLink?

    /// - Parameter ask: makes the requests that belong to no display, such as whose code this is.
    public init(
        profile: DeviceProfile, vault: any Vault, drawer: Drawer, ask: (@MainActor (HttpRequest) async -> HttpResponse?)? = nil,
        wire: @escaping () -> any Wire
    ) {
        let http = URLSessionWire()
        self.ask = ask ?? { await http.answer(to: $0) }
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
        let display = display ?? coming, before = display.map { addresses($0.id) }
        nearby = receivers.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        if let display, case let now = addresses(display.id), !now.isEmpty, now != before { display.hurry(addresses: now) }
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
            return try await reach(.link(link: link), read.receiver, nil, isOnlyNearby: read.relay == nil)
        }
    }

    /// Finds the display whose code this is, on this network and through the site.
    public func open(code: String) async {
        await find { [self] in
            guard let read = try? readCode(code: code) else { throw ShareFailure(.badCode) }
            @MainActor func here() -> [String] { nearby.filter { $0.publicHalf == read.publicHalf && $0.compatible }.map(\.receiver) }
            var found: [String] = [], unknown: ShareFailure?
            do { found = [try await lookUp(code, isHere: !here().isEmpty)] } catch { unknown = .from(error) }
            found = here() + found.filter { !here().contains($0) }
            // When a display on this network has it, the site need not know it.
            guard let first = found.first else { throw unknown ?? ShareFailure(.codeUnknown, site: site) }
            if found.count > 1 { throw Several(code: code, displays: found) }
            return try await reach(code, first)
        }
    }

    /// Displays without a site make up their codes themselves, so two can have the same first half. A code is good for one try,
    /// and only a person can say which display it was read from.
    private struct Several: Error { var code: String, displays: [String] }

    /// The person has said which of `several` it is.
    public func open(oneOf id: String) async {
        let code = severalCode
        await find { [self] in try await reach(code, id) }
    }

    private func reach(_ code: String, _ id: String) async throws -> DisplayLink {
        let here = nearby.first { $0.receiver == id }
        // One that is here says which site it has, if it has any.
        let relay = here == nil || here?.addresses.isEmpty == true ? (try? readRelayAddress(text: site))?.address : here?.relay
        return try await reach(.code(code: code, receiver: id, relay: relay, addresses: addresses(id)), id, here?.name, isOnlyNearby: relay == nil)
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
        several = []
    }

    /// A display for the extension that sends the screen. It has the keys of a guest too, who may hold them only while the
    /// display lets them in, so it is short-lived and good for one start.
    private struct Loan: Codable {
        var display: KnownDisplay, addresses: [String]
        /// The cast that the person has agreed to replace, by pressing the button while it was on.
        var replaces: String?
        var isNetworkBlocked: Bool
        var at = Date()
    }
    /// Long enough to read the system's question and to answer it.
    static let loanLasts: TimeInterval = 120

    /// Leaves the display that is in use for the extension that sends the screen: that is a process of its own, and goes its
    /// own way there.
    @discardableResult
    public func lend() -> Bool {
        guard let display, let entry = saved(display.id), let data = try? JSONEncoder().encode(
            Loan(display: entry, addresses: addresses(entry.id), replaces: display.session?.sid, isNetworkBlocked: isNetworkBlocked)
        ) else { return false }
        vault.write(data, "lent")
        hasLent = true
        return true
    }

    /// Takes back what nobody has used.
    public func takeBack() {
        hasLent = false
        vault.write(nil, "lent")
    }

    /// The other end of `lend`. The system can start the extension without the app, and then there is no loan, or an old one.
    /// - Returns: the cast that the person has agreed to replace.
    @discardableResult
    public func openLent() async -> String? {
        let loan = vault.read("lent").flatMap { try? JSONDecoder().decode(Loan.self, from: $0) }
        takeBack()
        guard let loan, abs(loan.at.timeIntervalSinceNow) < Self.loanLasts else {
            failure = ShareFailure(.noDisplay)
            return nil
        }
        isNetworkBlocked = loan.isNetworkBlocked
        let entry = loan.display
        // Kept for as long as this runs, as a guest's is.
        guests[entry.id] = entry
        await find { [self] in
            try await reach(.paired(pairing: entry.data, addresses: loan.addresses), entry.id, entry.name, isOnlyNearby: entry.isOnlyNearby == true)
        }
        return loan.replaces
    }

    /// Whether somebody who is nearby has to type a code first.
    public func isKnown(_ receiver: DiscoveredReceiver) -> Bool { saved(receiver.receiver) != nil }

    public func open(_ receiver: DiscoveredReceiver) async {
        if let known = saved(receiver.receiver) { await open(known) }
    }

    public func forget(_ display: KnownDisplay) { forget(display.id, tellsDisplay: true) }

    /// How many characters the codes of the site have, if it says so. A code of that length is complete.
    public func codeLength() async -> Int? {
        guard let request = try? relayInfoRequest(relay: site), let answer = await ask(request) else { return nil }
        return readRelayInfo(response: answer)?.codeLength.map(Int.init)
    }

    private func find(_ work: @escaping @MainActor () async throws -> DisplayLink) async {
        turn += 1
        let mine = turn
        display?.leave()
        display = nil
        failure = nil
        several = []
        isFinding = true
        do {
            let link = try await work()
            guard mine == turn else { return link.leave() }
            display = link
        } catch {
            guard mine == turn else { return }
            if let found = error as? Several { (several, severalCode) = (found.displays.map(choice), found.code) } else { failure = .from(error) }
        }
        isFinding = false
    }

    private func reach(_ known: KnownDisplay) async throws -> DisplayLink {
        // An app that has just been opened takes a moment to find out where on the network a display is.
        if known.isOnlyNearby == true { for _ in 0..<30 where addresses(known.id).isEmpty { try? await Task.sleep(for: .milliseconds(100)) } }
        let link = try await reach(.paired(pairing: known.data, addresses: addresses(known.id)), known.id, known.name, isOnlyNearby: known.isOnlyNearby == true)
        if let at = self.known.firstIndex(where: { $0.id == known.id }) {
            self.known[at].usedAt = Date()
            store()
        }
        return link
    }

    private func reach(_ target: LinkTarget, _ receiver: String, _ name: String?, isOnlyNearby: Bool) async throws -> DisplayLink {
        let link: DisplayLink
        do {
            link = try DisplayLink(
                identity: identity, profile: profile, target: target, receiver: receiver, name: name, isOnlyNearby: isOnlyNearby, wire: makeWire()
            )
        } catch {
            throw ShareFailure(.unexpected, detail: "\(error)")
        }
        link.saved = { [weak self] pairing in self?.save(pairing) }
        link.forgotten = { [weak self] receiver in self?.forget(receiver, tellsDisplay: false) }
        link.closed = { [weak self] in if let self, hasLent { takeBack() } }
        coming = link
        defer { if coming === link { coming = nil } }
        try await link.reach(holds: false)
        return link
    }

    private func addresses(_ receiver: String) -> [String] {
        nearby.first { $0.receiver == receiver }?.addresses ?? []
    }

    /// Which display the site says that it is.
    /// - Parameter isHere: whether one on this network has the code as well, which may be because this network has no way out.
    private func lookUp(_ code: String, isHere: Bool) async throws -> String {
        guard let request = try? codeLookup(code: code, relay: site) else { throw ShareFailure(.badCode) }
        do {
            return try readCodeLookup(response: await isHere ? first(request, within: Self.patience) : ask(request))
        } catch LookupError.NoSuchCode {
            throw ShareFailure(.codeUnknown, site: site)
        } catch LookupError.RateLimited(let retryAfter) {
            throw ShareFailure(.siteBusy, retryAfter: retryAfter, site: site)
        } catch {
            throw ShareFailure(.noConnection, site: site)
        }
    }

    /// How long a display on this network waits for the site to say whether there is another.
    static let patience: Int64 = 3_000

    private func first(_ request: HttpRequest, within milliseconds: Int64) async -> HttpResponse? {
        await withCheckedContinuation { continuation in
            var isWaiting = true
            let late = Alarm()
            @MainActor func settle(_ answer: HttpResponse?) {
                guard isWaiting else { return }
                isWaiting = false
                late.cancel()
                continuation.resume(returning: answer)
            }
            late.set(after: milliseconds) { settle(nil) }
            Task { @MainActor in settle(await ask(request)) }
        }
    }

    /// What went wrong, or what is behind it: an app that may not use its network cannot tell the one from the other, and the
    /// permission is what the person can do something about.
    public func why(_ failure: ShareFailure) -> ShareFailure {
        isNetworkBlocked && [.noPath, .codeUnknown, .sameNetworkOnly].contains(failure.reason) ? ShareFailure(.networkBlocked, detail: "\(failure.reason)") : failure
    }

    #if DEBUG
    /// Displays that do not exist, for a picture.
    public func stage(several names: [String]) { several = names.map { .init(id: $0, name: $0, isKnown: false, isHere: true) } }
    #endif

    // MARK: What is remembered

    private func saved(_ id: String) -> KnownDisplay? { guests[id] ?? known.first { $0.id == id } }

    private func choice(_ id: String) -> SendView.Choice {
        let here = nearby.first { $0.receiver == id }
        // A site does not say what its displays are called.
        return .init(id: id, name: here?.name ?? saved(id)?.name ?? "Another display", isKnown: saved(id) != nil, isHere: here != nil)
    }

    private func save(_ pairing: StoredPairing) {
        let entry = KnownDisplay(id: pairing.receiver, name: pairing.name, data: pairing.data, usedAt: Date(), isOnlyNearby: pairing.relay == nil)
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
        if hasLent { takeBack() }
        guard tellsDisplay else { return }
        Task {
            // It may be off. Then it keeps an entry that nobody has the keys for.
            guard let link = try? DisplayLink(
                identity: identity, profile: profile, target: .paired(pairing: entry.data, addresses: addresses(id)),
                receiver: id, name: entry.name, isOnlyNearby: entry.isOnlyNearby == true, wire: makeWire()
            ), (try? await link.reach(holds: false)) != nil else { return }
            link.forget()
        }
    }

    private func store() {
        known.sort { $0.usedAt > $1.usedAt }
        vault.write(try? JSONEncoder().encode(known), "displays")
    }
}
