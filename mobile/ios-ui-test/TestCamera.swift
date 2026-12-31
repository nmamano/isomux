import XCTest

/// The scanner of the first screen has the camera with no question but the phone's own.
/// The simulator has WebKit's pretend camera, for which the phone may not ask.
final class OpensTheCamera: OfficeTest {
  func testOpensTheCamera() {
    startApp()
    write("office.example", in: field)
    press("mobile.scan")
    see(words("mobile.scan.where"))
    let asks = phone.alerts.firstMatch
    if asks.waitForExistence(timeout: 10) {
      print("CAMERA \(asks.label)")
      phoneAsks("Allow")
    }
    Thread.sleep(forTimeInterval: 5)
    screenshot("10-camera")
    XCTAssertFalse(app.alerts.firstMatch.exists, "WebKit asks once more")
    let none = app.webViews.descendants(matching: .any)
      .matching(NSPredicate(format: "label CONTAINS %@", words("mobile.scan.noCamera"))).firstMatch
    XCTAssertFalse(none.exists, "the page gets no camera")
    press("mobile.cancel")
    XCTAssertTrue(field.waitForExistence(timeout: 30))
    XCTAssertEqual(field.value as? String, "office.example")
  }
}
