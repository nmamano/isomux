import XCTest

/// A message to an agent, typed with the phone's keyboard, and its answer. The model
/// behind the agent is the test office's own (mobile/test/office.ts).
final class ChatsInAnOffice: OfficeTest {
  func testChatsInAnOffice() {
    startApp()
    openOffice(ask("/link"))
    consent()
    entersOffice("14-office", by: "preAuth.invite.accept")

    press("sidebar.show")
    let agent = app.webViews.buttons["Receptionist"].firstMatch
    XCTAssertTrue(agent.waitForExistence(timeout: 60), "no agent in the sidebar")
    waitUntilStill(agent)
    agent.tap()

    let message = app.webViews.textViews.firstMatch
    XCTAssertTrue(message.waitForExistence(timeout: 60), "no field for a message")
    waitUntilStill(message)
    write("Hello", in: message)
    screenshot("14-typed")
    press("common.send")
    hears("Good morning from the test office.")
    see("Hello")
    screenshot("14-answer")
  }
}
