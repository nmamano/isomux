import XCTest

/// A file that the person saves goes to the share sheet, and the office stays. Files to
/// attach need nothing of ours: WebKit has the picker.
final class SavesFiles: OfficeTest {
  private let files = "http://localhost:4180"
  private var sheet: XCUIElement { app.otherElements["ActivityListView"].firstMatch }

  func testSavesFiles() {
    startApp()
    look(files)
    see("Files office")
    press("mobile.open")
    consent()
    hears("heard hello")
    waitUntilStill(app.webViews.buttons["Save"].firstMatch)

    // The second one is a link that does not say "download": only the answer does.
    for link in ["Download", "Open"] {
      app.webViews.links[link].firstMatch.tap()
      offers("réport.txt: The report of Ana")
    }
    // The page makes this one.
    tap("Save")
    offers("Chät 1.html: <p>Grüße, 报告</p>")

    app.webViews.links["Gone"].firstMatch.tap()
    let failed = app.alerts.staticTexts[words("mobile.file.failed")].firstMatch
    XCTAssertTrue(failed.waitForExistence(timeout: 60), "the app does not say that it failed")
    XCTAssertFalse(sheet.exists)
    app.alerts.buttons[words("mobile.report.close")].firstMatch.tap()
    XCTAssertTrue(failed.waitForNonExistence(timeout: 30))

    // All of it in one page: none of the files took its place.
    let hellos = app.webViews.staticTexts.matching(NSPredicate(format: "label == 'heard hello'"))
    XCTAssertEqual(hellos.count, 1)
  }

  /// The sheet has this file, and the app keeps nothing after it.
  private func offers(_ file: String) {
    XCTAssertTrue(sheet.waitForExistence(timeout: 60), "no share sheet")
    XCTAssertEqual(ask("/iphone/saved"), file)
    waitUntilStill(sheet)
    screenshot("9-sheet")
    // A small sheet has no button for it: the person taps beside it.
    let close = app.buttons.matching(
      NSPredicate(format: "identifier == 'header.closeButton' OR label == 'Close'")
    ).firstMatch
    if close.exists {
      close.tap()
    } else {
      app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.35)).tap()
    }
    XCTAssertTrue(sheet.waitForNonExistence(timeout: 30), "nothing ends the sheet")
    var left = ""
    for _ in 1...15 {
      left = ask("/iphone/saved")
      if left == "nothing" { return }
      Thread.sleep(forTimeInterval: 2)
    }
    XCTFail("the app keeps \(left)")
  }
}
