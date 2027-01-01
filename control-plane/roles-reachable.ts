// Which verbs each runtime role reaches on which table, and from where: the
// audited call graphs behind the grants of roles.ts.

/** One verb the deployed command reaches, and the committed path that reaches
 * it. `via` is prose for a reader; the pair is what the comparison uses. */
export interface ReachableVerb {
  table: string;
  verb: "select" | "insert" | "update" | "delete";
  /** The columns an UPDATE writes, when the grant is per column. A
   * `select ... for update` needs UPDATE on one of them. */
  columns?: readonly string[];
  via: string;
}

/**
 * WHAT THE DEPLOYED COMMAND'S CALL GRAPH ACTUALLY REACHES.
 *
 * Hand-maintained, and deliberately so: this is the audit's answer written
 * down, not a scan's. A scan of the repository would report every verb any
 * module can issue, and the whole point of the exercise is that the deployed
 * machine runs ONE command (`cli.ts` `cmdRun`) which registers a subset of the
 * handlers - so the question is what THAT command reaches, which no import
 * graph answers.
 *
 * Audited verb by verb 2026-08-12, from `cmdRun` outward through the tick loop,
 * the liveness watch, the mint seam and the handlers `cmdRun` registers. The
 * citations are where each verb is issued; they are load-bearing, because the
 * next person to widen the matrix has to show a line like these.
 *
 * Automatic provisioning reaches the paid-create latch and its outcome write.
 * It updates the placeholder provider asset written by signup; it cannot INSERT
 * one under the deployed role, so an unexpected missing-asset branch fails
 * closed with a database privilege error.
 */
export const PROVISIONER_REACHABLE: readonly ReachableVerb[] = [
  {
    table: "subscriptions",
    verb: "select",
    via: "lifecycle-tick.ts cancelledSubscriptions and the transactional subscription re-read (FOR UPDATE in the payment arm); payment-notice.ts paymentNoticeHandler re-reads the subscription before it mails, and paymentReminderHandler re-reads it through lifecycle-tick.ts loadPaymentLifecycleInputs (no lock); certificate-credentials.ts liveWithSubscription, from the certificate-contact watch; stripe/subscription-refresh.ts refreshLinkedSubscriptions reads the due linked rows",
  },
  {
    table: "subscriptions",
    verb: "insert",
    via: "stripe/reconcile.ts insertFirstRow creates the cache from a fetched Stripe subscription",
  },
  {
    table: "subscriptions",
    verb: "update",
    via:
      "stripe/reconcile.ts applies fetched Stripe truth through the subscription CAS setters; " +
      "plan-price-check.ts sweepPlanPrices writes plan_mismatch_since, from cli.ts runLifecycleCadence; " +
      "stripe/subscription-refresh.ts refreshLinkedSubscriptions writes stripe_refresh_at and applies " +
      "through reconcile.ts applyRefreshedSubscription, from cli.ts runLifecycleCadence",
  },
  {
    table: "accounts",
    verb: "select",
    via: "stripe/reconcile.ts ensureRow reads the account named by fetched Stripe metadata through getAccount, and stripe/billing-store.ts ensureAccount reads by email when that id does not exist; payment-notice.ts paymentNoticeHandler and paymentReminderHandler read the address they mail",
  },
  {
    table: "accounts",
    verb: "insert",
    via: "stripe/billing-store.ts ensureAccount establishes an account for a first subscription event whose account id does not exist yet",
  },
  {
    table: "stripe_events",
    verb: "select",
    via: "stripe/reconcile.ts eventSeen checks durable delivery deduplication before applying an event",
  },
  {
    table: "stripe_events",
    verb: "insert",
    via: "stripe/reconcile.ts claimEvent records an applied or ignored delivery in the event journal",
  },
  {
    table: "schema_meta",
    verb: "select",
    via: "stripe/reconcile.ts policyForFirstRow reads the cancellation-policy cutover for a first subscription event",
  },
  {
    table: "schema_meta",
    verb: "select",
    via: "boot.ts proveDatabaseIdentity, from openStoreForRuntime, reads the database identity row",
  },
  {
    table: "reinstatement_attempts",
    verb: "select",
    via: "expire_checkout handler reads the attempt and its Stripe session identity",
  },
  {
    table: "reinstatement_attempts",
    verb: "update",
    via: "expire_checkout handler records fetched expired or complete truth",
  },
  {
    table: "certificate_credentials",
    verb: "select",
    via: "authenticateCertificateCredential, from the renewal seam; applyCertificateContactAttention, from the certificate-contact watch",
  },
  {
    table: "certificate_credentials",
    verb: "insert",
    via: "issueCertificateCredential, before the hosted installer runs",
  },
  {
    table: "certificate_credentials",
    verb: "update",
    via: "authenticate/revoke certificate credential, from the renewal seam and lifecycle",
  },
  {
    table: "mail_relay_keys",
    verb: "select",
    via: "mail-relay:replaceMailRelayKey: its revoke UPDATE filters on instance_id and status, which needs SELECT on them",
  },
  {
    table: "mail_relay_keys",
    verb: "insert",
    via: "mail-relay:issueMailRelayKey -> replaceMailRelayKey, before the hosted installer runs",
  },
  {
    table: "mail_relay_keys",
    verb: "update",
    via: "mail-relay:replaceMailRelayKey revokes the office's active key, from issueMailRelayKey",
  },
  {
    table: "instances",
    verb: "select",
    via: "store.listInstances / getInstance, from the tick loop and the liveness watch",
  },
  {
    table: "instances",
    verb: "update",
    via:
      "store.ts Store.casInstance, from tick.ts Ticker.finish and Ticker.syncPlan, " +
      "and cli.ts runLifecycleCadence -> abandoned-office.ts sweepAbandonedOffices",
  },
  {
    table: "provider_assets",
    verb: "select",
    via: "store.assetForInstance / getAsset, from access decisions and the tick",
  },
  {
    table: "provider_assets",
    verb: "update",
    via: "store.casAsset, from handlers.ts reconcileAssets",
  },
  {
    table: "operations",
    verb: "select",
    via: "store.dueOperations / liveOperations / getOperation / operationsFor",
  },
  {
    table: "operations",
    verb: "insert",
    via: "store.ts Store.enqueue, from tick.ts Ticker.enqueue and Ticker.finish",
  },
  {
    table: "operations",
    verb: "update",
    via:
      "store.tryLease / renewLease / casOperation / flagDeadline; " +
      "stripe/suspension.ts cancelPendingSuspension, from the webhook and the refresh",
  },
  {
    table: "create_intents",
    verb: "select",
    via: "store.getIntent, from the create latch",
  },
  {
    table: "create_intents",
    verb: "insert",
    via: "create-latch.ts migrateLegacyIntents imports old latches; armOnce inserts the paid-create latch",
  },
  {
    table: "create_intents",
    verb: "update",
    via: "create-coordinator.ts settleOutcome records the provider result",
  },
  {
    table: "instance_liveness",
    verb: "select",
    via: "liveness-watch.ts, reading the rung it recorded",
  },
  {
    table: "instance_liveness",
    verb: "insert",
    via: "liveness-watch.ts, claiming a box",
  },
  {
    table: "instance_liveness",
    verb: "update",
    via: "liveness-watch.ts, recording the check",
  },
  {
    table: "attention_reasons",
    verb: "select",
    via: "store.openReasons, from the run loop's announcements",
  },
  {
    table: "attention_reasons",
    verb: "insert",
    via: "store.insertReason, via raiseAttentionIn",
  },
  {
    table: "attention_reasons",
    verb: "update",
    via: "store.ts Store.clearReason",
  },
  {
    table: "audit_events",
    verb: "insert",
    via: "store.appendAudit, on every operation the loop takes",
  },
  {
    table: "sequences",
    verb: "select",
    via: "store.nextSeq, and the runtime open's audit-seed assertion",
  },
  {
    table: "sequences",
    verb: "update",
    via: "store.nextSeq, bumping the audit sequence per event",
  },
  {
    table: "name_reservations",
    verb: "select",
    via:
      "mint-seam.ts fetchInvite -> signup.ts instanceOwnedBy -> " +
      "signup.ts reservationForInstance; the same read the 2026-08-12 " +
      "probe (deploy/probe.ts main) was refused; payment-notice.ts " +
      "paymentNoticeHandler and paymentReminderHandler -> signup.ts " +
      "reservationForInstance (the office page the mail links)",
  },
  {
    table: "name_reservations",
    verb: "update",
    columns: ["checkout_next_check_at", "updated_at", "version"],
    via:
      "cli.ts runLifecycleCadence -> stripe/checkout-poll.ts pollPendingCheckouts " +
      "-> signup.ts deferOrdinaryCheckoutPoll, while the session is open; " +
      "abandoned-office.ts sweepAbandonedOffices locks the row (select ... for update)",
  },
  {
    table: "name_reservations",
    verb: "update",
    columns: [
      "checkout_state",
      "checkout_next_check_at",
      "updated_at",
      "version",
    ],
    via:
      "stripe/checkout-poll.ts pollPendingCheckouts -> signup.ts " +
      "recordTerminalOrdinarySession, and stripe/reconcile.ts " +
      "applyPolledCheckout (select ... for update, then the reconciled mark)",
  },
  {
    table: "welcome_mails",
    verb: "select",
    via:
      "tick.ts Ticker.finish -> store.recordFirstLive (the account's earlier rows); " +
      "cli.ts cmdRun watch -> welcome-mail-watch.ts watchWelcomeMail -> " +
      "store.dueWelcomeMails; store.workSchedule's welcome clause",
  },
  {
    table: "welcome_mails",
    verb: "insert",
    via: "tick.ts Ticker.finish -> store.recordFirstLive, at provisioning -> live",
  },
  {
    table: "welcome_mails",
    verb: "update",
    via: "welcome-mail-watch.ts watchWelcomeMail -> store.advanceWelcomeMail",
  },
  {
    table: "first_paid_checkouts",
    verb: "select",
    via:
      "provisioning-start.ts startProvisioningIn -> recordFirstPaidCheckout: the " +
      "on conflict (subscription_id) arbiter reads the key",
  },
  {
    table: "first_paid_checkouts",
    verb: "insert",
    via:
      "provisioning-start.ts startProvisioningIn -> recordFirstPaidCheckout " +
      "(insert ... on conflict do nothing), from the webhook, the poll and the sweep",
  },
  {
    table: "enterprise_accounts",
    verb: "select",
    via:
      "enterprise-invoices.ts invoiceEnterprises lists the signed standard accounts, " +
      "ensureEnterpriseCustomer reads one; store.workSchedule asks whether one is due",
  },
  {
    table: "enterprise_accounts",
    verb: "update",
    via:
      "enterprise-invoices.ts ensureEnterpriseCustomer stores stripe_customer_id; " +
      "invoiceEnterprises sets next_invoice_at",
  },
  {
    table: "enterprise_seat_changes",
    verb: "select",
    via: "enterprise-invoices.ts invoiceEnterprises -> historyOf",
  },
  {
    table: "enterprise_invoices",
    verb: "select",
    via:
      "enterprise-invoices.ts invoiceEnterprises -> claim reads the period's row, and the " +
      "on conflict (enterprise_id, period) arbiter reads the key",
  },
  {
    table: "enterprise_invoices",
    verb: "insert",
    via: "enterprise-invoices.ts invoiceEnterprises -> claim (insert ... on conflict do nothing)",
  },
  {
    table: "enterprise_invoices",
    verb: "update",
    via: "enterprise-invoices.ts invoiceEnterprises: the Stripe invoice id, finalized, sent, held",
  },
  {
    table: "signup_gate",
    verb: "select",
    via:
      "handlers.ts createInstanceHandler -> signup-gate-admin.ts stopSignupsIn " +
      "(the locking read, and the update's returning)",
  },
  {
    table: "signup_gate",
    verb: "update",
    columns: ["state", "changed_at", "changed_by", "reason"],
    via:
      "handlers.ts createInstanceHandler -> signup-gate-admin.ts stopSignupsIn, in the " +
      "settle of a refused or unclear order",
  },
];

/**
 * WHAT THE WEB APP'S CALL GRAPH ACTUALLY REACHES.
 *
 * The web's half of `PROVISIONER_REACHABLE`, and hand-maintained for the same
 * reason. Audited verb by verb 2026-10-20, from every control-plane name a
 * shipped app file uses (`AUDITED_WEB_SURFACES`) through the modules it
 * reaches, to the statement. Every `via` starts at the pinned name, written
 * `<module>:<name>`, so `web-reachability.test.ts` can check that each pinned
 * name is either cited here or listed in `WEB_TABLE_FREE`.
 *
 * Only `web/lib/services.server.ts` can hold a store (`web-boundary.test.ts`),
 * so every verb below starts in it. The 2026-08-24 signup outage is the case
 * this list exists for: the facade started to call
 * `signup:recordOrdinaryCheckoutSession`, the grant did not follow, and the
 * customer got a 500 after Stripe had created the session.
 */
export const WEB_REACHABLE: readonly ReachableVerb[] = [
  {
    table: "accounts",
    verb: "select",
    via:
      "identityForSignIn -> signup:bindGoogleSubject, signup:accountForEmailSignIn " +
      "(accountByGoogleSubject, accountByAddress, and the removed Google mark " +
      "before it creates an account); continueSignup -> " +
      "stripe/billing-store:getAccount; dropUnpaidOffice, for an office with no " +
      "recorded session -> stripe/billing-store:getAccount; ops:opsFloor, ops:opsInstance, " +
      "ops:acknowledgeInstance -> operator.ts isOperator; accountIsOperator -> " +
      "operator:isOperator, a plain select outside a transaction; accountSettings -> " +
      "stripe/billing-store:getAccount; emailChangeRefusalFor, changeAccountEmailFor " +
      "-> signup:emailChangeRefusal, signup:changeAccountEmail (getAccount, " +
      "accountByAddress); stripeCustomersFor -> signup:stripeCustomersForAccount; " +
      "removeGoogleSignInFor -> signup:removeGoogleSignIn (getAccount); " +
      "sessionEpochFor -> signup:sessionEpoch, on every session read",
  },
  {
    table: "accounts",
    verb: "insert",
    via:
      "identityForSignIn -> signup:bindGoogleSubject, signup:accountForEmailSignIn, " +
      "signup:accountForDevSignIn -> stripe/billing-store.ts ensureAccount",
  },
  {
    table: "accounts",
    verb: "update",
    via:
      "identityForSignIn -> signup:bindGoogleSubject -> stripe/billing-store.ts " +
      "casAccount binds the Google subject and clears a matching removed Google " +
      "mark; ops:opsFloor, ops:opsInstance and " +
      "ops:acknowledgeInstance -> operator.ts isOperator, whose select ... for " +
      "share inside a transaction needs UPDATE on the row it locks; " +
      "changeAccountEmailFor -> signup:changeAccountEmail and removeGoogleSignInFor " +
      "-> signup:removeGoogleSignIn -> stripe/billing-store.ts casAccount write " +
      "the email and clear the Google subject (leaving its removed Google mark), " +
      "each raising the session epoch",
  },
  {
    table: "name_reservations",
    verb: "select",
    via:
      "signupPageState and officesForAccount -> signup:reservationsForAccount; " +
      "continueSignup, dropUnpaidOffice, officeRouteForAccount, and signUpOffice " +
      "after a refused code -> signup:reservationByName; " +
      "reinstateOffice -> signup:instanceOwnedBy; signup:reserveOffice admission count, " +
      "its locked read of a held name (select ... for update) and its one-unpaid-office " +
      "bound; signupPageState -> signup:heldUnpaidReservation; continueSignup, " +
      "signUpOffice and dropUnpaidOffice -> signup:reservationIsDead; hostedPortalFor -> " +
      "signup:reservationForInstance " +
      "(the office page Stripe's portal returns to)",
  },
  {
    table: "name_reservations",
    verb: "insert",
    via: "signUpOffice -> signup:reserveOffice inserts the reservation",
  },
  {
    table: "name_reservations",
    verb: "update",
    via:
      "continueSignup, signUpOffice and dropUnpaidOffice -> openReservedCheckout -> " +
      "signup:recordOrdinaryCheckoutSession, signup:recordTerminalOrdinarySession, " +
      "signup:advanceExpiredOrdinaryCheckout; the 42501 of 2026-08-24; " +
      "dropUnpaidOffice -> signup:recordTerminalOrdinarySession; " +
      "signUpOffice -> signup:reserveOffice takes over a dead reservation, and " +
      "locks the held row it reads",
  },
  {
    table: "instances",
    verb: "select",
    via:
      "reinstateOffice -> store:getInstance; signup:reserveOffice reads a held " +
      "instance; progress:projectionFor (store.progressRows); ops:opsFloor " +
      "(store.listInstances)",
  },
  {
    table: "instances",
    verb: "insert",
    via: "signUpOffice -> signup:reserveOffice -> store.createInstance",
  },
  {
    table: "instances",
    verb: "update",
    via:
      "acknowledgeOpsInstance -> ops:acknowledgeInstance -> attention-ack.ts " +
      "acknowledgeAttentionIn -> store.refreshAttentionSummary; signUpOffice -> " +
      "signup:reserveOffice retires a taken-over office (store.casInstance); " +
      "saveCustomerKeyFor -> requests:saveCustomerKey locks the row (select ... " +
      "for update) and stores the key (store.casInstance)",
  },
  {
    table: "provider_assets",
    verb: "select",
    via:
      "progress:projectionFor (store.progressRows); requests:requestRestart and " +
      "requests:requestInvite -> store.assetForInstance; " +
      "reinstatement:prepareReinstatementCheckout eligibility",
  },
  {
    table: "provider_assets",
    verb: "insert",
    via: "signUpOffice -> signup:reserveOffice -> store.createAsset placeholder",
  },
  {
    table: "operations",
    verb: "select",
    via:
      "progress:projectionFor (store.progressRows, store.getOperation); requests:" +
      "requestInvite, requests:confirmHandoff, requests:requestRestart -> " +
      "store.operationsFor / activeOperation; ops:opsFloor (store.overdueOperations); " +
      "signup:reserveOffice, signupPageState -> signup:heldUnpaidReservation, and " +
      "continueSignup, signUpOffice and dropUnpaidOffice -> signup:reservationIsDead " +
      "read whether a create exists",
  },
  {
    table: "operations",
    verb: "insert",
    via:
      "requests:requestInvite, requests:confirmHandoff, requests:requestRestart -> " +
      "requests.ts openCustomerOperation -> store.enqueue",
  },
  {
    table: "attention_reasons",
    verb: "select",
    via:
      "progress:projectionFor (store.progressRows); ops:opsFloor " +
      "(store.openReasons); ops:opsInstance (store.allReasons)",
  },
  {
    table: "attention_reasons",
    verb: "update",
    via:
      "acknowledgeOpsInstance -> ops:acknowledgeInstance -> " +
      "store.acknowledgeReasons records that a human saw them",
  },
  {
    table: "audit_events",
    verb: "select",
    via: "opsInstance -> ops:opsInstance -> store.auditEvents",
  },
  {
    table: "audit_events",
    verb: "insert",
    via:
      "store.appendAudit, from signup:reserveOffice, requests:requestInvite, " +
      "cancel:requestCancel, cancel:requestUncancel, " +
      "reinstatement:prepareReinstatementCheckout, ops:acknowledgeInstance, " +
      "signup:changeAccountEmail, signup:removeGoogleSignIn, " +
      "enterprise:createEnterprise, enterprise:signAgreement, " +
      "enterprise:changeSeats, enterprise:renewSecret, enterprise:recordSeats, " +
      "enterprise:renameOffice, enterprise:removeOffice, " +
      "app-access:createGrant, app-access:refreshTokens (a reused refresh token), " +
      "app-access:revokeToken, app-access:revokeGrantFor, app-access:recordAppCall",
  },
  {
    table: "instance_liveness",
    verb: "select",
    via: "progress:projectionFor (store.progressRows) reports whether the box answers",
  },
  {
    table: "sequences",
    verb: "select",
    via:
      "openedStore -> store:openRuntime asserts the audit seed row; " +
      "store.nextSeq returns the bumped value",
  },
  {
    table: "sequences",
    verb: "update",
    via:
      "store.nextSeq, from store.appendAudit and requests.ts openCustomerOperation " +
      "(requests:requestInvite) and cancel:requestCancel's request key; " +
      "signup:changeAccountEmail and signup:removeGoogleSignIn audit rows; " +
      "the enterprise:createEnterprise, enterprise:signAgreement, " +
      "enterprise:changeSeats, enterprise:renewSecret, enterprise:recordSeats, " +
      "enterprise:renameOffice and enterprise:removeOffice audit rows; " +
      "the app-access audit rows (app.granted, app.revoked, app.call)",
  },
  {
    table: "enterprise_accounts",
    verb: "select",
    via:
      "enterprise:enterpriseFor reads the account page; enterprise:hasEnterprise " +
      "reads whether the account has one (the landing); enterprise:createEnterprise's " +
      "on conflict (account_id) arbiter reads the key; enterprise:signAgreement, " +
      "enterprise:changeSeats and enterprise:renewSecret read the row for update; " +
      "enterprise:recordSeats reads the row by id (the secret check), then for update, " +
      "and enterprise:renameOffice and enterprise:removeOffice lock it; " +
      "enterprise-invoices:enterprisePortalUrl and its ensureEnterpriseCustomer read the account",
  },
  {
    table: "enterprise_accounts",
    verb: "insert",
    via: "enterprise:createEnterprise (insert ... on conflict do nothing)",
  },
  {
    table: "enterprise_accounts",
    verb: "update",
    via:
      "enterprise:signAgreement, enterprise:changeSeats, enterprise:renewSecret and " +
      "enterprise:recordSeats (a check-in over N raises it) " +
      "update the row they lock with select ... for update; " +
      "enterprise-invoices:enterprisePortalUrl stores the Stripe customer it makes",
  },
  {
    table: "enterprise_offices",
    verb: "select",
    via:
      "enterprise:enterpriseFor lists the offices; enterprise:changeSeats counts " +
      "the seats in use; enterprise:recordSeats counts the other offices and reads " +
      "the caller's row; enterprise:renameOffice and enterprise:removeOffice find the office",
  },
  {
    table: "enterprise_offices",
    verb: "insert",
    via: "enterprise:recordSeats (insert ... on conflict do update): an office joins",
  },
  {
    table: "enterprise_offices",
    verb: "update",
    via:
      "enterprise:recordSeats records the members and rejoins a removed office (the " +
      "on conflict do update); enterprise:renameOffice sets the name; " +
      "enterprise:removeOffice sets removed_at",
  },
  {
    table: "mail_relay_keys",
    verb: "select",
    via:
      "mail-relay:makeMailRelayKey reads the office's active key; " +
      "mail-relay:relayMail looks up the bearer's key",
  },
  {
    table: "mail_relay_keys",
    verb: "insert",
    via: "mail-relay:makeMailRelayKey stores the new key's hash",
  },
  {
    table: "mail_relay_keys",
    verb: "update",
    via: "mail-relay:makeMailRelayKey revokes the key before it",
  },
  {
    table: "mail_relay_days",
    verb: "select",
    via: "mail-relay:relayMail reads the day's total of all offices and the office's count (insert ... on conflict ... returning)",
  },
  {
    table: "mail_relay_days",
    verb: "insert",
    via: "mail-relay:relayMail counts the day's first mail",
  },
  {
    table: "mail_relay_days",
    verb: "update",
    via: "mail-relay:relayMail counts each next mail (on conflict do update)",
  },
  {
    table: "app_grants",
    verb: "select",
    via:
      "app-access:exchangeCode, refreshTokens, revokeToken, resolveAccessToken and " +
      "revokeGrantFor read the grant; app-access:grantsForAccount lists them",
  },
  {
    table: "app_grants",
    verb: "insert",
    via: "app-access:createGrant stores the consent",
  },
  {
    table: "app_grants",
    verb: "update",
    columns: ["last_used_at", "refresh_idle_until", "revoked_at"],
    via:
      "app-access:exchangeCode and refreshTokens move the idle end; app-access:resolveAccessToken sets last_used_at; " +
      "app-access:revokeToken, revokeGrantFor and a reused refresh token set revoked_at",
  },
  {
    table: "app_codes",
    verb: "select",
    via: "app-access:exchangeCode looks up the code",
  },
  {
    table: "app_codes",
    verb: "insert",
    via: "app-access:createGrant stores the code's hash",
  },
  {
    table: "app_codes",
    verb: "update",
    columns: ["used_at"],
    via: "app-access:exchangeCode marks the code used",
  },
  {
    table: "app_tokens",
    verb: "select",
    via: "app-access:refreshTokens, revokeToken and resolveAccessToken look up a token",
  },
  {
    table: "app_tokens",
    verb: "insert",
    via: "app-access:exchangeCode and refreshTokens store the new tokens' hashes",
  },
  {
    table: "app_tokens",
    verb: "update",
    columns: ["rotated_at"],
    via: "app-access:refreshTokens marks the used refresh token rotated",
  },
  {
    table: "subscriptions",
    verb: "select",
    via:
      "signupPageState, continueSignup and dropUnpaidOffice -> stripe/billing-store:" +
      "subscriptionForInstance; cancel:requestCancel and requests:requestRestart " +
      "-> reinstatement.ts currentSubscriptionForInstance; progress:projectionFor; " +
      "stripeCustomersFor -> signup:stripeCustomersForAccount; signup:reserveOffice, " +
      "signupPageState -> signup:heldUnpaidReservation, and continueSignup, " +
      "signUpOffice and dropUnpaidOffice -> signup:reservationIsDead read whether a " +
      "reservation is paid; " +
      "enterprise-invoices:hostedPortalUrl -> reinstatement.ts " +
      "currentSubscriptionForInstance reads the office's customer",
  },
  {
    table: "reinstatement_attempts",
    verb: "select",
    via:
      "reinstatement.ts currentSubscriptionForInstance (stripe/billing-store:" +
      "subscriptionForInstance), also from enterprise-invoices:hostedPortalUrl; " +
      "progress:projectionFor (attemptForClosedSubscription); " +
      "reinstatement:prepareReinstatementCheckout (attemptById)",
  },
  {
    table: "reinstatement_attempts",
    verb: "insert",
    via: "reinstateOffice -> reinstatement:prepareReinstatementCheckout opens the attempt",
  },
  {
    table: "reinstatement_attempts",
    verb: "update",
    via:
      "reinstateOffice -> reinstatement:prepareReinstatementCheckout (next generation), " +
      "reinstatement:recordReinstatementSession, " +
      "reinstatement:recordFetchedExpiredReinstatementSession, " +
      "reinstatement:recordReinstatementCheckoutFailure",
  },
  {
    table: "schema_meta",
    verb: "select",
    via: "openedStore -> boot:proveDatabaseIdentity reads the database identity row",
  },
  {
    table: "welcome_mails",
    verb: "select",
    via: "unsubscribeWelcomeMail -> store:unsubscribeWelcomeMail finds the token's account",
  },
  {
    table: "welcome_mails",
    verb: "update",
    columns: ["opted_out_at", "next_due_at", "version", "updated_at"],
    via: "unsubscribeWelcomeMail -> store:unsubscribeWelcomeMail opts the account out",
  },
  {
    table: "status_customers",
    verb: "select",
    via:
      "incidents:statusListFor, incidents:statusIncidentFor check the link; " +
      "incidents:opsIncidents, incidents:openIncident, incidents:remakeStatusLink",
  },
  {
    table: "status_customers",
    verb: "insert",
    via: "incidents:openIncident creates the customer of its first issue",
  },
  {
    table: "status_customers",
    verb: "update",
    columns: ["link_generation", "version", "updated_at"],
    via: "incidents:remakeStatusLink kills the old link",
  },
  {
    table: "incidents",
    verb: "select",
    via:
      "incidents:statusListFor, incidents:statusIncidentFor, incidents:opsIncidents, " +
      "incidents:openIncident, incidents:postUpdateAsOperator, incidents:postUpdateWithKey, " +
      "incidents:incidentsWithKey",
  },
  {
    table: "incidents",
    verb: "insert",
    via: "incidents:openIncident",
  },
  {
    table: "incidents",
    verb: "update",
    columns: ["status", "resolved_at", "version", "updated_at"],
    via: "incidents:postUpdateAsOperator, incidents:postUpdateWithKey resolve on a final update",
  },
  {
    table: "incident_updates",
    verb: "select",
    via:
      "incidents:statusListFor, incidents:statusIncidentFor, incidents:opsIncidents, " +
      "incidents:postUpdateAsOperator, incidents:postUpdateWithKey, incidents:incidentsWithKey",
  },
  {
    table: "incident_updates",
    verb: "insert",
    via:
      "incidents:openIncident (the first update), incidents:postUpdateAsOperator, " +
      "incidents:postUpdateWithKey",
  },
  {
    table: "incident_keys",
    verb: "select",
    via:
      "incidents:postUpdateWithKey, incidents:incidentsWithKey check the key; " +
      "incidents:opsIncidents shows when it was rotated",
  },
  {
    table: "incident_keys",
    verb: "update",
    columns: ["key_hash", "rotated_at", "rotated_by", "version", "updated_at"],
    via: "incidents:rotateIncidentKey",
  },
  {
    table: "enterprise_seat_changes",
    verb: "select",
    via: "enterprise:enterpriseFor reads the history for the next invoice",
  },
  {
    table: "enterprise_seat_changes",
    verb: "insert",
    via:
      "enterprise:createEnterprise, enterprise:changeSeats and enterprise:recordSeats " +
      "(the raise) record each change of N",
  },
  {
    table: "enterprise_invoices",
    verb: "select",
    via: "ops:opsFloor -> enterprise-invoices:heldEnterpriseInvoices",
  },
  {
    table: "signup_gate",
    verb: "select",
    via:
      "signUpOffice -> signup:reserveOffice; signUpOffice and continueSignup -> " +
      "openReservedCheckout -> signup-gate:signupGate",
  },
];
