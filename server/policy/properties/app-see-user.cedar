// Use "see": no user, no app (an office owner and the app's owner have a
// user).
permit (principal is AppListViewer, action == Action::"app.see", resource is ListedApp)
when {
  resource.use != "see" || principal.hasUser
};
