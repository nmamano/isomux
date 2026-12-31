import Foundation

// What the share sheet's extension and the app keep of a share (mobile/ios/App/Share),
// on the Mac. These are the cases of ShareTest.java of Android. A share between two
// apps comes in the phone test (mobile/ios-ui-test/TestShares.swift).
//
//   cd mobile/ios/App
//   swiftc -o share Share/*.swift \
//     ../../test/ios-share.swift && ./share

private let ana = "https://office.example.com:443"
private let other = "https://other.example.com:443"

@main struct ShareTest {
  static func main() throws {
    for test in [
      onlyTheNewestWaitsAndOnlyForItsOffice, withNoOfficeItWaitsForTheFirstOne,
      thePageGetsNameTypeSizeAndText, aNewOneWaitsWhileThePageReads, aNewPageCanReadItAgain,
      anIdOfAnotherOfficeIsUnknown, thePartsMakeTheFile, noPartOfWhatIsNotThere, itGoesAfterADay,
      itGoesWithItsOffice, aNewStartKeepsACopyThatGoesOn,
    ] {
      Share.root = FileManager.default.temporaryDirectory
        .appendingPathComponent("share-test-\(UUID().uuidString)", isDirectory: true)
      try test()
      try? FileManager.default.removeItem(at: Share.root!)
    }
    print(faults == 0 ? "SHARE ok" : "SHARE \(faults) faults")
    exit(faults == 0 ? 0 : 1)
  }

  static func onlyTheNewestWaitsAndOnlyForItsOffice() throws {
    equal(Share.newest(), nil, "a new app")
    try share("one", ana, hoursAgo: 1)
    equal(waits(ana), "one", "for its office")
    equal(waits(other), nil, "for another office")
    try share("two", other)
    equal(waits(ana), nil, "the older one")
    equal(waits(other), "two", "the newer one")
    equal(kept(), ["two"], "only the newest")
  }

  static func withNoOfficeItWaitsForTheFirstOne() throws {
    try share("one", nil, files: [Data([7])])
    equal(Share.newest()?.id, "one", "with no office")
    equal(waits(ana), nil, "an office that is not open")
    Share.give(to: ana)
    equal(waits(ana), "one", "the first office")
    equal(read("one", 0, 0)["data"] as? String, "Bw==", "the file of it")
    Share.give(to: other)
    equal(waits(ana), "one", "it has an office now")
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

  static func aNewOneWaitsWhileThePageReads() throws {
    try share("one", ana, hoursAgo: 2, files: [Data([7])])
    Share.begin("one", of: ana)
    try share("two", ana, hoursAgo: 1)
    try share("three", ana)
    equal(waits(ana), nil, "while the page reads")
    equal(kept(), ["one", "three"], "the one it reads and the newest")
    equal(read("one", 0, 0)["data"] as? String, "Bw==", "the one it reads")
    Share.end("one", of: ana)
    equal(waits(ana), "three", "after the end")
    equal(kept(), ["three"], "after the end")
  }

  static func aNewPageCanReadItAgain() throws {
    try share("one", ana, hoursAgo: 1)
    Share.begin("one", of: ana)
    equal(waits(ana), nil, "while the page reads")
    Share.restart()
    equal(waits(ana), "one", "a new page")
    // But not when a newer one came.
    Share.begin("one", of: ana)
    try share("two", ana)
    Share.restart()
    equal(waits(ana), "two", "a new page, with a newer one")
    equal(kept(), ["two"], "a new page, with a newer one")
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

  static func itGoesAfterADay() throws {
    try share("one", ana, hoursAgo: 23)
    equal(waits(ana), "one", "after 23 hours")
    Share.end("one", of: ana)
    try share("two", ana, hoursAgo: 25)
    equal(waits(ana), nil, "after 25 hours")
    Share.restart()
    equal(kept(), [], "after 25 hours")
  }

  static func itGoesWithItsOffice() throws {
    try share("one", ana, hoursAgo: 1)
    Share.forget(other)
    equal(waits(ana), "one", "another office goes")
    Share.begin("one", of: ana)
    try share("two", other)
    Share.forget(ana)
    equal(kept(), ["two"], "its office goes")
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

  // MARK: Helpers

  /// As the extension: first the files, then put().
  static func share(
    _ id: String, _ office: String?, hoursAgo: Double = 0, files: [Data] = []
  ) throws {
    let folder = try Share.make(id)
    var items: [Share.Item] = []
    for (at, file) in files.enumerated() {
      try file.write(to: folder.appendingPathComponent("\(at)"))
      items.append(Share.Item(name: "file \(at)", type: "text/plain", size: file.count))
    }
    let date = Date(timeIntervalSinceNow: -hoursAgo * 3_600)
    try Share(id: id, office: office, text: "text of \(id)", files: items, date: date).put()
  }

  static func waits(_ office: String) -> String? { Share.waiting(for: office)?.id }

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
