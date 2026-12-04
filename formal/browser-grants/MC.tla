---------------------------------- MODULE MC ----------------------------------
(* Values for the models. m1 owns the paired browsers; a1 is m1's agent and *)
(* a2 is m2's agent, which m1 reaches through a shared room.                *)
EXTENDS BrowserGrants, TLC

MCMembers == {"m1", "m2"}
MCAgents == {"a1", "a2"}
MCManager == [ag \in MCAgents |-> IF ag = "a1" THEN "m1" ELSE "m2"]

\* One browser of m1 in office o1.
MCBrowsers1 == {"b1"}
MCBrowserMember1 == [b \in MCBrowsers1 |-> "m1"]
MCOffice1 == [b \in MCBrowsers1 |-> "o1"]
MCChrome1 == [b \in MCBrowsers1 |-> "c1"]
MCTabsOf1 == [c \in {"c1"} |-> {"t1", "t2"}]

\* Two browsers of m1 in office o1, each its own Chrome (revokeOne).
MCBrowsers2 == {"b1", "b2"}
MCBrowserMember2 == [b \in MCBrowsers2 |-> "m1"]
MCOffice2 == [b \in MCBrowsers2 |-> "o1"]
MCChrome2 == [b \in MCBrowsers2 |-> IF b = "b1" THEN "c1" ELSE "c2"]
MCTabsOf2 == [c \in {"c1", "c2"} |-> IF c = "c1" THEN {"t1"} ELSE {"t2"}]
\* One Chrome profile paired with two offices (b1 in o1, b3 in o2).
MCBrowsers3 == {"b1", "b3"}
MCBrowserMember3 == [b \in MCBrowsers3 |-> "m1"]
MCOffice3 == [b \in MCBrowsers3 |-> IF b = "b1" THEN "o1" ELSE "o2"]
MCChrome3 == [b \in MCBrowsers3 |-> "c1"]
MCTabsOf3 == [c \in {"c1"} |-> {"t1"}]

\* Popups that sites open.
MCPops == {"p1", "p2"}
MCNoPops == {}
MCPops3 == {"p1", "p2", "p3"}
MCPops1 == {"p1"}
===============================================================================
