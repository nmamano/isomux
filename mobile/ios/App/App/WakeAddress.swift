import CryptoKit
import Foundation

/// Where our server wakes this phone, sealed so that only that server reads it. The form is
/// in wake-server/address.ts, and may never change.
enum WakeAddress {
  /// The public half of our server's key, 65 bytes in base64.
  static let key = (
    number: 1,
    bytes: "BMylSKDx9iXnnc0yBDjnI17HMIpx3FrekpnWYytldsLN+HCuOC26V4T6OJlPtvl9kbz/1hkE/PM4/plEEuIUSWM="
  )
  private static let info = "isomux wake address 1"
  private static let inside = 128
  private static let days = 35
  /// An office gets a new one after this time.
  static let fresh: TimeInterval = 7 * 24 * 60 * 60

  /// phone: Apple's address of it, in hex.
  static func make(_ phone: String, now: Date = Date(), key: (number: Int, bytes: String) = key)
    -> String?
  {
    guard let bytes = Data(base64Encoded: key.bytes),
      let to = try? P256.KeyAgreement.PublicKey(x963Representation: bytes)
    else { return nil }
    let phone = stride(from: 0, to: phone.count, by: 2).compactMap { at in
      UInt8(phone.dropFirst(at).prefix(2), radix: 16)
    }
    guard !phone.isEmpty, phone.count <= inside - 3 else { return nil }
    let last = UInt16(now.timeIntervalSince1970 / 86_400) + UInt16(days)
    var plain = Data([UInt8(last >> 8), UInt8(last & 255), UInt8(phone.count)]) + phone
    plain.append(Data(count: inside - plain.count))
    guard
      var sender = try? HPKE.Sender(
        recipientKey: to, ciphersuite: .P256_SHA256_AES_GCM_256, info: Data(info.utf8)),
      let sealed = try? sender.seal(plain, authenticating: Data("\(key.number)".utf8))
    else { return nil }
    return "\(key.number).\((sender.encapsulatedKey + sealed).base64url)"
  }
}
