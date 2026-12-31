import UIKit

// SwiftUI owns the window, and a scene delegate that implements
// scene(_:openURLContexts:) would take URL delivery away from App.swift's .onOpenURL.
// So this has only what SwiftUI does not give: the menu of the app's icon, whose one
// entry is "Offices" (OfficeViewPlugin).
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  /// The entry started the app.
  func scene(
    _ scene: UIScene, willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    if connectionOptions.shortcutItem != nil { OfficeViewPlugin.leave() }
  }

  /// The app runs already.
  func windowScene(
    _ windowScene: UIWindowScene, performActionFor shortcutItem: UIApplicationShortcutItem,
    completionHandler: @escaping (Bool) -> Void
  ) {
    OfficeViewPlugin.leave()
    completionHandler(true)
  }
}
