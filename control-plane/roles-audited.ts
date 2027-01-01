// The surfaces that the reachability tests audited: what the web app and the
// deployed command import, by name.
import type { TableGrant } from "./roles.ts";

/**
 * EVERY CONTROL-PLANE RUNTIME NAME A SHIPPED WEB FILE USES, per module.
 *
 * The premise of `WEB_REACHABLE`, pinned to the real app: `web-reachability.test.ts`
 * reads every shipped file under `web/` and requires the names it uses from
 * each control-plane module to equal this list. A new import fails that test
 * until it is audited: cited in a `WEB_REACHABLE` entry, or listed in
 * `WEB_TABLE_FREE` with a reason.
 */
export const AUDITED_WEB_SURFACES: Readonly<Record<string, readonly string[]>> =
  {
    "app-access": [
      "APP_SCOPES",
      "createGrant",
      "exchangeCode",
      "grantsForAccount",
      "recordAppCall",
      "refreshTokens",
      "resolveAccessToken",
      "revokeGrantFor",
      "revokeToken",
    ],
    boot: ["DATABASE_IDENTITY_ENV", "proveDatabaseIdentity"],
    cancel: ["requestCancel", "requestUncancel"],
    "client-metadata": ["fetchClientMetadata", "redirectMatches"],
    incidents: [
      "incidentsWithKey",
      "openIncident",
      "opsIncidents",
      "postUpdateAsOperator",
      "postUpdateWithKey",
      "remakeStatusLink",
      "rotateIncidentKey",
      "statusIncidentFor",
      "statusListFor",
      "statusToken",
    ],
    enterprise: [
      "AGREEMENT",
      "MAX_COMPANY_LENGTH",
      "MAX_OFFICE_NAME_LENGTH",
      "MAX_SEATS",
      "changeSeats",
      "createEnterprise",
      "enterpriseFor",
      "hasEnterprise",
      "recordSeats",
      "removeOffice",
      "renameOffice",
      "renewSecret",
      "signAgreement",
    ],
    "enterprise-invoices": ["enterprisePortalUrl", "hostedPortalUrl"],
    "enterprise-billing": [
      "ADDED_SEAT_MONTH_USD",
      "MIN_SEATS",
      "MONTHLY_SEAT_USD",
      "YEARLY_SEAT_USD",
      "periodTotalUsd",
      "quoteSeatChange",
      "renewalDate",
    ],
    "mail-relay": ["makeMailRelayKey", "relayMail"],
    "mint-client": ["fetchInviteFromSeam", "seamConfigFrom"],
    "office-name": [
      "finishedOfficeName",
      "isOfficeNameCode",
      "typedOfficeName",
      "typingProblem",
      "validateOfficeName",
    ],
    operator: ["isOperator"],
    ops: ["acknowledgeInstance", "opsFloor", "opsInstance"],
    plans: ["PLANS", "planById", "planByProviderProduct", "resolveStripePrice"],
    progress: ["projectionFor"],
    reinstatement: [
      "prepareReinstatementCheckout",
      "recordFetchedExpiredReinstatementSession",
      "recordReinstatementCheckoutFailure",
      "recordReinstatementSession",
      "reinstatementSessionKey",
    ],
    report: ["credentialValues", "redactLogText"],
    requests: [
      "confirmHandoff",
      "requestInvite",
      "requestRestart",
      "saveCustomerKey",
    ],
    signup: [
      "GoogleSignInRemoved",
      "OFFICE_DOMAIN",
      "SubjectBindingConflict",
      "accountForDevSignIn",
      "accountForEmailSignIn",
      "advanceExpiredOrdinaryCheckout",
      "bindGoogleSubject",
      "changeAccountEmail",
      "checkoutInputsFor",
      "emailChangeRefusal",
      "heldUnpaidReservation",
      "instanceOwnedBy",
      "nameTakenRefusal",
      "originIsTrusted",
      "recordOrdinaryCheckoutSession",
      "recordTerminalOrdinarySession",
      "removeGoogleSignIn",
      "reservationByName",
      "reservationForInstance",
      "reservationIsDead",
      "reservationsForAccount",
      "reserveOffice",
      "sessionEpoch",
      "stripeCustomersForAccount",
      "validateSignup",
    ],
    "signup-gate": ["signupGate"],
    store: ["Store"],
    "stripe/billing-store": ["getAccount", "subscriptionForInstance"],
    "stripe/checkout": [
      "CheckoutCreationError",
      "couponRefusalReason",
      "endCheckoutSession",
      "openCheckout",
      "verifyFullDiscount",
    ],
    "stripe/client": ["StripeClient"],
    "stripe/customer-email": ["updateCustomerEmail"],
    "stripe/mode": ["resolveStripeMode", "stripeKeyFromEnv"],
    "stripe/reader": ["LiveStripeReader"],
  };

/** The Store methods the facade calls on its own store. Every other store
 * call happens inside a module named in `AUDITED_WEB_SURFACES`. */
export const AUDITED_WEB_STORE_CALLS: readonly string[] = [
  "close",
  "getInstance",
  "openRuntime",
  "unsubscribeWelcomeMail",
];

/**
 * The audited names that reach no table, and why.
 *
 * Keyed `<module>:<name>` like the citations in `WEB_REACHABLE`, so a name is
 * in exactly one of the two places and the reason is never optional.
 */
export const WEB_TABLE_FREE: Readonly<Record<string, string>> = {
  "boot:DATABASE_IDENTITY_ENV": "the name of an environment variable",
  "app-access:APP_SCOPES": "the scopes an app may be granted, a constant",
  "client-metadata:fetchClientMetadata":
    "fetches an app's client metadata document over HTTPS; no database",
  "client-metadata:redirectMatches": "compares two redirect URIs",
  "enterprise:AGREEMENT":
    "the standard agreement's version, PDF path and hash, a constant",
  "enterprise:MAX_COMPANY_LENGTH":
    "the company name's length bound, a constant",
  "enterprise:MAX_OFFICE_NAME_LENGTH":
    "the office name's length bound, a constant",
  "enterprise:MAX_SEATS": "the seat count's sanity bound, a constant",
  "enterprise-billing:ADDED_SEAT_MONTH_USD": "a price, a constant",
  "enterprise-billing:MIN_SEATS": "a seat count, a constant",
  "enterprise-billing:MONTHLY_SEAT_USD": "a price, a constant",
  "enterprise-billing:YEARLY_SEAT_USD": "a price, a constant",
  "enterprise-billing:periodTotalUsd": "multiplies a seat count by a price",
  "enterprise-billing:quoteSeatChange":
    "computes a seat change's cost from its arguments",
  "enterprise-billing:renewalDate": "date math on its arguments",
  "incidents:statusToken":
    "derives a customer's status link from the secret, its id and its generation",
  "mint-client:fetchInviteFromSeam":
    "an HTTP call to the provisioner's invite seam; the seam's reads are the provisioner's verbs",
  "mint-client:seamConfigFrom":
    "reads the seam address and credential from the environment",
  "office-name:finishedOfficeName": "rewrites its argument",
  "office-name:isOfficeNameCode": "a lookup in a constant",
  "office-name:typedOfficeName": "rewrites its argument",
  "office-name:typingProblem": "checks its argument against the name rule",
  "office-name:validateOfficeName": "checks its argument against the name rule",
  "plans:PLANS": "the plan catalog, a constant",
  "plans:planById": "a lookup in the plan catalog",
  "plans:planByProviderProduct": "a lookup in the plan catalog",
  "plans:resolveStripePrice": "maps a plan to its configured Stripe price",
  "reinstatement:reinstatementSessionKey":
    "derives an idempotency key from its arguments",
  "report:credentialValues":
    "lists credential values to redact from a log line",
  "report:redactLogText": "redacts a log line",
  "signup:GoogleSignInRemoved": "an error class",
  "signup:OFFICE_DOMAIN": "the office host suffix, a constant",
  "signup:SubjectBindingConflict": "an error class",
  "signup:checkoutInputsFor":
    "builds Checkout arguments from rows the caller read",
  "signup:nameTakenRefusal": "builds a refusal from its argument",
  "signup:originIsTrusted": "compares two origins",
  "signup:validateSignup": "validates the form without touching anything",
  "store:Store":
    "the class; the facade's calls on it are pinned as store:<method>",
  "store:close": "ends the pool after a failed identity proof",
  "stripe/checkout:CheckoutCreationError": "an error class",
  "stripe/checkout:couponRefusalReason": "formats a refusal sentence",
  "stripe/checkout:endCheckoutSession":
    "ends a Stripe Checkout session and reads it back; it writes nothing to the store",
  "stripe/checkout:openCheckout":
    "creates a Stripe Checkout session; it writes nothing to the store (stripe/checkout.ts)",
  "stripe/checkout:verifyFullDiscount":
    "reads one coupon from Stripe over HTTP; no database",
  "stripe/client:StripeClient": "HTTP to Stripe",
  "stripe/customer-email:updateCustomerEmail":
    "writes the Stripe customer's email; it writes nothing to the store",
  "stripe/mode:resolveStripeMode": "reads the Stripe mode from the environment",
  "stripe/mode:stripeKeyFromEnv": "reads the Stripe key from the environment",
  "stripe/reader:LiveStripeReader": "reads Checkout sessions from Stripe",
};

/**
 * WHAT THE AUDIT WALKED, as the roster it walked.
 *
 * `PROVISIONER_REACHABLE` is a claim about the verbs a particular set of
 * registered handlers and a particular set of non-handler surfaces can reach.
 * That set is the load-bearing half of the claim and it is not visible in the
 * verb list, so it is written down here and PINNED TO THE REAL ONE:
 * `cmdrun-reachability.test.ts` builds the actual roster through
 * `run-roster.ts` and requires it to equal these names, and reads the actual
 * `cmdRun` body and requires its call surface to equal the third list. A
 * handler or a surface added without an audit entry is a failing test rather
 * than a 42501 in production - which is what the previous version, a `via`
 * string nobody could check, could not offer (reviewer finding, 2026-08-12).
 *
 * Audited again for automatic provisioning on 2026-08-21. Provider handlers
 * register only when the process holds the required provider means.
 *
 * `set_dns` added 2026-08-21. It reads the instance and asset rows and raises
 * and clears attention, which is a SUBSET of what `verify_https` and
 * `remove_dns` already reach: attention_reasons SELECT/INSERT/UPDATE -
 * clearing is an UPDATE, not a delete - instances SELECT/UPDATE through the
 * attention summary, `sequences` UPDATE through the audit sequence, and
 * audit_events INSERT. The matrix already carries every one, so no term of it
 * depends on this handler. Its Cloudflare writes are not database verbs.
 *
 * `restart_for_updates` reads the instance and its operations and writes its
 * own operation and audit rows, which every handler here already does, so the
 * matrix covers it.
 */
export const AUDITED_HANDLER_KINDS = [
  "wait_for_ssh",
  "wait_for_package_manager",
  "first_contact",
  "install_customer_key",
  "arm_revocation",
  "set_dns",
  "repoint_dns",
  "run_installer",
  "restart_for_updates",
  "verify_https",
  "mint_invite",
  "revoke_access",
  "remove_dns",
] as const;

/** Registered ONLY when provider credentials exist. Every handler is audited
 * against the matrix; adding one must update its grants and citations. */
export const AUDITED_PROVIDER_HANDLER_KINDS = [
  "create_instance",
  "wait_for_address",
  "reboot",
  "power_off",
  "power_on",
  "cancel_asset",
] as const;

/** Registered only when the provisioner has test-mode Stripe access. */
export const AUDITED_STRIPE_HANDLER_KINDS = ["expire_checkout"] as const;

/**
 * Registered only when the provisioner holds the Resend key. Audited
 * 2026-11-10 (task 6eb1e7d6): `payment_notice` reads instances, subscriptions
 * and accounts (the address) and writes its own operation row and audit rows,
 * a subset of what the matrix already grants for the welcome series and the
 * webhook path. Its mail is not a database verb. 2026-12-01 (task 5f4c2004):
 * `payment_reminder` reads the same tables plus the operations and provider
 * assets the lifecycle tick's payment arm reads (loadPaymentLifecycleInputs),
 * and writes its own operation row and audit rows.
 */
export const AUDITED_MAIL_HANDLER_KINDS = [
  "payment_notice",
  "payment_reminder",
] as const;

/**
 * EVERYTHING `cmdRun` CALLS that is not a handler, as the names in its body.
 *
 * The handlers are the loop's work; these are the surfaces around it - the
 * open with the identity proof and the legacy intent migration inside it, the
 * state marker, the health reporter, the invite seam, the liveness watch and the
 * post-tick exit code - and each one can reach the database as
 * surely as a handler can. `mint_invite`'s seam is the proof: the verb the
 * 2026-08-12 run was refused is reached from `startMintSeam`, not from a
 * handler.
 *
 * The test reads `cli.ts` as TEXT rather than importing it, because `cli.ts`
 * runs `main()` at import. A call in `cmdRun` that is not named here fails that
 * test with the offending name.
 */
export const AUDITED_CMDRUN_SURFACES = [
  "openStoreForRuntime",
  "readAndRefreshMarker",
  // Reads only the release identity baked into the image. It cannot reach the
  // database, but it is still part of cmdRun's audited non-handler surface.
  "readReleaseIdentity",
  "deploymentIdOf",
  "InviteHold",
  // In-memory latency hint only. It reaches no table; durable scheduling is the
  // fallback when the route is absent or the signal is missed.
  "DriveWake",
  "certificateTargetFromEnv",
  "CertificateService",
  // Runs lego and openssl through runCertificateCommand.
  "obtainCertificateWithLego",
  // Reads environment values for the lego error redaction. No table.
  "credentialValues",
  // The DNS challenge leftover reap (task 0f37f6e6): a journal directory and
  // Cloudflare calls. `reapDnsOrphans` takes the renewal slot and calls only
  // the reaper. No table.
  "CloudflareDns",
  "dnsHookIntentsDir",
  // Sets one challenge record for lego: the same journal and Cloudflare calls.
  // No table.
  "runDnsHook",
  "challengeDns.reapOrphans",
  "certificateService.reapDnsOrphans",
  "Error",
  "path.join",
  "startMintSeam",
  "resolveStripeMode",
  "stripeKeyFromEnv",
  "stripeWebhookSecretFromEnv",
  "StripeClient",
  "LiveStripeReader",
  "WebhookProcessor",
  "wake.signal",
  "bindAddressOf",
  "healthReport",
  "makeTicker",
  // The two halves of the deployed process's answer to "do I have provider
  // means" (D4, 2026-08-12). Audited and named here like every other call in
  // that body, and neither reaches the database: the constant is a list of
  // kinds, and `handles` is a lookup in the ticker's own handler map.
  "PROVIDER_DEPENDENT_KINDS.every",
  "running.handles",
  "driveTicks",
  "scheduleCapabilities",
  "runLifecycleCadence",
  "watchLiveness",
  "watchCertificateContact",
  // The welcome series send pass (welcome-mail-watch.ts), which driveTicks
  // runs in its own guard like the two passes above, and the flag-and-key check that turns its schedule clause on. The key is
  // read from the environment.
  "watchWelcomeMail",
  "welcomeMailConfigured",
  // The enterprise invoice pass (enterprise-invoices.ts), in its own guard
  // like the passes above, on the webhook's Stripe client.
  "invoiceEnterprises",
  // The pass's clock. No table.
  "store.now",
  "exitCodeFor",
] as const;

/**
 * WHAT EACH `cli.ts` FUNCTION THAT `cmdRun` REACHES CALLS, by function.
 *
 * The list above pins `cmdRun`'s own body and stops at the names it calls. The
 * Checkout poll was added inside `runLifecycleCadence`, a name on that list,
 * and it wrote `name_reservations`, which the matrix did not grant: 42501 on
 * every poll pass in production, 2026-10-08. So the test follows every function
 * in `cli.ts` that `cmdRun` reaches, and a new call in any of them fails with
 * that function's name. A call into another module is the audit's job from
 * there.
 *
 * Audited 2026-10-08 against `PROVISIONER_REACHABLE`: the sweeps and the
 * lifecycle tick read and write instances, operations, attention_reasons,
 * audit_events, sequences, subscriptions and reinstatement_attempts (both
 * `for update`), and read provider_assets and name_reservations; the poll is
 * cited in the matrix; `healthReport` runs `select 1`; `exitCodeFor` reads
 * instances. `makeTicker`'s handlers are pinned by the roster test.
 *
 * `sweepPlanPrices` added 2026-11-09 (task 644649b3): it reads subscriptions
 * and instances, writes subscriptions.plan_mismatch_since, and raises and
 * clears attention, all within the grants above.
 */
export const AUDITED_CMDRUN_HELPER_SURFACES: Readonly<
  Record<string, readonly string[]>
> = {
  bindAddressOf: [],
  deploymentIdOf: [],
  exitCodeFor: ["some", "store.listInstances"],
  healthReport: [
    "deps.cadenceHealthy",
    "deps.lastTickAt",
    "deps.providerConfigured",
    "deps.store.sqlGet",
  ],
  makeAdapter: [
    "ContaboAdapter",
    "ContaboHttp",
    "TokenProvider",
    "credentialsFromEnv",
  ],
  makeTicker: [
    "CloudflareDns",
    "CreateCoordinator",
    "CreateLatch",
    "IntentJournal",
    "LiveStripeReader",
    "StripeClient",
    "Ticker",
    "adapter.cancel",
    "adapter.get",
    "adapter.powerOff",
    "adapter.powerOn",
    "adapter.reboot",
    "certificateTargetFromEnv",
    "makeAdapter",
    "path.join",
    "prepareCreateRun",
    "reconcileFn",
    // The payment-suspension mail's sender: one Resend POST, no database verb.
    "resendPaymentNoticeSender",
    "resolveStripeMode",
    "silently",
    "stripeKeyFromEnv",
    "tickerHandlerRoster",
  ],
  openStoreForRuntime: [
    "Store.openRuntime",
    "databaseUrl",
    "fs.mkdirSync",
    "migrateLegacyIntents",
    "openStores.add",
    "proveDatabaseIdentity",
    "store.close",
  ],
  reconcileFn: ["adapter.get", "makeAdapter"],
  runLifecycleCadence: [
    // "candidate(s)" and "subscription(s)" in the problem lines.
    "candidate",
    "subscription",
    "lifecycleTick",
    "pollPendingCheckouts",
    "refreshLinkedSubscriptions",
    "reporter.problem",
    "running.handles",
    "store.now",
    "sweepAbandonedOffices",
    "sweepCustomerKeyInstalls",
    "sweepCustomerKeyRetention",
    "sweepCustomerKeyWarnings",
    "sweepProvisioningStalls",
    "sweepProvisioningStarts",
    "sweepPlanPrices",
  ],
  scheduleCapabilities: ["PROVIDER_DEPENDENT_KINDS.every", "ticker.handles"],
};

export interface RolePosture {
  role: string;
  budget: number;
  grants: readonly TableGrant[];
}
