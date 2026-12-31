import Foundation

/// The way back of a sign-in with a company account (internal-docs/mobile-apps.md,
/// section 2). The office marks the sign-in in its `state`, and its answer comes to the
/// phone's sign-in sheet at an address that only our app can take.
struct CompanyAnswer {
  static let host = "isomux.com"
  static let path = "/app/signed-in"

  /// The office that gave the answer, as it names itself.
  let office: String
  /// The query of the office's callback, as it came.
  let query: String
  let state: String?

  /// The state of a sign-in that an office began for this app. Nil for any other address.
  static func state(of address: URL) -> String? {
    guard address.scheme?.lowercased() == "https", address.host != nil,
      let state = value("state", in: address.query), state.hasPrefix("app.")
    else { return nil }
    return state
  }

  init?(_ address: URL) {
    guard address.scheme?.lowercased() == "https", address.host?.lowercased() == Self.host,
      address.path == Self.path, let words = address.fragment,
      let office = Self.value("office", in: words), let query = Self.value("answer", in: words)
    else { return nil }
    self.office = office
    self.query = query
    state = Self.value("state", in: query)
  }

  /// The one with this name, decoded. Nil when it is missing or stands twice.
  private static func value(_ name: String, in query: String?) -> String? {
    var parts = URLComponents()
    parts.percentEncodedQuery = query.flatMap { URLComponents(string: "?" + $0)?.percentEncodedQuery }
    let all = (parts.queryItems ?? []).filter { $0.name == name }
    return all.count == 1 ? all[0].value : nil
  }
}
