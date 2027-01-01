import Foundation

// Seals an address as the app does: to the given key, and to the app's own. The test
// around it is ios-wake.ts.
@main struct SealTest {
  static func main() {
    let (key, phone) = (CommandLine.arguments[1], CommandLine.arguments[2])
    let now = Date(timeIntervalSince1970: 20_818.9 * 86_400)
    print(WakeAddress.make(phone, now: now, key: (12, key)) ?? "nothing")
    print(WakeAddress.make(phone, now: now) ?? "nothing")
  }
}
