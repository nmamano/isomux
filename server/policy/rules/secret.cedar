// Which proxy connection swaps which secret, and which app reads which vault
// secret as a raw value (task 00d83732 slice 13, row 13 of
// internal-docs/policy-core-design.md). Facts: server/policy/secrets.ts.
// They decide alone, in place of the TS rules (frozen in
// server/test-support/secrets-frozen.ts).

// secret.swap: a connection that is not a member's swaps every secret; a
// member's connection swaps the office's and those of the members tied to
// its uid.
@id("secret-swap-all")
permit (principal is SecretClient, action == Action::"secret.swap", resource is Secret)
when { !principal.member };

@id("secret-swap-office")
permit (principal is SecretClient, action == Action::"secret.swap", resource is Secret)
when { resource.scope == "office" };

@id("secret-swap-tied")
permit (principal is SecretClient, action == Action::"secret.swap", resource is Secret)
when {
  resource.scope == "user" &&
  resource.secretUser != "" &&
  principal.userIds.contains(resource.secretUser)
};

// secret.appRead: a secret whose grant names the app (its name and creation
// time): an office secret, or a member secret of the app's owner.
@id("secret-app-office")
permit (principal is SecretApp, action == Action::"secret.appRead", resource is Secret)
when { resource.grants.contains(principal.appKey) && resource.scope == "office" };

@id("secret-app-owner")
permit (principal is SecretApp, action == Action::"secret.appRead", resource is Secret)
when {
  resource.grants.contains(principal.appKey) &&
  resource.scope == "user" &&
  principal.appOwner != "" &&
  principal.appOwner == resource.secretUser
};

// Facts no secret, connection or app can have: a bug in the loader, never a
// refusal. Each action reads only its own facts: grants are empty on
// secret.swap.
@id("secret-facts-invalid")
forbid (principal, action in [Action::"secret.swap", Action::"secret.appRead"], resource is Secret)
unless {
  ["office", "user"].contains(resource.scope) &&
  (resource.scope == "user") == (resource.secretUser != "") &&
  (if principal is SecretClient
   then principal.member == !principal.userIds.isEmpty() && resource.grants.isEmpty()
   else principal is SecretApp && principal.appKey != "")
};
