import Foundation

/// The office's answer (PhoneNewsRes in shared/contract-shapes/integrations.ts).
struct NewsAnswer: Decodable, Equatable {
  struct Item: Decodable, Equatable {
    let id: String
    let tag: String
    let title: String
    let body: String
    let url: String
    let sound: Bool
  }

  let items: [Item]
  /// Items whose text is gone: the phone shows how many.
  let more: [String]
  /// The tags of lines that go from the phone.
  let gone: [String]
}

/// One question to all offices. The lock is held before it and after it, never during it:
/// an office that sleeps would hold up the wake-up of another one.
struct NewsRound {
  struct Question {
    let number: Int
    let offices: [NewsOffice]
    let places: [String: NewsStore.Place]
  }

  /// What is new on this phone from one office.
  struct News: Equatable {
    let office: NewsOffice
    var items: [NewsAnswer.Item]
    /// The ids of those that it only counts.
    let more: [String]
    let gone: [String]
  }

  struct Result {
    /// What the lines show. The newest item of an office is its last one.
    let news: [News]
    /// No office is left that may have news which the phone does not show.
    let isWhole: Bool
  }

  static let longest: TimeInterval = 20
  /// After the first office with news.
  static let restOfWait: TimeInterval = 2
  private static let mostShown = 1_000

  /// Asks one office. The tests give their own.
  var ask: (NewsOffice, _ have: [String], _ isLast: Bool) async -> NewsAnswer? = NewsRound.post

  /// Nil: not now.
  func begin() async -> Question? {
    await NewsStore.change { store in
      if store.offices.isEmpty { return Question(number: 0, offices: [], places: [:]) }
      store.questions += 1
      return Question(number: store.questions, offices: store.offices, places: store.places)
    }
  }

  /// All offices at the same time. It ends 2 seconds after the first one with news, and
  /// after 20 seconds in any case.
  func answers(_ question: Question) async -> [String: NewsAnswer] {
    await withTaskGroup(of: (String, NewsAnswer)?.self) { group in
      for office in question.offices {
        let place = question.places[office.id] ?? .init()
        group.addTask {
          await ask(office, place.untold, false).map { (office.id, $0) }
        }
      }
      let started = Date()
      var end = started.addingTimeInterval(Self.longest)
      func ring(after seconds: TimeInterval) {
        group.addTask {
          try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
          return nil
        }
      }
      ring(after: Self.longest)
      var all: [String: NewsAnswer] = [:]
      var left = question.offices.count
      var hasNews = false
      while left > 0, let next = await group.next() {
        if let (id, answer) = next {
          all[id] = answer
          left -= 1
          let shown = Set(question.places[id]?.shown ?? [])
          let isNew = (answer.items.map(\.id) + answer.more).contains { !shown.contains($0) }
          if isNew, !hasNews {
            hasNews = true
            end = min(end, Date().addingTimeInterval(Self.restOfWait))
            ring(after: Self.restOfWait)
          }
        } else if Date() >= end {
          break
        } else {
          // An office gave no answer.
          left -= 1
        }
      }
      group.cancelAll()
      return all
    }
  }

  /// Shows what is new and then saves that it did. `show` ends when the lines stand, and gives
  /// back the ids that iOS refused, by NewsOffice.id: the next question brings them again.
  /// When it dies in between, the same lines come again under the same names. Nil: not now, and
  /// then nothing was shown or saved.
  func finish(
    _ question: Question, _ answers: [String: NewsAnswer],
    show: (Result) async -> [String: Set<String>]
  ) async -> Result? {
    guard let lock = await NewsLock.take() else { return nil }
    defer { lock.release() }
    guard var store = NewsStore.read(), !Task.isCancelled else { return nil }
    var news: [News] = []
    var isWhole = true
    for asked in question.offices {
      var place = store.places[asked.id] ?? .init()
      // It was turned off, or a newer question had its answer first, with all that this
      // one could have.
      guard let office = store.offices.first(where: { $0.id == asked.id }),
        place.question < question.number
      else { continue }
      guard let answer = answers[asked.id] else {
        isWhole = false
        continue
      }
      let shown = Set(place.shown)
      news.append(
        News(
          office: office, items: answer.items.filter { !shown.contains($0.id) },
          more: answer.more.filter { !shown.contains($0) }, gone: answer.gone))
      let has = answer.items.map(\.id) + answer.more
      place.shown = Array((place.shown.filter { !has.contains($0) } + has).suffix(Self.mostShown))
      place.untold = has
      place.question = question.number
      store.places[asked.id] = place
    }
    let result = Result(news: news, isWhole: isWhole)
    for (office, refused) in await show(result) {
      store.places[office]?.shown.removeAll(where: refused.contains)
      store.places[office]?.untold.removeAll(where: refused.contains)
    }
    return (try? store.write()) == nil ? nil : result
  }

  /// "I have it": the offices stop keeping what the phone showed. After the lock, and for 3
  /// seconds at most. What it does not reach, the next question says.
  func tell(_ result: Result) async {
    guard let store = NewsStore.read() else { return }
    await withTaskGroup(of: Bool.self) { group in
      var left = 0
      for news in result.news {
        guard let has = store.places[news.office.id]?.untold, !has.isEmpty else { continue }
        left += 1
        group.addTask {
          _ = await ask(news.office, has, true)
          return false
        }
      }
      group.addTask {
        try? await Task.sleep(nanoseconds: 3_000_000_000)
        return true
      }
      while left > 0, let isOver = await group.next(), !isOver { left -= 1 }
      group.cancelAll()
    }
  }
}
