import Foundation

extension NewsRound {
  private static let mostBytes = 256 * 1024

  private struct Body: Encodable {
    let have: [String]
    let last: Bool?
  }

  /// With no cookie, and only to the office's own address: a redirect is no answer.
  static func post(_ office: NewsOffice, have: [String], isLast: Bool) async -> NewsAnswer? {
    guard let url = URL(string: office.address)?.appendingPathComponent("phone-news"),
      let body = try? JSONEncoder().encode(Body(have: have, last: isLast ? true : nil))
    else { return nil }
    var request = URLRequest(url: url)
    request.httpMethod = "POST"
    request.timeoutInterval = longest - 2
    request.setValue("Bearer \(office.secret)", forHTTPHeaderField: "authorization")
    request.setValue("application/json", forHTTPHeaderField: "content-type")
    request.httpBody = body
    let session = URLSession(configuration: .ephemeral, delegate: StayHere(), delegateQueue: nil)
    defer { session.invalidateAndCancel() }
    guard let (bytes, response) = try? await session.bytes(for: request),
      (response as? HTTPURLResponse)?.statusCode == 200
    else { return nil }
    var data = Data()
    do {
      for try await byte in bytes {
        data.append(byte)
        if data.count > mostBytes { return nil }
      }
    } catch { return nil }
    return try? JSONDecoder().decode(NewsAnswer.self, from: data)
  }

  private final class StayHere: NSObject, URLSessionTaskDelegate {
    func urlSession(
      _ session: URLSession, task: URLSessionTask,
      willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest
    ) async -> URLRequest? { nil }
  }
}
