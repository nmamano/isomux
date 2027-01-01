import Combine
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

  /// The one written form, for what the app stores.
  var text: String { "\(scheme)://\(host):\(port)" }
}

/// An office, full screen, in a web view without Capacitor's bridge: the pages
/// come from the member's server, and nothing of the app is open to them. The
/// main frame stays on the office's origin.
class OfficeViewController: UIViewController, WKNavigationDelegate, WKUIDelegate,
  UIGestureRecognizerDelegate
{
  /// The office's first page arrived.
  var onFirstPage: () -> Void = {}
  /// The office does not load, and the view has nothing to show.
  var onFailure: () -> Void = {}
  /// The person wants the list of offices.
  var onOffices: () -> Void = {}

  private enum Stage { case opening, open, ended }
  /// The origin as a page writes it.
  private let written: String
  private var stage = Stage.opening
  /// The page's process ended, and no page came after it yet.
  private var isBlank = false
  private var deaths: [Date] = []
  private let origin: Origin
  private let voice: VoiceQuestion
  /// The page's question for the microphone that waits for the person. WebKit
  /// wants one answer to each.
  private var asked: ((WKPermissionDecision) -> Void)?
  private weak var dialog: UIAlertController?
  private let channel: AppChannel
  private let callWords: CallQuestion
  private var isInCall = false
  private weak var leaveDialog: UIAlertController?
  /// What a share to another office waits for, while the question stands: it goes on
  /// when the call ends by itself.
  private var shared: (() -> Void)?
  /// The person hung up to leave: this runs when the page has ended its call.
  private var leaving: (() -> Void)?
  private let webView: WKWebView
  /// The way out that a person sees, also in an office that is not signed in. The
  /// page does not reach it.
  private let offices = UIButton(type: .system)
  private var pageColour: AnyCancellable?
  /// The addresses that came before the office itself: its sign-in pages. Nil when no
  /// signed-in page has said hello since the last one of them.
  private var signInPages: Set<URL>?
  private var shareClock: Task<Void, Never>?
  private let shareReader = DispatchQueue(label: "com.isomux.app.share")
  /// The page of a locked office has no script, so it says no hello.
  private var isLocked = false
  private var isLight = false
  private let downloads = Downloads()
  private let company: CompanySignIn

  /// offices: the word on the button.
  /// written: the origin as a page writes it.
  init(
    origin: Origin, written: String, offices word: String, voice: VoiceQuestion, call: CallQuestion
  ) {
    self.origin = origin
    self.written = written
    self.voice = voice
    callWords = call
    company = CompanySignIn(office: origin)
    channel = AppChannel(office: origin, written: written)
    let settings = WKWebViewConfiguration()
    settings.allowsInlineMediaPlayback = true
    settings.mediaTypesRequiringUserActionForPlayback = []
    // A sign-in at a provider opens its window after a request, not in the tap.
    settings.preferences.javaScriptCanOpenWindowsAutomatically = true
    settings.applicationNameForUserAgent = Self.userAgentEnd
    channel.join(settings.userContentController)
    webView = WKWebView(frame: .zero, configuration: settings)
    super.init(nibName: nil, bundle: nil)
    channel.speak(to: webView)
    listen()
    modalPresentationStyle = .fullScreen
    webView.navigationDelegate = self
    webView.uiDelegate = self
    webView.allowsBackForwardNavigationGestures = true
    let touch = UITapGestureRecognizer(target: self, action: #selector(touched))
    touch.cancelsTouchesInView = false
    touch.delegate = self
    webView.addGestureRecognizer(touch)
    webView.isOpaque = false
    webView.backgroundColor = Self.background
    var look = UIButton.Configuration.plain()
    look.image = UIImage(named: "Offices")
    look.imagePadding = 6
    look.attributedTitle = AttributedString(
      word, attributes: AttributeContainer([.font: UIFont.systemFont(ofSize: 12)]))
    look.titleLineBreakMode = .byTruncatingTail
    // Clear of the screen's round corner. All of it takes the tap: it is low.
    look.contentInsets = NSDirectionalEdgeInsets(top: 0, leading: 28, bottom: 0, trailing: 8)
    offices.configuration = look
    offices.addAction(UIAction { [weak self] _ in self?.onOffices() }, for: .touchUpInside)
    #if DEBUG
      webView.isInspectable = true
    #endif
  }

  private func listen() {
    let office = origin
    downloads.show = { [weak self] in self?.show(over: $0) }
    company.onAnswer = { [weak self] in self?.signIn(with: $0) }
    company.onOtherAddress = { [weak self] in self?.tellAddress($0) }
    channel.onCall = { [weak self] in self?.call(isOn: $0) }
    channel.onHello = { [weak self] in
      self?.keepSignInPages()
      Share.restart()
      self?.share()
      self?.showWaiting()
    }
    channel.onNotifications = { [weak self] in self?.notifications($0) }
    PhoneNews.shared.onNewAddress = { [weak self] in self?.channel.greet() }
    channel.onShareRead = { [weak self] in self?.readShare($0, file: $1, offset: $2) }
    channel.onShareEnd = { [weak self] in
      Share.end($0, of: office.text)
      self?.share()
    }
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
    view.addSubview(offices)
    // The page gets the space that the clock, the camera and the home bar
    // leave. Under them, a page with viewport-fit=cover ends too early.
    webView.translatesAutoresizingMaskIntoConstraints = false
    offices.translatesAutoresizingMaskIntoConstraints = false
    let space = view.safeAreaLayoutGuide
    NSLayoutConstraint.activate([
      webView.topAnchor.constraint(equalTo: space.topAnchor),
      webView.bottomAnchor.constraint(equalTo: space.bottomAnchor),
      webView.leadingAnchor.constraint(equalTo: space.leadingAnchor),
      webView.trailingAnchor.constraint(equalTo: space.trailingAnchor),
      offices.leadingAnchor.constraint(equalTo: space.leadingAnchor, constant: 8),
      // The home bar is in the middle, 134 points wide or a little more.
      offices.trailingAnchor.constraint(lessThanOrEqualTo: view.centerXAnchor, constant: -70),
      offices.topAnchor.constraint(equalTo: webView.bottomAnchor),
      offices.bottomAnchor.constraint(equalTo: view.bottomAnchor),
    ])
    pageColour = webView.publisher(for: \.themeColor).sink { [weak self] in self?.fill(with: $0) }
  }

  override func viewIsAppearing(_ animated: Bool) {
    super.viewIsAppearing(animated)
    leaveSpaceForOffices()
  }

  override func viewSafeAreaInsetsDidChange() {
    super.viewSafeAreaInsetsDidChange()
    leaveSpaceForOffices()
  }

  /// An iPhone with a home button leaves no space under the page, and a phone on
  /// its side only a little. The window's own number: the view's has this in it.
  private func leaveSpaceForOffices() {
    guard let window = view.window else { return }
    let missing = max(0, 28 - window.safeAreaInsets.bottom)
    if additionalSafeAreaInsets.bottom != missing { additionalSafeAreaInsets.bottom = missing }
  }

  /// The space beside the page takes the page's theme colour, on our dark
  /// background. A sign-in page names none.
  private func fill(with colour: UIColor?) {
    func parts(_ colour: UIColor) -> [CGFloat] {
      var (red, green, blue, alpha) = (CGFloat(0), CGFloat(0), CGFloat(0), CGFloat(0))
      colour.getRed(&red, green: &green, blue: &blue, alpha: &alpha)
      return [red, green, blue, alpha]
    }
    let (below, above) = (parts(Self.background), parts(colour ?? .clear))
    let mixed = (0..<3).map { below[$0] * (1 - above[3]) + above[$0] * above[3] }
    view.backgroundColor = UIColor(red: mixed[0], green: mixed[1], blue: mixed[2], alpha: 1)
    isLight = 0.299 * mixed[0] + 0.587 * mixed[1] + 0.114 * mixed[2] > 0.5
    setNeedsStatusBarAppearanceUpdate()
    offices.tintColor = (isLight ? UIColor.black : .white).withAlphaComponent(0.85)
  }

  /// The clock stands on that colour.
  override var preferredStatusBarStyle: UIStatusBarStyle { isLight ? .darkContent : .lightContent }

  func open(_ url: URL) {
    // The person left it before the old sign-in was gone.
    guard stage == .opening else { return }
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
    let report = onFailure
    close()
    report()
  }

  /// Nothing comes from this controller after it.
  func close() {
    stage = .ended
    shareClock?.cancel()
    answer(.deny)
    isInCall = false
    leaving = nil
    shared = nil
    channel.onCall = { _ in }
    channel.end()
    company.close()
    webView.stopLoading()
    // The first closure holds this controller: without it the controller ends,
    // with its page.
    onFirstPage = {}
    onFailure = {}
    onOffices = {}
  }

  // MARK: Where the main frame may go

  func webView(
    _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    if action.shouldPerformDownload, let url = action.request.url,
      Origin(url) == origin || url.scheme == "blob"
    {
      return decisionHandler(.download)
    }
    // A frame inside the page, or a new window (createWebViewWith).
    guard action.targetFrame?.isMainFrame == true, let url = action.request.url
    else { return decisionHandler(.allow) }
    // A swipe back to the sign-in page: the new load would end a call. A step inside
    // the office does not come here.
    if action.navigationType == .backForward, signInPages?.contains(url) == true {
      return decisionHandler(.cancel)
    }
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
    if let state = CompanyAnswer.state(of: url) {
      return company.open(url, state: state, over: view.window)
    }
    let isContact = ["mailto", "tel", "sms"].contains(url.scheme?.lowercased())
    if Origin(url) != nil || (isContact && tapped) { UIApplication.shared.open(url) }
  }

  private func keepSignInPages() {
    guard channel.isSignedIn else {
      signInPages = nil
      return
    }
    guard signInPages == nil else { return }
    let history = webView.backForwardList
    var before = Set(history.backList.map(\.url))
    if let office = history.currentItem?.url { before.remove(office) }
    signInPages = before
  }

  // MARK: The way back from a company's sign-in

  @objc private func touched() { company.touched() }

  /// The page gets each tap too.
  func gestureRecognizer(
    _ mine: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer
  ) -> Bool { true }

  /// The office's own callback, in the web view: the pending sign-in is there.
  private func signIn(with query: String) {
    guard stage != .ended, let base = URL(string: origin.text),
      var address = URLComponents(url: base, resolvingAgainstBaseURL: false)
    else { return }
    address.path = "/auth/company/callback"
    address.percentEncodedQuery = query
    if let url = address.url { webView.load(URLRequest(url: url)) }
  }

  private func tellAddress(_ office: String) {
    guard stage != .ended else { return }
    let words = UIAlertController(
      title: nil,
      message: Share.word("company_address").replacingOccurrences(of: "{address}", with: office),
      preferredStyle: .alert)
    words.addAction(UIAlertAction(title: Share.word("close"), style: .cancel))
    top.present(words, animated: true)
  }

  // MARK: Pages that load, and pages that do not

  func webView(
    _ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
    decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
  ) {
    // A proxy answers for an office that is down. A locked office has a page.
    if response.isForMainFrame, let answer = response.response as? HTTPURLResponse {
      isLocked = answer.value(forHTTPHeaderField: "X-Isomux-Locked") != nil
      if answer.statusCode >= 500, !isLocked {
        decisionHandler(.cancel)
        return failIfNothingShows()
      }
    }
    // The main frame would show a picture in place of the office.
    if response.isForMainFrame, let url = response.response.url, Origin(url) == origin,
      !response.canShowMIMEType || isAttachment(response.response)
    {
      return decisionHandler(.download)
    }
    decisionHandler(response.canShowMIMEType ? .allow : .cancel)
  }

  private func isAttachment(_ response: URLResponse) -> Bool {
    let answer = response as? HTTPURLResponse
    return answer?.value(forHTTPHeaderField: "Content-Disposition")?.lowercased()
      .hasPrefix("attachment") == true
  }

  func webView(
    _ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload
  ) { downloads.take(download) }

  func webView(
    _ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload
  ) { downloads.take(download) }

  func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
    isBlank = false
    // A question and a call of the page before.
    refuse()
    channel.forgetPage()
    guard stage == .opening else { return }
    stage = .open
    onFirstPage()
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    // A page that said hello has it already.
    if !channel.isHeard { share() }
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
    if stage == .ended { return }
    isBlank = true
    deaths = deaths.filter { $0.timeIntervalSinceNow > -60 } + [Date()]
    if stage == .opening || deaths.count > 3 { return fail() }
    refuse()
    channel.forgetPage()
    webView.reload()
    failUnlessPageComes()
  }

  // MARK: Leaving with a call

  /// Runs `leave`, at once without a call. With one, it asks the person first, and
  /// nothing outside this controller knows of it before their yes. ifItEnds: what
  /// comes when the call ends by itself under the question.
  func askToLeave(ifItEnds: (() -> Void)? = nil, _ leave: @escaping () -> Void) {
    guard isInCall else { return leave() }
    guard leaving == nil else { return }
    if let old = leaveDialog {
      // The newest wish counts: a share can come while the question stands.
      leaveDialog = nil
      return old.dismiss(animated: false) { [weak self] in
        self?.askToLeave(ifItEnds: ifItEnds, leave)
      }
    }
    shared = ifItEnds
    let question = UIAlertController(
      title: callWords.leave, message: nil, preferredStyle: .alert)
    question.addAction(
      UIAlertAction(title: callWords.end, style: .destructive) { [weak self] _ in
        self?.questionEnds()
        self?.hangUp(then: leave)
      })
    question.addAction(
      UIAlertAction(title: callWords.stay, style: .cancel) { [weak self] _ in
        self?.questionEnds()
      })
    leaveDialog = question
    top.present(question, animated: true)
  }

  private func show(over screen: UIViewController) {
    guard stage != .ended else { return }
    // An iPad wants a place for the share sheet.
    screen.popoverPresentationController?.sourceView = view
    screen.popoverPresentationController?.sourceRect = CGRect(
      x: view.bounds.midX, y: view.bounds.midY, width: 0, height: 0)
    screen.popoverPresentationController?.permittedArrowDirections = []
    top.present(screen, animated: true)
  }

  /// A file picker can stand over the office.
  private var top: UIViewController {
    var top: UIViewController = self
    while let next = top.presentedViewController, !next.isBeingDismissed { top = next }
    return top
  }

  private func questionEnds() {
    leaveDialog = nil
    shared = nil
  }

  /// The page first sends what the person said last.
  private func hangUp(then leave: @escaping () -> Void) {
    guard isInCall, channel.endCall() else { return leave() }
    leaving = leave
    DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in self?.leaveNow() }
  }

  private func leaveNow() {
    let leave = leaving
    leaving = nil
    leave?()
  }

  private func call(isOn: Bool) {
    isInCall = isOn
    if isOn { return }
    if leaving != nil { return leaveNow() }
    let goesOn = shared
    shared = nil
    guard let question = leaveDialog else { return }
    leaveDialog = nil
    // iOS takes no screen away while it takes the question away.
    question.dismiss(animated: false) { goesOn?() }
  }

  // MARK: What the person shared

  var address: String { origin.text }

  /// The person is in a call or signs in, and may look at another app for it.
  var isBusy: Bool { isInCall || !channel.isSignedIn }

  /// Gives the page what the person shared to this office, now or when it says hello.
  func share() {
    shareClock?.cancel()
    guard stage == .open, let share = Share.waiting(for: origin.text) else { return }
    if channel.isSignedIn {
      if channel.takesShare { channel.share(share.message) } else { refuseShares() }
    } else if !channel.isHeard && !isLocked && !webView.isLoading {
      shareClock = Task { [weak self] in
        try? await Task.sleep(for: AppChannel.helloTime)
        guard !Task.isCancelled, let self, !channel.isHeard else { return }
        refuseShares()
      }
    }
  }

  // MARK: Notifications

  /// A tap on a line of this office, until its page takes it.
  private var waitingPath: String?

  func show(_ path: String) {
    waitingPath = path
    showWaiting()
  }

  private func showWaiting() {
    if let path = waitingPath, channel.open(path) { waitingPath = nil }
  }

  private func notifications(_ want: String) {
    let office = origin
    Task { [weak self, written] in
      if want == "off" {
        await PhoneNews.shared.forget(office)
        self?.channel.notifications(want, ["state": "off"])
      } else if want == "on" || want == "state" {
        let answer = await PhoneNews.shared.answer(want, office, address: written) {
          await self?.askForNotifications() ?? false
        }
        self?.channel.notifications(want, answer)
      }
    }
  }

  /// iOS asks once for the app. This is for each office.
  private func askForNotifications() async -> Bool {
    guard stage == .open else { return false }
    let host = URL(string: written)?.host ?? written
    let question = UIAlertController(
      title: nil,
      message: NewsLines.word("news_ask").replacingOccurrences(of: "{address}", with: host),
      preferredStyle: .alert)
    return await withCheckedContinuation { done in
      question.addAction(
        UIAlertAction(title: NewsLines.word("news_cancel"), style: .cancel) { _ in
          done.resume(returning: false)
        })
      question.addAction(
        UIAlertAction(title: NewsLines.word("news_allow"), style: .default) { _ in
          done.resume(returning: true)
        })
      top.present(question, animated: true)
    }
  }

  private func readShare(_ id: String, file: Int, offset: Int) {
    let office = origin.text
    Share.begin(id, of: office)
    shareReader.async { [weak self] in
      let part = Share.read(id, of: office, file: file, offset: offset)
      DispatchQueue.main.async { self?.channel.share(part) }
    }
  }

  /// The office is older than this.
  private func refuseShares() {
    Share.forget(origin.text)
    let words = UIAlertController(
      title: nil, message: Share.word("share_too_old"), preferredStyle: .alert)
    words.addAction(UIAlertAction(title: Share.word("close"), style: .cancel))
    top.present(words, animated: true)
  }

  // MARK: Microphone and camera

  /// For the office's own page only, never a page inside it. We ask the person
  /// before the first use in each office, and then the phone asks for the app.
  func webView(
    _ webView: WKWebView, requestMediaCapturePermissionFor asker: WKSecurityOrigin,
    initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
    decisionHandler: @escaping (WKPermissionDecision) -> Void
  ) {
    guard frame.isMainFrame, Origin(asker) == origin else { return decisionHandler(.deny) }
    if VoiceConsent.has(origin) { return decisionHandler(.grant) }
    // A dialog that iOS does not show would leave the page without an answer.
    guard stage == .open, asked == nil, view.window != nil, presentedViewController == nil
    else { return decisionHandler(.deny) }
    asked = decisionHandler
    askPerson()
  }

  private func askPerson() {
    let dialog = UIAlertController(
      title: voice.title, message: voice.text, preferredStyle: .alert)
    dialog.addAction(
      UIAlertAction(title: voice.agree, style: .default) { [weak self] _ in
        guard let self else { return }
        VoiceConsent.give(origin)
        answer(.grant)
      })
    dialog.addAction(
      UIAlertAction(title: voice.privacy, style: .default) { [weak self] _ in
        guard let self else { return }
        UIApplication.shared.open(voice.privacyPage)
        // Each button closes it: this one is no answer, so it comes again.
        if asked != nil { askPerson() }
      })
    dialog.addAction(
      UIAlertAction(title: voice.decline, style: .cancel) { [weak self] _ in self?.answer(.deny) })
    self.dialog = dialog
    present(dialog, animated: true)
  }

  /// The dialog stays: a tap closes it, and close() leaves it to whoever takes
  /// this controller away.
  private func answer(_ decision: WKPermissionDecision) {
    let waiting = asked
    asked = nil
    waiting?(decision)
  }

  /// No, without the person: the page that asked is gone.
  private func refuse() {
    if asked != nil { dialog?.dismiss(animated: false) }
    answer(.deny)
  }
}
