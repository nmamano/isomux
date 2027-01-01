import XCTest

/// Notifications of an office: the person says yes, the app asks the office what is new
/// when it comes back, and the line leads into the office. The simulator starts
/// no extension, so a wake-up needs a real iPhone. The rounds of questions:
/// mobile/test/ios-news.swift.
final class ShowsNews: OfficeTest {
  private let pushes = "http://localhost:4177"

  func testShowsNews() {
    startApp()
    look(pushes)
    see("Push office")
    press("mobile.open")
    consent()
    settles()
    tap("State")
    hears("state off")

    // The app asks for each office, and only then the phone, once.
    tap("On")
    answers("mobile.cancel")
    hears("on off")
    tap("On")
    answers("mobile.push.allow")
    phoneAsks("Allow")
    hears("on on phone")
    tap("State")
    hears("state on phone")

    XCTAssertEqual(ask("/news?Ana%20has%20a%20question"), "waits")
    comesBack()
    var isTold = false
    for _ in 1...30 where !isTold {
      isTold = ask("/news") == "told"
      if !isTold { Thread.sleep(forTimeInterval: 1) }
    }
    XCTAssertTrue(isTold, "the office does not hear that the phone has it")

    // From the upper edge, left of the clock's middle: the right side has the switches.
    let line = phone.descendants(matching: .any)
      .matching(NSPredicate(format: "label CONTAINS %@", "Ana has a question")).firstMatch
    for _ in 1...3 where !line.exists {
      XCUIDevice.shared.press(.home)
      phone.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0))
        .press(forDuration: 0.1, thenDragTo:
          phone.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.8)))
      _ = line.waitForExistence(timeout: 15)
    }
    XCTAssertTrue(line.exists, "no line of the office")
    screenshot("13-news")
    opens(line)
    XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30), "the line opens no app")
    hears("heard open /from-news")

    // After "off" the office gets no question.
    tap("Off")
    hears("off off")
    let asked = ask("/asked")
    XCTAssertNotEqual(asked, "0")
    comesBack()
    Thread.sleep(forTimeInterval: 10)
    XCTAssertEqual(ask("/asked"), asked, "the phone still asks")
    tap("State")
    hears("state off")
  }

  /// A tap opens the pile when iOS has put the line on one of its own. In the simulator's
  /// list it opens no app: a swipe to the right does, or shows the button "Open".
  private func opens(_ line: XCUIElement) {
    line.tap()
    let button = phone.buttons["Open"].firstMatch
    for _ in 1...3 where !app.wait(for: .runningForeground, timeout: 5) {
      if button.exists {
        print("NEWS the button")
        button.tap()
      } else if line.exists {
        print("NEWS a swipe")
        line.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.5)).press(
          forDuration: 0.05,
          thenDragTo: line.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.5)),
          withVelocity: .fast, thenHoldForDuration: 0)
      }
    }
  }

  private func comesBack() {
    XCUIDevice.shared.press(.home)
    Thread.sleep(forTimeInterval: 3)
    app.activate()
    XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30))
  }

  /// The app's own question names the office.
  private func answers(_ key: String) {
    let question = app.alerts.firstMatch
    XCTAssertTrue(question.waitForExistence(timeout: 30), "the app does not ask")
    let names = question.staticTexts.matching(
      NSPredicate(format: "label CONTAINS %@", "localhost")
    ).firstMatch
    XCTAssertTrue(names.exists, "it does not say which office")
    question.buttons[words(key)].firstMatch.tap()
  }
}
