import WebKit

/// The messages between the office's page and the app
/// (internal-docs/mobile-apps.md, section 7).
final class AppChannel: NSObject, WKScriptMessageHandler {
  /// Whether a call of the page has the microphone.
  var onCall: (Bool) -> Void = { _ in }

  private static let name = "isomuxApp"
  private let office: Origin
  /// The office's origin as a page writes it: without the port of its scheme.
  private let written: String
  private weak var webView: WKWebView?
  /// What the page takes, from its hello. Nil before it: then nothing goes there.
  private var pageTakes: [String]?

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
      onCall(false)
      send(["type": "hello", "phone": "ios", "takes": ["call"]])
    case "call":
      if pageTakes != nil { onCall(fields["on"] as? Bool ?? false) }
    default: break
    }
  }

  /// False when the page does not hear it.
  func endCall() -> Bool {
    guard pageTakes?.contains("call-end") == true else { return false }
    send(["type": "call-end"])
    return true
  }

  /// The page is gone, or another one took its place.
  func forgetPage() {
    pageTakes = nil
    onCall(false)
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
