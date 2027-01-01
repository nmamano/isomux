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

  /// Answers the app's own question, which names the office.
  func answers(_ key: String) {
    let question = app.alerts.firstMatch
    XCTAssertTrue(question.waitForExistence(timeout: 30), "the app does not ask")
    let names = question.staticTexts.matching(
      NSPredicate(format: "label CONTAINS %@", "localhost")
    ).firstMatch
    XCTAssertTrue(names.exists, "it does not say which office")
    question.buttons[words(key)].firstMatch.tap()
  }

  /// Answers the phone's own question.
  func phoneAsks(_ answer: String) {
    let button = phone.alerts.buttons
      .matching(NSPredicate(format: "label BEGINSWITH %@", answer)).firstMatch
    XCTAssertTrue(button.waitForExistence(timeout: 30), "the phone does not ask")
    button.tap()
  }

  /// The office's page is there and takes a tap.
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

  /// "Open in the Isomux app" with this link.
  func open(_ link: String) {
    let carried = link.addingPercentEncoding(withAllowedCharacters: .alphanumerics)!
    app.open(URL(string: "https://isomux.com/open#\(carried)")!)
  }

  func finds(_ name: String, _ address: String) {
    see(name)
    see(address)
    XCTAssertTrue(control("mobile.open").exists, "it opens by itself")
  }

  func said(_ text: String) -> XCUIElement {
    app.webViews.staticTexts.matching(NSPredicate(format: "label == %@", text)).firstMatch
  }

  func hears(_ text: String) {
    if !said(text).waitForExistence(timeout: 60) { XCTFail("the page does not say: \(text)") }
  }
}
