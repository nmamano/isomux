import AuthenticationServices
import UIKit

/// The person at their company's provider, in the phone's sign-in sheet. The web view
/// keeps the pending sign-in, and gets only the office's answer. One sheet at a time.
@MainActor
final class CompanySignIn {
  /// Loads the office's callback with this query.
  var onAnswer: (String) -> Void = { _ in }
  /// The office signs people in at another address of its own, this one.
  var onOtherAddress: (String) -> Void = { _ in }

  private let office: Origin
  private var sheet: SignInSheet?
  /// The sheet itself does not keep it.
  private var place: SheetPlace?
  /// The person closed the last sheet and touched nothing since. An office could open
  /// one after the other.
  private var isUnwanted = false

  init(office: Origin) { self.office = office }

  func touched() { isUnwanted = false }

  func open(_ address: URL, state: String, over window: UIWindow?) {
    // A screen reader presses a button of the page with no touch.
    guard sheet == nil, !isUnwanted || UIAccessibility.isVoiceOverRunning, let window
    else { return }
    place = SheetPlace(window)
    let sheet = sheet(for: address) { [weak self] back, error in
      // iOS calls it on a queue of its own.
      Task { @MainActor in self?.ended(back, error, state: state) }
    }
    self.sheet = sheet
    if !sheet.start() { self.sheet = nil }
  }

  private func sheet(for address: URL, ended: @escaping @Sendable (URL?, Error?) -> Void)
    -> SignInSheet
  {
    #if DEBUG
      return TestSheet(address, ended: ended)
    #else
      return phoneSheet(for: address, ended: ended)
    #endif
  }

  /// Not in the `#if`: so the phone tests' build compiles it too.
  private func phoneSheet(for address: URL, ended: @escaping @Sendable (URL?, Error?) -> Void)
    -> SignInSheet
  {
    let sheet = ASWebAuthenticationSession(
      url: address, callback: .https(host: CompanyAnswer.host, path: CompanyAnswer.path),
      completionHandler: ended)
    sheet.presentationContextProvider = place
    return sheet
  }

  func close() {
    sheet?.cancel()
    sheet = nil
  }

  private func ended(_ back: URL?, _ error: Error?, state: String) {
    guard sheet != nil else { return }
    sheet = nil
    isUnwanted = (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin
    // A late answer goes to the office too: its page says to try again.
    guard let answer = back.flatMap(CompanyAnswer.init), answer.state == state else { return }
    // Without this, a hostile office could open the sign-in of another one and get its code.
    guard let from = URL(string: answer.office), Origin(from) == office else {
      return onOtherAddress(answer.office)
    }
    onAnswer(answer.query)
  }
}

/// The window under the sheet.
private final class SheetPlace: NSObject, ASWebAuthenticationPresentationContextProviding {
  private let window: UIWindow

  init(_ window: UIWindow) { self.window = window }

  func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
    window
  }
}

protocol SignInSheet: AnyObject {
  func start() -> Bool
  func cancel()
}

extension ASWebAuthenticationSession: SignInSheet {}

#if DEBUG
  /// In the test build: a stand-in for the phone's sheet. The test computer
  /// (mobile/test/office.ts) says at which address the sheet ends, or that the person
  /// closed it.
  private final class TestSheet: SignInSheet {
    private let task: URLSessionDataTask

    init(_ address: URL, ended: @escaping @Sendable (URL?, Error?) -> Void) {
      let carried = address.absoluteString
        .addingPercentEncoding(withAllowedCharacters: .alphanumerics)!
      let door = URL(string: "http://localhost:4171/sheet?\(carried)")!
      task = URLSession.shared.dataTask(with: door) { data, response, _ in
        let isAnswer = (response as? HTTPURLResponse)?.statusCode == 200
        let end = isAnswer ? data.flatMap { URL(string: String(decoding: $0, as: UTF8.self)) } : nil
        // Not on the main queue, as iOS does it.
        ended(end, end == nil ? ASWebAuthenticationSessionError(.canceledLogin) : nil)
      }
    }

    func start() -> Bool {
      task.resume()
      return true
    }

    func cancel() { task.cancel() }
  }
#endif
