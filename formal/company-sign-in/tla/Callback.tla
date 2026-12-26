------------------------------ MODULE Callback -----------------------------
(***************************************************************************)
(* Company sign-in, the way back from the provider: callback.tla.ts in     *)
(* TLA+, with the same steps and rules under the same names. Browser v is  *)
(* Anna's, browser a is Mallory's. Mallory has an account at the same      *)
(* provider, can open any address in both browsers (a link, a hidden       *)
(* page), and knows what their own browser saw: its cookies, states and    *)
(* codes. Left out: the signature, the nonce and PKCE (the library checks  *)
(* them; a code here brings its account), and the sealing of the cookie.   *)
(* The decisions are in Rules.tla. "Ghost" marks what the office does not  *)
(* know or does not store: the steps write it down for the rules.          *)
(***************************************************************************)
EXTENDS Rules, TLC

CONSTANTS
  MAX_FLOWS,
  MAX_CODES,
  RESTARTS,
  LOGOUTS,
  SHARED,       \* the provider knows another person in Anna's browser
  CHANGES,      \* changes of the provider settings
  EXPIRE,       \* the 10 minutes of a pending sign-in pass
  LINKS,        \* sign-ins with a link of the office
  SIGNED_IN,    \* both browsers start with a session
  ONE_BROWSER,  \* nothing happens in Mallory's browser
  CONNECTED,    \* both members start with their account
  NEWCOMER,     \* the other person at Anna's browser is new
  SECOND        \* Mallory has a second company account

VARIABLES
  flows,     \* a sequence of [by, kind, member, settings, boot, at, pending];
             \* boot is the one whose key sealed the cookie, at is a ghost
  codes,     \* a sequence of [account, at, spent]
  cookie,    \* the flow whose cookie Anna's browser holds; Mallory keeps all
  sessions,  \* by browser: [id, member] or None
  provider,  \* by browser: the account that the provider knows there
  accounts,  \* by member: the account or None
  waiting,   \* for the answer to the code exchange: [browser, flow, code,
             \* session, at, outdated]; at and outdated are ghosts
  shown,     \* by browser: [account, session, settings] or None
  boot, settings, clock,
  made,      \* sessions
  count,
  last       \* Ghost: the last result; None after any other step

vars == <<flows, codes, cookie, sessions, provider, accounts, waiting, shown,
          boot, settings, clock, made, count, last>>

Browsers == {"v", "a"}
Kinds == {"sign-in", "connect", "test"}
MemberIds == {"anna", "mallory", "nora"}
ISSUER == "idp"

Members == <<[id |-> "anna", role |-> "member", nameKey |-> "anna",
              emailKey |-> None],
             [id |-> "mallory", role |-> "member", nameKey |-> "mallory",
              emailKey |-> None]>>
OfficeRules ==
  [on |-> TRUE, onlyCompany |-> FALSE, issuer |-> ISSUER, clientKey |-> "client",
   groupsKey |-> "g", allowedGroups |-> None, ownersGroup |-> None, autoMembers |-> TRUE]
Record(account) ==
  [account |-> account, issuer |-> IF account = None THEN None ELSE ISSUER,
   formerAccounts |-> {}, refused |-> FALSE, lastGoodAt |-> 0,
   exempt |-> FALSE]
WhoHolds(account) ==
  WhoIs(account, ISSUER, None, account, Members, <<>>,
        [m \in MemberIds |-> Record(accounts[m])], {})
\* The live session with this id, else None.
Live(id) ==
  CASE id = None -> None
    [] id # None /\ sessions["v"] # None /\ sessions["v"].id = id -> sessions["v"]
    [] id # None /\ sessions["a"] # None /\ sessions["a"].id = id -> sessions["a"]
    [] OTHER -> None
MemberIn(session) == IF session = None THEN None ELSE session.member
IdOf(session) == IF session = None THEN None ELSE session.id

Init ==
  /\ flows = <<>>
  /\ codes = <<>>
  /\ cookie = None
  /\ sessions = [b \in Browsers |->
       IF ~SIGNED_IN THEN None
       ELSE IF b = "v" THEN [id |-> "v0", member |-> "anna"]
       ELSE [id |-> "a0", member |-> "mallory"]]
  \* takesAnAccount: Anna used the provider in Mallory's browser, too.
  /\ provider = [b \in Browsers |->
       IF b = "v" \/ Bug("takesAnAccount") THEN "acc-anna" ELSE "acc-mallory"]
  /\ accounts = [m \in MemberIds |->
       IF ~CONNECTED \/ m = "nora" THEN None
       ELSE IF m = "anna" THEN "acc-anna" ELSE "acc-mallory"]
  /\ waiting = None
  /\ shown = [b \in Browsers |-> None]
  /\ boot = 0
  /\ settings = 0
  /\ clock = 0
  /\ made = 0
  /\ count = [logouts |-> 0, shared |-> 0, links |-> 0]
  /\ last = None

SignIn(browser, member) ==
  /\ made' = made + 1
  /\ sessions' = [sessions EXCEPT ![browser] =
                    [id |-> "n" \o ToString(made + 1), member |-> member]]

\* The wall's link is a GET: Mallory can open it in Anna's browser too. The
\* other kinds need a session and the page itself. The state is the number of
\* the flow, and the provider's hash the number of the settings.
start(browser, kind) ==
  LET session == sessions[browser] IN
  /\ Len(flows) < MAX_FLOWS
  /\ ~(ONE_BROWSER /\ browser = "a")
  /\ kind # "sign-in" => session # None
  /\ flows' = Append(flows,
       [by |-> browser, kind |-> kind, member |-> MemberIn(session),
        settings |-> settings, boot |-> boot, at |-> clock,
        pending |->
          [state |-> Len(flows) + 1, providerHash |-> settings,
           purpose |-> [kind |-> kind,
                        session |-> IF kind = "sign-in" THEN None
                                    ELSE session.id],
           expiresAt |-> clock + 1]])
  /\ cookie' = IF browser = "v" THEN Len(flows) + 1 ELSE cookie
  /\ last' = None
  /\ UNCHANGED <<codes, sessions, provider, accounts, waiting, shown, boot,
                 settings, clock, made, count>>

\* The provider signs in the person it knows in that browser. Mallory can send
\* Anna the provider's address of a flow of their own.
authorize(browser) ==
  /\ Len(codes) < MAX_CODES
  /\ flows # <<>>
  /\ ~(ONE_BROWSER /\ browser = "a")
  /\ codes' = Append(codes, [account |-> provider[browser], at |-> browser,
                             spent |-> FALSE])
  /\ last' = None
  /\ UNCHANGED <<flows, cookie, sessions, provider, accounts, waiting, shown,
                 boot, settings, clock, made, count>>

\* The callback address opens in a browser. One person makes the address, from
\* what their own browser saw; Mallory can open theirs in either browser.
callback(browser, flow, code) ==
  /\ waiting = None
  /\ flow \in DOMAIN flows
  /\ code \in DOMAIN codes
  /\ flows[flow].by = codes[code].at
  /\ ~(flows[flow].by = "v" /\ browser = "a")
  \* Mallory's client can send any cookie of their own again.
  /\ LET held == IF browser = "v" THEN cookie ELSE flow
         session == IdOf(sessions[browser])
         admitted == AdmitCallback(
           IF held # None /\ flows[held].boot = boot THEN flows[held].pending
                                                     ELSE None,
           flow, session, settings, clock)
     IN
     IF admitted # "ok" \/ codes[code].spent
     THEN UNCHANGED <<codes, waiting>>
     ELSE /\ codes' = [codes EXCEPT ![code].spent = TRUE]
          /\ waiting' = [browser |-> browser, flow |-> held, code |-> code,
                         session |-> session, at |-> clock,
                         outdated |-> flows[held].settings # settings]
  /\ cookie' = IF browser = "v" THEN None ELSE cookie
  /\ last' = None
  /\ UNCHANGED <<flows, sessions, provider, accounts, shown, boot, settings,
                 clock, made, count>>

answer ==
  /\ waiting # None
  /\ LET browser == waiting.browser
         flow == flows[waiting.flow]
         account == codes[waiting.code].account
         session == Live(waiting.session)
         who == WhoHolds(account)
         result == SettleCallback(flow.pending.purpose.kind,
                                  flow.pending.providerHash, settings,
                                  EntryOf({}, OfficeRules), who,
                                  MemberIn(session))
         \* The seat call is in People.tla; here the member is there at once.
         makes == /\ result.do = "newcomer"
                  /\ DecideNewcomer(who, OfficeRules) = "make"
         member == IF makes THEN "nora" ELSE result.member
     IN
     IF ~makes /\ result.do \notin {"sign-in", "show"}
     THEN /\ last' = None
          /\ UNCHANGED <<accounts, sessions, made, shown>>
     ELSE /\ last' = [what |-> IF makes THEN "make" ELSE result.do,
                      browser |-> browser, flow |-> waiting.flow,
                      code |-> waiting.code, member |-> member,
                      account |-> account, before |-> MemberIn(session),
                      session |-> IdOf(session), had |-> accounts[member],
                      settings |-> flow.settings, late |-> waiting.at > flow.at]
          /\ accounts' = IF makes THEN [accounts EXCEPT !["nora"] = account]
                                  ELSE accounts
          /\ IF result.do = "show"
             THEN /\ shown' = [shown EXCEPT ![browser] =
                                 [account |-> account, session |-> session.id,
                                  settings |-> settings]]
                  /\ UNCHANGED <<sessions, made>>
             ELSE SignIn(browser, member) /\ UNCHANGED shown
  /\ waiting' = None
  /\ UNCHANGED <<flows, codes, cookie, provider, boot, settings, clock, count>>

\* "Connect this account". The page names the account and the member of the
\* session. Anna reads both, and clicks only when both are their own.
connect(browser) ==
  LET seen == shown[browser]
      session == IF IdOf(sessions[browser]) = seen.session
                 THEN sessions[browser] ELSE None
      member == MemberIn(session)
      decided == DecideConnect(seen.account, ISSUER, EntryOf({}, OfficeRules),
                   seen.settings, settings, WhoHolds(seen.account), member,
                   IF session = None THEN None ELSE Record(accounts[member]))
  IN
  /\ seen # None
  /\ browser = "v" => seen.account = "acc-anna" /\ member # "mallory"
  /\ shown' = [shown EXCEPT ![browser] = None]
  /\ IF decided = "ok"
     THEN /\ last' = [what |-> "connect", browser |-> browser, flow |-> None,
                      code |-> None, member |-> member,
                      account |-> seen.account, before |-> member,
                      session |-> session.id, had |-> accounts[member],
                      settings |-> seen.settings, late |-> FALSE]
          /\ accounts' = [accounts EXCEPT ![member] = seen.account]
     ELSE last' = None /\ UNCHANGED accounts
  /\ UNCHANGED <<flows, codes, cookie, sessions, provider, waiting, boot,
                 settings, clock, made, count>>

\* A link of the office signs in too, and leaves the pending cookie. On a
\* shared computer Mallory uses their own link in Anna's browser.
useLink(browser, member) ==
  /\ count.links < LINKS
  /\ sessions[browser] = None
  /\ member # "nora"
  /\ ~(browser = "a" /\ member = "anna")
  /\ count' = [count EXCEPT !.links = @ + 1]
  /\ last' = None
  /\ SignIn(browser, member)
  /\ UNCHANGED <<flows, codes, cookie, provider, accounts, waiting, shown, boot,
                 settings, clock>>

logout(browser) ==
  /\ count.logouts < LOGOUTS
  /\ sessions[browser] # None
  /\ count' = [count EXCEPT !.logouts = @ + 1]
  /\ last' = None
  /\ sessions' = [sessions EXCEPT ![browser] = None]
  /\ UNCHANGED <<flows, codes, cookie, provider, accounts, waiting, shown, boot,
                 settings, clock, made>>

restart ==
  /\ boot < RESTARTS
  /\ boot' = boot + 1
  /\ waiting' = None
  /\ shown' = [b \in Browsers |-> None]
  /\ last' = None
  /\ UNCHANGED <<flows, codes, cookie, sessions, provider, accounts, settings,
                 clock, made, count>>

shareComputer ==
  /\ count.shared < SHARED
  /\ count' = [count EXCEPT !.shared = @ + 1]
  /\ last' = None
  /\ provider' = [provider EXCEPT !["v"] =
                    IF NEWCOMER THEN "acc-nora" ELSE "acc-mallory"]
  /\ UNCHANGED <<flows, codes, cookie, sessions, accounts, waiting, shown, boot,
                 settings, clock, made>>

secondAccount ==
  /\ SECOND
  /\ provider["a"] # "acc-nora"
  /\ last' = None
  /\ provider' = [provider EXCEPT !["a"] = "acc-nora"]
  /\ UNCHANGED <<flows, codes, cookie, sessions, accounts, waiting, shown, boot,
                 settings, clock, made, count>>

changeProvider ==
  /\ settings < CHANGES
  /\ settings' = settings + 1
  /\ last' = None
  /\ UNCHANGED <<flows, codes, cookie, sessions, provider, accounts, waiting,
                 shown, boot, clock, made, count>>

tenMinutes ==
  /\ EXPIRE
  /\ clock = 0
  /\ clock' = 1
  /\ last' = None
  /\ UNCHANGED <<flows, codes, cookie, sessions, provider, accounts, waiting,
                 shown, boot, settings, made, count>>

Next ==
  \/ \E browser \in Browsers, kind \in Kinds : start(browser, kind)
  \/ \E browser \in Browsers : authorize(browser)
  \/ \E browser \in Browsers, flow \in 1..3, code \in 1..3 :
       callback(browser, flow, code)
  \/ answer
  \/ \E browser \in Browsers : connect(browser)
  \/ \E browser \in Browsers, member \in MemberIds : useLink(browser, member)
  \/ \E browser \in Browsers : logout(browser)
  \/ restart
  \/ shareComputer
  \/ secondAccount
  \/ changeProvider
  \/ tenMinutes

Spec == Init /\ [][Next]_vars

(***************************************************************************)
(* The rules                                                               *)
(***************************************************************************)

Is(what) == last # None /\ last.what = what

\* A link or a callback from Mallory brings nothing into Anna's browser: an
\* account comes in only where its own person was at the provider. Assumed: the
\* provider's own session in Anna's browser is Anna's (README.md).
ownBrowser ==
  last # None /\ last.code # None => codes[last.code].at = last.browser
\* A sign-in opens only the member who holds the account already.
holderOnly == Is("sign-in") => last.had = last.account
\* Nobody's session gives way to another person's without a question.
noSwap == Is("sign-in") \/ Is("make") => last.before \in {None, last.member}
\* Connect and Test end in the session that started them.
sameSession ==
  last # None /\ last.flow # None =>
    LET purpose == flows[last.flow].pending.purpose IN
    purpose.kind # "sign-in" => purpose.session = last.session
\* Nothing comes from a provider that the office no longer uses.
sameSettings == last # None => last.settings = settings
noCallAfterChange == waiting # None => ~waiting.outdated
inTime == last # None => ~last.late
\* Connect never replaces an account in silence.
neverReplaced == Is("connect") => last.had \in {None, last.account}
oneHolder == accounts["anna"] # None => accounts["anna"] # accounts["mallory"]
\* Each keeps their own account, whatever the other one sends.
ownAccount ==
  accounts["anna"] # "acc-mallory" /\ accounts["mallory"] # "acc-anna"

(***************************************************************************)
(* States that must be possible (REACHED in models.ts)                    *)
(***************************************************************************)

NeverConnects == ~(Is("connect") /\ last.member = "anna")
NeverMakes == ~Is("make")
=============================================================================
