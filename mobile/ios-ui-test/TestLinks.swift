import XCTest

/// "Open in the Isomux app": the app shows the office, and the person opens it. Here the
/// test gives the app the address; that isomux.com belongs to the app needs a real
/// iPhone.
final class OpensALink: OfficeTest {
  private let calls = "http://localhost:4175"

  func testOpensALink() {
    // The link starts the app, which has no office yet.
    open(ask("/link"))
    finds("Test office", office)
    screenshot("12-link")
    press("mobile.open")
    consent()
    entersOffice("12-office", by: "preAuth.invite.accept")

    // Without a link, the office stays. With one it goes, also for a link of its own.
    app.open(URL(string: "https://isomux.com/open")!)
    Thread.sleep(forTimeInterval: 5)
    XCTAssertTrue(officeTab.exists, "the office went without a link")
    open(office)
    finds("Test office", office)

    // With a call, the app asks first, and a "no" is the end of that link.
    open(calls)
    finds("Call office", calls)
    press("mobile.open")
    hears("heard hello ios")
    waitUntilStill(app.webViews.buttons["Call"].firstMatch)
    tap("Call")
    hears("call on")
    open(office)
    XCTAssertTrue(hangUp.waitForExistence(timeout: 30), "the app does not ask")
    hangUp.buttons[words("mobile.cancel")].tap()
    XCTAssertTrue(hangUp.waitForNonExistence(timeout: 30))
    XCTAssertTrue(said("call on").exists, "the office went after a no")
    open(office)
    XCTAssertTrue(hangUp.waitForExistence(timeout: 30), "the app does not ask again")
    hangUp.buttons[words("mobile.call.end")].tap()
    finds("Test office", office)
  }

  private var hangUp: XCUIElement { app.alerts[words("mobile.call.leave")].firstMatch }

  private func open(_ link: String) {
    let carried = link.addingPercentEncoding(withAllowedCharacters: .alphanumerics)!
    app.open(URL(string: "https://isomux.com/open#\(carried)")!)
  }

  private func finds(_ name: String, _ address: String) {
    see(name)
    see(address)
    XCTAssertTrue(control("mobile.open").exists, "it opens by itself")
  }
}
