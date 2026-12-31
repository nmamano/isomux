import UIKit
import WebKit

/// Files that the person saves from an office. Each one goes to the share sheet, which
/// has "Save to Files" and, for a picture, "Save Image".
@MainActor final class Downloads: NSObject, WKDownloadDelegate {
  /// Puts a screen over the office.
  var show: (UIViewController) -> Void = { _ in }
  private var files: [ObjectIdentifier: URL] = [:]

  private static let root = FileManager.default.temporaryDirectory
    .appendingPathComponent("downloads", isDirectory: true)

  /// What an end of the app left there.
  static func clean() { try? FileManager.default.removeItem(at: root) }

  func take(_ download: WKDownload) { download.delegate = self }

  func download(
    _ download: WKDownload, decideDestinationUsing response: URLResponse,
    suggestedFilename name: String, completionHandler: @escaping (URL?) -> Void
  ) {
    let folder = Self.root.appendingPathComponent(UUID().uuidString, isDirectory: true)
    let status = (response as? HTTPURLResponse)?.statusCode ?? 200
    guard status < 400,
      (try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true))
        != nil
    else {
      fail()
      return completionHandler(nil)
    }
    let file = folder.appendingPathComponent(name)
    files[ObjectIdentifier(download)] = file
    completionHandler(file)
  }

  func downloadDidFinish(_ download: WKDownload) {
    guard let file = files.removeValue(forKey: ObjectIdentifier(download)) else { return }
    let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
    sheet.completionWithItemsHandler = { activity, isDone, _, _ in
      // After an activity that the person left, the sheet is still there.
      guard isDone || activity == nil else { return }
      try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
    }
    show(sheet)
  }

  func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
    // None: we refused it, and said so.
    guard let file = files.removeValue(forKey: ObjectIdentifier(download)) else { return }
    try? FileManager.default.removeItem(at: file.deletingLastPathComponent())
    fail()
  }

  private func fail() {
    let words = UIAlertController(
      title: nil, message: Share.word("file_failed"), preferredStyle: .alert)
    words.addAction(UIAlertAction(title: Share.word("close"), style: .cancel))
    show(words)
  }
}
