import ImageIO
import UIKit
import UniformTypeIdentifiers

/// What another app gives, as text and as copies in the share's folder. It never
/// holds a file in memory: iOS ends an extension at about 120 MB.
@MainActor final class SharedItems {
  private(set) var files: [Share.Item] = []
  private var texts: [String] = []
  private let id: String

  init(id: String) { self.id = id }

  struct NoItem: Error {}

  /// titles: what the other app says of all of it. Not a file's name.
  func text(after titles: [String]) -> String {
    let given = texts.joined(separator: "\n")
    let names = files.map(\.name)
    let new = titles.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
      .filter { !$0.isEmpty && !given.contains($0) && !names.contains($0) }
    return (new + texts).joined(separator: "\n")
  }

  func take(_ item: NSItemProvider) async throws {
    let types = item.registeredTypeIdentifiers.compactMap { UTType($0) }
    let isFile = types.contains { $0.conforms(to: .fileURL) }
    if !isFile, let plain = types.first(where: { $0.conforms(to: .plainText) }) {
      let given = try await item.loadItem(forTypeIdentifier: plain.identifier)
      if let text = given as? String { return add(text) }
      if item.suggestedName == nil, let bytes = given as? Data {
        return add(String(decoding: bytes, as: UTF8.self))
      }
    }
    // Photos can give a picture as JPEG too, which each agent reads.
    let type =
      types.first { $0.conforms(to: .jpeg) }
      ?? types.first { $0.conforms(to: .data) && !$0.conforms(to: .url) }
    if let type { return try await copy(item, type) }
    guard let url = try await item.loadItem(forTypeIdentifier: UTType.url.identifier) as? URL
    else { throw NoItem() }
    if !url.isFileURL { return add(url.absoluteString) }
    let isOpen = url.startAccessingSecurityScopedResource()
    defer { if isOpen { url.stopAccessingSecurityScopedResource() } }
    let to = try Share.make(id).appendingPathComponent("\(files.count)")
    files.append(
      try Self.copy(url, UTType(filenameExtension: url.pathExtension) ?? .data, to: to))
  }

  private func add(_ text: String) {
    let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
    if !text.isEmpty { texts.append(text) }
  }

  private func copy(_ item: NSItemProvider, _ type: UTType) async throws {
    let to = try Share.make(id).appendingPathComponent("\(files.count)")
    let loading = Loading()
    let file: Share.Item
    do {
      file = try await withTaskCancellationHandler {
        try await withCheckedThrowingContinuation { done in
          loading.progress = item.loadFileRepresentation(forTypeIdentifier: type.identifier) {
            from, error in
            // The file goes when this ends.
            done.resume(
              with: Result {
                guard let from else { throw error ?? NoItem() }
                return try Self.copy(from, type, to: to)
              })
          }
        }
      } onCancel: {
        loading.progress?.cancel()
      }
    } catch {
      // The screen for a new screenshot gives a picture that is no file.
      guard !Task.isCancelled, type.conforms(to: .image) else { throw error }
      file = try await Self.picture(item, to: to)
    }
    files.append(file)
  }

  private final class Loading: @unchecked Sendable { var progress: Progress? }

  private nonisolated static func copy(_ from: URL, _ type: UTType, to: URL) throws -> Share.Item {
    let about = try from.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
    guard about.isRegularFile == true, let size = about.fileSize else { throw NoItem() }
    let mime = type.preferredMIMEType ?? "application/octet-stream"
    if size > Share.mostBytes {
      return Share.Item(name: from.lastPathComponent, type: mime, size: size)
    }
    if type.conforms(to: .heic) || type.conforms(to: .heif), makeJPEG(from, to: to) {
      return Share.Item(
        name: from.deletingPathExtension().lastPathComponent + ".jpg", type: "image/jpeg",
        size: try sizeOf(to))
    }
    // A failed JPEG can leave a part of itself there.
    try? FileManager.default.removeItem(at: to)
    try FileManager.default.copyItem(at: from, to: to)
    return Share.Item(name: from.lastPathComponent, type: mime, size: size)
  }

  /// An agent does not read Apple's format for photos. Smaller than the largest ones:
  /// those take more memory than an extension has.
  private nonisolated static func makeJPEG(_ from: URL, to: URL) -> Bool {
    let look: [CFString: Any] = [
      kCGImageSourceCreateThumbnailFromImageAlways: true,
      kCGImageSourceCreateThumbnailWithTransform: true,
      kCGImageSourceThumbnailMaxPixelSize: 4_096,
    ]
    guard let source = CGImageSourceCreateWithURL(from as CFURL, nil),
      let picture = CGImageSourceCreateThumbnailAtIndex(source, 0, look as CFDictionary),
      let file = CGImageDestinationCreateWithURL(
        to as CFURL, UTType.jpeg.identifier as CFString, 1, nil)
    else { return false }
    let quality = [kCGImageDestinationLossyCompressionQuality: 0.9] as CFDictionary
    CGImageDestinationAddImage(file, picture, quality)
    return CGImageDestinationFinalize(file)
  }

  private static func picture(_ item: NSItemProvider, to: URL) async throws -> Share.Item {
    let bytes: Data = try await withCheckedThrowingContinuation { done in
      _ = item.loadObject(ofClass: UIImage.self) { picture, error in
        done.resume(
          with: Result {
            guard let bytes = (picture as? UIImage)?.pngData() else { throw error ?? NoItem() }
            return bytes
          })
      }
    }
    try bytes.write(to: to)
    return Share.Item(
      name: (item.suggestedName ?? "image") + ".png", type: "image/png", size: bytes.count)
  }

  private nonisolated static func sizeOf(_ file: URL) throws -> Int {
    try file.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
  }
}
