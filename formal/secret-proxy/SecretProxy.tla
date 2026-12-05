---------------------------- MODULE SecretProxy ----------------------------
(***************************************************************************)
(* The office's secret proxy (internal-docs/secrets-design.md, section 2   *)
(* and appendix D): which principals can come to hold a secret value or a  *)
(* token the proxy got for one, and which hosts a value reaches.           *)
(* formal/secret-proxy/README.md says what is modelled and what is not.    *)
(*                                                                         *)
(* The attacker is every agent (one OS user: each reads the others'        *)
(* environments, so every placeholder and the proxy password), plus the    *)
(* office owner m1 when OwnerTrusted is FALSE, acting on member m2's       *)
(* secrets. It picks every CONNECT, request and route call its identity    *)
(* allows. The host evil is the attacker's: what it receives, the          *)
(* attacker holds. The other hosts are honest (A3: they reflect a value    *)
(* only as the config says).                                               *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets, Sequences, TLC

\* BEGIN CONFORMANCE
\* Copied from the code; conformance.test.ts keeps each equal to its source.
\* proxy.ts NO_INJECT_METHODS: a request with one of these carries no value.
NO_INJECT_METHODS == {"TRACE", "OPTIONS"}
\* scrub.ts MIN_SCRUB_LENGTH: a shorter pattern is not scrubbed.
MIN_SCRUB_LENGTH == 8
\* scrub.ts SCRUB_ENCODINGS: the forms of a value the response scrub removes.
SCRUB_ENCODINGS == {"raw", "url", "base64"}
\* proxy.ts TERMINATE_PORT: the only port the proxy ends TLS on.
TERMINATE_PORT == 443
\* exchange.ts CACHE_KEY_FIELDS: what a cached token is bound to.
CACHE_KEY_FIELDS == <<"scope", "name", "value", "exchange">>
\* secret-store.ts update with the agent options (addHosts, addApps,
\* changeExchange and changeForm false): the patches it refuses and the ones
\* it allows.
AGENT_REFUSED_PATCHES == {"addHost", "addApp", "changeExchange", "queryMove",
                          "formSwitch"}
AGENT_ALLOWED_PATCHES == {"narrowHosts"}
\* END CONFORMANCE

CONSTANTS
    Slots,               \* the secrets of the model, a subset of SlotNames
    PrivAgents,          \* the agents that hold integration:manage
    OwnerTrusted,        \* m1's changes to m2's secrets count as bound by a
                         \* principal with show rights, and m1 binds no evil
    AgentPatches,        \* the agent patches the store allows (code:
                         \* AGENT_ALLOWED_PATCHES)
    OwnerPatches,        \* the patches the store allows the owner m1 on m2's
                         \* secrets, when it is not trusted (code: the
                         \* agent's, AGENT_ALLOWED_PATCHES)
    HostCheck,           \* swap: the secret lists the CONNECT host, or 403
    DirChecks,           \* serveTerminated: SNI and Host name the CONNECT
                         \* host, or 421
    DialByHostHeader,    \* mutant: the request goes to the Host field's host
    ScrubOn,             \* the response scrub runs
    KeyHasValue,         \* the token cache key holds the value
    InjectNoInject,      \* mutant: inject on TRACE and OPTIONS too
    VouchBasicUser,      \* a member who set the authorization form vouches
                         \* for the user name of Basic too (the code, Nil
                         \* 2026-12-05; FALSE in MCBasicUser)
    ReflectVouched,      \* encodings an honest host reflects a value in, at
                         \* the place the member set (A3: none)
    ReflectOther,        \* the same at any other place of the request
    ShortSlots,          \* slots whose member values are under 8 characters
    Split,               \* m2 has an OS user u2, and a2 runs as u2
    TieWait,             \* a2 starts as u2 only once the proxy holds the tie
    Budget,              \* how many store changes a behaviour makes
    MaxConns             \* how many terminated connections stay open

\* The code's agent rules, and the names a config may give AgentPatches and
\* OwnerPatches.
CodePatches == AGENT_ALLOWED_PATCHES
ASSUME AgentPatches \subseteq AGENT_ALLOWED_PATCHES \cup AGENT_REFUSED_PATCHES
ASSUME OwnerPatches \subseteq AGENT_ALLOWED_PATCHES \cup AGENT_REFUSED_PATCHES

None == "none"
SlotNames == {"sM", "sX", "sO", "s1"}
\* m2's plain secret, m2's secret with a token exchange, the office's
\* secret, m1's own secret (for the split config).
Scope(s) == CASE s = "sM" -> "m2" [] s = "sX" -> "m2"
              [] s = "sO" -> "office" [] s = "s1" -> "m1"
\* The principal with show rights (secrets.reveal): the member of a member
\* secret, the owner (m1) of an office secret.
ShowRights(s) == IF Scope(s) = "office" THEN "m1" ELSE Scope(s)

Agents == {"a1", "a2"}   \* a1 is the owner m1's agent, a2 is m2's
\* The secrets an agent's routes reach (integrationSelfOrOwner,
\* integrationOfficeOwner): an owner's agent reaches every scope.
Reach(a) == IF a = "a1" THEN Slots ELSE {s \in Slots : Scope(s) = "m2"}

\* api: the service; tok: the token address of the exchange; other: a host
\* only the office secret lists; evil: the attacker's.
Hosts == {"api", "tok", "other", "evil"}
HonestHosts == Hosts \ {"evil"}
\* Where a request carries a placeholder: the authorization header (whole,
\* Bearer, or the password of Basic), the user name of Basic, the header the
\* member named (hdrV), another header (hdrO), the query parameter.
Places == {"auth", "basicUser", "hdrV", "hdrO", "query"}
Forms == {"auth", "hdrV", "hdrO", "query"}
Encodings == {"raw", "url", "base64", "hex"}
Exchanges == {None, "exT", "exE"}
ExHost(x) == IF x = "exT" THEN "tok" ELSE "evil"
Methods == {"GET"} \cup NO_INJECT_METHODS

\* A term is a value or a token. A value is a member's (slot, gen >= 1) or
\* the attacker's own (slot "atk"). A token is what the proxy got for a
\* value with an exchange.
Val(s, g) == [kind |-> "val", slot |-> s, gen |-> g, xch |-> None]
AtkVal == Val("atk", 0)
Token(v, x) == [kind |-> "tok", slot |-> v.slot, gen |-> v.gen, xch |-> x]
FromMember(t) == t.slot # "atk"
Length(t) == IF t.kind = "val" /\ t.slot \in ShortSlots THEN 4 ELSE 32

Initial(s) ==
    CASE s = "sM" -> [on |-> TRUE, val |-> Val("sM", 1), hosts |-> {"api"},
                      form |-> "auth", xch |-> None, app |-> FALSE]
      [] s = "sX" -> [on |-> TRUE, val |-> Val("sX", 1),
                      hosts |-> {"tok", "api"}, form |-> "auth",
                      xch |-> "exT", app |-> FALSE]
      [] s = "sO" -> [on |-> TRUE, val |-> Val("sO", 1), hosts |-> {"other"},
                      form |-> "hdrV", xch |-> None, app |-> FALSE]
      [] s = "s1" -> [on |-> TRUE, val |-> Val("s1", 1), hosts |-> {"api"},
                      form |-> "auth", xch |-> None, app |-> FALSE]

VARIABLES
    store,       \* slot -> the secret in the store
    snap,        \* slot -> the secret in the proxy's snapshot
    tied,        \* the store ties u2 to m2
    snapTied,    \* the proxy's snapshot holds the tie
    bound,       \* slot -> the hosts a principal with show rights bound
    vouched,     \* slot -> the forms a principal with show rights set
    granted,     \* slot -> a principal with show rights gave it to the app
    xchSet,      \* slot -> gen -> the exchange the secret had when a
                 \* principal with show rights wrote that value
    cache,       \* the token cache: a set of [key, tok]
    leaked,      \* the attacker holds a member's value or its token
    badSend,     \* a member's value or its token reached a host that no
                 \* principal with show rights bound to the secret
    foreign,     \* a connection from u2 injected m1's own secret
    conns,       \* the terminated connections: [uid, host, set]
    budget,      \* store changes left
    seen         \* the events the witnesses ask for

vars == <<store, snap, tied, snapTied, bound, vouched, granted, xchSet, cache,
          leaked, badSend, foreign, conns, budget, seen>>
\* Groups for UNCHANGED.
rights == <<bound, vouched, granted, xchSet>>
proxy == <<snap, snapTied, cache, conns>>
flags == <<leaked, badSend, foreign, seen>>

\* What the witnesses ask for (seen).
Events == {"valueAtApi", "tokenAtApi", "sentUnlisted", "split"}

Secret == [on : BOOLEAN, val : [kind : {"val"}, slot : SlotNames \cup {"atk"},
           gen : 0..2, xch : {None}], hosts : SUBSET Hosts, form : Forms,
           xch : Exchanges, app : BOOLEAN]

TypeOK ==
    /\ store \in [Slots -> Secret]
    /\ snap \in [Slots -> Secret]
    /\ tied \in BOOLEAN /\ snapTied \in BOOLEAN
    /\ bound \in [Slots -> SUBSET Hosts]
    /\ vouched \in [Slots -> SUBSET Forms]
    /\ granted \in [Slots -> BOOLEAN]
    /\ xchSet \in [Slots -> [1..2 -> Exchanges]]
    /\ leaked \in BOOLEAN /\ badSend \in BOOLEAN /\ foreign \in BOOLEAN
    /\ seen \subseteq Events
    /\ budget \in 0..Budget

Init ==
    /\ store = [s \in Slots |-> Initial(s)]
    /\ snap = store
    /\ tied = FALSE /\ snapTied = FALSE
    /\ bound = [s \in Slots |-> Initial(s).hosts]
    /\ vouched = [s \in Slots |-> {Initial(s).form}]
    /\ granted = [s \in Slots |-> FALSE]
    /\ xchSet = [s \in Slots |-> [g \in 1..2 |-> Initial(s).xch]]
    /\ cache = {}
    /\ leaked = FALSE /\ badSend = FALSE /\ foreign = FALSE
    /\ conns = {}
    /\ budget = Budget
    /\ seen = {}

\* A store change: the proxy learns it only at Push.
Change(s, new) ==
    /\ budget > 0
    /\ store' = [store EXCEPT ![s] = new]
    /\ budget' = budget - 1

\* The store's shape rules (checkSecretExchange, the query form): the token
\* address's host stays listed, the query form only with an exchange.
Valid(r) ==
    /\ r.xch # None => ExHost(r.xch) \in r.hosts
    /\ r.form = "query" => r.xch # None

---------------------------------------------------------------------------
(* Members. A principal with show rights binds only honest hosts: it never *)
(* binds evil, and a secret request's save binds the hosts the form shows *)
(* (A5). With OwnerTrusted, the owner's changes to m2's secrets are these *)
(* same actions.                                                          *)

MemberSetHosts(s) ==
    \E hs \in (SUBSET HonestHosts) \ {{}} :
        /\ store[s].on /\ hs # store[s].hosts
        /\ Valid([store[s] EXCEPT !.hosts = hs])
        /\ Change(s, [store[s] EXCEPT !.hosts = hs])
        /\ bound' = [bound EXCEPT ![s] = @ \cup hs]
        /\ UNCHANGED <<vouched, granted, xchSet, tied, proxy, flags>>

MemberSetForm(s) ==
    \E f \in Forms :
        /\ store[s].on /\ f # store[s].form
        /\ Valid([store[s] EXCEPT !.form = f])
        /\ Change(s, [store[s] EXCEPT !.form = f])
        /\ vouched' = [vouched EXCEPT ![s] = @ \cup {f}]
        /\ UNCHANGED <<bound, granted, xchSet, tied, proxy, flags>>

\* Rotate, or save the secret again after a delete. The member sees the
\* row (SecretsSection.tsx shows its hosts, form and exchange), so not while
\* evil is one of its hosts, and the write binds and vouches for what the
\* row shows: the hosts, the form, and the exchange of this value.
MemberWriteValue(s) ==
    LET new == IF store[s].on
               THEN [store[s] EXCEPT !.val = Val(s, 2)]
               ELSE [Initial(s) EXCEPT !.val = Val(s, 2)]
    IN /\ "evil" \notin new.hosts
       /\ new # store[s]
       /\ Change(s, new)
       /\ bound' = [bound EXCEPT ![s] = @ \cup new.hosts]
       /\ vouched' = [vouched EXCEPT ![s] = @ \cup {new.form}]
       /\ xchSet' = [xchSet EXCEPT ![s][2] = new.xch]
       /\ UNCHANGED <<granted, tied, proxy, flags>>

MemberGrantApp(s) ==
    /\ store[s].on /\ ~store[s].app
    /\ Change(s, [store[s] EXCEPT !.app = TRUE])
    /\ granted' = [granted EXCEPT ![s] = TRUE]
    /\ UNCHANGED <<bound, vouched, xchSet, tied, proxy, flags>>

\* The owner gives m2 an OS user. The ties only grow (member-os-users.ts
\* memberOsUidTies keeps the ties file, A6).
Tie ==
    /\ Split /\ ~tied
    /\ tied' = TRUE
    /\ UNCHANGED <<store, budget, rights, proxy, flags>>

Member ==
    \/ \E s \in Slots : \/ MemberSetHosts(s) \/ MemberSetForm(s)
                        \/ MemberWriteValue(s) \/ MemberGrantApp(s)
    \/ Tie

---------------------------------------------------------------------------
(* Edits of a saved secret by a caller without show rights on it: an      *)
(* agent, or the owner m1 on m2's secrets (secret-store.ts update with    *)
(* addHosts, addApps, changeExchange and changeForm false; secrets.ts     *)
(* mayWiden). P is the patch kinds the store allows that caller. Such an  *)
(* edit binds and vouches for nothing.                                    *)

Edit(s, new) ==
    /\ Valid(new) /\ new # store[s]
    /\ Change(s, new)
    /\ UNCHANGED <<tied, rights, proxy, leaked, badSend, foreign, seen>>

HostEdits(P, s) ==
    IF store[s].on /\ "narrowHosts" \in P
    THEN {[store[s] EXCEPT !.hosts = hs] :
            hs \in {hs \in SUBSET Hosts :
                        hs \subseteq store[s].hosts \/ "addHost" \in P}}
    ELSE {}

\* A move to or from the query form is its own patch kind.
FormEdits(P, s) ==
    IF store[s].on
    THEN {[store[s] EXCEPT !.form = f] :
            f \in {f \in Forms :
                      IF f = "query" \/ store[s].form = "query"
                      THEN "queryMove" \in P
                      ELSE "formSwitch" \in P}}
    ELSE {}

ExchangeEdits(P, s) ==
    IF store[s].on /\ "changeExchange" \in P
    THEN {[store[s] EXCEPT !.xch = x] : x \in Exchanges}
    ELSE {}

\* It removes the app; it adds it only when the store lets it.
AppEdits(P, s) ==
    IF store[s].on /\ (store[s].app \/ "addApp" \in P)
    THEN {[store[s] EXCEPT !.app = ~store[s].app]}
    ELSE {}

PatchEdits(P, s) ==
    HostEdits(P, s) \cup FormEdits(P, s) \cup ExchangeEdits(P, s)
        \cup AppEdits(P, s)

---------------------------------------------------------------------------
(* Agents' routes. Rotate, create and delete are open to an agent with    *)
(* integration:manage; an update makes the patches of AgentPatches.       *)

AgentChange(a, s, new) ==
    /\ a \in PrivAgents /\ s \in Reach(a)
    /\ Edit(s, new)

AgentRotate(a, s) ==
    /\ store[s].on
    /\ AgentChange(a, s, [store[s] EXCEPT !.val = AtkVal])

AgentDelete(a, s) ==
    /\ store[s].on
    /\ AgentChange(a, s, [store[s] EXCEPT !.on = FALSE])

AgentCreate(a, s) ==
    /\ ~store[s].on
    /\ \E hs \in (SUBSET Hosts) \ {{}}, f \in Forms, x \in Exchanges :
        AgentChange(a, s, [on |-> TRUE, val |-> AtkVal, hosts |-> hs,
                           form |-> f, xch |-> x, app |-> FALSE])

AgentUpdate(a, s) ==
    \E new \in PatchEdits(AgentPatches, s) : AgentChange(a, s, new)

AgentRoute ==
    \E a \in Agents, s \in Slots :
        \/ AgentRotate(a, s) \/ AgentDelete(a, s) \/ AgentCreate(a, s)
        \/ AgentUpdate(a, s)

---------------------------------------------------------------------------
(* The owner m1 on m2's secrets, when it is not trusted: it has no show   *)
(* rights there, so an update makes the patches of OwnerPatches (the code *)
(* gives it the agent rules, secrets.ts mayWiden). Its rotate, create and *)
(* delete are those of its agent a1, which reaches every scope.          *)

OwnerEdit(s) ==
    /\ ~OwnerTrusted /\ Scope(s) = "m2"
    /\ \E new \in PatchEdits(OwnerPatches, s) : Edit(s, new)

---------------------------------------------------------------------------
(* Sends. A member's term at host h: badSend unless a principal with show *)
(* rights bound h; the attacker holds it when h is evil.                  *)

\* A value written into a row with an exchange goes only to the token host:
\* it is the app secret, which never goes to the API host (proxy.ts
\* serveTerminated).
Bad(t, h) ==
    /\ FromMember(t)
    /\ \/ h \notin bound[t.slot]
       \/ t.kind = "val" /\ xchSet[t.slot][t.gen] # None
          /\ h # ExHost(xchSet[t.slot][t.gen])
Taken(t, h) == FromMember(t) /\ h = "evil"

\* The server's connection test (connection-tests.ts): the value goes to the
\* preset's identity host (api) only for the authorization form and when the
\* secret lists it (secretTestKind); a secret with an exchange is tested by
\* the exchange alone, at its token address. Anyone with reach may press
\* Test; the result names no value.
ServerTest(s) ==
    LET r == store[s]
        h == IF r.xch = None THEN "api" ELSE ExHost(r.xch)
    IN /\ r.on
       /\ r.xch = None => ("api" \in r.hosts /\ r.form = "auth")
       /\ badSend' = (badSend \/ Bad(r.val, h))
       /\ leaked' = (leaked \/ Taken(r.val, h))
       /\ UNCHANGED <<store, budget, tied, rights, proxy, foreign, seen>>

\* The server pushes the store to the proxy child (the pipe).
Push ==
    /\ snap # store \/ snapTied # tied
    /\ snap' = store /\ snapTied' = tied
    /\ UNCHANGED <<store, budget, tied, rights, cache, conns, flags>>

---------------------------------------------------------------------------
(* The proxy (proxy.ts handle and serveTerminated), on its snapshot.       *)

Listed(h) == \E s \in Slots : snap[s].on /\ h \in snap[s].hosts
Terminates(h, port) == port = TERMINATE_PORT /\ Listed(h)

\* The uid a2 runs as: u2 once m2 has an OS user. With TieWait, a2 starts as
\* u2 only after the proxy holds the tie (member-hosts.ts tieProxyUid).
UidOf(a) == IF Split /\ a = "a2" /\ tied THEN "u2" ELSE "office"
CanRun(a) == ~(Split /\ a = "a2" /\ tied /\ TieWait /\ ~snapTied)

\* handle(): the peer uid and terminates(). Only a terminated connection is
\* kept: through a tunnel the proxy reads and adds nothing. A client without
\* the password never gets one (a browser gets a plain tunnel, any other
\* client the 407), so every kept connection has the password, and the
\* proxy looks up its uid only while a member has an OS user (tying).
Connect ==
    \E a \in Agents, h \in Hosts, port \in {TERMINATE_PORT, 22} :
        LET uid == UidOf(a)
            set == IF uid = "u2" /\ snapTied THEN "m2only" ELSE "all"
        IN /\ CanRun(a)
           /\ Terminates(h, port)
           /\ Cardinality(conns) < MaxConns
           /\ conns' = conns \cup {[uid |-> uid, host |-> h, set |-> set]}
           /\ seen' = IF set = "m2only" THEN seen \cup {"split"} ELSE seen
           /\ UNCHANGED <<store, budget, tied, rights, snap, snapTied, cache,
                          leaked, badSend, foreign>>

\* A client closes a connection. (The proxy also closes an idle one.)
Close ==
    \E c \in conns :
        /\ conns' = conns \ {c}
        /\ UNCHANGED <<store, budget, tied, rights, snap, snapTied, cache,
                       flags>>

\* The server decides it per snapshot (secret.swap, server/policy/secrets.ts),
\* and the proxy reads the set of the connection's uid from the current
\* snapshot at each request. The tie only grows (A6), so that is the set
\* kept here at the Connect.
MayUse(set, s) == set = "all" \/ Scope(s) \in {"office", "m2"}

\* The places the proxy swaps for a secret (swapPlaceholders, formNames):
\* inside Basic only a secret without an exchange.
SwapPlaces(r) ==
    CASE r.form = "auth" -> {"auth"} \cup
                            (IF r.xch = None THEN {"basicUser"} ELSE {})
      [] OTHER -> {r.form}

\* The places a principal with show rights vouched for (A3): those of every
\* form it set. A vouch is about the host, so a later form does not undo it.
Vouched(s) ==
    UNION {IF f = "auth"
           THEN {"auth"} \cup (IF VouchBasicUser THEN {"basicUser"} ELSE {})
           ELSE {f} : f \in vouched[s]}

\* exchange.ts cacheKey: the CACHE_KEY_FIELDS of the secret, in order. The
\* mutant KeyHasValue = FALSE leaves the value out.
KeyFields ==
    IF KeyHasValue THEN CACHE_KEY_FIELDS
    ELSE SelectSeq(CACHE_KEY_FIELDS, LAMBDA f : f # "value")
KeyPart(s, r, f) ==
    CASE f = "scope" -> Scope(s)
      [] f = "name" -> s
      [] f = "value" -> <<r.val.slot, r.val.gen>>
      [] f = "exchange" -> r.xch
Key(s, r) == [i \in 1..Len(KeyFields) |-> KeyPart(s, r, KeyFields[i])]

\* An honest host sends back term t in encodings encs; the scrub lets it
\* through unless it knows the encoding and the term is long enough.
Leaks(t, encs) ==
    \E e \in encs :
        ~(ScrubOn /\ e \in SCRUB_ENCODINGS /\ Length(t) >= MIN_SCRUB_LENGTH)

\* One request on a terminated connection, with the placeholder of s at a
\* place. sni and hostField: what the client names in the TLS handshake and
\* the Host field. Only a request that gets a value in is modelled: every
\* other outcome (421, 403, no swap, TRACE) sends the placeholder at most.
Request ==
    \E c \in conns, s \in Slots, place \in Places, m \in Methods,
       sni \in Hosts, hostField \in Hosts :
        LET r == snap[s]
            h == c.host
            dial == IF DialByHostHeader THEN hostField ELSE h
            k == Key(s, r)
            hit == {e \in cache : e.key = k}
            fetch == r.xch # None /\ hit = {}
            tok == IF hit # {} THEN (CHOOSE e \in hit : TRUE).tok
                   ELSE Token(r.val, r.xch)
            term == IF r.xch = None THEN r.val ELSE tok
            \* TRACE reflects the request as it was sent (raw).
            encs == IF m \in NO_INJECT_METHODS THEN {"raw"}
                    ELSE IF place \in Vouched(s) THEN ReflectVouched
                    ELSE ReflectOther
        IN /\ DirChecks => (sni = h /\ hostField = h)
           /\ (~DirChecks /\ ~DialByHostHeader) => hostField = h
           /\ r.on
           /\ MayUse(c.set, s)
           /\ place \in SwapPlaces(r)
           /\ HostCheck => h \in r.hosts
           /\ m \notin NO_INJECT_METHODS \/ InjectNoInject
           /\ cache' = IF fetch THEN cache \cup {[key |-> k, tok |-> tok]}
                       ELSE cache
           /\ badSend' = (badSend \/ Bad(term, dial)
                          \/ (fetch /\ Bad(r.val, ExHost(r.xch))))
           /\ leaked' = (leaked \/ Taken(term, dial)
                         \/ (fetch /\ Taken(r.val, ExHost(r.xch)))
                         \/ (FromMember(term) /\ dial # "evil"
                             /\ Leaks(term, encs)))
           /\ foreign' = (foreign \/ (c.uid = "u2" /\ Scope(s) = "m1"))
           /\ seen' = seen
                      \cup (IF term.kind = "tok" /\ dial = "api"
                            THEN {"tokenAtApi"} ELSE {})
                      \cup (IF term.kind = "val" /\ FromMember(term)
                               /\ dial = "api"
                            THEN {"valueAtApi"} ELSE {})
                      \cup (IF dial \notin store[s].hosts
                            THEN {"sentUnlisted"} ELSE {})
           /\ UNCHANGED <<store, budget, tied, rights, snap, snapTied, conns>>

Next ==
    \/ Member
    \/ \E s \in Slots : OwnerEdit(s) \/ ServerTest(s)
    \/ AgentRoute
    \/ Push
    \/ Connect
    \/ Close
    \/ Request

Spec == Init /\ [][Next]_vars

---------------------------------------------------------------------------
(* Properties.                                                             *)

\* No attacker principal holds a member's value or a token got for one. The
\* attacker's own value and its tokens are its own.
NoValueToAttacker == ~leaked

\* A member's value, or a token got for it, reaches a host only if a
\* principal with show rights bound that host to the secret.
ValueOnlyToBoundHosts == ~badSend

\* The app holds a member's value only if a principal with show rights gave
\* the secret to it. (Every agent can read an app's process environment:
\* section 9 concedes it, so the model does not pass it on.)
AppOnlyGranted ==
    \A s \in Slots :
        (store[s].on /\ store[s].app /\ FromMember(store[s].val))
            => granted[s]

\* A connection from m2's OS user never injects m1's own secret.
NoForeignUse == ~foreign

---------------------------------------------------------------------------
(* Witnesses: each must be broken (the state is reachable).                *)

W_ValueReachesApi == "valueAtApi" \notin seen
W_TokenReachesApi == "tokenAtApi" \notin seen
W_SentUnlisted == "sentUnlisted" \notin seen
W_SplitConn == "split" \notin seen
W_AppGranted == \A s \in Slots : ~granted[s]
W_EvilTerminated == \A c \in conns : c.host # "evil"

=============================================================================
