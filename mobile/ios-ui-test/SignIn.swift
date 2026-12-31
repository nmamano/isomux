import UIKit
import XCTest

// The app on an iPhone, against the office of mobile/test/office.ts. The same
// scenarios as test/android.ts, which says why. A test here sees only what a
// person sees, so it asks the office's door for the words of each control.

/// Wrong addresses, a sign-in by email code, new starts of the app, the ways to
/// the list of offices, and an office that goes from it.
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

    // An office that does not come: the person does not have to wait for it,
    // and the next one opens at once.
    look(slow)
    see("Slow office")
    press("mobile.open")
    consent(comes: false)
    see(words("mobile.opening"))
    screenshot("1-opening")
    press("mobile.offices")
    see(slow)
    press("mobile.addOffice")

    openOffice(office)
    see(words("preAuth.login.emailLabel"))
    // The button in the strip under the page works in each office, also where
    // nobody is signed in.
    waitUntilStill(field)
    isUnderThePage(officesButton)
    leaveByButton()
    screenshot("2-offices")
    pick(office)
    let email = field
    see(words("preAuth.login.emailLabel"))
    write("ana@example.com", in: email)
    screenshot("2-sign-in")
    press("preAuth.login.emailButton")
    see(words("preAuth.emailLink.heading"))
    screenshot("2-code")
    write(ask("/code"), in: field)
    entersOffice("2-office", by: "preAuth.emailCode.submit")

    // Behind the home screen the app goes to sleep, also with its background
    // audio mode: awake, it costs battery. The rest runs before this fails the
    // test.
    var sleeps = sleepsBehindHome("after the sign-in")
    // Then it ends as when a person swipes it away: still signed in. Not
    // sooner: iOS writes new cookies to disk some time after they come, and no
    // public call asks for it.
    app.terminate()
    entersOffice("2-after-start")
    if sleeps == nil {
      // The phone ended the app, so this start has to show it.
      sleeps = sleepsBehindHome("after a new start")
      app.activate()
      XCTAssertTrue(app.wait(for: .runningForeground, timeout: 60), "the app does not come")
    }

    // The space beside the page has the page's colour, also when that changes.
    stripsAre(ask("/theme-color/light"))
    phoneIs("dark")
    var follows = stripsBecome(ask("/theme-color/dark"))
    screenshot("2-dark")
    if !follows { whoIsNotDark() }
    phoneIs("light")
    if !stripsBecome(ask("/theme-color/light")) { follows = false }

    // The button leaves the open office. Its page really ends: a call would go
    // on with no screen.
    isOnline(true)
    leaveByButton()
    seesTheList()
    isOnline(false)

    // So does a long press on the icon.
    pick(office)
    XCTAssertTrue(officeTab.waitForExistence(timeout: 80), "the office does not show")
    isOnline(true)
    pressIcon()
    seesTheList()
    isOnline(false)
    screenshot("4-long-press")

    // The same from a closed app. The start after it is a usual one.
    app.terminate()
    pressIcon()
    seesTheList()
    app.terminate()
    entersOffice("4-last-office")

    // Removed, it asks for a sign-in again. The slow one has the same host on
    // another port, and cookies know no port: it goes first, and the sign-in
    // stays.
    leaveByButton()
    remove(slow)
    pick(office)
    XCTAssertTrue(officeTab.waitForExistence(timeout: 80), "signed out of an office that stays")
    leaveByButton()
    remove(office)
    openOffice(office)
    see(words("preAuth.login.emailLabel"))
    screenshot("4-signed-out")

    XCTAssertTrue(follows, "the open office does not follow the phone's look")
    XCTAssertEqual(sleeps, true, "no sleep behind the home screen")
  }

  /// iOS says it itself: the simulator goes on to run an app with a background
  /// audio mode, so `app.state` does not know. nil: the phone ended the app. A
  /// slow simulator does that when the app gets no time to say that it is ready
  /// to sleep.
  private func sleepsBehindHome(_ when: String) -> Bool? {
    XCUIDevice.shared.press(.home)
    let home = Date()
    var sleeps: Bool? = false
    while sleeps == false && Date().timeIntervalSince(home) < 240 {
      Thread.sleep(forTimeInterval: 5)
      let state = ask("/iphone/app")
      if state == "running-suspended" { sleeps = true }
      if state == "none" { sleeps = nil }
    }
    let result = sleeps.map { "\($0)" } ?? "the phone ended the app"
    print(
      "HOME sleeps: \(result), \(when),",
      String(format: "%.1f s", Date().timeIntervalSince(home)))
    return sleeps
  }

  /// For the log: the phone itself, or only the page that was open?
  private func whoIsNotDark() {
    let settings = XCUIApplication(bundleIdentifier: "com.apple.Preferences")
    settings.launch()
    Thread.sleep(forTimeInterval: 5)
    print(
      "DARK the phone: look \(ask("/iphone/look")), its settings",
      colour(x: 0.02, y: 0.5))
    screenshot("2-dark-settings")
    settings.terminate()
    app.terminate()
    app.launch()
    XCTAssertTrue(officeTab.waitForExistence(timeout: 80), "the office does not show")
    print("DARK a new page: \(stripsBecome(ask("/theme-color/dark")))")
    screenshot("2-dark-new-page")
  }

  private func seesTheList() {
    see(words("mobile.addOffice"))
    // An office would open by itself in this time.
    Thread.sleep(forTimeInterval: 5)
    see(words("mobile.addOffice"))
    XCTAssertFalse(officeTab.exists)
  }

  /// It covers nothing of the page, all of it is on the screen, and a finger
  /// hits it.
  private func isUnderThePage(_ button: XCUIElement) {
    let (place, page, screen) = (button.frame, app.webViews.firstMatch.frame, app.frame)
    print("OFFICES BUTTON \(place), page \(page), screen \(screen)")
    XCTAssertGreaterThanOrEqual(place.minY, page.maxY - 1)
    XCTAssertTrue(screen.contains(place))
    XCTAssertGreaterThanOrEqual(place.width, 60)
    XCTAssertGreaterThanOrEqual(place.height, 28)
  }

  private func isOnline(_ expected: Bool) {
    let ana = ask("/ana")
    for _ in 1...30 {
      if ask("/online").contains(ana) == expected { return }
      Thread.sleep(forTimeInterval: 1)
    }
    XCTFail("the office's page is \(expected ? "not open" : "still open")")
  }
}

/// A pasted sign-in link, on a fresh install.
final class SignInByLink: PhoneTest {
  func testSignInByLink() {
    startApp()
    openOffice(ask("/link"))
    consent()
    let accept = control("preAuth.invite.accept")
    XCTAssertTrue(accept.waitForExistence(timeout: 60))
    waitUntilStill(accept)
    screenshot("3-link")
    // This page names no colour, so the space beside it stays dark.
    stripsAre("#0a0e16")
    // The advice for another app's view.
    XCTAssertFalse(control("preAuth.inApp.copy").exists)
    XCTAssertFalse(control("preAuth.inApp.anyway").exists)
    entersOffice("3-office", by: "preAuth.invite.accept")
  }
}

/// Back from the office's first page leads nowhere: the sign-in page, loaded again,
/// would end a call. The page asks for the step itself: in the simulator, WebKit gives
/// up a swipe from the edge at its end, on every page. The app decides on both in one
/// place.
final class StepsBack: OfficeTest {
  private let steps = "http://localhost:4181"

  func testStepsBack() {
    startApp()
    look(steps)
    see("Steps office")
    press("mobile.open")
    consent()
    let signIn = app.webViews.buttons["Sign in"].firstMatch
    XCTAssertTrue(signIn.waitForExistence(timeout: 90), "no sign-in page")
    waitUntilStill(signIn)
    signIn.tap()
    hears("heard hello")
    waitUntilStill(app.webViews.buttons["Back"].firstMatch)

    // A step inside the office does lead back.
    tap("Step")
    hears("step 1")
    tap("Back")
    hears("went back")
    let asked = app.webViews.staticTexts.matching(
      NSPredicate(format: "label == %@", "asks for a step back"))
    XCTAssertEqual(asked.count, 1)

    tap("Back")
    // As long as a page needs to load.
    Thread.sleep(forTimeInterval: 10)
    screenshot("12-steps")
    XCTAssertFalse(signIn.exists, "the sign-in page is back")
    // The same page: a new one would not know the first step.
    XCTAssertEqual(asked.count, 2)
    tap("Step")
    hears("step 2")
  }
}

/// The app asks before an office first uses the microphone. Removed, the office
/// has no yes any more.
final class MicrophoneQuestion: PhoneTest {
  private let microphone = "http://localhost:4174"

  func testMicrophoneQuestion() {
    startApp()
    look(microphone)
    see("Microphone office")
    press("mobile.open")
    consent()

    askNow()
    XCTAssertTrue(dialog.waitForExistence(timeout: 60), "the app does not ask")
    screenshot("5-microphone")
    dialog.buttons[words("mobile.consent.decline")].tap()
    XCTAssertEqual(answer(1), "NotAllowedError")
    // A no holds for this one time.
    askNow()
    XCTAssertTrue(dialog.waitForExistence(timeout: 60), "the app does not ask again")
    dialog.buttons[words("mobile.consent.agree")].tap()
    // WebKit has a pretend microphone in the simulator, and for that one the
    // phone does not ask. On a real iPhone its own question comes here.
    XCTAssertEqual(answer(2), "ok")
    askNow()
    XCTAssertEqual(answer(3), "ok")

    leaveByButton()
    remove(microphone)
    look(microphone)
    see("Microphone office")
    press("mobile.open")
    askNow()
    XCTAssertTrue(dialog.waitForExistence(timeout: 60), "the yes outlived the office")
    // The question goes with its office.
    pressIcon()
    see(words("mobile.addOffice"))
    XCTAssertFalse(dialog.exists)
    screenshot("5-left-the-question")
  }

  private var dialog: XCUIElement { app.alerts[words("mobile.consent.voice.title")].firstMatch }

  private func askNow() {
    let button = app.webViews.buttons["Ask"].firstMatch
    XCTAssertTrue(button.waitForExistence(timeout: 60), "no page of the office")
    waitUntilStill(button)
    button.tap()
  }

  /// What the page got for its question number `count`: "ok" or an error's name.
  private func answer(_ count: Int) -> String {
    let start = "answer \(count): "
    let line = app.webViews.staticTexts
      .matching(NSPredicate(format: "label BEGINSWITH %@", start)).firstMatch
    XCTAssertTrue(line.waitForExistence(timeout: 60), "no \(start)")
    print("MICROPHONE \(line.label)")
    return String(line.label.dropFirst(start.count))
  }
}

/// The app asks before it leaves an office with a call. The call then ends in its
/// page, which still sends what waits.
final class CallInAnOffice: PhoneTest {
  private let calls = "http://localhost:4175"

  func testCallInAnOffice() {
    startApp()
    let before = Int(ask("/last-words"))!
    look(calls)
    see("Call office")
    press("mobile.open")
    consent()
    see("heard hello ios")

    tap("Call")
    see("call on")
    leaveAsks()
    screenshot("6-leave")
    question.buttons[words("mobile.cancel")].tap()
    see("call on")
    leaveAsks()
    end()
    XCTAssertEqual(Int(ask("/last-words")), before + 1)

    // From the icon's menu, with a page that does not answer.
    pickAgain()
    tap("Call with no end")
    see("call on")
    pressIcon()
    XCTAssertTrue(question.waitForExistence(timeout: 30), "the icon's menu does not ask")
    end()

    // The call ends while the app asks: the person stays.
    pickAgain()
    tap("Short call")
    leaveAsks()
    XCTAssertTrue(question.waitForNonExistence(timeout: 60), "it asks about a call that is over")
    see("call off")

    // A new page has no call, and nothing to ask.
    tap("Call")
    see("call on")
    tap("Load again")
    see("load 2")
    leaveByButton()

    pickAgain()
    tap("Call")
    see("call on")
    tap("Agent file")
    see("file: isomuxApp undefined, heard 0")
    leaveByButton()
  }

  private var question: XCUIElement { app.alerts[words("mobile.call.leave")].firstMatch }

  private func tap(_ name: String) {
    let button = app.webViews.buttons[name].firstMatch
    XCTAssertTrue(button.waitForExistence(timeout: 60), "no button \(name)")
    waitUntilStill(button)
    button.tap()
  }

  private func leaveAsks() {
    officesButton.tap()
    // The phone can keep a tap at its lower edge for a gesture of its own.
    if !question.waitForExistence(timeout: 20) {
      print("TAP AGAIN the offices button")
      officesButton.tap()
    }
    XCTAssertTrue(question.waitForExistence(timeout: 20), "the app does not ask")
  }

  private func end() {
    question.buttons[words("mobile.call.end")].tap()
    see(words("mobile.addOffice"))
  }

  private func pickAgain() {
    pick(calls)
    see("heard hello ios")
  }
}

class PhoneTest: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "com.isomux.app")
  let office = "http://localhost:4170"
  let door = "http://localhost:4171"
  /// Nothing listens there.
  let nobody = "http://localhost:4172"
  /// It says that it is an office, and its page never comes.
  let slow = "http://localhost:4173"

  /// Only a signed-in office has it.
  var officeTab: XCUIElement {
    app.webViews.descendants(matching: .any)[words("office.overview.label")].firstMatch
  }

  override func setUp() {
    continueAfterFailure = false
    phoneIs("light")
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

  /// The app's own button under the page of an office.
  var officesButton: XCUIElement { app.buttons[words("mobile.offices")].firstMatch }

  func leaveByButton() {
    XCTAssertTrue(officesButton.waitForExistence(timeout: 30), "no button to the offices")
    officesButton.tap()
    // The phone can keep a tap at its lower edge for a gesture of its own.
    if !app.webViews.buttons[words("mobile.addOffice")].firstMatch.waitForExistence(timeout: 20) {
      print("TAP AGAIN the offices button")
      officesButton.tap()
    }
    see(words("mobile.addOffice"))
  }

  /// Taps "Offices" in the menu of the app's icon.
  func pressIcon() {
    let phone = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    XCUIDevice.shared.press(.home)
    let icon = phone.icons["Isomux"].firstMatch
    let label = NSPredicate(format: "label CONTAINS %@", words("mobile.offices"))
    let entry = phone.buttons.matching(label).firstMatch
    for attempt in 1...3 where !entry.exists {
      if attempt > 1 {
        // Held too long, the icons move and have no menu until Home ends that.
        // A slow simulator holds longer than it is told.
        print("PRESS AGAIN")
        XCUIDevice.shared.press(.home)
        Thread.sleep(forTimeInterval: 3)
      }
      XCTAssertTrue(icon.waitForExistence(timeout: 30), "no icon of the app")
      for _ in 1...4 where !icon.isHittable {
        phone.swipeLeft()
        Thread.sleep(forTimeInterval: 2)
      }
      icon.press(forDuration: 1)
      _ = entry.waitForExistence(timeout: 20)
    }
    if !entry.exists {
      print(phone.debugDescription)
      XCTFail("the icon does not offer the offices")
    }
    entry.tap()
    // A home screen that stands still loses the tap, and its menu stays open.
    if !app.wait(for: .runningForeground, timeout: 30), entry.exists {
      print("TAP AGAIN the menu of the icon")
      entry.tap()
    }
    XCTAssertTrue(app.wait(for: .runningForeground, timeout: 60), "the app does not come")
  }

  /// The buttons of one office in the list. The page's order is that of the
  /// screen: the first one under the address is the office's own.
  private func inRow(_ address: String, _ label: String) -> XCUIElement {
    see(address)
    let top = app.webViews.descendants(matching: .any)
      .matching(NSPredicate(format: "label CONTAINS %@", address)).firstMatch.frame.minY
    let all = app.webViews.buttons.matching(NSPredicate(format: "label CONTAINS %@", label))
      .allElementsBoundByIndex
    return all.first { $0.frame.maxY > top } ?? all[0]
  }

  /// The button that opens an office reads its whole address aloud.
  func pick(_ address: String) {
    see(address)
    app.webViews.buttons.matching(NSPredicate(format: "label CONTAINS %@", address))
      .firstMatch.tap()
  }

  func remove(_ address: String) {
    inRow(address, words("mobile.remove")).tap()
    see(words("mobile.removeAsk"))
    screenshot("4-remove")
    inRow(address, words("mobile.remove")).tap()
    let gone = NSPredicate(format: "exists == 0")
    let row = app.webViews.descendants(matching: .any)
      .matching(NSPredicate(format: "label CONTAINS %@", address)).firstMatch
    let ends = expectation(for: gone, evaluatedWith: row)
    wait(for: [ends], timeout: 30)
  }

  /// The app asks before the first office of an install.
  /// comes: the office answers. A Mac with much to do can need longer for its first page
  /// than the app waits. Then this opens it once more, as a person does.
  func consent(comes: Bool = true) {
    see(words("mobile.consent.office.title"))
    screenshot("1-consent")
    press("mobile.consent.agree")
    guard comes else { return }
    let failed = app.webViews.staticTexts[words("mobile.error.unreachable")].firstMatch
    for _ in 1...30 where !officesButton.exists {
      if failed.exists {
        print("OPEN AGAIN")
        press("mobile.continue")
        return press("mobile.open")
      }
      Thread.sleep(forTimeInterval: 1)
    }
  }

  func openOffice(_ address: String) {
    XCTAssertTrue(field.waitForExistence(timeout: 90))
    look(address)
    see("Test office")
    see(office)
    press("mobile.open")
  }

  /// The button of `key` brings the signed-in office, or with no key a start of
  /// the app, with no tap. The phone draws it some time after the page has it:
  /// until then it shows what was there before, or 2 or 3 colours. A drawn
  /// office has over 300.
  func entersOffice(_ name: String, by key: String? = nil) {
    let before = colours()
    if let key { press(key) } else { app.launch() }
    let tab = officeTab
    // A slow simulator can lose a tap: the page got none, and nothing loaded.
    // Once more, and the log says so: twice in a row is no accident.
    if !tab.waitForExistence(timeout: 20), let key, control(key).exists {
      print("TAP AGAIN \(key)")
      control(key).tap()
    }
    if !tab.waitForExistence(timeout: 60) { XCTFail("the office does not show") }
    for _ in 1...30 {
      let now = colours()
      let changed = zip(now, before).filter { $0 != $1 }.count
      if changed > now.count / 2 && Set(now).count > 150 { return screenshot(name) }
      Thread.sleep(forTimeInterval: 2)
    }
    XCTFail("the phone does not draw the office")
  }

  /// The phone's picture beside the clock and beside the home bar, where the page
  /// does not reach. "#rrggbb".
  func stripsAre(_ hex: String) {
    if !stripsBecome(hex) { XCTFail("beside the page is not \(hex)") }
  }

  func stripsBecome(_ hex: String) -> Bool {
    let number = Int(hex.dropFirst(), radix: 16)!
    let wanted = [number >> 16, number >> 8 & 255, number & 255]
    var seen: [[Int]] = []
    for _ in 1...30 {
      seen = [colour(x: 0.02, y: 0.01), colour(x: 0.05, y: 0.995)]
      if seen.allSatisfy({ zip($0, wanted).allSatisfy { abs($0 - $1) <= 6 } && $0.count == 3 }) {
        return true
      }
      Thread.sleep(forTimeInterval: 1)
    }
    print("STRIPS \(seen), not \(wanted)")
    return false
  }

  /// Red, green and blue of one point of the phone's picture. x and y go from 0 to 1.
  func colour(x: Double, y: Double) -> [Int] {
    guard let image = XCUIScreen.main.screenshot().image.cgImage,
      let point = image.cropping(
        to: CGRect(
          x: Int(Double(image.width) * x), y: Int(Double(image.height) * y), width: 1, height: 1))
    else { return [] }
    var pixel = [UInt8](repeating: 0, count: 4)
    pixel.withUnsafeMutableBytes { bytes in
      let canvas = CGContext(
        data: bytes.baseAddress, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
        space: CGColorSpace(name: CGColorSpace.sRGB)!,
        bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)
      canvas?.draw(point, in: CGRect(x: 0, y: 0, width: 1, height: 1))
    }
    return pixel.prefix(3).map(Int.init)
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

  /// "light" or "dark". XCUIDevice's own `appearance` left the simulator light.
  func phoneIs(_ look: String) {
    XCTAssertEqual(ask("/iphone/look/\(look)"), look, "the phone does not take the look")
  }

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
    var request = URLRequest(url: URL(string: door + path)!)
    request.timeoutInterval = 100
    URLSession.shared.dataTask(with: request) { data, response, _ in
      if (response as? HTTPURLResponse)?.statusCode == 200 {
        answer = data.map { String(decoding: $0, as: UTF8.self) }
      }
      answered.fulfill()
    }.resume()
    wait(for: [answered], timeout: 110)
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
