import Capacitor
import UIKit

/// `OfficeView` for the first screen (mobile/web/main.ts): opens an office over
/// it, and opens other pages in the phone's browser.
@objc(OfficeViewPlugin)
public class OfficeViewPlugin: CAPPlugin, CAPBridgedPlugin {
  public let identifier = "OfficeViewPlugin"
  public let jsName = "OfficeView"
  public let pluginMethods: [CAPPluginMethod] = [
    CAPPluginMethod(name: "open", returnType: CAPPluginReturnPromise),
    CAPPluginMethod(name: "openOutside", returnType: CAPPluginReturnPromise),
  ]
  private var office: OfficeViewController?

  /// open({url, origin}) resolves with {ended: "failed"} when a page of the
  /// office does not load.
  @objc func open(_ call: CAPPluginCall) {
    guard let url = call.getString("url").flatMap(URL.init(string:)),
      let origin = call.getString("origin").flatMap(URL.init(string:)).flatMap(Origin.init),
      Origin(url) == origin
    else { return call.reject("bad address") }
    DispatchQueue.main.async { [weak self] in
      guard let self, let host = self.bridge?.viewController, self.office == nil
      else { return call.reject("an office is open") }
      let office = OfficeViewController(origin: origin)
      self.office = office
      office.onFirstPage = { host.present(office, animated: false) }
      office.onFailure = { [weak self] in
        let end = {
          self?.office = nil
          call.resolve(["ended": "failed"])
        }
        if office.presentingViewController == nil { return end() }
        office.dismiss(animated: false, completion: end)
      }
      office.open(url)
    }
  }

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
