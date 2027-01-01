import BackgroundTasks

/// iOS starts the app now and then, when it likes: then it asks the offices with no push.
enum NewsRefresh {
  static let name = "com.isomux.app.news"

  /// The extension may ask too. The newest request takes the place of the one before.
  static func request() {
    let request = BGAppRefreshTaskRequest(identifier: name)
    request.earliestBeginDate = Date().addingTimeInterval(15 * 60)
    // It fails while the person has it off for the app. Then only wake-ups are left.
    try? BGTaskScheduler.shared.submit(request)
  }
}
