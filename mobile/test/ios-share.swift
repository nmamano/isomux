import Foundation

// What the share sheet's extension and the app keep of a share (mobile/ios/App/Share),
// on the Mac. These are the cases of ShareTest.java of Android, and which office opens
// by itself, which only the iPhone needs to choose. A share between two apps comes in the phone test (mobile/ios-ui-test/TestShares.swift).
//
//   cd mobile/ios/App
//   swiftc -o share Share/*.swift \
//     ../../test/ios-share.swift && ./share

private let ana = "https://office.example.com:443"
private let other = "https://other.example.com:443"
private let third = "https://third.example.com:443"

@main struct ShareTest {
  static func main() throws {
    for test in [
      eachOneWaitsForItsOfficeTheOldestFirst, ofOneMomentTheyHaveAnOrderToo,
      withNoOfficeTheyWaitForTheFirstOne, thePageGetsNameTypeSizeAndText,
      newOnesWaitWhileThePageReads, whatOnePageReadsHoldsNoOtherOfficeBack,
      aNewPageCanReadItAgain, anIdOfAnotherOfficeIsUnknown, thePartsMakeTheFile,
      noPartOfWhatIsNotThere, eachOneGoesAfterADay, notWhileThePageReadsIt, allGoWithTheirOffice,
      aNewStartKeepsACopyThatGoesOn, theAppGoesForTheNewestNewOne,
      anOlderOneComesWhenThePersonComesBack, anOlderOneWaitsForTheOpenOffice,
      anOfficeThatThePersonOpenedNeedsNoSecondTime, oneWithNoOfficeComesOnlyOnce,
      anOlderOneDoesNotInterrupt, nothingReplacesWhatThePersonChose,
    ] {
      Share.root = FileManager.default.temporaryDirectory
        .appendingPathComponent("share-test-\(UUID().uuidString)", isDirectory: true)
      try test()
      try? FileManager.default.removeItem(at: Share.root!)
    }
    print(faults == 0 ? "SHARE ok" : "SHARE \(faults) faults")
    exit(faults == 0 ? 0 : 1)
  }

  static func eachOneWaitsForItsOfficeTheOldestFirst() throws {
    equal(waits(ana), nil, "a new app")
    try share("one", ana, hoursAgo: 2)
    try share("two", other, hoursAgo: 1)
    try share("three", ana)
    // Its copy took longer.
    try share("zero", ana, hoursAgo: 3)
    equal(kept(), ["one", "three", "two", "zero"], "each one")
    // The page can say hello again, and it has the first one already.
    equal(waits(ana), "zero", "the oldest")
    equal(waits(ana), "zero", "the oldest again")
    equal(comes(ana), ["zero", "one", "three"], "one after the other")
    equal(kept(), ["two"], "that of the other office")
    equal(waits(other), "two", "for the other office")
  }

  /// Else the page would change what it asks about, while the person reads it.
  static func ofOneMomentTheyHaveAnOrderToo() throws {
    let now = Date()
    for id in ["d", "a", "e", "c", "b"] { try share(id, ana, at: now) }
    equal(comes(ana), ["a", "b", "c", "d", "e"], "of one moment")
  }

  static func withNoOfficeTheyWaitForTheFirstOne() throws {
    equal(Share.hasNoOffice, false, "a new app")
    try share("one", nil, hoursAgo: 2, files: [Data([7])])
    try share("two", nil, hoursAgo: 1)
    equal(Share.hasNoOffice, true, "with no office")
    // An office that is in the list, but was not open yet.
    try share("three", other)
    equal(Share.hasNoOffice, true, "with a newer one that has an office")
    equal(waits(ana), nil, "an office that is not open")
    Share.give(to: ana)
    equal(Share.hasNoOffice, false, "the first office")
    equal(waits(ana), "one", "the first office")
    equal(read("one", 0, 0)["data"] as? String, "Bw==", "the file of it")
    // They have an office now.
    Share.give(to: other)
    equal(comes(ana), ["one", "two"], "the first office has both")
    equal(comes(other), ["three"], "the other office")
  }

  static func thePageGetsNameTypeSizeAndText() throws {
    try share("one", ana, files: [Data(count: 3)])
    let wanted: NSDictionary = [
      "type": "share", "id": "one", "text": "text of one",
      "files": [["name": "file 0", "mime": "text/plain", "size": 3]],
    ]
    equal(NSDictionary(dictionary: Share.waiting(for: ana)!.message), wanted, "the message")
    let noText = Share(id: "two", office: nil, text: "", files: [], date: Date())
    equal(noText.message["text"] == nil, true, "no text")
  }

  static func newOnesWaitWhileThePageReads() throws {
    try share("one", ana, hoursAgo: 2, files: [Data([7])])
    Share.begin("one", of: ana)
    try share("two", ana, hoursAgo: 1)
    try share("three", ana)
    equal(waits(ana), nil, "while the page reads")
    equal(read("one", 0, 0)["data"] as? String, "Bw==", "the one it reads")
    Share.end("one", of: ana)
    equal(comes(ana), ["two", "three"], "after the end")
  }

  /// The next office can be too old to say hello, and the app must see that something
  /// waits for it.
  static func whatOnePageReadsHoldsNoOtherOfficeBack() throws {
    try share("one", ana, hoursAgo: 1)
    Share.begin("one", of: ana)
    try share("two", other)
    equal(waits(other), "two", "the other office")
    equal(waits(ana), nil, "the one that reads")
  }

  static func aNewPageCanReadItAgain() throws {
    try share("one", ana, hoursAgo: 1)
    Share.begin("one", of: ana)
    try share("two", ana)
    equal(waits(ana), nil, "while the page reads")
    Share.restart()
    equal(comes(ana), ["one", "two"], "a new page")
  }

  /// The id comes from the page.
  static func anIdOfAnotherOfficeIsUnknown() throws {
    try share("one", other, files: [Data([7])])
    for id in ["one", "none", "", "../shares/one", "."] {
      Share.begin(id, of: ana)
      equal(waits(other), "one", "\(id) begins")
      refuses(read(id, 0, 0), "another office's \(id)")
      Share.end(id, of: ana)
      equal(waits(other), "one", "\(id) ends")
    }
    let part = Share.read("one", of: other, file: 0, offset: 0)
    equal(part["data"] as? String, "Bw==", "its own office")
  }

  static func thePartsMakeTheFile() throws {
    let file = Data((0..<600 * 1024).map { _ in UInt8.random(in: 0...255) })
    try share("one", ana, files: [Data(), file])
    var all = Data()
    var parts = 0
    for _ in 1...10 {
      let part = read("one", 1, all.count)
      equal(part["type"] as? String, "share-part", "the type of a part")
      equal(part["id"] as? String, "one", "the id of a part")
      equal(part["file"] as? Int, 1, "the file of a part")
      equal(part["offset"] as? Int, all.count, "the offset of a part")
      let bytes = (part["data"] as? String).flatMap { Data(base64Encoded: $0) } ?? Data()
      equal((1...256 * 1024).contains(bytes.count), true, "a part of \(bytes.count)")
      all += bytes
      parts += 1
      if part["last"] as? Bool == true { break }
    }
    equal(all == file, true, "the whole file")
    equal(parts, 3, "parts")
    let empty = read("one", 0, 0)
    equal(empty["data"] as? String, "", "an empty file")
    equal(empty["last"] as? Bool, true, "an empty file")
  }

  static func noPartOfWhatIsNotThere() throws {
    try share("one", ana, files: [Data(count: 3), Data(count: 3)])
    // As a file that is too large: the page knows its size only.
    try FileManager.default.removeItem(
      at: Share.root!.appendingPathComponent("one").appendingPathComponent("1"))
    for (file, offset) in [(-1, 0), (2, 0), (1, 0), (0, -1), (0, 4)] {
      let part = read("one", file, offset)
      refuses(part, "file \(file), offset \(offset)")
      equal(part["id"] as? String, "one", "the id of what is not there")
      equal(part["file"] as? Int, file, "the file of what is not there")
      equal(part["offset"] as? Int, offset, "the offset of what is not there")
    }
  }

  static func eachOneGoesAfterADay() throws {
    try share("one", ana, hoursAgo: 23)
    try share("two", ana, hoursAgo: 25)
    try share("three", nil, hoursAgo: 25)
    equal(Share.hasNoOffice, false, "after 25 hours")
    equal(kept(), ["one"], "after 25 hours")
    equal(comes(ana), ["one"], "after 23 hours")
  }

  /// A large file can take the page over the end of the day.
  static func notWhileThePageReadsIt() throws {
    try share("one", ana, files: [Data([7])])
    Share.begin("one", of: ana)
    let file = Share.Item(name: "file 0", type: "text/plain", size: 1)
    let dayAgo = Date(timeIntervalSinceNow: -25 * 3_600)
    try Share(id: "one", office: ana, text: "", files: [file], date: dayAgo).put()
    try share("two", ana)
    equal(read("one", 0, 0)["data"] as? String, "Bw==", "while the page reads")
    Share.restart()
    equal(kept(), ["two"], "a new page")
  }

  /// The office leaves the app, or is too old to take them.
  static func allGoWithTheirOffice() throws {
    try share("one", ana, hoursAgo: 2)
    try share("two", other, hoursAgo: 1)
    try share("three", ana)
    Share.begin("one", of: ana)
    Share.forget(ana)
    equal(kept(), ["two"], "the other office's")
    equal(waits(other), "two", "the other office's")
  }

  /// The extension still copies files when the app starts, or iOS ended it in the middle.
  static func aNewStartKeepsACopyThatGoesOn() throws {
    try share("one", ana)
    Share.begin("one", of: ana)
    for id in ["goes on", "ended"] {
      try Data(count: 1).write(to: Share.make(id).appendingPathComponent("0"))
    }
    try FileManager.default.setAttributes(
      [.modificationDate: Date(timeIntervalSinceNow: -25 * 3_600)],
      ofItemAtPath: Share.root!.appendingPathComponent("ended").path)
    Share.sweep()
    equal(waits(ana), "one", "a new start")
    equal(kept(), ["goes on", "one"], "a new start")
  }

  // MARK: Which office opens by itself

  static func theAppGoesForTheNewestNewOne() throws {
    var turn = ShareTurn()
    equal(turn.next(open: nil, isFree: true)?.id, nil, "nothing waits")
    try share("one", other, hoursAgo: 2)
    try share("two", ana, hoursAgo: 1)
    try share("three", ana)
    equal(turn.next(open: nil, isFree: true)?.id, "three", "the newest")
    // The person can stay in a call, or leave the office with no answer: once is enough.
    equal(turn.next(open: other, isFree: true)?.id, nil, "the same ones")
    Share.forget(other)
    turn.wentAway()
    equal(turn.next(open: nil, isFree: true)?.id, nil, "the page asks about both")
    // From the share sheet over the app itself.
    try share("four", ana)
    equal(turn.next(open: ana, isFree: true)?.id, "four", "a new one")
    var newApp = ShareTurn()
    equal(newApp.next(open: nil, isFree: true)?.id, "four", "a new start")
  }

  static func anOlderOneComesWhenThePersonComesBack() throws {
    var turn = ShareTurn()
    try share("one", ana, hoursAgo: 3)
    try share("two", other, hoursAgo: 2)
    try share("three", third, hoursAgo: 1)
    equal(turn.next(open: nil, isFree: true)?.id, "three", "the newest")
    Share.end("three", of: third)
    // A question of iOS over the app is no return: the person still writes there.
    equal(turn.next(open: third, isFree: true)?.id, nil, "after a question of iOS")
    turn.wentAway()
    equal(turn.next(open: third, isFree: true)?.id, "one", "the oldest")
    Share.end("one", of: ana)
    equal(turn.next(open: ana, isFree: true)?.id, nil, "after another question")
    turn.wentAway()
    equal(turn.next(open: ana, isFree: true)?.id, "two", "the last one")
    turn.wentAway()
    equal(turn.next(open: other, isFree: true)?.id, nil, "no more")
  }

  static func anOlderOneWaitsForTheOpenOffice() throws {
    var turn = ShareTurn()
    try share("one", ana, hoursAgo: 1)
    try share("two", other)
    equal(turn.next(open: nil, isFree: true)?.id, "two", "the newest")
    turn.wentAway()
    equal(turn.next(open: other, isFree: true)?.id, nil, "while the page asks")
    Share.begin("two", of: other)
    turn.wentAway()
    equal(turn.next(open: other, isFree: true)?.id, nil, "while the page reads")
    // But a new one does not wait.
    try share("three", third)
    equal(turn.next(open: other, isFree: true)?.id, "three", "a new one")
    Share.end("two", of: other)
    // What waits for the third one holds nothing back.
    turn.wentAway()
    equal(turn.next(open: other, isFree: true)?.id, "one", "the open office has nothing")
  }

  static func anOfficeThatThePersonOpenedNeedsNoSecondTime() throws {
    var turn = ShareTurn()
    try share("one", ana, hoursAgo: 1)
    try share("two", other)
    equal(turn.next(open: nil, isFree: true)?.id, "two", "the newest")
    turn.opened(ana)
    Share.end("two", of: other)
    turn.wentAway()
    equal(turn.next(open: nil, isFree: true)?.id, nil, "the person was there")
    try share("three", ana)
    equal(turn.next(open: nil, isFree: true)?.id, "three", "a new one to it")
  }

  /// The first screen says that it waits.
  static func oneWithNoOfficeComesOnlyOnce() throws {
    var turn = ShareTurn()
    try share("one", nil, hoursAgo: 2)
    equal(turn.next(open: nil, isFree: true)?.id, "one", "a new one")
    turn.wentAway()
    equal(turn.next(open: nil, isFree: true)?.id, nil, "the same one")
    try share("two", nil, hoursAgo: 1)
    try share("three", ana)
    equal(turn.next(open: nil, isFree: true)?.id, "three", "the newest")
    Share.end("three", of: ana)
    turn.wentAway()
    equal(turn.next(open: ana, isFree: true)?.id, nil, "no office to open")
  }

  static func anOlderOneDoesNotInterrupt() throws {
    var turn = ShareTurn()
    try share("one", ana, hoursAgo: 1)
    try share("two", other)
    equal(turn.next(open: nil, isFree: true)?.id, "two", "the newest")
    Share.end("two", of: other)
    // A call, or a sign-in whose code is in another app.
    turn.wentAway()
    equal(turn.next(open: other, isFree: false)?.id, nil, "a call")
    equal(turn.next(open: other, isFree: true)?.id, nil, "the call ended, with no return")
    try share("three", third)
    equal(turn.next(open: other, isFree: false)?.id, "three", "a new one asks")
    Share.end("three", of: third)
    turn.wentAway()
    equal(turn.next(open: third, isFree: true)?.id, "one", "the next return")
  }

  /// With a link, or "Offices" in the menu of the app's icon.
  static func nothingReplacesWhatThePersonChose() throws {
    try share("one", ana, hoursAgo: 1)
    try share("two", other)
    // A link can start the app, and each share is new to it then.
    var turn = ShareTurn()
    turn.personChose()
    equal(turn.next(open: nil, isFree: true)?.id, nil, "a start by a link")
    turn.wentAway()
    equal(turn.next(open: nil, isFree: true)?.id, "one", "the next return")
    turn.wentAway()
    try share("three", third)
    turn.personChose()
    equal(turn.next(open: nil, isFree: true)?.id, nil, "a return by a link")
    turn.wentAway()
    equal(turn.next(open: nil, isFree: true)?.id, "two", "the return after it")
    // "Offices" inside the app is no return.
    turn.personChose()
    try share("four", ana)
    equal(turn.next(open: nil, isFree: true)?.id, "four", "a new one after the list")
  }

  // MARK: Helpers

  /// As the extension: first the files, then put().
  static func share(
    _ id: String, _ office: String?, hoursAgo: Double = 0, at date: Date? = nil,
    files: [Data] = []
  ) throws {
    let folder = try Share.make(id)
    var items: [Share.Item] = []
    for (at, file) in files.enumerated() {
      try file.write(to: folder.appendingPathComponent("\(at)"))
      items.append(Share.Item(name: "file \(at)", type: "text/plain", size: file.count))
    }
    let date = date ?? Date(timeIntervalSinceNow: -hoursAgo * 3_600)
    try Share(id: id, office: office, text: "text of \(id)", files: items, date: date).put()
  }

  static func waits(_ office: String) -> String? { Share.waiting(for: office)?.id }

  /// The office's page asks for the agent of each one that comes.
  static func comes(_ office: String) -> [String] {
    var ids: [String] = []
    while let id = waits(office), ids.count < 10 {
      ids.append(id)
      Share.end(id, of: office)
    }
    return ids
  }

  static func kept() -> [String] {
    ((try? FileManager.default.contentsOfDirectory(atPath: Share.root!.path)) ?? []).sorted()
  }

  static func read(_ id: String, _ file: Int, _ offset: Int) -> [String: Any] {
    Share.read(id, of: ana, file: file, offset: offset)
  }

  static func refuses(_ part: [String: Any], _ what: String) {
    equal(part["error"] as? Bool, true, what)
    equal(part["data"] == nil, true, what)
  }

  nonisolated(unsafe) static var faults = 0

  static func equal<Value: Equatable>(
    _ got: Value, _ wanted: Value, _ what: String, line: Int = #line
  ) {
    if got == wanted { return }
    faults += 1
    print("FAULT line \(line), \(what): \(got), not \(wanted)")
  }
}
