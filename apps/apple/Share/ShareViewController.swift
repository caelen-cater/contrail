import ContrailKit
import SwiftUI
import UIKit

/// "Send to Contrail" in the share sheet of other apps.
@objc(ShareViewController)
final class ShareViewController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        let parcel = Parcel(extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem }.flatMap { $0.attachments ?? [] } ?? [])
        parcel.close = { [weak self] in self?.extensionContext?.completeRequest(returningItems: nil) }
        // Something that comes from here ends with this sheet, so a careless swipe must not close it.
        parcel.holds = { [weak self] in self?.isModalInPresentation = $0 }
        let host = UIHostingController(rootView: ShareView(parcel: parcel))
        addChild(host)
        view.addSubview(host.view)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        host.didMove(toParent: self)
    }
}
