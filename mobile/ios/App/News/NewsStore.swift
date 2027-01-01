import Foundation

/// An office that this phone shows notifications of (internal-docs/mobile-apps.md,
/// section 7, "Notifications on and off").
struct NewsOffice: Codable, Equatable {
  /// Stands in the lines on the screen, so that a tap finds the office.
  let id: String
  /// Origin.text.
  let office: String
  let address: String
  var name: String?
  /// The office has only its SHA-256.
  let secret: String
  /// Where our server wakes this phone, and what it was made from.
  var wake: Wake?

  struct Wake: Codable, Equatable {
    let address: String
    /// Apple's address of this phone.
    let phone: String
    let made: Date
  }

  static func make(_ office: String, address: String, name: String?) -> NewsOffice {
    // Swift's own generator is the system's, which is good for secrets.
    let secret = Data((0..<32).map { _ in UInt8.random(in: 0...255) }).base64url
    return NewsOffice(
      id: UUID().uuidString, office: office, address: address, name: name, secret: secret,
      wake: nil)
  }
}

extension Data {
  var base64url: String {
    base64EncodedString().replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
  }
}

/// What the app and its extension know of the offices' news, in the folder that both
/// share: not in a backup, and gone with the app. It can be read after the first unlock
/// of the phone. Change it only with the lock. A file that does not decode means "not now",
/// so give each new field a default for the files of older versions.
struct NewsStore: Codable, Equatable {
  /// What the phone has of one office.
  struct Place: Codable, Equatable {
    /// The items that it showed or counted, the newest last.
    var shown: [String] = []
    /// Those that the office may still keep.
    var untold: [String] = []
    /// The question whose answer was the last one here.
    var question = 0
  }

  var offices: [NewsOffice] = []
  /// By the office's id.
  var places: [String: Place] = [:]
  /// The last question.
  var questions = 0

  static var folder = OfficeStore.group?.appendingPathComponent("news", isDirectory: true)

  private static var file: URL? { folder?.appendingPathComponent("news.json") }

  /// Nil: not now, for example before the first unlock. It never means "no offices".
  static func read() -> NewsStore? {
    guard let file else { return nil }
    do {
      return try JSONDecoder().decode(NewsStore.self, from: try Data(contentsOf: file))
    } catch CocoaError.fileReadNoSuchFile {
      return NewsStore()
    } catch {
      return nil
    }
  }

  func write() throws {
    guard var folder = Self.folder, let file = Self.file else { throw OfficeStore.NoFolder() }
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try folder.setResourceValues(values)
    try JSONEncoder().encode(self).write(
      to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }

  /// Reads, changes and writes under the lock. Nil: not now.
  static func change<T>(_ change: (inout NewsStore) throws -> T) async -> T? {
    guard let lock = await NewsLock.take() else { return nil }
    defer { lock.release() }
    guard var store = read() else { return nil }
    let before = store
    guard let result = try? change(&store) else { return nil }
    if store != before { guard (try? store.write()) != nil else { return nil } }
    return result
  }
}

/// Only one of the app and its extension changes the news at a time. It is held for a
/// moment only, never over a question to an office: iOS ends an app that it puts to sleep
/// with a lock in this folder.
final class NewsLock {
  private static let longest: TimeInterval = 2
  private var file: Int32
  private let guardian = NSLock()

  private init(_ file: Int32) { self.file = file }

  /// Nil after 2 seconds.
  static func take() async -> NewsLock? {
    guard let folder = NewsStore.folder else { return nil }
    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let file = open(folder.appendingPathComponent("lock").path, O_CREAT | O_RDWR, 0o600)
    guard file >= 0 else { return nil }
    let end = Date().addingTimeInterval(longest)
    while flock(file, LOCK_EX | LOCK_NB) != 0 {
      if Date() > end || Task.isCancelled {
        close(file)
        return nil
      }
      try? await Task.sleep(nanoseconds: 50_000_000)
    }
    return NewsLock(file)
  }

  func release() {
    guardian.lock()
    defer { guardian.unlock() }
    guard file >= 0 else { return }
    flock(file, LOCK_UN)
    close(file)
    file = -1
  }

  deinit { release() }
}
