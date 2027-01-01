import BackgroundTasks
import CryptoKit
import UIKit
import UserNotifications

/// The notifications of the offices on this iPhone (internal-docs/mobile-apps.md, section 7,
/// "Notifications on and off"): the person turns them on in an office, and its page keeps
/// this phone in the member's list.
@MainActor final class PhoneNews: NSObject, UNUserNotificationCenterDelegate {
  static let shared = PhoneNews()

  /// The offices of this phone have a new address of it, so their pages look again.
  var onNewAddress: () -> Void = {}
  private let center = UNUserNotificationCenter.current()
  /// Apple's address of this phone, since the start of the app.
  private var phone: String?
  private var waiting: [CheckedContinuation<Void, Never>] = []
  private var look: Task<Void, Never>?

  /// The page's answer after "on" waits this long for Apple's address.
  private static let appleTime: Duration = .seconds(10)
  /// A session of an office ends 30 days after its last use.
  private static let reopenAfter: TimeInterval = 28 * 24 * 60 * 60

  // MARK: The app starts, comes and goes

  func start() {
    // It stays ours only with handleApplicationNotifications off in capacitor.config.json.
    center.delegate = self
    BGTaskScheduler.shared.register(forTaskWithIdentifier: NewsRefresh.name, using: .main) {
      task in MainActor.assumeIsolated { self.refresh(task) }
    }
  }

  /// The person has it in front of them. New lines come with no sound and no banner. Only
  /// here the app asks for Apple's address: a start by iOS gives no office a new one, and an
  /// app can stay in memory for weeks.
  func comes() {
    if NewsStore.read()?.offices.isEmpty == false {
      UIApplication.shared.registerForRemoteNotifications()
    }
    look?.cancel()
    look = Task {
      planReopen()
      await round { $0.sound = nil; $0.interruptionLevel = .passive }
    }
  }

  func goes() {
    look?.cancel()
    if NewsStore.read()?.offices.isEmpty == false { NewsRefresh.request() }
  }

  /// iOS started the app by itself. It is no start by the person, so nothing gets longer.
  private func refresh(_ task: BGTask) {
    NewsRefresh.request()
    let work = Task {
      await round()
      task.setTaskCompleted(success: !Task.isCancelled)
    }
    task.expirationHandler = { work.cancel() }
  }

  private func round(_ change: @escaping (UNMutableNotificationContent) -> Void = { _ in }) async {
    let round = NewsRound()
    guard let question = await round.begin(), !question.offices.isEmpty else { return }
    let answers = await round.answers(question)
    let result = await round.finish(question, answers) { result in
      let lines = await NewsLines.contents(result.news)
      lines.forEach(change)
      await NewsLines.clean(result.news, general: !lines.isEmpty || result.isWhole)
      return await NewsLines.add(lines, of: result.news)
    }
    if let result { await round.tell(result) }
  }

  /// Our server cannot say it: an office whose session ended wakes nobody.
  private func planReopen() {
    guard let offices = NewsStore.read()?.offices else { return }
    if offices.isEmpty {
      return center.removePendingNotificationRequests(withIdentifiers: [NewsLines.reopen])
    }
    let line = UNMutableNotificationContent()
    line.title = NewsLines.word("news_reopen")
    line.sound = .default
    center.add(
      UNNotificationRequest(
        identifier: NewsLines.reopen, content: line,
        trigger: UNTimeIntervalNotificationTrigger(
          timeInterval: Self.reopenAfter, repeats: false)))
  }

  // MARK: Apple's address of this phone

  func hasAddress(_ token: Data) {
    phone = token.map { String(format: "%02x", $0) }.joined()
    answerWaiting()
    Task { if await sealAddresses() { onNewAddress() } }
  }

  func hasNoAddress() { answerWaiting() }

  private func answerWaiting() {
    let all = waiting
    waiting = []
    all.forEach { $0.resume() }
  }

  private func waitForAddress() async {
    guard phone == nil else { return }
    let clock = Task {
      try? await Task.sleep(for: Self.appleTime)
      if !Task.isCancelled { answerWaiting() }
    }
    await withCheckedContinuation { done in
      waiting.append(done)
      UIApplication.shared.registerForRemoteNotifications()
    }
    clock.cancel()
  }

  /// Each office gets another text, so that two of them cannot compare it. The same one again
  /// while it is young: an office that could collect many could wake the phone too often.
  /// True when one is new.
  private func sealAddresses() async -> Bool {
    guard let phone else { return false }
    return await NewsStore.change { store in
      var isNew = false
      for at in store.offices.indices {
        let wake = store.offices[at].wake
        if let wake, wake.phone == phone, -wake.made.timeIntervalSinceNow < WakeAddress.fresh {
          continue
        }
        guard let address = WakeAddress.make(phone) else { continue }
        store.offices[at].wake = .init(address: address, phone: phone, made: Date())
        isNew = true
      }
      return isNew
    } ?? false
  }

  // MARK: The page's questions

  /// What the page wants: AppChannel's "notifications". ask: the app's own question, for an
  /// office that the person has not turned on.
  func answer(
    _ want: String, _ origin: Origin, address: String, ask: () async -> Bool
  ) async -> [String: Any] {
    guard let store = NewsStore.read() else { return ["state": "failed", "reason": "no-answer"] }
    let kept = store.offices.first { $0.office == origin.text }
    if want == "on" {
      if kept == nil, !(await ask()) { return ["state": "off"] }
      let isAllowed = (try? await center.requestAuthorization(options: [.alert, .sound])) ?? false
      guard isAllowed else { return ["state": "denied"] }
      let name = OfficeStore.read().first { $0.office == origin.text }?.name
      let isKept: Bool? = await NewsStore.change { store in
        if !store.offices.contains(where: { $0.office == origin.text }) {
          store.offices.append(.make(origin.text, address: address, name: name))
        }
        return true
      }
      guard isKept == true else { return ["state": "failed", "reason": "no-answer"] }
      await waitForAddress()
      _ = await sealAddresses()
      planReopen()
    } else {
      let settings = await center.notificationSettings()
      if settings.authorizationStatus == .denied {
        // With the phone, so that a sign-out finds it.
        return ["state": "denied"].merging(kept.map { ["phone": phone(for: $0)] } ?? [:]) { $1 }
      }
      if kept == nil { return ["state": "off"] }
    }
    guard let office = NewsStore.read()?.offices.first(where: { $0.office == origin.text })
    else { return ["state": "off"] }
    return ["state": "on", "phone": phone(for: office)]
  }

  /// What the page gives its office.
  private func phone(for office: NewsOffice) -> [String: Any] {
    let hash = Data(SHA256.hash(data: Data(office.secret.utf8))).base64url
    var phone: [String: Any] = [
      "secretHash": hash, "label": UIDevice.current.model,
    ]
    if let wake = office.wake { phone["address"] = wake.address }
    return phone
  }

  /// The first screen's list. An office that is not in it gets no question any more, also
  /// when forget() came at a bad moment.
  func keep(_ offices: [OfficeStore.Office]) async {
    let gone: [NewsOffice]? = await NewsStore.change { store in
      let isInList = { (one: NewsOffice) in offices.contains { $0.office == one.office } }
      let gone = store.offices.filter { !isInList($0) }
      store.offices.removeAll { !isInList($0) }
      for office in gone { store.places[office.id] = nil }
      for at in store.offices.indices {
        store.offices[at].name = offices.first { $0.office == store.offices[at].office }?.name
      }
      return gone
    }
    guard let gone, !gone.isEmpty else { return }
    for office in gone { await NewsLines.removeAll(of: office) }
    planReopen()
  }

  /// The person turned it off, signed out or removed the office.
  func forget(_ origin: Origin) async {
    let gone: NewsOffice?? = await NewsStore.change { store in
      guard let at = store.offices.firstIndex(where: { $0.office == origin.text }) else {
        return nil
      }
      let office = store.offices.remove(at: at)
      store.places[office.id] = nil
      return office
    }
    if let office = gone ?? nil { await NewsLines.removeAll(of: office) }
    planReopen()
  }

  // MARK: The lines

  // iOS ends the app when the answer to a tap does not come on the main thread. An `async`
  // form of these two gives it on another one.

  /// Also while the app is in front.
  nonisolated func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
    withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    let isQuiet = notification.request.content.interruptionLevel == .passive
    DispatchQueue.main.async { done(isQuiet ? [.list] : [.banner, .list, .sound]) }
  }

  /// A tap leads only into an office of this phone. The page checks the path.
  nonisolated func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
    withCompletionHandler done: @escaping () -> Void
  ) {
    let about = response.notification.request.content.userInfo
    let (id, path) = (about["office"] as? String, about["url"] as? String)
    DispatchQueue.main.async {
      defer { done() }
      guard let id, let path, path.hasPrefix("/"),
        let office = NewsStore.read()?.offices.first(where: { $0.id == id })
      else { return }
      OfficeViewPlugin.open(.message(office: office.office, path: path))
    }
  }
}
