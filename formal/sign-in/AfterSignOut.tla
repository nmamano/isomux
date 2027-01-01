---------------------------- MODULE AfterSignOut ----------------------------
(***************************************************************************)
(* What two events end. The emergency sign-out of the admin socket: where  *)
(* the member's pages go ("push": devices and the page webhook), their     *)
(* bots ("bot": Telegram, Discord, and a Gmail mailbox) and their WhatsApp *)
(* link ("wa"). The member removal: a run of their schedule in flight.     *)
(* Copies: server/office-sign-out.ts, server/admin-socket.ts,              *)
(* server/web-push-store.ts, server/pager-settings.ts,                     *)
(* server/{telegram,discord,whatsapp,gmail}/supervisor.ts,                 *)
(* server/office-users-routes.ts, server/cronjob-manager.ts,               *)
(* server/cronjob-run-session.ts.                                          *)
(* See formal/sign-in/README.md.                                           *)
(***************************************************************************)
EXTENDS Integers, FiniteSets, TLC

CONSTANTS
  Ways,     \* subset of {"push", "bot", "wa"}
  Bugs,     \* guards left out (mutants)
  Ids       \* the connections of a run

VARIABLES
  sess,     \* the member has a live session
  mem, disk,\* per way: the connections in memory and in the files
  pend,     \* connects that wait: <<way, id>>
  stale,    \* of these, the ones that began before a sign-out
  child,    \* the WhatsApp child: "none", "up", or "ending" (logs out)
  clean,    \* that child ended, and the cleanup of its folder is still to run
  relinked, \* a link began since the child began to end
  used,
  gone,     \* the removal: "no", "closed" (schedules off, it waits), "yes"
  job,      \* the schedule: "on", "off" or "heir"
  run,      \* a live run with the member's token
  \* Ghost state.
  cut,      \* connections that a sign-out ended and did not report as failed
  old,      \* connections from before a sign-out, also the reported ones
  bad

vars == <<sess, mem, disk, pend, stale, child, clean, relinked, used,
          gone, job, run, cut, old, bad>>
signVars == <<sess, mem, disk, pend, stale, child, clean, relinked, used, cut, old>>
runVars == <<gone, job, run>>
Has(g) == g \notin Bugs
\* A member has one WhatsApp link, and can have more devices and bots.
Add(s, p) == IF p[1] = "wa" THEN {p[2]} ELSE s \cup {p[2]}

Init ==
  /\ sess = TRUE /\ mem = [w \in Ways |-> {}] /\ disk = [w \in Ways |-> {}]
  /\ pend = {} /\ stale = {} /\ child = "none" /\ relinked = FALSE /\ clean = FALSE /\ used = {}
  /\ gone = "no" /\ job = "on" /\ run = FALSE /\ cut = {} /\ old = {} /\ bad = {}

(* ---------- Connections ---------- *)

\* The request is authorized, then it waits: for the app's answer or the
\* download (connect, link), or for the device id (upsert).
Ask(w, id) ==
  /\ sess /\ id \notin used /\ (w = "wa" => mem[w] = {})
  /\ pend' = pend \cup {<<w, id>>} /\ used' = used \cup {id}
  /\ relinked' = (relinked \/ w = "wa")
  /\ UNCHANGED <<sess, mem, disk, stale, child, clean, cut, old, bad>> /\ UNCHANGED runVars

\* The write after the wait. A connect from before a sign-out is refused there
\* (`disconnects`, `changes`, `ends`, `gen`, authorizeAtWrite). A link waits for the old
\* child first (stopChild); no claim here depends on that.
Land(p) ==
  /\ p \in pend /\ Has("inFlight") => p \notin stale
  /\ p[1] = "wa" => child # "ending"
  /\ mem' = [mem EXCEPT ![p[1]] = Add(@, p)] /\ disk' = [disk EXCEPT ![p[1]] = Add(@, p)]
  /\ child' = IF p[1] = "wa" THEN "up" ELSE child
  /\ pend' = pend \ {p} /\ stale' = stale \ {p}
  /\ UNCHANGED <<sess, clean, relinked, used, cut, old, bad>> /\ UNCHANGED runVars

Drop(p) ==
  /\ p \in pend /\ pend' = pend \ {p} /\ stale' = stale \ {p}
  /\ UNCHANGED <<sess, mem, disk, child, clean, relinked, used, cut, old, bad>> /\ UNCHANGED runVars

\* POST /admin/revoke (endNotifications, endChatBridges), one synchronous step.
\* okDisk: the ways whose files could be written; the others are reported.
\* "filesFirst" (endFiles): the file that starts a link at the boot goes in
\* this step, not after the logout. A child that is ending counts as running:
\* the cleanup after it is then the one of this sign-out.
SignOut(okDisk) ==
  LET ends(w) == Has("end")
      diskNow(w) == ends(w) /\ w \in okDisk
                    /\ (w = "wa" /\ child = "up" => Has("filesFirst"))
      \* The push store writes first: a failed write leaves the memory.
      memNow(w) == ends(w) /\ (w = "push" => w \in okDisk)
      said == IF Has("report") THEN okDisk ELSE Ways
  IN
  /\ sess' = FALSE
  /\ mem' = [w \in Ways |-> IF memNow(w) THEN {} ELSE mem[w]]
  /\ disk' = [w \in Ways |-> IF diskNow(w) THEN {} ELSE disk[w]]
  /\ child' = IF "wa" \in Ways /\ ends("wa") /\ child = "up" THEN "ending" ELSE child
  /\ relinked' = IF child # "none" THEN FALSE ELSE relinked
  /\ stale' = pend
  /\ cut' = cut \cup UNION {mem[w] \cup disk[w] : w \in said} \cup {p[2] : p \in pend}
  /\ old' = old \cup UNION {mem[w] \cup disk[w] : w \in Ways} \cup {p[2] : p \in pend}
  /\ UNCHANGED <<pend, clean, used, bad>> /\ UNCHANGED runVars

\* The child ended (the logout, or the kill after 5 seconds).
ChildEnds ==
  /\ child = "ending" /\ child' = "none" /\ clean' = TRUE
  /\ UNCHANGED <<sess, mem, disk, pend, stale, relinked, used, cut, old, bad>>
  /\ UNCHANGED runVars

\* Then its session folder goes (endFiles), unless a link began since the
\* sign-out: that link clears the folder itself.
Cleanup ==
  /\ clean /\ clean' = FALSE
  /\ disk' = IF relinked /\ Has("cleanupGen") THEN disk ELSE [disk EXCEPT !["wa"] = {}]
  /\ UNCHANGED <<sess, mem, pend, stale, child, relinked, used, cut, old, bad>>
  /\ UNCHANGED runVars

\* A new sign-in link.
SignIn ==
  /\ ~sess /\ sess' = TRUE
  /\ UNCHANGED <<mem, disk, pend, stale, child, clean, relinked, used, cut, old, bad>> /\ UNCHANGED runVars

\* A restart: the memory comes from the files, and what waited is gone, with the
\* rest of a removal: the member is open again, and their schedule stays off.
Restart ==
  /\ mem' = disk /\ pend' = {} /\ stale' = {}
  /\ child' = IF "wa" \in Ways /\ disk["wa"] # {} THEN "up" ELSE "none"
  /\ relinked' = FALSE /\ clean' = FALSE
  /\ run' = FALSE
  /\ gone' = IF gone = "closed" THEN "no" ELSE gone
  /\ UNCHANGED <<sess, disk, used, cut, old, bad, job>>

\* A Telegram send with no bot in memory reads the stored one (liveApi).
Live(w) == IF w = "bot" /\ mem[w] = {} THEN disk[w] ELSE mem[w]

\* A message in or out, or a notification.
Use(w) ==
  /\ Live(w) # {}
  /\ bad' = bad \cup (IF Live(w) \cap cut # {} THEN {"way"} ELSE {})
  /\ UNCHANGED signVars /\ UNCHANGED runVars

(* ---------- The removal and a run ---------- *)

\* A slot (the schedule is on), or Run now by an owner (also when it is off). A
\* follow-up message to an ended run makes it live again by the same rules.
StartRun ==
  /\ ~run /\ gone # "yes" /\ job # "heir"
  /\ run' = TRUE /\ UNCHANGED signVars /\ UNCHANGED <<gone, job, bad>>
TurnOff ==
  /\ gone = "no" /\ job = "on" /\ job' = "off"
  /\ UNCHANGED signVars /\ UNCHANGED <<gone, run, bad>>
RunEnds ==
  /\ run /\ run' = FALSE
  /\ UNCHANGED signVars /\ UNCHANGED <<gone, job, bad>>

\* turnOffMemberRecords, before the agents pass: turnOffCronjob ends the runs,
\* also of a schedule that is off already.
Close ==
  /\ gone = "no" /\ gone' = "closed"
  /\ job' = "off"
  /\ run' = IF Has("endRun") /\ (job = "off" => Has("offToo")) THEN FALSE ELSE run
  /\ UNCHANGED signVars /\ UNCHANGED bad

\* passMemberRecordsToHeir ends the runs again, then the record goes.
Pass ==
  /\ gone = "closed" /\ gone' = "yes" /\ job' = "heir"
  /\ run' = IF Has("endRun") /\ Has("endAtPass") THEN FALSE ELSE run
  /\ UNCHANGED signVars /\ UNCHANGED bad

RunCall ==
  /\ run /\ bad' = bad \cup (IF gone = "yes" THEN {"run"} ELSE {})
  /\ UNCHANGED signVars /\ UNCHANGED runVars

Next ==
  \/ \E w \in Ways, id \in Ids : Ask(w, id)
  \/ \E p \in pend : Land(p) \/ Drop(p)
  \/ (Ways # {} /\ \E ok \in SUBSET Ways : SignOut(ok))
  \/ ChildEnds \/ Cleanup \/ SignIn \/ Restart
  \/ \E w \in Ways : Use(w)
  \/ StartRun \/ TurnOff \/ RunEnds \/ Close \/ Pass \/ RunCall

Spec == Init /\ [][Next]_vars

(* ---------- The claims ---------- *)
\* A connection from before the sign-out carries nothing after it, unless the
\* sign-out said that this part failed.
WaysEnded == "way" \notin bad
\* No call of the member's run after the removal.
RunEnded == "run" \notin bad
\* The end of the old child takes no connection made after the sign-out.
NewStays ==
  [][(clean /\ ~clean' /\ sess' = sess /\ "wa" \in Ways) =>
       (disk["wa"] \ old) \subseteq disk'["wa"]]_vars

(* ---------- Witnesses: TLC must report each one violated ---------- *)
W_NewConnection == ~(cut # {} /\ \E w \in Ways : mem[w] # {} /\ mem[w] \cap cut = {})
W_StaleConnect == ~(stale # {} /\ sess)
W_LinkWhileEnding == ~(child = "ending" /\ \E p \in pend \ stale : p[1] = "wa")
W_FailedWrite == ~(~sess /\ \E w \in Ways : disk[w] # {} /\ disk[w] \cap cut = {})
W_RunAtClose == ~(gone = "closed" /\ run)
=============================================================================
