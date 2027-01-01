import Foundation
import UserNotifications

/// The lines on the phone's screen. Each line of an office says in `userInfo` whose it is:
/// "office" is NewsOffice.id, "tag" the item's. Our server's general line has neither.
enum NewsLines {
  private static let center = UNUserNotificationCenter.current()
  /// The line that only counts.
  private static let more = "more"
  /// The app plans it for the end of the 30 days.
  static let reopen = "reopen"

  static func word(_ name: String) -> String {
    Bundle.main.localizedString(forKey: name, value: nil, table: nil)
  }

  /// For each item one, the newest first. Before clean(): the line that counts goes on
  /// from the number of the one that stands.
  static func contents(_ news: [NewsRound.News]) async -> [UNMutableNotificationContent] {
    let standing = await center.deliveredNotifications().map(\.request.content)
    return news.flatMap { one -> [UNMutableNotificationContent] in
      var lines = one.items.reversed().map { item in
        let line = content(one.office, tag: item.tag, title: item.title, url: item.url)
        line.body = item.body
        line.sound = item.sound ? .default : nil
        return line
      }
      if !one.more.isEmpty {
        let old = standing.first { name($0) == name(one.office.id, more) }
        let count = one.more.count + (old?.userInfo["count"] as? Int ?? 0)
        let title = word("news_more").replacingOccurrences(of: "{count}", with: "\(count)")
        let line = content(one.office, tag: more, title: title, url: "/")
        line.userInfo["count"] = count
        // One sound is enough.
        line.sound = one.items.isEmpty ? .default : nil
        lines.append(line)
      }
      return lines
    }
  }

  private static func content(_ office: NewsOffice, tag: String, title: String, url: String)
    -> UNMutableNotificationContent
  {
    let line = UNMutableNotificationContent()
    line.title = title
    line.subtitle = office.name ?? URL(string: office.address)?.host ?? office.address
    line.threadIdentifier = office.id
    line.userInfo = ["office": office.id, "tag": tag, "url": url]
    return line
  }

  /// Takes away what the offices say is over, what a new line replaces, and the general lines
  /// when `general`.
  static func clean(_ news: [NewsRound.News], general: Bool) async {
    let over = Set(
      news.flatMap { one in
        (one.gone + one.items.map(\.tag) + (one.more.isEmpty ? [] : [more]))
          .map { name(one.office.id, $0) }
      })
    let old = await center.deliveredNotifications().filter { line in
      name(line.request.content).map(over.contains) ?? (general && isGeneral(line.request))
    }
    // The extension's own line has a name that Apple gave it.
    if !old.isEmpty {
      center.removeDeliveredNotifications(withIdentifiers: old.map(\.request.identifier))
    }
  }

  /// The oldest first, so that the newest stands on top. It ends when they stand. It gives
  /// back the ids of `news` whose line iOS refused, by NewsOffice.id.
  static func add(
    _ contents: [UNMutableNotificationContent], of news: [NewsRound.News]
  ) async -> [String: Set<String>] {
    var refused: [String: Set<String>] = [:]
    for content in contents.reversed() {
      guard let name = name(content) else { continue }
      do {
        try await center.add(
          UNNotificationRequest(identifier: name, content: content, trigger: nil))
      } catch {
        for one in news {
          var ids = one.items.filter { self.name(one.office.id, $0.tag) == name }.map(\.id)
          if self.name(one.office.id, more) == name { ids += one.more }
          if !ids.isEmpty { refused[one.office.id, default: []].formUnion(ids) }
        }
      }
    }
    return refused
  }

  /// The general line of a wake-up, in the place of the older ones. It makes a sound only
  /// when no "New message" stood: an office that does not answer wakes the phone again and
  /// again.
  static func general(_ content: UNNotificationContent) async -> UNNotificationContent {
    let old = await center.deliveredNotifications().map(\.request)
      .filter { name($0.content) == nil && isGeneral($0) }
    center.removeDeliveredNotifications(withIdentifiers: old.map(\.identifier))
    guard old.contains(where: { $0.content.userInfo[isNothing] == nil }),
      let quiet = content.mutableCopy() as? UNMutableNotificationContent
    else { return content }
    quiet.sound = nil
    return quiet
  }

  /// When a wake-up has nothing to show: Apple shows a line for each one.
  static var nothing: UNNotificationContent {
    let content = UNMutableNotificationContent()
    content.title = word("news_nothing")
    content.userInfo = [isNothing: true]
    return content
  }

  private static let isNothing = "nothing"

  /// The newest of the offices' lines, without a sound. It leaves its old place.
  static func takeNewest() async -> UNMutableNotificationContent? {
    let ours = await center.deliveredNotifications().filter { name($0.request.content) != nil }
    guard let newest = ours.max(by: { $0.date < $1.date }),
      let content = newest.request.content.mutableCopy() as? UNMutableNotificationContent
    else { return nil }
    content.sound = nil
    center.removeDeliveredNotifications(withIdentifiers: [newest.request.identifier])
    return content
  }

  static func removeAll(of office: NewsOffice) async {
    let its = await center.deliveredNotifications()
      .filter { $0.request.content.userInfo["office"] as? String == office.id }
    center.removeDeliveredNotifications(withIdentifiers: its.map(\.request.identifier))
  }

  private static func isGeneral(_ request: UNNotificationRequest) -> Bool {
    request.identifier != reopen
  }

  private static func name(_ content: UNNotificationContent) -> String? {
    guard let office = content.userInfo["office"] as? String,
      let tag = content.userInfo["tag"] as? String
    else { return nil }
    return name(office, tag)
  }

  private static func name(_ office: String, _ tag: String) -> String { "\(office) \(tag)" }
}
