import Foundation

/// What the person shared from another app, until an office's page has read it
/// (internal-docs/mobile-apps.md, section 7, "Sharing"). Each one is a folder in the
/// app group: its files are 0, 1 and so on, and about.json, which comes last. The
/// extension puts it there. Call it on the main thread, but for read().
struct Share: Codable, Equatable {
  /// size: more than mostBytes when the file is too large, and then it is not kept.
  struct Item: Codable, Equatable {
    let name: String
    let type: String
    let size: Int
  }

  let id: String
  /// Origin.text, or nil when the app has no office yet.
  var office: String?
  let text: String
  let files: [Item]
  let date: Date

  static let mostFiles = 20
  /// MAX_UPLOAD_BYTES of shared/types/chat.ts.
  static let mostBytes = 200 * 1024 * 1024
  private static let partBytes = 256 * 1024
  private static let kept: TimeInterval = 24 * 60 * 60
  private static let about = "about.json"
  /// It stands beside the files of the one that a page reads now, so that the
  /// extension sees it too. A newer one waits beside it.
  private static let reading = "reading"

  static var root = OfficeStore.group?.appendingPathComponent("shares", isDirectory: true)

  private static func folder(_ id: String) -> URL? {
    root?.appendingPathComponent(id, isDirectory: true)
  }

  /// Makes the folder for the files of a new one, before put().
  static func make(_ id: String) throws -> URL {
    guard var root, let folder = folder(id) else { throw OfficeStore.NoFolder() }
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try root.setResourceValues(values)
    return folder
  }

  /// Takes the place of the one that waits.
  func put() throws {
    guard let folder = Self.folder(id) else { throw OfficeStore.NoFolder() }
    try JSONEncoder().encode(self).write(
      to: folder.appendingPathComponent(Self.about),
      options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    Self.tidy()
  }

  // MARK: What the app does with it

  /// The one that a page can have now, of any office.
  static func newest() -> Share? {
    all().filter { !$0.isRead && abs($0.date.timeIntervalSinceNow) < kept }
      .max { $0.date < $1.date }
  }

  /// The one that the office's page can have now.
  static func waiting(for office: String) -> Share? {
    guard !all().contains(where: \.isRead), let newest = newest(), newest.office == office
    else { return nil }
    return newest
  }

  /// The person opens an office, which gets what waits for the first one.
  static func give(to office: String) {
    guard var newest = newest(), newest.office == nil else { return }
    newest.office = office
    do { try newest.put() } catch { delete(newest.id) }
  }

  /// The page of an office says hello: what the one before read is over.
  static func restart() {
    for share in all() { share.mark.map { try? FileManager.default.removeItem(at: $0) } }
    tidy()
  }

  /// The page of an office reads it. The id comes from the page: only one of its
  /// office counts.
  static func begin(_ id: String, of office: String) {
    guard let share = find(id, of: office), !share.isRead, let mark = share.mark else { return }
    FileManager.default.createFile(atPath: mark.path, contents: nil)
  }

  static func end(_ id: String, of office: String) {
    if find(id, of: office) != nil { delete(id) }
  }

  /// The office leaves the app.
  static func forget(_ office: String) {
    for share in all() where share.office == office { delete(share.id) }
  }

  /// At a new start of the app: also what a copy that iOS ended left, but not one that
  /// still goes on.
  static func sweep() {
    restart()
    guard let root else { return }
    let folders = try? FileManager.default.contentsOfDirectory(
      at: root, includingPropertiesForKeys: [.contentModificationDateKey])
    for folder in folders ?? [] {
      let date = try? folder.resourceValues(forKeys: [.contentModificationDateKey])
        .contentModificationDate
      if abs((date ?? .distantPast).timeIntervalSinceNow) > kept {
        delete(folder.lastPathComponent)
      }
    }
  }

  static func delete(_ id: String) {
    if let folder = folder(id) { try? FileManager.default.removeItem(at: folder) }
  }

  var message: [String: Any] {
    var message: [String: Any] = [
      "type": "share", "id": id,
      "files": files.map { ["name": $0.name, "mime": $0.type, "size": $0.size] as [String: Any] },
    ]
    if !text.isEmpty { message["text"] = text }
    return message
  }

  /// One part of a file, for the page of the office. On any thread.
  static func read(_ id: String, of office: String, file: Int, offset: Int) -> [String: Any] {
    var part: [String: Any] = ["type": "share-part", "id": id, "file": file, "offset": offset]
    do {
      guard let share = find(id, of: office), share.files.indices.contains(file), offset >= 0,
        let from = folder(id)?.appendingPathComponent("\(file)")
      else { throw OfficeStore.NoFolder() }
      let handle = try FileHandle(forReadingFrom: from)
      defer { try? handle.close() }
      let size = try handle.seekToEnd()
      guard offset <= size else { throw OfficeStore.NoFolder() }
      try handle.seek(toOffset: UInt64(offset))
      let bytes = try handle.read(upToCount: partBytes) ?? Data()
      part["data"] = bytes.base64EncodedString()
      part["last"] = offset + bytes.count == Int(size)
    } catch {
      part["error"] = true
    }
    return part
  }

  private var mark: URL? { Self.folder(id)?.appendingPathComponent(Self.reading) }

  private var isRead: Bool { mark.map { FileManager.default.fileExists(atPath: $0.path) } ?? false }

  private static func find(_ id: String, of office: String) -> Share? {
    all().first { $0.id == id && $0.office == office }
  }

  /// Only the newest one waits.
  private static func tidy() {
    let newest = newest()
    for share in all() where !share.isRead && share.id != newest?.id { delete(share.id) }
  }

  /// Not one whose files still come.
  private static func all() -> [Share] {
    guard let root else { return [] }
    let folders = (try? FileManager.default.contentsOfDirectory(atPath: root.path)) ?? []
    return folders.compactMap { id in
      guard let file = folder(id)?.appendingPathComponent(about),
        let text = try? Data(contentsOf: file),
        let share = try? JSONDecoder().decode(Share.self, from: text), share.id == id
      else { return nil }
      return share
    }
  }

  /// The words of Share.xcstrings (mobile/build.ts).
  static func word(_ name: String) -> String {
    Bundle.main.localizedString(forKey: name, value: nil, table: "Share")
  }
}
