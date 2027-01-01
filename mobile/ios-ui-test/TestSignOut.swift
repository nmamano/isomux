import XCTest

/// A person signs out in an office that sends notifications to this phone. The office and
/// the app then know nothing of each other, and the office asks for a new sign-in.
final class SignsOut: OfficeTest {
  func testSignsOut() {
    startApp()
    openOffice(ask("/link"))
    consent()
    entersOffice("15-office", by: "preAuth.invite.accept")

    opens("common.settings")
    press("settings.part.notifications")
    let onOff = app.webViews.descendants(matching: .any)[words("push.settings.switch")]
      .firstMatch
    XCTAssertTrue(onOff.waitForExistence(timeout: 60), "no switch for notifications")
    waitUntilStill(onOff)
    onOff.tap()
    answers("mobile.push.allow")
    phoneAsks("Allow")
    becomes("/phones", "1")
    becomes("/iphone/news", "1")
    screenshot("15-on")

    press("sidebar.office")
    opens("common.settings")
    let signOut = control("common.signOut")
    XCTAssertTrue(signOut.waitForExistence(timeout: 60), "no button to sign out")
    waitUntilStill(signOut)
    for _ in 1...6 where !signOut.isHittable {
      app.webViews.firstMatch.swipeUp()
      Thread.sleep(forTimeInterval: 2)
    }
    signOut.tap()
    press("common.confirmQuestion")
    see(words("preAuth.login.emailButton"))
    screenshot("15-out")
    becomes("/phones", "0")
    becomes("/iphone/news", "0")

    // The app still has the office in its list, and the office still asks.
    leaveByButton()
    pick(office)
    see(words("preAuth.login.emailButton"))
    XCTAssertFalse(officeTab.exists)

    // A new start reads what the phone wrote down.
    app.terminate()
    app.launch()
    let asks = control("preAuth.login.emailButton")
    if !asks.waitForExistence(timeout: 60), control("mobile.addOffice").exists { pick(office) }
    see(words("preAuth.login.emailButton"))
    XCTAssertFalse(officeTab.exists)
    screenshot("15-new-start")
  }

  /// A page of the office, from its sidebar.
  private func opens(_ page: String) {
    press("sidebar.show")
    let row = control(page)
    XCTAssertTrue(row.waitForExistence(timeout: 60), "no \(page) in the sidebar")
    waitUntilStill(row)
    row.tap()
  }

  private func becomes(_ path: String, _ wanted: String) {
    var seen = ""
    for _ in 1...30 {
      seen = ask(path)
      if seen == wanted { return }
      Thread.sleep(forTimeInterval: 1)
    }
    XCTFail("\(path) says \(seen), not \(wanted)")
  }
}
