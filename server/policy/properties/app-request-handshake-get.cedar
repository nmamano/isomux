// Only a GET is bounced into the sign-in.
permit (principal is AppRequester, action == Action::"app.request", resource is AppHostRequest)
when { resource.use != "handshake" || resource.method == "get" };
