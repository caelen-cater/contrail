import ContrailCore
import ContrailKit
#if canImport(ContrailMedia)
import ContrailMedia
#endif
import ContrailSky
import Foundation

/// ContrailKit without a screen, for tests on a machine without Apple's frameworks:
///
///     contrail-probe receiver http://localhost:8080
///     contrail-probe sender
///     contrail-probe extension                     what sends the screen of an iPhone, on a Mac, for scripts/memory.ts
///     contrail-probe sky <file> <moon.rgba> [hour=18.5] [code=2] ...      for scripts/sky-preview
///
/// The first three read commands from standard input and write one answer a line, see `Puppet`.
@main
struct Probe {
    @MainActor
    static func main() async {
        #if DEBUG
        let words = CommandLine.arguments
        if words.count > 3, words[1] == "sky" { return sky(words) }
        let vault = MemoryVault(), drawer = Drawer(nil)
        let puppet: Puppet
        if words.dropFirst().first == "receiver" {
            let profile = DeviceProfile(name: "Probe", kind: .tv, app: "contrail-probe/1", capabilities: Capabilities(
                modes: [.url, .mirror, .file], video: [VideoCapability(codec: "h264", width: 1920, height: 1080, fps: 60)],
                audio: ["opus"], mime: ["video/mp4"], screen: ScreenSize(width: 1920, height: 1080), volume: true
            ))
            let display = DisplayModel(profile: profile, player: PretendPlayer(), vault: vault, drawer: drawer, wire: makeWire)
            display.change { $0.site = words.dropFirst(2).first ?? "" }
            display.start()
            puppet = Puppet(display: display)
            // There is no screen, so it has always finished moving.
            Task {
                while true {
                    display.shows(display.phase.wants)
                    try? await Task.sleep(for: .milliseconds(20))
                }
            }
        } else {
            let profile = DeviceProfile(
                name: "Probe", kind: .laptop, app: "contrail-probe/1", capabilities: Capabilities(modes: [.url, .mirror, .file])
            )
            let sender = SenderModel(profile: profile, vault: vault, drawer: drawer, wire: makeWire)
            puppet = Puppet(sender: sender)
            puppet.more["mirror"] = { _ in
                guard let link = sender.display else { return }
                try await link.mirror { _, _ in PretendPeer() }
            }
            #if canImport(ContrailMedia)
            if words.dropFirst().first == "extension" {
                let screen = PretendScreen()
                // `pictures` makes them, `pictures go` sends them, and `pictures silent` without a sound.
                puppet.more["pictures"] = { how in screen.start(sends: !how.isEmpty, hasSound: how != "silent") }
                puppet.more["mirror"] = { _ in
                    let feed = screen.feed
                    try await sender.display?.mirror { try MirrorPeer(feed, servers: $0, capabilities: $1) }
                }
            }
            #endif
        }
        let lines = AsyncStream<String> { lines in
            Thread.detachNewThread {
                while let line = readLine() { lines.yield(line) }
                lines.finish()
            }
        }
        for await line in lines {
            // Commands may take as long as a person, so the next one does not wait.
            Task {
                let answer = await puppet.obey(line)
                FileHandle.standardOutput.write(Data((answer + "\n").utf8))
            }
        }
        #endif
    }

    #if DEBUG
    static func sky(_ words: [String]) {
        let given = Dictionary(uniqueKeysWithValues: words.dropFirst(4).map { word in
            let parts = word.split(separator: "=", maxSplits: 1).map(String.init)
            return (parts[0], parts.count > 1 ? parts[1] : "")
        })
        let numbers = given.mapValues(Double.init), place = given["place"]?.split(separator: ",").compactMap { Double($0) } ?? [41.88, -87.63]
        let size = given["size"]?.split(separator: "x").compactMap { Int($0) } ?? [960, 540]
        var world = SkyWorld(now: numbers["now"]?.map(Date.init(timeIntervalSince1970:)) ?? Date(), place: .init(lat: place[0], lon: place[1]))
        world.hour = numbers["hour"] ?? nil
        if let code = numbers["code"] ?? nil {
            world.weather = .init(code: Int(code), cloud: numbers["cloud"] ?? nil, windSpeed: numbers["wind"] ?? 14, windFrom: numbers["from"] ?? 240)
        }
        do {
            try SkyPreview.write(
                world, t: numbers["t"] ?? nil, width: size[0], height: size[1], moon: Data(contentsOf: URL(filePath: words[3])), to: URL(filePath: words[2])
            )
        } catch { print("could not be written: \(error)") }
    }
    #endif

    @MainActor
    static func makeWire() -> any Wire {
        #if os(Linux)
        PlainWire()
        #else
        URLSessionWire()
        #endif
    }
}

/// Plays nothing, and says that it does.
@MainActor
final class PretendPlayer: CastPlayer {
    var heard: ((PlayerEvent) -> Void)?
    private var base: Int64 = 0, since = Date(), isPlaying = false, isLoaded = false
    private var beat: Task<Void, Never>?

    private var position: Int64 { isPlaying ? base + Int64(Date().timeIntervalSince(since) * 1_000) : base }

    private func go(_ isPlaying: Bool, from position: Int64) {
        (base, since, self.isPlaying) = (position, Date(), isPlaying)
        heard?(.progress(Progress(position: position, duration: 600_000, canSeek: true)))
        heard?(isPlaying ? .playing : .paused)
    }

    func begin() { stop() }
    func load(_ request: LoadRequest) {
        beat?.cancel()
        beat = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(300))
            guard !Task.isCancelled, let self else { return }
            isLoaded = true
            heard?(.firstPicture)
            go(!request.paused, from: request.startAt)
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(1))
                if Task.isCancelled { return }
                heard?(.progress(Progress(position: position, duration: 600_000, canSeek: true)))
            }
        }
    }
    func play() { if isLoaded { go(true, from: position) } }
    func pause() { if isLoaded { go(false, from: position) } }
    func seek(to position: Int64) { if isLoaded { go(isPlaying, from: position) } }
    func setVolume(_ volume: VolumeLevel) {}
    func offer(_ offer: RtcDescription, servers: [IceServer]) { heard?(.refused(generation: offer.generation, detail: "a probe has no video")) }
    func add(_ candidate: RtcCandidate) {}
    func stop() {
        beat?.cancel()
        (isLoaded, isPlaying) = (false, false)
    }
    func forget() {}
}

/// Offers what a real connection would, and then waits for ever.
@MainActor
final class PretendPeer: Peer {
    var changed: ((PeerState) -> Void)?
    var found: ((String, String?, Int32?) -> Void)?
    func offer() async throws -> String {
        ["v=0", "o=- 1 1 IN IP4 127.0.0.1", "s=-", "t=0 0", "a=group:BUNDLE 0", "m=video 9 UDP/TLS/RTP/SAVPF 96", "c=IN IP4 0.0.0.0",
         "a=mid:0", "a=sendonly", "a=rtcp-mux", "a=rtpmap:96 H264/90000",
         "a=fmtp:96 level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f", ""].joined(separator: "\r\n")
    }
    func accept(answer: String) async throws {}
    func add(candidate: String, mid: String?, mline: Int32?) {}
    func usesServer() async -> Bool { false }
    func hold(_ isHeld: Bool) {}
    func close() {}
}
