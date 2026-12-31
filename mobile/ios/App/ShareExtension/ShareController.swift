import UIKit

/// Isomux in the share sheet of another app.
class ShareController: UIViewController {
  override func viewDidLoad() {
    super.viewDidLoad()
    // Only Cancel ends it, so that the copy goes too.
    isModalInPresentation = true
    let screens = UINavigationController(rootViewController: ShareScreen())
    addChild(screens)
    screens.view.frame = view.bounds
    screens.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    view.addSubview(screens.view)
    screens.didMove(toParent: self)
  }
}

/// Copies what the person shares and asks which office gets it. Apple lets it not
/// open the app, so its last words say to.
final class ShareScreen: UIViewController, UITableViewDataSource, UITableViewDelegate {
  private let id = UUID().uuidString
  private var copying: Task<Void, Never>?
  private var share: Share?
  private var offices: [OfficeStore.Office] = []
  /// In a UITableViewController, VoiceOver would not read the words: it reads a table's
  /// rows only.
  private let table = UITableView(frame: .zero, style: .insetGrouped)

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = table.backgroundColor
    table.dataSource = self
    table.delegate = self
    table.isHidden = true
    table.frame = view.bounds
    table.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    view.addSubview(table)
    navigationItem.leftBarButtonItem = UIBarButtonItem(
      systemItem: .cancel, primaryAction: UIAction { [weak self] _ in self?.cancel() })
    var waits = UIContentUnavailableConfiguration.loading()
    waits.text = Share.word("share_copying")
    contentUnavailableConfiguration = waits
    let given = extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? []
    copying = Task { await copy(given) }
  }

  private func copy(_ given: [NSExtensionItem]) async {
    let attachments = given.flatMap { $0.attachments ?? [] }
    guard attachments.count <= Share.mostFiles else { return say("share_many") }
    let shared = SharedItems(id: id)
    do {
      for one in attachments { try await shared.take(one) }
    } catch {
      Share.delete(id)
      // The person took Cancel.
      if !Task.isCancelled { say("share_failed") }
      return
    }
    // A browser gives the page's name here.
    let text = shared.text(after: given.compactMap { $0.attributedContentText?.string })
    guard !Task.isCancelled else { return Share.delete(id) }
    guard !text.isEmpty || !shared.files.isEmpty else { return say("share_failed") }
    share = Share(id: id, office: nil, text: text, files: shared.files, date: Date())
    offices = OfficeStore.read()
    if offices.count < 2 { return keep(for: offices.first?.office) }
    contentUnavailableConfiguration = nil
    navigationItem.title = Share.word("share_office")
    table.reloadData()
    table.isHidden = false
  }

  /// office: nil when the app has none yet.
  private func keep(for office: String?) {
    share?.office = office
    do {
      _ = try Share.make(id)
      try share?.put()
    } catch {
      Share.delete(id)
      return say("share_failed")
    }
    say("share_open", isDone: true)
  }

  /// The last words, and a button that ends it.
  private func say(_ word: String, isDone: Bool = false) {
    var words = UIContentUnavailableConfiguration.empty()
    words.text = Share.word(word)
    table.isHidden = true
    contentUnavailableConfiguration = words
    navigationItem.title = nil
    navigationItem.leftBarButtonItem = nil
    navigationItem.rightBarButtonItem = UIBarButtonItem(
      systemItem: isDone ? .done : .close,
      primaryAction: UIAction { [weak self] _ in self?.end(isDone: isDone) })
  }

  private func cancel() {
    copying?.cancel()
    Share.delete(id)
    end(isDone: false)
  }

  private func end(isDone: Bool) {
    if isDone {
      extensionContext?.completeRequest(returningItems: nil)
    } else {
      extensionContext?.cancelRequest(withError: CocoaError(.userCancelled))
    }
  }

  // MARK: The offices

  func tableView(_ table: UITableView, numberOfRowsInSection section: Int) -> Int {
    offices.count
  }

  func tableView(_ table: UITableView, cellForRowAt path: IndexPath) -> UITableViewCell {
    let office = offices[path.row]
    let cell = UITableViewCell()
    var row = cell.defaultContentConfiguration()
    // The name comes from a server that anyone can run, so the address stands with it.
    row.text = office.name ?? office.address
    row.secondaryText = office.name == nil ? nil : office.address
    cell.contentConfiguration = row
    cell.accessibilityTraits = .button
    return cell
  }

  func tableView(_ table: UITableView, didSelectRowAt path: IndexPath) {
    keep(for: offices[path.row].office)
  }
}
