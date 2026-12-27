import UIKit
import WebKit

/// Scheme, host and port of an address.
struct Origin: Equatable {
  private let scheme: String
  private let host: String
  private let port: Int

  init?(_ url: URL) {
    guard let scheme = url.scheme, let host = url.host else { return nil }
    self.init(scheme: scheme, host: host, port: url.port ?? 0)
  }

  init?(_ origin: WKSecurityOrigin) {
    self.init(scheme: origin.protocol, host: origin.host, port: origin.port)
  }

  /// A port of 0 is the scheme's own.
  private init?(scheme: String, host: String, port: Int) {
    self.scheme = scheme.lowercased()
    self.host = host.lowercased()
    guard let standard = ["https": 443, "http": 80][self.scheme] else { return nil }
    self.port = port == 0 ? standard : port
  }
}

/// An office, full screen, in a web view without Capacitor's bridge: the pages
/// come from the member's server, and nothing of the app is open to them. The
/// main frame stays on the office's origin.
class OfficeViewController: UIViewController, WKNavigationDelegate, WKUIDelegate {
  /// The office's first page arrived.
  var onFirstPage: () -> Void = {}
  /// The office does not load, and the view has nothing to show.
  var onFailure: () -> Void = {}

  private enum Stage { case opening, open, failed }
  private var stage = Stage.opening
  /// The page's process ended, and no page came after it yet.
  private var isBlank = false
  private var deaths: [Date] = []
  private let origin: Origin
  private let webView: WKWebView

  init(origin: Origin) {
    self.origin = origin
    let settings = WKWebViewConfiguration()
    settings.allowsInlineMediaPlayback = true
    settings.mediaTypesRequiringUserActionForPlayback = []
    // A sign-in at a provider opens its window after a request, not in the tap.
    settings.preferences.javaScriptCanOpenWindowsAutomatically = true
    settings.applicationNameForUserAgent = Self.userAgentEnd
    webView = WKWebView(frame: .zero, configuration: settings)
    super.init(nibName: nil, bundle: nil)
    modalPresentationStyle = .fullScreen
    webView.navigationDelegate = self
    webView.uiDelegate = self
    webView.allowsBackForwardNavigationGestures = true
    webView.isOpaque = false
    webView.backgroundColor = Self.background
    #if DEBUG
      webView.isInspectable = true
    #endif
  }

  required init?(coder: NSCoder) { fatalError("not made from a storyboard") }

  /// Safari's own end, and our token. An office tells people to leave a web
  /// view that does not name Safari (shared/in-app-view.ts).
  private static var userAgentEnd: String {
    let system = ProcessInfo.processInfo.operatingSystemVersion
    let app = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
    return "Version/\(system.majorVersion).\(system.minorVersion) Mobile/15E148 Safari/604.1"
      + " IsomuxApp/\(app ?? "0")"
  }

  private static let background = UIColor(red: 10 / 255, green: 14 / 255, blue: 22 / 255, alpha: 1)

  override func loadView() {
    view = UIView()
    view.backgroundColor = Self.background
    view.addSubview(webView)
    // The page gets the space that the clock, the camera and the home bar
    // leave. Under them, a page with viewport-fit=cover ends too early.
    webView.translatesAutoresizingMaskIntoConstraints = false
    let space = view.safeAreaLayoutGuide
    NSLayoutConstraint.activate([
      webView.topAnchor.constraint(equalTo: space.topAnchor),
      webView.bottomAnchor.constraint(equalTo: space.bottomAnchor),
      webView.leadingAnchor.constraint(equalTo: space.leadingAnchor),
      webView.trailingAnchor.constraint(equalTo: space.trailingAnchor),
    ])
  }

  /// The clock stands on our dark background.
  override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

  func open(_ url: URL) {
    webView.load(URLRequest(url: url))
    failUnlessPageComes()
  }

  /// A server can take the call and never answer.
  private func failUnlessPageComes() {
    DispatchQueue.main.asyncAfter(deadline: .now() + 20) { [weak self] in
      self?.failIfNothingShows()
    }
  }

  /// While a page of the office shows, it stays: it says itself that the
  /// office does not answer, and connects again.
  private func failIfNothingShows() {
    if stage == .opening || (stage == .open && isBlank) { fail() }
  }

  private func fail() {
    if stage == .failed { return }
    stage = .failed
    webView.stopLoading()
    // Both closures hold this controller: without them it ends, with its page.
    let report = onFailure
    onFirstPage = {}
    onFailure = {}
    report()
  }

  // MARK: Where the main frame may go

  func webView(
    _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    // A frame inside the page, or a new window (createWebViewWith).
    guard action.targetFrame?.isMainFrame == true, let url = action.request.url
    else { return decisionHandler(.allow) }
    if Origin(url) == origin || ["about", "blob"].contains(url.scheme) {
      return decisionHandler(.allow)
    }
    decisionHandler(.cancel)
    leave(to: url, tapped: action.navigationType == .linkActivated)
  }

  func webView(
    _ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
    for action: WKNavigationAction, windowFeatures: WKWindowFeatures
  ) -> WKWebView? {
    // An empty window waits for its address: nil tells the page to open again
    // when it has one.
    guard let url = action.request.url, let target = Origin(url) else { return nil }
    // The phone's browser does not hold the office's sign-in.
    if target == origin {
      webView.load(action.request)
    } else {
      leave(to: url, tapped: action.navigationType == .linkActivated)
    }
    return nil
  }

  /// Another site opens in the phone's browser. A mail address or a number
  /// opens its app, but only from a tap on a link. No other app opens.
  private func leave(to url: URL, tapped: Bool) {
    let isContact = ["mailto", "tel", "sms"].contains(url.scheme?.lowercased())
    if Origin(url) != nil || (isContact && tapped) { UIApplication.shared.open(url) }
  }

  // MARK: Pages that load, and pages that do not

  func webView(
    _ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
    decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
  ) {
    // A proxy answers for an office that is down. A locked office has a page.
    if response.isForMainFrame, let answer = response.response as? HTTPURLResponse,
      answer.statusCode >= 500, answer.value(forHTTPHeaderField: "X-Isomux-Locked") == nil
    {
      decisionHandler(.cancel)
      return failIfNothingShows()
    }
    decisionHandler(response.canShowMIMEType ? .allow : .cancel)
  }

  func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
    isBlank = false
    guard stage == .opening else { return }
    stage = .open
    onFirstPage()
  }

  func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    let error = error as NSError
    // Not a failure: a newer navigation took its place, or a rule above
    // stopped it (102: "frame load interrupted").
    let replaced = error.domain == NSURLErrorDomain && error.code == NSURLErrorCancelled
    let stopped = error.domain == "WebKitErrorDomain" && error.code == 102
    if !replaced && !stopped { failIfNothingShows() }
  }

  /// iOS can end the page's process, for example for its memory.
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    isBlank = true
    deaths = deaths.filter { $0.timeIntervalSinceNow > -60 } + [Date()]
    if stage == .opening || deaths.count > 3 { return fail() }
    webView.reload()
    failUnlessPageComes()
  }

  // MARK: Microphone and camera

  /// For the office's own page only, never a page inside it. The phone asks
  /// the person before the first use.
  func webView(
    _ webView: WKWebView, requestMediaCapturePermissionFor asker: WKSecurityOrigin,
    initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
    decisionHandler: @escaping (WKPermissionDecision) -> Void
  ) {
    decisionHandler(frame.isMainFrame && Origin(asker) == origin ? .grant : .deny)
  }
}
