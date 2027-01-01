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

    let line = brings("Ana")
    screenshot("13-news")
    opens(line)
    XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30), "the line opens no app")
    hears("heard open /from-news")

    // After "off" the office gets no question.
    tap("Off")
    hears("off off")
    asksNothing()
    tap("State")
    hears("state off")

    // Nor after the person removes the office, and its line goes. Another one still gets
    // its question. The phone's own yes stays.
    leaveByButton()
    press("mobile.addOffice")
    look(older)
    see("Older office")
    press("mobile.open")
    settles()
    tap("On")
    answers("mobile.push.allow")
    hears("on on phone")
    leaveByButton()
    pick(pushes)
    settles()
    tap("On")
    answers("mobile.push.allow")
    hears("on on phone")
    let second = brings("Ben")
    comesBack()
    XCTAssertEqual(ask("/iphone/news"), "2")
    leaveByButton()
    remove(pushes)
    XCTAssertEqual(ask("/iphone/news"), "1")
    let others = Int(ask("/asked/4178"))!
    asksNothing()
    XCTAssertGreaterThan(Int(ask("/asked/4178"))!, others, "no question to the other office")
    XCTAssertEqual(ask("/mixed-up"), "0", "an office hears of another one's item")
    // The list's clock stands in such a cell too, so an empty list has one.
    pullsTheList(until: phone.buttons["ListCell"].firstMatch)
    screenshot("13-removed")
    XCTAssertFalse(second.exists, "the line of a removed office stands")
  }

  /// A new item of the office: the phone says that it has it, and its line stands in
  /// the phone's list, which is open at the end.
  private func brings(_ name: String) -> XCUIElement {
    XCTAssertEqual(ask("/news?\(name)%20has%20a%20question"), "waits")
    comesBack()
    var isTold = false
    for _ in 1...30 where !isTold {
      isTold = ask("/news") == "told"
      if !isTold { Thread.sleep(forTimeInterval: 1) }
    }
    XCTAssertTrue(isTold, "the office does not hear that the phone has it")
    let line = phone.descendants(matching: .any)
      .matching(NSPredicate(format: "label CONTAINS %@", "\(name) has a question")).firstMatch
    pullsTheList(until: line)
    return line
  }

  private func pullsTheList(until shown: XCUIElement) {
    // From the upper edge, left of the clock's middle: the right side has the switches.
    for _ in 1...3 where !shown.exists {
      XCUIDevice.shared.press(.home)
      phone.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0))
        .press(forDuration: 0.1, thenDragTo:
          phone.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.8)))
      _ = shown.waitForExistence(timeout: 15)
    }
    XCTAssertTrue(shown.exists, "not in the phone's list: \(shown)")
  }

  /// The app asks the push office nothing when it comes back.
  private func asksNothing() {
    let asked = ask("/asked/4177")
    XCTAssertNotEqual(asked, "0")
    comesBack()
    Thread.sleep(forTimeInterval: 10)
    XCTAssertEqual(ask("/asked/4177"), asked, "the phone still asks")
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
}
