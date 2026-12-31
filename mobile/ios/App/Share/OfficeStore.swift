import Foundation

/// The first screen's list of offices, for the share sheet's extension: the app writes
/// it into the folder that both share, and the extension only reads it.
enum OfficeStore {
  struct Office: Codable, Equatable {
    /// Origin.text.
    let office: String
    /// As a person reads it.
    let address: String
    let name: String?
  }

  /// The folder that the app and its extension share.
  static let group = Bundle.main.object(forInfoDictionaryKey: "AppGroup")
    .flatMap { $0 as? String }
    .flatMap { FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: $0) }

  struct NoFolder: Error {}

  private static var file: URL? { group?.appendingPathComponent("offices.json") }

  static func read() -> [Office] {
    guard let file, let kept = try? Data(contentsOf: file) else { return [] }
    return (try? JSONDecoder().decode([Office].self, from: kept)) ?? []
  }

  static func write(_ offices: [Office]) throws {
    guard let file else { throw NoFolder() }
    try JSONEncoder().encode(offices).write(
      to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }
}
