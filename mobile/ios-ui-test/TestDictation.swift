import XCTest

/// The phone's own mic in a chat of the real office. WebKit has a pretend microphone and
/// recognizer in the simulator: it says "Test" again and again for as long as it listens.
/// Real words, and the phone's own questions, need a real iPhone.
final class DictatesAMessage: PhoneTest {
  func testDictatesAMessage() {
    startApp()
    openOffice(ask("/link"))
    consent()
    entersOffice("13-office", by: "preAuth.invite.accept")
    tap(words("sidebar.show"))
    tap("Receptionist")
    waitUntilStill(mic)
    XCTAssertEqual(draft, "")

    mic.tap()
    let question = app.alerts[words("mobile.consent.voice.title")].firstMatch
    XCTAssertTrue(question.waitForExistence(timeout: 60), "the app does not ask")
    question.buttons[words("mobile.consent.agree")].tap()
    grows(from: "")
    screenshot("13-listens")

    // Our app has a background audio mode, so iOS and WebKit let it listen behind the
    // home screen. Only the page ends it.
    XCUIDevice.shared.press(.home)
    Thread.sleep(forTimeInterval: 5)
    app.activate()
    XCTAssertTrue(app.wait(for: .runningForeground, timeout: 60), "the app does not come")
    XCTAssertTrue(mic.waitForExistence(timeout: 60), "the chat is gone")
    let kept = standsStill("after the home screen")
    XCTAssertTrue(kept.contains("Test"), "the words are gone")
    screenshot("13-back")
    let noWords = words("logView.voice.noWords")
    XCTAssertFalse(app.webViews.staticTexts[noWords].exists, "it says that it heard no words")

    // The button was off: a press starts it, with no question, and the next one ends it.
    mic.tap()
    grows(from: kept)
    mic.tap()
    _ = standsStill("after a press")
  }

  private var mic: XCUIElement {
    app.webViews.buttons[words("logView.voice.talkHint")].firstMatch
  }

  /// An empty field gives its placeholder as its value.
  private var draft: String {
    let field = app.webViews.textViews.firstMatch
    let text = field.value as? String ?? ""
    return text == field.placeholderValue ? "" : text
  }

  private func tap(_ name: String) {
    let button = app.webViews.buttons[name].firstMatch
    XCTAssertTrue(button.waitForExistence(timeout: 60), "no button \(name)")
    waitUntilStill(button)
    button.tap()
  }

  private func grows(from before: String) {
    for _ in 1...30 {
      let now = draft
      if now.count > before.count, now.contains("Test") { return }
      Thread.sleep(forTimeInterval: 1)
    }
    XCTFail("no words come: \(draft.suffix(80))")
  }

  /// The page's structure can get the last words some time after the field.
  private func standsStill(_ when: String) -> String {
    Thread.sleep(forTimeInterval: 3)
    let before = draft
    Thread.sleep(forTimeInterval: 10)
    let after = draft
    print("DICTATION \(when): \(before.count) letters, then \(after.count)")
    XCTAssertEqual(before.count, after.count, "it still listens \(when)")
    return after
  }
}
