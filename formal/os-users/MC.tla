---------------------------------- MODULE MC ----------------------------------
EXTENDS OsUsers
\* Where each member runs at the start.
MCInitBoth == [m \in {"mA", "mB"} |-> IF m = "mA" THEN "uA" ELSE "uB"]
MCInitAOnly == [m \in {"mA", "mB"} |-> IF m = "mA" THEN "uA" ELSE "O"]
MCInitShared == [m \in {"mA", "mB"} |-> "uA"]
\* The OS user an enable picks.
MCTargetNone == [m \in {"mA", "mB"} |-> "none"]
MCTargetBOnA == [m \in {"mA", "mB"} |-> IF m = "mA" THEN "none" ELSE "uA"]
MCTargetAOnA == [m \in {"mA", "mB"} |-> IF m = "mA" THEN "uA" ELSE "none"]
MCTargetBOnB == [m \in {"mA", "mB"} |-> IF m = "mA" THEN "none" ELSE "uB"]
MCTargetBothOnA == [m \in {"mA", "mB"} |-> "uA"]
\* Groups. Private primary groups, as useradd --user-group makes them.
MCGids == [u \in {"O", "uA", "uB"} |-> CASE u = "O" -> "gO" [] u = "uA" -> "gA" [] OTHER -> "gB"]
\* G1: an existing user whose primary group is the shared "users", and uB in it.
MCGidsShared == [u \in {"O", "uA", "uB"} |-> CASE u = "O" -> "gO" [] u = "uA" -> "users" [] OTHER -> "gB"]
MCNoExtra == [u \in {"O", "uA", "uB"} |-> {}]
MCExtraUsers == [u \in {"O", "uA", "uB"} |-> IF u = "uB" THEN {"users"} ELSE {}]
MCExtraOfficeGroup == [u \in {"O", "uA", "uB"} |-> IF u = "uA" THEN {"gO"} ELSE {}]
MCNoPeers == [m \in {"mA", "mB"} |-> {}]
MCPeersAB == [m \in {"mA", "mB"} |-> {"mA", "mB"} \ {m}]
\* H1 and G3 fixed: expire the account first, so nothing of the user can
\* start (K7), end every process at once (kill -KILL -1 as the user, K12),
\* and only then remove the crontab and at jobs: a process still alive
\* could plant them again.
MCFixedDisable == <<"office-disable", "expire", "unit-stop", "terminate-user", "disable-linger", "kill-all", "crontab-remove", "at-remove", "share-remove", "env-remove">>
\* The same order with the code's kill loop: only H1 fixed.
MCFixedDisableLoop == <<"office-disable", "expire", "unit-stop", "terminate-user", "disable-linger", "kill-loop", "crontab-remove", "at-remove", "share-remove", "env-remove">>
\* G2 fixed: the root check before anything of the user starts.
MCFixedReopen == <<"root-check", "unexpire", "share", "prepare", "env", "linger", "unit-start", "go-on">>
MCFixedResume == <<"root-check", "prepare", "env", "linger", "unit-start", "go-on">>
\* Every step family of the attacker.
MCAllSteps == {"read", "write", "proc", "signal", "plant", "fork", "sock", "runner", "broker", "root", "reach", "folder", "path", "pid"}
\* Step probes: only these families can break the property, so the trace
\* goes through the step the probe names.
MCProcSteps == {"proc", "plant"}
MCSignalSteps == {"signal", "plant"}
MCBrokerSteps == {"broker"}
===============================================================================
