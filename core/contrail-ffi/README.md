# Contrail for Swift and Kotlin

The sender and the receiver of `contrail-core`, as a library for iOS, iPadOS, macOS, tvOS, Android and Google TV. [UniFFI](https://mozilla.github.io/uniffi-rs/) writes the Swift and Kotlin sources from the Rust in `src/`.

An app is a sender, a receiver or both. It uses these:

| | |
| --- | --- |
| `SenderLink` | One sender talking to one receiver |
| `Receiver` | One receiver and all its senders |
| `newIdentity`, `deviceId` | The keys of this device |
| `readLink`, `appLink`, `readCode`, `codeLookup`, `readCodeLookup` | What was scanned or typed |
| `readRelayAddress`, `relayInfoRequest`, `readRelayInfo` | The relay |
| `readPairing` | What is stored about a receiver |
| `serviceType`, `defaultPort`, `readDiscovered`, `Receiver.advertisement` | Bonjour and NSD |
| `encodeFileRequest`, `readFileRequest`, `encodeFileReply`, `readFileReply` | The data channel of a file cast |

Every type and method has a comment, which Xcode and Android Studio show.

## The loop

The library opens no sockets, reads no clock and starts no threads. The app does, with `URLSession` or OkHttp, because those know the certificates, proxies, VPNs and permissions of the platform. After **every** call:

1. Take everything from `poll()` and do it, in order.
2. Wait for the next thing to happen, or until `deadline()`, and then call `tick`.

The examples below are the whole loop around a `SenderLink`. A `Receiver` has the same loop. What it has more:

- Store the bytes of `Store` before you go on to the next output, and pass them to the constructor next time.
- For senders on the same network, listen for WebSockets on `defaultPort()`, or on any other port when that one is taken. Call `acceptDirect` for each one that connects. It returns the name of the socket, which is open already. Report `binary`, `text` and `closed` as usual. `NWListener` has WebSockets built in. Android has nothing for this, so use a small WebSocket server library.
- At each `OfferChanged`, show the code and the QR code, and advertise what `advertisement()` gives as the service type `serviceType()`.
- Call `input()` when a key press or a touch arrives. Until then, the receiver asks about new senders with a number and not with buttons.
- Do what `Player` says, and report with `player` at every change and once a second. Call `playerData` while data comes in.

Good to know:

- **Clock.** `now` is in milliseconds, from a clock that also runs while the device sleeps: `ContinuousClock` on Apple platforms, `SystemClock.elapsedRealtime()` on Android. Use one starting point for all calls of an object. Only `wallClock` is the date.
- **Threads.** Any thread may call an object. Do what `poll()` says on one queue or thread, or messages may go out in the wrong order.
- **Sleep.** Call `hurry` when the network is back or the app comes to the front.
- **Keys.** `newIdentity()` gives private keys. Keep them in the keychain, for this device only, or encrypted with a key from the Android Keystore, and leave them out of backups. A pairing whose `guest` is set stays in memory.
- **Later versions.** Lists such as `CastMode`, `ErrorCode` and `DeviceKind` have an `Other` for words that this version does not know. Treat it as something you cannot do, not as a bug.
- **Errors.** `ContrailError` and `LookupError` in Swift are `ContrailException` and `LookupException` in Kotlin. Their cases begin with a capital letter in Swift too: `ContrailError.InvalidLink`. That is how UniFFI writes them. Everything that goes wrong later arrives as an event.
- **Letting go.** End a link with `disconnect` or `forget`, or a receiver with `shutDown`, and take the last outputs. In Kotlin, call `close()` after that.
- **Plain `ws`** is used on the local network. The channel is encrypted by itself. iOS needs `NSAllowsLocalNetworking`, and Android a network security configuration that permits cleartext traffic.

## Building

```bash
core/build-bindings.sh                    # the library for this machine, and the sources in generated/
core/build-bindings.sh android            # also generated/android/jniLibs
core/build-bindings.sh android app/src/main/jniLibs
core/build-bindings.sh apple              # also the Swift package generated/apple, on a Mac
```

`generated/` is not in the repository. The sources and the library belong together: both check at the start that they came from the same build.

**Not run yet:** the `android` and `apple` parts were written from the documentation of cargo-ndk 4.1.2 and Xcode, on a machine with neither the NDK nor Xcode. On that machine the crate passes `cargo check` for `aarch64-linux-android`, `armv7-linux-androideabi` and `aarch64-apple-ios`, and the static library for `aarch64-apple-tvos` builds.

### In an Android app

You need the NDK (r28 or later), `cargo install --locked cargo-ndk --version 4.1.2`, and the Rust targets that the script asks for. It builds for `arm64-v8a`, `armeabi-v7a`, `x86_64` and `x86`, from Android 6 (`ANDROID_API=23`) on, with 16 KB pages.

```kotlin
android {
    sourceSets["main"].apply {
        kotlin.srcDir("<repository>/core/contrail-ffi/generated/kotlin")
        jniLibs.srcDir("<repository>/core/contrail-ffi/generated/android/jniLibs")
    }
}

dependencies {
    implementation("net.java.dev.jna:jna:5.19.1@aar")
    implementation("com.squareup.okhttp3:okhttp:5.5.1")
}
```

The generated code reaches the library through JNA, by name. When R8 shrinks the app, keep those names:

```
-dontwarn java.awt.**
-keep class com.sun.jna.** { *; }
-keep class sh.contrail.core.** { *; }
```

The package is `sh.contrail.core`.

### In an Xcode project

You need Xcode and the Rust targets that the script asks for. It makes the Swift package `generated/apple` with an XCFramework for iOS, tvOS and macOS 13 and later, and for the simulators. iOS and tvOS start at 16. Set `IPHONEOS_DEPLOYMENT_TARGET` and the others to change that. There is no tvOS simulator for Intel Macs, because Rust has no ready-made standard library for it.

In Xcode, choose *File, Add Package Dependencies, Add Local*, pick `generated/apple`, and add the product `ContrailCore` to the app. Then `import ContrailCore`. An app extension can use the same product.

## Example: Swift with `URLSession`

This casts a URL to a receiver whose link it is given. It compiles as it stands, in Swift 6 mode.

<!-- example: swift -->
```swift
import ContrailCore
import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// Runs one `SenderLink` with `URLSession`. Everything happens on one queue.
final class LinkRunner: NSObject, URLSessionWebSocketDelegate, @unchecked Sendable {
    private struct Socket {
        let task: URLSessionWebSocketTask
        var unsent = 0
        var closeWith: Int32?
    }

    private let queue = DispatchQueue(label: "contrail.link")
    private let start = ContinuousClock.now
    private let link: SenderLink
    private let handle: @Sendable (LinkRunner, SenderOutput) -> Void
    private var session: URLSession!
    private var sockets: [Int64: Socket] = [:]
    private var alarm: DispatchWorkItem?

    /// `handle` gets the outputs that are for the app: `save`, `forget` and `event`.
    init(
        identity: Data,
        profile: DeviceProfile,
        target: LinkTarget,
        handle: @escaping @Sendable (LinkRunner, SenderOutput) -> Void
    ) throws {
        link = try SenderLink(identity: identity, profile: profile, target: target, now: 0)
        self.handle = handle
        super.init()
        let callbacks = OperationQueue()
        callbacks.underlyingQueue = queue
        callbacks.maxConcurrentOperationCount = 1
        session = URLSession(configuration: .ephemeral, delegate: self, delegateQueue: callbacks)
        run { _, _ in }
    }

    /// Calls the link, and then does what it wants.
    func run(_ call: @escaping @Sendable (SenderLink, Int64) throws -> Void) {
        queue.async {
            do { try call(self.link, self.now) } catch { print("not sent: \(error)") }
            self.followUp()
        }
    }

    private var now: Int64 {
        let time = start.duration(to: .now).components
        return time.seconds * 1_000 + time.attoseconds / 1_000_000_000_000_000
    }

    private func followUp() {
        while let output = link.poll() {
            switch output {
            case .open(let socket, let url): open(socket, url)
            case .sendBinary(let socket, let data): send(socket, .data(data))
            case .sendText(let socket, let text): send(socket, .string(text))
            case .close(let socket, let code): close(socket, code)
            case .http(let request): fetch(request)
            case .save, .forget, .event: handle(self, output)
            }
        }
        alarm?.cancel()
        alarm = nil
        if let deadline = link.deadline() {
            let alarm = DispatchWorkItem { [weak self] in
                guard let self else { return }
                link.tick(now: now)
                followUp()
            }
            self.alarm = alarm
            queue.asyncAfter(deadline: .now() + .milliseconds(Int(max(0, deadline - now))), execute: alarm)
        } else if link.phase() == .ended {
            session.finishTasksAndInvalidate()
        }
    }

    // MARK: Sockets

    private func open(_ socket: Int64, _ address: String) {
        guard let url = URL(string: address) else { return link.closed(now: now, socket: socket, code: nil) }
        let task = session.webSocketTask(with: url)
        task.taskDescription = String(socket)
        sockets[socket] = Socket(task: task)
        task.resume()
        receive(socket, task)
    }

    private func receive(_ socket: Int64, _ task: URLSessionWebSocketTask) {
        task.receive { result in
            self.queue.async {
                // A failure is reported by the delegate, with the close code.
                guard self.sockets[socket] != nil, case .success(let message) = result else { return }
                switch message {
                case .data(let data): self.link.binary(now: self.now, socket: socket, data: data)
                case .string(let text): self.link.text(now: self.now, socket: socket, text: text)
                @unknown default: break
                }
                self.followUp()
                self.receive(socket, task)
            }
        }
    }

    private func send(_ socket: Int64, _ message: URLSessionWebSocketTask.Message) {
        guard let task = sockets[socket]?.task else { return }
        sockets[socket]?.unsent += 1
        task.send(message) { _ in
            self.queue.async {
                self.sockets[socket]?.unsent -= 1
                self.finish(socket)
            }
        }
    }

    private func close(_ socket: Int64, _ code: Int32) {
        sockets[socket]?.closeWith = code
        finish(socket)
    }

    /// Closing at once could lose what was sent just before.
    private func finish(_ socket: Int64) {
        guard let entry = sockets[socket], entry.unsent == 0, let code = entry.closeWith else { return }
        sockets[socket] = nil
        entry.task.cancel(with: .init(rawValue: Int(code)) ?? .normalClosure, reason: nil)
    }

    private func closed(_ task: URLSessionTask, _ code: Int32?) {
        guard let socket = task.taskDescription.flatMap(Int64.init),
              let entry = sockets.removeValue(forKey: socket), entry.closeWith == nil else { return }
        link.closed(now: now, socket: socket, code: code)
        followUp()
    }

    func urlSession(_: URLSession, webSocketTask task: URLSessionWebSocketTask, didOpenWithProtocol _: String?) {
        guard let socket = task.taskDescription.flatMap(Int64.init), sockets[socket] != nil else { return }
        link.opened(now: now, socket: socket)
        followUp()
    }

    func urlSession(
        _: URLSession, webSocketTask task: URLSessionWebSocketTask,
        didCloseWith code: URLSessionWebSocketTask.CloseCode, reason _: Data?
    ) {
        closed(task, Int32(code.rawValue))
    }

    func urlSession(_: URLSession, task: URLSessionTask, didCompleteWithError _: Error?) {
        closed(task, nil)
    }

    // MARK: HTTP

    private func fetch(_ request: HttpRequest) {
        guard let url = URL(string: request.url) else { return link.httpDone(now: now, id: request.id, response: nil) }
        var http = URLRequest(url: url, timeoutInterval: 10)
        http.httpMethod = request.method
        if let bearer = request.bearer { http.setValue("Bearer \(bearer)", forHTTPHeaderField: "Authorization") }
        if let body = request.body {
            http.httpBody = Data(body.utf8)
            http.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        session.dataTask(with: http) { data, response, _ in
            let answer = (response as? HTTPURLResponse).map { response in
                HttpResponse(
                    status: Int32(response.statusCode),
                    retryAfter: response.value(forHTTPHeaderField: "Retry-After").flatMap(Int64.init),
                    body: data ?? Data()
                )
            }
            self.run { link, now in link.httpDone(now: now, id: request.id, response: answer) }
        }.resume()
    }
}

/// Casts one URL to the receiver whose link is the first argument.
@main
struct Example {
    static func main() async throws {
        let link = CommandLine.arguments[1]
        let film = CommandLine.arguments[2]
        let sid = newSessionId()
        let runner = try LinkRunner(
            identity: newIdentity(), // An app makes this once and keeps it in the keychain.
            profile: DeviceProfile(
                name: "My Mac",
                kind: .laptop,
                app: "example/1.0",
                capabilities: Capabilities(modes: [.url])
            ),
            target: .link(link: link)
        ) { runner, output in
            switch output {
            case .event(.phaseChanged(.ready)):
                runner.run { link, now in
                    _ = try link.send(now: now, command: .openSession(sid: sid, mode: .url))
                    _ = try link.send(now: now, command: .load(media: MediaRequest(sid: sid, source: .url(url: film))))
                }
            case .event(.approvalChanged(.pending(.number?, _))):
                print("Type the number on the receiver, and send it with Command.sendNumber.")
            case .event(.statusChanged(let status)):
                print("\(status.state) \(status.media?.position ?? 0)")
            case .event(.commandFailed(_, let failure)):
                print("refused: \(failure)")
            case .event(.ended(let failure)):
                print("ended: \(failure)")
                exit(1)
            case .save(let pairing) where !pairing.guest:
                print("store \(pairing.data.count) bytes for \(pairing.name)")
            default:
                break
            }
        }
        try await Task.sleep(for: .seconds(60))
        runner.run { link, now in link.disconnect(now: now) }
        try await Task.sleep(for: .seconds(1))
    }
}
```

## Example: Kotlin with OkHttp

The same in Kotlin. It uses nothing that Android lacks. There, pass `SystemClock::elapsedRealtime` as the clock.

<!-- example: kotlin -->
```kotlin
import java.io.IOException
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import okhttp3.Call
import okhttp3.Callback
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import sh.contrail.core.*

/** Runs one [SenderLink] with OkHttp. Everything happens on one thread. */
class LinkRunner(
    identity: ByteArray,
    profile: DeviceProfile,
    target: LinkTarget,
    private val client: OkHttpClient,
    /** On Android, `SystemClock::elapsedRealtime`. */
    private val clock: () -> Long,
    /** Gets the outputs that are for the app: `Save`, `Forget` and `Event`. */
    private val handle: (LinkRunner, SenderOutput) -> Unit,
) {
    private val link = SenderLink(identity, profile, target, clock())
    private val thread = ScheduledThreadPoolExecutor(1, ThreadPoolExecutor.DiscardPolicy())
    private val sockets = mutableMapOf<Long, WebSocket>()
    private var alarm: ScheduledFuture<*>? = null

    init {
        run { _, _ -> }
    }

    /** Calls the link, and then does what it wants. */
    fun run(call: (SenderLink, Long) -> Unit) {
        thread.execute {
            try {
                call(link, clock())
            } catch (error: ContrailException) {
                println("not sent: $error")
            }
            followUp()
        }
    }

    private fun followUp() {
        while (true) {
            when (val output = link.poll() ?: break) {
                is SenderOutput.Open -> open(output.socket, output.url)
                is SenderOutput.SendBinary -> sockets[output.socket]?.send(output.data.toByteString())
                is SenderOutput.SendText -> sockets[output.socket]?.send(output.text)
                // OkHttp writes what is waiting before it closes.
                is SenderOutput.Close -> sockets.remove(output.socket)?.close(output.code, null)
                is SenderOutput.Http -> fetch(output.request)
                is SenderOutput.Save, is SenderOutput.Forget, is SenderOutput.Event -> handle(this, output)
            }
        }
        alarm?.cancel(false)
        val deadline = link.deadline()
        if (deadline != null) {
            val wait = (deadline - clock()).coerceAtLeast(0)
            alarm = thread.schedule({ link.tick(clock()); followUp() }, wait, TimeUnit.MILLISECONDS)
        } else if (link.phase() == LinkPhase.ENDED) {
            thread.shutdown()
            link.close()
        }
    }

    private fun open(socket: Long, url: String) {
        val listener = object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) = heard { link, now -> link.opened(now, socket) }
            override fun onMessage(webSocket: WebSocket, bytes: ByteString) =
                heard { link, now -> link.binary(now, socket, bytes.toByteArray()) }
            override fun onMessage(webSocket: WebSocket, text: String) = heard { link, now -> link.text(now, socket, text) }
            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
                gone(code)
            }
            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) = gone(null)

            private fun heard(call: (SenderLink, Long) -> Unit) = run { link, now -> if (socket in sockets) call(link, now) }
            private fun gone(code: Int?) =
                run { link, now -> if (sockets.remove(socket) != null) link.closed(now, socket, code) }
        }
        sockets[socket] = client.newWebSocket(Request.Builder().url(url).build(), listener)
    }

    private fun fetch(request: HttpRequest) {
        val http = Request.Builder().url(request.url)
            .method(request.method, request.body?.toRequestBody("application/json".toMediaType()))
        request.bearer?.let { http.header("Authorization", "Bearer $it") }
        client.newCall(http.build()).enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) = done(null)
            override fun onResponse(call: Call, response: Response) = done(
                try {
                    val wait = response.header("Retry-After")?.toLongOrNull()
                    response.use { HttpResponse(status = it.code, retryAfter = wait, body = it.body.bytes()) }
                } catch (_: IOException) {
                    null
                },
            )
            private fun done(answer: HttpResponse?) = run { link, now -> link.httpDone(now, request.id, answer) }
        })
    }
}

/** Casts one URL to the receiver whose link is the first argument. */
fun main(args: Array<String>) {
    val (link, film) = args
    val sid = newSessionId()
    val started = System.nanoTime()
    val client = OkHttpClient.Builder().callTimeout(10, TimeUnit.SECONDS).build()
    val runner = LinkRunner(
        identity = newIdentity(), // An app makes this once and keeps it encrypted.
        profile = DeviceProfile(
            name = "My phone",
            kind = DeviceKind.Phone,
            app = "example/1.0",
            capabilities = Capabilities(modes = listOf(CastMode.Url)),
        ),
        target = LinkTarget.Link(link),
        client = client,
        clock = { (System.nanoTime() - started) / 1_000_000 },
    ) { runner, output ->
        when (output) {
            is SenderOutput.Save -> if (!output.pairing.guest) println("store ${output.pairing.data.size} bytes for ${output.pairing.name}")
            is SenderOutput.Event -> when (val event = output.event) {
                is SenderEvent.PhaseChanged -> if (event.phase == LinkPhase.READY) {
                    runner.run { link, now ->
                        link.send(now, Command.OpenSession(sid = sid, mode = CastMode.Url))
                        link.send(now, Command.Load(MediaRequest(sid = sid, source = MediaSource.Url(film))))
                    }
                }
                is SenderEvent.ApprovalChanged -> if ((event.state as? ApprovalState.Pending)?.method == ApprovalMethod.NUMBER) {
                    println("Type the number on the receiver, and send it with Command.SendNumber.")
                }
                is SenderEvent.StatusChanged -> println("${event.status.state} ${event.status.media?.position ?: 0}")
                is SenderEvent.CommandFailed -> println("refused: ${event.failure}")
                is SenderEvent.Ended -> println("ended: ${event.failure}")
                else -> {}
            }
            else -> {}
        }
    }
    Thread.sleep(60_000)
    runner.run { link, now -> link.disconnect(now) }
    Thread.sleep(1_000)
    client.dispatcher.executorService.shutdown()
}
```

## Tests

```bash
cargo test -p contrail-ffi
core/build-bindings.sh
core/contrail-ffi/tests/run.sh kotlin
core/contrail-ffi/tests/run.sh swift
```

`run.sh` compiles the example above and then runs a conversation between a receiver and four senders, over sockets in memory and with a clock that the test turns. It prints one line for each check, and fails when one of them does. It uses `kotlinc` and `swiftc` from the `PATH`, or `KOTLINC` and `SWIFTC`. The jar files for Kotlin come from Maven Central. They are checked and kept in `~/.cache/contrail`, or in `CONTRAIL_CACHE`.

## Licences

This crate is Apache-2.0. Two things that end up in an app are not, and belong in its list of licences:

- UniFFI's runtime and the code it generates are under the Mozilla Public License 2.0. That is fine in any app. Only changes to UniFFI's own files would have to be published. Say where its source is: <https://github.com/mozilla/uniffi-rs>.
- JNA, on Android, is under Apache-2.0 or LGPL-2.1, as you choose. Choose Apache-2.0.
