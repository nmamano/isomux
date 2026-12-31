import CryptoKit
import XCTest

// Isomux in the share sheet of other apps. What the app keeps of a share has its own
// test, mobile/test/ios-share.swift.

/// Apple lets the share sheet's screen not open the app, so the person does. What they
/// shared waits until the page of its office has read it.
final class SharesFromOtherApps: ShareTest {
  func testSharesFromOtherApps() {
    // With no office yet, each one waits for the first one.
    for kind in ["Text", "Link"] {
      shareFromSafari(kind)
      isTaken(in: safari)
    }
    startApp()
    see(words("mobile.share.waits"))
    screenshot("8-no-office")
    opensTheOffice()
    hears("shared, Look at this")
    // A new page hears of it again, until one has read it. Then the next one comes.
    let link = "shared, \(door)/to-share"
    tap("Load again")
    hears("shared, Look at this")
    XCTAssertFalse(said(link).exists, "both come at once")
    tap("Done")
    hears(link)
    tap("Done")
    tap("Load again")
    hears("heard hello")
    Thread.sleep(forTimeInterval: 3)
    for text in ["shared, Look at this", link] {
      XCTAssertFalse(said(text).exists, "the page hears of it after its end")
    }

    // With one office there is no choice. A text file is a file, not a text.
    shareFromSafari("Files")
    isTaken(in: safari)
    app.activate()
    hears(
      "shared, notes.json application/json 2, paper.pdf application/pdf 8, "
        + "small.txt text/plain 600000")
    tap("Read")
    hears("notes.json: \(hash(Data("{}".utf8)))")
    hears("small.txt: \(hash(Data((0..<600_000).map { UInt8($0 % 251) })))")
    tap("Done")

    // With two, the person chooses. Cancel gives it to no one.
    leaveByButton()
    press("mobile.addOffice")
    look(older)
    see("Older office")
    press("mobile.open")
    settles()
    shareFromSafari("Text")
    XCTAssertTrue(row(older).waitForExistence(timeout: 60), "no choice of an office")
    XCTAssertTrue(row(sharing).exists, "not each office")
    screenshot("8-choose")
    safari.buttons["Cancel"].firstMatch.tap()
    XCTAssertTrue(row(older).waitForNonExistence(timeout: 30), "Cancel does not end it")
    // The app opens the office of the newest one. When the person comes back to the app,
    // it opens the other one, which does not know "share".
    choose(older)
    choose(sharing)
    app.activate()
    hears("shared, Look at this")
    tap("Done")
    // With a link, the person comes for that office and not for the other one.
    goesHome()
    open(sharing)
    finds("Share office", sharing)
    Thread.sleep(forTimeInterval: 5)
    finds("Share office", sharing)
    press("mobile.open")
    hears("heard hello")
    goesHome()
    app.activate()
    isTooOld()
    choose(sharing)
    app.activate()
    hears("shared, Look at this")

    // It waits for a locked office, but not for a page that says nothing.
    _ = ask("/share/locked")
    tap("Load again")
    see("locked")
    Thread.sleep(forTimeInterval: 25)
    XCTAssertFalse(tooOld.exists, "a locked office is not too old")
    _ = ask("/share/open")
    leaveByButton()
    pick(sharing)
    hears("shared, Look at this")
    _ = ask("/share/silent")
    tap("Load again")
    see("silent")
    isTooOld()
  }

  private func hash(_ bytes: Data) -> String {
    SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
  }

  // MARK: The other apps

  /// A page of the door has a button for each kind.
  private func shareFromSafari(_ kind: String) {
    XCUIDevice.shared.system.open(URL(string: "\(door)/to-share")!)
    let button = safari.webViews.buttons[kind].firstMatch
    XCTAssertTrue(button.waitForExistence(timeout: 90), "no page in Safari")
    waitUntilStill(button)
    // Safari can put a tip over its page, and that takes the first tap.
    let tip = safari.buttons["xmark.circle.fill"].firstMatch
    let sheet = safari.otherElements["ActivityListView"].firstMatch
    for _ in 1...3 where !sheet.exists {
      if tip.exists { tip.tap() }
      button.tap()
      _ = sheet.waitForExistence(timeout: 20)
    }
    XCTAssertTrue(sheet.exists, "no share sheet")
    pickIsomux(in: safari)
  }

  // MARK: Our screen in the sheet

  private func row(_ office: String) -> XCUIElement { safari.staticTexts[office].firstMatch }

  private func choose(_ office: String) {
    shareFromSafari("Text")
    XCTAssertTrue(row(office).waitForExistence(timeout: 60), "no choice of an office")
    row(office).tap()
    isTaken(in: safari)
  }

  // MARK: The app

  private func goesHome() {
    XCUIDevice.shared.press(.home)
    XCTAssertTrue(app.wait(for: .runningBackgroundSuspended, timeout: 30)
      || app.state == .runningBackground, "the app stays in front")
  }

  private var tooOld: XCUIElement {
    app.alerts.staticTexts[words("mobile.share.tooOld")].firstMatch
  }

  private func isTooOld() {
    XCTAssertTrue(tooOld.waitForExistence(timeout: 60), "the app does not say too old")
    screenshot("8-too-old")
    app.alerts.buttons[words("mobile.report.close")].firstMatch.tap()
    XCTAssertTrue(tooOld.waitForNonExistence(timeout: 30))
  }
}

/// No agent reads the format of an iPhone's photos, so they come as JPEG.
final class SharesPhotos: ShareTest {
  func testSharesPhotos() {
    startApp()
    opensTheOffice()
    shareTwoPhotos()
    isTaken(in: photos)
    app.activate()
    let two = app.webViews.staticTexts.matching(
      NSPredicate(
        format: "label MATCHES %@",
        #"shared, \S.* image/jpeg [1-9]\d{3,}, \S.* image/jpeg [1-9]\d{3,}"#)
    ).firstMatch
    XCTAssertTrue(two.waitForExistence(timeout: 60), "not two photos")
    print("PHOTOS \(two.label)")
    tap("Read")
    let read = app.webViews.staticTexts.matching(
      NSPredicate(format: "label MATCHES %@", #".*: [0-9a-f]{64}"#)
    ).firstMatch
    XCTAssertTrue(read.waitForExistence(timeout: 60), "the page does not read a photo")
  }

  /// The two newest ones, which the door puts there.
  private func shareTwoPhotos() {
    XCTAssertEqual(ask("/iphone/photo"), "added")
    XCTAssertEqual(ask("/iphone/photo"), "added")
    photos.launch()
    let all = photos.images.matching(NSPredicate(format: "label BEGINSWITH 'Photo'"))
    // Photos can first say what is new, over the photos.
    let next = photos.buttons.matching(
      NSPredicate(format: "label IN %@", ["Continue", "Not Now", "Get Started"])
    ).firstMatch
    for _ in 1...4 where next.waitForExistence(timeout: 10) { next.tap() }
    XCTAssertTrue(all.firstMatch.waitForExistence(timeout: 60), "Photos shows no photo")
    // Some time later, Photos asks whether it may send notifications.
    if phone.alerts.firstMatch.waitForExistence(timeout: 20) { phoneAsks("Allow") }
    waitUntilStill(all.firstMatch)
    photos.buttons["Select"].firstMatch.tap()
    // Photos can cover its photos with their group, and a tap on the photo itself then fails.
    for one in all.allElementsBoundByIndex.suffix(2) {
      one.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
    }
    screenshot("8-photos")
    let share = photos.buttons["Share"].firstMatch
    XCTAssertTrue(share.waitForExistence(timeout: 30), "Photos has no Share")
    waitUntilStill(share)
    share.tap()
    pickIsomux(in: photos)
  }
}

class ShareTest: OfficeTest {
  let sharing = "http://localhost:4179"
  let safari = XCUIApplication(bundleIdentifier: "com.apple.mobilesafari")
  let photos = XCUIApplication(bundleIdentifier: "com.apple.mobileslideshow")

  override func setUp() {
    super.setUp()
    _ = ask("/share/open")
  }

  override func tearDown() {
    if let run = testRun, run.totalFailureCount > 0 {
      for one in [safari, photos] where one.state == .runningForeground {
        print(one.debugDescription)
      }
    }
    super.tearDown()
  }

  func opensTheOffice() {
    look(sharing)
    see("Share office")
    press("mobile.open")
    consent()
  }

  /// The sheet's row of apps shows the first ones only.
  func pickIsomux(in sheet: XCUIApplication) {
    let isomux = sheet.cells["Isomux"].firstMatch
    let apps = sheet.cells.matching(
      NSPredicate(format: "label IN %@", ["Reminders", "Messages", "Mail", "News", "More"])
    ).firstMatch
    for _ in 1...5 {
      if isomux.waitForExistence(timeout: 15), isomux.isHittable { break }
      if apps.exists { apps.swipeLeft() }
    }
    screenshot("8-sheet")
    XCTAssertTrue(isomux.exists, "the share sheet has no Isomux")
    isomux.tap()
  }

  /// It says to open the app, and shows nothing else.
  func isTaken(in sheet: XCUIApplication) {
    let last = sheet.staticTexts[words("mobile.share.openApp")].firstMatch
    XCTAssertTrue(last.waitForExistence(timeout: 60), "the sheet does not take it")
    XCTAssertFalse(sheet.staticTexts[sharing].exists, "the offices are still there")
    screenshot("8-taken")
    sheet.buttons["Done"].firstMatch.tap()
    XCTAssertTrue(last.waitForNonExistence(timeout: 30), "Done does not end it")
  }
}
