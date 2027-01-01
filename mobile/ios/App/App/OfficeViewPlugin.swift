import Capacitor
import UIKit
import WebKit

/// `OfficeView` for the first screen (mobile/web/main.ts): opens an office over
/// it, ends that office, and opens other pages in the phone's browser. All of its
/// state belongs to the main thread.
@objc(OfficeViewPlugin)
public class OfficeViewPlugin: CAPPlugin, CAPBridgedPlugin {
  public let identifier = "OfficeViewPlugin"
  public let jsName = "OfficeView"
  public let pluginMethods: [CAPPluginMethod] = [
    CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "closeOffice", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "forget", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "keepOffices", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "takeTap", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "hasShare", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "forgetHistory", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "openOutside", returnType: CAPPluginReturnPromise),
  ]
  private var office: OfficeViewController?
  /// The call that opened the office.
  private var opening: CAPPluginCall?
  /// The person started the app, and no page knows it yet.
  private var isNewStart = true

  private static weak var current: OfficeViewPlugin?
  /// The person asked for the list of offices, and no page knows it yet.
  private static var wantsToLeave = false

  public override func load() { Self.current = self }

  /// The person took "Offices", in the menu of the app's icon or beside the
  /// home bar.
  @MainActor static func leave() {
    shareTurn.personChose()
    guard let office = current?.office else { return showOffices() }
    office.askToLeave { showOffices() }
  }

  /// The page gets the event "leave", or the answer of its next start().
  @MainActor private static func showOffices() {
    tap = nil
    // Capacitor drops the listeners when the page's process ends.
    if let current, current.hasListeners("leave") {
      current.notifyListeners("leave", data: [:])
    } else {
      wantsToLeave = true
    }
    current?.end("closed")
  }

  private static var shareTurn = ShareTurn()

  @MainActor static func goesAway() { shareTurn.wentAway() }

  /// The person can have shared something while the app was behind.
  @MainActor static func lookForShare() {
    let open = current?.office
    let isFree = tap == nil && open?.isBusy != true
    guard let share = shareTurn.next(open: open?.address, isFree: isFree) else { return }
    if let office = share.office { return self.open(.office(office)) }
    // The first screen says that it waits.
    current?.notifyListeners("tap", data: [:])
  }

  /// What the person did outside the app, until a page takes it.
  private static var tap: Tap?

  /// The person shared something to the open office or to another one, or opened a
  /// link.
  @MainActor static func open(_ tap: Tap) {
    switch tap {
    case .link, .message: shareTurn.personChose()
    case .office: break
    }
    guard let plugin = current, let open = plugin.office else {
      self.tap = tap
      // Before the page is there, its takeTap() finds it.
      current?.notifyListeners("tap", data: [:])
      return
    }
    // For a link, also one of this office, the first screen asks before it opens it.
    if case .office(let office) = tap, open.address == office { return open.share() }
    if case .message(let office, let path) = tap, open.address == office {
      // The page goes there with a new load, which ends a call.
      let show = { open.show(path) }
      return open.askToLeave(ifItEnds: show, show)
    }
    // The first screen opens the other one.
    let go = {
      self.tap = tap
      plugin.end("closed") { plugin.notifyListeners("tap", data: [:]) }
    }
    open.askToLeave(ifItEnds: go, go)
  }

  /// start() resolves with {as: "open" | "stay" | "leave"} (PageStart in
  /// mobile/web/native.ts).
  @objc func start(_ call: CAPPluginCall) {
    DispatchQueue.main.async { [weak self] in
      guard let self else { return }
      call.resolve(["as": Self.wantsToLeave ? "leave" : self.isNewStart ? "open" : "stay"])
      Self.wantsToLeave = false
      self.isNewStart = false
    }
  }

  /// open({url, origin, offices, voice, call}) resolves with {ended: "closed"} when
  /// the person left the office, or "failed" when a page of it does not load.
  /// offices is the text of both ways to the list of offices; voice and call have
  /// the words of VoiceQuestion and CallQuestion.
  @objc func open(_ call: CAPPluginCall) {
    guard let url = call.getString("url").flatMap(URL.init(string:)),
      let written = call.getString("origin"),
      let origin = URL(string: written).flatMap(Origin.init),
      Origin(url) == origin, let name = url.host?.lowercased()
    else { return call.reject("bad address") }
    guard let voice = VoiceQuestion(call.getObject("voice")),
      let question = CallQuestion(call.getObject("call"))
    else { return call.reject("no words") }
    let word = call.getString("offices", "")
    DispatchQueue.main.async { [weak self] in
      guard let self, let host = self.bridge?.viewController, self.office == nil
      else { return call.reject("an office is open") }
      let office = OfficeViewController(
        origin: origin, written: written, offices: word, voice: voice, call: question)
      self.office = office
      self.opening = call
      self.isNewStart = false
      Share.give(to: origin.text)
      Self.shareTurn.opened(origin.text)
      UIApplication.shared.shortcutItems = [
        UIApplicationShortcutItem(type: "leave", localizedTitle: word)
      ]
      office.onOffices = { Self.leave() }
      office.onFirstPage = { host.present(office, animated: false) }
      office.onFailure = { [weak self] in self?.end("failed") }
      if Self.forgottenHosts.contains(name) {
        Self.deleteCookies(of: name) {
          Self.forgottenHosts.removeAll { $0 == name }
          office.open(url)
        }
      } else {
        office.open(url)
      }
    }
  }

  /// closeOffice() resolves when another office can open.
  @objc func closeOffice(_ call: CAPPluginCall) {
    DispatchQueue.main.async { [weak self] in self?.end("closed") { call.resolve() } }
  }

  @MainActor private func end(_ how: String, then done: @escaping () -> Void = {}) {
    guard let office else { return done() }
    office.close()
    opening?.resolve(["ended": how])
    self.office = nil
    opening = nil
    // From below the office: a file picker over it goes too.
    guard let host = office.presentingViewController else { return done() }
    host.dismiss(animated: false, completion: done)
  }

  /// forget({origin, signOut}) deletes the person's yes for the microphone in that
  /// office and what waits to be shared to it, and with signOut the cookies of its
  /// host. An iPhone's other website data goes only for a whole site, and that can
  /// hold a second office.
  @objc func forget(_ call: CAPPluginCall) {
    guard let url = call.getString("origin").flatMap(URL.init(string:)),
      let origin = Origin(url), let host = url.host?.lowercased()
    else { return call.reject("bad address") }
    VoiceConsent.forget(origin)
    let signOut = call.getBool("signOut", false)
    Task { @MainActor in
      await PhoneNews.shared.forget(origin)
      Share.forget(origin.text)
      guard signOut else { return call.resolve() }
      if !Self.forgottenHosts.contains(host) { Self.forgottenHosts.append(host) }
      Self.deleteCookies(of: host) { call.resolve() }
    }
  }

  /// iOS writes a deleted cookie to disk some time later, and a person can end the
  /// app before that. So open() deletes the cookies of these hosts once more.
  private static var forgottenHosts: [String] {
    get { UserDefaults.standard.stringArray(forKey: "forgottenHosts") ?? [] }
    set { UserDefaults.standard.set(newValue, forKey: "forgottenHosts") }
  }

  @MainActor private static func deleteCookies(
    of host: String, then done: @escaping () -> Void
  ) {
    let store = WKWebsiteDataStore.default().httpCookieStore
    store.getAllCookies { cookies in
      let deleted = DispatchGroup()
      for cookie in cookies where cookie.domain.lowercased() == host {
        deleted.enter()
        store.delete(cookie) { deleted.leave() }
      }
      deleted.notify(queue: .main) { done() }
    }
  }

  /// keepOffices({offices: [{origin, name}]}): for the share sheet's extension and the
  /// notifications.
  @objc func keepOffices(_ call: CAPPluginCall) {
    let offices = (call.getArray("offices") ?? []).compactMap { entry -> OfficeStore.Office? in
      guard let entry = entry as? [String: Any], let address = entry["origin"] as? String,
        let origin = URL(string: address).flatMap(Origin.init)
      else { return nil }
      return OfficeStore.Office(
        office: origin.text, address: address, name: entry["name"] as? String)
    }
    Task { @MainActor in
      try? OfficeStore.write(offices)
      await PhoneNews.shared.keep(offices)
      call.resolve()
    }
  }

  /// The page hears "tap" when the person shared something or opened a link, and takes
  /// it here: {origin, path}, {link}, or {}.
  @objc func takeTap(_ call: CAPPluginCall) {
    DispatchQueue.main.async {
      let tap = Self.tap
      Self.tap = nil
      switch tap {
      case .office(let origin): call.resolve(["origin": origin, "path": "/"])
      case .message(let origin, let path): call.resolve(["origin": origin, "path": path])
      case .link(let address): call.resolve(["link": address])
      case nil: call.resolve([:])
      }
    }
  }

  /// {waits}: whether something shared waits for the first office.
  @objc func hasShare(_ call: CAPPluginCall) {
    DispatchQueue.main.async { call.resolve(["waits": Share.hasNoOffice]) }
  }

  /// Android's Back needs it. Nothing leads back through the history here.
  @objc func forgetHistory(_ call: CAPPluginCall) { call.resolve() }

  @objc func openOutside(_ call: CAPPluginCall) {
    guard let url = call.getString("url").flatMap(URL.init(string:)), url.scheme == "https"
    else { return call.reject("bad address") }
    DispatchQueue.main.async {
      UIApplication.shared.open(url)
      call.resolve()
    }
  }
}

/// Capacitor's controller of the first screen, with our plugin.
class FirstScreenController: CAPBridgeViewController {
  override func capacitorDidLoad() {
    bridge?.registerPluginInstance(OfficeViewPlugin())
  }
}
