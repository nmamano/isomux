import UserNotifications

/// Apple starts it for each push of our server, which says only "wake up"
/// (wake-server/README.md). It gives one content, in the place of the push's own, and adds
/// lines beside it.
final class NewsService: UNNotificationServiceExtension {
  private let guardian = NSLock()
  private var give: ((UNNotificationContent) -> Void)?
  /// What shows when the time is over.
  private var best = UNNotificationContent()
  private var work: Task<Void, Never>?

  override func didReceive(
    _ request: UNNotificationRequest,
    withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
  ) {
    best = request.content
    give = contentHandler
    NewsRefresh.request()
    work = Task {
      let general = await NewsLines.general(request.content)
      keep(general)
      finish(await line() ?? general)
    }
  }

  /// After about 30 seconds.
  override func serviceExtensionTimeWillExpire() {
    work?.cancel()
    guardian.lock()
    let content = best
    guardian.unlock()
    finish(content)
  }

  /// Nil: the general line stays, and the office wakes the phone again.
  private func line() async -> UNNotificationContent? {
    let round = NewsRound()
    guard let question = await round.begin(), !question.offices.isEmpty else { return nil }
    let answers = await round.answers(question)
    var mine: UNNotificationContent?
    let result = await round.finish(question, answers) { result in
      let lines = await NewsLines.contents(result.news)
      await NewsLines.clean(result.news, general: !lines.isEmpty || result.isWhole)
      var refused: [String: Set<String>] = [:]
      if let newest = lines.first {
        refused = await NewsLines.add(Array(lines.dropFirst()), of: result.news)
        mine = newest
      } else if result.isWhole {
        // A refresh, or the wake-up of another office, took the item a moment before.
        mine = await NewsLines.takeNewest() ?? NewsLines.nothing
      }
      if let mine { self.keep(mine) }
      return refused
    }
    if let result { await round.tell(result) }
    return result == nil ? nil : mine
  }

  private func keep(_ content: UNNotificationContent) {
    guardian.lock()
    best = content
    guardian.unlock()
  }

  /// iOS can put the extension to sleep right after it.
  private func finish(_ content: UNNotificationContent) {
    guardian.lock()
    let give = self.give
    self.give = nil
    guardian.unlock()
    give?(content)
  }
}
