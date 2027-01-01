import Foundation

/// What the person did outside the app.
enum Tap {
  /// They shared something to this office (Origin.text).
  case office(String)
  /// They tapped a notification of this office (Origin.text). The page checks the path.
  case message(office: String, path: String)
  /// The address that they opened with the app, unread.
  case link(String)

  /// Nil without a link after its "#".
  init?(_ address: URL) {
    guard address.fragment?.isEmpty == false else { return nil }
    self = .link(address.absoluteString)
  }
}
