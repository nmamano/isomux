import XCTest

/// The demo is a page of the app: it needs no office. An iPhone has no Back, so the
/// button under it leads out.
final class OpensTheDemo: PhoneTest {
  func testOpensTheDemo() {
    startApp()
    press("mobile.demo")
    XCTAssertTrue(officeTab.waitForExistence(timeout: 90), "no demo")
    see(words("demo.banner.app"))
    let leave = control("mobile.demo.close")
    waitUntilStill(leave)
    screenshot("11-demo")
    XCTAssertTrue(leave.isHittable, "the button is out of reach")
    leave.tap()
    XCTAssertTrue(field.waitForExistence(timeout: 30), "no way out of the demo")
    XCTAssertFalse(officeTab.exists)
  }
}
