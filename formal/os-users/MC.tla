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
\* The old orders of the code, before task 41ecf13c, for the mutants that
\* keep its findings. H1: the disable ended the processes before it removed
\* the crontab and at jobs and expired the account.
MCOldDisable == <<"office-disable", "unit-stop", "terminate-user", "disable-linger", "kill-loop", "crontab-remove", "at-remove", "share-remove", "env-remove", "expire">>
\* G3: the code's order with the old kill loop in place of kill -1.
MCFixedDisableLoop == <<"office-disable", "expire", "unit-stop", "terminate-user", "disable-linger", "kill-loop", "crontab-remove", "at-remove", "share-remove", "env-remove">>
\* F5: the last disable without the second stop of the apps.
MCKeepLeaves == SelectSeq(KEEP_STEPS, LAMBDA s : s # "apps-check")
\* G2: the root check after the account opens and the user starts.
MCOldReopen == <<"unexpire", "share", "prepare", "env", "linger", "unit-start", "root-check", "go-on">>
MCOldResume == <<"prepare", "env", "linger", "unit-start", "root-check", "go-on">>
\* Every step family of the attacker.
MCAllSteps == {"read", "write", "proc", "signal", "plant", "fork", "sock", "runner", "broker", "root", "reach", "folder", "path", "pid"}
\* Step probes: only these families can break the property, so the trace
\* goes through the step the probe names.
MCProcSteps == {"proc", "plant"}
MCSignalSteps == {"signal", "plant"}
MCBrokerSteps == {"broker"}
===============================================================================
