---------------------------------- MODULE MC ----------------------------------
EXTENDS SecretProxy
\* The single-user office: m2's two secrets and the office's.
MCSlots == {"sM", "sX", "sO"}
\* Adds m1's own secret, for the split office.
MCSplitSlots == {"sM", "sO", "s1"}
\* Every slot, for the witnesses.
MCAllSlots == {"sM", "sX", "sO", "s1"}
MCAllAgents == {"a1", "a2"}
MCNoEnc == {}
MCHex == {"hex"}
MCScrubbed == {"raw", "url", "base64"}
MCRaw == {"raw"}
MCNoSlots == {}
MCShort == {"sM"}
\* The code: AGENT_ALLOWED_PATCHES.
MCCodePatches == CodePatches
MCPatchesAddHost == AGENT_ALLOWED_PATCHES \cup {"addHost"}
MCPatchesAddApp == AGENT_ALLOWED_PATCHES \cup {"addApp"}
MCPatchesExchange == AGENT_ALLOWED_PATCHES \cup {"changeExchange"}
MCPatchesQueryMove == AGENT_ALLOWED_PATCHES \cup {"queryMove"}
\* Before task 77565852: the store let an agent move a secret between the
\* authorization form and any named header.
MCPatchesFormSwitch == AGENT_ALLOWED_PATCHES \cup {"formSwitch"}
\* Before task 5fb58a38: the store let the owner make every patch.
MCEveryPatch == AGENT_ALLOWED_PATCHES \cup AGENT_REFUSED_PATCHES
===============================================================================
