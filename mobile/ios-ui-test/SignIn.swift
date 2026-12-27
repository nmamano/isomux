import UIKit
import XCTest

// The app on an iPhone, against the office of mobile/test/office.ts. The same
// scenarios as test/android.ts, which says why. A test here sees only what a
// person sees, so it asks the office's door for the words of each control.

/// Wrong addresses, a sign-in by email code, and a new start of the app.
final class SignInByCode: PhoneTest {
  func testSignInByCode() {
    startApp()
    let top = field.frame.minY
    waitUntilStill(field)
    screenshot("1-first-screen")
    XCTAssertEqual(field.frame.minY, top, "the first screen moved after it came")
    for (address, refusal) in [
      ("my office", "invalid"), (door, "notOffice"), (nobody, "unreachable"),
    ] {
      look(address)
      // The address in "invalid" has its own style, so the phone may give the
      // sentence in parts: this is the part before it.
      let sentence = words("mobile.error.\(refusal)")
      let start = sentence.components(separatedBy: "office.example.com")[0]
      see(start.trimmingCharacters(in: .whitespaces))
      screenshot("1-\(refusal)")
    }

    openOffice(office)
    let email = field
    see(words("preAuth.login.emailLabel"))
    write("ana@example.com", in: email)
    screenshot("2-sign-in")
    press("preAuth.login.emailButton")
    see(words("preAuth.emailLink.heading"))
    screenshot("2-code")
    write(ask("/code"), in: field)
    entersOffice("2-office") { press("preAuth.emailCode.submit") }

    // The app ends as when a person swipes it away: still signed in.
    XCUIDevice.shared.press(.home)
    Thread.sleep(forTimeInterval: 2)
    app.terminate()
    startApp()
    see("Test office")
    see(office)
    entersOffice("2-after-start") { press("mobile.open") }
  }
}

/// A pasted sign-in link, on a fresh install.
final class SignInByLink: PhoneTest {
  func testSignInByLink() {
    startApp()
    openOffice(ask("/link"))
    let accept = control("preAuth.invite.accept")
    XCTAssertTrue(accept.waitForExistence(timeout: 60))
    waitUntilStill(accept)
    screenshot("3-link")
    // The advice for another app's view.
    XCTAssertFalse(control("preAuth.inApp.copy").exists)
    XCTAssertFalse(control("preAuth.inApp.anyway").exists)
    entersOffice("3-office") { accept.tap() }
  }
}

class PhoneTest: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "com.isomux.app")
  let office = "http://localhost:4170"
  let door = "http://localhost:4171"
  /// Nothing listens there.
  let nobody = "http://localhost:4172"

  override func setUp() {
    continueAfterFailure = false
  }

  /// Nobody can look at the simulator, so a failure leaves a picture and the
  /// page's structure.
  override func tearDown() {
    guard let run = testRun, run.totalFailureCount > 0 else { return }
    screenshot("failed")
    print(app.debugDescription)
  }

  /// Starts the app and waits until the phone draws the first screen, with no
  /// tap before that. The log gets the times: a person sees a dark screen from
  /// the start to "drawn".
  func startApp() {
    let start = Date()
    let seconds = { String(format: "%.1f s", Date().timeIntervalSince(start)) }
    app.launch()
    let launched = seconds()
    let button = app.webViews.buttons.firstMatch
    XCTAssertTrue(button.waitForExistence(timeout: 90), "no first screen")
    let inPage = seconds()
    // Dark, it has 1 or 2 colours; drawn, at least 17.
    for _ in 1...180 {
      if Set(colours()).count > 10 {
        return print("FIRST SCREEN launched \(launched), in the page \(inPage), drawn \(seconds())")
      }
      Thread.sleep(forTimeInterval: 0.5)
    }
    XCTFail("the phone does not draw the first screen, in the page \(inPage)")
  }

  /// The page's text field: each page of these tests has one.
  var field: XCUIElement { app.webViews.textFields.firstMatch }

  func look(_ address: String) {
    write(address, in: field)
    press("mobile.continue")
  }

  func openOffice(_ address: String) {
    XCTAssertTrue(field.waitForExistence(timeout: 90))
    look(address)
    see("Test office")
    see(office)
    press("mobile.open")
  }

  /// `enter` brings the signed-in office. The phone draws it some time after
  /// the page has it: until then it shows the page before, or 2 or 3 colours.
  /// A drawn office has over 300.
  func entersOffice(_ name: String, by enter: () -> Void) {
    let before = colours()
    enter()
    // Only a signed-in office has it.
    let tab = app.webViews.descendants(matching: .any)[words("office.overview.label")].firstMatch
    if !tab.waitForExistence(timeout: 60) { XCTFail("the office does not show") }
    for _ in 1...30 {
      let now = colours()
      let changed = zip(now, before).filter { $0 != $1 }.count
      if changed > now.count / 2 && Set(now).count > 150 { return screenshot(name) }
      Thread.sleep(forTimeInterval: 2)
    }
    XCTFail("the phone does not draw the office")
  }

  /// The colours of 40 x 40 points of the phone's picture.
  func colours() -> [UInt32] {
    guard let image = XCUIScreen.main.screenshot().image.cgImage else { return [] }
    let side = 40
    var points = [UInt32](repeating: 0, count: side * side)
    points.withUnsafeMutableBytes { bytes in
      let canvas = CGContext(
        data: bytes.baseAddress, width: side, height: side, bitsPerComponent: 8,
        bytesPerRow: side * 4, space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
      canvas?.interpolationQuality = .none
      canvas?.draw(image, in: CGRect(x: 0, y: 0, width: side, height: side))
    }
    return points
  }

  /// A page is in the phone's structure before it is drawn and takes a tap.
  /// Until then its parts also move.
  func waitUntilStill(_ element: XCUIElement) {
    var place = element.frame
    var stillFor = 0
    for _ in 1...60 where stillFor < 12 {
      Thread.sleep(forTimeInterval: 1)
      stillFor = element.frame == place ? stillFor + 1 : 0
      place = element.frame
    }
    if stillFor < 12 { XCTFail("\(element) never stands still") }
  }

  /// Replaces what the field holds.
  func write(_ text: String, in field: XCUIElement) {
    let focused = app.descendants(matching: .any)
      .matching(NSPredicate(format: "hasKeyboardFocus == 1")).firstMatch
    for _ in 1...10 {
      // At the field's end, so that the cursor stands after the last letter.
      field.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap()
      if focused.waitForExistence(timeout: 5) { break }
    }
    let old = (field.value as? String) ?? ""
    field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: old.count) + text)
    // The page's structure gets the last letters some time after the field.
    for _ in 1...20 {
      if (field.value as? String) == text { return }
      Thread.sleep(forTimeInterval: 1)
    }
    XCTFail("the field holds \(field.value ?? "nothing")")
  }

  func control(_ key: String) -> XCUIElement {
    app.webViews.buttons[words(key)].firstMatch
  }

  func press(_ key: String) {
    let button = control(key)
    if !button.waitForExistence(timeout: 60) { XCTFail("no button \(key)") }
    button.tap()
  }

  func see(_ text: String) {
    let shown = app.webViews.descendants(matching: .any)
      .matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
    if !shown.waitForExistence(timeout: 60) { XCTFail("the page does not say: \(text)") }
  }

  func words(_ key: String) -> String { ask("/text/\(key)") }

  /// The door has no code before the mail with it arrives.
  func ask(_ path: String) -> String {
    for _ in 1...30 {
      if let answer = askOnce(path) { return answer }
      Thread.sleep(forTimeInterval: 1)
    }
    XCTFail("the door gives nothing at \(path)")
    return ""
  }

  private func askOnce(_ path: String) -> String? {
    let answered = expectation(description: path)
    var answer: String?
    URLSession.shared.dataTask(with: URL(string: door + path)!) { data, response, _ in
      if (response as? HTTPURLResponse)?.statusCode == 200 {
        answer = data.map { String(decoding: $0, as: UTF8.self) }
      }
      answered.fulfill()
    }.resume()
    wait(for: [answered], timeout: 20)
    return answer
  }

  func screenshot(_ name: String) {
    // The phone draws a page some time after the page has changed.
    Thread.sleep(forTimeInterval: 2)
    let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
    attachment.name = "ios-\(name)"
    attachment.lifetime = .keepAlways
    add(attachment)
  }
}
