import AVFoundation
import ContrailCore
import ContrailKit

/// One film, stream or piece of music, and what there is to say about it.
@MainActor
final class Film {
    let player: AVPlayer
    private let item: AVPlayerItem
    private let asset: AVURLAsset
    private let request: LoadRequest
    private let told: (PlayerEvent) -> Void
    /// The asset holds it weakly.
    private let loader: ChannelLoader?
    private var watches: [NSKeyValueObservation] = []
    private var notes: [any NSObjectProtocol] = []
    private var beat: Any?
    private var isMeantToPlay: Bool
    private var isReady = false, isOver = false, hasPicture = false
    private var work: Task<Void, Never>?

    init(
        _ asset: AVURLAsset, loader: ChannelLoader?, request: LoadRequest, volume: VolumeLevel,
        told: @escaping (PlayerEvent) -> Void
    ) {
        self.asset = asset
        self.loader = loader
        self.request = request
        self.told = told
        isMeantToPlay = !request.paused
        item = AVPlayerItem(asset: asset)
        player = AVPlayer(playerItem: item)
        // The film is meant for this display, and not for one that this display would find.
        player.allowsExternalPlayback = false
        player.actionAtItemEnd = .pause
        #if os(macOS)
        player.preventsDisplaySleepDuringVideoPlayback = true
        #endif
        set(volume)
    }

    func start() {
        watch(item.observe(\.status) { [weak self] _, _ in Self.main { self?.looked() } })
        watch(item.observe(\.loadedTimeRanges) { [weak self] _, _ in Self.main { self?.tell(.data) } })
        watch(player.observe(\.timeControlStatus) { [weak self] _, _ in Self.main { self?.report() } })
        note(AVPlayerItem.didPlayToEndTimeNotification) { film, _ in
            guard !film.isOver else { return }
            film.isOver = true
            film.progress()
            film.told(.ended)
        }
        note(AVPlayerItem.failedToPlayToEndTimeNotification) { film, error in film.fail(error) }
        beat = player.addPeriodicTimeObserver(forInterval: CMTime(value: 1, timescale: 1), queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.progress() }
        }
    }

    private nonisolated static func main(_ work: @escaping @MainActor () -> Void) {
        DispatchQueue.main.async { MainActor.assumeIsolated(work) }
    }

    private func watch(_ observation: NSKeyValueObservation) { watches.append(observation) }

    private func note(_ name: Notification.Name, _ act: @escaping @MainActor (Film, (any Error)?) -> Void) {
        notes.append(NotificationCenter.default.addObserver(forName: name, object: item, queue: .main) { [weak self] note in
            let error = note.userInfo?[AVPlayerItemFailedToPlayToEndTimeErrorKey] as? any Error
            MainActor.assumeIsolated { if let self { act(self, error) } }
        })
    }

    private func tell(_ event: PlayerEvent) { if !isOver { told(event) } }

    private func looked() {
        switch item.status {
        case .readyToPlay where !isReady:
            isReady = true
            work = Task { [weak self] in await self?.begin() }
        case .failed: fail(item.error)
        default: break
        }
    }

    private func begin() async {
        if (try? await asset.load(.hasProtectedContent)) == true { return tell(.failed(.protected, "the film is protected")) }
        if request.startAt > 0 { await item.seek(to: Self.time(request.startAt), toleranceBefore: .zero, toleranceAfter: .positiveInfinity) }
        guard !Task.isCancelled, !isOver else { return }
        progress()
        if isMeantToPlay { player.play() } else { report() }
        // Music has nothing to look at. A stream says so only once it has played for a moment.
        let isStream = (try? await asset.loadTracks(withMediaType: .audio))?.isEmpty != false
        if !isStream, (try? await asset.loadTracks(withMediaType: .video))?.isEmpty == true { return nothingToSee() }
        for _ in 0..<40 where !Task.isCancelled && !hasPicture {
            try? await Task.sleep(for: .milliseconds(100))
        }
        if !Task.isCancelled, !hasPicture, item.presentationSize == .zero { nothingToSee() }
    }

    private func nothingToSee() { if !hasPicture { tell(.noPicture) } }

    func isVisible() {
        guard !hasPicture else { return }
        hasPicture = true
        tell(.firstPicture)
    }

    private func report() {
        guard isReady, !isOver else { return }
        progress()
        switch player.timeControlStatus {
        case .playing: tell(.playing)
        case .waitingToPlayAtSpecifiedRate: tell(.buffering)
        case .paused: if !isMeantToPlay { tell(.paused) }
        @unknown default: break
        }
    }

    private func progress() {
        guard isReady, !isOver else { return }
        let length = item.duration, isLive = length.isIndefinite
        let canSeek = !isLive && !item.seekableTimeRanges.isEmpty
        told(.progress(Progress(
            position: isLive ? 0 : Self.milliseconds(player.currentTime()), duration: isLive || !length.isNumeric ? nil : Self.milliseconds(length),
            isLive: isLive, canSeek: canSeek
        )))
    }

    func play() {
        isMeantToPlay = true
        if isReady { player.play() }
    }

    func pause() {
        isMeantToPlay = false
        player.pause()
        report()
    }

    func seek(to position: Int64) {
        player.seek(to: Self.time(position), toleranceBefore: CMTime(value: 1, timescale: 4), toleranceAfter: CMTime(value: 1, timescale: 4)) {
            [weak self] _ in Self.main { self?.progress() }
        }
    }

    func set(_ volume: VolumeLevel) {
        player.volume = Float(volume.level) / 100
        player.isMuted = volume.muted
    }

    private func fail(_ error: (any Error)?) {
        guard !isOver else { return }
        let (kind, detail) = Self.explain(error)
        told(.failed(kind, detail))
        isOver = true
    }

    func stop() {
        isOver = true
        work?.cancel()
        watches = []
        notes.forEach(NotificationCenter.default.removeObserver)
        notes = []
        if let beat { player.removeTimeObserver(beat) }
        beat = nil
        player.pause()
        player.replaceCurrentItem(with: nil)
    }

    /// The reason may lie some way down.
    static func explain(_ error: (any Error)?) -> (PlayerFailure, String) {
        var next = error as NSError?, detail: [String] = [], kind = PlayerFailure.load
        while let error = next, detail.count < 6 {
            detail.append("\(error.domain) \(error.code)")
            if error.domain == AVFoundationErrorDomain {
                switch AVError.Code(rawValue: error.code) {
                case .fileFormatNotRecognized, .decoderNotFound, .decodeFailed, .fileFailedToParse, .undecodableMediaData, .incompatibleAsset:
                    kind = .format
                case .contentIsProtected, .contentIsNotAuthorized, .applicationIsNotAuthorized: kind = .protected
                default: break
                }
            }
            next = error.userInfo[NSUnderlyingErrorKey] as? NSError
        }
        return (kind, detail.joined(separator: ", "))
    }

    static func time(_ milliseconds: Int64) -> CMTime { CMTime(value: milliseconds, timescale: 1_000) }
    static func milliseconds(_ time: CMTime) -> Int64 { time.isNumeric ? max(0, Int64(CMTimeGetSeconds(time) * 1_000)) : 0 }
}
