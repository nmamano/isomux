// Use "owner": only an office owner or the app's owner gets the owner's
// form with canManage.
permit (principal is AppListViewer, action == Action::"app.see", resource is ListedApp)
when {
  resource.use != "owner" || principal.officeOwner || resource.ownerIsViewer
};
