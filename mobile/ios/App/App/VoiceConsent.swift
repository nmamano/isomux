import Foundation

/// The question before an office first uses the microphone: who gets the
/// person's voice.
struct VoiceQuestion {
  let title: String
  let text: String
  let agree: String
  let decline: String
  let privacy: String
  let privacyPage: URL

  /// The words come from the app's page (mobile/web/main.ts).
  init?(_ words: [String: Any]?) {
    guard let title = words?["title"] as? String, let text = words?["text"] as? String,
      let agree = words?["agree"] as? String, let decline = words?["decline"] as? String,
      let privacy = words?["privacy"] as? String,
      let page = (words?["privacyUrl"] as? String).flatMap(URL.init(string:))
    else { return nil }
    self.title = title
    self.text = text
    self.agree = agree
    self.decline = decline
    self.privacy = privacy
    privacyPage = page
  }
}

/// The offices where the person agreed to it.
enum VoiceConsent {
  private static let key = "voiceOffices"

  private static var offices: [String] {
    get { UserDefaults.standard.stringArray(forKey: key) ?? [] }
    set { UserDefaults.standard.set(newValue, forKey: key) }
  }

  static func has(_ origin: Origin) -> Bool { offices.contains(origin.text) }

  static func give(_ origin: Origin) {
    if !has(origin) { offices.append(origin.text) }
  }

  static func forget(_ origin: Origin) { offices.removeAll { $0 == origin.text } }
}
