#if os(iOS) || os(macOS)
import WebKit

/// A window onto the engine in `sky/`: a web view with one page out of the resources of the app, which draws the living sky.
///
/// The page has no way to a network, to files or to other pages: whatever it asks for is answered from the one folder, or not
/// at all. What it says to the app, and the app to it, goes over one message port, as text. It does not react to fingers and
/// keys, and nobody who has the display read aloud hears of it.
@MainActor
public final class SkyWindow: NSObject, LivingSky {
    private static let scheme = "contrail-sky", page = URL(string: "contrail-sky://sky/index.html")!
    /// The page waits for a port, as it does in the apps for Android. This one is made of what a web view has for that. The system
    /// says that the page is there before its script has run, and nobody would take the port then.
    private static let port = """
        await import('/page.js');
        const port = { onmessage: null, postMessage: text => webkit.messageHandlers.sky.postMessage(text) };
        globalThis.fromTheApp = data => port.onmessage({ data });
        dispatchEvent(Object.assign(new Event('message'), { ports: [port] }));
        if (!port.onmessage) throw new Error('nobody took the port');
        """

    /// Whatever goes wrong in the page before it has its port, and what it complains of afterwards.
    private static let complaints = """
        {
          const say = detail => webkit.messageHandlers.sky.postMessage(JSON.stringify({ what: 'trouble', detail: String(detail).slice(0, 600) }));
          addEventListener('error', event => say(event.message ? `${event.message} ${event.filename}:${event.lineno}` : `${event.target?.src ?? event.target?.href} did not load`), true);
          addEventListener('unhandledrejection', event => say(event.reason?.stack ?? event.reason));
          addEventListener('securitypolicyviolation', event => say(`${event.violatedDirective} keeps ${event.blockedURI} away`));
          for (const name of ['error', 'warn']) { const was = console[name]; console[name] = (...all) => { say(all.join(' ')); was.apply(console, all) } }
        }
        """

    private let web: Web
    private var waiting: [String]? = []
    private var isOver = false
    private let hear: @MainActor (String) -> Void, gone: @MainActor (String, String) -> Void

    /// What is put on the screen. The web view can leave it at any time, whatever the screen is doing just then.
    public let view: PlatformView

    /// - Parameter folder: `sky`, among the resources of the app.
    public init(_ folder: URL, hear: @escaping @MainActor (String) -> Void, gone: @escaping @MainActor (String, String) -> Void) {
        self.hear = hear
        self.gone = gone
        let how = WKWebViewConfiguration(), ear = Ear()
        how.setURLSchemeHandler(Shelf(folder), forURLScheme: Self.scheme)
        how.userContentController.add(ear, name: "sky")
        how.userContentController.addUserScript(WKUserScript(source: Self.complaints, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        how.preferences.isTextInteractionEnabled = false
        how.preferences.javaScriptCanOpenWindowsAutomatically = false
        web = Web(frame: CGRect(x: 0, y: 0, width: 640, height: 360), configuration: how)
        view = PlatformView(frame: web.frame)
        super.init()
        ear.window = self
        web.navigationDelegate = self
        #if os(macOS)
        web.underPageBackgroundColor = NSColor(srgbRed: 10 / 255, green: 16 / 255, blue: 32 / 255, alpha: 1)
        web.autoresizingMask = [.width, .height]
        view.setAccessibilityElement(false)
        view.setAccessibilityHidden(true)
        #else
        web.isOpaque = false
        web.backgroundColor = UIColor(red: 10 / 255, green: 16 / 255, blue: 32 / 255, alpha: 1)
        web.scrollView.isScrollEnabled = false
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.isUserInteractionEnabled = false
        view.accessibilityElementsHidden = true
        #endif
        #if DEBUG
        web.isInspectable = true
        #endif
        view.addSubview(web)
        web.load(URLRequest(url: Self.page))
    }

    public func tell(_ order: String) {
        if isOver { return }
        if waiting != nil { return waiting!.append(order) }
        web.callAsyncJavaScript("fromTheApp(text)", arguments: ["text": order], in: nil, in: .page) { [weak self] result in
            if case .failure(let error) = result { self?.failed(error) }
        }
    }

    /// Ends the page and gives back what it had, the memory of the graphics card and its process included.
    public func close() {
        if isOver { return }
        isOver = true
        web.stopLoading()
        web.navigationDelegate = nil
        web.configuration.userContentController.removeAllScriptMessageHandlers()
        web.removeFromSuperview()
    }

    fileprivate func heard(_ text: String) { if !isOver { hear(text) } }

    private func failed(_ error: any Error) {
        if !isOver { gone("failed", (error as NSError).userInfo["WKJavaScriptExceptionMessage"] as? String ?? error.localizedDescription) }
    }

    #if DEBUG
    /// Runs a script in the page.
    public func ask(_ script: String) async -> String {
        do { return try await web.callAsyncJavaScript(script, contentWorld: .page).map { "\($0)" } ?? "" } catch { return "\(error)" }
    }

    /// What WebKit says that it shows. The screen of a Mac inside of another, as GitHub's are, leaves out whatever a page draws with
    /// the graphics card.
    public func picture() async -> Data? {
        guard let image = try? await web.takeSnapshot(configuration: nil) else { return nil }
        #if os(macOS)
        return image.tiffRepresentation.flatMap { NSBitmapImageRep(data: $0) }?.representation(using: .jpeg, properties: [.compressionFactor: 0.92])
        #else
        return image.jpegData(compressionQuality: 0.92)
        #endif
    }
    #endif
}

extension SkyWindow: WKNavigationDelegate {
    public func webView(_: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        action.request.url == Self.page && action.targetFrame?.isMainFrame == true ? .allow : .cancel
    }

    public func webView(_ web: WKWebView, didFinish _: WKNavigation!) {
        guard !isOver, waiting != nil else { return }
        web.callAsyncJavaScript(Self.port, arguments: [:], in: nil, in: .page) { [weak self] result in
            guard let self else { return }
            if case .failure(let error) = result { return failed(error) }
            let orders = waiting ?? []
            waiting = nil
            orders.forEach(tell)
        }
    }

    public func webView(_: WKWebView, didFailProvisionalNavigation _: WKNavigation!, withError error: any Error) { failed(error) }

    public func webViewWebContentProcessDidTerminate(_: WKWebView) { if !isOver { gone("lost", "its process has ended") } }
}

/// Lets fingers, keys and the pointer through, and fills the display whatever the system lays over its edges.
private final class Web: WKWebView {
    #if os(macOS)
    override var acceptsFirstResponder: Bool { false }
    override func hitTest(_: NSPoint) -> NSView? { nil }
    #else
    override var safeAreaInsets: UIEdgeInsets { .zero }
    override var canBecomeFirstResponder: Bool { false }
    #endif
}

/// A web view holds on to whoever hears its page, and must not hold on to its own window.
private final class Ear: NSObject, WKScriptMessageHandler {
    weak var window: SkyWindow?
    func userContentController(_: WKUserContentController, didReceive message: WKScriptMessage) {
        if let text = message.body as? String { window?.heard(text) }
    }
}

/// Hands out the files of one folder, and nothing else.
private final class Shelf: NSObject, WKURLSchemeHandler {
    private static let types = ["html": "text/html", "js": "text/javascript"]
    private static let policy = "default-src 'none'; script-src 'self'; worker-src 'self'; style-src 'unsafe-inline'; img-src 'self' data: blob:"
    private let folder: URL
    init(_ folder: URL) { self.folder = folder }

    func webView(_: WKWebView, start task: any WKURLSchemeTask) {
        guard let url = task.request.url else { return task.didFailWithError(URLError(.badURL)) }
        let path = url.path, type = Self.types[url.pathExtension]
        let found = type == nil || path.contains("..") ? nil : try? Data(contentsOf: folder.appendingPathComponent(path))
        let headers = [
            "Content-Type": "\(type ?? "text/plain"); charset=utf-8", "Content-Length": "\(found?.count ?? 0)", "Content-Security-Policy": Self.policy, "Cache-Control": "no-store",
        ]
        guard let answer = HTTPURLResponse(url: url, statusCode: found == nil ? 404 : 200, httpVersion: "HTTP/1.1", headerFields: headers) else { return task.didFailWithError(URLError(.badURL)) }
        task.didReceive(answer)
        task.didReceive(found ?? Data())
        task.didFinish()
    }

    // Everything is answered at once, so there is nothing to stop.
    func webView(_: WKWebView, stop _: any WKURLSchemeTask) {}
}
#endif
