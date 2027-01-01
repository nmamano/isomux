import Foundation

// One question of the iPhone to its offices, at a wake-up or in the app
// (mobile/ios/App/News), with offices that the test answers for. What the lines look
// like, and that iOS starts the extension, needs a phone.
//
//   cd mobile/ios/App
//   swiftc -o news News/NewsStore.swift News/NewsRound.swift News/NewsPost.swift \
//     Share/OfficeStore.swift ../../test/ios-news.swift && ./news

private typealias Answers = [String: NewsAnswer]

@main struct NewsTest {
  static func main() async {
    // It needs no store, and takes 20 seconds.
    async let end: Void = itEndsWhenEveryOfficeSleeps()
    for test in [
      aSleepingOfficeHoldsUpNoOther, anOlderAnswerMovesNothingBack,
      whatANewerQuestionTookIsNoMissingAnswer, onlyWhatThePhoneHasNotShownIsNew,
      nothingOfAnOfficeThatWasTurnedOff, nothingIsSavedBeforeTheLinesStand,
      whatThePhoneRefusesIsNotSaved,
      aBusyStoreOrABrokenFileMeansNotNow,
    ] {
      NewsStore.folder = FileManager.default.temporaryDirectory
        .appendingPathComponent("news-test-\(UUID().uuidString)", isDirectory: true)
      await test()
      try? FileManager.default.removeItem(at: NewsStore.folder!)
    }
    await end
    print(faults == 0 ? "NEWS ok" : "NEWS \(faults) faults")
    exit(faults == 0 ? 0 : 1)
  }

  // The open app once held the store for 18 seconds while one office slept, and a
  // message of the other one came a minute late.
  static func aSleepingOfficeHoldsUpNoOther() async {
    let (a, b) = await two()
    let told = Told()
    let app = Task { () -> NewsRound.Result? in
      let round = NewsRound(ask: { office, _, _ in
        if office.id == b.id { try? await Task.sleep(nanoseconds: 5_000_000_000) }
        return office.id == b.id ? nil : said([])
      })
      guard let question = await round.begin() else { return nil }
      return await round.finish(question, await round.answers(question)) { _ in [:] }
    }
    try? await Task.sleep(nanoseconds: 300_000_000)
    let started = Date()
    let wakeUp = NewsRound(ask: { office, have, isLast in
      if isLast { await told.add(office.id, have) }
      if office.id == b.id { try? await Task.sleep(nanoseconds: 5_000_000_000) }
      return office.id == b.id ? nil : said(isLast ? [] : ["1"])
    })
    guard let question = await wakeUp.begin() else {
      return equal("busy", "free", "the store while the app asks")
    }
    let result = await wakeUp.finish(question, await wakeUp.answers(question)) { _ in [:] }
    equal(Date().timeIntervalSince(started) < 4, true, "the wake-up waits for no sleeper")
    equal(news(result, a), ["1"], "the message of the other office")
    equal(result?.isWhole, false, "one office is missing")
    await wakeUp.tell(result!)
    equal(await told.all, [[a.id, "1"]], "only the office with news hears of it")
    equal(news(await app.value, a), [], "the app's older answer")
    equal(NewsStore.read()?.places[a.id]?.shown, ["1"], "what the phone has")
  }

  static func anOlderAnswerMovesNothingBack() async {
    let (a, _) = await two()
    let (first, second) = (await begin(), await begin())
    equal(news(await finish(second, [a.id: said(["1", "2"])]), a), ["1", "2"], "the newer one")
    equal(news(await finish(first, [a.id: said(["1"])]), a), [], "the older one")
    equal(NewsStore.read()?.places[a.id]?.untold, ["1", "2"], "what the office hears next")
  }

  // The app opens during a wake-up, and its question gets the news. The wake-up must
  // not say "New message": it has nothing that the phone does not show.
  static func whatANewerQuestionTookIsNoMissingAnswer() async {
    let (a, b) = await two()
    let (first, second) = (await begin(), await begin())
    let all = [a.id: said(["1"]), b.id: said([])]
    equal(await finish(second, all)?.isWhole, true, "the newer one")
    equal(await finish(first, all)?.isWhole, true, "the older one")
  }

  static func onlyWhatThePhoneHasNotShownIsNew() async {
    let (a, _) = await two()
    _ = await finish(await begin(), [a.id: said(["1", "2"])])
    let result = await finish(await begin(), [a.id: said(["2", "3"], more: ["0", "1"])])
    equal(news(result, a), ["3"], "the items")
    equal(result?.news.first?.more, ["0"], "what it counts")
    // Also what it only counted: else the office wakes the phone for it again.
    let untold = NewsStore.read()?.places[a.id]?.untold
    equal(Set(untold ?? []), ["0", "1", "2", "3"], "what the office hears next")
  }

  static func nothingOfAnOfficeThatWasTurnedOff() async {
    let (a, b) = await two()
    let question = await begin()
    _ = await NewsStore.change { store in
      store.offices.removeAll { $0.id == a.id }
      store.places[a.id] = nil
    }
    let result = await finish(question, [a.id: said(["1"]), b.id: said(["2"])])
    equal(news(result, a), [], "the office that is off")
    equal(news(result, b), ["2"], "the other one")
    equal(NewsStore.read()?.places[a.id] == nil, true, "nothing stays of it")
  }

  // Else a phone that dies in between has the message nowhere.
  static func nothingIsSavedBeforeTheLinesStand() async {
    let (a, _) = await two()
    let round = NewsRound(ask: { _, _, _ in nil })
    let question = await begin()
    var meanwhile: [String]? = ["not asked"]
    _ = await round.finish(question, [a.id: said(["1"])]) { _ in
      meanwhile = NewsStore.read()?.places[a.id]?.shown
      return [:]
    }
    equal(meanwhile, nil, "while the lines come")
    equal(NewsStore.read()?.places[a.id]?.shown, ["1"], "after them")
  }

  // Else the office drops an item that stands nowhere. The two offices use the same id.
  static func whatThePhoneRefusesIsNotSaved() async {
    let (a, b) = await two()
    let all = [a.id: said(["1", "2"], more: ["3", "4"]), b.id: said(["1"])]
    let told = Told()
    let round = NewsRound(ask: { office, have, _ in
      await told.add(office.id, have.sorted())
      return nil
    })
    let result = await finish(await begin(), all, refused: [a.id: ["1", "3", "4"]])
    await round.tell(result!)
    let heard = await told.all.sorted { $0[0] == a.id && $1[0] != a.id }
    equal(heard, [[a.id, "2"], [b.id, "1"]], "what the offices hear")
    let next = await finish(await begin(), all)
    equal(news(next, a), ["1"], "the refused item comes again")
    equal(next?.news.first?.more, ["3", "4"], "what the refused line counted comes again")
    equal(news(next, b), [], "the other office's item stands")
  }

  static func aBusyStoreOrABrokenFileMeansNotNow() async {
    let (a, _) = await two()
    let round = NewsRound(ask: { _, _, _ in nil })
    let question = await begin()
    let lock = await NewsLock.take()
    var isShown = false
    let busy = await round.finish(question, [a.id: said(["1"])]) { _ in
      isShown = true
      return [:]
    }
    equal(busy == nil && !isShown, true, "nothing shows without the store")
    lock?.release()
    equal(news(await finish(question, [a.id: said(["1"])]), a), ["1"], "it is free again")
    try? Data("{".utf8).write(to: NewsStore.folder!.appendingPathComponent("news.json"))
    equal(await round.begin() == nil, true, "a file that nobody can read is no empty one")
  }

  static func itEndsWhenEveryOfficeSleeps() async {
    let round = NewsRound(ask: { _, _, _ in
      try? await Task.sleep(nanoseconds: 60_000_000_000)
      return nil
    })
    let office = NewsOffice.make("https://a:443", address: "https://a", name: nil)
    let started = Date()
    let answers = await round.answers(.init(number: 1, offices: [office], places: [:]))
    equal(answers.isEmpty && Date().timeIntervalSince(started) < 25, true, "the end of its time")
  }

  // MARK: Helpers

  private static func two() async -> (NewsOffice, NewsOffice) {
    let a = NewsOffice.make("https://a:443", address: "https://a", name: "A")
    let b = NewsOffice.make("https://b:443", address: "https://b", name: "B")
    _ = await NewsStore.change { $0.offices = [a, b] }
    return (a, b)
  }

  private static func begin() async -> NewsRound.Question {
    await NewsRound(ask: { _, _, _ in nil }).begin()!
  }

  private static func finish(
    _ question: NewsRound.Question, _ answers: Answers, refused: [String: Set<String>] = [:]
  ) async -> NewsRound.Result? {
    await NewsRound(ask: { _, _, _ in nil }).finish(question, answers) { _ in refused }
  }

  private static func news(_ result: NewsRound.Result?, _ office: NewsOffice) -> [String] {
    result?.news.first { $0.office.id == office.id }?.items.map(\.id) ?? []
  }

  private static func said(_ ids: [String], more: [String] = []) -> NewsAnswer {
    NewsAnswer(
      items: ids.map { .init(id: $0, tag: "tag \($0)", title: $0, body: "", url: "/", sound: true) },
      more: more, gone: [])
  }

  private actor Told {
    var all: [[String]] = []
    func add(_ office: String, _ have: [String]) { all.append([office] + have) }
  }

  nonisolated(unsafe) private static var faults = 0

  private static func equal<Value: Equatable>(_ is_: Value, _ wanted: Value, _ what: String) {
    if is_ == wanted { return }
    faults += 1
    print("\(what): \(is_), not \(wanted)")
  }
}
