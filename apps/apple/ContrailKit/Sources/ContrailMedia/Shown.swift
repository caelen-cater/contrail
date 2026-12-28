import ContrailCore
import ContrailKit
import Foundation
import ImageIO
import UniformTypeIdentifiers

extension Sharing {
    /// Shows a file of this device. It has to stay where it is until `letGo`.
    /// - Parameter name: what people call it, with its ending.
    public func show(file: URL, name: String? = nil) async {
        let name = name ?? file.lastPathComponent, size = (try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        let offer = DisplayLink.FileOffer(name: name, size: Int64(size), mime: UTType(filenameExtension: file.pathExtension)?.preferredMIMEType)
        await show(.file(Address.withoutEnding(name))) { [weak self] link, takeover in
            try await link.play(file: offer, takeover: takeover) { servers, number in
                try FilePeer(file, number: number, servers: servers) { self?.trouble = ShareFailure(.fileGone) }
            }
        }
    }

    /// Shows a live picture.
    public func show(_ feed: MirrorFeed, as source: Source) async {
        await show(source) { link, takeover in
            try await link.mirror(takeover: takeover) { try MirrorPeer(feed, servers: $0, capabilities: $1) }
        }
    }
}

/// Files on their way to a display.
public enum Stills {
    /// Pictures that every display knows. A photo of an iPhone is none of them.
    private static let known: Set<String> = ["image/jpeg", "image/png", "image/gif", "image/webp"]
    /// No display has more pixels than this along a side.
    private static let most = 3_840

    /// The picture as it is, or a copy of it that every display can show. Anything else is given back.
    public static func ready(_ file: URL) -> URL {
        guard let type = UTType(filenameExtension: file.pathExtension), type.conforms(to: .image), !known.contains(type.preferredMIMEType ?? ""),
              let source = CGImageSourceCreateWithURL(file as CFURL, nil),
              let picture = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                  kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: most,
              ] as CFDictionary) else { return file }
        let copy = URL.temporaryDirectory.appending(path: "\(UUID().uuidString).jpg")
        guard let target = CGImageDestinationCreateWithURL(copy as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else { return file }
        CGImageDestinationAddImage(target, picture, [kCGImageDestinationLossyCompressionQuality: 0.92] as CFDictionary)
        return CGImageDestinationFinalize(target) ? copy : file
    }

    /// A picture in memory. Nobody changes it any more.
    public struct Still: @unchecked Sendable, Equatable { public let image: CGImage }

    /// A small version of a picture, to be looked at while it is on a display.
    public static func small(_ file: URL, side: Int = 1_600) -> Still? {
        guard let source = CGImageSourceCreateWithURL(file as CFURL, nil) else { return nil }
        return CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: side,
        ] as CFDictionary).map(Still.init)
    }
}
