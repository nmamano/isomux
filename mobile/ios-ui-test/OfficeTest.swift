import XCTest

/// The test's own offices, whose pages have buttons and say what they hear.
class OfficeTest: PhoneTest {
  /// Its page does not know the newest messages of the app.
  let older = "http://localhost:4178"
  let phone = XCUIApplication(bundleIdentifier: "com.apple.springboard")

  override func tearDown() {
    if let run = testRun, run.totalFailureCount > 0 { print(phone.debugDescription) }
    super.tearDown()
  }

  /// Answers the phone's own question.
  func phoneAsks(_ answer: String) {
    let button = phone.alerts.buttons
      .matching(NSPredicate(format: "label BEGINSWITH %@", answer)).firstMatch
    XCTAssertTrue(button.waitForExistence(timeout: 30), "the phone does not ask")
    button.tap()
  }

  /// The page of the older office, or of a push office, is there and takes a tap.
  func settles() {
    let button = app.webViews.buttons["State"].firstMatch
    XCTAssertTrue(button.waitForExistence(timeout: 90), "no page of the office")
    waitUntilStill(button)
    hears("heard hello")
  }

  /// The page first takes away what it said before.
  func tap(_ name: String) {
    let button = app.webViews.buttons[name].firstMatch
    XCTAssertTrue(button.waitForExistence(timeout: 60), "no button \(name)")
    button.tap()
  }

  func said(_ text: String) -> XCUIElement {
    app.webViews.staticTexts.matching(NSPredicate(format: "label == %@", text)).firstMatch
  }

  func hears(_ text: String) {
    if !said(text).waitForExistence(timeout: 60) { XCTFail("the page does not say: \(text)") }
  }
}
