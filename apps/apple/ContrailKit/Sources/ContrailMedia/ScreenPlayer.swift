import AVFoundation
import ContrailCore
import ContrailKit
import ImageIO
@preconcurrency import LiveKitWebRTC
import Observation
import UniformTypeIdentifiers

/// Plays what is cast to this device. `PlayerSurface` puts its pictures on the screen.
@MainActor @Observable
public final class ScreenPlayer: CastPlayer {
    public enum Surface {
        case nothing
        case film(AVPlayer)
        case picture(CGImage)
        case mirror(LKRTCVideoTrack)
    }

    public private(set) var surface = Surface.nothing
    /// The size of the pictures of a mirror, in pixels.
    public private(set) var mirrorSize: CGSize?
    @ObservationIgnored public var heard: ((PlayerEvent) -> Void)?

    private var volume = VolumeLevel(level: 100, muted: false)
    @ObservationIgnored private var film: Film?
    @ObservationIgnored private var peer: IncomingPeer?
    @ObservationIgnored private var files: FileDrawer?
    @ObservationIgnored private var waiting: [RtcCandidate] = []
    @ObservationIgnored private var work: Task<Void, Never>?
    /// Goes up with every cast, so that late news about an old one is not taken for news about this one.
    @ObservationIgnored private var run = 0

    /// The largest picture that is worth keeping, in pixels along its longer side.
    private let largest: CGFloat

    public init(largest: CGFloat = 3840) { self.largest = largest }

    public func begin() {
        stop()
        #if !os(macOS)
        // A film is meant to be heard, whatever the switch at the side of an iPad says.
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .moviePlayback)
        #endif
        files = FileDrawer()
        files?.heard = { [weak self] in Task { @MainActor in self?.heard?(.data) } }
    }

    // MARK: Films and pictures

    public func load(_ request: LoadRequest) {
        work?.cancel()
        film?.stop()
        film = nil
        heard?(.loading)
        if request.isPicture { return show(request) }
        let asset: AVURLAsset
        var loader: ChannelLoader?
        switch request.source {
        case .url(let address):
            guard let url = URL(string: address) else { return fail(.load, "not an address") }
            var options: [String: Any] = [AVURLAssetAllowsCellularAccessKey: true]
            // Servers often say application/octet-stream, or nothing. The sender may know better.
            if let mime = request.mime, AVURLAsset.isPlayableExtendedMIMEType(mime) { options[AVURLAssetOverrideMIMETypeKey] = mime }
            asset = AVURLAsset(url: url, options: options)
        case .file(let id, let name, let size):
            guard let files else { return fail(.load, "there is no connection to read from") }
            loader = ChannelLoader(files, file: id, name: name, size: size, mime: request.mime)
            asset = AVURLAsset(url: URL(string: "contrail-file://\(run)/\(id)")!)
            asset.resourceLoader.setDelegate(loader, queue: loader!.queue)
        }
        let film = Film(asset, loader: loader, request: request, volume: volume) { [weak self, run] event in
            guard let self, run == self.run else { return }
            heard?(event)
        }
        self.film = film
        surface = .film(film.player)
        film.start()
    }

    /// The film on the screen has its first picture.
    func filmIsVisible(_ player: AVPlayer) {
        if film?.player === player { film?.isVisible() }
    }

    private func show(_ request: LoadRequest) {
        let run = run, largest = largest, files = files
        work = Task { [weak self] in
            do {
                let data: Data
                switch request.source {
                case .url(let address):
                    guard let url = URL(string: address) else { throw URLError(.badURL) }
                    let (body, response) = try await URLSession(configuration: .ephemeral).data(from: url)
                    guard (response as? HTTPURLResponse).map({ 200..<300 ~= $0.statusCode }) != false else { throw URLError(.badServerResponse) }
                    data = body
                case .file(let id, _, let size):
                    guard let files else { throw URLError(.networkConnectionLost) }
                    data = try await files.whole(id, size)
                }
                let picture = await Task.detached { () -> CGImage? in
                    guard let source = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
                    // Decoded here and now, turned the right way up, and no larger than a display.
                    return CGImageSourceCreateThumbnailAtIndex(source, 0, [
                        kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
                        kCGImageSourceShouldCacheImmediately: true, kCGImageSourceThumbnailMaxPixelSize: largest,
                    ] as CFDictionary)
                }.value
                guard let self, run == self.run, !Task.isCancelled else { return }
                guard let picture else { return fail(.format, "not a picture") }
                surface = .picture(picture)
                heard?(.firstPicture)
                heard?(.playing)
            } catch {
                guard let self, run == self.run, !Task.isCancelled else { return }
                fail(.load, error.localizedDescription)
            }
        }
    }

    private func fail(_ kind: PlayerFailure, _ detail: String) { heard?(.failed(kind, detail)) }

    public func play() { film?.play() }
    public func pause() {
        film?.pause()
        // A mirror that is over keeps its last picture until the black is there. Its sound does not wait.
        peer?.sound?.isEnabled = false
    }
    public func seek(to position: Int64) { film?.seek(to: position) }

    /// What has come in of a mirror's sound, for a test.
    public func soundCounts() async -> [String: Double] { await peer?.soundCounts() ?? [:] }

    public func setVolume(_ volume: VolumeLevel) {
        self.volume = volume
        film?.set(volume)
        peer?.volume = volume.muted ? 0 : Double(volume.level) / 100
    }

    // MARK: Mirrors

    public func offer(_ offer: RtcDescription, servers: [IceServer]) {
        guard let files else { return }
        let run = run, old = peer
        do {
            // Another connection for every offer: it recovers more reliably than an old one that is mended.
            let peer = try IncomingPeer(generation: offer.generation, servers: servers, files: files)
            self.peer = peer
            peer.volume = volume.muted ? 0 : Double(volume.level) / 100
            peer.changed = { [weak self, weak peer] state in
                guard let self, let peer, peer === self.peer else { return }
                switch state {
                case .connected: heard?(.connected(true))
                case .disconnected, .failed: heard?(.connected(false))
                case .connecting: break
                }
            }
            peer.found = { [weak self] in
                self?.heard?(.candidate(generation: offer.generation, candidate: $0, mid: $1, mline: $2))
            }
            peer.resized = { [weak self, weak peer] size in
                if let self, let peer, peer === self.peer { mirrorSize = size }
            }
            peer.seen = { [weak self, weak peer] track in
                guard let self, let peer, peer === self.peer else { return }
                surface = .mirror(track)
                heard?(.firstPicture)
                heard?(.playing)
                old?.close()
            }
            for candidate in waiting where candidate.generation == offer.generation { peer.add(candidate) }
            waiting = waiting.filter { $0.generation > offer.generation }
            Task { [weak self] in
                do {
                    let sdp = try await peer.answer(offer.sdp)
                    guard let self, run == self.run, peer === self.peer else { return }
                    heard?(.answer(generation: offer.generation, sdp: sdp))
                } catch {
                    guard let self, run == self.run, peer === self.peer else { return }
                    heard?(.refused(generation: offer.generation, detail: error.localizedDescription))
                }
            }
        } catch {
            heard?(.refused(generation: offer.generation, detail: error.localizedDescription))
        }
    }

    public func add(_ candidate: RtcCandidate) {
        if let peer, peer.generation == candidate.generation { peer.add(candidate) } else { waiting.append(candidate) }
    }

    // MARK: The end

    public func stop() {
        run += 1
        work?.cancel()
        work = nil
        film?.stop()
        film = nil
        peer?.close()
        peer = nil
        files?.close()
        files = nil
        waiting = []
    }

    public func forget() { if film == nil, peer == nil { surface = .nothing } }
}

extension FileDrawer {
    /// A whole file, for a picture.
    func whole(_ file: Int64, _ size: Int64) async throws -> Data {
        guard size <= 1 << 28 else { throw Problem.unreadable }
        let all = Box(), step = Int64(fileReadLimit())
        for offset in stride(from: Int64(0), to: size, by: Int64.Stride(step)) {
            try Task.checkCancellation()
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, any Error>) in
                _ = read(file: file, offset: offset, length: min(step, size - offset)) { all.data.append($0) } done: { error in
                    if let error { continuation.resume(throwing: error) } else { continuation.resume() }
                }
            }
        }
        return all.data
    }

    /// Filled on the drawer's queue only, one part after another.
    private final class Box: @unchecked Sendable { var data = Data() }
}

/// Lets AVFoundation read a file of the other device as if it were on a server.
final class ChannelLoader: NSObject, AVAssetResourceLoaderDelegate, @unchecked Sendable {
    let queue = DispatchQueue(label: "sh.contrail.loader")
    private let files: FileDrawer
    private let file: Int64, size: Int64, type: String
    private var reading: [ObjectIdentifier: Int64] = [:]

    init(_ files: FileDrawer, file: Int64, name: String, size: Int64, mime: String?) {
        self.files = files
        self.file = file
        self.size = size
        let byName = UTType(filenameExtension: (name as NSString).pathExtension)
        type = (mime.flatMap { UTType(mimeType: $0) } ?? byName ?? .mpeg4Movie).identifier
    }

    func resourceLoader(_: AVAssetResourceLoader, shouldWaitForLoadingOfRequestedResource request: AVAssetResourceLoadingRequest) -> Bool {
        if let information = request.contentInformationRequest {
            information.contentType = type
            information.contentLength = size
            information.isByteRangeAccessSupported = true
        }
        guard let wanted = request.dataRequest else {
            request.finishLoading()
            return true
        }
        let end = wanted.requestsAllDataToEndOfResource ? size : min(size, wanted.requestedOffset + Int64(wanted.requestedLength))
        read(request, wanted, from: wanted.requestedOffset, to: end)
        return true
    }

    private func read(_ request: AVAssetResourceLoadingRequest, _ wanted: AVAssetResourceLoadingDataRequest, from: Int64, to: Int64) {
        guard from < to, !request.isCancelled else {
            reading[ObjectIdentifier(request)] = nil
            if !request.isCancelled { request.finishLoading() }
            return
        }
        // Small steps at the start of a jump, or a seek would wait for four megabytes that nobody needs.
        let length = min(to - from, 1 << 20)
        reading[ObjectIdentifier(request)] = files.read(file: file, offset: from, length: length) { [queue] data in
            queue.async { if !request.isCancelled { wanted.respond(with: data) } }
        } done: { [self] error in
            queue.async { [self] in
                if let error {
                    reading[ObjectIdentifier(request)] = nil
                    if !request.isCancelled { request.finishLoading(with: error) }
                } else {
                    read(request, wanted, from: from + length, to: to)
                }
            }
        }
    }

    func resourceLoader(_: AVAssetResourceLoader, didCancel request: AVAssetResourceLoadingRequest) {
        if let id = reading.removeValue(forKey: ObjectIdentifier(request)) { files.cancel(id) }
    }
}

extension ScreenPlayer {
    /// What AVFoundation and ImageIO play on every Apple device.
    public static let types = [
        "video/mp4", "video/quicktime", "application/vnd.apple.mpegurl", "application/x-mpegurl", "audio/mpegurl", "audio/mp4",
        "audio/aac", "audio/mpeg", "audio/wav", "audio/x-wav", "audio/flac", "image/jpeg", "image/png", "image/gif", "image/webp",
        "image/heic", "image/bmp",
    ]
}
