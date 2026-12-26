---------------------------- MODULE BrowserGrants ----------------------------
(***************************************************************************)
(* The tab grant protocol of the Chrome extension bridge: pairing          *)
(* credentials, connections and their generations, tab offers, tabs that   *)
(* agents open, agent clients and their commands, release, popups and the  *)
(* debugger recovery. formal/browser-grants/README.md says what is modelled *)
(* and what is left out.                                                   *)
(*                                                                         *)
(* Both sides are single-threaded JavaScript. One action is one run of a   *)
(* handler up to its next await; each action names, in a "copies:" line,   *)
(* the function it copies and says which await ends it. An await is an     *)
(* interleaving point: any other enabled action can run there.             *)
(*                                                                         *)
(* A connection instance k is one WebSocket: the server's                  *)
(* ExtensionConnection and the extension's Connection for it. Its number   *)
(* stands for its generation (a fresh UUID per connection in the code).    *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets, TLC

(* Copies of the code's constants. conformance.test.ts compares each with  *)
(* the code; a change there fails the test until the spec decides.         *)
\* BEGIN CONFORMANCE
\* Every this.enter(a, [from...], {kind: to}) in server/browser-extension-connection.ts.
GRANT_TRANSITIONS == {
    <<"creating", "offered">>,
    <<"offered", "attached">>,
    <<"attached", "offered">>,
    <<"creating", "recovering">>,
    <<"offered", "recovering">>,
    <<"attached", "recovering">>,
    <<"recovering", "offered">>,
    <<"creating", "released">>,
    <<"offered", "released">>,
    <<"attached", "released">>,
    <<"recovering", "released">>
}
\* The kinds of BrowserGrantScope (shared/browser-extension-protocol.ts).
GRANT_SCOPES == {"agent", "all", "office", "shared", "opened"}
\* OwnedTab.phase (browser-extension/offices.ts).
EXT_TAB_PHASES == {"offering", "on", "revoking"}
\* ReleaseCause (server/browser-extension-connection.ts).
RELEASE_CAUSES == {
    "agent_tabs_changed", "attach_timeout", "bad_client_message",
    "check_failed", "client_closed", "connection_closed", "expired",
    "extension_detached", "message_expired", "message_unauthorized",
    "offer_failed", "receive_error", "recovery_timeout",
    "recovery_unexpected", "revalidate_expired", "revalidate_unauthorized",
    "revoked", "too_large"
}
\* The release causes whose detach command closes a tab an agent opened.
CLOSE_CAUSES == {"revoked"}
\* BrowserAccess.agents (validBrowserAccess).
ACCESS_MODES == {"mine", "members", "office"}
\* END CONFORMANCE

GRANT_PHASES == {"creating", "offered", "attached", "recovering", "released"}
LIVE == GRANT_PHASES \ {"released"}

CONSTANTS
    Members,        \* member ids
    Agents,         \* agent ids
    Manager,        \* [Agents -> Members]
    Browsers,       \* paired browsers: one extension pairing of one office
    BrowserMember,  \* [Browsers -> Members]: whose browser it is
    Office,         \* [Browsers -> Offices]
    Chrome,         \* [Browsers -> Chromes]: the Chrome profile it runs in
    TabsOf,         \* [Chromes -> SUBSET Tabs]: the root tabs of a profile
    InitOpen,       \* the tabs open at the start; the others are free for an agent's open
    Pops,           \* tabs that a site opens from a held tab (popups)
    Ids,            \* assignment ids (fresh UUIDs in the code)
    MaxConn,        \* connection instances in a run
    MaxCred,        \* pairings per browser in a run
    MaxSeq,         \* command ids: commands in flight at once
    MaxQueue,       \* messages in flight each way on a socket
    Budget,         \* world changes and client churn in a run (see Spend)
    Features,       \* step families that are on (see Next)
    Fixes,          \* fixes of the findings that are on (README, "Findings")
    Witness,        \* the step a witness run must reach
    None            \* no tab, agent, popup or holder. A model value, not a
                    \* string: newer TLC versions refuse to compare a tuple
                    \* with a string (dbg[t] # None)

Roots == UNION {TabsOf[c] : c \in {Chrome[b] : b \in Browsers}}
Tabs == Roots \cup Pops
Conns == 1..MaxConn
Mine == [agents |-> "mine", members |-> {}, openTabs |-> FALSE]
\* A member picks other members; picking oneself changes nothing.
AllAccesses == [agents : ACCESS_MODES, members : SUBSET Members, openTabs : BOOLEAN]
Accesses(b) == {a \in [agents : ACCESS_MODES, members : SUBSET Members, openTabs : BOOLEAN] :
                   /\ BrowserMember[b] \notin a.members
                   /\ (a.agents = "members") = (a.members # {})}

VARIABLES
    \* The world, as the office's stores and Chrome hold it.
    store,      \* [Browsers -> 0..MaxCred]: the paired credential, 0 for none
    extCred,    \* [Browsers -> 0..MaxCred]: the credential the extension holds
    blocked,    \* [Browsers -> BOOLEAN]: the extension stopped until a new pairing
    reach,      \* the <<member, agent>> pairs where the member can access the agent's room
    alive,      \* the agents that exist
    extAccess,  \* [Browsers -> Accesses]: the member's setting in the popup
    open,       \* the open tabs
    dbg,        \* [Tabs -> None or <<k, id>>]: whose attach holds the tab's debugger
    detEv,      \* Chrome's onDetach events not handled yet: [tab, reason]
    \* Connections.
    nconn,      \* connection instances made so far
    connOf,     \* [Conns -> Browsers \cup {None}]
    srv,        \* [Conns -> server side]
    ext,        \* [Conns -> extension side]
    toExt,      \* [Conns -> Seq(message)]: office to extension, in order
    toSrv,      \* [Conns -> Seq(message)]: extension to office, in order
    resumable,  \* the extension's resume list (chrome.storage.session)
    cleanup,    \* the detaches that close() left running, one per tab
    used,       \* assignment ids taken so far
    conts,      \* dispatches that wait on a command and then send another
    \* Ghosts.
    bad,        \* the checks that failed, by name
    seen,       \* the witness step, once it happened
    budget,     \* the world changes and client churn left in the run
    wasOn       \* the <<k, id>> grants that turned ON (PopupCloseKeepsRoot)

vars == <<store, extCred, blocked, reach, alive, extAccess, open, dbg, nconn,
          connOf, srv, ext, toExt, toSrv, resumable, cleanup, used,
          conts, bad, seen, budget, detEv, wasOn>>

-----------------------------------------------------------------------------
(* Records.                                                                *)


\* A server grant (Assignment in the bridge). scope: "shared" (a member's
\* offer) or "opened" (a tab an agent opened, its agent in agent). actor and
\* ep: the agent of the current client and the client's number.
\* popups, parent and leaf: the popup chain as the office knows it.
\* recPop: the popup whose debugger recovers, named by its recovering event.
Grant(scope, agent) ==
    [phase |-> "creating", scope |-> scope, agent |-> agent, actor |-> None,
     ep |-> 0, tab |-> None, popups |-> {}, parent |-> [q \in Pops |-> None],
     leaf |-> None, recPop |-> None]

\* An extension tab (OwnedTab). work: an attach in flight ("pre": before
\* Chrome's attach, "attached": after it, "fail": in its catch).
\* pops: each popup's setup ("setup", then "on"); parent: its opener; leaf:
\* the page the next popup must come from (leafTabId). popWork: the one
\* popup setup in flight (main.attaching): "attach", "ready" or "fail".
\* rec and recSent: the tab whose debugger recovers, and whether the
\* recovering event went out.
ExtTab(phase, tab, opened, agent, resuming) ==
    [phase |-> phase, tab |-> tab, opened |-> opened, agent |-> agent,
     work |-> "none", n |-> 0, offer |-> TRUE, resuming |-> resuming,
     opening |-> opened /\ ~resuming, closeTab |-> FALSE,
     pops |-> [q \in Pops |-> "no"], parent |-> [q \in Pops |-> None],
     leaf |-> tab, popWork |-> None, popWorkOn |-> None, swapped |-> FALSE,
     rec |-> None, recSent |-> FALSE]

\* No grant and no tab: the same records, out of every phase.
NoGrant == [Grant("shared", None) EXCEPT !.phase = "released"]
NoTab == ExtTab(None, None, FALSE, None, FALSE)

SrvInit == [st |-> "none", cred |-> 0, access |-> Mine,
            grants |-> [i \in Ids |-> NoGrant], pend |-> {}]
ExtInit == [st |-> "none", terminal |-> FALSE, tabs |-> [i \in Ids |-> NoTab]]

-----------------------------------------------------------------------------
(* Helpers.                                                                *)

Send(ch, k, m) == [ch EXCEPT ![k] = Append(@, m)]

\* The orders of a set: the code sends one message per element in Map
\* insertion order, which the model does not track, so an action that sends
\* several takes any order (\E f \in Orders(S)). A fixed order (CHOOSE) would
\* also break the symmetry of Ids.
Orders(S) == {f \in [1..Cardinality(S) -> S] :
                \A x, y \in 1..Cardinality(S) : x # y => f[x] # f[y]}

\* Command ids in use: pending at the office, in flight either way, awaited
\* by a dispatch or by an attach. A fresh id is the least free one, so that
\* runs that differ only in the ids they used meet; 0 when none is free.
InUse ==
    (UNION {{p.n : p \in srv[k].pend}
            \cup {toExt[k][x].n : x \in {y \in 1..Len(toExt[k]) : toExt[k][y].t = "cmd"}}
            \cup {toSrv[k][x].n : x \in {y \in 1..Len(toSrv[k]) : toSrv[k][y].t = "result"}}
            \cup {ext[k].tabs[i].n : i \in Ids}
            : k \in Conns})
    \cup {c.n : c \in conts}
Fresh == IF \E n \in 1..MaxSeq : n \notin InUse
         THEN CHOOSE n \in 1..MaxSeq : n \notin InUse ELSE 0
Flag(name) == bad' = bad \cup {name}
\* seen keeps only the witness in play, so a model run carries no ghost.
Saw(name) == seen' = seen \cup ({name} \cap {Witness})
SawAll(names) == seen' = seen \cup (names \cap {Witness})
\* name, and also extra when cond holds; cond is read only in extra's run.
SawAlso(name, extra, cond) ==
    seen' = seen \cup ({name} \cap {Witness})
                 \cup (IF extra = Witness /\ cond THEN {extra} ELSE {})
SawAlso2(name, extra, cond, extra2, cond2) ==
    seen' = seen \cup ({name} \cap {Witness})
                 \cup (IF extra = Witness /\ cond THEN {extra} ELSE {})
                 \cup (IF extra2 = Witness /\ cond2 THEN {extra2} ELSE {})

LiveExt(k) == ext[k].st \in {"open", "ready"}
\* The extension's current connection of browser b (connections.get(office)).
CurrentOf(b) == {k \in 1..nconn : connOf[k] = b /\ LiveExt(k)}

\* mayUse and mayReach of server/isomux-office.ts, read live.
MayReach(m, ag) == ag \in alive /\ <<m, ag>> \in reach
MayUse(m, ag) == MayReach(m, ag) /\ Manager[ag] = m

\* The audience of a browser's access (ExtensionConnection.admits).
AdmitsBy(m, acc, ag) ==
    \/ MayUse(m, ag)
    \/ /\ acc.agents # "mine"
       /\ MayReach(m, ag)
       /\ \/ acc.agents = "office"
          \/ Manager[ag] \in acc.members

\* The server's own checks, as the bridge reads them.
OwnerValid(k) == store[connOf[k]] = srv[k].cred /\ srv[k].cred # 0
Admits(k, ag) == OwnerValid(k) /\ AdmitsBy(BrowserMember[connOf[k]], srv[k].access, ag)
\* scopeAuthorized
Authorized(k, g) ==
    /\ OwnerValid(k)
    /\ g.scope = "opened" => srv[k].access.openTabs /\ Admits(k, g.agent)
\* accessible
Accessible(k, g, ag) ==
    /\ srv[k].st = "active"
    /\ OwnerValid(k)
    /\ IF g.scope = "shared" THEN Admits(k, ag)
       ELSE g.agent = ag /\ Authorized(k, g)

\* The world's answer to "may agent ag drive grant id of connection k now":
\* the credential is still paired, the agent exists, and the member's
\* setting admits it, read as the office last received it (the one lag: a
\* setting in flight cannot be checked, since a command names no agent).
\* Read from the stores, never from the bridge's grant state.
WorldAudience(k, id, ag) ==
    LET b == connOf[k]
        g == srv[k].grants[id]
        m == BrowserMember[b]
    IN /\ store[b] = srv[k].cred
       /\ store[b] # 0
       /\ IF g.scope = "shared" THEN AdmitsBy(m, srv[k].access, ag)
          ELSE /\ g.agent = ag
               /\ srv[k].access.openTabs
               /\ AdmitsBy(m, srv[k].access, ag)

\* The tabs some extension connection holds in any phase, keeps to resume, or
\* still has to detach after its close (holder in background.ts: reserved).
Held(t) ==
    \/ \E k \in 1..nconn : LiveExt(k) /\ \E i \in Ids :
          ext[k].tabs[i].tab = t \/ (t \in Pops /\ ext[k].tabs[i].pops[t] # "no")
    \/ \E r \in resumable : r.tab = t
    \/ \E e \in cleanup : e.tab = t

\* A grant leaves its phase only along GRANT_TRANSITIONS.
Enter(g, to) ==
    IF <<g.phase, to>> \in GRANT_TRANSITIONS THEN [g EXCEPT !.phase = to] ELSE g

\* A command the office sends (request in the bridge).
Command(k, id, m, agent, ep, close) ==
    [t |-> "cmd", n |-> IF m = "detach" THEN 0 ELSE Fresh, id |-> id, m |-> m, agent |-> agent,
     ep |-> ep, close |-> close, on |-> None]
\* A CDP command on page on: the root (None) or a popup's session.
CdpCommand(k, id, agent, ep, on) ==
    [Command(k, id, "cdp", agent, ep, FALSE) EXCEPT !.on = on]

\* release: the grant ends, its pending commands go, and a live connection
\* sends the extension the detach. Returns the server record and the queue.
ReleaseSrv(k, id, cause) ==
    LET g == srv[k].grants[id]
        s1 == [srv[k] EXCEPT !.grants[id] = NoGrant,
                             !.pend = {p \in @ : p.id # id}]
    IN s1

ReleaseMsgs(k, id, cause) ==
    IF srv[k].st = "active" /\ srv[k].grants[id].phase # "released"
    THEN <<Command(k, id, "detach", None, 0, cause \in CLOSE_CAUSES)>>
    ELSE <<>>

\* The extension's detach of a tab: Chrome's detach({tabId}) hits whatever
\* attachment the extension holds there now (README, "Chrome assumptions").
\* A detach for one grant that meets another grant's attachment fails
\* NoForeignAttachment.
DetachTab(t, k, id) ==
    IF t = None \/ dbg[t] = None THEN dbg
    ELSE [dbg EXCEPT ![t] = None]
\* The tab's debugger is held by grant h (a <<k, id>> pair).
HeldBy(t, h) == dbg[t] # None /\ dbg[t] = h
Foreign(t, k, id) == t # None /\ dbg[t] # None /\ dbg[t] # <<k, id>>
\* detach(tab) of background.ts: the popups first, then the root.
TabsOfTab(tab) == ({tab.tab} \ {None}) \cup {q \in Pops : tab.pops[q] # "no"}
DetachAll(ts) == [t \in Tabs |-> IF t \in ts THEN None ELSE dbg[t]]
AnyForeign(ts, k, id) == \E t \in ts : Foreign(t, k, id)

\* close(c) of background.ts: the connection leaves connections; each ON tab
\* is kept to resume unless the close is terminal; every tab's detach runs
\* later (cleanup).
CloseExt(k, terminal) ==
    LET b == connOf[k]
        tabs == ext[k].tabs
        onTabs == {i \in Ids : tabs[i].phase = "on"}
        keep == IF terminal THEN {}
                ELSE {[b |-> b, id |-> i, tab |-> tabs[i].tab,
                       opened |-> tabs[i].opened, agent |-> tabs[i].agent]
                      : i \in onTabs}
    IN /\ ext' = [ext EXCEPT ![k] = [st |-> "closed", terminal |-> terminal,
                                    tabs |-> [i \in Ids |-> NoTab]]]
       \* A terminal close (Disconnect, refusal, pairing, unpair) clears the
       \* office's whole list (clearResumable).
       /\ resumable' = IF terminal THEN {r \in resumable : r.b # b}
                       ELSE {r \in resumable : ~(r.b = b /\ r.id \in onTabs)} \cup keep
       /\ cleanup' = cleanup \cup
            {[k |-> k, id |-> i, tab |-> tabs[i].tab,
              close |-> tabs[i].opened /\ (tabs[i].closeTab \/ tabs[i].opening)
                        /\ ~(terminal = FALSE /\ i \in onTabs)]
             : i \in {j \in Ids : tabs[j].phase # None /\ tabs[j].tab # None}}
            \cup
            {[k |-> k, id |-> i, tab |-> q, close |-> FALSE]
             : <<i, q>> \in {<<j, q>> \in Ids \X Pops : tabs[j].phase # None
                                                     /\ tabs[j].pops[q] # "no"}}

-----------------------------------------------------------------------------
(* Initial state.                                                          *)

Init ==
    /\ store = [b \in Browsers |-> 1]
    /\ extCred = [b \in Browsers |-> 1]
    /\ blocked = [b \in Browsers |-> FALSE]
    /\ reach = {<<m, ag>> \in Members \X Agents : TRUE}
    /\ alive = Agents
    /\ extAccess = [b \in Browsers |-> Mine]
    /\ open = InitOpen
    /\ dbg = [t \in Tabs |-> None]
    /\ detEv = {}
    /\ wasOn = {}
    /\ nconn = 0
    /\ connOf = [k \in Conns |-> None]
    /\ srv = [k \in Conns |-> SrvInit]
    /\ ext = [k \in Conns |-> ExtInit]
    /\ toExt = [k \in Conns |-> <<>>]
    /\ toSrv = [k \in Conns |-> <<>>]
    /\ resumable = {}
    /\ cleanup = {}
    /\ used = {}
    /\ conts = {}
    /\ bad = {}
    /\ seen = {}
    /\ budget = Budget

-----------------------------------------------------------------------------
(* The member and the world.                                               *)

\* copies: browser-extension/background.ts#uiCommand
\* The popup's pairing with a new code, redeemed by the office's hello
\* (server/browser-extension-service.ts#takeHello). It replaces the office's
\* record, setting and resume list. Ends at the hello's await. The office ends
\* the old credential's connection, which is a loss step here. A pairing with
\* no proof of the old credential, which leaves the old row paired, is not in
\* the model.
Pair(b) ==
    /\ budget > 0 /\ budget' = budget - 1
    /\ "pairing" \in Features
    /\ store[b] < MaxCred
    /\ CurrentOf(b) = {}
    /\ store' = [store EXCEPT ![b] = @ + 1]
    /\ extCred' = [extCred EXCEPT ![b] = store[b] + 1]
    /\ blocked' = [blocked EXCEPT ![b] = FALSE]
    /\ extAccess' = [extAccess EXCEPT ![b] = Mine]
    /\ resumable' = {r \in resumable : r.b # b}
    /\ Saw("pair")
    /\ UNCHANGED <<detEv, wasOn, reach, alive, open, dbg, nconn, connOf, srv, ext, toExt,
                   toSrv, cleanup, used, conts, bad>>

\* The server's side of ending a credential's connection: refused, 4003,
\* and close(); synchronous in the route.
SrvRefuse(k) ==
    [srv EXCEPT ![k] = [@ EXCEPT !.st = "closed",
                                 !.grants = [i \in Ids |-> NoGrant],
                                 !.pend = {}]]

\* copies: server/routes/handlers/browser-extension.ts#browser.revokeOne
\* Unpair one browser (also the popup's Unpair, which the office handles the
\* same way): the store drops the credential and the office refuses that
\* browser's live connection. One synchronous run.
RevokeOne(b) ==
    /\ budget > 0 /\ budget' = budget - 1
    /\ "revoke" \in Features
    /\ store[b] # 0
    /\ LET ks == {k \in 1..nconn : connOf[k] = b /\ srv[k].st = "active"}
       IN /\ store' = [store EXCEPT ![b] = 0]
          /\ srv' = [k \in Conns |-> IF k \in ks THEN SrvRefuse(k)[k] ELSE srv[k]]
          /\ toExt' = [k \in Conns |-> IF k \in ks
                                       THEN Append(toExt[k], [t |-> "refused"])
                                       ELSE toExt[k]]
    /\ Saw("revoke")
    /\ UNCHANGED <<detEv, wasOn, extCred, blocked, reach, alive, extAccess, open, dbg, nconn,
                   connOf, ext, toSrv, resumable, cleanup, used, conts, bad>>

\* copies: server/routes/handlers/browser-extension.ts#browser.revoke
\* Unpair every browser of a member (also member_removed in
\* server/browser-extension-service.ts#revalidate).
RevokeAll(m) ==
    /\ budget > 0 /\ budget' = budget - 1
    /\ "revoke" \in Features
    /\ \E b \in Browsers : BrowserMember[b] = m /\ store[b] # 0
    /\ LET bs == {b \in Browsers : BrowserMember[b] = m}
           ks == {k \in 1..nconn : connOf[k] \in bs /\ srv[k].st = "active"}
       IN /\ store' = [b \in Browsers |-> IF b \in bs THEN 0 ELSE store[b]]
          /\ srv' = [k \in Conns |-> IF k \in ks THEN SrvRefuse(k)[k] ELSE srv[k]]
          /\ toExt' = [k \in Conns |-> IF k \in ks
                                       THEN Append(toExt[k], [t |-> "refused"])
                                       ELSE toExt[k]]
    /\ Saw("revokeAll")
    /\ UNCHANGED <<detEv, wasOn, extCred, blocked, reach, alive, extAccess, open, dbg, nconn,
                   connOf, ext, toSrv, resumable, cleanup, used, conts, bad>>

\* A member gains or loses an agent's room, or an agent is deleted. The
\* bridge reads both live; revalidation comes as its own step (Revalidate).
ToggleReach(m, ag) ==
    /\ budget > 0 /\ budget' = budget - 1
    /\ "reach" \in Features
    /\ reach' = IF <<m, ag>> \in reach THEN reach \ {<<m, ag>>}
                ELSE reach \cup {<<m, ag>>}
    /\ Saw("reach")
    /\ UNCHANGED <<detEv, wasOn, store, extCred, blocked, alive, extAccess, open, dbg, nconn,
                   connOf, srv, ext, toExt, toSrv, resumable, cleanup, used, conts, bad>>

DeleteAgent(ag) ==
    /\ budget > 0 /\ budget' = budget - 1
    /\ "reach" \in Features
    /\ ag \in alive
    /\ alive' = alive \ {ag}
    /\ Saw("deleteAgent")
    /\ UNCHANGED <<detEv, wasOn, store, extCred, blocked, reach, extAccess, open, dbg, nconn,
                   connOf, srv, ext, toExt, toSrv, resumable, cleanup, used, conts, bad>>

\* copies: browser-extension/background.ts#setAccess
\* The member changes the Agents setting, in the popup or with the Apply of
\* an ask (setAccessFromOffice: only while the setting is the one the card
\* showed, so it takes a subset of these steps). The extension sends it, and ends
\* the opened tabs it no longer covers (covers: openTabs is off), in one run
\* (applyAccess); the revoke of each tab is its own run. A change with its
\* save is one or two of these steps, or none: AccessSetting.tla.
SetAccess(b, acc) ==
    /\ budget > 0 /\ budget' = budget - 1
    /\ "access" \in Features
    /\ acc \in Accesses(b)
    /\ acc # extAccess[b]
    /\ extAccess' = [extAccess EXCEPT ![b] = acc]
    /\ LET ks == {k \in CurrentOf(b) : ext[k].st = "ready"}
           \* The opened tabs the setting no longer covers: revoke(c, id, "off").
           ends(k) == {i \in Ids : ext[k].tabs[i].opened
                                   /\ ext[k].tabs[i].phase \in {"offering", "on"}
                                   /\ ~acc.openTabs}
       IN \E order \in [ks -> UNION {Orders(ends(k)) : k \in ks}] :
          /\ \A k \in ks : order[k] \in Orders(ends(k))
          /\ toSrv' = [k \in Conns |->
                         IF k \in ks
                         THEN Append(toSrv[k], [t |-> "access", acc |-> acc])
                              \o [x \in 1..Cardinality(ends(k)) |->
                                   [t |-> "event", id |-> order[k][x], ev |-> "detached"]]
                         ELSE toSrv[k]]
          /\ ext' = [k \in Conns |->
                       IF k \in ks
                       THEN [ext[k] EXCEPT !.tabs = [i \in Ids |->
                               IF i \in ends(k)
                               THEN [@[i] EXCEPT !.phase = "revoking", !.offer = FALSE]
                               ELSE @[i]]]
                       ELSE ext[k]]
    /\ resumable' = {r \in resumable : ~(r.b = b /\ r.opened /\ ~acc.openTabs)}
    /\ Saw("setAccess")
    /\ UNCHANGED <<detEv, wasOn, store, extCred, blocked, reach, alive, open, dbg, nconn,
                   connOf, srv, toExt, cleanup, used, conts, bad>>

-----------------------------------------------------------------------------
(* Connections.                                                            *)

\* copies: browser-extension/background.ts#configure
\* The extension opens a socket for its stored record, after every earlier
\* close's detaches (it awaits cleanup), and sends its hello. The office's
\* hello handling (server/browser-extension-service.ts#takeHello, then
\* BrowserExtensionBridge#connect) is synchronous: it refuses a credential
\* that is not paired; a hello for a credential that already has a live
\* connection replaces that connection.
Connect(b) ==
    /\ UNCHANGED budget
    /\ nconn < MaxConn
    /\ CurrentOf(b) = {}
    /\ ~blocked[b]
    /\ extCred[b] # 0
    /\ cleanup = {}
    /\ LET k == nconn + 1
           \* The bridge keys live connections by credential hash.
           olds == {j \in 1..nconn : connOf[j] = b /\ srv[j].st = "active"
                                     /\ srv[j].cred = extCred[b]}
           dup == olds # {}
       IN /\ nconn' = k
          /\ connOf' = [connOf EXCEPT ![k] = b]
          /\ ext' = [ext EXCEPT ![k] = [ExtInit EXCEPT !.st = "open"]]
          /\ IF extCred[b] = store[b]
             THEN \* The new connection replaces a live one of the credential.
                  /\ srv' = [j \in Conns |->
                                IF j = k THEN [SrvInit EXCEPT !.st = "active",
                                                              !.cred = extCred[b]]
                                ELSE IF j \in olds THEN SrvRefuse(j)[j]
                                ELSE srv[j]]
                  /\ toExt' = [toExt EXCEPT ![k] = <<[t |-> "ready"]>>]
             ELSE /\ srv' = [srv EXCEPT ![k] = [SrvInit EXCEPT !.st = "closed"]]
                  /\ toExt' = [toExt EXCEPT ![k] = <<[t |-> "refused"]>>]
          /\ Saw(IF dup THEN "duplicateHello" ELSE "connect")
    /\ UNCHANGED <<detEv, wasOn, store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   toSrv, resumable, cleanup, used, conts, bad>>

\* copies: browser-extension/background.ts#configure
\* ready: the extension sends its setting, then offers again each ON tab it
\* kept (resumeOffer), before any popup offer can take the tab.
ExtReady(k) ==
    /\ UNCHANGED budget
    /\ LiveExt(k)
    /\ toExt[k] # <<>>
    /\ Head(toExt[k]).t = "ready"
    /\ ext[k].st = "open"
    /\ LET b == connOf[k]
           rs == {r \in resumable : r.b = b /\ (r.opened => extAccess[b].openTabs)}
           drop == {r \in resumable : r.b = b /\ r.opened /\ ~extAccess[b].openTabs}
           offers == [r \in rs |-> [t |-> "offer", id |-> r.id,
                                    scope |-> IF r.opened THEN "opened" ELSE "shared",
                                    agent |-> r.agent, resume |-> TRUE]]
       \* Each resumed offer, in any order.
       IN \E order \in Orders(rs) :
          /\ ext' = [ext EXCEPT ![k] = [@ EXCEPT
                       !.st = "ready",
                       !.tabs = [i \in Ids |->
                         IF \E r \in rs : r.id = i
                         THEN LET r == CHOOSE r \in rs : r.id = i
                              IN ExtTab("offering", r.tab, r.opened, r.agent, TRUE)
                         ELSE @[i]]]]
          /\ toSrv' = [toSrv EXCEPT ![k] =
                         Append(@, [t |-> "access", acc |-> extAccess[b]])
                         \o [x \in 1..Cardinality(rs) |-> offers[order[x]]]]
          /\ resumable' = resumable \ drop
    /\ toExt' = [toExt EXCEPT ![k] = Tail(@)]
    /\ Saw("ready")
    /\ UNCHANGED <<detEv, wasOn, store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   nconn, connOf, srv, cleanup, used, conts, bad>>

\* copies: browser-extension/background.ts#configure
\* refused (ws.onmessage, then refuse()): a terminal close; the extension
\* stops until the member pairs again.
ExtRefused(k) ==
    /\ UNCHANGED budget
    /\ LiveExt(k)
    /\ toExt[k] # <<>>
    /\ Head(toExt[k]).t = "refused"
    /\ blocked' = [blocked EXCEPT ![connOf[k]] = TRUE]
    /\ CloseExt(k, TRUE)
    /\ toExt' = [toExt EXCEPT ![k] = <<>>]
    /\ Saw("refused")
    /\ UNCHANGED <<detEv, wasOn, store, extCred, reach, alive, extAccess, open, dbg, nconn,
                   connOf, srv, toSrv, used, conts, bad>>

\* copies: browser-extension/background.ts#close
\* A loss the member did not ask for (onerror, onclose, the 45 s watchdog, an
\* offer the office did not answer in 30 s), or the member's Disconnect
\* (terminal; clearResumable). The office may not learn of it for a while.
ExtLoss(k, terminal) ==
    /\ budget > 0 /\ budget' = budget - 1
    /\ "loss" \in Features
    /\ LiveExt(k)
    /\ CloseExt(k, terminal)
    /\ toExt' = [toExt EXCEPT ![k] = <<>>]
    /\ Saw(IF terminal THEN "disconnect" ELSE "loss")
    /\ UNCHANGED <<detEv, wasOn, store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   nconn, connOf, srv, toSrv, used, conts, bad>>

\* copies: server/browser-extension-service.ts#close
\* The office learns that the socket closed and ends the connection: every
\* grant goes (connection_closed), with no detach sent.
SrvSocketClosed(k) ==
    /\ UNCHANGED budget
    /\ srv[k].st = "active"
    /\ ext[k].st = "closed"
    /\ srv' = [srv EXCEPT ![k] = SrvRefuse(k)[k]]
    /\ toSrv' = [toSrv EXCEPT ![k] = <<>>]
    /\ conts' = {c \in conts : c.k # k}
    /\ Saw("srvClosed")
    /\ UNCHANGED <<detEv, wasOn, store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   nconn, connOf, ext, toExt, resumable, cleanup, used, bad>>

\* copies: server/browser-extension-service.ts#heartbeat
\* The office closes a connection itself (pong_overdue, a bad message): the
\* extension sees the close after the messages already sent.
SrvDrop(k) ==
    /\ budget > 0 /\ budget' = budget - 1
    /\ "loss" \in Features
    /\ srv[k].st = "active"
    /\ srv' = [srv EXCEPT ![k] = SrvRefuse(k)[k]]
    /\ conts' = {c \in conts : c.k # k}
    /\ Saw("srvDrop")
    /\ UNCHANGED <<detEv, wasOn, store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   nconn, connOf, ext, toExt, toSrv, resumable, cleanup, used, bad>>

\* copies: browser-extension/background.ts#configure
\* ws.onclose after the office closed: a close that is not terminal.
ExtOnClose(k) ==
    /\ UNCHANGED budget
    /\ LiveExt(k)
    /\ srv[k].st = "closed"
    /\ toExt[k] = <<>>
    /\ CloseExt(k, FALSE)
    /\ UNCHANGED <<detEv, wasOn, store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   nconn, connOf, srv, toExt, toSrv, used, conts, bad, seen>>

\* copies: browser-extension/background.ts#close
\* One tab's detach that close() left running: after its work (an attach in
\* flight fails at check(c) and detaches in its catch), detach() of the tab
\* by tab id; an opened tab that never opened, or that the agent closed, closes.
CleanupDetach(e) ==
    /\ UNCHANGED budget
    /\ e \in cleanup
    /\ IF Foreign(e.tab, e.k, e.id) THEN Flag("NoForeignAttachment")
       ELSE UNCHANGED bad
    /\ dbg' = DetachTab(e.tab, e.k, e.id)
    /\ open' = IF e.close THEN open \ {e.tab} ELSE open
    /\ cleanup' = cleanup \ {e}
    /\ Saw("cleanup")
    /\ UNCHANGED <<detEv, wasOn, store, extCred, blocked, reach, alive, extAccess, nconn,
                   connOf, srv, ext, toExt, toSrv, resumable, used, conts>>

-----------------------------------------------------------------------------
(* Offers and opens.                                                       *)

\* copies: browser-extension/background.ts#uiCommand
\* The member's Use this tab: a tab no office holds, a fresh assignment id,
\* and the offer. Ends at requestOffer's await.
ExtOffer(k, i, t) ==
    /\ UNCHANGED budget
    /\ ext[k].st = "ready"
    /\ i \notin used
    /\ t \in open
    /\ t \in TabsOf[Chrome[connOf[k]]]
    /\ ~Held(t)
    /\ ext' = [ext EXCEPT ![k].tabs[i] = ExtTab("offering", t, FALSE, None, FALSE)]
    /\ toSrv' = Send(toSrv, k, [t |-> "offer", id |-> i, scope |-> "shared",
                               agent |-> None, resume |-> FALSE])
    /\ used' = used \cup {i}
    /\ Saw("offer")
    /\ UNCHANGED <<detEv, wasOn, store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   nconn, connOf, srv, toExt, resumable, cleanup, conts, bad>>

\* copies: server/browser-extension-connection.ts#offer
\* An offer, or an opened tab's resume: refused when the owner changed, the
\* id is taken, or an opened tab's setting does not cover it; else a new
\* grant and the attach command (establish, ends at request's await).
SrvOffer(k) ==
    /\ UNCHANGED budget
    /\ srv[k].st = "active"
    /\ toSrv[k] # <<>>
    /\ Head(toSrv[k]).t = "offer"
    /\ LET m == Head(toSrv[k])
           g == Grant(m.scope, m.agent)
           ok == /\ OwnerValid(k)
                 /\ srv[k].grants[m.id].phase = "released"
                 /\ m.scope = "opened" => m.resume /\ Authorized(k, g)
       IN IF ok /\ Fresh # 0
          THEN /\ srv' = [srv EXCEPT ![k].grants[m.id] = g,
                                     ![k].pend = @ \cup {[n |-> Fresh, id |-> m.id,
                                        m |-> "attach", agent |-> None, ep |-> 0]}]
               /\ toExt' = Send(toExt, k, Command(k, m.id, "attach", None, 0, FALSE))
          ELSE /\ toExt' = Send(toExt, k, [t |-> "offered", id |-> m.id, ok |-> FALSE])
               /\ UNCHANGED srv
    /\ toSrv' = [toSrv EXCEPT ![k] = Tail(@)]
    /\ UNCHANGED <<detEv, wasOn, store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   nconn, connOf, ext, resumable, cleanup, used, conts, bad, seen>>

\* copies: server/browser-extension-connection.ts#openTab
\* An agent opens a tab (open action): the browser's setting lets it
\* (openVia), a new grant, and the open command. Ends at request's await.
SrvOpen(k, i, ag) ==
    /\ UNCHANGED budget
    /\ "open" \in Features
    /\ srv[k].st = "active"
    /\ i \notin used
    /\ Fresh # 0
    /\ srv[k].access.openTabs
    /\ Admits(k, ag)
    /\ srv' = [srv EXCEPT ![k].grants[i] = Grant("opened", ag),
                          ![k].pend = @ \cup {[n |-> Fresh, id |-> i,
                             m |-> "open", agent |-> None, ep |-> 0]}]
    /\ toExt' = Send(toExt, k, Command(k, i, "open", ag, 0, FALSE))
    /\ used' = used \cup {i}
    /\ Saw("open")
    /\ UNCHANGED <<detEv, wasOn, store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   nconn, connOf, ext, toSrv, resumable, cleanup, conts, bad>>

\* copies: browser-extension/background.ts#command
\* attach: the offering tab with no work starts attachSteps; otherwise the
\* attach fails (AttachError "ended"). open: openTab makes a tab in the
\* Agents window (makeAgentTab; here one free tab) and attaches it. Ends at
\* the first await of attachSteps.
ExtAttachCmd(k) ==
    /\ UNCHANGED budget
    /\ ext[k].st = "ready"
    /\ toExt[k] # <<>>
    /\ Head(toExt[k]).t = "cmd"
    /\ Head(toExt[k]).m \in {"attach", "open"}
    /\ LET m == Head(toExt[k])
           tab == ext[k].tabs[m.id]
           b == connOf[k]
           free == (TabsOf[Chrome[b]] \ open) \ {x \in Tabs : Held(x)}
       IN IF m.m = "attach"
          THEN IF tab.phase = "offering" /\ tab.work = "none" /\ tab.offer
               THEN /\ ext' = [ext EXCEPT ![k].tabs[m.id].work = "pre",
                                           ![k].tabs[m.id].n = m.n]
                    /\ UNCHANGED <<toSrv, open>>
               ELSE /\ toSrv' = Send(toSrv, k, [t |-> "result", n |-> m.n, ok |-> FALSE])
                    /\ UNCHANGED <<ext, open>>
          ELSE \* open
               IF extAccess[b].openTabs /\ tab.phase = None /\ free # {}
               THEN \E t \in free :
                      /\ open' = open \cup {t}
                      /\ ext' = [ext EXCEPT ![k].tabs[m.id] =
                                   [ExtTab("offering", t, TRUE, m.agent, FALSE)
                                    EXCEPT !.work = "pre", !.n = m.n]]
                      /\ UNCHANGED toSrv
               ELSE /\ toSrv' = Send(toSrv, k, [t |-> "result", n |-> m.n, ok |-> FALSE])
                    /\ UNCHANGED <<ext, open>>
    /\ toExt' = [toExt EXCEPT ![k] = Tail(@)]
    /\ UNCHANGED <<detEv, wasOn, store, extCred, blocked, reach, alive, extAccess, dbg, nconn,
                   connOf, srv, resumable, cleanup, used, conts, bad, seen>>

\* The open command carries the agent: the model keeps it on the command.
\* copies: browser-extension/background.ts#attachSteps
\* After chrome.tabs.get: check(c) and the offer still creating, then
\* chrome.debugger.attach, which fails on a tab the extension already
\* attached. Ends at the attach's await.
ExtAttachChrome(k, i) ==
    /\ UNCHANGED budget
    /\ ext[k].st = "ready"
    /\ ext[k].tabs[i].work = "pre"
    /\ LET t == ext[k].tabs[i].tab
           go == ext[k].tabs[i].phase = "offering" /\ t \in open /\ dbg[t] = None
       IN /\ dbg' = IF go THEN [dbg EXCEPT ![t] = <<k, i>>] ELSE dbg
          /\ ext' = [ext EXCEPT ![k].tabs[i].work = IF go THEN "attached" ELSE "fail"]
    /\ UNCHANGED <<detEv, wasOn, store, extCred, blocked, reach, alive, extAccess, open, nconn,
                   connOf, srv, toExt, toSrv, resumable, cleanup, used,
                   conts, bad, seen>>

\* copies: browser-extension/background.ts#attachSteps
\* The setup commands, then the target: answers the attach when the offer
\* is still creating and offering. Ends at the result's send.
ExtAttachDone(k, i) ==
    /\ UNCHANGED budget
    /\ ext[k].st = "ready"
    /\ ext[k].tabs[i].work = "attached"
    /\ IF ext[k].tabs[i].phase = "offering"
       THEN /\ ext' = [ext EXCEPT ![k].tabs[i].work = "none", ![k].tabs[i].n = 0]
            /\ toSrv' = Send(toSrv, k, [t |-> "result", n |-> ext[k].tabs[i].n, ok |-> TRUE])
       ELSE /\ ext' = [ext EXCEPT ![k].tabs[i].work = "fail"]
            /\ UNCHANGED toSrv
    /\ UNCHANGED <<detEv, wasOn, store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   nconn, connOf, srv, toExt, resumable, cleanup, used,
                   conts, bad, seen>>


\* copies: browser-extension/background.ts#command
\* The attach's catch: detach(owned), by tab id, then the failed result; an
\* opened tab that failed closes (openTab's catch).
ExtAttachFail(k, i) ==
    /\ UNCHANGED budget
    /\ ext[k].st = "ready"
    /\ ext[k].tabs[i].work = "fail"
    /\ LET tab == ext[k].tabs[i]
       IN /\ IF Foreign(tab.tab, k, i) THEN Flag("NoForeignAttachment")
             ELSE UNCHANGED bad
          /\ dbg' = DetachTab(tab.tab, k, i)
          /\ open' = IF tab.opened THEN open \ {tab.tab} ELSE open
          /\ ext' = [ext EXCEPT ![k].tabs[i] =
                       IF tab.phase = "revoking" THEN [tab EXCEPT !.work = "none", !.n = 0]
                       ELSE IF tab.opened THEN NoTab
                       ELSE [tab EXCEPT !.work = "none", !.n = 0]]
          /\ toSrv' = Send(toSrv, k, [t |-> "result", n |-> ext[k].tabs[i].n, ok |-> FALSE])
    /\ UNCHANGED <<detEv, wasOn, store, extCred, blocked, reach, alive, extAccess, nconn,
                   connOf, srv, toExt, resumable, cleanup, used, conts, seen>>

\* copies: server/browser-extension-connection.ts#establish
\* The attach or open answered: a grant still live and authorized becomes
\* offered and the office sends offered; a failure releases it.
SrvAttachResult(k) ==
    /\ UNCHANGED budget
    /\ srv[k].st = "active"
    /\ toSrv[k] # <<>>
    /\ Head(toSrv[k]).t = "result"
    /\ \E p \in srv[k].pend : p.n = Head(toSrv[k]).n /\ p.m \in {"attach", "open"}
    /\ LET m == Head(toSrv[k])
           p == CHOOSE p \in srv[k].pend : p.n = m.n
           g == srv[k].grants[p.id]
           ok == m.ok /\ g.phase = "creating" /\ Authorized(k, g)
       IN IF ok
          THEN /\ srv' = [srv EXCEPT ![k].grants[p.id] = [Enter(g, "offered")
                                                           EXCEPT !.tab = "set"],
                                     ![k].pend = @ \ {p}]
               /\ toExt' = Send(toExt, k, [t |-> "offered", id |-> p.id, ok |-> TRUE])
          ELSE TRUE
               /\ srv' = [srv EXCEPT ![k] = [ReleaseSrv(k, p.id, "offer_failed")
                                             EXCEPT !.pend = @ \ {p}]]
               /\ toExt' = [toExt EXCEPT ![k] =
                    @ \o ReleaseMsgs(k, p.id, "offer_failed")
                      \o <<[t |-> "offered", id |-> p.id, ok |-> FALSE]>>]
    /\ toSrv' = [toSrv EXCEPT ![k] = Tail(@)]
    /\ UNCHANGED <<detEv, wasOn, store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   nconn, connOf, ext, resumable, cleanup, used, conts, bad, seen>>

\* copies: browser-extension/background.ts#configure
\* offered: an accepted offer turns ON (a resume, an open, or the popup's
\* offer when requestOffer resolves) and goes on the resume list; a refused
\* one is revoked.
ExtOffered(k) ==
    /\ UNCHANGED budget
    /\ ext[k].st = "ready"
    /\ toExt[k] # <<>>
    /\ Head(toExt[k]).t = "offered"
    /\ LET m == Head(toExt[k])
           tab == ext[k].tabs[m.id]
           b == connOf[k]
       IN IF tab.phase = "offering" /\ tab.offer
          THEN IF m.ok
               THEN /\ ext' = [ext EXCEPT ![k].tabs[m.id] =
                                 [tab EXCEPT !.phase = "on", !.offer = FALSE,
                                             !.resuming = FALSE, !.opening = FALSE]]
                    /\ SawAll({"offered"} \cup (IF tab.resuming THEN {"resumedOn"} ELSE {}))
                    /\ wasOn' = wasOn \cup {<<k, m.id>>}
                    /\ resumable' = {r \in resumable : ~(r.b = b /\ r.id = m.id)}
                         \cup {[b |-> b, id |-> m.id, tab |-> tab.tab,
                                opened |-> tab.opened, agent |-> tab.agent]}
                    /\ UNCHANGED toSrv
               ELSE \* revoke(c, id, "offer_refused")
                    /\ ext' = [ext EXCEPT ![k].tabs[m.id] =
                                 [tab EXCEPT !.phase = "revoking", !.offer = FALSE]]
                    /\ resumable' = {r \in resumable : ~(r.b = b /\ r.id = m.id)}
                    /\ toSrv' = Send(toSrv, k, [t |-> "event", id |-> m.id, ev |-> "detached"])
                    /\ UNCHANGED <<seen, wasOn>>
          ELSE UNCHANGED <<ext, resumable, toSrv, seen, wasOn>>
    /\ toExt' = [toExt EXCEPT ![k] = Tail(@)]
    /\ UNCHANGED <<detEv, store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   nconn, connOf, srv, cleanup, used, conts, bad>>

-----------------------------------------------------------------------------
(* Agent clients.                                                          *)

NoPend(k, i) == ~\E p \in srv[k].pend : p.id = i

\* copies: server/browser-extension-connection.ts#assign
\* An agent's action attaches a client (the session's connectOverCDP): the
\* grant is offered, the agent may use it, and nothing is pending.
Assign(k, i, ag) ==
    /\ UNCHANGED budget
    /\ "drive" \in Features
    /\ srv[k].st = "active"
    /\ srv[k].grants[i].phase = "offered"
    /\ Accessible(k, srv[k].grants[i], ag)
    /\ NoPend(k, i)
    /\ srv' = [srv EXCEPT ![k].grants[i] = [Enter(@, "attached") EXCEPT
                 !.actor = ag, !.ep = @ + 1]]
    /\ Saw("assign")
    /\ UNCHANGED <<detEv, wasOn, store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   nconn, connOf, ext, toExt, toSrv, resumable, cleanup, used, conts, bad>>

\* The checks at a command's send, against the world.
SendChecks(k, i, ag) ==
    /\ IF WorldAudience(k, i, ag) THEN UNCHANGED bad ELSE Flag("DriveAuthorized")

\* copies: server/browser-extension-connection.ts#dispatch
\* A CDP command of the client: check(a), its own peer, and accessible for
\* its actor, then request(). With later: the command is the first of a
\* dispatch that awaits it and then sends another (command(): the capture
\* after Page.getLayoutMetrics, getFrameTree then closeGate, and the like).
Dispatch(k, i, later) ==
    /\ UNCHANGED budget
    /\ "drive" \in Features
    /\ srv[k].st = "active"
    /\ Fresh # 0
    /\ LET g == srv[k].grants[i]
       IN /\ g.phase = "attached"
          /\ Authorized(k, g)
          /\ Accessible(k, g, g.actor)
          /\ SendChecks(k, i, g.actor)
          /\ srv' = [srv EXCEPT ![k].pend = @ \cup {[n |-> Fresh, id |-> i,
                        m |-> "cdp", agent |-> g.actor, ep |-> g.ep]}]
          /\ toExt' = Send(toExt, k, CdpCommand(k, i, g.actor, g.ep, g.leaf))
          /\ conts' = IF later THEN conts \cup {[k |-> k, n |-> Fresh, id |-> i,
                                                 agent |-> g.actor, ep |-> g.ep, on |-> g.leaf]}
                      ELSE conts
    /\ Saw(IF later THEN "dispatchLater" ELSE "dispatch")
    /\ UNCHANGED <<detEv, wasOn, store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   nconn, connOf, ext, toSrv, resumable, cleanup, used>>

\* copies: server/browser-extension-connection.ts#command
\* The rest of a dispatch after its first command answered: it sends only
\* while the grant is live and authorized and the client that sent it is
\* still attached and its actor admitted (clientLive).
Continue(c) ==
    /\ UNCHANGED budget
    /\ c \in conts
    /\ ~\E p \in srv[c.k].pend : p.n = c.n
    /\ Fresh # 0
    /\ LET k == c.k
           g == srv[k].grants[c.id]
           live == srv[k].st = "active" /\ g.phase \in {"offered", "attached"}
                   /\ Authorized(k, g)
           client == g.phase = "attached" /\ g.ep = c.ep /\ Accessible(k, g, c.agent)
       IN IF live /\ client
          THEN /\ SendChecks(k, c.id, c.agent)
               /\ srv' = [srv EXCEPT ![k].pend = @ \cup {[n |-> Fresh, id |-> c.id,
                             m |-> "cdp", agent |-> c.agent, ep |-> c.ep]}]
               /\ toExt' = Send(toExt, k, CdpCommand(k, c.id, c.agent, c.ep, c.on))
               /\ Saw("continue")
          ELSE UNCHANGED <<srv, toExt, bad, seen>>
    /\ conts' = conts \ {c}
    /\ UNCHANGED <<detEv, wasOn, store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   nconn, connOf, ext, toSrv, resumable, cleanup, used>>

\* copies: server/browser-extension-connection.ts#assign
\* The client's retained close (the session ends, or another agent's
\* action takes the grant): attached -> offered. Pending commands stay.
ClientClose(k, i) ==
    /\ budget > 0 /\ budget' = budget - 1
    /\ "drive" \in Features
    /\ srv[k].grants[i].phase = "attached"
    /\ srv' = [srv EXCEPT ![k].grants[i] = [Enter(@, "offered") EXCEPT !.actor = None]]
    /\ Saw("clientClose")
    /\ UNCHANGED <<detEv, wasOn, store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   nconn, connOf, ext, toExt, toSrv, resumable, cleanup, used, conts, bad>>

\* copies: server/browser-extension-connection.ts#retireClient
\* The office retires the client (a fence ceiling, an unanswered page, a
\* held dialog): its pending commands are dropped and reach nobody.
Retire(k, i) ==
    /\ budget > 0 /\ budget' = budget - 1
    /\ "drive" \in Features
    /\ srv[k].grants[i].phase = "attached"
    /\ srv' = [srv EXCEPT ![k].grants[i] = [Enter(@, "offered") EXCEPT !.actor = None],
                          ![k].pend = {p \in @ : p.id # i}]
    /\ conts' = {c \in conts : ~(c.k = k /\ c.id = i)}
    /\ Saw("retire")
    /\ UNCHANGED <<detEv, wasOn, store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   nconn, connOf, ext, toExt, toSrv, resumable, cleanup, used, bad>>

\* copies: server/browser-extension-session.ts#extensionAction
\* The agent's close action: the session revokes its grant (release
\* "revoked", whose detach closes a tab the agent opened).
AgentClose(k, i, ag) ==
    /\ budget > 0 /\ budget' = budget - 1
    /\ "close" \in Features
    /\ srv[k].st = "active"
    /\ srv[k].grants[i].phase \in LIVE \ {"creating"}
    /\ Accessible(k, srv[k].grants[i], ag)
    /\ srv' = [srv EXCEPT ![k] = ReleaseSrv(k, i, "revoked")]
    /\ toExt' = [toExt EXCEPT ![k] = @ \o ReleaseMsgs(k, i, "revoked")]
    /\ conts' = {c \in conts : ~(c.k = k /\ c.id = i)}
    /\ Saw("agentClose")
    /\ UNCHANGED <<detEv, wasOn, store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   nconn, connOf, ext, toSrv, resumable, cleanup, used, bad>>

\* The bridge's checks on a given server record (its access already set).
AccessibleS(k, s, g, ag) ==
    LET m == BrowserMember[connOf[k]]
        ownerOk == store[connOf[k]] = s.cred /\ s.cred # 0
    IN /\ s.st = "active"
       /\ ownerOk
       /\ IF g.scope = "shared" THEN AdmitsBy(m, s.access, ag)
          ELSE g.agent = ag /\ s.access.openTabs /\ AdmitsBy(m, s.access, ag)
AuthorizedS(k, s, g) ==
    /\ store[connOf[k]] = s.cred /\ s.cred # 0
    /\ g.scope = "opened" =>
         s.access.openTabs /\ AdmitsBy(BrowserMember[connOf[k]], s.access, g.agent)

CutActorS(k, s) ==
    [i \in Ids |->
        LET g == s.grants[i]
        IN IF g.phase = "attached" /\ ~AccessibleS(k, s, g, g.actor)
           THEN [g EXCEPT !.phase = "offered", !.actor = None]
           ELSE g]
\* Releases the grants in rel, then cuts the actors of the rest (cutActor).
ReleaseAllWith(k, s, rel) ==
    LET s1 == [s EXCEPT !.grants = [i \in Ids |-> IF i \in rel THEN NoGrant ELSE @[i]],
                        !.pend = {p \in @ : p.id \notin rel}]
        cut == {i \in Ids : s1.grants[i].phase = "attached"
                            /\ ~AccessibleS(k, s1, s1.grants[i], s1.grants[i].actor)}
    IN [s1 EXCEPT !.grants = CutActorS(k, s1), !.pend = {p \in @ : p.id \notin cut}]
\* The grants whose client a release-and-cut retires: their waiting
\* dispatches fail with the dropped commands.
CutBy(k, s, rel) ==
    LET s1 == [s EXCEPT !.grants = [i \in Ids |-> IF i \in rel THEN NoGrant ELSE @[i]]]
    IN rel \cup {i \in Ids : s1.grants[i].phase = "attached"
                             /\ ~AccessibleS(k, s1, s1.grants[i], s1.grants[i].actor)}


\* The detach commands of the grants in rel, in the order f (\in Orders(rel)).
DetachMsgs(k, rel, cause, order) ==
    [x \in 1..Cardinality(rel) |->
          [t |-> "cmd", n |-> 0, id |-> order[x], m |-> "detach",
           agent |-> None, ep |-> 0, close |-> cause \in CLOSE_CAUSES]]

\* copies: server/browser-extension-connection.ts#setAccess
\* The access message: the opened grants it no longer authorizes end, and
\* the clients of agents it no longer admits retire.
SrvAccess(k) ==
    /\ UNCHANGED budget
    /\ srv[k].st = "active"
    /\ toSrv[k] # <<>>
    /\ Head(toSrv[k]).t = "access"
    /\ LET acc == Head(toSrv[k]).acc
           s0 == [srv[k] EXCEPT !.access = acc]
           rel == {i \in Ids : s0.grants[i].phase # "released"
                               /\ s0.grants[i].scope = "opened"
                               /\ ~(acc.openTabs /\ OwnerValid(k)
                                    /\ AdmitsBy(BrowserMember[connOf[k]], acc,
                                                s0.grants[i].agent))}
       IN /\ TRUE
          /\ srv' = [srv EXCEPT ![k] = ReleaseAllWith(k, s0, rel)]
          /\ \E order \in Orders(rel) :
               toExt' = [toExt EXCEPT ![k] = @ \o DetachMsgs(k, rel, "agent_tabs_changed", order)]
          /\ conts' = {c \in conts : ~(c.k = k /\ c.id \in CutBy(k, s0, rel))}
    /\ toSrv' = [toSrv EXCEPT ![k] = Tail(@)]
    /\ Saw("srvAccess")
    /\ UNCHANGED <<detEv, wasOn, store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   nconn, connOf, ext, resumable, cleanup, used, bad>>

\* copies: server/browser-extension-connection.ts#revalidate
\* A mutation hook or the heartbeat: grants no longer authorized end, and
\* clients whose agent lost access retire.
Revalidate(k) ==
    /\ UNCHANGED budget
    /\ srv[k].st = "active"
    /\ LET s == srv[k]
           rel == {i \in Ids : s.grants[i].phase # "released"
                               /\ ~AuthorizedS(k, s, s.grants[i])}
       IN /\ TRUE
          /\ srv' = [srv EXCEPT ![k] = ReleaseAllWith(k, s, rel)]
          /\ \E order \in Orders(rel) :
               toExt' = [toExt EXCEPT ![k] = @ \o DetachMsgs(k, rel, "revalidate_unauthorized", order)]
          /\ conts' = {c \in conts : ~(c.k = k /\ c.id \in CutBy(k, s, rel))}
          /\ srv' # srv
    /\ Saw("revalidate")
    /\ UNCHANGED <<detEv, wasOn, store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   nconn, connOf, ext, toSrv, resumable, cleanup, used, bad>>
-----------------------------------------------------------------------------
(* Commands at the extension, and their answers.                           *)

\* copies: browser-extension/background.ts#command
\* A CDP command: check(c), an ON tab with no recovery, then Chrome runs it
\* on the tab (sendCommand by tab id). The command must meet its own grant's
\* attachment, and its agent must still be in the audience when it runs,
\* up to the commands the office sent before it read a change.
ExtCdp(k) ==
    /\ UNCHANGED budget
    /\ ext[k].st = "ready"
    /\ toExt[k] # <<>>
    /\ Head(toExt[k]).t = "cmd"
    /\ Head(toExt[k]).m = "cdp"
    /\ LET m == Head(toExt[k])
           tab == ext[k].tabs[m.id]
           \* The selected page: the root, or a popup the tab holds (an unknown
           \* session is refused). No command runs while a page recovers.
           page == IF m.on = None THEN tab.tab ELSE m.on
           runs == /\ tab.phase = "on"
                   /\ tab.rec = None
                   /\ m.on # None => tab.pops[m.on] = "on"
       IN /\ IF runs /\ Foreign(page, k, m.id) THEN Flag("NoForeignAttachment")
             ELSE UNCHANGED bad
          /\ toSrv' = Send(toSrv, k, [t |-> "result", n |-> m.n,
                                      ok |-> runs /\ HeldBy(page, <<k, m.id>>)])
          /\ IF runs THEN SawAll({"cdpRuns"} \cup
                       (IF tab.opened THEN {"openedRuns"} ELSE {}) \cup
                       (IF m.agent # None /\ Manager[m.agent] # BrowserMember[connOf[k]]
                        THEN {"otherAgentRuns"} ELSE {}) \cup
                       (IF k > 1 THEN {"runsOnLaterConnection"} ELSE {}) \cup
                       (IF m.on # None THEN {"popupRuns"} ELSE {}))
             ELSE UNCHANGED seen
    /\ toExt' = [toExt EXCEPT ![k] = Tail(@)]
    /\ UNCHANGED <<detEv, wasOn, store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   nconn, connOf, srv, ext, resumable, cleanup, used, conts>>

\* copies: browser-extension/background.ts#revoke
\* revoke(c, id, cause): the tab goes to revoking at once, its offer and
\* resume entry end, and the detached event goes out; the rest is
\* ExtReleaseDone. Used by the office's detach, the member's Off and Close
\* tab, and a refused offer.
RevokeTab(k, i, tab, closeTab) ==
    LET b == connOf[k]
    IN /\ ext' = [ext EXCEPT ![k].tabs[i] =
                    [tab EXCEPT !.phase = "revoking", !.offer = FALSE,
                                !.closeTab = @ \/ closeTab]]
       /\ resumable' = {r \in resumable : ~(r.b = b /\ r.id = i)}
       /\ toSrv' = Send(toSrv, k, [t |-> "event", id |-> i, ev |-> "detached"])
Revoke(k, i, closeTab) == RevokeTab(k, i, ext[k].tabs[i], closeTab)

\* copies: browser-extension/background.ts#command
\* The office's detach: close is true only for the agent's own close.
ExtDetachCmd(k) ==
    /\ UNCHANGED budget
    /\ ext[k].st = "ready"
    /\ toExt[k] # <<>>
    /\ Head(toExt[k]).t = "cmd"
    /\ Head(toExt[k]).m = "detach"
    /\ LET m == Head(toExt[k])
           tab == ext[k].tabs[m.id]
       IN IF tab.phase \in {"offering", "on"}
          THEN Revoke(k, m.id, m.close)
          ELSE IF tab.phase = "revoking"
          THEN /\ ext' = [ext EXCEPT ![k].tabs[m.id].closeTab = @ \/ m.close]
               /\ UNCHANGED <<resumable, toSrv>>
          ELSE UNCHANGED <<ext, resumable, toSrv>>
    /\ toExt' = [toExt EXCEPT ![k] = Tail(@)]
    /\ UNCHANGED <<detEv, wasOn, store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   nconn, connOf, srv, cleanup, used, conts, bad, seen>>

\* copies: browser-extension/background.ts#uiCommand
\* The member's Off or Close tab in the popup.
MemberOff(k, i, closeTab) ==
    /\ budget > 0 /\ budget' = budget - 1
    /\ "off" \in Features
    /\ ext[k].st = "ready"
    /\ ext[k].tabs[i].phase \in {"offering", "on"}
    /\ Revoke(k, i, closeTab)
    /\ Saw("off")
    /\ UNCHANGED <<detEv, wasOn, store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   nconn, connOf, srv, toExt, cleanup, used, conts, bad>>

\* copies: browser-extension/background.ts#revoke
\* The release that revoke() runs after the tab's work: detach() by tab id,
\* endOpened (an opened tab closes when the agent or the member closed it,
\* or its open never finished), then the tab leaves c.tabs.
ExtReleaseDone(k, i) ==
    /\ UNCHANGED budget
    /\ ext[k].st = "ready"
    /\ ext[k].tabs[i].phase = "revoking"
    /\ ext[k].tabs[i].work = "none"
    \* revoke() awaits the tab's work: an attach, a popup's setup, a recovery.
    /\ ext[k].tabs[i].popWork = None
    /\ ext[k].tabs[i].rec = None
    /\ LET tab == ext[k].tabs[i]
       IN /\ IF AnyForeign(TabsOfTab(tab), k, i) THEN Flag("NoForeignAttachment")
             ELSE UNCHANGED bad
          /\ dbg' = DetachAll(TabsOfTab(tab))
          /\ open' = IF tab.opened /\ (tab.closeTab \/ tab.opening)
                     THEN open \ {tab.tab} ELSE open
    /\ ext' = [ext EXCEPT ![k].tabs[i] = NoTab]
    /\ Saw("released")
    /\ UNCHANGED <<detEv, wasOn, store, extCred, blocked, reach, alive, extAccess, nconn,
                   connOf, srv, toExt, toSrv, resumable, cleanup, used, conts>>

\* copies: server/browser-extension-connection.ts#receive
\* A command's answer: a grant no longer authorized ends; otherwise the
\* pending entry goes, which lets a waiting dispatch go on (Continue).
SrvResult(k) ==
    /\ UNCHANGED budget
    /\ srv[k].st = "active"
    /\ toSrv[k] # <<>>
    /\ Head(toSrv[k]).t = "result"
    /\ ~\E p \in srv[k].pend : p.n = Head(toSrv[k]).n /\ p.m \in {"attach", "open"}
    /\ LET m == Head(toSrv[k])
           ps == {p \in srv[k].pend : p.n = m.n}
       IN IF ps = {}
          THEN UNCHANGED <<srv, toExt, conts>>
          ELSE LET p == CHOOSE p \in ps : TRUE
                   g == srv[k].grants[p.id]
               IN IF ~Authorized(k, g)
                  THEN TRUE
                       /\ srv' = [srv EXCEPT ![k] = ReleaseSrv(k, p.id, "message_unauthorized")]
                       /\ toExt' = [toExt EXCEPT ![k] = @ \o ReleaseMsgs(k, p.id, "message_unauthorized")]
                       /\ conts' = {c \in conts : ~(c.k = k /\ c.id = p.id)}
                  ELSE /\ srv' = [srv EXCEPT ![k].pend = @ \ {p}]
                       /\ conts' = IF m.ok THEN conts
                                   ELSE {c \in conts : ~(c.k = k /\ c.n = m.n)}
                       /\ UNCHANGED <<toExt>>
    /\ toSrv' = [toSrv EXCEPT ![k] = Tail(@)]
    /\ UNCHANGED <<detEv, wasOn, store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   nconn, connOf, ext, resumable, cleanup, used, bad, seen>>

\* copies: server/browser-extension-connection.ts#receive
\* The extension's detached event: the grant ends (extension_detached).
SrvDetached(k) ==
    /\ UNCHANGED budget
    /\ srv[k].st = "active"
    /\ toSrv[k] # <<>>
    /\ Head(toSrv[k]).t = "event"
    /\ Head(toSrv[k]).ev = "detached"
    /\ LET i == Head(toSrv[k]).id
       IN IF srv[k].grants[i].phase # "released"
          THEN /\ srv' = [srv EXCEPT ![k] = ReleaseSrv(k, i, "extension_detached")]
               /\ toExt' = [toExt EXCEPT ![k] = @ \o ReleaseMsgs(k, i, "extension_detached")]
               /\ conts' = {c \in conts : ~(c.k = k /\ c.id = i)}
          ELSE UNCHANGED <<srv, toExt, conts>>
    /\ toSrv' = [toSrv EXCEPT ![k] = Tail(@)]
    /\ UNCHANGED <<detEv, wasOn, store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   nconn, connOf, ext, resumable, cleanup, used, bad, seen>>

\* A message whose connection is gone: the office ignores what reaches an
\* inactive connection, and the extension what reaches a closed one.
SrvIgnore(k) ==
    /\ UNCHANGED budget
    /\ srv[k].st # "active"
    /\ toSrv[k] # <<>>
    /\ toSrv' = [toSrv EXCEPT ![k] = Tail(@)]
    /\ UNCHANGED <<detEv, wasOn, store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   nconn, connOf, srv, ext, toExt, resumable, cleanup, used, conts, bad, seen>>

-----------------------------------------------------------------------------
(* Popups and the debugger recovery.                                       *)

\* The popups of p in an extension tab: p and the pages opened under it.
Under(tab, p) ==
    {q \in Pops : tab.pops[q] # "no" /\
        \/ q = p
        \/ tab.parent[q] = p
        \/ tab.parent[q] \in Pops /\ tab.parent[tab.parent[q]] = p}

\* retireDebugger for a popup: it and the pages opened under it leave, each
\* with a popupDetached event, deepest first; the leaf goes back to p's
\* opener. A recovery of a page that leaves ends with it; once its
\* recovering event went out, a recovered event follows the popupDetached
\* events. Returns the tab; the events come from PopupDetachedMsgs.
DropPopups(tab, p) ==
    [tab EXCEPT !.pops = [q \in Pops |-> IF q \in Under(tab, p) THEN "no" ELSE @[q]],
                !.leaf = IF tab.leaf \in Under(tab, p) THEN tab.parent[p] ELSE @,
                !.rec = IF tab.rec \in Under(tab, p) THEN None ELSE @,
                !.recSent = IF tab.rec \in Under(tab, p) THEN FALSE ELSE @]
PopupDetachedMsgs(id, tab, p) ==
    LET qs == {q \in Under(tab, p) : tab.pops[q] = "on"}
        \* Only the leaf opens the next popup, so the popups form a chain and
        \* deepest first (retireDebugger) is one order. Pops are not symmetric.
        depth(q) == IF tab.parent[q] \in Pops
                    THEN IF tab.parent[tab.parent[q]] \in Pops THEN 2 ELSE 1 ELSE 0
        order == CHOOSE f \in Orders(qs) :
                   \A x, y \in 1..Cardinality(qs) : x < y => depth(f[x]) >= depth(f[y])
    IN [x \in 1..Cardinality(qs) |-> [t |-> "event", id |-> id, ev |-> "popupDetached",
                                      pop |-> order[x]]]
       \o IF tab.rec \in Under(tab, p) /\ tab.recSent
          THEN <<[t |-> "event", id |-> id, ev |-> "recovered", pop |-> tab.rec]>>
          ELSE <<>>

\* A popup whose recovering event went out left a grant that is still on
\* at the extension, in a step other than the end of its own recovery (its
\* opener closed). It reads ext', so it comes after the step sets ext'.
RecDropped ==
    \E k \in Conns, i \in Ids :
        /\ ext[k].tabs[i].recSent
        /\ ext'[k].tabs[i].rec = None
        /\ ext'[k].tabs[i].phase = "on"

\* A popup left a grant in this step, and the grant is still on at the
\* extension. It reads ext', so it comes after the step sets ext'.
PopupGoneRootOn ==
    \E k \in Conns, i \in Ids :
        /\ ext'[k].tabs[i].phase = "on"
        /\ \E q \in Pops : ext[k].tabs[i].pops[q] # "no" /\ ext'[k].tabs[i].pops[q] = "no"

\* The tab held as root or popup by tab i of connection k.
HoldsPage(k, i, t) ==
    LET tab == ext[k].tabs[i]
    IN tab.phase # None /\ (tab.tab = t \/ (t \in Pops /\ tab.pops[t] # "no"))

\* copies: browser-extension/background.ts#navigationTarget
\* A site opens a popup from the leaf of an ON grant
\* (webNavigation.onCreatedNavigationTarget). The extension takes it when no
\* other popup is in its setup, the chain has room, and no office holds the
\* new tab; the setup's attach is the next run.
PopupOpens(k, i, p) ==
    /\ budget > 0 /\ budget' = budget - 1
    /\ "popups" \in Features
    /\ ext[k].st = "ready"
    /\ p \in Pops \ open
    /\ LET tab == ext[k].tabs[i]
       IN /\ tab.phase = "on"
          /\ tab.leaf \in open
          /\ tab.popWork = None
          /\ ~Held(p)
          /\ ext' = [ext EXCEPT ![k].tabs[i] = [tab EXCEPT !.pops[p] = "setup",
                       !.parent[p] = tab.leaf, !.popWork = "attach", !.popWorkOn = p,
                       !.swapped = FALSE]]
    /\ open' = open \cup {p}
    /\ Saw("popupOpens")
    /\ UNCHANGED <<store, extCred, blocked, reach, alive, extAccess, dbg, nconn,
                   connOf, srv, toExt, toSrv, resumable, cleanup, used, conts,
                   bad, detEv, wasOn>>

\* The ownership check of the popup's setUp (owned()).
PopupOwned(k, i) ==
    LET tab == ext[k].tabs[i]
        p == tab.popWorkOn
    IN /\ ext[k].st = "ready"
       /\ tab.phase = "on"
       /\ tab.pops[p] = "setup"
       /\ tab.leaf = tab.parent[p]

\* copies: browser-extension/background.ts#navigationTarget
\* setUp: chrome.debugger.attach to the popup, then the setup commands.
\* A popup that Chrome swapped (a PDF) while it was set up is set up again.
PopupAttach(k, i) ==
    /\ UNCHANGED budget
    /\ ext[k].tabs[i].popWork = "attach"
    /\ LET tab == ext[k].tabs[i]
           p == tab.popWorkOn
           go == PopupOwned(k, i) /\ p \in open /\ dbg[p] = None
       IN /\ dbg' = IF go THEN [dbg EXCEPT ![p] = <<k, i>>] ELSE dbg
          /\ ext' = [ext EXCEPT ![k].tabs[i].popWork = IF go THEN "ready" ELSE "fail",
                                ![k].tabs[i].swapped = FALSE]
    /\ UNCHANGED <<store, extCred, blocked, reach, alive, extAccess, open, nconn,
                   connOf, srv, toExt, toSrv, resumable, cleanup, used, conts,
                   bad, seen, detEv, wasOn>>

\* copies: browser-extension/background.ts#navigationTarget
\* The end of setUp: the target, then the popup is the leaf and the office
\* gets the popup event with its opener. A failed step after a swap of a
\* popup that is still open goes back to the attach.
PopupReady(k, i) ==
    /\ UNCHANGED budget
    /\ ext[k].tabs[i].popWork = "ready"
    /\ LET tab == ext[k].tabs[i]
           p == tab.popWorkOn
       IN IF PopupOwned(k, i) /\ HeldBy(p, <<k, i>>)
          THEN /\ ext' = [ext EXCEPT ![k].tabs[i] = [tab EXCEPT !.pops[p] = "on",
                           !.leaf = p, !.popWork = None, !.popWorkOn = None]]
               /\ toSrv' = Send(toSrv, k, [t |-> "event", id |-> i, ev |-> "popup",
                                           pop |-> p,
                                           opener |-> IF tab.parent[p] \in Pops
                                                      THEN tab.parent[p] ELSE None])
               /\ Saw("popupReady")
          ELSE /\ ext' = [ext EXCEPT ![k].tabs[i].popWork =
                            IF tab.swapped /\ p \in open /\ PopupOwned(k, i)
                            THEN "attach" ELSE "fail"]
               /\ UNCHANGED <<toSrv, seen>>
    /\ UNCHANGED <<store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   nconn, connOf, srv, toExt, resumable, cleanup, used, conts,
                   bad, detEv, wasOn>>

\* copies: browser-extension/background.ts#navigationTarget
\* The setup's catch: detach(popup) by tab id, and the popup leaves.
PopupFail(k, i) ==
    /\ UNCHANGED budget
    /\ ext[k].tabs[i].popWork = "fail"
    /\ LET tab == ext[k].tabs[i]
           p == tab.popWorkOn
       IN /\ IF Foreign(p, k, i) THEN Flag("NoForeignAttachment") ELSE UNCHANGED bad
          /\ dbg' = DetachTab(p, k, i)
          /\ ext' = [ext EXCEPT ![k].tabs[i] = [tab EXCEPT
                       !.pops[p] = IF @ = "setup" THEN "no" ELSE @,
                       !.popWork = None, !.popWorkOn = None]]
    /\ UNCHANGED <<store, extCred, blocked, reach, alive, extAccess, open, nconn,
                   connOf, srv, toExt, toSrv, resumable, cleanup, used, conts,
                   seen, detEv, wasOn>>

\* Chrome: the member closes a page, or the page's target swaps (a PDF, an
\* external protocol). Either detaches the debugger with target_closed.
PageEvent(t, closes) ==
    /\ budget > 0 /\ budget' = budget - 1
    /\ IF t \in Pops THEN (IF closes THEN "popupClose" ELSE "popupSwap") \in Features
       ELSE (IF closes THEN "rootClose" ELSE "rootSwap") \in Features
    /\ t \in open
    /\ closes \/ dbg[t] # None
    /\ open' = IF closes THEN open \ {t} ELSE open
    /\ dbg' = [dbg EXCEPT ![t] = None]
    /\ detEv' = IF dbg[t] # None THEN detEv \cup {[tab |-> t, reason |-> "target_closed"]}
                ELSE detEv
    /\ Saw(IF closes THEN "pageClosed" ELSE "pageSwapped")
    /\ UNCHANGED <<store, extCred, blocked, reach, alive, extAccess, nconn,
                   connOf, srv, ext, toExt, toSrv, resumable, cleanup, used,
                   conts, bad, wasOn>>

\* copies: browser-extension/background.ts#debuggerDetached
\* onDetach: a popup in its setup is marked swapped; a target_closed on an
\* ON grant with no recovery starts one (recoverDebugger); anything else
\* retires the page (retireDebugger): the root ends the grant, a popup leaves
\* with the pages under it.
ExtOnDetach(e) ==
    /\ UNCHANGED budget
    /\ e \in detEv
    /\ detEv' = detEv \ {e}
    /\ LET hs == {<<k, i>> \in Conns \X Ids : LiveExt(k) /\ HoldsPage(k, i, e.tab)
                                             /\ ext[k].tabs[i].phase # "revoking"}
       IN IF hs = {}
          THEN UNCHANGED <<ext, toSrv, resumable>>
          ELSE LET h == CHOOSE h \in hs : TRUE
                   k == h[1]
                   i == h[2]
                   tab == ext[k].tabs[i]
                   p == e.tab
               IN IF p \in Pops /\ tab.pops[p] = "setup"
                  THEN /\ ext' = [ext EXCEPT ![k].tabs[i].swapped = TRUE]
                       /\ UNCHANGED <<toSrv, resumable>>
                  ELSE IF e.reason = "target_closed" /\ tab.phase = "on" /\ tab.rec = None
                  THEN /\ ext' = [ext EXCEPT ![k].tabs[i].rec = p,
                                            ![k].tabs[i].recSent = FALSE]
                       /\ UNCHANGED <<toSrv, resumable>>
                  ELSE IF p = tab.tab
                  THEN Revoke(k, i, FALSE)
                  ELSE /\ ext' = [ext EXCEPT ![k].tabs[i] = DropPopups(tab, p)]
                       /\ toSrv' = [toSrv EXCEPT ![k] = @ \o PopupDetachedMsgs(i, tab, p)]
                       /\ UNCHANGED resumable
    /\ SawAlso2("onDetach", "popupGoneRootOn", PopupGoneRootOn,
                "recDropped", RecDropped)
    /\ UNCHANGED <<store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   nconn, connOf, srv, toExt, cleanup, used, conts, bad, wasOn>>

\* The end of a recovery that failed (retire() of recoverDebugger, which is
\* retireDebugger(page)): the root ends the grant; a popup leaves with the
\* pages under it and, once its recovering event went out, ends the
\* recovery at the office (DropPopups).
RecoveryFails(k, i) ==
    LET tab == ext[k].tabs[i]
        p == tab.rec
    IN IF p = tab.tab
       THEN RevokeTab(k, i, [tab EXCEPT !.rec = None, !.recSent = FALSE], FALSE)
       ELSE /\ ext' = [ext EXCEPT ![k].tabs[i] = DropPopups(tab, p)]
            /\ toSrv' = [toSrv EXCEPT ![k] = @ \o PopupDetachedMsgs(i, tab, p)]
            /\ UNCHANGED resumable

\* copies: browser-extension/background.ts#recoverDebugger
\* After chrome.tabs.get and getTargets: a page that is gone fails the
\* recovery; one that is still there gets the recovering event. Ends at the
\* attach's await.
RecCheck(k, i) ==
    /\ UNCHANGED budget
    /\ ext[k].st = "ready"
    /\ ext[k].tabs[i].rec # None
    /\ ~ext[k].tabs[i].recSent
    /\ LET tab == ext[k].tabs[i]
       IN IF tab.phase # "on"
          THEN /\ ext' = [ext EXCEPT ![k].tabs[i].rec = None]
               /\ UNCHANGED <<toSrv, resumable>>
          ELSE IF tab.rec \notin open
          THEN RecoveryFails(k, i)
          ELSE /\ ext' = [ext EXCEPT ![k].tabs[i].recSent = TRUE]
               /\ toSrv' = Send(toSrv, k, [t |-> "event", id |-> i, ev |-> "recovering",
                                           pop |-> IF tab.rec = tab.tab THEN None ELSE tab.rec])
               /\ UNCHANGED resumable
    /\ SawAlso("recCheck", "popupGoneRootOn", PopupGoneRootOn)
    /\ UNCHANGED <<store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   nconn, connOf, srv, toExt, cleanup, used, conts, bad, detEv, wasOn>>

\* copies: browser-extension/background.ts#recoverDebugger
\* The attach again, the target check and the setup commands, then
\* recovered; a page closed meanwhile fails the recovery.
RecAttach(k, i) ==
    /\ UNCHANGED budget
    /\ ext[k].st = "ready"
    /\ ext[k].tabs[i].rec # None
    /\ ext[k].tabs[i].recSent
    /\ LET tab == ext[k].tabs[i]
           p == tab.rec
       IN IF tab.phase # "on"
          THEN /\ ext' = [ext EXCEPT ![k].tabs[i].rec = None, ![k].tabs[i].recSent = FALSE]
               /\ UNCHANGED <<toSrv, resumable, dbg>>
          ELSE IF p \in open /\ dbg[p] = None
          THEN /\ dbg' = [dbg EXCEPT ![p] = <<k, i>>]
               /\ ext' = [ext EXCEPT ![k].tabs[i].rec = None, ![k].tabs[i].recSent = FALSE]
               /\ toSrv' = Send(toSrv, k, [t |-> "event", id |-> i, ev |-> "recovered",
                                           pop |-> IF p = tab.tab THEN None ELSE p])
               /\ UNCHANGED resumable
          ELSE /\ RecoveryFails(k, i)
               /\ UNCHANGED dbg
    /\ SawAlso("recAttach", "popupGoneRootOn", PopupGoneRootOn)
    /\ UNCHANGED <<store, extCred, blocked, reach, alive, extAccess, open,
                   nconn, connOf, srv, toExt, cleanup, used, conts, bad, detEv, wasOn>>

\* copies: browser-extension/background.ts#recoverDebugger
\* The recovery's BROWSER_REATTACH_MS timer fires before it ended.
RecTimer(k, i) ==
    /\ UNCHANGED budget
    /\ "timers" \in Features
    /\ ext[k].st = "ready"
    /\ ext[k].tabs[i].rec # None
    /\ ext[k].tabs[i].phase = "on"
    /\ RecoveryFails(k, i)
    /\ SawAlso("recTimer", "popupGoneRootOn", PopupGoneRootOn)
    /\ UNCHANGED <<store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   nconn, connOf, srv, toExt, cleanup, used, conts, bad, detEv, wasOn>>

\* An event of a grant at the office (receive): one the grant's owner no
\* longer authorizes ends it.
EventOf(k, ev) ==
    /\ srv[k].st = "active"
    /\ toSrv[k] # <<>>
    /\ Head(toSrv[k]).t = "event"
    /\ Head(toSrv[k]).ev = ev

\* Releases grant i of connection k as an action's whole effect on the office.
SrvReleaseStep(k, i, cause) ==
    /\ srv' = [srv EXCEPT ![k] = ReleaseSrv(k, i, cause)]
    /\ toExt' = [toExt EXCEPT ![k] = @ \o ReleaseMsgs(k, i, cause)]
    /\ conts' = {c \in conts : ~(c.k = k /\ c.id = i)}

\* copies: server/browser-extension-connection.ts#receive
\* The popup event: a popup of the leaf, not known yet, with room in the
\* chain, becomes the leaf. Any other popup event is a fault that ends the
\* grant (receive_error).
SrvPopup(k) ==
    /\ UNCHANGED budget
    /\ EventOf(k, "popup")
    /\ LET m == Head(toSrv[k])
           g == srv[k].grants[m.id]
           \* The popup bookkeeping goes on during a recovery.
           dropped == \/ g.phase = "released" \/ g.tab = None
       IN IF dropped
          THEN UNCHANGED <<srv, toExt, conts, seen>>
          ELSE IF m.opener = (IF g.leaf = None THEN None ELSE g.leaf)
                  /\ m.pop \notin g.popups /\ Authorized(k, g)
          THEN /\ srv' = [srv EXCEPT ![k].grants[m.id] = [g EXCEPT
                            !.popups = @ \cup {m.pop}, !.parent[m.pop] = m.opener,
                            !.leaf = m.pop]]
               /\ UNCHANGED <<toExt, conts, seen>>
          ELSE /\ SrvReleaseStep(k, m.id, "receive_error")
               /\ Saw("popupFault")
    /\ toSrv' = [toSrv EXCEPT ![k] = Tail(@)]
    /\ UNCHANGED <<store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   nconn, connOf, ext, resumable, cleanup, used, bad, detEv, wasOn>>

\* copies: server/browser-extension-connection.ts#receive
\* popupDetached: the popup leaves; the leaf goes back to its opener.
SrvPopupDetached(k) ==
    /\ UNCHANGED budget
    /\ EventOf(k, "popupDetached")
    /\ LET m == Head(toSrv[k])
           g == srv[k].grants[m.id]
           dropped == \/ g.phase = "released" \/ m.pop \notin g.popups
       IN IF dropped
          THEN UNCHANGED srv
          ELSE srv' = [srv EXCEPT ![k].grants[m.id] = [g EXCEPT
                         !.popups = @ \ {m.pop},
                         !.leaf = IF g.leaf = m.pop THEN g.parent[m.pop] ELSE @]]
    /\ toSrv' = [toSrv EXCEPT ![k] = Tail(@)]
    /\ UNCHANGED <<store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   nconn, connOf, ext, toExt, resumable, cleanup, used, conts,
                   bad, seen, detEv, wasOn>>

\* copies: server/browser-extension-connection.ts#receive
\* recovering: the whole grant waits for the debugger; its client and its
\* pending commands go. A second recovering ends the grant.
SrvRecovering(k) ==
    /\ UNCHANGED budget
    /\ EventOf(k, "recovering")
    /\ LET m == Head(toSrv[k])
           g == srv[k].grants[m.id]
       IN IF g.phase = "released"
          THEN UNCHANGED <<srv, toExt, conts>>
          ELSE IF g.phase = "recovering"
          THEN SrvReleaseStep(k, m.id, "recovery_unexpected")
          ELSE /\ srv' = [srv EXCEPT ![k].grants[m.id] =
                            [Enter(g, "recovering") EXCEPT !.actor = None,
                               !.recPop = m.pop],
                          ![k].pend = {p \in @ : p.id # m.id}]
               /\ conts' = {c \in conts : ~(c.k = k /\ c.id = m.id)}
               /\ UNCHANGED toExt
    /\ toSrv' = [toSrv EXCEPT ![k] = Tail(@)]
    /\ UNCHANGED <<store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   nconn, connOf, ext, resumable, cleanup, used, bad, seen,
                   detEv, wasOn>>

\* copies: server/browser-extension-connection.ts#receive
\* recovered: back to offered; out of a recovery it ends the grant.
SrvRecovered(k) ==
    /\ UNCHANGED budget
    /\ EventOf(k, "recovered")
    /\ LET m == Head(toSrv[k])
           g == srv[k].grants[m.id]
       IN IF g.phase = "released"
          THEN UNCHANGED <<srv, toExt, conts, seen>>
          ELSE IF g.phase = "recovering"
          THEN /\ srv' = [srv EXCEPT ![k].grants[m.id] = [Enter(g, "offered") EXCEPT !.recPop = None]]
               /\ Saw("recovered")
               /\ UNCHANGED <<toExt, conts>>
          ELSE /\ SrvReleaseStep(k, m.id, "recovery_unexpected")
               /\ UNCHANGED seen
    /\ toSrv' = [toSrv EXCEPT ![k] = Tail(@)]
    /\ UNCHANGED <<store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   nconn, connOf, ext, resumable, cleanup, used, bad,
                   detEv, wasOn>>

\* copies: server/browser-extension-connection.ts#establish
\* A grant's deadline passes: its expiry timer, or check() at any later
\* use, releases it (expired). Offers from the popup carry duration 0 since
\* extension 0.6.0, but the office still takes a duration, and a resume
\* list entry keeps one, so the release path stays in the model.
Expire(k, i) ==
    /\ budget > 0 /\ budget' = budget - 1
    /\ "expiry" \in Features
    /\ srv[k].st = "active"
    /\ srv[k].grants[i].phase \in LIVE \ {"creating"}
    /\ SrvReleaseStep(k, i, "expired")
    /\ Saw("expired")
    /\ UNCHANGED <<store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   nconn, connOf, ext, toSrv, resumable, cleanup, used, bad,
                   detEv, wasOn>>

\* copies: server/browser-extension-connection.ts#receive
\* A resumed offer whose deadline passed while the office was away:
\* resumeOf refuses it, and the office answers offered with an error.
SrvOfferExpired(k) ==
    /\ UNCHANGED budget
    /\ "expiry" \in Features
    /\ srv[k].st = "active"
    /\ toSrv[k] # <<>>
    /\ Head(toSrv[k]).t = "offer"
    /\ Head(toSrv[k]).resume
    /\ Head(toSrv[k]).scope = "shared"
    /\ toExt' = Send(toExt, k, [t |-> "offered", id |-> Head(toSrv[k]).id, ok |-> FALSE])
    /\ toSrv' = [toSrv EXCEPT ![k] = Tail(@)]
    /\ Saw("resumeExpired")
    /\ UNCHANGED <<store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   nconn, connOf, srv, ext, resumable, cleanup, used, conts, bad,
                   detEv, wasOn>>

\* copies: server/browser-extension-connection.ts#receive
\* The office's BROWSER_REATTACH_MS timer of a recovery ends the grant
\* (recovery_timeout). The office leaves a popup's recovery to the
\* extension's own timer, which always ends it with recovered: the office's
\* bound for a popup (2 * BROWSER_REATTACH_MS) outlasts that timer.
SrvRecTimeout(k, i) ==
    /\ UNCHANGED budget
    /\ "timers" \in Features
    /\ srv[k].st = "active"
    /\ srv[k].grants[i].phase = "recovering"
    /\ srv[k].grants[i].recPop = None
    /\ SrvReleaseStep(k, i, "recovery_timeout")
    /\ Saw("srvRecTimeout")
    /\ UNCHANGED <<store, extCred, blocked, reach, alive, extAccess, open, dbg,
                   nconn, connOf, ext, toSrv, resumable, cleanup, used, bad,
                   detEv, wasOn>>

-----------------------------------------------------------------------------
(* Properties.                                                             *)

\* 1. An agent drives only a tab whose audience lets it in, by the world.
DriveAuthorized == "DriveAuthorized" \notin bad
\* 2 and 3. No extension code of one grant meets another grant's debugger
\* attachment: a command, a detach or a late cleanup of an earlier
\* connection. Commands the office sent before it released a grant, and
\* that the extension runs before it reads the release, are allowed (FIFO):
\* the extension runs a command only while the tab is ON.
NoForeignAttachment == "NoForeignAttachment" \notin bad
\* 2. The office sends no command for a grant it released: every command
\* in flight to the extension names a grant that was live when sent; at the
\* extension, a command runs only while its tab is ON (ExtCdp).
NoSendAfterRelease ==
    \A k \in 1..nconn : \A x \in 1..Len(toExt[k]) :
        LET m == toExt[k][x]
        IN m.t = "cmd" /\ m.m = "cdp" =>
             \/ srv[k].grants[m.id].phase # "released"
             \/ \E y \in x+1..Len(toExt[k]) : toExt[k][y].t = "cmd"
                    /\ toExt[k][y].m = "detach" /\ toExt[k][y].id = m.id
             \/ srv[k].st # "active"
\* 3. A connection's commands run only on the extension's current connection
\* of its browser (the generation check of ws.onmessage and send()). This
\* is enough only because each socket has its own channels (toExt[k],
\* toSrv[k]) and ExtCdp needs ready: a change that lets two connections
\* share a channel must check each message's generation here instead.
NoStaleGeneration ==
    \A k \in 1..nconn : ext[k].st = "ready" => CurrentOf(connOf[k]) = {k}
\* 4. In a run where only popups close or swap, every grant that turned ON
\* stays ON at the extension and live at the office.
PopupCloseKeepsRoot ==
    "popupsOnly" \in Features =>
        \A x \in wasOn : /\ ext[x[1]].tabs[x[2]].phase = "on"
                         /\ srv[x[1]].grants[x[2]].phase \in LIVE
\* An extension stops for good only when its credential is no longer paired.
NoBlockWhilePaired ==
    \A b \in Browsers : blocked[b] => extCred[b] # store[b]

\* A witness run passes when TLC reaches its step: this invariant fails.
WitnessNotReached == Witness \notin seen

-----------------------------------------------------------------------------

\* A world change or a client's churn uses the run's budget (its first
\* conjunct), which keeps each model small; the protocol's own steps are free.

\* Every action guards its own connection: one not made yet is in state
\* "none" on both sides, so k ranges over Conns and TLC names each action.
Next ==
    \/ \E b \in Browsers : Pair(b)
    \/ \E b \in Browsers : RevokeOne(b)
    \/ \E b \in Browsers : Connect(b)
    \/ \E m \in Members : RevokeAll(m)
    \/ \E m \in Members, ag \in Agents : ToggleReach(m, ag)
    \/ \E ag \in Agents : DeleteAgent(ag)
    \/ \E b \in Browsers, acc \in AllAccesses : SetAccess(b, acc)
    \/ \E k \in Conns : ExtReady(k)
    \/ \E k \in Conns : ExtRefused(k)
    \/ \E k \in Conns : ExtLoss(k, FALSE)
    \/ \E k \in Conns : ExtLoss(k, TRUE)
    \/ \E k \in Conns : SrvSocketClosed(k)
    \/ \E k \in Conns : SrvDrop(k)
    \/ \E k \in Conns : ExtOnClose(k)
    \/ \E k \in Conns : SrvOffer(k)
    \/ \E k \in Conns : ExtAttachCmd(k)
    \/ \E k \in Conns : SrvAttachResult(k)
    \/ \E k \in Conns : ExtOffered(k)
    \/ \E k \in Conns : ExtCdp(k)
    \/ \E k \in Conns : ExtDetachCmd(k)
    \/ \E k \in Conns : SrvResult(k)
    \/ \E k \in Conns : SrvDetached(k)
    \/ \E k \in Conns : SrvAccess(k)
    \/ \E k \in Conns : Revalidate(k)
    \/ \E k \in Conns : SrvIgnore(k)
    \/ \E k \in Conns, i \in Ids : ExtAttachChrome(k, i)
    \/ \E k \in Conns, i \in Ids : ExtAttachDone(k, i)
    \/ \E k \in Conns, i \in Ids : ExtAttachFail(k, i)
    \/ \E k \in Conns, i \in Ids : ExtReleaseDone(k, i)
    \/ \E k \in Conns, i \in Ids : ClientClose(k, i)
    \/ \E k \in Conns, i \in Ids : Retire(k, i)
    \/ \E k \in Conns, i \in Ids : Dispatch(k, i, FALSE)
    \/ \E k \in Conns, i \in Ids : Dispatch(k, i, TRUE)
    \/ \E k \in Conns, i \in Ids : MemberOff(k, i, FALSE)
    \/ \E k \in Conns, i \in Ids : MemberOff(k, i, TRUE)
    \/ \E k \in Conns, i \in Ids, t \in Tabs : ExtOffer(k, i, t)
    \/ \E k \in Conns, i \in Ids, ag \in Agents : Assign(k, i, ag)
    \/ \E k \in Conns, i \in Ids, ag \in Agents : AgentClose(k, i, ag)
    \/ \E k \in Conns, i \in Ids, ag \in Agents : SrvOpen(k, i, ag)
    \/ \E e \in cleanup : CleanupDetach(e)
    \/ \E k \in Conns, i \in Ids, p \in Pops : PopupOpens(k, i, p)
    \/ \E k \in Conns, i \in Ids : PopupAttach(k, i)
    \/ \E k \in Conns, i \in Ids : PopupReady(k, i)
    \/ \E k \in Conns, i \in Ids : PopupFail(k, i)
    \/ \E t \in Tabs : PageEvent(t, TRUE)
    \/ \E t \in Tabs : PageEvent(t, FALSE)
    \/ \E e \in detEv : ExtOnDetach(e)
    \/ \E k \in Conns, i \in Ids : RecCheck(k, i)
    \/ \E k \in Conns, i \in Ids : RecAttach(k, i)
    \/ \E k \in Conns, i \in Ids : RecTimer(k, i)
    \/ \E k \in Conns : SrvPopup(k)
    \/ \E k \in Conns : SrvPopupDetached(k)
    \/ \E k \in Conns : SrvRecovering(k)
    \/ \E k \in Conns : SrvRecovered(k)
    \/ \E k \in Conns, i \in Ids : SrvRecTimeout(k, i)
    \/ \E k \in Conns, i \in Ids : Expire(k, i)
    \/ \E k \in Conns : SrvOfferExpired(k)
    \/ \E c \in conts : Continue(c)

Spec == Init /\ [][Next]_vars

\* The state constraint of every model: a socket carries a bounded backlog.
QueueBound == \A k \in Conns : Len(toExt[k]) <= MaxQueue /\ Len(toSrv[k]) <= MaxQueue

\* Assignment ids are fresh UUIDs: any two are alike.
IdSymmetry == Permutations(Ids)
=============================================================================
