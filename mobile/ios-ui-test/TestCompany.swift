import XCTest

/// A sign-in with a company account. The phone's sign-in sheet is a stand-in here: the
/// door says where it ends.
final class SignsInWithTheCompany: OfficeTest {
  private let company = "http://localhost:4182"

  func testSignsInWithTheCompany() {
    startApp()
    look(company)
    see("Company office")
    press("mobile.open")
    consent()
    hears("signed out")
    waitUntilStill(app.webViews.buttons["Sign in"].firstMatch)
    let before = count("/sheets")
    let none = count("/callbacks")

    // The person closes it. The page opens no second one by itself.
    ends("closed")
    tap("Sign in twice")
    opened(before + 1)
    Thread.sleep(forTimeInterval: 8)
    XCTAssertEqual(count("/sheets"), before + 1)

    // The answer to another sign-in.
    ends("with-another-state")
    tap("Sign in")
    opened(before + 2)
    Thread.sleep(forTimeInterval: 3)

    // The office signs in at another address of its own.
    ends("at-another-office")
    tap("Sign in")
    let line = words("mobile.company.address").replacingOccurrences(of: "{address}", with: office)
    XCTAssertTrue(
      // Not staticTexts[line]: XCTest takes no name over 128 characters there.
      app.alerts.staticTexts.matching(NSPredicate(format: "label == %@", line)).firstMatch
        .waitForExistence(timeout: 60),
      "the app does not say the other address")
    screenshot("13-other-address")
    app.alerts.buttons[words("mobile.report.close")].firstMatch.tap()
    XCTAssertTrue(said("signed out").exists)
    // The office heard of none of these.
    XCTAssertEqual(count("/callbacks"), none)

    // The web view has kept the cookie of the sign-in, and sends it with the answer.
    ends("well")
    tap("Sign in")
    hears("signed in, answer \(none + 1)")

    // The provider is asked again: that sheet opens with no touch.
    ends("twice")
    tap("Sign in")
    opened(before + 6)
    hears("signed in, answer \(none + 3)")
  }

  private func ends(_ how: String) { XCTAssertEqual(ask("/sheet-ends/\(how)"), how) }

  private func count(_ path: String) -> Int { Int(ask(path)) ?? -1 }

  private func opened(_ sheets: Int) {
    for _ in 1...30 where count("/sheets") != sheets { Thread.sleep(forTimeInterval: 1) }
    XCTAssertEqual(count("/sheets"), sheets, "sheets")
  }
}
