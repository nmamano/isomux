import SwiftUI

@main
struct CapacitorApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) var appDelegate

    var body: some Scene {
        WindowGroup {
            CapacitorView()
                .ignoresSafeArea()
                // Not to Capacitor, which keeps the last address and gives it to
                // every plugin: this one can hold a sign-in link.
                .onOpenURL { open($0) }
                .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                    if let address = activity.webpageURL { open(address) }
                }
        }
    }

    /// "Open in the Isomux app". Without a link in it, only the app opens.
    private func open(_ address: URL) {
        if let tap = Tap(address) { OfficeViewPlugin.open(tap) }
    }
}
