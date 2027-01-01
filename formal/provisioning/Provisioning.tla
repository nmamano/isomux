---------------------------- MODULE Provisioning ----------------------------
(***************************************************************************)
(* Hosted provisioning: the storefront's Checkout, Stripe's webhooks, the   *)
(* checkout poll, the provisioner's one paid create, the provider API and   *)
(* the end of a subscription (formal/provisioning/README.md).               *)
(*                                                                         *)
(* Grain: one action is one database transaction or one call to Stripe or  *)
(* the provider, never both. Each action names the code it stands for.     *)
(* Crash drops every in-memory step at any point between two actions.      *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets, Sequences

\* BEGIN CONFORMANCE
\* Copied from the code; conformance.test.ts keeps each equal to its source.
HANDLED_EVENT_TYPES == {"checkout.session.completed",
  "customer.subscription.created", "customer.subscription.updated",
  "customer.subscription.deleted", "invoice.payment_failed"}
PROVISIONING_STATUSES == {"active", "trialing"}
NEVER_PAID_STATUSES == {"incomplete", "incomplete_expired"}
HEALTHY_STATUSES == {"active", "trialing"}
UNPAID_STATUSES == {"past_due", "unpaid"}
CUSTOMER_CANCELLATION_REASON == "cancellation_requested"
CANCELLATION_REASONS == {"cancellation_requested", "payment_failed",
  "payment_disputed"}
CREATE_OUTCOMES == {"created", "rejected", "ambiguous"}
CREATE_PHASES == {"create_call_armed", "created", "rejected", "quarantine",
  "adopted"}
FIND_CONFIDENCES == {"exact", "unproven"}
GONE_STATES == {"cancelled", "absent"}
INTENT_PREFIX == "intent-"
INTENT_STAMP_PREFIX == "isomux-cp-"
INTENT_ATTEMPT_INFIX == "-r"
UNPAID_OPENING_HOLD_HOURS == 96
SESSION_LIFETIME_HOURS == 24
WEBHOOK_RETRY_HOURS == 72
\* END CONFORMANCE

CONSTANTS
  Offices,          \* the offices (one reservation and instance each)
  MaxSessions,      \* Checkout generations per reservation
  MaxBoxes,         \* provider boxes the model has room for
  MaxCrashes,       \* process crashes (every in-memory step is lost)
  MaxSteals,        \* leases that expire under a hung holder
  MaxDrops,         \* webhook events Stripe stops retrying
  MaxStripe,        \* Stripe-side subscription changes (pay fail, cancel, ...)
  ProviderWorks,    \* create answers created, find answers exact or null
  AsyncPay,         \* a completed session may start incomplete
  Reasons,          \* cancellation reasons Stripe may send
  DropKinds,        \* the kinds of event Stripe may stop retrying
  StaleDunning,     \* a dunning cancel may land before we saw past_due
  WebhookProcs,     \* processes that apply webhooks (a deploy overlap is 2)
  PollRace,         \* Stripe may change a subscription while a poll is in flight
  TimingHolds,      \* the hold outlasts a session and Stripe's retries
  CrashPoints,      \* where a crash or a lost lease may land (see AtPoint)
  RetriesEnd,       \* Stripe may stop its retries: a dunning power-off
  StartServed,      \* start with every office paid for and on its box
  MaxOrders,        \* orders per office: 1, and one more for each OrderAgain
  Mutants           \* the code changes to try (README, Mutants)

ASSUME Reasons \subseteq CANCELLATION_REASONS
ASSUME CrashPoints \subseteq {"before_call", "after_reject"}
\* dun keeps one episode's power_off and power_on. A second episode may open
\* but must not reach its own end of the retries (fail, end, pay, fail, end
\* would be five Stripe steps).
ASSUME RetriesEnd => MaxStripe <= 4
\* Digit has a name for each order.
ASSUME MaxOrders \in 1..3
CompletedEvent == "checkout.session.completed"
CreatedEvent == "customer.subscription.created"
UpdatedEvent == "customer.subscription.updated"
DeletedEvent == "customer.subscription.deleted"
FailedEvent == "invoice.payment_failed"
ASSUME {CompletedEvent, CreatedEvent, UpdatedEvent, DeletedEvent, FailedEvent}
         \subseteq HANDLED_EVENT_TYPES
ASSUME DropKinds \subseteq HANDLED_EVENT_TYPES

\* The 4-day hold of an unpaid reservation (reservation-hold.ts:10-16) is
\* safe only if a session's life plus Stripe's retries fit inside it.
ASSUME TimingHolds =>
  UNPAID_OPENING_HOLD_HOURS >= SESSION_LIFETIME_HOURS + WEBHOOK_RETRY_HOURS

Sessions == 1..MaxSessions
Boxes == 1..MaxBoxes
Procs == 1..WebhookProcs
\* One slot per lease: the holder of epoch e works in slot e + 1, so a hung
\* holder whose lease ran out keeps its own slot beside the next holder's.
Workers == 1..(MaxSteals + 1)
IdlePm == [st |-> "idle", out |-> "none", b |-> 0, via |-> "none", g |-> 0]
IdleFm == [st |-> "idle", ans |-> "none", b |-> 0]
NoBox == 0
Requested == CUSTOMER_CANCELLATION_REASON

\* The places that raise attention, each one named in the README with its
\* line: create_ambiguous and create_fatal (tick.ts finish; create_fatal also
\* in the settle of a rejected create, handlers.ts createInstanceHandler), deadline
\* (tick.ts:956), adopt_refused (handlers.ts:1541), dunning_ended and
\* ended_stripe (dunning.ts decide), prior_data (reconcile.ts:121), stall
\* (provisioning-stall.ts:46), poweroff_fatal (the tick's finish of a fatal
\* power_off).
RaiseSites == {"create_ambiguous", "create_fatal", "deadline",
  "adopt_refused", "dunning_ended", "ended_stripe", "prior_data", "stall",
  "poweroff_fatal"}
\* What the create operation's own successful finish clears (tick.ts:778).
OpReasons == {"create_ambiguous", "deadline"}

VARIABLES
  \* ---- Stripe
  sess,       \* [o][k]: the generation's Checkout session
  url,        \* [o]: generations whose URL the customer was given
  sub,        \* [<<o,k>>]: the subscription a completed session made
  paid,       \* [<<o,k>>]: its first invoice was paid at some point
  events,     \* webhook events Stripe sent: [id, kind, o, k]
  dropped,    \* event ids Stripe stopped retrying
  stripeSteps,
  \* ---- the control plane's database
  res,        \* [o]: name_reservations row
  svc,        \* [o]: instances.service_state
  lsub,       \* [<<o,k>>]: subscriptions row
  claimed,    \* stripe_events: event ids applied
  op,         \* [o]: the create_instance operation
  intent,     \* [o]: create_intents row state of the office's newest order
  gen,        \* [o]: the number of that order. OrderAgain moves on only from
              \* a refused one, so each older order's row says "rejected"
  asset,      \* [o]: provider_assets.provider_id (NoBox = none)
  lc,         \* [o]: the power_off row of the cancellation lifecycle or of
              \* an end by Stripe (dunning.ts decide): none, power_off,
              \* fatal, cancel_asset
  dun,        \* [o]: the dunning episode's two operations: off, its
              \* power_off (none, pending, running, done, cancelled, fatal),
              \* on, its power_on (none, pending, done), and k, the
              \* subscription stamped on them
  wrongOn,    \* offices whose power_on was opened when it must not be
  attn,       \* [o]: open attention reasons
  epoch,      \* [o]: the create operation's lease generation (the fence)
  \* ---- process memory, lost on Crash
  web,        \* [o]: a Checkout session made, its record not yet written
  adv,        \* [o]: the web saw the session expired, advance not yet written
  wh,         \* [p]: a webhook delivery fetched, not yet applied
  poll,       \* [o]: a checkout poll fetched, not yet applied
  rf,         \* [s]: a subscription refresh fetched, not yet applied
  pm,         \* [o]: the arming worker: armed, called, settled; g is the
              \* order it read
  fm,         \* [o]: a find answer, not yet applied
  fin,        \* [o]: a handler result, the tick's finish not yet written
  \* ---- provider
  boxes,      \* [b]: used, stamp (office), listed, power, keys
  \* ---- bounds and history
  crashes, steals, drops,
  adoptedVia, \* [o]: how the asset was adopted: none, create, find
  fired       \* mutants whose changed branch was taken (for the witnesses)

vars == <<sess, url, sub, paid, events, dropped, stripeSteps, res, svc, lsub,
  claimed, op, intent, asset, lc, attn, epoch, web, adv, wh, poll, pm, fm, fin,
  boxes, crashes, steals, drops, adoptedVia, fired, rf, dun, wrongOn, gen>>

Subs == Offices \X Sessions
\* ver: the subscriptions row version read before the fetch (billing-store.ts
\* readSubscriptionVersion); a snapshot applies only against it.
NoSnap == [st |-> "none", why |-> "none", sess |-> "none", paid |-> FALSE,
           ver |-> 0]

\* run-preparation.ts prepareCreateRun and contabo/adapter.ts intentStamp:
\* the box's displayName is the stamp of the order's intent id. The first
\* order's id is the office's own; each later one adds its number.
\* code: control-plane/run-preparation.ts createIntentId
Digit == <<"1", "2", "3">>
StampOf(o, g) == INTENT_STAMP_PREFIX \o INTENT_PREFIX \o o
  \o (IF g = 1 THEN "" ELSE INTENT_ATTEMPT_INFIX \o Digit[g])
Stamps(o) == {StampOf(o, g) : g \in 1..MaxOrders}

OrderInit ==
  /\ sess = [o \in Offices |-> [k \in Sessions |-> "none"]]
  /\ url = [o \in Offices |-> {}]
  /\ sub = [s \in Subs |-> [st |-> "none", why |-> "none"]]
  /\ paid = [s \in Subs |-> FALSE]
  /\ events = {}
  /\ dropped = {}
  /\ stripeSteps = 0
  /\ res = [o \in Offices |-> [st |-> "opening", k |-> 1, rec |-> FALSE,
                               exists |-> TRUE]]
  /\ svc = [o \in Offices |-> "provisioning"]
  /\ lsub = [s \in Subs |-> [row |-> FALSE, linked |-> FALSE, st |-> "none",
                             why |-> "none", ep |-> "none", ver |-> 0]]
  /\ claimed = {}
  /\ op = [o \in Offices |-> "none"]
  /\ intent = [o \in Offices |-> "none"]
  /\ gen = [o \in Offices |-> 1]
  /\ asset = [o \in Offices |-> NoBox]
  /\ lc = [o \in Offices |-> "none"]
  /\ dun = [o \in Offices |-> [off |-> "none", on |-> "none", k |-> 0]]
  /\ wrongOn = {}
  /\ attn = [o \in Offices |-> {}]
  /\ epoch = [o \in Offices |-> 0]
  /\ web = [o \in Offices |-> 0]
  /\ adv = [o \in Offices |-> 0]
  /\ wh = [p \in Procs |-> [e |-> 0, snap |-> NoSnap]]
  /\ poll = [o \in Offices |-> [k |-> 0, snap |-> NoSnap]]
  /\ rf = [s \in Subs |-> NoSnap]
  /\ pm = [o \in Offices |-> [w \in Workers |-> IdlePm]]
  /\ fm = [o \in Offices |-> [w \in Workers |-> IdleFm]]
  /\ fin = [o \in Offices |-> [w \in Workers |-> "none"]]
  /\ boxes = [b \in Boxes |-> [used |-> FALSE, stamp |-> "",
                               listed |-> FALSE, power |-> "running",
                               keys |-> {}]]
  /\ crashes = 0
  /\ steals = 0
  /\ drops = 0
  /\ adoptedVia = [o \in Offices |-> "none"]
  /\ fired = {}

\* An office that Checkout, the create and the SSH chain already served: every
\* step before the first renewal is done and its events are claimed (and left
\* out). The dunning configs start here, so their states are dunning's own.
\* One office only: ServedBox gives it box 1.
ASSUME StartServed => Cardinality(Offices) = 1
ServedBox(o) == 1
ServedInit ==
  /\ sess = [o \in Offices |-> [k \in Sessions |->
               IF k = 1 THEN "complete" ELSE "none"]]
  /\ url = [o \in Offices |-> {1}]
  /\ sub = [s \in Subs |-> [st |-> IF s[2] = 1 THEN "active" ELSE "none",
                           why |-> "none"]]
  /\ paid = [s \in Subs |-> s[2] = 1]
  /\ events = {}
  /\ dropped = {}
  /\ stripeSteps = 0
  /\ res = [o \in Offices |-> [st |-> "pending", k |-> 1, rec |-> TRUE,
                               exists |-> TRUE]]
  /\ svc = [o \in Offices |-> "provisioning"]
  /\ lsub = [s \in Subs |-> [row |-> s[2] = 1, linked |-> s[2] = 1,
                             st |-> IF s[2] = 1 THEN "active" ELSE "none",
                             why |-> "none", ep |-> "none",
                             ver |-> IF s[2] = 1 THEN 1 ELSE 0]]
  /\ claimed = {}
  /\ op = [o \in Offices |-> "done"]
  /\ intent = [o \in Offices |-> "created"]
  /\ gen = [o \in Offices |-> 1]
  /\ asset = [o \in Offices |-> ServedBox(o)]
  /\ lc = [o \in Offices |-> "none"]
  /\ dun = [o \in Offices |-> [off |-> "none", on |-> "none", k |-> 0]]
  /\ wrongOn = {}
  /\ attn = [o \in Offices |-> {}]
  /\ epoch = [o \in Offices |-> 0]
  /\ web = [o \in Offices |-> 0]
  /\ adv = [o \in Offices |-> 0]
  /\ wh = [p \in Procs |-> [e |-> 0, snap |-> NoSnap]]
  /\ poll = [o \in Offices |-> [k |-> 0, snap |-> NoSnap]]
  /\ rf = [s \in Subs |-> NoSnap]
  /\ pm = [o \in Offices |-> [w \in Workers |-> IdlePm]]
  /\ fm = [o \in Offices |-> [w \in Workers |-> IdleFm]]
  /\ fin = [o \in Offices |-> [w \in Workers |-> "none"]]
  /\ boxes = [b \in Boxes |->
       LET own == {o \in Offices : ServedBox(o) = b} IN
       [used |-> own # {},
        stamp |-> IF own = {} THEN "" ELSE StampOf(CHOOSE o \in own : TRUE, 1),
        listed |-> own # {}, power |-> "running", keys |-> own]]
  /\ crashes = 0
  /\ steals = 0
  /\ drops = 0
  /\ adoptedVia = [o \in Offices |-> "create"]
  /\ fired = {}

Init == IF StartServed THEN ServedInit ELSE OrderInit

-----------------------------------------------------------------------------
(* Helpers *)

EventIds == {e.id : e \in events}
EventOf(id) == CHOOSE e \in events : e.id = id
Emit(kind, o, k) ==
  [id |-> Cardinality(events) + 1, kind |-> kind, o |-> o, k |-> k]
\* Two events from one Stripe change, numbered in order.
Emit2(kind1, kind2, o, k) ==
  {[id |-> Cardinality(events) + 1, kind |-> kind1, o |-> o, k |-> k],
   [id |-> Cardinality(events) + 2, kind |-> kind2, o |-> o, k |-> k]}

\* The boxes of every order of the office.
BoxesOf(o) == {b \in Boxes : boxes[b].used /\ boxes[b].stamp \in Stamps(o)}
OwnerOf(b) == CHOOSE o \in Offices : boxes[b].stamp \in Stamps(o)
Running(b) == b # NoBox /\ boxes[b].used /\ boxes[b].power = "running"
FreeBox == CHOOSE b \in Boxes : ~boxes[b].used
HasFreeBox == \E b \in Boxes : ~boxes[b].used
NewBox(o, g) == [used |-> TRUE, stamp |-> StampOf(o, g), listed |-> FALSE,
              power |-> "running", keys |-> {o}]

\* reservation-hold.ts paidSql: a linked subscription or a create operation.
PaidLocally(o) == (\E k \in Sessions : lsub[<<o, k>>].linked) \/ op[o] # "none"

\* The slot of the current lease, and whether its holder is at work.
Cur(o) == epoch[o] + 1
Leased(o) ==
  LET w == Cur(o) IN
  pm[o][w].st # "idle" \/ fm[o][w].st # "idle" \/ fin[o][w] # "none"

\* The two points where a lost process changes the outcome: the arm has
\* committed and the call has not gone out; the settle has written a
\* rejected create as failed and the finish has not run (since task
\* 7bf37e76 the settle raises too, so only M16 makes this one matter).
AtPoint(o, pt) ==
  \E w \in Workers :
    IF pt = "before_call" THEN pm[o][w].st = "create_call_armed"
    ELSE fin[o][w] = "fatal" /\ op[o] = "rejected"

\* provisioning-start.ts startProvisioningIn: the gate, read inside the
\* caller's transaction. Returns the new op value.
\* code: control-plane/provisioning-start.ts startProvisioningIn
GateOpens(o, linked, st) ==
  /\ linked \/ "M5" \in Mutants
  /\ st \in PROVISIONING_STATUSES \/ "M5" \in Mutants
  /\ svc[o] = "provisioning"
  /\ res[o].exists
  /\ asset[o] = NoBox
  /\ op[o] = "none" \/ ("M4" \in Mutants /\ op[o] \in {"rejected"})

\* reconcile.ts linkageFrom (ordinary signup arm, :654-677).
\* code: control-plane/stripe/reconcile.ts linkageFrom
LinkVerdict(o, k, st) ==
  IF lsub[<<o, k>>].linked THEN "linked"
  ELSE IF st \in NEVER_PAID_STATUSES /\ "M5" \notin Mutants THEN "none"
  ELSE IF \E j \in Sessions : j # k /\ lsub[<<o, j>>].linked
            /\ lsub[<<o, j>>].st = "canceled"
       THEN "blocked"
  ELSE "linked"

\* dunning.ts decide: the episode after a fetched status, and whether the
\* expired-with-an-open-episode raise fires. "requested" is
\* suspension_requested, which the end-by-Stripe arm and the end of Stripe's
\* retries write. "unpaid" stands for an unpaid status whose invoice has no
\* next attempt (dunning.ts observedExhaustion).
\* code: control-plane/stripe/dunning.ts decide
EpisodeAfter(ep, st) ==
  IF st \in HEALTHY_STATUSES THEN "none"
  ELSE IF st = "unpaid" THEN "requested"
  ELSE IF st \in UNPAID_STATUSES THEN IF ep = "requested" THEN ep ELSE "open"
  ELSE ep
DunningRaise(ep, st) == st = "incomplete_expired" /\ ep # "none"

\* dunning.ts decide, the end-by-Stripe arm: a canceled subscription whose
\* reason is not the customer's own, on an office that is not gone
\* (reconcile.ts officeGone). It moves the episode to suspension_requested,
\* opens the power_off once (requestSuspension, in the same transaction) and
\* raises a warning. M8 removes the arm.
\* code: control-plane/stripe/reconcile.ts officeGone
OfficeGone(o) ==
  \/ svc[o] = "deprovisioned"
  \/ asset[o] # NoBox /\ boxes[asset[o]].power \in GONE_STATES
EndArm(o, snap) ==
  /\ snap.st = "canceled" /\ snap.why # Requested
  /\ ~OfficeGone(o)
  /\ "M8" \notin Mutants

\* The end of the retries asks for the episode's power_off, once (decide with
\* observedExhaustion, then requestSuspension).
Exhausts(s, snap) == snap.st = "unpaid" /\ lsub[s].ep # "requested"
\* One office has at most one live power_off (the operations_one_active
\* index): a second one fails the whole transaction, and the event or the
\* refresh comes again.
DunBusy(o) == dun[o].off \in {"pending", "running"}
PowerOffClash(o, s, snap) ==
  /\ DunBusy(o)
  /\ Exhausts(s, snap) \/ (EndArm(o, snap) /\ lsub[s].ep # "requested")

\* resume.ts requestResume, inside the caller's transaction: the office is
\* suspended by the episode's proven power_off, was not resumed, and no
\* cancellation started. The caller names the subscription stamped on that
\* power_off. M19 drops the healthy check.
\* code: control-plane/resume.ts requestResume
Suspended(o) == dun[o].off = "done" /\ dun[o].on # "done"
MayResume(o, st) ==
  /\ Suspended(o) /\ dun[o].on = "none"
  /\ st \in HEALTHY_STATUSES \/ "M19" \in Mutants
  /\ lc[o] = "none"

\* suspension.ts cancelPendingSuspension: the recovery that closes an episode
\* ends its power_off when no worker leased it yet. M17 leaves it out.
\* code: control-plane/stripe/suspension.ts cancelPendingSuspension
CancelsOff(o, s, snap) ==
  /\ snap.st \in HEALTHY_STATUSES /\ lsub[s].ep = "requested"
  /\ dun[o].off = "pending" /\ dun[o].k = s[2]
  /\ "M17" \notin Mutants

\* The subscription row after one fetched snapshot is applied
\* (applyFetchedStripeTruth + casEpisodeBookkeeping). Every write moves the
\* row's version.
RowAfter(s, snap, verdict) ==
  [row |-> TRUE,
   linked |-> verdict = "linked",
   st |-> snap.st, why |-> snap.why,
   ep |-> EpisodeAfter(lsub[s].ep, snap.st),
   ver |-> lsub[s].ver + 1]

\* reconcile.ts assertFresh: the row moved since the snapshot's version was
\* read, so the snapshot may be older than the row and is refused
\* (StaleStripeSnapshot). M15 applies it anyway, as the code did before:
\* its CAS compared against the version the same transaction had just read.
\* code: control-plane/stripe/reconcile.ts assertFresh
Stale(s, snap) == snap.ver # lsub[s].ver /\ "M15" \notin Mutants
\* The witnesses' record of a guard branch taken under its mutant: M14 (no
\* refresh) with a stale snapshot refused, M15 with one applied.
FiredStale(s, snap) ==
  IF snap.ver = lsub[s].ver THEN fired
  ELSE IF "M15" \in Mutants THEN fired \cup {"M15"}
  ELSE IF "M14" \in Mutants THEN fired \cup {"M14"}
  ELSE fired

\* What a fetched snapshot's decision writes, shared by the webhook and the
\* refresh (reconcile.ts applyDecision): the row, the dunning raise, the
\* end-by-Stripe arm (the episode, the power_off once, the warning), the
\* dunning power_off at the end of the retries, the recovery (the cancel of a
\* waiting power_off, the resume of a suspended office) and the
\* prior-customer-data raise.
\* code: control-plane/stripe/reconcile.ts applyDecision
ApplyDecision(o, s, snap, verdict) ==
  LET row == RowAfter(s, snap, verdict)
      ended == EndArm(o, snap)
      \* requestSuspension and applyBillingAttention act only on a
      \* subscription linked to an office.
      told == ended /\ row.linked
  IN
  /\ lsub' = [lsub EXCEPT ![s] =
       IF ended THEN [row EXCEPT !.ep = "requested"] ELSE row]
  /\ attn' = [attn EXCEPT ![o] = @
       \cup (IF DunningRaise(lsub[s].ep, snap.st) THEN {"dunning_ended"} ELSE {})
       \cup (IF told THEN {"ended_stripe"} ELSE {})
       \cup (IF verdict = "blocked" THEN {"prior_data"} ELSE {})]
  /\ lc' = IF told /\ lsub[s].ep # "requested" /\ lc[o] = "none"
           THEN [lc EXCEPT ![o] = "power_off"] ELSE lc
  /\ dun' =
       IF Exhausts(s, snap) /\ row.linked
       THEN [dun EXCEPT ![o] = [off |-> "pending", on |-> "none", k |-> s[2]]]
       ELSE IF CancelsOff(o, s, snap) THEN [dun EXCEPT ![o].off = "cancelled"]
       ELSE IF /\ snap.st \in HEALTHY_STATUSES /\ lsub[s].ep # "none"
               /\ row.linked /\ MayResume(o, snap.st)
       THEN [dun EXCEPT ![o].on = "pending"]
       ELSE dun
  /\ UNCHANGED wrongOn

-----------------------------------------------------------------------------
(* Storefront: services.server.ts startCheckout and signup.ts *)

\* services.server.ts:463-466 openCheckout: Stripe makes the session, or
\* returns the same one for the generation's idempotency key.
\* code: control-plane/web/lib/services.server.ts openReservedCheckout
OpenCheckout(o) ==
  /\ res[o].exists /\ svc[o] = "provisioning"
  /\ res[o].st = "opening"
  /\ sess[o][res[o].k] \in {"none", "open"}
  /\ web[o] = 0
  /\ sess' = [sess EXCEPT ![o][res[o].k] = "open"]
  /\ web' = [web EXCEPT ![o] = res[o].k]
  /\ url' = IF "M7" \in Mutants THEN [url EXCEPT ![o] = @ \cup {res[o].k}]
            ELSE url
  /\ UNCHANGED <<sub, paid, events, dropped, stripeSteps, res, svc, lsub,
       claimed, op, intent, asset, lc, attn, epoch, adv, wh, poll, pm, fm, fin,
       boxes, crashes, steals, drops, adoptedVia, fired, rf,
       dun, wrongOn, gen>>

\* services.server.ts:510-529 recordOrdinaryCheckoutSession (signup.ts:1050):
\* the customer gets the URL only when the session is the recorded one.
\* code: control-plane/signup.ts recordOrdinaryCheckoutSession
RecordSession(o) ==
  /\ web[o] # 0
  /\ LET k == web[o] IN
     IF res[o].exists /\ res[o].k = k /\ res[o].st = "opening"
        /\ ~res[o].rec /\ svc[o] = "provisioning"
     THEN /\ res' = [res EXCEPT ![o].st = "pending", ![o].rec = TRUE]
          /\ url' = [url EXCEPT ![o] = @ \cup {k}]
     ELSE IF res[o].exists /\ res[o].k = k /\ res[o].st = "pending"
     THEN /\ url' = [url EXCEPT ![o] = @ \cup {k}]
          /\ UNCHANGED res
     ELSE UNCHANGED <<res, url, fired>>
  /\ web' = [web EXCEPT ![o] = 0]
  /\ UNCHANGED <<sess, sub, paid, events, dropped, stripeSteps, svc, lsub,
       claimed, op, intent, asset, lc, attn, epoch, adv, wh, poll, pm, fm, fin,
       boxes, crashes, steals, drops, adoptedVia, fired, rf,
       dun, wrongOn, gen>>

\* services.server.ts:398-417: the web reads the recorded session from Stripe
\* and finds it expired (or the reservation already says expired). With a coupon
\* that Stripe refuses it stops after the terminal mark: the state that the
\* poll's own terminal mark makes.
\* code: control-plane/web/lib/services.server.ts openReservedCheckout
AdvanceFetch(o) ==
  /\ res[o].exists /\ adv[o] = 0
  /\ res[o].k < MaxSessions
  /\ \/ res[o].st = "expired"
     \/ res[o].st = "pending" /\ (sess[o][res[o].k] = "expired" \/ "M12" \in Mutants)
  /\ adv' = [adv EXCEPT ![o] = res[o].k]
  /\ UNCHANGED <<sess, url, sub, paid, events, dropped, stripeSteps, res, svc,
       lsub, claimed, op, intent, asset, lc, attn, epoch, web, wh, poll, pm, fm,
       fin, boxes, crashes, steals, drops, adoptedVia, fired, rf,
       dun, wrongOn, gen>>

\* signup.ts recordTerminalOrdinarySession + advanceExpiredOrdinaryCheckout
\* (:1072-1118), one store call each; the second re-checks the instance.
\* code: control-plane/signup.ts advanceExpiredOrdinaryCheckout
AdvanceApply(o) ==
  /\ adv[o] # 0
  /\ LET k == adv[o] IN
     IF res[o].exists /\ res[o].k = k /\ res[o].st \in {"pending", "expired"}
        /\ svc[o] = "provisioning"
     THEN res' = [res EXCEPT ![o] = [st |-> "opening", k |-> k + 1,
                                     rec |-> FALSE, exists |-> TRUE]]
     ELSE IF res[o].exists /\ res[o].k = k /\ res[o].st = "pending"
     THEN res' = [res EXCEPT ![o].st = "expired"]
     ELSE UNCHANGED res
  /\ adv' = [adv EXCEPT ![o] = 0]
  /\ UNCHANGED <<sess, url, sub, paid, events, dropped, stripeSteps, svc, lsub,
       claimed, op, intent, asset, lc, attn, epoch, web, wh, poll, pm, fm, fin,
       boxes, crashes, steals, drops, adoptedVia, fired, rf,
       dun, wrongOn, gen>>

\* The customer pays on Checkout: the session completes and makes its
\* subscription. Stripe sends checkout.session.completed and
\* customer.subscription.created.
Pay(o, k) ==
  /\ k \in url[o] /\ sess[o][k] = "open"
  /\ \E start \in (IF AsyncPay THEN {"active", "incomplete"} ELSE {"active"}) :
       /\ sub' = [sub EXCEPT ![<<o, k>>] = [st |-> start, why |-> "none"]]
       /\ paid' = [paid EXCEPT ![<<o, k>>] = (start = "active")]
  /\ sess' = [sess EXCEPT ![o][k] = "complete"]
  /\ events' = events \cup Emit2(CompletedEvent, CreatedEvent, o, k)
  /\ UNCHANGED <<url, dropped, stripeSteps, res, svc, lsub, claimed, op, intent,
       asset, lc, attn, epoch, web, adv, wh, poll, pm, fm, fin, boxes, crashes,
       steals, drops, adoptedVia, fired, rf,
       dun, wrongOn, gen>>

\* Stripe ends an unpaid session at its expires_at.
Expire(o, k) ==
  /\ sess[o][k] = "open"
  /\ sess' = [sess EXCEPT ![o][k] = "expired"]
  /\ UNCHANGED <<url, sub, paid, events, dropped, stripeSteps, res, svc, lsub,
       claimed, op, intent, asset, lc, attn, epoch, web, adv, wh, poll, pm, fm,
       fin, boxes, crashes, steals, drops, adoptedVia, fired, rf,
       dun, wrongOn, gen>>

\* abandoned-office.ts endOffice: one transaction, the reservation locked,
\* abandonedSql re-read. "Opening with no session for the hold" carries no
\* clock here: it may happen at any point.
\* The hold has run out: with TimingHolds, no session of the office is still
\* payable and Stripe has delivered or given up on every completion.
HoldOver(o) ==
  ~TimingHolds \/
  /\ \A k \in Sessions : sess[o][k] # "open"
  /\ \A e \in events : (e.o = o /\ e.kind = CompletedEvent) =>
        e.id \in claimed \/ e.id \in dropped
Dead(o) ==
  /\ ~PaidLocally(o)
  /\ res[o].st = "expired" \/ (res[o].st = "opening" /\ HoldOver(o))
\* code: control-plane/abandoned-office.ts endOffice
Sweep(o) ==
  /\ res[o].exists /\ svc[o] = "provisioning" /\ Dead(o)
  /\ svc' = [svc EXCEPT ![o] = "deprovisioned"]
  /\ UNCHANGED <<sess, url, sub, paid, events, dropped, stripeSteps, res, lsub,
       claimed, op, intent, asset, lc, attn, epoch, web, adv, wh, poll, pm, fm,
       fin, boxes, crashes, steals, drops, adoptedVia, fired, rf,
       dun, wrongOn, gen>>

\* signup.ts takeOverReservation + releaseOffice: another account's signup
\* takes the dead name; the row now names another instance.
\* code: control-plane/signup.ts takeOverReservation
Takeover(o) ==
  /\ res[o].exists /\ Dead(o)
  /\ svc' = [svc EXCEPT ![o] = "deprovisioned"]
  /\ res' = [res EXCEPT ![o].exists = FALSE]
  /\ UNCHANGED <<sess, url, sub, paid, events, dropped, stripeSteps, lsub,
       claimed, op, intent, asset, lc, attn, epoch, web, adv, wh, poll, pm, fm,
       fin, boxes, crashes, steals, drops, adoptedVia, fired, rf,
       dun, wrongOn, gen>>

-----------------------------------------------------------------------------
(* Stripe's side of a subscription after Checkout *)

StripeChange(s, st, why, kind) ==
  /\ stripeSteps < MaxStripe
  /\ stripeSteps' = stripeSteps + 1
  /\ sub' = [sub EXCEPT ![s] = [st |-> st, why |-> why]]
  /\ paid' = [paid EXCEPT ![s] = @ \/ st = "active"]
  /\ events' = events \cup {Emit(kind, s[1], s[2])}
  /\ PollRace \/ \A o \in Offices : poll[o].k = 0
  /\ UNCHANGED <<sess, url, dropped, res, svc, lsub, claimed, op, intent, asset,
       lc, attn, epoch, web, adv, wh, poll, pm, fm, fin, boxes, crashes, steals,
       drops, adoptedVia, fired, rf,
       dun, wrongOn, gen>>

\* A delayed payment settles, or fails for good.
Settles(s) ==
  /\ sub[s].st = "incomplete"
  /\ \/ StripeChange(s, "active", "none", UpdatedEvent)
     \/ StripeChange(s, "incomplete_expired", "none", UpdatedEvent)

\* A renewal fails: invoice.payment_failed. A renewal comes a month after
\* the first payment, and the provisioner's cadence runs every minute, so
\* the office's create was opened by then (README, Assumptions).
PaymentFails(s) ==
  /\ sub[s].st = "active"
  /\ op[s[1]] # "none"
  /\ StripeChange(s, "past_due", "none", FailedEvent)

\* The last retry fails: the invoice has no next attempt.
RetriesStop(s) ==
  /\ RetriesEnd
  /\ sub[s].st = "past_due"
  /\ StripeChange(s, "unpaid", "none", FailedEvent)

Recovers(s) ==
  /\ sub[s].st \in UNPAID_STATUSES
  /\ StripeChange(s, "active", "none", UpdatedEvent)

\* The subscription ends: customer.subscription.deleted. A customer's own
\* cancel and an operator's cancel for a refund both say
\* cancellation_requested; a dunning cancel says payment_failed; a dispute
\* setting says payment_disputed.
Cancels(s) ==
  /\ sub[s].st \in {"active"} \cup UNPAID_STATUSES
  /\ \E why \in Reasons :
       /\ why = "payment_failed" =>
            /\ sub[s].st \in UNPAID_STATUSES
            /\ StaleDunning \/ lsub[s].ep # "none"
       /\ StripeChange(s, "canceled", why, DeletedEvent)

\* Stripe stops retrying an event (3 days of failed deliveries).
Drop(id) ==
  /\ drops < MaxDrops
  /\ id \in EventIds /\ id \notin claimed /\ id \notin dropped
  /\ EventOf(id).kind \in DropKinds
  /\ dropped' = dropped \cup {id}
  /\ drops' = drops + 1
  /\ UNCHANGED <<sess, url, sub, paid, events, stripeSteps, res, svc, lsub,
       claimed, op, intent, asset, lc, attn, epoch, web, adv, wh, poll, pm, fm,
       fin, boxes, crashes, steals, adoptedVia, fired, rf,
       dun, wrongOn, gen>>

-----------------------------------------------------------------------------
(* Webhooks: stripe/webhook.ts and stripe/reconcile.ts applyEvent *)

\* webhook.ts fetchAndApply: the fetch of the session and the subscription,
\* outside any transaction. One chain per subscription in a process
\* (webhook.ts:173), so a process holds one delivery at a time.
\* code: control-plane/stripe/webhook.ts fetchAndApply
WhFetch(p, id) ==
  /\ wh[p].e = 0
  /\ id \in EventIds /\ id \notin claimed /\ id \notin dropped
  /\ LET e == EventOf(id) IN
       wh' = [wh EXCEPT ![p] = [e |-> id,
                snap |-> [st |-> sub[<<e.o, e.k>>].st,
                          why |-> sub[<<e.o, e.k>>].why,
                          sess |-> sess[e.o][e.k],
                          paid |-> paid[<<e.o, e.k>>],
                          ver |-> lsub[<<e.o, e.k>>].ver]]]
  /\ UNCHANGED <<sess, url, sub, paid, events, dropped, stripeSteps, res, svc,
       lsub, claimed, op, intent, asset, lc, attn, epoch, web, adv, poll, pm, fm,
       fin, boxes, crashes, steals, drops, adoptedVia, fired, rf,
       dun, wrongOn, gen>>

\* reconcile.ts applyEvent, one transaction: the event-id check, the row,
\* the stale guard, the fetched truth, the linkage, the episode, the dunning
\* raise, the gate on checkout.session.completed, and the event-id claim. A
\* stale snapshot writes nothing and leaves the event unclaimed: the webhook
\* answers 500 and Stripe redelivers it.
\* code: control-plane/stripe/reconcile.ts applyEvent
WhApply(p) ==
  /\ wh[p].e # 0
  /\ LET e == EventOf(wh[p].e)
         s == <<e.o, e.k>>
         snap == wh[p].snap
         verdict == LinkVerdict(e.o, e.k, snap.st)
         row == RowAfter(s, snap, verdict)
         start == /\ e.kind = CompletedEvent
                  /\ snap.sess = "complete" /\ snap.paid
                  /\ GateOpens(e.o, row.linked, snap.st)
     IN
     IF wh[p].e \in claimed
        \/ PowerOffClash(e.o, s, snap)
     THEN UNCHANGED <<lsub, claimed, op, attn, lc, fired, dun, wrongOn>>
     ELSE IF Stale(s, snap)
     THEN /\ fired' = FiredStale(s, snap)
          /\ UNCHANGED <<lsub, claimed, op, attn, lc, dun, wrongOn>>
     ELSE
       /\ ApplyDecision(e.o, s, snap, verdict)
       /\ claimed' = claimed \cup {wh[p].e}
       /\ op' = IF start THEN [op EXCEPT ![e.o] = "pending"] ELSE op
       /\ fired' = FiredStale(s, snap)
  /\ wh' = [wh EXCEPT ![p] = [e |-> 0, snap |-> NoSnap]]
  /\ UNCHANGED <<sess, url, sub, paid, events, dropped, stripeSteps, res, svc,
       intent, asset, epoch, web, adv, poll, pm, fm, fin, boxes, crashes,
       steals, drops, adoptedVia, rf, gen>>

-----------------------------------------------------------------------------
(* The checkout poll: stripe/checkout-poll.ts *)

\* dueOrdinaryCheckouts (signup.ts:1120) and the session + subscription GETs.
\* code: control-plane/stripe/checkout-poll.ts pollPendingCheckouts
PollFetch(o) ==
  /\ "M10" \notin Mutants
  /\ poll[o].k = 0
  /\ res[o].exists /\ res[o].st = "pending" /\ res[o].rec
  /\ ~\E k \in Sessions : lsub[<<o, k>>].linked
  /\ LET k == res[o].k IN
       poll' = [poll EXCEPT ![o] = [k |-> k,
                  snap |-> [st |-> sub[<<o, k>>].st, why |-> sub[<<o, k>>].why,
                            sess |-> sess[o][k], paid |-> paid[<<o, k>>],
                            ver |-> lsub[<<o, k>>].ver]]]
  /\ UNCHANGED <<sess, url, sub, paid, events, dropped, stripeSteps, res, svc,
       lsub, claimed, op, intent, asset, lc, attn, epoch, web, adv, wh, pm, fm,
       fin, boxes, crashes, steals, drops, adoptedVia, fired, rf,
       dun, wrongOn, gen>>

\* checkout-poll.ts:40-70: an expired session -> recordTerminalOrdinarySession;
\* a complete one -> applyPolledCheckout (reconcile.ts:142-216), one
\* transaction: reservation lock, row, fetched truth, linkage, gate, mark
\* reconciled. An open one defers (no write that matters here), and so does
\* a stale snapshot (StaleStripeSnapshot: nothing written).
\* code: control-plane/stripe/reconcile.ts applyPolledCheckout
PollApply(o) ==
  /\ poll[o].k # 0
  /\ LET k == poll[o].k
         s == <<o, k>>
         snap == poll[o].snap
         verdict == LinkVerdict(o, k, snap.st)
         row == RowAfter(s, snap, verdict)
         current == res[o].exists /\ res[o].st = "pending" /\ res[o].k = k
     IN
     IF snap.sess = "expired" /\ current
     THEN /\ res' = [res EXCEPT ![o].st = "expired"]
          /\ UNCHANGED <<lsub, op, attn, fired>>
     ELSE IF snap.sess = "complete" /\ current /\ Stale(s, snap)
     THEN /\ fired' = FiredStale(s, snap)
          /\ UNCHANGED <<res, lsub, op, attn>>
     ELSE IF snap.sess = "complete" /\ current
     THEN /\ lsub' = [lsub EXCEPT ![s] = [row EXCEPT !.ep = lsub[s].ep]]
          /\ attn' = [attn EXCEPT ![o] = @
               \cup (IF verdict = "blocked" THEN {"prior_data"} ELSE {})]
          /\ op' = IF snap.paid /\ GateOpens(o, row.linked, snap.st)
                   THEN [op EXCEPT ![o] = "pending"] ELSE op
          /\ res' = [res EXCEPT ![o].st = "reconciled"]
          /\ fired' = FiredStale(s, snap)
     ELSE UNCHANGED <<res, lsub, op, attn, fired>>
  /\ poll' = [poll EXCEPT ![o] = [k |-> 0, snap |-> NoSnap]]
  /\ UNCHANGED <<sess, url, sub, paid, events, dropped, stripeSteps, svc,
       claimed, intent, asset, lc, epoch, web, adv, wh, pm, fm, fin, boxes,
       crashes, steals, drops, adoptedVia, rf,
       dun, wrongOn, gen>>

\* provisioning-start.ts sweepProvisioningStarts: the cadence calls the
\* same gate from each linked active subscription, one transaction each.
\* code: control-plane/provisioning-start.ts sweepProvisioningStarts
ProvSweep(o) ==
  /\ \E k \in Sessions :
       /\ lsub[<<o, k>>].linked
       /\ GateOpens(o, lsub[<<o, k>>].linked, lsub[<<o, k>>].st)
  /\ op' = [op EXCEPT ![o] = "pending"]
  /\ UNCHANGED <<sess, url, sub, paid, events, dropped, stripeSteps, res, svc,
       lsub, claimed, intent, asset, lc, attn, epoch, web, adv, wh, poll, pm, fm,
       fin, boxes, crashes, steals, drops, adoptedVia, fired, rf,
       dun, wrongOn, gen>>

-----------------------------------------------------------------------------
(* The subscription refresh: stripe/subscription-refresh.ts *)

\* refreshLinkedSubscriptions: a linked row that has not ended, on an office
\* that is not deprovisioned (stripe/refresh-due.ts), its version read, then
\* the subscription GET, outside any transaction. M14 removes the refresh.
\* The model fetches only when Stripe says something the row does not: a fetch
\* of what the row already holds writes nothing (RefreshApply's `changes`), so
\* those fetches only multiply states.
\* code: control-plane/stripe/subscription-refresh.ts refreshLinkedSubscriptions
RefreshFetch(s) ==
  /\ "M14" \notin Mutants
  /\ rf[s].st = "none"
  /\ lsub[s].linked
  /\ lsub[s].st \notin {"canceled", "incomplete_expired"}
  /\ svc[s[1]] # "deprovisioned"
  /\ \/ sub[s].st # lsub[s].st \/ sub[s].why # lsub[s].why
     \/ EpisodeAfter(lsub[s].ep, sub[s].st) # lsub[s].ep
  /\ rf' = [rf EXCEPT ![s] = [st |-> sub[s].st, why |-> sub[s].why,
                              sess |-> "none", paid |-> FALSE,
                              ver |-> lsub[s].ver]]
  /\ UNCHANGED <<sess, url, sub, paid, events, dropped, stripeSteps, res, svc,
       lsub, claimed, op, intent, asset, lc, attn, epoch, web, adv, wh, poll, pm,
       fm, fin, boxes, crashes, steals, drops, adoptedVia, fired,
       dun, wrongOn, gen>>

\* applyRefreshedSubscription, one transaction: the stale guard, then the
\* webhook's own decision with no event claimed and no Checkout start. A
\* snapshot that changes nothing writes nothing (the row keeps its version).
\* code: control-plane/stripe/reconcile.ts applyRefreshedSubscription
RefreshApply(s) ==
  /\ rf[s].st # "none"
  /\ LET snap == rf[s]
         changes == \/ snap.st # lsub[s].st \/ snap.why # lsub[s].why
                    \/ EpisodeAfter(lsub[s].ep, snap.st) # lsub[s].ep
     IN
     IF Stale(s, snap) \/ ~changes \/ PowerOffClash(s[1], s, snap)
     THEN UNCHANGED <<lsub, attn, lc, fired, dun, wrongOn>>
     ELSE /\ ApplyDecision(s[1], s, snap, "linked")
          /\ fired' = FiredStale(s, snap)
  /\ rf' = [rf EXCEPT ![s] = NoSnap]
  /\ UNCHANGED <<sess, url, sub, paid, events, dropped, stripeSteps, res, svc,
       claimed, op, intent, asset, epoch, web, adv, wh, poll, pm, fm, fin,
       boxes, crashes, steals, drops, adoptedVia, gen>>

-----------------------------------------------------------------------------
(* The one paid create: create-latch.ts, create-coordinator.ts and        *)
(* handlers.ts createInstanceHandler                                       *)

\* The handler's first read under its lease (handlers.ts:1305-1318): the
\* operation's evidence and the intent, read before any transaction. With
\* nothing persisted it goes on to arm; every other state goes to Recover or
\* FindCall.
\* code: control-plane/handlers.ts createInstanceHandler
HandlerRead(o) ==
  /\ ~Leased(o) /\ pm[o][Cur(o)].st = "idle"
  /\ \E via \in {"evidence", "M2"} :
       /\ IF via = "evidence" THEN op[o] = "pending" /\ intent[o] = "none"
          \* M2: the handler skips its evidence check (handlers.ts:1312-1318).
          ELSE /\ "M2" \in Mutants
               /\ op[o] \in {"create_call_armed", "quarantine"}
               /\ intent[o] \in {"intended", "ambiguous"}
       /\ pm' = [pm EXCEPT ![o][Cur(o)] = [IdlePm EXCEPT !.st = "ready", !.via = via,
                                                       !.g = gen[o]]]
       /\ fired' = IF via = "M2" THEN fired \cup {"M2"} ELSE fired
  /\ UNCHANGED <<sess, url, sub, paid, events, dropped, stripeSteps, res, svc,
       lsub, claimed, op, intent, asset, lc, attn, epoch, web, adv, wh, poll, fm,
       fin, boxes, crashes, steals, drops, adoptedVia, rf,
       dun, wrongOn, gen>>

\* CreateLatch.armOnce (create-latch.ts:104-158), one transaction: the intent
\* INSERT, whose primary key is the arbiter, and the CAS of the operation to
\* create_call_armed, fenced on the worker's lease. Either one refusing rolls
\* both back, and the handler reports ambiguous (handlers.ts:1376-1384). The
\* permit lives only in this worker's memory.
\* code: control-plane/create-latch.ts armOnce
Arm(o, w) ==
  /\ pm[o][w].st = "ready"
  /\ LET pk == intent[o] = "none" /\ pm[o][w].g = gen[o]
         fence == w = Cur(o)
         \* M1: the INSERT has no primary key. M13: the CAS has no fence.
         insertOk == pk \/ "M1" \in Mutants
         casOk == fence \/ "M13" \in Mutants
     IN
     /\ fired' = fired \cup (IF ~pk /\ insertOk THEN {"M1"} ELSE {})
                       \cup (IF ~fence /\ casOk /\ insertOk THEN {"M13"} ELSE {})
     /\ IF insertOk /\ casOk
        THEN /\ intent' = [intent EXCEPT ![o] = "intended"]
             /\ op' = [op EXCEPT ![o] = "create_call_armed"]
             /\ pm' = [pm EXCEPT ![o][w].st = "create_call_armed"]
             /\ UNCHANGED fin
        ELSE /\ pm' = [pm EXCEPT ![o][w] = IdlePm]
             /\ fin' = [fin EXCEPT ![o][w] = "ambiguous"]
             /\ UNCHANGED <<intent, op>>
  /\ UNCHANGED <<sess, url, sub, paid, events, dropped, stripeSteps, res, svc,
       lsub, claimed, asset, lc, attn, epoch, web, adv, wh, poll, fm, boxes,
       crashes, steals, drops, adoptedVia, rf,
       dun, wrongOn, gen>>

\* create-coordinator.ts:76 adapter.create, the one paid call. It goes out
\* whether or not the lease moved meanwhile. A box may exist after an
\* ambiguous answer, and no box after a rejection.
\* code: control-plane/create-coordinator.ts armAndCreate
Call(o, w) ==
  /\ pm[o][w].st = "create_call_armed"
  /\ \/ /\ HasFreeBox
        /\ \E out \in (IF ProviderWorks THEN {"created"}
                     ELSE CREATE_OUTCOMES \ {"rejected"}) :
             /\ boxes' = [boxes EXCEPT ![FreeBox] = NewBox(o, pm[o][w].g)]
             /\ pm' = [pm EXCEPT ![o][w].st = "called", ![o][w].out = out,
                                 ![o][w].b = FreeBox]
     \/ /\ ~ProviderWorks
        /\ \E out \in CREATE_OUTCOMES \ {"created"} :
             pm' = [pm EXCEPT ![o][w].st = "called", ![o][w].out = out,
                              ![o][w].b = NoBox]
        /\ UNCHANGED boxes
  /\ UNCHANGED <<sess, url, sub, paid, events, dropped, stripeSteps, res, svc,
       lsub, claimed, op, intent, asset, lc, attn, epoch, web, adv, wh, poll, fm,
       fin, crashes, steals, drops, adoptedVia, fired, rf,
       dun, wrongOn, gen>>

\* create-coordinator.ts settleOutcome (:177-238), one transaction, fenced:
\* the intent CAS, the operation CAS, and the handler's settle callback:
\* handlers.ts adoptAssetIn for a created box, the critical raise for a
\* rejected one (M16 leaves the raise to the finish). A lost fence rolls all
\* of it back (FenceLostError) and the worker's result is lost with it.
\* code: control-plane/create-coordinator.ts settleOutcome
Settle(o, w) ==
  /\ pm[o][w].st = "called"
  /\ LET out == pm[o][w].out
         b == pm[o][w].b
         fenced == w = Cur(o) /\ intent[o] = "intended" /\ pm[o][w].g = gen[o]
         \* M6: the settle commits without its fence.
         stale == ~fenced /\ "M6" \in Mutants /\ intent[o] # "none"
         heldElsewhere == \E q \in Offices : q # o /\ asset[q] = b
         adopts == out = "created" /\ ~heldElsewhere /\ asset[o] \in {NoBox, b}
     IN
     IF fenced \/ stale
     THEN
       /\ intent' = [intent EXCEPT ![o] =
            IF out = "created" THEN "created"
            ELSE IF out = "rejected" THEN "rejected" ELSE "ambiguous"]
       /\ op' = [op EXCEPT ![o] =
            IF out = "created" THEN "created"
            ELSE IF out = "rejected" THEN "rejected" ELSE "quarantine"]
       /\ IF adopts
          THEN /\ asset' = [asset EXCEPT ![o] = b]
               /\ adoptedVia' = [adoptedVia EXCEPT ![o] =
                    IF @ = "none" THEN "create" ELSE @]
          ELSE UNCHANGED <<asset, adoptedVia>>
       /\ fin' = [fin EXCEPT ![o][w] =
            IF adopts THEN "done"
            ELSE IF out = "created" /\ heldElsewhere THEN "refused"
            ELSE IF out = "rejected" THEN "fatal" ELSE "ambiguous"]
       /\ attn' = IF out = "rejected" /\ "M16" \notin Mutants
                  THEN [attn EXCEPT ![o] = @ \cup {"create_fatal"}]
                  ELSE attn
       /\ fired' = IF stale THEN fired \cup {"M6"} ELSE fired
     ELSE UNCHANGED <<intent, op, asset, adoptedVia, fin, attn, fired>>
  /\ pm' = [pm EXCEPT ![o][w] = IdlePm]
  /\ UNCHANGED <<sess, url, sub, paid, events, dropped, stripeSteps, res, svc,
       lsub, claimed, lc, epoch, web, adv, wh, poll, fm, boxes, crashes,
       steals, drops, rf,
       dun, wrongOn, gen>>

\* tick.ts finish (:690-830): the handler's result, written in its own
\* transaction under the fence. done clears the operation's own reasons;
\* ambiguous and fatal raise one; adoptAsset's refusal raises its own
\* (handlers.ts:1536-1551) and comes back ambiguous.
\* code: control-plane/tick.ts finish
Finish(o, w) ==
  /\ fin[o][w] # "none"
  /\ LET r == fin[o][w] IN
     IF w = Cur(o)
     THEN
       /\ op' = [op EXCEPT ![o] =
            CASE r = "done" -> "done"
              [] r = "fatal" -> "rejected"
              [] r = "waiting" -> @
              [] OTHER -> IF @ \in {"create_call_armed", "pending"} THEN "quarantine" ELSE @]
       /\ attn' = [attn EXCEPT ![o] =
            CASE r = "done" -> @ \ OpReasons
              [] r = "fatal" -> @ \cup {"create_fatal"}
              [] r = "refused" -> @ \cup {"adopt_refused", "create_ambiguous"}
              [] r = "ambiguous" -> @ \cup {"create_ambiguous"}
              [] OTHER -> @]
     ELSE UNCHANGED <<op, attn>>
  /\ fin' = [fin EXCEPT ![o][w] = "none"]
  /\ UNCHANGED <<sess, url, sub, paid, events, dropped, stripeSteps, res, svc,
       lsub, claimed, intent, asset, lc, epoch, web, adv, wh, poll, pm, fm,
       boxes, crashes, steals, drops, adoptedVia, fired, rf,
       dun, wrongOn, gen>>

\* Every later run of the handler with a settled intent, whatever the
\* evidence phase (handlers.ts:1320-1346): a created intent re-adopts its
\* box (adoptAsset, its own transaction); a rejected one is fatal.
\* code: control-plane/handlers.ts createInstanceHandler
Recover(o) ==
  /\ ~Leased(o)
  /\ op[o] \in {"pending", "create_call_armed", "quarantine", "created",
                "rejected"}
  /\ intent[o] \in {"created", "rejected"}
  /\ op[o] # "rejected" \/ "M4" \in Mutants
  /\ fin' = [fin EXCEPT ![o][Cur(o)] =
       IF intent[o] = "rejected" THEN "fatal"
       ELSE IF asset[o] # NoBox THEN "done" ELSE "refused"]
  /\ UNCHANGED <<sess, url, sub, paid, events, dropped, stripeSteps, res, svc,
       lsub, claimed, op, intent, asset, lc, attn, epoch, web, adv, wh, poll, pm,
       fm, boxes, crashes, steals, drops, adoptedVia, fired, rf,
       dun, wrongOn, gen>>

\* order-again.ts: an operator orders again for an office whose newest order
\* was refused. One transaction: the refused operation has ended, its intent
\* says "rejected", the office has no box and is paid for; then a new
\* create_instance with the next intent id, and the refused order's attention
\* rows close. The code checks the same facts once before (planOrderAgain,
\* with a find and a fresh Stripe read) and refuses in the transaction when
\* the plan is no longer that order, so the two are one action here. A hung
\* holder of the refused operation keeps nothing: after a Steal its slot is
\* not the current one. M20 accepts an order with no clear answer.
\* code: control-plane/order-again.ts orderAgain
OrderAgain(o) ==
  /\ gen[o] < MaxOrders
  /\ ~Leased(o)
  /\ \/ op[o] = "rejected" /\ intent[o] = "rejected"
     \/ /\ "M20" \in Mutants
        /\ op[o] \in {"create_call_armed", "quarantine"}
        /\ intent[o] \in {"intended", "ambiguous"}
  /\ asset[o] = NoBox
  /\ res[o].exists /\ svc[o] = "provisioning"
  /\ \E k \in Sessions : lsub[<<o, k>>].linked
        /\ lsub[<<o, k>>].st \in PROVISIONING_STATUSES
  /\ gen' = [gen EXCEPT ![o] = @ + 1]
  /\ intent' = [intent EXCEPT ![o] = "none"]
  /\ op' = [op EXCEPT ![o] = "pending"]
  /\ attn' = [attn EXCEPT ![o] = @ \ (OpReasons \cup {"create_fatal"})]
  /\ UNCHANGED <<sess, url, sub, paid, events, dropped, stripeSteps, res, svc,
       lsub, claimed, asset, lc, epoch, web, adv, wh, poll, pm, fm, fin, boxes,
       crashes, steals, drops, adoptedVia, fired, rf,
       dun, wrongOn>>

\* quarantineFind's call (create-coordinator.ts:127 adapter.find,
\* contabo/adapter.ts:306-351), reached by every armed or unresolved state:
\* exact only when one listed box carries the stamp and the search was
\* sound; a box not yet listed reads as null.
\* code: control-plane/create-coordinator.ts resolve
FindCall(o) ==
  /\ ~Leased(o)
  /\ op[o] \in {"create_call_armed", "quarantine", "pending"}
  /\ intent[o] \in {"intended", "ambiguous"}
  /\ LET listed == {b \in Boxes : boxes[b].used /\ boxes[b].listed
                      /\ (boxes[b].stamp = StampOf(o, gen[o]) \/ "M11" \in Mutants)}
     IN
     \E ans \in
         (IF listed = {} THEN {"null"}
          ELSE IF Cardinality(listed) = 1 THEN {"exact"} ELSE {"unproven"})
         \cup (IF ProviderWorks THEN {} ELSE {"indet"} \cup
                 (IF listed = {} THEN {} ELSE FIND_CONFIDENCES \ {"exact"})) :
       \E b \in (IF listed = {} THEN {NoBox} ELSE listed) :
         fm' = [fm EXCEPT ![o][Cur(o)] = [st |-> "found", ans |-> ans,
                  b |-> IF ans \in FIND_CONFIDENCES THEN b ELSE NoBox]]
  /\ UNCHANGED <<sess, url, sub, paid, events, dropped, stripeSteps, res, svc,
       lsub, claimed, op, intent, asset, lc, attn, epoch, web, adv, wh, poll, pm,
       fin, boxes, crashes, steals, drops, adoptedVia, fired, rf,
       dun, wrongOn, gen>>

\* quarantineFind's verdict (handlers.ts:1400-1445): exact adopts (adoptAsset,
\* its own transaction with no fence: handlers.ts:1513-1526); unproven and
\* an indeterminate find are ambiguous; null keeps waiting.
\* code: control-plane/handlers.ts quarantineFind
FindApply(o, w) ==
  /\ fm[o][w].st = "found"
  /\ LET ans == fm[o][w].ans
         b == fm[o][w].b
         \* M3: an unproven find adopts.
         adopt == ans = "exact" \/ (ans = "unproven" /\ "M3" \in Mutants)
         heldElsewhere == \E q \in Offices : q # o /\ asset[q] = b
     IN
     /\ fired' = IF ans = "unproven" /\ adopt THEN fired \cup {"M3"} ELSE fired
     /\ IF adopt /\ ~heldElsewhere /\ asset[o] \in {NoBox, b}
        THEN /\ asset' = [asset EXCEPT ![o] = b]
             /\ adoptedVia' = [adoptedVia EXCEPT ![o] = IF @ = "none" THEN "find" ELSE @]
             /\ fin' = [fin EXCEPT ![o][w] = "done"]
             /\ UNCHANGED <<intent, op>>
        ELSE IF adopt
        THEN /\ fin' = [fin EXCEPT ![o][w] = IF heldElsewhere THEN "refused"
                                              ELSE "ambiguous"]
             /\ UNCHANGED <<asset, adoptedVia, intent, op>>
        ELSE IF ans = "null" /\ "M9" \in Mutants
        \* M9: a null find reads as "never created" and opens the create again.
        THEN /\ intent' = [intent EXCEPT ![o] = "none"]
             /\ op' = [op EXCEPT ![o] = "pending"]
             /\ fin' = [fin EXCEPT ![o][w] = "waiting"]
             /\ UNCHANGED <<asset, adoptedVia>>
        ELSE /\ fin' = [fin EXCEPT ![o][w] = IF ans = "null" THEN "waiting"
                                              ELSE "ambiguous"]
             /\ UNCHANGED <<asset, adoptedVia, intent, op>>
  /\ fm' = [fm EXCEPT ![o][w] = IdleFm]
  /\ UNCHANGED <<sess, url, sub, paid, events, dropped, stripeSteps, res, svc,
       lsub, claimed, lc, attn, epoch, web, adv, wh, poll, pm, boxes, crashes,
       steals, drops, rf,
       dun, wrongOn, gen>>

\* tick.ts evaluateDeadlines (:910-960): an unleased live operation past its
\* deadline raises, in its own transaction.
\* code: control-plane/tick.ts evaluateDeadlines
Deadline(o) ==
  /\ ~Leased(o)
  /\ op[o] \in {"pending", "create_call_armed", "quarantine", "created"}
  /\ "deadline" \notin attn[o]
  /\ attn' = [attn EXCEPT ![o] = @ \cup {"deadline"}]
  /\ UNCHANGED <<sess, url, sub, paid, events, dropped, stripeSteps, res, svc,
       lsub, claimed, op, intent, asset, lc, epoch, web, adv, wh, poll, pm, fm,
       fin, boxes, crashes, steals, drops, adoptedVia, fired, rf,
       dun, wrongOn, gen>>

\* code: control-plane/provisioning-stall.ts sweepProvisioningStalls
\* A paid office with no operation at all after 30 minutes raises; the
\* condition clears once an operation exists. One transaction.
Stalled(o) ==
  /\ svc[o] = "provisioning" /\ op[o] = "none"
  /\ \E k \in Sessions : lsub[<<o, k>>].linked
        /\ lsub[<<o, k>>].st \in PROVISIONING_STATUSES
StallSweep(o) ==
  /\ Stalled(o) # ("stall" \in attn[o])
  /\ attn' = [attn EXCEPT ![o] = IF Stalled(o) THEN @ \cup {"stall"}
                                 ELSE @ \ {"stall"}]
  /\ UNCHANGED <<sess, url, sub, paid, events, dropped, stripeSteps, res, svc,
       lsub, claimed, op, intent, asset, lc, epoch, web, adv, wh, poll, pm, fm,
       fin, boxes, crashes, steals, drops, adoptedVia, fired, rf,
       dun, wrongOn, gen>>

\* The lease runs out under a hung holder (lease_until passes): the next
\* tick may lease the operation, and the old holder's fence is lost.
Steal(o) ==
  /\ steals < MaxSteals
  /\ Leased(o)
  /\ "after_reject" \in CrashPoints \/ ~AtPoint(o, "after_reject")
  /\ epoch' = [epoch EXCEPT ![o] = @ + 1]
  /\ steals' = steals + 1
  /\ UNCHANGED <<sess, url, sub, paid, events, dropped, stripeSteps, res, svc,
       lsub, claimed, op, intent, asset, lc, attn, web, adv, wh, poll, pm, fm,
       fin, boxes, crashes, drops, adoptedVia, fired, rf,
       dun, wrongOn, gen>>

\* The provider's list catches up with a box (eventual consistency).
Listed(b) ==
  /\ boxes[b].used /\ ~boxes[b].listed
  /\ boxes' = [boxes EXCEPT ![b].listed = TRUE]
  /\ UNCHANGED <<sess, url, sub, paid, events, dropped, stripeSteps, res, svc,
       lsub, claimed, op, intent, asset, lc, attn, epoch, web, adv, wh, poll, pm,
       fm, fin, crashes, steals, drops, adoptedVia, fired, rf,
       dun, wrongOn, gen>>

\* The SSH chain after adoption (wait_for_address, run_installer,
\* mint_invite): the customer's key, the installer's secrets and the invite
\* go to the box the asset row names.
\* code: control-plane/handlers.ts installCustomerKeyHandler
Install(o) ==
  /\ Running(asset[o])
  /\ o \notin boxes[asset[o]].keys
  /\ boxes' = [boxes EXCEPT ![asset[o]].keys = @ \cup {o}]
  /\ UNCHANGED <<sess, url, sub, paid, events, dropped, stripeSteps, res, svc,
       lsub, claimed, op, intent, asset, lc, attn, epoch, web, adv, wh, poll, pm,
       fm, fin, crashes, steals, drops, adoptedVia, fired, rf,
       dun, wrongOn, gen>>

-----------------------------------------------------------------------------
(* The end of a subscription: lifecycle.ts and lifecycle-tick.ts *)

\* decideLifecycle opens power_off for a customer cancellation that ended
\* (launch policy: at endedAt; legacy: after the grace week). Its own
\* transaction, from the cached subscription row.
\* code: control-plane/lifecycle.ts decideLifecycle
LcOpen(o) ==
  /\ lc[o] = "none" /\ ~DunBusy(o)
  /\ asset[o] # NoBox
  /\ \E k \in Sessions :
       /\ lsub[<<o, k>>].linked
       /\ lsub[<<o, k>>].st = "canceled"
       /\ lsub[<<o, k>>].why = Requested
  /\ lc' = [lc EXCEPT ![o] = "power_off"]
  /\ UNCHANGED <<sess, url, sub, paid, events, dropped, stripeSteps, res, svc,
       lsub, claimed, op, intent, asset, attn, epoch, web, adv, wh, poll, pm, fm,
       fin, boxes, crashes, steals, drops, adoptedVia, fired, rf,
       dun, wrongOn, gen>>

\* stripe/suspension.ts powerOffHandler: the provider call.
\* code: control-plane/stripe/suspension.ts powerOffHandler
LcPowerOff(o) ==
  /\ lc[o] = "power_off"
  /\ Running(asset[o])
  /\ boxes' = [boxes EXCEPT ![asset[o]].power = "stopped"]
  /\ UNCHANGED <<sess, url, sub, paid, events, dropped, stripeSteps, res, svc,
       lsub, claimed, op, intent, asset, lc, attn, epoch, web, adv, wh, poll, pm,
       fm, fin, crashes, steals, drops, adoptedVia, fired, rf,
       dun, wrongOn, gen>>

\* powerOffHandler on an office whose asset row names no box: a fatal
\* result, and the tick's finish raises attention for it.
\* code: control-plane/stripe/suspension.ts powerOffHandler
LcPowerOffFatal(o) ==
  /\ lc[o] = "power_off"
  /\ asset[o] = NoBox
  /\ lc' = [lc EXCEPT ![o] = "fatal"]
  /\ attn' = [attn EXCEPT ![o] = @ \cup {"poweroff_fatal"}]
  /\ UNCHANGED <<sess, url, sub, paid, events, dropped, stripeSteps, res, svc,
       lsub, claimed, op, intent, asset, epoch, web, adv, wh, poll, pm, fm,
       fin, boxes, crashes, steals, drops, adoptedVia, fired, rf,
       dun, wrongOn, gen>>

\* deprovision.ts cancelAssetHandler at deprovision_due: the provider ends
\* the box (Contabo: at the end of its term).
\* code: control-plane/deprovision.ts cancelAssetHandler
LcCancelAsset(o) ==
  /\ lc[o] = "power_off"
  /\ asset[o] # NoBox /\ boxes[asset[o]].power = "stopped"
  /\ \E gone \in GONE_STATES :
       boxes' = [boxes EXCEPT ![asset[o]].power = gone]
  /\ lc' = [lc EXCEPT ![o] = "cancel_asset"]
  /\ UNCHANGED <<sess, url, sub, paid, events, dropped, stripeSteps, res, svc,
       lsub, claimed, op, intent, asset, attn, epoch, web, adv, wh, poll, pm,
       fm, fin, crashes, steals, drops, adoptedVia, fired, rf,
       dun, wrongOn, gen>>

-----------------------------------------------------------------------------
(* The dunning power_off and the resume: two operations of the tick *)

\* tick.ts dispatch: the lease moves a pending row to running. From here a
\* payment no longer cancels it.
\* code: control-plane/tick.ts dispatch
DunLease(o) ==
  /\ dun[o].off = "pending"
  /\ dun' = [dun EXCEPT ![o].off = "running"]
  /\ UNCHANGED <<sess, url, sub, paid, events, dropped, stripeSteps, res, svc,
       lsub, claimed, op, intent, asset, epoch, web, adv, wh, poll, pm, fm,
       fin, crashes, steals, drops, adoptedVia, rf,
       lc, attn, boxes, fired, wrongOn, gen>>

\* powerOffHandler's provider call. After a lost answer the row stays live and
\* the call goes out again, so the box may be off long before the row says so.
\* code: control-plane/stripe/suspension.ts powerOffHandler
DunPowerOff(o) ==
  /\ dun[o].off = "running" /\ Running(asset[o])
  /\ boxes' = [boxes EXCEPT ![asset[o]].power = "stopped"]
  /\ UNCHANGED <<sess, url, sub, paid, events, dropped, stripeSteps, res, svc,
       lsub, claimed, op, intent, asset, epoch, web, adv, wh, poll, pm, fm,
       fin, crashes, steals, drops, adoptedVia, rf,
       lc, attn, fired, dun, wrongOn, gen>>

\* tick.ts finish of a done power_off: succeeded and suspended, in one
\* transaction. On an office with no box the result is fatal and raises.
\* code: control-plane/tick.ts finish
DunOffDone(o) ==
  /\ dun[o].off = "running" /\ ~Running(asset[o])
  /\ dun' = [dun EXCEPT ![o].off =
       IF asset[o] = NoBox THEN "fatal" ELSE "done"]
  /\ attn' = IF asset[o] = NoBox
             THEN [attn EXCEPT ![o] = @ \cup {"poweroff_fatal"}] ELSE attn
  /\ UNCHANGED <<sess, url, sub, paid, events, dropped, stripeSteps, res, svc,
       lsub, claimed, op, intent, asset, epoch, web, adv, wh, poll, pm, fm,
       fin, crashes, steals, drops, adoptedVia, rf,
       lc, boxes, fired, wrongOn, gen>>

\* lifecycle-tick.ts, the payment arm: the office is suspended while the
\* subscription stamped on its power_off is paid up, so the pass asks
\* requestResume. It covers a payment that landed while the power_off ran: the
\* office was not suspended yet, so the webhook's own request was refused. M18
\* leaves the repair out.
\* code: control-plane/lifecycle.ts decidePaymentLifecycle
DunRepair(o) ==
  /\ "M18" \notin Mutants
  /\ Suspended(o)
  /\ boxes[asset[o]].power \notin GONE_STATES
  /\ LET st == lsub[<<o, dun[o].k>>].st IN
     /\ MayResume(o, st)
     /\ wrongOn' = IF st \notin HEALTHY_STATUSES
                   THEN wrongOn \cup {o} ELSE wrongOn
  /\ dun' = [dun EXCEPT ![o].on = "pending"]
  /\ UNCHANGED <<sess, url, sub, paid, events, dropped, stripeSteps, res, svc,
       lsub, claimed, op, intent, asset, epoch, web, adv, wh, poll, pm, fm,
       fin, crashes, steals, drops, adoptedVia, rf,
       lc, attn, boxes, fired, gen>>

\* powerOnHandler's provider call.
\* code: control-plane/resume.ts powerOnHandler
DunPowerOn(o) ==
  /\ dun[o].on = "pending"
  /\ boxes[asset[o]].power = "stopped"
  /\ boxes' = [boxes EXCEPT ![asset[o]].power = "running"]
  /\ UNCHANGED <<sess, url, sub, paid, events, dropped, stripeSteps, res, svc,
       lsub, claimed, op, intent, asset, epoch, web, adv, wh, poll, pm, fm,
       fin, crashes, steals, drops, adoptedVia, rf,
       lc, attn, fired, dun, wrongOn, gen>>

\* tick.ts finish of a done power_on: the office is live again.
\* code: control-plane/tick.ts finish
DunOnDone(o) ==
  /\ dun[o].on = "pending"
  /\ boxes[asset[o]].power # "stopped"
  /\ dun' = [dun EXCEPT ![o].on = "done"]
  /\ UNCHANGED <<sess, url, sub, paid, events, dropped, stripeSteps, res, svc,
       lsub, claimed, op, intent, asset, epoch, web, adv, wh, poll, pm, fm,
       fin, crashes, steals, drops, adoptedVia, rf,
       lc, attn, boxes, fired, wrongOn, gen>>

-----------------------------------------------------------------------------

\* A process restarts: every fetch, permit, in-flight call answer and
\* unwritten result is gone. The database and the provider keep theirs.
Crash ==
  /\ crashes < MaxCrashes
  /\ \A pt \in {"before_call", "after_reject"} \ CrashPoints :
       \A o \in Offices : ~AtPoint(o, pt)
  /\ crashes' = crashes + 1
  /\ web' = [o \in Offices |-> 0]
  /\ adv' = [o \in Offices |-> 0]
  /\ wh' = [p \in Procs |-> [e |-> 0, snap |-> NoSnap]]
  /\ poll' = [o \in Offices |-> [k |-> 0, snap |-> NoSnap]]
  /\ rf' = [s \in Subs |-> NoSnap]
  /\ pm' = [o \in Offices |-> [w \in Workers |-> IdlePm]]
  /\ fm' = [o \in Offices |-> [w \in Workers |-> IdleFm]]
  /\ fin' = [o \in Offices |-> [w \in Workers |-> "none"]]
  /\ UNCHANGED <<sess, url, sub, paid, events, dropped, stripeSteps, res, svc,
       lsub, claimed, op, intent, asset, lc, attn, epoch, boxes, steals, drops,
       adoptedVia, fired,
       dun, wrongOn, gen>>

Server(o) ==
  \/ RecordSession(o) \/ AdvanceApply(o) \/ PollFetch(o) \/ PollApply(o)
  \/ ProvSweep(o) \/ HandlerRead(o) \/ Recover(o) \/ FindCall(o)
  \/ \E w \in Workers : Arm(o, w) \/ Call(o, w) \/ Settle(o, w)
                        \/ FindApply(o, w) \/ Finish(o, w)
  \/ Deadline(o) \/ Install(o)
  \/ StallSweep(o)
  \/ LcOpen(o) \/ LcPowerOff(o) \/ LcPowerOffFatal(o) \/ LcCancelAsset(o)
  \/ DunLease(o) \/ DunPowerOff(o) \/ DunOffDone(o) \/ DunRepair(o)
  \/ DunPowerOn(o) \/ DunOnDone(o)

Environment ==
  \/ \E o \in Offices :
       \/ OpenCheckout(o) \/ AdvanceFetch(o) \/ Sweep(o) \/ Takeover(o)
       \/ Steal(o) \/ OrderAgain(o)
       \/ \E k \in Sessions : Pay(o, k) \/ Expire(o, k)
  \/ \E s \in Subs : Settles(s) \/ PaymentFails(s) \/ RetriesStop(s)
                        \/ Recovers(s) \/ Cancels(s)
  \/ \E id \in EventIds : Drop(id)
  \/ Crash

Webhooks ==
  \E p \in Procs : (\E id \in EventIds : WhFetch(p, id)) \/ WhApply(p)

Refresh == \E s \in Subs : RefreshFetch(s) \/ RefreshApply(s)

Next ==
  \/ \E o \in Offices : Server(o)
  \/ Webhooks
  \/ Refresh
  \/ \E b \in Boxes : Listed(b)
  \/ Environment

\* The deadline pass is strongly fair: it examines an operation only while no
\* handler holds it, and it runs on every tick, so an operation that is
\* unleased again and again is examined.
\* Weak fairness on the server, the webhook processors, the subscription
\* refresh and the provider's list; none on the customer, Stripe's changes, Crash, Drop, Steal, Sweep
\* or Takeover.
Fairness ==
  /\ \A o \in Offices :
       /\ WF_vars(RecordSession(o)) /\ WF_vars(AdvanceApply(o))
       /\ WF_vars(PollFetch(o)) /\ WF_vars(PollApply(o))
       /\ WF_vars(ProvSweep(o)) /\ WF_vars(HandlerRead(o))
       /\ WF_vars(Recover(o)) /\ WF_vars(FindCall(o))
       /\ \A w \in Workers :
            /\ WF_vars(Arm(o, w)) /\ WF_vars(Call(o, w)) /\ WF_vars(Settle(o, w))
            /\ WF_vars(FindApply(o, w)) /\ WF_vars(Finish(o, w))
       /\ SF_vars(Deadline(o)) /\ WF_vars(Install(o))
       /\ WF_vars(StallSweep(o))
       /\ WF_vars(LcOpen(o)) /\ WF_vars(LcPowerOff(o))
       /\ WF_vars(LcPowerOffFatal(o))
       /\ WF_vars(LcCancelAsset(o))
       /\ WF_vars(DunLease(o)) /\ WF_vars(DunPowerOff(o))
       /\ WF_vars(DunOffDone(o)) /\ WF_vars(DunRepair(o))
       /\ WF_vars(DunPowerOn(o)) /\ WF_vars(DunOnDone(o))
  /\ \A p \in Procs : WF_vars(WhApply(p))
  /\ \A p \in Procs : WF_vars(\E id \in EventIds : WhFetch(p, id))
  /\ \A s \in Subs : WF_vars(RefreshFetch(s)) /\ WF_vars(RefreshApply(s))
  /\ \A b \in Boxes : WF_vars(Listed(b))

Spec == Init /\ [][Next]_vars
LiveSpec == Spec /\ Fairness

-----------------------------------------------------------------------------
(* Properties *)

TypeOK ==
  /\ \A o \in Offices : op[o] \in {"none", "pending", "done"} \cup CREATE_PHASES
  /\ \A o \in Offices : intent[o] \in {"none", "intended", "created",
                                       "rejected", "ambiguous"}
  /\ \A o \in Offices : attn[o] \subseteq RaiseSites
  /\ \A o \in Offices : asset[o] \in Boxes \cup {NoBox}
  /\ \A o \in Offices : gen[o] \in 1..MaxOrders

Charged(o) == \E k \in Sessions : paid[<<o, k>>]
Ended(o) == \E k \in Sessions : sub[<<o, k>>].st = "canceled"

\* P1: one office, at most one box over all its orders, and no box is two offices' asset.
AtMostOneBox ==
  /\ \A o \in Offices : Cardinality(BoxesOf(o)) <= 1
  /\ \A o, q \in Offices : o # q /\ asset[o] # NoBox => asset[o] # asset[q]

\* P2: every box belongs to an office whose customer paid.
NoBoxWithoutCharge ==
  \A b \in Boxes : boxes[b].used => Charged(OwnerOf(b))

\* P3: an office's key, secrets and invite reach only its own box, and the
\* asset row names only a box made for that office's intent.
KeysOnlyToOwnBox ==
  /\ \A b \in Boxes : \A o \in boxes[b].keys : boxes[b].stamp \in Stamps(o)
  /\ \A o \in Offices : asset[o] # NoBox => boxes[asset[o]].stamp \in Stamps(o)

\* P8: one charge per office.
OneChargePerOffice ==
  \A o \in Offices : Cardinality({k \in Sessions : paid[<<o, k>>]}) <= 1

\* P4: with a working provider, a paid office gets exactly one running box
\* that it adopted, unless its subscription ended.
AdoptedRunning(o) ==
  /\ Running(asset[o]) /\ BoxesOf(o) = {asset[o]}
  /\ o \in boxes[asset[o]].keys
PaidGetsBox == \A o \in Offices : Charged(o) ~> (AdoptedRunning(o) \/ Ended(o))

\* The raise sites that tell a person about each liveness property's
\* condition. Any other open reason is about something else.
\* A create or find reason says the office has a box nobody adopted, so it
\* tells about a running box only while the asset row names none.
CreateReasons == {"create_ambiguous", "create_fatal", "deadline", "adopt_refused"}
EndedTold(o) ==
  \/ attn[o] \cap {"dunning_ended", "poweroff_fatal"} # {}
  \/ asset[o] = NoBox /\ attn[o] \cap (CreateReasons \cup {"stall"}) # {}
OrphanBoxTold(o) ==
  attn[o] \cap {"create_ambiguous", "deadline", "adopt_refused"} # {}
OrphanChargeTold(o) ==
  attn[o] \cap (CreateReasons \cup {"stall", "prior_data"}) # {}

\* P5: an ended subscription leaves no running box, or a person is told.
NoRunning(o) == \A b \in BoxesOf(o) : ~Running(b)
EndedStops == \A o \in Offices : Ended(o) ~> (NoRunning(o) \/ EndedTold(o))

\* P6: no silent orphan box.
NoOrphanBox ==
  \A o \in Offices :
    (BoxesOf(o) # {}) ~> (asset[o] # NoBox \/ OrphanBoxTold(o))

\* P7: no silent orphan charge: a paid office gets its box, or a person is
\* told, or its subscription ended (A5: a refund ends the subscription).
NoOrphanCharge ==
  \A o \in Offices :
    Charged(o) ~> (asset[o] # NoBox \/ OrphanChargeTold(o) \/ Ended(o))

\* P9: a paying office whose box is off gets it on again, or stops paying.
PaysNow(o) == \E k \in Sessions : sub[<<o, k>>].st \in HEALTHY_STATUSES
BoxOff(o) == asset[o] # NoBox /\ ~Running(asset[o])
PaidComesBack ==
  \A o \in Offices :
    (PaysNow(o) /\ BoxOff(o)) ~> (Running(asset[o]) \/ ~PaysNow(o))

\* P10: the repair opens no power_on for a subscription that is not paid up.
ResumeOnlyPaid == wrongOn = {}

-----------------------------------------------------------------------------
(* Witnesses: each must be reachable (TLC reports it violated). *)

W_Adopted == ~\E o \in Offices : AdoptedRunning(o)
W_AdoptedAfterAmbiguous == ~\E o \in Offices : adoptedVia[o] = "find"
\* The box of an order that an operator sent after a refusal is the office's.
W_OrderedAgain ==
  ~\E o \in Offices : gen[o] = 2 /\ AdoptedRunning(o)
      /\ boxes[asset[o]].stamp = StampOf(o, 2)
\* A worker of the refused order wakes up after the new one opened.
W_OldWorkerWakes ==
  ~\E o \in Offices : \E w \in Workers :
      pm[o][w].st = "ready" /\ pm[o][w].g < gen[o]
W_AmbiguousRaised ==
  ~\E o \in Offices : "create_ambiguous" \in attn[o] /\ BoxesOf(o) # {}
      /\ asset[o] = NoBox
W_PoweredOffAfterCancel ==
  ~\E o \in Offices : Ended(o) /\ BoxesOf(o) # {} /\ NoRunning(o)
\* An end by Stripe opened a power_off before the office had a box, and the
\* power_off failed with a raise.
W_PowerOffFatal == ~\E o \in Offices : "poweroff_fatal" \in attn[o]
\* An end by Stripe raised its warning, and the box it stopped is off.
W_EndedStripeOff ==
  ~\E o \in Offices : "ended_stripe" \in attn[o] /\ BoxesOf(o) # {}
      /\ NoRunning(o)
W_PolledStart ==
  ~\E o \in Offices : res[o].st = "reconciled" /\ op[o] # "none"
W_Swept == ~\E o \in Offices : svc[o] = "deprovisioned"
W_EndedWithBox == ~\E o \in Offices : Ended(o) /\ asset[o] # NoBox
W_SecondGeneration == ~\E o \in Offices : res[o].k = 2 /\ res[o].st = "pending"

\* The retries ended before the office had a box, and the failed power_off
\* told a person.
W_DunNoBox ==
  ~\E o \in Offices : dun[o].off = "fatal" /\ "poweroff_fatal" \in attn[o]
\* The payment ended a power_off that waited.
W_OffCancelled == ~\E o \in Offices : dun[o].off = "cancelled"
\* The office came back after its suspension.
W_CameBack == ~\E o \in Offices : dun[o].on = "done" /\ Running(asset[o])
\* Paid, then failed again: the office stays suspended with no resume open.
W_FailedAgain ==
  ~\E o \in Offices :
      /\ Suspended(o) /\ dun[o].on = "none"
      /\ lsub[<<o, dun[o].k>>].st = "past_due"
      /\ lsub[<<o, dun[o].k>>].ep = "open"
\* M17: the payment was applied and the power_off still waits.
W_FiredM17 ==
  ~\E o \in Offices :
      /\ dun[o].off = "pending"
      /\ lsub[<<o, dun[o].k>>].st \in HEALTHY_STATUSES

\* Each surviving mutant's changed branch is taken: without these, a
\* survivor check could hold on a mutant that never fired.
W_FiredM1 == "M1" \notin fired
W_FiredM2 == "M2" \notin fired
W_FiredM3 == "M3" \notin fired
W_FiredM6 == "M6" \notin fired
W_FiredM13 == "M13" \notin fired
\* With no refresh (M14), the stale guard refused a snapshot; with no guard
\* (M15), a stale snapshot was applied.
W_FiredM14 == "M14" \notin fired
W_FiredM15 == "M15" \notin fired
\* M4's gate opens a create again after a rejection: only M4 makes this.
W_FiredM4 == ~\E o \in Offices : op[o] = "pending" /\ intent[o] = "rejected"
=============================================================================
