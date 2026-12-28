import ContrailKit
import SwiftUI
import UIKit

@main
final class ContrailPhoneApp: UIResponder, UIApplicationDelegate {
    func application(_: UIApplication, configurationForConnecting session: UISceneSession, options _: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let settings = UISceneConfiguration(name: nil, sessionRole: session.role)
        settings.delegateClass = Front.self
        return settings
    }
}

/// The one window. SwiftUI's own would colour the clock and the battery for the light or the dark appearance, and they
/// stand on the sky.
final class Front: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private let pocket = Pocket()

    func scene(_ scene: UIScene, willConnectTo _: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let window = UIWindow(windowScene: scene), host = Host(rootView: PocketView(pocket: pocket))
        host.pocket = pocket
        pocket.barChanged = { [weak host] in
            host?.setNeedsStatusBarAppearanceUpdate()
        }
        window.rootViewController = host
        window.makeKeyAndVisible()
        self.window = window
        take(options.urlContexts, options.userActivities)
    }

    func sceneDidBecomeActive(_: UIScene) { pocket.wake() }
    func scene(_: UIScene, openURLContexts contexts: Set<UIOpenURLContext>) { take(contexts, []) }
    func scene(_: UIScene, continue activity: NSUserActivity) { take([], [activity]) }

    /// Links of displays, from a scanned code and from the web page, which offers "Open in the app", and files that another
    /// app gives to this one.
    private func take(_ contexts: Set<UIOpenURLContext>, _ activities: Set<NSUserActivity>) {
        let link = activities.first { $0.activityType == NSUserActivityTypeBrowsingWeb }?.webpageURL
        if let url = contexts.first?.url ?? link { pocket.open(url: url) }
    }

    private final class Host: UIHostingController<PocketView> {
        weak var pocket: Pocket?
        override var preferredStatusBarStyle: UIStatusBarStyle { pocket?.bar.isLight == false ? .darkContent : .lightContent }
        override var prefersStatusBarHidden: Bool { pocket?.bar.isHidden == true }
        override var preferredStatusBarUpdateAnimation: UIStatusBarAnimation { .fade }
    }
}
