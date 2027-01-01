import WebKit

/// The messages between the office's page and the app
/// (internal-docs/mobile-apps.md, section 7).
@MainActor final class AppChannel: NSObject, WKScriptMessageHandler {
  /// Whether a call of the page has the microphone.
  var onCall: (Bool) -> Void = { _ in }
  /// The page said hello: it can take what waits for it.
  var onHello: () -> Void = {}
  /// The id, the file and the offset.
  var onShareRead: (String, Int, Int) -> Void = { _, _, _ in }
  var onShareEnd: (String) -> Void = { _ in }
  /// "on", "state" or "off".
  var onNotifications: (String) -> Void = { _ in }

  private static let name = "isomuxApp"
  private static let takes = ["call", "share", "dictate", "notifications"]
  /// A page that says nothing for this long has no channel.
  static let helloTime: Duration = .seconds(20)
  private let office: Origin
  /// The office's origin as a page writes it: without the port of its scheme.
  private let written: String
  private weak var webView: WKWebView?
  /// What the page takes, from its hello. Nil before it: then nothing goes there.
  private var pageTakes: [String]?
  /// An office's own page, and no page of the sign-in.
  private(set) var isSignedIn = false

  init(office: Origin, written: String) {
    self.office = office
    self.written = written
  }

  /// Call it before the web view is made. Android gives its pages the same
  /// object, and none to an agent's file: that has an origin of its own, "null".
  func join(_ scripts: WKUserContentController) {
    scripts.add(self, name: Self.name)
    guard let origin = Self.json([written]) else { return }
    scripts.addUserScript(
      WKUserScript(
        source: """
          (() => {
            if (self.origin !== \(origin)[0]) return;
            const app = webkit.messageHandlers.\(Self.name);
            window.\(Self.name) = {
              onmessage: null,
              postMessage: (text) => app.postMessage(String(text)),
            };
          })();
          """, injectionTime: .atDocumentStart, forMainFrameOnly: true))
  }

  func speak(to webView: WKWebView) { self.webView = webView }

  /// Each document can reach the handler without the script above, so this check
  /// is the one that counts.
  func userContentController(
    _ scripts: WKUserContentController, didReceive message: WKScriptMessage
  ) {
    guard message.frameInfo.isMainFrame, Origin(message.frameInfo.securityOrigin) == office,
      let text = message.body as? String,
      let fields = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any]
    else { return }
    switch fields["type"] as? String {
    case "hello":
      pageTakes = (fields["takes"] as? [Any])?.compactMap { $0 as? String } ?? []
      isSignedIn = fields["signedIn"] as? Bool ?? false
      onCall(false)
      greet()
      onHello()
    case "call":
      if pageTakes != nil { onCall(fields["on"] as? Bool ?? false) }
    case "share-read":
      guard pageTakes != nil, let id = fields["id"] as? String else { return }
      onShareRead(id, fields["file"] as? Int ?? -1, fields["offset"] as? Int ?? -1)
    case "share-end":
      if pageTakes != nil, let id = fields["id"] as? String { onShareEnd(id) }
    case "notifications":
      if isSignedIn, let want = fields["want"] as? String { onNotifications(want) }
    default: break
    }
  }

  /// Again when the phone has a new address: the page looks at its notifications then.
  func greet() {
    if isHeard { send(["type": "hello", "phone": "ios", "takes": Self.takes]) }
  }

  func notifications(_ want: String, _ answer: [String: Any]) {
    guard isHeard else { return }
    send(["type": "notifications", "want": want].merging(answer) { mine, _ in mine })
  }

  /// False when the page does not take it now.
  func open(_ path: String) -> Bool {
    guard isSignedIn, pageTakes?.contains("open") == true else { return false }
    send(["type": "open", "path": path])
    return true
  }

  var isHeard: Bool { pageTakes != nil }

  var takesShare: Bool { pageTakes?.contains("share") == true }

  /// message: Share.message, or a part of its files.
  func share(_ message: [String: Any]) { if isHeard { send(message) } }

  /// False when the page does not hear it.
  func endCall() -> Bool {
    guard pageTakes?.contains("call-end") == true else { return false }
    send(["type": "call-end"])
    return true
  }

  /// The page is gone, or another one took its place.
  func forgetPage() {
    pageTakes = nil
    isSignedIn = false
    onCall(false)
  }

  /// The office is gone from the screen.
  func end() {
    pageTakes = nil
  }

  private func send(_ message: [String: Any]) {
    guard let text = Self.json(message) else { return }
    // A new document can come before this runs.
    webView?.callAsyncJavaScript(
      "if (self.origin === origin) window.\(Self.name)?.onmessage?.({ data: text });",
      arguments: ["origin": written, "text": text], in: nil, in: .page)
  }

  private static func json(_ value: Any) -> String? {
    (try? JSONSerialization.data(withJSONObject: value)).map { String(decoding: $0, as: UTF8.self) }
  }
}

/// The question before the person leaves an office with a call.
struct CallQuestion {
  let leave: String
  let end: String
  let stay: String

  /// The words come from the app's page (mobile/web/main.ts).
  init?(_ words: [String: Any]?) {
    guard let leave = words?["leave"] as? String, let end = words?["end"] as? String,
      let stay = words?["stay"] as? String
    else { return nil }
    self.leave = leave
    self.end = end
    self.stay = stay
  }
}
