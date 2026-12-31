import Foundation

// The way back of a company's sign-in (mobile/ios/App/App/CompanyAnswer.swift), on the
// Mac. These are the cases of CompanyAnswerTest.java of Android.
//
//   swiftc -o company mobile/ios/App/App/CompanyAnswer.swift \
//     mobile/test/ios-company.swift && ./company

private let end = "https://isomux.com/app/signed-in#"
private var faults = 0

@main struct CompanyTest {
  static func main() {
    let login = "https://login.example/authorize"
    equal(state(login + "?a=b&state=app.1-_"), "app.1-_", "a marked sign-in")
    for address in [
      login + "?state=1", login + "?mystate=app.1", login + "?state=app.1&state=app.2",
      login + "#state=app.1", "http://login.example/authorize?state=app.1",
      "isomux://login.example/authorize?state=app.1", "https://login.example/",
    ] { equal(state(address), nil, address) }

    let came = answer(
      end + "office=https%3A%2F%2Foffice.example%3A8443&answer=code%3Da%252Fb%26state%3Dapp.1")
    equal(came?.office, "https://office.example:8443", "the office")
    // The code keeps its own coding.
    equal(came?.query, "code=a%2Fb&state=app.1", "the query")
    equal(came?.state, "app.1", "the state")
    for query in ["code%3Da", "state%3Dapp.1%26state%3Dapp.2"] {
      let answer = answer(end + "office=o&answer=" + query)
      equal(answer?.office, "o", query)
      equal(answer?.state, nil, query)
    }

    let fine = "office=o&answer=state%3Dapp.1"
    for address in [
      "https://isomux.com/app/signed-in", end + "office=o", end + "answer=state%3Dapp.1",
      end + "office=p&" + fine, "https://isomux.com/app/signed-in?" + fine,
      "https://isomux.com/open#" + fine, "https://isomux.com.example/app/signed-in#" + fine,
      "http://isomux.com/app/signed-in#" + fine,
    ] { equal(answer(address)?.query, nil, address) }

    print(faults == 0 ? "COMPANY ok" : "COMPANY \(faults) faults")
    exit(faults == 0 ? 0 : 1)
  }

  private static func state(_ address: String) -> String? {
    CompanyAnswer.state(of: URL(string: address)!)
  }

  private static func answer(_ address: String) -> CompanyAnswer? {
    CompanyAnswer(URL(string: address)!)
  }

  private static func equal(_ is_: String?, _ wanted: String?, _ what: String) {
    if is_ == wanted { return }
    faults += 1
    print("\(what): \(is_ ?? "nil"), not \(wanted ?? "nil")")
  }
}
