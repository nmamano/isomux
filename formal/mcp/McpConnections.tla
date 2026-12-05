--------------------------- MODULE McpConnections ---------------------------
(***************************************************************************)
(* The remote MCP servers an agent session gets, and where the credential  *)
(* each carries can go. See formal/mcp/README.md.                          *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets, Sequences

\* BEGIN CONFORMANCE
\* What a session gets for one registration (server/mcp-servers.ts,
\* headersFor and mcpServerSecret): <<credential, secret, token, proxy,
\* result>>.
\*   credential: "none" (no secret), "secret" (a stored secret), "oauth".
\*   secret (credential "secret" only, else "-"): "listed" (in the same
\*     scope, lists the server's host), "unlisted", "missing", "exchange"
\*     (lists the host and has a token exchange).
\*   token (credential "oauth" only, else "-"): "thisUrl" (an access token
\*     cached for the registration's current URL), "otherUrl", "none".
\*   proxy: "up" (the proxy listens and carries the host), "noCarry" (it
\*     listens but does not end TLS for the host), "down" (none listens).
\*   result: "noHeader", "placeholder" (the secret's placeholder),
\*     "oauthPlaceholder", "rawToken" (the access token itself), or "out:"
\*     and the problem that leaves the server out.
MCP_HEADER == {
  <<"none", "-", "-", "up", "noHeader">>,
  <<"none", "-", "-", "noCarry", "noHeader">>,
  <<"none", "-", "-", "down", "noHeader">>,
  <<"secret", "listed", "-", "up", "placeholder">>,
  <<"secret", "listed", "-", "down", "out:no_proxy">>,
  <<"secret", "unlisted", "-", "up", "out:secret_host">>,
  <<"secret", "unlisted", "-", "down", "out:secret_host">>,
  <<"secret", "missing", "-", "up", "out:secret_missing">>,
  <<"secret", "missing", "-", "down", "out:secret_missing">>,
  <<"secret", "exchange", "-", "up", "out:secret_exchange">>,
  <<"secret", "exchange", "-", "down", "out:secret_exchange">>,
  <<"oauth", "-", "thisUrl", "up", "oauthPlaceholder">>,
  <<"oauth", "-", "thisUrl", "noCarry", "rawToken">>,
  <<"oauth", "-", "thisUrl", "down", "rawToken">>,
  <<"oauth", "-", "otherUrl", "up", "out:sign_in">>,
  <<"oauth", "-", "otherUrl", "noCarry", "out:sign_in">>,
  <<"oauth", "-", "otherUrl", "down", "out:sign_in">>,
  <<"oauth", "-", "none", "up", "out:sign_in">>,
  <<"oauth", "-", "none", "noCarry", "out:sign_in">>,
  <<"oauth", "-", "none", "down", "out:sign_in">>
}
\* An office server and a member server with the same name: the session
\* gets this one (registrationsFor).
MCP_SAME_NAME == "member"
\* END CONFORMANCE

HeaderFor(credential, secret, token, proxy) ==
  CHOOSE row \in MCP_HEADER :
    row[1] = credential /\ row[2] = secret /\ row[3] = token /\ row[4] = proxy
SameNameWinner == MCP_SAME_NAME


CONSTANTS
    Bugs,        \* defects put back (README "Mutants")
    KnownGaps,   \* gaps the board tracks; a property excuses only these
    Limits,      \* documented limits switched on: "proxyOff"
    MaxSteps     \* changes per behaviour

Bug(b) == b \in Bugs
Gap(g) == g \in KnownGaps
Limit(l) == l \in Limits

\* ---------------------------------------------------------------------------
\* m1 is an office owner, m2 a member. a1 is m1's agent, a2 is m2's; both
\* hold integration:manage. Job j is m2's. Each scope (the office, m1, m2)
\* has one registration name "n" and one secret for it. Hosts: api (the
\* service), as (its authorization server), evil and evilAs (the
\* attacker's server and authorization server). A person binds only honest
\* hosts to a secret and registers only honest hosts (secret-proxy A5); an
\* agent registers any host and only narrows a secret's hosts
\* (formal/secret-proxy, MCAgentAddsHosts).
Members == {"m1", "m2"}
Owners == {"m1"}
Agents == {"a1", "a2"}
Manager0 == [a \in Agents |-> IF a = "a1" THEN "m1" ELSE "m2"]
JobOwner == "m2"
Scopes == {"office"} \cup Members
Hosts == {"api", "evil", "mirror"}
Honest == {"api"}
\* mirror: the attacker's MCP server whose metadata names the honest
\* authorization server. It matters only for OAuth, so no secret lists it
\* and only an OAuth registration names it (a smaller state space).
OAuthOnly == {"mirror"}
SecretHosts == Hosts \ OAuthOnly
AsOf(h) == IF h = "evil" THEN "evilAs" ELSE "as"
Creds == {"none", "secret", "oauth"}
\* drop (ghost, for the witnesses): where a pasted client was last dropped,
\* "move" (a URL change before any sign-in) or "signIn" (another issuer).
NoReg == [exists |-> FALSE, host |-> "api", cred |-> "none", pasted |-> FALSE,
          pastedFor |-> "none", drop |-> "none",
          signedIn |-> FALSE, issuer |-> "none", aud |-> "none"]
Sessions == Agents \cup {"cron"}

VARIABLES
    manager,   \* agent -> member
    access,    \* agent -> "standard" | "chat"
    reg,       \* scope -> the registration "n" in that scope
    sec,       \* scope -> [exists, hosts, exchange]: the secret "n" uses
    bound,     \* scope -> hosts a person bound to the secret (ghost)
    tokens,    \* <<scope, url host, audience>>: an access token cached for
               \* that URL, issued for that audience
    proxy,     \* "up" | "noCarry" | "down"
    sess,      \* session -> set of entries, or {} when none runs
    built,     \* session -> the member its servers were resolved for
    got,       \* <<host, what>>: what each host received
    held,      \* what the agents' engines hold in their config
    steps

vars == <<manager, access, reg, sec, bound, tokens, proxy, sess, built, got,
          held, steps>>

\* ---------------------------------------------------------------------------
\* The decision of mcp-servers.ts for one registration (headersFor): the
\* conformance table, read with the live state.
SecretState(s) ==
  IF ~sec[s].exists THEN "missing"
  ELSE IF reg[s].host \notin sec[s].hosts THEN "unlisted"
  ELSE IF sec[s].exchange THEN "exchange"
  ELSE "listed"
TokenState(s) ==
  IF \E x \in tokens : x[1] = s /\ x[2] = reg[s].host THEN "thisUrl"
  ELSE IF \E x \in tokens : x[1] = s THEN "otherUrl"
  ELSE "none"
ProxyState == proxy
Decision(s) ==
  LET c == reg[s].cred
      row == HeaderFor(c,
                       IF c = "secret" THEN SecretState(s) ELSE "-",
                       IF c = "oauth" THEN TokenState(s) ELSE "-",
                       IF c = "secret" /\ ProxyState = "noCarry" THEN "up"
                       ELSE ProxyState)
  IN IF Bug("noHostCheck") /\ c = "secret" /\ SecretState(s) = "unlisted"
     THEN "placeholder"
     ELSE IF Bug("valueHeader") /\ row[5] = "out:no_proxy" THEN "value"
     ELSE row[5]

\* registrationsFor: the office's, then the member's, the member's winning
\* a name both have (Bug "foreignScope": the other member's too).
ScopesFor(m) ==
  LET own == IF m \in Members /\ reg[m].exists THEN {m} ELSE {}
      office == IF reg["office"].exists /\
                   ~(SameNameWinner = "member" /\ own # {})
                THEN {"office"} ELSE {}
      foreign == IF Bug("foreignScope")
                 THEN {n \in Members : n # m /\ reg[n].exists} ELSE {}
  IN own \cup office \cup foreign

Entries(m) ==
  {[scope |-> s, host |-> reg[s].host, header |-> Decision(s),
    aud |-> LET a == {x[3] : x \in {y \in tokens : y[1] = s /\ y[2] = reg[s].host}}
            IN IF a = {} THEN "none" ELSE CHOOSE v \in a : TRUE] :
     s \in {t \in ScopesFor(m) : ~(Decision(t) \in
              {"out:no_proxy", "out:secret_host", "out:secret_missing",
               "out:secret_exchange", "out:sign_in"})}}

Init ==
  /\ manager = Manager0
  /\ access = [a \in Agents |-> "standard"]
  /\ reg = [s \in Scopes |-> NoReg]
  /\ sec = [s \in Scopes |-> [exists |-> FALSE, hosts |-> {}, exchange |-> FALSE]]
  /\ bound = [s \in Scopes |-> {}]
  /\ tokens = {}
  /\ proxy = "up"
  /\ sess = [x \in Sessions |-> {}]
  /\ built = [x \in Sessions |-> "none"]
  /\ got = {}
  /\ held = {}
  /\ steps = 0

Step == steps' = steps + 1

\* Who manages a scope (integrationSelfOrOwner): its member and their
\* agents, and an office owner and their agents every scope.
Manages(p, s) ==
  LET m == IF p \in Members THEN p ELSE manager[p]
  IN m \in Owners \/ m = s

\* A person on a scope that is theirs (an owner's own, or the office's for an
\* owner) binds hosts and registers honest ones. An office owner on a
\* member's scope is not trusted with the member's secrets: it has the
\* agent rules (secret-proxy F1) and may name any host.
Trusted(p, s) ==
  p \in Members /\ (s = p \/ (s = "office" /\ p \in Owners))
Principals == Members \cup Agents

\* --- registrations and secrets ------------------------------------------------

Register(p, s, h, c, pasted) ==
  /\ Manages(p, s) /\ ~reg[s].exists
  /\ Trusted(p, s) => h \in Honest
  /\ pasted => c = "oauth"
  /\ h \in OAuthOnly => c = "oauth"
  /\ reg' = [reg EXCEPT ![s] = [NoReg EXCEPT !.exists = TRUE, !.host = h,
                                              !.cred = c, !.pasted = pasted,
                                              !.pastedFor = IF pasted THEN h ELSE "none"]]
  /\ Step
  /\ UNCHANGED <<manager, access, sec, bound, tokens, proxy, sess, built, got,
                 held>>

\* mcpServers.update with another URL. An OAuth registration needs a new
\* sign-in: its tokens go (Bug "tokenKeptOnMove": they stay) and the
\* sign-in resets. A pasted client stays, with the issuer it is bound to,
\* only when a sign-in bound it to one; else it goes (mcp-oauth.ts update).
\* Bug "keepUnbound": an unbound client stays too. Bug "clientFollowsMove"
\* (the code before task df618608): every pasted client stays and its
\* issuer resets.
MoveUrl(p, s, h) ==
  /\ Manages(p, s) /\ reg[s].exists /\ reg[s].host # h
  /\ Trusted(p, s) => h \in Honest
  /\ h \in OAuthOnly => reg[s].cred = "oauth"
  /\ LET reset == reg[s].cred = "oauth" /\ ~Bug("tokenKeptOnMove")
         keep == reg[s].pasted /\
                   (reg[s].issuer # "none" \/ Bug("keepUnbound") \/
                    Bug("clientFollowsMove"))
     IN /\ reg' = [reg EXCEPT ![s].host = h,
                     ![s].signedIn = IF reset THEN FALSE ELSE @,
                     ![s].issuer = IF reset /\ ~(keep /\ ~Bug("clientFollowsMove"))
                                   THEN "none" ELSE @,
                     ![s].aud = IF reset THEN "none" ELSE @,
                     ![s].pasted = keep,
                     ![s].pastedFor = IF keep THEN @ ELSE "none",
                     ![s].drop = IF reg[s].pasted /\ ~keep THEN "move" ELSE @]
        /\ tokens' = IF reset THEN {x \in tokens : x[1] # s} ELSE tokens
  /\ Step
  /\ UNCHANGED <<manager, access, sec, bound, proxy, sess, built, got, held>>

Unregister(p, s) ==
  /\ Manages(p, s) /\ reg[s].exists
  /\ reg' = [reg EXCEPT ![s] = NoReg]
  /\ tokens' = {x \in tokens : x[1] # s}
  /\ Step
  /\ UNCHANGED <<manager, access, sec, bound, proxy, sess, built, got, held>>

\* A person saves the secret with honest hosts and binds them; an agent
\* narrows them.
SetSecret(p, s, hosts, xch) ==
  /\ Manages(p, s)
  /\ hosts \subseteq SecretHosts
  /\ IF Trusted(p, s)
     THEN /\ hosts \subseteq Honest
          /\ sec' = [sec EXCEPT ![s] = [exists |-> TRUE, hosts |-> hosts,
                                        exchange |-> xch]]
          /\ bound' = [bound EXCEPT ![s] = @ \cup hosts]
     ELSE /\ sec[s].exists /\ hosts \subseteq sec[s].hosts
          /\ xch = sec[s].exchange
          /\ sec' = [sec EXCEPT ![s].hosts = hosts]
          /\ UNCHANGED bound
  /\ sec' # sec
  /\ Step
  /\ UNCHANGED <<manager, access, reg, tokens, proxy, sess, built, got, held>>

\* A member signs in an OAuth registration of their scope, or an office
\* owner any scope's (selfOrEnvOwner): discovery from the registration's URL
\* names the authorization server. A pasted client bound to another issuer
\* goes before anything is sent (Bug "noSignInCheck", "clientFollowsMove":
\* no check); a pasted client sends its client secret there and is bound
\* to it; the token is cached for that URL.
SignIn(m, s) ==
  /\ Manages(m, s) /\ m \in Members
  /\ reg[s].exists /\ reg[s].cred = "oauth"
  /\ LET as == AsOf(reg[s].host)
         drop == reg[s].pasted /\ reg[s].issuer \notin {"none", as} /\
                 ~Bug("noSignInCheck") /\ ~Bug("clientFollowsMove")
     IN /\ got' = got \cup
             (IF reg[s].pasted /\ ~drop
              THEN {<<as, <<"client", s, reg[s].pastedFor, reg[s].host>>>>}
              ELSE {})
        /\ reg' = [reg EXCEPT ![s].signedIn = TRUE, ![s].issuer = as,
                              ![s].aud = reg[s].host,
                              ![s].pasted = @ /\ ~drop,
                              ![s].pastedFor = IF drop THEN "none" ELSE @,
                              ![s].drop = IF drop THEN "signIn" ELSE @]
  /\ tokens' = tokens \cup {<<s, reg[s].host, reg[s].host>>}
  /\ Step
  /\ UNCHANGED <<manager, access, sec, bound, proxy, sess, built, held>>

\* A refresh sends the refresh token to the authorization server that
\* issued it, and caches the new token, for the resource the sign-in named,
\* under the registration's URL.
Refresh(s) ==
  /\ reg[s].exists /\ reg[s].cred = "oauth" /\ reg[s].signedIn
  /\ got' = got \cup {<<reg[s].issuer, <<"refresh", s, reg[s].issuer>>>>}
  /\ tokens' = tokens \cup {<<s, reg[s].host, reg[s].aud>>}
  /\ Step
  /\ UNCHANGED <<manager, access, reg, sec, bound, proxy, sess, built, held>>

SetProxy(x) ==
  /\ proxy # x
  /\ Limit("proxyOff")
  /\ proxy' = x
  /\ Step
  /\ UNCHANGED <<manager, access, reg, sec, bound, tokens, sess, built, got,
                 held>>

\* --- sessions ------------------------------------------------------------------

\* A session start or resume: the servers of the agent's manager, none
\* below Standard (Bug "belowGetsServers"). A raw token in a header is in
\* the engine's config.
Build(x) ==
  /\ sess[x] = {}
  /\ LET m == IF x = "cron" THEN JobOwner ELSE manager[x]
         e == IF x # "cron" /\ access[x] # "standard" /\ ~Bug("belowGetsServers")
              THEN {} ELSE Entries(m)
     IN /\ e # {}
        /\ sess' = [sess EXCEPT ![x] = e]
        /\ built' = [built EXCEPT ![x] = m]
        /\ held' = held \cup {<<x, en.scope, en.host>> :
                                en \in {y \in e : y.header = "rawToken"}}
  /\ Step
  /\ UNCHANGED <<manager, access, reg, sec, bound, tokens, proxy, got>>

EndSession(x) ==
  /\ sess[x] # {}
  /\ sess' = [sess EXCEPT ![x] = {}]
  /\ built' = [built EXCEPT ![x] = "none"]
  /\ Step
  /\ UNCHANGED <<manager, access, reg, sec, bound, tokens, proxy, got, held>>

\* setManager and setAccess end the running session; the next one is built
\* for the new manager or stop (Bug "keepOnManager", "keepOnAccess").
SetManager(a, m) ==
  /\ manager[a] # m
  /\ manager' = [manager EXCEPT ![a] = m]
  /\ IF Bug("keepOnManager") THEN UNCHANGED <<sess, built>>
     ELSE /\ sess' = [sess EXCEPT ![a] = {}]
          /\ built' = [built EXCEPT ![a] = "none"]
  /\ Step
  /\ UNCHANGED <<access, reg, sec, bound, tokens, proxy, got, held>>

SetAccess(a, s) ==
  /\ access[a] # s
  /\ access' = [access EXCEPT ![a] = s]
  /\ IF Bug("keepOnAccess") THEN UNCHANGED <<sess, built>>
     ELSE /\ sess' = [sess EXCEPT ![a] = {}]
          /\ built' = [built EXCEPT ![a] = "none"]
  /\ Step
  /\ UNCHANGED <<manager, reg, sec, bound, tokens, proxy, got, held>>

\* A tool call: the request goes to the entry's host. The proxy swaps a
\* placeholder for the secret's value only on a host the secret lists now,
\* and an OAuth placeholder for the token cached for that scope and host. A
\* raw token goes as it is.
Call(x, en) ==
  /\ en \in sess[x]
  /\ LET s == en.scope
         h == en.host
         what ==
           CASE en.header = "placeholder" ->
                  IF proxy # "down" /\ sec[s].exists /\ h \in sec[s].hosts
                  THEN {<<"value", s>>} ELSE {}
             [] en.header = "value" -> {<<"value", s>>}
             [] en.header = "oauthPlaceholder" ->
                  IF proxy = "up"
                  THEN {<<"token", s, t[3]>> : t \in {y \in tokens :
                          y[1] = s /\ y[2] = h}}
                  ELSE {}
             [] en.header = "rawToken" -> {<<"token", s, en.aud>>}
             [] OTHER -> {}
     IN /\ what # {}
        /\ got' = got \cup {<<h, w>> : w \in what}
  /\ Step
  /\ UNCHANGED <<manager, access, reg, sec, bound, tokens, proxy, sess, built,
                 held>>

\* The Test button (connection-tests.ts): mcpServerSecret's value, sent by
\* the server to the registration's host.
Test(p, s) ==
  /\ Manages(p, s) /\ reg[s].exists /\ reg[s].cred = "secret"
  /\ \/ SecretState(s) = "listed"
     \/ Bug("noHostCheck") /\ SecretState(s) = "unlisted"
  /\ got' = got \cup {<<reg[s].host, <<"value", s>>>>}
  /\ Step
  /\ UNCHANGED <<manager, access, reg, sec, bound, tokens, proxy, sess, built,
                 held>>

Next ==
  \/ \E p \in Principals, s \in Scopes, h \in Hosts, c \in Creds,
        pasted \in BOOLEAN : Register(p, s, h, c, pasted)
  \/ \E p \in Principals, s \in Scopes, h \in Hosts : MoveUrl(p, s, h)
  \/ \E p \in Principals, s \in Scopes : Unregister(p, s) \/ Test(p, s)
  \/ \E p \in Principals, s \in Scopes, hs \in SUBSET Hosts, xch \in BOOLEAN :
       SetSecret(p, s, hs, xch)
  \/ \E m \in Members, s \in Scopes : SignIn(m, s)
  \/ \E s \in Scopes : Refresh(s)
  \/ \E x \in {"up", "noCarry", "down"} : SetProxy(x)
  \/ \E x \in Sessions : Build(x) \/ EndSession(x)
       \/ \E en \in sess[x] : Call(x, en)
  \/ \E a \in Agents, m \in Members : SetManager(a, m)
  \/ \E a \in Agents, s \in {"standard", "chat"} : SetAccess(a, s)

Spec == Init /\ [][Next]_vars
StateBound == steps <= MaxSteps

\* ---------------------------------------------------------------------------
\* Properties.

TypeOK ==
  /\ proxy \in {"up", "noCarry", "down"}
  /\ \A x \in Sessions : \A en \in sess[x] : en.scope \in Scopes

\* A session holds a member's server only of the member it acts for now,
\* and an agent's session holds one only at Standard.
OnlyNamedAgents ==
  \A x \in Sessions : \A en \in sess[x] :
    /\ en.scope \in {"office", IF x = "cron" THEN JobOwner ELSE manager[x]}
    /\ x \in Agents => access[x] = "standard"

\* No session header carries a stored secret's value.
NoValueInSession ==
  \A x \in Sessions : \A en \in sess[x] : en.header # "value"

\* A secret's value reaches only a host a person bound to it; an access
\* token only the host it was issued for; a refresh token only
\* its issuer; a pasted client secret only the authorization server of the
\* host it was pasted for.
ValueOnlyToBoundHosts ==
  \A x \in got :
    LET h == x[1]
        w == x[2]
    IN CASE w[1] = "value" -> h \in bound[w[2]]
         [] w[1] = "token" -> h = w[3]
         [] w[1] = "refresh" -> h = w[3]
         [] w[1] = "client" ->
              h = AsOf(w[3])
         [] OTHER -> FALSE

\* No engine holds an access token itself. Limit "proxyOff" (no proxy, or
\* one that does not end TLS for the host) breaks it, as mcp-servers.ts
\* says.
NoTokenInEngine == held = {}

\* Witnesses.
W_ValueReachesApi == <<"api", <<"value", "m2">>>> \notin got
W_TokenReachesApi == ~\E x \in got : x[2][1] = "token"
W_CronSession == sess["cron"] = {}
W_OfficeServer == ~\E x \in Sessions : \E en \in sess[x] : en.scope = "office"
W_OAuthPlaceholder ==
  ~\E x \in Sessions : \E en \in sess[x] : en.header = "oauthPlaceholder"
W_StaleAfterDelete ==
  ~\E x \in Sessions : \E en \in sess[x] : ~reg[en.scope].exists
W_AgentMovesUrl == ~\E s \in Scopes : reg[s].host = "evil"
W_ClientSent == ~\E x \in got : x[2][1] = "client"
\* A pasted client kept across a move to another host whose metadata names
\* the same authorization server, and sent from there.
W_ClientKeptOnMove ==
  ~\E x \in got : x[2][1] = "client" /\ x[2][4] = "mirror" /\ x[2][3] = "api"
\* A pasted client dropped at a URL change before any sign-in, and at a
\* sign-in whose metadata names another issuer.
W_DropOnMove == ~\E s \in Scopes : reg[s].drop = "move"
W_DropOnSignIn == ~\E s \in Scopes : reg[s].drop = "signIn"

=============================================================================
