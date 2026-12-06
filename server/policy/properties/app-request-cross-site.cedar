// A state-changing request whose Sec-Fetch-Site is present and not
// same-origin or none never reaches an app.
permit (principal is AppRequester, action == Action::"app.request", resource is AppHostRequest)
when {
  resource.use != "http" ||
  resource.method != "other" ||
  ["absent", "same-origin", "none"].contains(resource.site)
};
