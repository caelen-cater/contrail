import AVFoundation
import CoreMedia
@preconcurrency import LiveKitWebRTC

/// The sound of a mirror. WebRTC only knows sound that comes from a microphone. This gives it an engine that is connected
/// to no device, and plays the sound of the computer into that. So nobody is asked for a microphone.
public final class MirrorSound: NSObject, LKRTCAudioDeviceModuleDelegate, @unchecked Sendable {
    static let shared = MirrorSound()

    private static let rate = 48_000.0
    /// More than this is not kept: the sound would come after the picture.
    private static let mostWaiting = AVAudioFrameCount(rate * 0.12)

    private let node = AVAudioPlayerNode()
    private let format = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 2)!
    private let lock = NSLock()
    private var isReady = false
    private var waiting: AVAudioFrameCount = 0

    /// Sound from the system's screen capture, as it comes.
    public func put(_ sample: CMSampleBuffer) {
        guard sample.isValid, let description = sample.formatDescription?.audioStreamBasicDescription,
              description.mSampleRate == Self.rate, description.mChannelsPerFrame == 2,
              let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(sample.numSamples)) else { return }
        buffer.frameLength = buffer.frameCapacity
        guard (try? sample.copyPCMData(fromRange: 0..<sample.numSamples, into: buffer.mutableAudioBufferList)) != nil else { return }
        put(buffer)
    }

    func put(_ buffer: AVAudioPCMBuffer) {
        let length = buffer.frameLength
        lock.lock()
        defer { lock.unlock() }
        guard isReady, node.engine?.isRunning == true, waiting + length <= Self.mostWaiting else { return }
        waiting += length
        node.scheduleBuffer(buffer, completionCallbackType: .dataConsumed) { [weak self] _ in
            guard let self else { return }
            // Never on the thread that schedules, or the lock would wait for itself.
            DispatchQueue.global(qos: .userInitiated).async { self.used(length) }
        }
        if !node.isPlaying { node.play() }
    }

    private func used(_ length: AVAudioFrameCount) {
        lock.lock()
        waiting -= min(waiting, length)
        lock.unlock()
    }

    private func set(ready: Bool) {
        lock.lock()
        isReady = ready
        waiting = 0
        lock.unlock()
    }

    // MARK: What WebRTC's engine asks of us, on a thread of its own

    public func audioDeviceModule(_: LKRTCAudioDeviceModule, didCreateEngine engine: AVAudioEngine) -> Int {
        engine.attach(node)
        return 0
    }

    public func audioDeviceModule(
        _: LKRTCAudioDeviceModule, engine: AVAudioEngine, configureInputFromSource _: AVAudioNode?, toDestination _: AVAudioNode,
        format _: AVAudioFormat, context _: [AnyHashable: Any]
    ) -> Int {
        // The mixer makes of two channels whatever WebRTC wants.
        engine.connect(node, to: engine.mainMixerNode, format: format)
        set(ready: true)
        return 0
    }

    public func audioDeviceModule(_: LKRTCAudioDeviceModule, didStopEngine _: AVAudioEngine, isPlayoutEnabled _: Bool, isRecordingEnabled _: Bool) -> Int {
        node.stop()
        lock.lock()
        waiting = 0
        lock.unlock()
        return 0
    }

    public func audioDeviceModule(_: LKRTCAudioDeviceModule, willReleaseEngine engine: AVAudioEngine) -> Int {
        set(ready: false)
        engine.detach(node)
        return 0
    }

    public func audioDeviceModule(_: LKRTCAudioDeviceModule, didReceiveSpeechActivityEvent _: LKRTCSpeechActivityEvent) {}
    public func audioDeviceModule(_: LKRTCAudioDeviceModule, willStartEngine _: AVAudioEngine, isPlayoutEnabled _: Bool, isRecordingEnabled _: Bool) -> Int { 0 }
    public func audioDeviceModule(_: LKRTCAudioDeviceModule, didDisableEngine _: AVAudioEngine, isPlayoutEnabled _: Bool, isRecordingEnabled _: Bool) -> Int { 0 }
    public func audioDeviceModule(
        _: LKRTCAudioDeviceModule, engine _: AVAudioEngine, configureOutputFromSource _: AVAudioNode, toDestination _: AVAudioNode?,
        format _: AVAudioFormat, context _: [AnyHashable: Any]
    ) -> Int { 0 }
    public func audioDeviceModuleDidUpdateDevices(_: LKRTCAudioDeviceModule) {}
}

#if DEBUG
extension MirrorSound {
    /// A tenth of a second of a tone, for a test that wants to know whether sound arrives.
    public func hum(from start: Int) {
        let length = AVAudioFrameCount(Self.rate / 10)
        guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: length), let channels = buffer.floatChannelData else { return }
        buffer.frameLength = length
        for i in 0..<Int(length) {
            let value = Float(sin(Double(start * Int(length) + i) * 2 * .pi * 440 / Self.rate)) * 0.2
            channels[0][i] = value
            channels[1][i] = value
        }
        put(buffer)
    }
}
#endif
