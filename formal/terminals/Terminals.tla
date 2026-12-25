------------------------------ MODULE Terminals ------------------------------
(***************************************************************************)
(* Terminals and files shown in chat: who reads and types into an agent's  *)
(* terminal, who reads its recordings, who reads and uploads the files of  *)
(* its chat, where those files land, and the editor and its watches.       *)
(* README.md says what the model holds and what it leaves out.             *)
(***************************************************************************)
EXTENDS Naturals, FiniteSets

CONSTANTS
    Members,        \* {O, M, V}
    O, M, V,        \* the office owner (the heir), a member, an isolated member
    A, B,           \* A is M's agent in R1, B is V's agent in R2
    Rooms,          \* {R1, R2}; R2 can close
    R1, R2,
    Iso,            \* the members with their own OS user (never an owner)
    MRole0,         \* M's role at the start: "owner" lets Demote run
    Groups,         \* the step groups of the run: "term", "files", "editor"
    MaxSteps,       \* steps in a run
    ExpiryExcused,  \* TRUE: output to a socket whose session expired is
                    \* excused until the socket's next frame (the window)
    Bugs,           \* defects put back (README "Mutants")
    KnownGaps,      \* gaps the board tracks; a property excuses only these
    Ablate          \* exemptions taken out of a property (README "Ablations")

\* BEGIN CONFORMANCE
\* server/terminal-access.ts terminalAllowed, the gate of the six terminal
\* frames: <<role, pack, granted, isolated, own>> allowed. granted: the
\* member's grants hold the agent's room; own: the member manages the agent.
TERMINAL_GATE == {
    <<"owner", "none", "T", "F", "T">>,
    <<"owner", "none", "T", "F", "F">>,
    <<"member", "none", "T", "T", "T">>,
    <<"member", "none", "T", "F", "T">>,
    <<"member", "none", "T", "F", "F">>
}
\* The live terminal_output, terminal_status and terminal_exit of
\* server/office-event-fanout.ts: agentVisibleForSession and
\* pushAllowedForPack. <<role, pack, granted>> allowed.
FANOUT_GATE == {
    <<"owner", "none", "T">>,
    <<"member", "none", "T">>
}
\* server/events/registry.ts EVENT_REGISTRY audiences.
EVENT_AUDIENCE == {
    <<"terminal_output", "room-ACL">>,
    <<"terminal_status", "room-ACL">>,
    <<"terminal_exit", "room-ACL">>,
    <<"editor_external_change", "recipient-scoped">>,
    <<"editor_file_deleted", "recipient-scoped">>,
    <<"log_entry", "room-ACL">>
}
\* server/ws-push-area.ts WS_PUSH_AREA.
PUSH_AREA == {
    <<"terminal_output", "none-for-packs">>,
    <<"terminal_status", "none-for-packs">>,
    <<"terminal_exit", "none-for-packs">>,
    <<"editor_external_change", "files">>,
    <<"editor_file_deleted", "files">>,
    <<"log_entry", "logs">>
}
\* The model's member packs (MemberPack.areas): read (office), logs (office,
\* logs), files (office, files, agents write).
\* Not code constants: the conformance test builds these packs.
PACK_AREAS == {<<"read", "office">>, <<"logs", "office">>,
    <<"logs", "logs">>, <<"files", "office">>, <<"files", "files">>,
    <<"files", "agents">>}
\* One real route per abstract op, from server/routes/table.ts:
\* <<op, method, path>>.
OP_ROUTES == {
    <<"termRead", "GET", "/api/agents/:id/terminal">>,
    <<"fileGet", "GET", "/api/files/:id/:filename">>,
    <<"fileUpload", "POST", "/api/upload/:id">>,
    <<"editorOpen", "GET", "/api/agents/:id/file">>,
    <<"editorSave", "PUT", "/api/agents/:id/file">>,
    <<"recordingGet", "GET", "/api/terminal-recordings/:id">>,
    <<"fileGetAgents", "GET", "/api/agents/:id/files/:filename">>,
    <<"uploadAgents", "POST", "/api/agents/:id/uploads">>,
    <<"readFile", "POST", "/api/agents/:id/read-file">>,
    <<"terminalCommand", "POST", "/api/agents/:id/terminal-command">>
}
\* authorizeRoute over the grid (allowed rows only): <<scope, role, pack,
\* granted, isolated, own, target, stop, op>>. The caller is member M's
\* session ("user"), M's API token ("api"), M's agent C at a stop ("agent"),
\* or the app C made, acting for C at its stop ("app"). The target agent
\* sits in R1 and is live, killed (R1 open), killed with R1 closed ("gone"),
\* or C itself ("self").
\* An owner has no pack, every room and no reach limit, so its rows carry
\* "none", "T" and "F".
ROUTE_DECISIONS == {
    <<"agent", "member", "files", "F", "F", "T", "self", "privileged", "readFile">>,
    <<"agent", "member", "files", "F", "F", "T", "self", "privileged", "terminalCommand">>,
    <<"agent", "member", "files", "F", "F", "T", "self", "standard", "readFile">>,
    <<"agent", "member", "files", "F", "F", "T", "self", "standard", "terminalCommand">>,
    <<"agent", "member", "files", "F", "T", "T", "self", "privileged", "readFile">>,
    <<"agent", "member", "files", "F", "T", "T", "self", "privileged", "terminalCommand">>,
    <<"agent", "member", "files", "F", "T", "T", "self", "standard", "readFile">>,
    <<"agent", "member", "files", "F", "T", "T", "self", "standard", "terminalCommand">>,
    <<"agent", "member", "files", "T", "F", "F", "live", "privileged", "editorOpen">>,
    <<"agent", "member", "files", "T", "F", "F", "live", "privileged", "editorSave">>,
    <<"agent", "member", "files", "T", "F", "F", "live", "privileged", "fileUpload">>,
    <<"agent", "member", "files", "T", "F", "F", "live", "privileged", "uploadAgents">>,
    <<"agent", "member", "files", "T", "F", "F", "live", "standard", "fileUpload">>,
    <<"agent", "member", "files", "T", "F", "T", "live", "privileged", "editorOpen">>,
    <<"agent", "member", "files", "T", "F", "T", "live", "privileged", "editorSave">>,
    <<"agent", "member", "files", "T", "F", "T", "live", "privileged", "fileUpload">>,
    <<"agent", "member", "files", "T", "F", "T", "live", "privileged", "uploadAgents">>,
    <<"agent", "member", "files", "T", "F", "T", "live", "standard", "fileUpload">>,
    <<"agent", "member", "files", "T", "F", "T", "self", "folder", "fileUpload">>,
    <<"agent", "member", "files", "T", "F", "T", "self", "office", "fileUpload">>,
    <<"agent", "member", "files", "T", "F", "T", "self", "privileged", "editorOpen">>,
    <<"agent", "member", "files", "T", "F", "T", "self", "privileged", "editorSave">>,
    <<"agent", "member", "files", "T", "F", "T", "self", "privileged", "fileUpload">>,
    <<"agent", "member", "files", "T", "F", "T", "self", "privileged", "readFile">>,
    <<"agent", "member", "files", "T", "F", "T", "self", "privileged", "terminalCommand">>,
    <<"agent", "member", "files", "T", "F", "T", "self", "privileged", "uploadAgents">>,
    <<"agent", "member", "files", "T", "F", "T", "self", "standard", "fileUpload">>,
    <<"agent", "member", "files", "T", "F", "T", "self", "standard", "readFile">>,
    <<"agent", "member", "files", "T", "F", "T", "self", "standard", "terminalCommand">>,
    <<"agent", "member", "files", "T", "F", "T", "self", "web", "fileUpload">>,
    <<"agent", "member", "files", "T", "T", "F", "live", "privileged", "fileUpload">>,
    <<"agent", "member", "files", "T", "T", "F", "live", "privileged", "uploadAgents">>,
    <<"agent", "member", "files", "T", "T", "F", "live", "standard", "fileUpload">>,
    <<"agent", "member", "files", "T", "T", "T", "live", "privileged", "editorOpen">>,
    <<"agent", "member", "files", "T", "T", "T", "live", "privileged", "editorSave">>,
    <<"agent", "member", "files", "T", "T", "T", "live", "privileged", "fileUpload">>,
    <<"agent", "member", "files", "T", "T", "T", "live", "privileged", "uploadAgents">>,
    <<"agent", "member", "files", "T", "T", "T", "live", "standard", "fileUpload">>,
    <<"agent", "member", "files", "T", "T", "T", "self", "folder", "fileUpload">>,
    <<"agent", "member", "files", "T", "T", "T", "self", "office", "fileUpload">>,
    <<"agent", "member", "files", "T", "T", "T", "self", "privileged", "editorOpen">>,
    <<"agent", "member", "files", "T", "T", "T", "self", "privileged", "editorSave">>,
    <<"agent", "member", "files", "T", "T", "T", "self", "privileged", "fileUpload">>,
    <<"agent", "member", "files", "T", "T", "T", "self", "privileged", "readFile">>,
    <<"agent", "member", "files", "T", "T", "T", "self", "privileged", "terminalCommand">>,
    <<"agent", "member", "files", "T", "T", "T", "self", "privileged", "uploadAgents">>,
    <<"agent", "member", "files", "T", "T", "T", "self", "standard", "fileUpload">>,
    <<"agent", "member", "files", "T", "T", "T", "self", "standard", "readFile">>,
    <<"agent", "member", "files", "T", "T", "T", "self", "standard", "terminalCommand">>,
    <<"agent", "member", "files", "T", "T", "T", "self", "web", "fileUpload">>,
    <<"agent", "member", "logs", "F", "F", "T", "self", "privileged", "termRead">>,
    <<"agent", "member", "logs", "F", "F", "T", "self", "standard", "termRead">>,
    <<"agent", "member", "logs", "F", "T", "T", "self", "privileged", "termRead">>,
    <<"agent", "member", "logs", "F", "T", "T", "self", "standard", "termRead">>,
    <<"agent", "member", "logs", "T", "F", "F", "killed", "privileged", "fileGet">>,
    <<"agent", "member", "logs", "T", "F", "F", "killed", "standard", "fileGet">>,
    <<"agent", "member", "logs", "T", "F", "F", "live", "privileged", "fileGet">>,
    <<"agent", "member", "logs", "T", "F", "F", "live", "privileged", "fileGetAgents">>,
    <<"agent", "member", "logs", "T", "F", "F", "live", "privileged", "termRead">>,
    <<"agent", "member", "logs", "T", "F", "F", "live", "standard", "fileGet">>,
    <<"agent", "member", "logs", "T", "F", "F", "live", "standard", "termRead">>,
    <<"agent", "member", "logs", "T", "F", "T", "killed", "privileged", "fileGet">>,
    <<"agent", "member", "logs", "T", "F", "T", "killed", "standard", "fileGet">>,
    <<"agent", "member", "logs", "T", "F", "T", "live", "privileged", "fileGet">>,
    <<"agent", "member", "logs", "T", "F", "T", "live", "privileged", "fileGetAgents">>,
    <<"agent", "member", "logs", "T", "F", "T", "live", "privileged", "termRead">>,
    <<"agent", "member", "logs", "T", "F", "T", "live", "standard", "fileGet">>,
    <<"agent", "member", "logs", "T", "F", "T", "live", "standard", "termRead">>,
    <<"agent", "member", "logs", "T", "F", "T", "self", "privileged", "fileGet">>,
    <<"agent", "member", "logs", "T", "F", "T", "self", "privileged", "fileGetAgents">>,
    <<"agent", "member", "logs", "T", "F", "T", "self", "privileged", "termRead">>,
    <<"agent", "member", "logs", "T", "F", "T", "self", "standard", "fileGet">>,
    <<"agent", "member", "logs", "T", "F", "T", "self", "standard", "termRead">>,
    <<"agent", "member", "logs", "T", "T", "F", "killed", "privileged", "fileGet">>,
    <<"agent", "member", "logs", "T", "T", "F", "killed", "standard", "fileGet">>,
    <<"agent", "member", "logs", "T", "T", "F", "live", "privileged", "fileGet">>,
    <<"agent", "member", "logs", "T", "T", "F", "live", "privileged", "fileGetAgents">>,
    <<"agent", "member", "logs", "T", "T", "F", "live", "privileged", "termRead">>,
    <<"agent", "member", "logs", "T", "T", "F", "live", "standard", "fileGet">>,
    <<"agent", "member", "logs", "T", "T", "F", "live", "standard", "termRead">>,
    <<"agent", "member", "logs", "T", "T", "T", "killed", "privileged", "fileGet">>,
    <<"agent", "member", "logs", "T", "T", "T", "killed", "standard", "fileGet">>,
    <<"agent", "member", "logs", "T", "T", "T", "live", "privileged", "fileGet">>,
    <<"agent", "member", "logs", "T", "T", "T", "live", "privileged", "fileGetAgents">>,
    <<"agent", "member", "logs", "T", "T", "T", "live", "privileged", "termRead">>,
    <<"agent", "member", "logs", "T", "T", "T", "live", "standard", "fileGet">>,
    <<"agent", "member", "logs", "T", "T", "T", "live", "standard", "termRead">>,
    <<"agent", "member", "logs", "T", "T", "T", "self", "privileged", "fileGet">>,
    <<"agent", "member", "logs", "T", "T", "T", "self", "privileged", "fileGetAgents">>,
    <<"agent", "member", "logs", "T", "T", "T", "self", "privileged", "termRead">>,
    <<"agent", "member", "logs", "T", "T", "T", "self", "standard", "fileGet">>,
    <<"agent", "member", "logs", "T", "T", "T", "self", "standard", "termRead">>,
    <<"agent", "member", "none", "F", "F", "T", "self", "privileged", "readFile">>,
    <<"agent", "member", "none", "F", "F", "T", "self", "privileged", "termRead">>,
    <<"agent", "member", "none", "F", "F", "T", "self", "privileged", "terminalCommand">>,
    <<"agent", "member", "none", "F", "F", "T", "self", "standard", "readFile">>,
    <<"agent", "member", "none", "F", "F", "T", "self", "standard", "termRead">>,
    <<"agent", "member", "none", "F", "F", "T", "self", "standard", "terminalCommand">>,
    <<"agent", "member", "none", "F", "T", "T", "self", "privileged", "readFile">>,
    <<"agent", "member", "none", "F", "T", "T", "self", "privileged", "termRead">>,
    <<"agent", "member", "none", "F", "T", "T", "self", "privileged", "terminalCommand">>,
    <<"agent", "member", "none", "F", "T", "T", "self", "standard", "readFile">>,
    <<"agent", "member", "none", "F", "T", "T", "self", "standard", "termRead">>,
    <<"agent", "member", "none", "F", "T", "T", "self", "standard", "terminalCommand">>,
    <<"agent", "member", "none", "T", "F", "F", "killed", "privileged", "fileGet">>,
    <<"agent", "member", "none", "T", "F", "F", "killed", "standard", "fileGet">>,
    <<"agent", "member", "none", "T", "F", "F", "live", "privileged", "editorOpen">>,
    <<"agent", "member", "none", "T", "F", "F", "live", "privileged", "editorSave">>,
    <<"agent", "member", "none", "T", "F", "F", "live", "privileged", "fileGet">>,
    <<"agent", "member", "none", "T", "F", "F", "live", "privileged", "fileGetAgents">>,
    <<"agent", "member", "none", "T", "F", "F", "live", "privileged", "fileUpload">>,
    <<"agent", "member", "none", "T", "F", "F", "live", "privileged", "termRead">>,
    <<"agent", "member", "none", "T", "F", "F", "live", "privileged", "uploadAgents">>,
    <<"agent", "member", "none", "T", "F", "F", "live", "standard", "fileGet">>,
    <<"agent", "member", "none", "T", "F", "F", "live", "standard", "fileUpload">>,
    <<"agent", "member", "none", "T", "F", "F", "live", "standard", "termRead">>,
    <<"agent", "member", "none", "T", "F", "T", "killed", "privileged", "fileGet">>,
    <<"agent", "member", "none", "T", "F", "T", "killed", "standard", "fileGet">>,
    <<"agent", "member", "none", "T", "F", "T", "live", "privileged", "editorOpen">>,
    <<"agent", "member", "none", "T", "F", "T", "live", "privileged", "editorSave">>,
    <<"agent", "member", "none", "T", "F", "T", "live", "privileged", "fileGet">>,
    <<"agent", "member", "none", "T", "F", "T", "live", "privileged", "fileGetAgents">>,
    <<"agent", "member", "none", "T", "F", "T", "live", "privileged", "fileUpload">>,
    <<"agent", "member", "none", "T", "F", "T", "live", "privileged", "termRead">>,
    <<"agent", "member", "none", "T", "F", "T", "live", "privileged", "uploadAgents">>,
    <<"agent", "member", "none", "T", "F", "T", "live", "standard", "fileGet">>,
    <<"agent", "member", "none", "T", "F", "T", "live", "standard", "fileUpload">>,
    <<"agent", "member", "none", "T", "F", "T", "live", "standard", "termRead">>,
    <<"agent", "member", "none", "T", "F", "T", "self", "folder", "fileUpload">>,
    <<"agent", "member", "none", "T", "F", "T", "self", "office", "fileUpload">>,
    <<"agent", "member", "none", "T", "F", "T", "self", "privileged", "editorOpen">>,
    <<"agent", "member", "none", "T", "F", "T", "self", "privileged", "editorSave">>,
    <<"agent", "member", "none", "T", "F", "T", "self", "privileged", "fileGet">>,
    <<"agent", "member", "none", "T", "F", "T", "self", "privileged", "fileGetAgents">>,
    <<"agent", "member", "none", "T", "F", "T", "self", "privileged", "fileUpload">>,
    <<"agent", "member", "none", "T", "F", "T", "self", "privileged", "readFile">>,
    <<"agent", "member", "none", "T", "F", "T", "self", "privileged", "termRead">>,
    <<"agent", "member", "none", "T", "F", "T", "self", "privileged", "terminalCommand">>,
    <<"agent", "member", "none", "T", "F", "T", "self", "privileged", "uploadAgents">>,
    <<"agent", "member", "none", "T", "F", "T", "self", "standard", "fileGet">>,
    <<"agent", "member", "none", "T", "F", "T", "self", "standard", "fileUpload">>,
    <<"agent", "member", "none", "T", "F", "T", "self", "standard", "readFile">>,
    <<"agent", "member", "none", "T", "F", "T", "self", "standard", "termRead">>,
    <<"agent", "member", "none", "T", "F", "T", "self", "standard", "terminalCommand">>,
    <<"agent", "member", "none", "T", "F", "T", "self", "web", "fileUpload">>,
    <<"agent", "member", "none", "T", "T", "F", "killed", "privileged", "fileGet">>,
    <<"agent", "member", "none", "T", "T", "F", "killed", "standard", "fileGet">>,
    <<"agent", "member", "none", "T", "T", "F", "live", "privileged", "fileGet">>,
    <<"agent", "member", "none", "T", "T", "F", "live", "privileged", "fileGetAgents">>,
    <<"agent", "member", "none", "T", "T", "F", "live", "privileged", "fileUpload">>,
    <<"agent", "member", "none", "T", "T", "F", "live", "privileged", "termRead">>,
    <<"agent", "member", "none", "T", "T", "F", "live", "privileged", "uploadAgents">>,
    <<"agent", "member", "none", "T", "T", "F", "live", "standard", "fileGet">>,
    <<"agent", "member", "none", "T", "T", "F", "live", "standard", "fileUpload">>,
    <<"agent", "member", "none", "T", "T", "F", "live", "standard", "termRead">>,
    <<"agent", "member", "none", "T", "T", "T", "killed", "privileged", "fileGet">>,
    <<"agent", "member", "none", "T", "T", "T", "killed", "standard", "fileGet">>,
    <<"agent", "member", "none", "T", "T", "T", "live", "privileged", "editorOpen">>,
    <<"agent", "member", "none", "T", "T", "T", "live", "privileged", "editorSave">>,
    <<"agent", "member", "none", "T", "T", "T", "live", "privileged", "fileGet">>,
    <<"agent", "member", "none", "T", "T", "T", "live", "privileged", "fileGetAgents">>,
    <<"agent", "member", "none", "T", "T", "T", "live", "privileged", "fileUpload">>,
    <<"agent", "member", "none", "T", "T", "T", "live", "privileged", "termRead">>,
    <<"agent", "member", "none", "T", "T", "T", "live", "privileged", "uploadAgents">>,
    <<"agent", "member", "none", "T", "T", "T", "live", "standard", "fileGet">>,
    <<"agent", "member", "none", "T", "T", "T", "live", "standard", "fileUpload">>,
    <<"agent", "member", "none", "T", "T", "T", "live", "standard", "termRead">>,
    <<"agent", "member", "none", "T", "T", "T", "self", "folder", "fileUpload">>,
    <<"agent", "member", "none", "T", "T", "T", "self", "office", "fileUpload">>,
    <<"agent", "member", "none", "T", "T", "T", "self", "privileged", "editorOpen">>,
    <<"agent", "member", "none", "T", "T", "T", "self", "privileged", "editorSave">>,
    <<"agent", "member", "none", "T", "T", "T", "self", "privileged", "fileGet">>,
    <<"agent", "member", "none", "T", "T", "T", "self", "privileged", "fileGetAgents">>,
    <<"agent", "member", "none", "T", "T", "T", "self", "privileged", "fileUpload">>,
    <<"agent", "member", "none", "T", "T", "T", "self", "privileged", "readFile">>,
    <<"agent", "member", "none", "T", "T", "T", "self", "privileged", "termRead">>,
    <<"agent", "member", "none", "T", "T", "T", "self", "privileged", "terminalCommand">>,
    <<"agent", "member", "none", "T", "T", "T", "self", "privileged", "uploadAgents">>,
    <<"agent", "member", "none", "T", "T", "T", "self", "standard", "fileGet">>,
    <<"agent", "member", "none", "T", "T", "T", "self", "standard", "fileUpload">>,
    <<"agent", "member", "none", "T", "T", "T", "self", "standard", "readFile">>,
    <<"agent", "member", "none", "T", "T", "T", "self", "standard", "termRead">>,
    <<"agent", "member", "none", "T", "T", "T", "self", "standard", "terminalCommand">>,
    <<"agent", "member", "none", "T", "T", "T", "self", "web", "fileUpload">>,
    <<"agent", "owner", "none", "T", "F", "F", "gone", "privileged", "fileGet">>,
    <<"agent", "owner", "none", "T", "F", "F", "gone", "privileged", "recordingGet">>,
    <<"agent", "owner", "none", "T", "F", "F", "gone", "standard", "fileGet">>,
    <<"agent", "owner", "none", "T", "F", "F", "killed", "privileged", "fileGet">>,
    <<"agent", "owner", "none", "T", "F", "F", "killed", "privileged", "recordingGet">>,
    <<"agent", "owner", "none", "T", "F", "F", "killed", "standard", "fileGet">>,
    <<"agent", "owner", "none", "T", "F", "F", "live", "privileged", "editorOpen">>,
    <<"agent", "owner", "none", "T", "F", "F", "live", "privileged", "editorSave">>,
    <<"agent", "owner", "none", "T", "F", "F", "live", "privileged", "fileGet">>,
    <<"agent", "owner", "none", "T", "F", "F", "live", "privileged", "fileGetAgents">>,
    <<"agent", "owner", "none", "T", "F", "F", "live", "privileged", "fileUpload">>,
    <<"agent", "owner", "none", "T", "F", "F", "live", "privileged", "recordingGet">>,
    <<"agent", "owner", "none", "T", "F", "F", "live", "privileged", "termRead">>,
    <<"agent", "owner", "none", "T", "F", "F", "live", "privileged", "uploadAgents">>,
    <<"agent", "owner", "none", "T", "F", "F", "live", "standard", "fileGet">>,
    <<"agent", "owner", "none", "T", "F", "F", "live", "standard", "fileUpload">>,
    <<"agent", "owner", "none", "T", "F", "F", "live", "standard", "termRead">>,
    <<"agent", "owner", "none", "T", "F", "T", "gone", "privileged", "fileGet">>,
    <<"agent", "owner", "none", "T", "F", "T", "gone", "privileged", "recordingGet">>,
    <<"agent", "owner", "none", "T", "F", "T", "gone", "standard", "fileGet">>,
    <<"agent", "owner", "none", "T", "F", "T", "killed", "privileged", "fileGet">>,
    <<"agent", "owner", "none", "T", "F", "T", "killed", "privileged", "recordingGet">>,
    <<"agent", "owner", "none", "T", "F", "T", "killed", "standard", "fileGet">>,
    <<"agent", "owner", "none", "T", "F", "T", "live", "privileged", "editorOpen">>,
    <<"agent", "owner", "none", "T", "F", "T", "live", "privileged", "editorSave">>,
    <<"agent", "owner", "none", "T", "F", "T", "live", "privileged", "fileGet">>,
    <<"agent", "owner", "none", "T", "F", "T", "live", "privileged", "fileGetAgents">>,
    <<"agent", "owner", "none", "T", "F", "T", "live", "privileged", "fileUpload">>,
    <<"agent", "owner", "none", "T", "F", "T", "live", "privileged", "recordingGet">>,
    <<"agent", "owner", "none", "T", "F", "T", "live", "privileged", "termRead">>,
    <<"agent", "owner", "none", "T", "F", "T", "live", "privileged", "uploadAgents">>,
    <<"agent", "owner", "none", "T", "F", "T", "live", "standard", "fileGet">>,
    <<"agent", "owner", "none", "T", "F", "T", "live", "standard", "fileUpload">>,
    <<"agent", "owner", "none", "T", "F", "T", "live", "standard", "termRead">>,
    <<"agent", "owner", "none", "T", "F", "T", "self", "folder", "fileUpload">>,
    <<"agent", "owner", "none", "T", "F", "T", "self", "office", "fileUpload">>,
    <<"agent", "owner", "none", "T", "F", "T", "self", "privileged", "editorOpen">>,
    <<"agent", "owner", "none", "T", "F", "T", "self", "privileged", "editorSave">>,
    <<"agent", "owner", "none", "T", "F", "T", "self", "privileged", "fileGet">>,
    <<"agent", "owner", "none", "T", "F", "T", "self", "privileged", "fileGetAgents">>,
    <<"agent", "owner", "none", "T", "F", "T", "self", "privileged", "fileUpload">>,
    <<"agent", "owner", "none", "T", "F", "T", "self", "privileged", "readFile">>,
    <<"agent", "owner", "none", "T", "F", "T", "self", "privileged", "recordingGet">>,
    <<"agent", "owner", "none", "T", "F", "T", "self", "privileged", "termRead">>,
    <<"agent", "owner", "none", "T", "F", "T", "self", "privileged", "terminalCommand">>,
    <<"agent", "owner", "none", "T", "F", "T", "self", "privileged", "uploadAgents">>,
    <<"agent", "owner", "none", "T", "F", "T", "self", "standard", "fileGet">>,
    <<"agent", "owner", "none", "T", "F", "T", "self", "standard", "fileUpload">>,
    <<"agent", "owner", "none", "T", "F", "T", "self", "standard", "readFile">>,
    <<"agent", "owner", "none", "T", "F", "T", "self", "standard", "termRead">>,
    <<"agent", "owner", "none", "T", "F", "T", "self", "standard", "terminalCommand">>,
    <<"agent", "owner", "none", "T", "F", "T", "self", "web", "fileUpload">>,
    <<"api", "member", "files", "T", "F", "F", "live", "-", "editorOpen">>,
    <<"api", "member", "files", "T", "F", "F", "live", "-", "editorSave">>,
    <<"api", "member", "files", "T", "F", "F", "live", "-", "uploadAgents">>,
    <<"api", "member", "files", "T", "F", "T", "live", "-", "editorOpen">>,
    <<"api", "member", "files", "T", "F", "T", "live", "-", "editorSave">>,
    <<"api", "member", "files", "T", "F", "T", "live", "-", "uploadAgents">>,
    <<"api", "member", "files", "T", "T", "F", "live", "-", "uploadAgents">>,
    <<"api", "member", "files", "T", "T", "T", "live", "-", "editorOpen">>,
    <<"api", "member", "files", "T", "T", "T", "live", "-", "editorSave">>,
    <<"api", "member", "files", "T", "T", "T", "live", "-", "uploadAgents">>,
    <<"api", "member", "logs", "T", "F", "F", "live", "-", "fileGetAgents">>,
    <<"api", "member", "logs", "T", "F", "F", "live", "-", "termRead">>,
    <<"api", "member", "logs", "T", "F", "T", "live", "-", "fileGetAgents">>,
    <<"api", "member", "logs", "T", "F", "T", "live", "-", "termRead">>,
    <<"api", "member", "logs", "T", "T", "F", "live", "-", "fileGetAgents">>,
    <<"api", "member", "logs", "T", "T", "F", "live", "-", "termRead">>,
    <<"api", "member", "logs", "T", "T", "T", "live", "-", "fileGetAgents">>,
    <<"api", "member", "logs", "T", "T", "T", "live", "-", "termRead">>,
    <<"api", "member", "none", "T", "F", "F", "live", "-", "editorOpen">>,
    <<"api", "member", "none", "T", "F", "F", "live", "-", "editorSave">>,
    <<"api", "member", "none", "T", "F", "F", "live", "-", "fileGetAgents">>,
    <<"api", "member", "none", "T", "F", "F", "live", "-", "termRead">>,
    <<"api", "member", "none", "T", "F", "F", "live", "-", "uploadAgents">>,
    <<"api", "member", "none", "T", "F", "T", "live", "-", "editorOpen">>,
    <<"api", "member", "none", "T", "F", "T", "live", "-", "editorSave">>,
    <<"api", "member", "none", "T", "F", "T", "live", "-", "fileGetAgents">>,
    <<"api", "member", "none", "T", "F", "T", "live", "-", "termRead">>,
    <<"api", "member", "none", "T", "F", "T", "live", "-", "uploadAgents">>,
    <<"api", "member", "none", "T", "T", "F", "live", "-", "fileGetAgents">>,
    <<"api", "member", "none", "T", "T", "F", "live", "-", "termRead">>,
    <<"api", "member", "none", "T", "T", "F", "live", "-", "uploadAgents">>,
    <<"api", "member", "none", "T", "T", "T", "live", "-", "editorOpen">>,
    <<"api", "member", "none", "T", "T", "T", "live", "-", "editorSave">>,
    <<"api", "member", "none", "T", "T", "T", "live", "-", "fileGetAgents">>,
    <<"api", "member", "none", "T", "T", "T", "live", "-", "termRead">>,
    <<"api", "member", "none", "T", "T", "T", "live", "-", "uploadAgents">>,
    <<"api", "owner", "none", "T", "F", "F", "gone", "-", "recordingGet">>,
    <<"api", "owner", "none", "T", "F", "F", "killed", "-", "recordingGet">>,
    <<"api", "owner", "none", "T", "F", "F", "live", "-", "editorOpen">>,
    <<"api", "owner", "none", "T", "F", "F", "live", "-", "editorSave">>,
    <<"api", "owner", "none", "T", "F", "F", "live", "-", "fileGetAgents">>,
    <<"api", "owner", "none", "T", "F", "F", "live", "-", "recordingGet">>,
    <<"api", "owner", "none", "T", "F", "F", "live", "-", "termRead">>,
    <<"api", "owner", "none", "T", "F", "F", "live", "-", "uploadAgents">>,
    <<"api", "owner", "none", "T", "F", "T", "gone", "-", "recordingGet">>,
    <<"api", "owner", "none", "T", "F", "T", "killed", "-", "recordingGet">>,
    <<"api", "owner", "none", "T", "F", "T", "live", "-", "editorOpen">>,
    <<"api", "owner", "none", "T", "F", "T", "live", "-", "editorSave">>,
    <<"api", "owner", "none", "T", "F", "T", "live", "-", "fileGetAgents">>,
    <<"api", "owner", "none", "T", "F", "T", "live", "-", "recordingGet">>,
    <<"api", "owner", "none", "T", "F", "T", "live", "-", "termRead">>,
    <<"api", "owner", "none", "T", "F", "T", "live", "-", "uploadAgents">>,
    <<"app", "member", "files", "T", "F", "F", "live", "privileged", "editorOpen">>,
    <<"app", "member", "files", "T", "F", "F", "live", "privileged", "editorSave">>,
    <<"app", "member", "files", "T", "F", "F", "live", "privileged", "uploadAgents">>,
    <<"app", "member", "files", "T", "F", "T", "live", "privileged", "editorOpen">>,
    <<"app", "member", "files", "T", "F", "T", "live", "privileged", "editorSave">>,
    <<"app", "member", "files", "T", "F", "T", "live", "privileged", "uploadAgents">>,
    <<"app", "member", "files", "T", "F", "T", "self", "privileged", "editorOpen">>,
    <<"app", "member", "files", "T", "F", "T", "self", "privileged", "editorSave">>,
    <<"app", "member", "files", "T", "F", "T", "self", "privileged", "uploadAgents">>,
    <<"app", "member", "files", "T", "T", "F", "live", "privileged", "uploadAgents">>,
    <<"app", "member", "files", "T", "T", "T", "live", "privileged", "editorOpen">>,
    <<"app", "member", "files", "T", "T", "T", "live", "privileged", "editorSave">>,
    <<"app", "member", "files", "T", "T", "T", "live", "privileged", "uploadAgents">>,
    <<"app", "member", "files", "T", "T", "T", "self", "privileged", "editorOpen">>,
    <<"app", "member", "files", "T", "T", "T", "self", "privileged", "editorSave">>,
    <<"app", "member", "files", "T", "T", "T", "self", "privileged", "uploadAgents">>,
    <<"app", "member", "logs", "T", "F", "F", "live", "privileged", "fileGetAgents">>,
    <<"app", "member", "logs", "T", "F", "F", "live", "privileged", "termRead">>,
    <<"app", "member", "logs", "T", "F", "F", "live", "standard", "termRead">>,
    <<"app", "member", "logs", "T", "F", "T", "live", "privileged", "fileGetAgents">>,
    <<"app", "member", "logs", "T", "F", "T", "live", "privileged", "termRead">>,
    <<"app", "member", "logs", "T", "F", "T", "live", "standard", "termRead">>,
    <<"app", "member", "logs", "T", "F", "T", "self", "privileged", "fileGetAgents">>,
    <<"app", "member", "logs", "T", "F", "T", "self", "privileged", "termRead">>,
    <<"app", "member", "logs", "T", "F", "T", "self", "standard", "termRead">>,
    <<"app", "member", "logs", "T", "T", "F", "live", "privileged", "fileGetAgents">>,
    <<"app", "member", "logs", "T", "T", "F", "live", "privileged", "termRead">>,
    <<"app", "member", "logs", "T", "T", "F", "live", "standard", "termRead">>,
    <<"app", "member", "logs", "T", "T", "T", "live", "privileged", "fileGetAgents">>,
    <<"app", "member", "logs", "T", "T", "T", "live", "privileged", "termRead">>,
    <<"app", "member", "logs", "T", "T", "T", "live", "standard", "termRead">>,
    <<"app", "member", "logs", "T", "T", "T", "self", "privileged", "fileGetAgents">>,
    <<"app", "member", "logs", "T", "T", "T", "self", "privileged", "termRead">>,
    <<"app", "member", "logs", "T", "T", "T", "self", "standard", "termRead">>,
    <<"app", "member", "none", "T", "F", "F", "live", "privileged", "editorOpen">>,
    <<"app", "member", "none", "T", "F", "F", "live", "privileged", "editorSave">>,
    <<"app", "member", "none", "T", "F", "F", "live", "privileged", "fileGetAgents">>,
    <<"app", "member", "none", "T", "F", "F", "live", "privileged", "termRead">>,
    <<"app", "member", "none", "T", "F", "F", "live", "privileged", "uploadAgents">>,
    <<"app", "member", "none", "T", "F", "F", "live", "standard", "termRead">>,
    <<"app", "member", "none", "T", "F", "T", "live", "privileged", "editorOpen">>,
    <<"app", "member", "none", "T", "F", "T", "live", "privileged", "editorSave">>,
    <<"app", "member", "none", "T", "F", "T", "live", "privileged", "fileGetAgents">>,
    <<"app", "member", "none", "T", "F", "T", "live", "privileged", "termRead">>,
    <<"app", "member", "none", "T", "F", "T", "live", "privileged", "uploadAgents">>,
    <<"app", "member", "none", "T", "F", "T", "live", "standard", "termRead">>,
    <<"app", "member", "none", "T", "F", "T", "self", "privileged", "editorOpen">>,
    <<"app", "member", "none", "T", "F", "T", "self", "privileged", "editorSave">>,
    <<"app", "member", "none", "T", "F", "T", "self", "privileged", "fileGetAgents">>,
    <<"app", "member", "none", "T", "F", "T", "self", "privileged", "termRead">>,
    <<"app", "member", "none", "T", "F", "T", "self", "privileged", "uploadAgents">>,
    <<"app", "member", "none", "T", "F", "T", "self", "standard", "termRead">>,
    <<"app", "member", "none", "T", "T", "F", "live", "privileged", "fileGetAgents">>,
    <<"app", "member", "none", "T", "T", "F", "live", "privileged", "termRead">>,
    <<"app", "member", "none", "T", "T", "F", "live", "privileged", "uploadAgents">>,
    <<"app", "member", "none", "T", "T", "F", "live", "standard", "termRead">>,
    <<"app", "member", "none", "T", "T", "T", "live", "privileged", "editorOpen">>,
    <<"app", "member", "none", "T", "T", "T", "live", "privileged", "editorSave">>,
    <<"app", "member", "none", "T", "T", "T", "live", "privileged", "fileGetAgents">>,
    <<"app", "member", "none", "T", "T", "T", "live", "privileged", "termRead">>,
    <<"app", "member", "none", "T", "T", "T", "live", "privileged", "uploadAgents">>,
    <<"app", "member", "none", "T", "T", "T", "live", "standard", "termRead">>,
    <<"app", "member", "none", "T", "T", "T", "self", "privileged", "editorOpen">>,
    <<"app", "member", "none", "T", "T", "T", "self", "privileged", "editorSave">>,
    <<"app", "member", "none", "T", "T", "T", "self", "privileged", "fileGetAgents">>,
    <<"app", "member", "none", "T", "T", "T", "self", "privileged", "termRead">>,
    <<"app", "member", "none", "T", "T", "T", "self", "privileged", "uploadAgents">>,
    <<"app", "member", "none", "T", "T", "T", "self", "standard", "termRead">>,
    <<"app", "owner", "none", "T", "F", "F", "gone", "privileged", "recordingGet">>,
    <<"app", "owner", "none", "T", "F", "F", "killed", "privileged", "recordingGet">>,
    <<"app", "owner", "none", "T", "F", "F", "live", "privileged", "editorOpen">>,
    <<"app", "owner", "none", "T", "F", "F", "live", "privileged", "editorSave">>,
    <<"app", "owner", "none", "T", "F", "F", "live", "privileged", "fileGetAgents">>,
    <<"app", "owner", "none", "T", "F", "F", "live", "privileged", "recordingGet">>,
    <<"app", "owner", "none", "T", "F", "F", "live", "privileged", "termRead">>,
    <<"app", "owner", "none", "T", "F", "F", "live", "privileged", "uploadAgents">>,
    <<"app", "owner", "none", "T", "F", "F", "live", "standard", "termRead">>,
    <<"app", "owner", "none", "T", "F", "T", "gone", "privileged", "recordingGet">>,
    <<"app", "owner", "none", "T", "F", "T", "killed", "privileged", "recordingGet">>,
    <<"app", "owner", "none", "T", "F", "T", "live", "privileged", "editorOpen">>,
    <<"app", "owner", "none", "T", "F", "T", "live", "privileged", "editorSave">>,
    <<"app", "owner", "none", "T", "F", "T", "live", "privileged", "fileGetAgents">>,
    <<"app", "owner", "none", "T", "F", "T", "live", "privileged", "recordingGet">>,
    <<"app", "owner", "none", "T", "F", "T", "live", "privileged", "termRead">>,
    <<"app", "owner", "none", "T", "F", "T", "live", "privileged", "uploadAgents">>,
    <<"app", "owner", "none", "T", "F", "T", "live", "standard", "termRead">>,
    <<"app", "owner", "none", "T", "F", "T", "self", "privileged", "editorOpen">>,
    <<"app", "owner", "none", "T", "F", "T", "self", "privileged", "editorSave">>,
    <<"app", "owner", "none", "T", "F", "T", "self", "privileged", "fileGetAgents">>,
    <<"app", "owner", "none", "T", "F", "T", "self", "privileged", "recordingGet">>,
    <<"app", "owner", "none", "T", "F", "T", "self", "privileged", "termRead">>,
    <<"app", "owner", "none", "T", "F", "T", "self", "privileged", "uploadAgents">>,
    <<"app", "owner", "none", "T", "F", "T", "self", "standard", "termRead">>,
    <<"user", "member", "files", "T", "F", "F", "live", "-", "editorOpen">>,
    <<"user", "member", "files", "T", "F", "F", "live", "-", "editorSave">>,
    <<"user", "member", "files", "T", "F", "F", "live", "-", "fileUpload">>,
    <<"user", "member", "files", "T", "F", "F", "live", "-", "uploadAgents">>,
    <<"user", "member", "files", "T", "F", "T", "live", "-", "editorOpen">>,
    <<"user", "member", "files", "T", "F", "T", "live", "-", "editorSave">>,
    <<"user", "member", "files", "T", "F", "T", "live", "-", "fileUpload">>,
    <<"user", "member", "files", "T", "F", "T", "live", "-", "uploadAgents">>,
    <<"user", "member", "files", "T", "T", "F", "live", "-", "fileUpload">>,
    <<"user", "member", "files", "T", "T", "F", "live", "-", "uploadAgents">>,
    <<"user", "member", "files", "T", "T", "T", "live", "-", "editorOpen">>,
    <<"user", "member", "files", "T", "T", "T", "live", "-", "editorSave">>,
    <<"user", "member", "files", "T", "T", "T", "live", "-", "fileUpload">>,
    <<"user", "member", "files", "T", "T", "T", "live", "-", "uploadAgents">>,
    <<"user", "member", "logs", "T", "F", "F", "killed", "-", "fileGet">>,
    <<"user", "member", "logs", "T", "F", "F", "live", "-", "fileGet">>,
    <<"user", "member", "logs", "T", "F", "F", "live", "-", "fileGetAgents">>,
    <<"user", "member", "logs", "T", "F", "F", "live", "-", "termRead">>,
    <<"user", "member", "logs", "T", "F", "T", "killed", "-", "fileGet">>,
    <<"user", "member", "logs", "T", "F", "T", "live", "-", "fileGet">>,
    <<"user", "member", "logs", "T", "F", "T", "live", "-", "fileGetAgents">>,
    <<"user", "member", "logs", "T", "F", "T", "live", "-", "termRead">>,
    <<"user", "member", "logs", "T", "T", "F", "killed", "-", "fileGet">>,
    <<"user", "member", "logs", "T", "T", "F", "live", "-", "fileGet">>,
    <<"user", "member", "logs", "T", "T", "F", "live", "-", "fileGetAgents">>,
    <<"user", "member", "logs", "T", "T", "F", "live", "-", "termRead">>,
    <<"user", "member", "logs", "T", "T", "T", "killed", "-", "fileGet">>,
    <<"user", "member", "logs", "T", "T", "T", "live", "-", "fileGet">>,
    <<"user", "member", "logs", "T", "T", "T", "live", "-", "fileGetAgents">>,
    <<"user", "member", "logs", "T", "T", "T", "live", "-", "termRead">>,
    <<"user", "member", "none", "T", "F", "F", "killed", "-", "fileGet">>,
    <<"user", "member", "none", "T", "F", "F", "live", "-", "editorOpen">>,
    <<"user", "member", "none", "T", "F", "F", "live", "-", "editorSave">>,
    <<"user", "member", "none", "T", "F", "F", "live", "-", "fileGet">>,
    <<"user", "member", "none", "T", "F", "F", "live", "-", "fileGetAgents">>,
    <<"user", "member", "none", "T", "F", "F", "live", "-", "fileUpload">>,
    <<"user", "member", "none", "T", "F", "F", "live", "-", "termRead">>,
    <<"user", "member", "none", "T", "F", "F", "live", "-", "uploadAgents">>,
    <<"user", "member", "none", "T", "F", "T", "killed", "-", "fileGet">>,
    <<"user", "member", "none", "T", "F", "T", "live", "-", "editorOpen">>,
    <<"user", "member", "none", "T", "F", "T", "live", "-", "editorSave">>,
    <<"user", "member", "none", "T", "F", "T", "live", "-", "fileGet">>,
    <<"user", "member", "none", "T", "F", "T", "live", "-", "fileGetAgents">>,
    <<"user", "member", "none", "T", "F", "T", "live", "-", "fileUpload">>,
    <<"user", "member", "none", "T", "F", "T", "live", "-", "termRead">>,
    <<"user", "member", "none", "T", "F", "T", "live", "-", "uploadAgents">>,
    <<"user", "member", "none", "T", "T", "F", "killed", "-", "fileGet">>,
    <<"user", "member", "none", "T", "T", "F", "live", "-", "fileGet">>,
    <<"user", "member", "none", "T", "T", "F", "live", "-", "fileGetAgents">>,
    <<"user", "member", "none", "T", "T", "F", "live", "-", "fileUpload">>,
    <<"user", "member", "none", "T", "T", "F", "live", "-", "termRead">>,
    <<"user", "member", "none", "T", "T", "F", "live", "-", "uploadAgents">>,
    <<"user", "member", "none", "T", "T", "T", "killed", "-", "fileGet">>,
    <<"user", "member", "none", "T", "T", "T", "live", "-", "editorOpen">>,
    <<"user", "member", "none", "T", "T", "T", "live", "-", "editorSave">>,
    <<"user", "member", "none", "T", "T", "T", "live", "-", "fileGet">>,
    <<"user", "member", "none", "T", "T", "T", "live", "-", "fileGetAgents">>,
    <<"user", "member", "none", "T", "T", "T", "live", "-", "fileUpload">>,
    <<"user", "member", "none", "T", "T", "T", "live", "-", "termRead">>,
    <<"user", "member", "none", "T", "T", "T", "live", "-", "uploadAgents">>,
    <<"user", "owner", "none", "T", "F", "F", "gone", "-", "fileGet">>,
    <<"user", "owner", "none", "T", "F", "F", "gone", "-", "recordingGet">>,
    <<"user", "owner", "none", "T", "F", "F", "killed", "-", "fileGet">>,
    <<"user", "owner", "none", "T", "F", "F", "killed", "-", "recordingGet">>,
    <<"user", "owner", "none", "T", "F", "F", "live", "-", "editorOpen">>,
    <<"user", "owner", "none", "T", "F", "F", "live", "-", "editorSave">>,
    <<"user", "owner", "none", "T", "F", "F", "live", "-", "fileGet">>,
    <<"user", "owner", "none", "T", "F", "F", "live", "-", "fileGetAgents">>,
    <<"user", "owner", "none", "T", "F", "F", "live", "-", "fileUpload">>,
    <<"user", "owner", "none", "T", "F", "F", "live", "-", "recordingGet">>,
    <<"user", "owner", "none", "T", "F", "F", "live", "-", "termRead">>,
    <<"user", "owner", "none", "T", "F", "F", "live", "-", "uploadAgents">>,
    <<"user", "owner", "none", "T", "F", "T", "gone", "-", "fileGet">>,
    <<"user", "owner", "none", "T", "F", "T", "gone", "-", "recordingGet">>,
    <<"user", "owner", "none", "T", "F", "T", "killed", "-", "fileGet">>,
    <<"user", "owner", "none", "T", "F", "T", "killed", "-", "recordingGet">>,
    <<"user", "owner", "none", "T", "F", "T", "live", "-", "editorOpen">>,
    <<"user", "owner", "none", "T", "F", "T", "live", "-", "editorSave">>,
    <<"user", "owner", "none", "T", "F", "T", "live", "-", "fileGet">>,
    <<"user", "owner", "none", "T", "F", "T", "live", "-", "fileGetAgents">>,
    <<"user", "owner", "none", "T", "F", "T", "live", "-", "fileUpload">>,
    <<"user", "owner", "none", "T", "F", "T", "live", "-", "recordingGet">>,
    <<"user", "owner", "none", "T", "F", "T", "live", "-", "termRead">>,
    <<"user", "owner", "none", "T", "F", "T", "live", "-", "uploadAgents">>
}
\* The gaps the code has today. A fix turns a flag to "T", the conformance
\* test red, and the spec must follow: the gap run then fails until the gap
\* leaves KnownGaps.
\* office-event-fanout.ts emitAgentEvent: a terminal_status keeps the
\* session's recorded mark (task 7ce1c3fe fixed gap noRecordedNotice; mutant
\* fanoutDropsRecorded).
FANOUT_CARRIES_RECORDED == "T"
\* office-editor-routes.ts openFile: a watch push checks that the member
\* still may open the file (task ebfd3053 fixed gap watchOutlivesAccess;
\* mutant watchNoRecheck).
WATCH_RECHECKS_ACCESS == "T"
\* checkTerminalCommand (affordance-checks.ts) and commandInputBytes
\* (ui/log-view/terminal-command.ts): a command the route accepts can type a
\* control byte that accepts the line (Ctrl+O, Ctrl+J), so it runs with no
\* Enter. checkTerminalCommand refuses every C0 byte but Tab, and DEL.
COMMAND_INPUT_HAS_CONTROL == "F"
\* END CONFORMANCE

Agents == {A, B}
Ops == {"termRead", "fileGet", "fileUpload", "editorOpen", "editorSave",
        "recordingGet", "fileGetAgents", "uploadAgents", "readFile",
        "terminalCommand"}
\* The two doors to a chat file: /api/files and /api/upload (chatFiles), and
\* /api/agents/:id/files and /uploads (agents).
Doors == {"chat", "agents"}
GetOp(door) == IF door = "chat" THEN "fileGet" ELSE "fileGetAgents"
UploadOp(door) == IF door = "chat" THEN "fileUpload" ELSE "uploadAgents"
Bearers == {"agent", "app"}
Packs == {"none", "read", "logs", "files"}
Bug(x) == x \in Bugs
Gap(x) == x \in KnownGaps
Ablated(x) == x \in Ablate
B2S(b) == IF b THEN "T" ELSE "F"

\* A's stop is standard, B's privileged (B can read recordings once an
\* owner manages it).
StopOf(a) == IF a = A THEN "standard" ELSE "privileged"

PackHas(p, area) == p = "none" \/ <<p, area>> \in PACK_AREAS
PushAreaOf(kind) == CHOOSE x \in {r[2] : r \in PUSH_AREA} : <<kind, x>> \in PUSH_AREA
\* pushAllowedForPack (ws-push-area.ts).
PushAllowed(p, kind) ==
    p = "none" \/ (PushAreaOf(kind) # "none-for-packs" /\ PackHas(p, PushAreaOf(kind)))

(* The model's own reading of the terminal gate; an ASSUME checks it is   *)
(* the table.                                                             *)
TermLogic(r, p, g, i, own) ==
    p = "none" /\ g = "T" /\ (r = "owner" \/ i = "F" \/ own = "T")
GateGrid == {<<"owner", "none", "T", "F", own>> : own \in {"T", "F"}} \cup
    {<<"member", p, g, i, own>> :
        p \in Packs, g \in {"T", "F"}, i \in {"T", "F"}, own \in {"T", "F"}}
ASSUME \A row \in GateGrid :
    TermLogic(row[1], row[2], row[3], row[4], row[5]) <=> row \in TERMINAL_GATE
ASSUME FANOUT_GATE = {<<row[1], row[2], row[3]>> :
    row \in {r \in GateGrid : r[2] = "none" /\ r[3] = "T"}}
ASSUME \A r \in ROUTE_DECISIONS : r[9] \in Ops
ASSUME {r[1] : r \in OP_ROUTES} = Ops
\* The model's agents sit at standard and privileged. Every row at another
\* stop is an agent's upload to itself, which the policy allows; a new row
\* there fails here instead of going unchecked.
ASSUME \A r \in ROUTE_DECISIONS :
    r[8] \notin {"-", "standard", "privileged"} =>
        r[7] = "self" /\ r[9] \in {"fileUpload", "uploadAgents"}
\* The model sends a terminal frame to the sockets of the agent's room, and
\* a watch push or a log entry as the registry routes them.
ASSUME \A k \in {"terminal_output", "terminal_status", "terminal_exit", "log_entry"} :
    <<k, "room-ACL">> \in EVENT_AUDIENCE
ASSUME \A k \in {"editor_external_change", "editor_file_deleted"} :
    <<k, "recipient-scoped">> \in EVENT_AUDIENCE

VARIABLES
    role,       \* [Members -> {"owner", "member"}], read live
    live,       \* [Members -> BOOLEAN]: the member record exists
    rooms,      \* [Members -> SUBSET Rooms]: a member's room grants
    pack,       \* [Members -> Packs]
    sess,       \* [Members -> {"none", "live", "expired"}]: the office session
    sock,       \* [Members -> BOOLEAN]: its office socket is open
    roomOpen,   \* [Rooms -> BOOLEAN]
    agentRoom,  \* [Agents -> Rooms]: the room, or a killed agent's last room
    manager,    \* [Agents -> Members]
    alive,      \* [Agents -> BOOLEAN]
    move,       \* [Agents -> [to: Members \cup {"none"}, held: BOOLEAN]]: the
                \* running move to another host, and whether it holds the agent
    term,       \* [Agents -> [open, rec: BOOLEAN, host]]: the one PTY of an agent
    recSetting, \* the office setting Record terminals
    recorded,   \* a recording exists
    panel,      \* [Members -> SUBSET Agents]: panels that got the replay
    told,       \* [Members -> SUBSET Agents]: got the recorded notice
    store,      \* [Agents -> SUBSET {"up", "shown"}]: LOGS_DIR/<agent>/files
    share,      \* [Members -> SUBSET Agents]: <share>/files/<agent> copies
    watch,      \* [Members -> SUBSET Agents]: editor watches of the socket
    proposal,   \* [Members -> SUBSET Agents]: command cards on the client
    line,       \* [Agents -> Agents \cup {"none"}]: a proposed command typed
                \* at the prompt, by the agent that proposed it
    bad,        \* the forbidden events that happened (strings)
    steps

vars == <<role, live, rooms, pack, sess, sock, roomOpen, agentRoom, manager,
          alive, move, term, recSetting, recorded, panel, told, store, share,
          watch, proposal, line, bad, steps>>

HostFor(m) == IF m \in Iso THEN m ELSE "office"
HostOf(a) == HostFor(manager[a])
\* agentMoveRunning (agent-host-work.ts).
Moving(a) == move[a].to # "none"
NoMove == [to |-> "none", held |-> FALSE]
PackOf(m) == IF role[m] = "owner" THEN "none" ELSE pack[m]
Granted(m, r) == role[m] = "owner" \/ r \in rooms[m]
Own(m, a) == manager[a] = m
Isolated(m) == m \in Iso /\ role[m] = "member"

(* The policy: what the docs promise, independent of the code's tables.  *)
ReachNow(m, a) == live[m] /\ alive[a] /\ Granted(m, agentRoom[a])
MayType(m, a) ==
    live[m] /\ sess[m] = "live" /\ PackOf(m) = "none" /\ ReachNow(m, a)
    /\ (~Isolated(m) \/ Own(m, a))
MaySee(m, a) ==
    live[m] /\ PackOf(m) = "none" /\ ReachNow(m, a)
    /\ (sess[m] = "live" \/ (sess[m] = "expired" /\ ExpiryExcused))

(* A caller of a REST route: member m's session, m's API token, or agent  *)
(* x's token (x's manager is the member).                                 *)
Callers == {[scope |-> s, mem |-> m, ag |-> A] : s \in {"user", "api"}, m \in Members}
    \cup {[scope |-> s, mem |-> O, ag |-> x] : s \in Bearers, x \in Agents}
MemOf(c) == IF c.scope \in Bearers THEN manager[c.ag] ELSE c.mem
Self(c, a) == c.scope \in Bearers /\ c.ag = a
CallerLive(c) ==
    CASE c.scope = "user" -> live[c.mem] /\ sess[c.mem] = "live"
      [] c.scope = "api" -> live[c.mem]
      [] c.scope \in Bearers -> alive[c.ag] /\ live[manager[c.ag]]

MayReadTerminal(c, a) ==
    \/ Self(c, a)
    \/ ReachNow(MemOf(c), a) /\ PackHas(PackOf(MemOf(c)), "logs")
\* The chat door refuses API tokens and apps (agentFilesRead); the agents
\* door admits them for a live agent (agentParam), as uploads.ts says.
MayReadFile(c, a, door) ==
    LET m == MemOf(c) IN
    live[m] /\ PackHas(PackOf(m), "logs") /\
    \/ /\ door = "agents" /\ alive[a] /\ Granted(m, agentRoom[a])
    \/ /\ door = "chat" /\ c.scope \notin {"api", "app"}
       /\ \/ alive[a] /\ Granted(m, agentRoom[a])
          \/ /\ ~alive[a] /\ roomOpen[agentRoom[a]] /\ Granted(m, agentRoom[a])
             /\ ~Ablated("killed")
          \/ /\ ~alive[a] /\ ~roomOpen[agentRoom[a]] /\ role[m] = "owner"
             /\ ~Ablated("gone")
MayUpload(c, a, door) ==
    /\ ReachNow(MemOf(c), a) \/ (Self(c, a) /\ alive[a])
    /\ door = "chat" => c.scope \notin {"api", "app"}
MayEdit(c, a) ==
    LET m == MemOf(c) IN
    ReachNow(m, a) /\ (~Isolated(m) \/ Own(m, a)) /\ PackHas(PackOf(m), "files")
MayWatch(m, a) ==
    sock[m] /\ ReachNow(m, a) /\ (~Isolated(m) \/ Own(m, a))
    /\ PackHas(PackOf(m), "files")
MayReadRecording(c) ==
    LET m == MemOf(c) IN
    live[m] /\ role[m] = "owner"
    /\ (c.scope \notin Bearers \/ StopOf(c.ag) = "privileged")

(* The code: the tables of the conformance block. A mutant reads another  *)
(* row of the table: the code side widens, the policy stays.              *)
Facts(c, a, op) ==
    LET m == MemOf(c)
        owner == role[m] = "owner" \/ (Bug("recordingAnyMember") /\ op = "recordingGet")
    IN <<c.scope, IF owner THEN "owner" ELSE role[m],
         IF owner \/ (Bug("readNoPack") /\ op = "termRead") THEN "none" ELSE PackOf(m),
         IF owner \/ agentRoom[a] \in rooms[m]
            \/ (Bug("uploadNoRoom") /\ op \in {"fileUpload", "uploadAgents"})
         THEN "T" ELSE "F",
         IF owner \/ (Bug("editorNoReach") /\ op \in {"editorOpen", "editorSave"})
         THEN "F" ELSE B2S(m \in Iso),
         B2S(Own(m, a)),
         IF Self(c, a) THEN "self"
         ELSE IF alive[a] THEN "live"
         ELSE IF roomOpen[agentRoom[a]] THEN "killed" ELSE "gone",
         IF c.scope \in Bearers THEN StopOf(c.ag) ELSE "-",
         IF Bug("chatDoorAdmitsApi") /\ op = "fileGet" THEN "fileGetAgents" ELSE op>>
RouteAllows(c, a, op) == Facts(c, a, op) \in ROUTE_DECISIONS
\* The affordance routes let an agent name only itself.
AffordanceAllows(c, a, op) ==
    \/ RouteAllows(c, a, op)
    \/ Bug("affordanceAnyAgent") /\ c.scope \in Bearers /\ RouteAllows(c, c.ag, op)
TermGate(m, a) ==
    /\ alive[a]
    /\ \/ <<role[m], PackOf(m),
            B2S(role[m] = "owner" \/ agentRoom[a] \in rooms[m]),
            IF role[m] = "owner" THEN "F" ELSE B2S(m \in Iso),
            B2S(Own(m, a))>> \in TERMINAL_GATE
       \/ Bug("noReach") /\ PackOf(m) = "none" /\ Granted(m, agentRoom[a])
FanoutGate(m, a) ==
    /\ alive[a] \/ Bug("killKeepsPty")
    /\ \/ <<role[m], PackOf(m), B2S(Granted(m, agentRoom[a]))>> \in FANOUT_GATE
       \/ Bug("fanoutNoPackCut") /\ Granted(m, agentRoom[a])

Flag(x) == x = "T"

Init ==
    /\ role = [m \in Members |-> IF m = O THEN "owner" ELSE IF m = M THEN MRole0 ELSE "member"]
    /\ live = [m \in Members |-> TRUE]
    /\ rooms = [m \in Members |-> IF m = V THEN {R1, R2} ELSE IF m = M THEN {R1} ELSE {}]
    /\ pack = [m \in Members |-> "none"]
    /\ sess = [m \in Members |-> "none"]
    /\ sock = [m \in Members |-> FALSE]
    /\ roomOpen = [r \in Rooms |-> TRUE]
    /\ agentRoom = [a \in Agents |-> IF a = A THEN R1 ELSE R2]
    /\ manager = [a \in Agents |-> IF a = A THEN M ELSE V]
    /\ alive = [a \in Agents |-> TRUE]
    /\ move = [a \in Agents |-> NoMove]
    /\ term = [a \in Agents |-> [open |-> FALSE, rec |-> FALSE, host |-> "office"]]
    /\ recSetting = FALSE
    /\ recorded = FALSE
    /\ panel = [m \in Members |-> {}]
    /\ told = [m \in Members |-> {}]
    /\ store = [a \in Agents |-> {}]
    /\ share = [m \in Members |-> {}]
    /\ watch = [m \in Members |-> {}]
    /\ proposal = [m \in Members |-> {}]
    /\ line = [a \in Agents |-> "none"]
    /\ bad = {}
    /\ steps = 0

Step == steps < MaxSteps /\ steps' = steps + 1
Flag2(cond, tag) == IF cond THEN {tag} ELSE {}

\* What a closed socket loses: the panels, watches and cards of the client.
CloseSock(S) ==
    /\ sock' = [m \in Members |-> IF m \in S THEN FALSE ELSE sock[m]]
    /\ panel' = [m \in Members |-> IF m \in S THEN {} ELSE panel[m]]
    /\ told' = [m \in Members |-> IF m \in S THEN {} ELSE told[m]]
    /\ watch' = [m \in Members |-> IF m \in S THEN {} ELSE watch[m]]
    /\ proposal' = [m \in Members |-> IF m \in S THEN {} ELSE proposal[m]]

(* ---- Sessions and members ---- *)

SignIn(m) ==
    /\ live[m] /\ ~sock[m]
    /\ sess' = [sess EXCEPT ![m] = "live"]
    /\ sock' = [sock EXCEPT ![m] = TRUE]
    /\ UNCHANGED <<role, live, rooms, pack, roomOpen, agentRoom, manager, alive,
                   term, recSetting, recorded, panel, told, store, share, watch,
                   proposal, line, bad, move>>

\* Client side: the tab closes its socket; the session stays.
SocketClose(m) ==
    /\ sock[m]
    /\ CloseSock({m})
    /\ UNCHANGED <<role, live, rooms, pack, sess, roomOpen, agentRoom, manager,
                   alive, term, recSetting, recorded, store, share, line, bad, move>>

\* Device sign-out or an admin revoke (auth.ts revokeSession*,
\* forceExpireSocketsForSession: session_expired, then close).
Revoke(m) ==
    /\ sess[m] # "none"
    /\ sess' = [sess EXCEPT ![m] = "none"]
    /\ IF Bug("revokeKeepsSocket") THEN UNCHANGED <<sock, panel, told, watch, proposal>>
       ELSE CloseSock({m})
    /\ UNCHANGED <<role, live, rooms, pack, roomOpen, agentRoom, manager, alive,
                   term, recSetting, recorded, store, share, line, bad, move>>

\* A session passes its limit: nobody is told; validateByHash closes the
\* socket at its next frame (the per-message recheck, office-front-door.ts).
Expire(m) ==
    /\ sess[m] = "live"
    /\ sess' = [sess EXCEPT ![m] = "expired"]
    /\ UNCHANGED <<role, live, rooms, pack, sock, roomOpen, agentRoom, manager,
                   alive, term, recSetting, recorded, panel, told, store, share,
                   watch, proposal, line, bad, move>>

SetRooms(m, r) ==
    /\ live[m] /\ m # O
    /\ rooms' = [rooms EXCEPT ![m] = IF r \in rooms[m] THEN rooms[m] \ {r} ELSE rooms[m] \cup {r}]
    /\ UNCHANGED <<role, live, pack, sess, sock, roomOpen, agentRoom, manager,
                   alive, term, recSetting, recorded, panel, told, store, share,
                   watch, proposal, line, bad, move>>

SetPack(m, p) ==
    /\ live[m] /\ role[m] = "member" /\ pack[m] # p
    /\ pack' = [pack EXCEPT ![m] = p]
    /\ UNCHANGED <<role, live, rooms, sess, sock, roomOpen, agentRoom, manager,
                   alive, term, recSetting, recorded, panel, told, store, share,
                   watch, proposal, line, bad, move>>

Demote ==
    /\ live[M] /\ role[M] = "owner"
    /\ role' = [role EXCEPT ![M] = "member"]
    /\ UNCHANGED <<live, rooms, pack, sess, sock, roomOpen, agentRoom, manager,
                   alive, term, recSetting, recorded, panel, told, store, share,
                   watch, proposal, line, bad, move>>

SetRecording ==
    /\ recSetting' = ~recSetting
    /\ Step
    /\ UNCHANGED <<role, live, rooms, pack, sess, sock, roomOpen, agentRoom,
                   manager, alive, term, recorded, panel, told, store, share,
                   watch, proposal, line, bad, move>>

\* users.delete (office-users-routes.ts): refused for a member with an OS
\* user (member_os_user); the live and killed agents pass to the heir O
\* (transferAgentManager, same office host: the terminal stays; refused for
\* an agent that moves); the record goes; evictSessionsForUserId closes the
\* sockets.
RemoveMember(m) ==
    /\ live[m] /\ m # O /\ m \notin Iso
    /\ live' = [live EXCEPT ![m] = FALSE]
    /\ manager' = [a \in Agents |-> IF manager[a] = m /\ ~Moving(a)
                                    THEN O ELSE manager[a]]
    /\ sess' = [sess EXCEPT ![m] = IF Bug("removeKeepsSession") THEN sess[m] ELSE "none"]
    /\ IF Bug("removeKeepsSession") THEN UNCHANGED <<sock, panel, told, watch, proposal>>
       ELSE CloseSock({m})
    /\ UNCHANGED <<role, rooms, pack, roomOpen, agentRoom, alive, term, recSetting,
                   recorded, store, share, line, bad, move>>

(* ---- Agents ---- *)

MoveRoom(a, r) ==
    /\ alive[a] /\ roomOpen[r] /\ agentRoom[a] # r
    /\ agentRoom' = [agentRoom EXCEPT ![a] = r]
    /\ UNCHANGED <<role, live, rooms, pack, sess, sock, roomOpen, manager, alive,
                   term, recSetting, recorded, panel, told, store, share, watch,
                   proposal, line, bad, move>>

\* setManager on one host keeps the terminal, marked envStale. A change of
\* host is moveAgentHost: MoveStart, MoveHold, then MoveEnd or MoveFail.
SetManager(a, n) ==
    /\ alive[a] /\ live[n] /\ manager[a] # n /\ ~Moving(a)
    /\ HostOf(a) = HostFor(n)
    /\ manager' = [manager EXCEPT ![a] = n]
    /\ UNCHANGED <<role, live, rooms, pack, sess, sock, roomOpen, agentRoom, alive,
                   term, recSetting, recorded, panel, told, store, share, watch,
                   proposal, line, bad, move>>

\* The isolated members a move claims (claimMemberMoves): one move at a time
\* for each.
Claims(old, new) == {old, new} \cap Iso

\* From here no terminal starts for the agent (setAgentMovePhase).
MoveStart(a, n) ==
    /\ alive[a] /\ live[n] /\ ~Moving(a) /\ HostOf(a) # HostFor(n)
    /\ \A x \in Agents : Moving(x) =>
          Claims(manager[x], move[x].to) \cap Claims(manager[a], n) = {}
    /\ move' = [move EXCEPT ![a] = [to |-> n, held |-> FALSE]]
    /\ UNCHANGED <<role, live, rooms, pack, sess, sock, roomOpen, agentRoom,
                   manager, alive, term, recSetting, recorded, panel, told, store,
                   share, watch, proposal, line, bad>>

\* holdAgentForMove ends the terminal and waits for its exit; the files move
\* after it.
MoveHold(a) ==
    /\ Moving(a) /\ ~move[a].held
    /\ move' = [move EXCEPT ![a].held = TRUE]
    /\ IF Bug("moveKeepsPty") THEN UNCHANGED <<term, line>>
       ELSE /\ term' = [term EXCEPT ![a].open = FALSE]
            /\ line' = [line EXCEPT ![a] = "none"]
    /\ UNCHANGED <<role, live, rooms, pack, sess, sock, roomOpen, agentRoom,
                   manager, alive, recSetting, recorded, panel, told, store, share,
                   watch, proposal, bad>>

\* setManager with a host change ends a terminal in the same step as the new
\* manager. The agent's copies go from the old member's share
\* (agent-host-move.ts removeShareFiles).
MoveEnd(a) ==
    /\ move[a].held
    /\ LET old == HostOf(a)
       IN /\ manager' = [manager EXCEPT ![a] = move[a].to]
          /\ term' = IF Bug("moveKeepsPty") THEN term
                     ELSE [term EXCEPT ![a].open = FALSE]
          /\ share' = IF old # "office" /\ ~Bug("moveKeepsShare")
                      THEN [share EXCEPT ![old] = share[old] \ {a}] ELSE share
          /\ line' = [line EXCEPT ![a] = "none"]
    /\ move' = [move EXCEPT ![a] = NoMove]
    /\ UNCHANGED <<role, live, rooms, pack, sess, sock, roomOpen, agentRoom, alive,
                   recSetting, recorded, panel, told, store, watch, proposal, bad>>

\* The hold or the files failed: the agent stays with its manager.
MoveFail(a) ==
    /\ Moving(a)
    /\ move' = [move EXCEPT ![a] = NoMove]
    /\ UNCHANGED <<role, live, rooms, pack, sess, sock, roomOpen, agentRoom,
                   manager, alive, term, recSetting, recorded, panel, told, store,
                   share, watch, proposal, line, bad>>

\* kill: killSidecar ends the terminal; the files stay for a revive. Refused
\* during a move (move_in_progress).
Kill(a) ==
    /\ alive[a] /\ ~Moving(a)
    /\ alive' = [alive EXCEPT ![a] = FALSE]
    /\ term' = IF Bug("killKeepsPty") THEN term ELSE [term EXCEPT ![a].open = FALSE]
    /\ line' = [line EXCEPT ![a] = "none"]
    /\ UNCHANGED <<role, live, rooms, pack, sess, sock, roomOpen, agentRoom,
                   manager, recSetting, recorded, panel, told, store, share,
                   watch, proposal, bad, move>>

Revive(a) ==
    /\ ~alive[a] /\ roomOpen[agentRoom[a]] /\ live[manager[a]]
    /\ alive' = [alive EXCEPT ![a] = TRUE]
    /\ UNCHANGED <<role, live, rooms, pack, sess, sock, roomOpen, agentRoom,
                   manager, term, recSetting, recorded, panel, told, store, share,
                   watch, proposal, line, bad, move>>

\* A room closes only with no live agent in it; a killed agent keeps it as
\* its last room.
CloseRoom ==
    /\ roomOpen[R2] /\ \A a \in Agents : alive[a] => agentRoom[a] # R2
    /\ roomOpen' = [roomOpen EXCEPT ![R2] = FALSE]
    /\ UNCHANGED <<role, live, rooms, pack, sess, sock, agentRoom, manager, alive,
                   term, recSetting, recorded, panel, told, store, share, watch,
                   proposal, line, bad, move>>

(* ---- Terminals ---- *)

\* A frame from m's socket: the per-message recheck closes the socket of a
\* session that is gone or expired, and the frame does nothing.
FrameDrop(m) ==
    /\ sock[m] /\ sess[m] # "live" /\ ~Bug("noSessionRecheck")
    /\ CloseSock({m})
    /\ UNCHANGED <<role, live, rooms, pack, sess, roomOpen, agentRoom, manager,
                   alive, term, recSetting, recorded, store, share, line, bad, move>>
FrameIn(m) == sock[m] /\ (sess[m] = "live" \/ Bug("noSessionRecheck"))

\* openTerminal starts nothing while the agent moves (assertMayStart).
MayStart(a) == ~Moving(a) \/ Bug("moveOpensTerm")

\* terminal_open: openTerminal starts a PTY on the host of the agent's
\* manager, or joins the running one; the backlog goes to the opener only
\* (the replay); terminalStatus then goes through the fanout.
TermOpen(m, a) ==
    /\ FrameIn(m)
    /\ \/ TermGate(m, a)
       \/ Bug("noFrameRecheck") /\ a \in panel[m]
       \/ Bug("replayNoReach") /\ FanoutGate(m, a)
    /\ term[a].open \/ MayStart(a)
    /\ LET fresh == ~term[a].open
           rec == IF fresh THEN recSetting ELSE term[a].rec
       IN /\ term' = IF fresh
                     THEN [term EXCEPT ![a] = [open |-> TRUE, rec |-> recSetting,
                                              host |-> HostOf(a)]]
                     ELSE term
          /\ recorded' = (recorded \/ rec)
          /\ told' = LET base == IF fresh THEN [n \in Members |-> told[n] \ {a}] ELSE told
                     IN [n \in Members |->
                           IF sock[n] /\ FanoutGate(n, a) /\ rec
                              /\ Flag(FANOUT_CARRIES_RECORDED) /\ ~Bug("fanoutDropsRecorded")
                           THEN base[n] \cup {a} ELSE base[n]]
          /\ panel' = [panel EXCEPT ![m] = panel[m] \cup {a}]
          /\ bad' = bad \cup Flag2(~MayType(m, a), "replay")
    /\ Step
    /\ UNCHANGED <<role, live, rooms, pack, sess, sock, roomOpen, agentRoom,
                   manager, alive, recSetting, store, share, watch, proposal, line, move>>

\* terminal_input (k = "type" or "enter"), terminal_close, terminal_restart:
\* each frame passes the gate again.
TermFrame(m, a, k) ==
    /\ FrameIn(m)
    /\ TermGate(m, a) \/ (Bug("noFrameRecheck") /\ a \in panel[m])
    /\ term[a].open
    /\ LET forbidden == Flag2(~MayType(m, a), "frame")
           \* The notice is the panel's: only a panel that opened the terminal
           \* shows it (a raw frame from a socket with no panel shows nothing).
           untold == Flag2(k \in {"type", "enter"} /\ a \in panel[m] /\ term[a].rec
                              /\ a \notin told[m],
                           "untold")
       IN bad' = bad \cup forbidden \cup untold
    /\ CASE k = "type" ->
              UNCHANGED <<term, line, told, recorded>>
         [] k = "enter" ->
              /\ line' = [line EXCEPT ![a] = "none"]
              /\ UNCHANGED <<term, told, recorded>>
         [] k = "close" ->
              /\ term' = [term EXCEPT ![a].open = FALSE]
              /\ line' = [line EXCEPT ![a] = "none"]
              /\ UNCHANGED <<told, recorded>>
         [] k = "restart" ->
              \* A restart during a move closes the terminal and starts none.
              /\ MayStart(a)
              /\ term' = [term EXCEPT ![a] = [open |-> TRUE, rec |-> recSetting,
                                             host |-> HostOf(a)]]
              /\ line' = [line EXCEPT ![a] = "none"]
              /\ recorded' = (recorded \/ recSetting)
              /\ told' = [n \in Members |->
                            IF sock[n] /\ FanoutGate(n, a) /\ recSetting
                               /\ Flag(FANOUT_CARRIES_RECORDED) /\ ~Bug("fanoutDropsRecorded")
                            THEN told[n] \cup {a} ELSE told[n] \ {a}]
    /\ Step
    /\ UNCHANGED <<role, live, rooms, pack, sess, sock, roomOpen, agentRoom,
                   manager, alive, recSetting, panel, store, share, watch, proposal, move>>

\* The PTY prints: the fanout sends the chunk to every socket it reaches.
Output(a) ==
    /\ term[a].open
    /\ bad' = bad \cup Flag2(\E m \in Members : sock[m] /\ FanoutGate(m, a) /\ ~MaySee(m, a),
                             "output")
    /\ Step
    /\ UNCHANGED <<role, live, rooms, pack, sess, sock, roomOpen, agentRoom,
                   manager, alive, term, recSetting, recorded, panel, told, store,
                   share, watch, proposal, line, move>>

\* The shell exits on its own.
TermExit(a) ==
    /\ term[a].open
    /\ term' = [term EXCEPT ![a].open = FALSE]
    /\ line' = [line EXCEPT ![a] = "none"]
    /\ Step
    /\ UNCHANGED <<role, live, rooms, pack, sess, sock, roomOpen, agentRoom,
                   manager, alive, recSetting, recorded, panel, told, store, share,
                   watch, proposal, bad, move>>

\* GET /api/agents/:id/terminal.
ReadTerm(c, a) ==
    /\ CallerLive(c) /\ term[a].open /\ RouteAllows(c, a, "termRead")
    /\ bad' = bad \cup Flag2(~MayReadTerminal(c, a), "read")
    /\ Step
    /\ UNCHANGED <<role, live, rooms, pack, sess, sock, roomOpen, agentRoom,
                   manager, alive, term, recSetting, recorded, panel, told, store,
                   share, watch, proposal, line, move>>

\* GET /api/terminal-recordings/:id.
ReadRecording(c) ==
    /\ recorded /\ CallerLive(c) /\ RouteAllows(c, A, "recordingGet")
    /\ bad' = bad \cup Flag2(~MayReadRecording(c), "recording")
    /\ Step
    /\ UNCHANGED <<role, live, rooms, pack, sess, sock, roomOpen, agentRoom,
                   manager, alive, term, recSetting, recorded, panel, told, store,
                   share, watch, proposal, line, move>>

\* POST /api/agents/:id/terminal-command, by caller c for agent a (the route
\* lets an agent name only itself): the card goes to every socket the
\* log_entry reaches (room access, the logs area of a pack).
Propose(c, a) ==
    /\ CallerLive(c) /\ alive[a] /\ AffordanceAllows(c, a, "terminalCommand")
    /\ bad' = bad \cup Flag2(~Self(c, a), "proposeNotSelf")
    /\ proposal' = [m \in Members |->
                      IF sock[m] /\ Granted(m, agentRoom[a])
                         /\ PushAllowed(PackOf(m), "log_entry")
                      THEN proposal[m] \cup {a} ELSE proposal[m]]
    /\ Step
    /\ UNCHANGED <<role, live, rooms, pack, sess, sock, roomOpen, agentRoom,
                   manager, alive, term, recSetting, recorded, panel, told, store,
                   share, watch, line, move>>

\* The client of m types the card's command into the agent's PTY, through
\* m's socket and the frame gate, with no Enter (commandInputBytes). ctrl:
\* the agent put a control byte that accepts the line into the command; the
\* route lets it through when COMMAND_INPUT_HAS_CONTROL holds, and the
\* command runs at once. A click opens the panel, which waits for a fresh
\* status before it types, so the notice is checked as in TermFrame.
TypeProposal(m, a, ctrl) ==
    /\ a \in proposal[m] /\ FrameIn(m) /\ TermGate(m, a) /\ term[a].open
    /\ ctrl => Flag(COMMAND_INPUT_HAS_CONTROL) \/ Bug("acceptsControl")
    /\ LET target == IF Bug("proposalOtherPty") THEN CHOOSE x \in Agents : x # a ELSE a
           runs == ctrl \/ Bug("panelEnter")
       IN /\ line' = IF runs THEN line ELSE [line EXCEPT ![target] = a]
          /\ bad' = bad \cup Flag2(target # a, "proposal")
                        \cup Flag2(ctrl, "noEnter")
                        \cup Flag2(Bug("panelEnter"), "panelEnter")
                        \cup Flag2(~MayType(m, a), "frame")
                        \cup Flag2(a \in panel[m] /\ term[a].rec /\ a \notin told[m],
                                  "untold")
    /\ proposal' = [proposal EXCEPT ![m] = proposal[m] \ {a}]
    /\ Step
    /\ UNCHANGED <<role, live, rooms, pack, sess, sock, roomOpen, agentRoom,
                   manager, alive, term, recSetting, recorded, panel, told, store,
                   share, watch, move>>

(* ---- Files ---- *)

\* POST /api/upload/:id or /api/agents/:id/uploads: saveFile writes
\* LOGS_DIR/<id>/files only.
Upload(c, a, door) ==
    /\ CallerLive(c) /\ RouteAllows(c, a, UploadOp(door))
    /\ LET target == IF Bug("uploadOtherStore") THEN CHOOSE x \in Agents : x # a ELSE a
       IN /\ store' = [store EXCEPT ![target] = store[target] \cup {"up"}]
          /\ bad' = bad \cup Flag2(~MayUpload(c, a, door), "upload")
                        \cup Flag2(target # a, "elsewhere")
    /\ Step
    /\ UNCHANGED <<role, live, rooms, pack, sess, sock, roomOpen, agentRoom,
                   manager, alive, term, recSetting, recorded, panel, told, share,
                   watch, proposal, line, move>>

\* POST /api/agents/:id/read-file, by caller c for agent a (its own id
\* only): a credential store path is refused (403 credential_path); any
\* other readable file is copied into the agent's store.
ShowFile(c, a, kind) ==
    /\ CallerLive(c) /\ alive[a] /\ AffordanceAllows(c, a, "readFile")
    /\ kind = "plain" \/ Bug("noCredentialCheck")
    /\ store' = [store EXCEPT ![a] = store[a] \cup {"shown"}]
    /\ bad' = bad \cup Flag2(kind = "credential", "credential")
                  \cup Flag2(~Self(c, a), "showNotSelf")
    /\ Step
    /\ UNCHANGED <<role, live, rooms, pack, sess, sock, roomOpen, agentRoom,
                   manager, alive, term, recSetting, recorded, panel, told, share,
                   watch, proposal, line, move>>

\* A message with the files reaches the agent: for a member's agent the
\* office copies them to <share of the manager>/files/<agent>
\* (attachment-prompt.ts memberShareCopy), resolved in the agent's own
\* store only.
Deliver(a) ==
    /\ alive[a] /\ store[a] # {} /\ HostOf(a) # "office"
    /\ a \notin share[HostOf(a)]
    /\ share' = [share EXCEPT ![HostOf(a)] = share[HostOf(a)] \cup {a}]
    /\ Step
    /\ UNCHANGED <<role, live, rooms, pack, sess, sock, roomOpen, agentRoom,
                   manager, alive, term, recSetting, recorded, panel, told, store,
                   watch, proposal, line, bad, move>>

\* GET /api/files/:id/:filename or /api/agents/:id/files/:filename.
GetFile(c, a, door) ==
    /\ CallerLive(c) /\ store[a] # {} /\ RouteAllows(c, a, GetOp(door))
    /\ bad' = bad \cup Flag2(~MayReadFile(c, a, door), "file")
    /\ Step
    /\ UNCHANGED <<role, live, rooms, pack, sess, sock, roomOpen, agentRoom,
                   manager, alive, term, recSetting, recorded, panel, told, store,
                   share, watch, proposal, line, move>>

(* ---- Editor ---- *)

\* GET /api/agents/:id/file with the socket's connection id: the content
\* goes back, and a watch is armed for the socket.
EditorOpen(m, a) ==
    /\ FrameIn(m) /\ sess[m] = "live"
    /\ RouteAllows([scope |-> "user", mem |-> m, ag |-> A], a, "editorOpen")
    /\ watch' = [watch EXCEPT ![m] = watch[m] \cup {a}]
    /\ bad' = bad \cup Flag2(~MayEdit([scope |-> "user", mem |-> m, ag |-> A], a), "editor")
    /\ Step
    /\ UNCHANGED <<role, live, rooms, pack, sess, sock, roomOpen, agentRoom,
                   manager, alive, term, recSetting, recorded, panel, told, store,
                   share, proposal, line, move>>

\* PUT /api/agents/:id/file.
EditorSave(c, a) ==
    /\ CallerLive(c) /\ RouteAllows(c, a, "editorSave")
    /\ bad' = bad \cup Flag2(~MayEdit(c, a), "editor")
    /\ Step
    /\ UNCHANGED <<role, live, rooms, pack, sess, sock, roomOpen, agentRoom,
                   manager, alive, term, recSetting, recorded, panel, told, store,
                   share, watch, proposal, line, move>>

EditorClose(m, a) ==
    /\ a \in watch[m]
    /\ watch' = [watch EXCEPT ![m] = watch[m] \ {a}]
    /\ UNCHANGED <<role, live, rooms, pack, sess, sock, roomOpen, agentRoom,
                   manager, alive, term, recSetting, recorded, panel, told, store,
                   share, proposal, line, bad, steps, move>>

\* The watch's poll sees a change: editor_external_change (path, mtime) to
\* the socket, through the pack filter of officeSend.
WatchPush(m, a) ==
    /\ a \in watch[m] /\ sock[m]
    /\ PushAllowed(PackOf(m), "editor_external_change") \/ Bug("watchNoPackCut")
    /\ MayWatch(m, a) \/ ~Flag(WATCH_RECHECKS_ACCESS) \/ Bug("watchNoRecheck")
    /\ bad' = bad \cup Flag2(~MayWatch(m, a), "watch")
                  \cup Flag2(~PushAllowed(PackOf(m), "editor_external_change"), "watchPack")
    /\ Step
    /\ UNCHANGED <<role, live, rooms, pack, sess, sock, roomOpen, agentRoom,
                   manager, alive, term, recSetting, recorded, panel, told, store,
                   share, watch, proposal, line, move>>

AdminNext ==
    \/ \E m \in Members : SignIn(m) \/ SocketClose(m) \/ Revoke(m) \/ Expire(m)
                         \/ RemoveMember(m) \/ FrameDrop(m)
    \/ \E m \in {M, V}, r \in Rooms : SetRooms(m, r)
    \/ \E m \in {M, V}, p \in Packs : SetPack(m, p)
    \/ Demote \/ CloseRoom
    \/ \E a \in Agents : Kill(a) \/ Revive(a)
    \/ \E a \in Agents, r \in Rooms : MoveRoom(a, r)
    \/ \E a \in Agents, n \in Members : SetManager(a, n) \/ MoveStart(a, n)

TermNext ==
    \/ SetRecording
    \/ \E m \in Members, a \in Agents :
          \/ TermOpen(m, a) \/ \E ctrl \in BOOLEAN : TypeProposal(m, a, ctrl)
          \/ \E k \in {"type", "enter", "close", "restart"} : TermFrame(m, a, k)
    \/ \E a \in Agents : Output(a) \/ TermExit(a)
    \/ \E c \in Callers, a \in Agents : Propose(c, a)
    \/ \E c \in Callers : ReadRecording(c) \/ \E a \in Agents : ReadTerm(c, a)

FilesNext ==
    \/ \E a \in Agents : Deliver(a)
    \/ \E c \in Callers, a \in Agents :
          \/ ShowFile(c, a, "plain") \/ ShowFile(c, a, "credential")
          \/ \E door \in Doors : Upload(c, a, door) \/ GetFile(c, a, door)

EditorNext ==
    \/ \E m \in Members, a \in Agents : EditorOpen(m, a) \/ EditorClose(m, a) \/ WatchPush(m, a)
    \/ \E c \in Callers, a \in Agents : EditorSave(c, a)

\* Admin steps count toward MaxSteps too. Of a move, only its start does.
Next ==
    \/ AdminNext /\ Step
    \/ \E a \in Agents : (MoveHold(a) \/ MoveEnd(a) \/ MoveFail(a)) /\ UNCHANGED steps
    \/ "term" \in Groups /\ TermNext
    \/ "files" \in Groups /\ FilesNext
    \/ "editor" \in Groups /\ EditorNext

Spec == Init /\ [][Next]_vars

(* ---- Properties ---- *)

TypeOK ==
    /\ role \in [Members -> {"owner", "member"}]
    /\ live \in [Members -> BOOLEAN]
    /\ rooms \in [Members -> SUBSET Rooms]
    /\ pack \in [Members -> Packs]
    /\ sess \in [Members -> {"none", "live", "expired"}]
    /\ sock \in [Members -> BOOLEAN]
    /\ term \in [Agents -> [open : BOOLEAN, rec : BOOLEAN, host : Members \cup {"office"}]]
    /\ move \in [Agents -> [to : Members \cup {"none"}, held : BOOLEAN]]
    /\ store \in [Agents -> SUBSET {"up", "shown"}]
    /\ share \in [Members -> SUBSET Agents]
    /\ line \in [Agents -> Agents \cup {"none"}]

\* A frame that types, closes or restarts reaches the PTY only from a live
\* session whose member has no pack, reaches the agent's room now, and
\* manages the agent if the member is isolated.
TermInputOnlyAllowed == "frame" \notin bad
\* The backlog goes only to a member who may type there.
ReplayOnlyAllowed == "replay" \notin bad
\* Live output reaches only a socket of a member with no pack who reaches
\* the agent's room now (READ: no reach rule).
TermOutputOnlyRoom == "output" \notin bad
\* The read route gives the screen only to the agent itself, or to an
\* identity whose member reaches the room now and may read logs.
TermReadOnlyAllowed == "read" \notin bad
RecordingOnlyAuditReaders == "recording" \notin bad
\* A member who types into a recorded terminal through its panel was told it
\* is recorded.
RecordedNotice == "untold" \notin bad
\* A removed member has no session, socket, panel or watch; a terminal runs
\* only on the host of the agent's manager.
RemovedNoTerminal ==
    \A m \in Members : ~live[m] =>
        sess[m] = "none" /\ ~sock[m] /\ panel[m] = {} /\ watch[m] = {}
TermOnManagerHost ==
    \A a \in Agents : term[a].open => alive[a] /\ term[a].host = HostOf(a)
\* While the files of an agent move, no terminal of it runs.
HeldNoTerminal ==
    \A a \in Agents : move[a].held => ~term[a].open
\* A chat file goes only to an identity the room rule names; a share copy
\* sits only with the agent's manager, who reaches the room or manages the
\* agent.
AttachmentOnlyRoom ==
    /\ "file" \notin bad
    /\ \A s \in Members, a \in Agents : a \in share[s] =>
          Granted(s, agentRoom[a]) \/ (Own(s, a) /\ ~Ablated("managerShare"))
ShareOnlyManager ==
    \A s \in Members, a \in Agents : a \in share[s] => manager[a] = s
UploadOnlyAgentStore == "upload" \notin bad /\ "elsewhere" \notin bad
ShowFileNoCredential == "credential" \notin bad /\ "showNotSelf" \notin bad
\* The editor opens and saves only within the reach rule and the files
\* area; a watch pushes only while its member may still open the file.
EditorOnlyAccess ==
    /\ "editor" \notin bad /\ "watchPack" \notin bad
    /\ "watch" \notin bad
\* The pack cut of officeSend on its own: the watch's recheck reads the pack
\* too, so the watchNoPackCut mutant turns the recheck off as well.
WatchOnlyFilesPack == "watchPack" \notin bad
\* A proposed command is typed only at its own agent's prompt, and runs only
\* at a member's Enter.
ProposalOwnPty ==
    /\ "proposal" \notin bad /\ "proposeNotSelf" \notin bad /\ "panelEnter" \notin bad
    /\ "noEnter" \notin bad

(* ---- Witnesses: each must be violated (its step is reachable) ---- *)

W_TermOpen == ~\E a \in Agents : term[a].open
\* Output to an isolated member in the room who may not type there.
W_SeeNotType == ~\E m \in Members, a \in Agents :
    term[a].open /\ sock[m] /\ FanoutGate(m, a) /\ ~TermGate(m, a)
W_Typed == ~\E m \in Members, a \in Agents :
    term[a].open /\ FrameIn(m) /\ TermGate(m, a)
W_RecordedOpen == ~\E a \in Agents : term[a].open /\ term[a].rec
\* A member typed into a recorded terminal after the notice reached them.
W_Told == ~\E m \in Members, a \in Agents :
    term[a].open /\ term[a].rec /\ a \in told[m] /\ FrameIn(m) /\ TermGate(m, a)
W_Recording == ~\E c \in Callers : recorded /\ CallerLive(c) /\ RouteAllows(c, A, "recordingGet")
W_PrivAgentRecording == ~\E x \in Agents :
    LET c == [scope |-> "agent", mem |-> O, ag |-> x] IN
    recorded /\ CallerLive(c) /\ RouteAllows(c, A, "recordingGet")
W_ReadTermApi == ~\E m \in Members, a \in Agents :
    LET c == [scope |-> "api", mem |-> m, ag |-> A] IN
    term[a].open /\ CallerLive(c) /\ RouteAllows(c, a, "termRead")
W_ReadTermPacked == ~\E a \in Agents :
    LET c == [scope |-> "user", mem |-> V, ag |-> A] IN
    pack[V] = "logs" /\ term[a].open /\ CallerLive(c) /\ RouteAllows(c, a, "termRead")
W_ReadTermSelf == ~\E x \in Agents :
    LET c == [scope |-> "agent", mem |-> O, ag |-> x] IN
    term[x].open /\ CallerLive(c) /\ RouteAllows(c, x, "termRead")
W_Proposal == ~\E a \in Agents : line[a] # "none"
W_HostMoveCloses == ~\E a \in Agents : alive[a] /\ term[a].open /\ manager[a] \in Iso
\* A member who may open the terminal, while the move holds the agent.
W_MoveRefuses == ~\E m \in Members, a \in Agents :
    move[a].held /\ FrameIn(m) /\ TermGate(m, a)
\* A terminal runs when a move starts.
W_MoveEndsTerm == ~\E a \in Agents : Moving(a) /\ ~move[a].held /\ term[a].open
W_SameHostKeeps == ~\E a \in Agents : term[a].open /\ manager[a] = O
\* A demoted owner's next frame on a panel it opened is refused.
W_DemotedFrame == ~\E a \in Agents :
    MRole0 = "owner" /\ role[M] = "member" /\ a \in panel[M] /\ term[a].open
    /\ FrameIn(M) /\ ~TermGate(M, a)
W_ExpiredSock == ~\E m \in Members : sess[m] = "expired" /\ sock[m]
W_FileLive == ~\E c \in Callers, a \in Agents :
    alive[a] /\ store[a] # {} /\ CallerLive(c) /\ RouteAllows(c, a, "fileGet")
\* An API token reads a chat file through the agents door.
W_FileAgentsDoorApi == ~\E m \in Members, a \in Agents :
    LET c == [scope |-> "api", mem |-> m, ag |-> A] IN
    alive[a] /\ store[a] # {} /\ CallerLive(c) /\ RouteAllows(c, a, "fileGetAgents")
W_UploadAgentsDoorApp == ~\E x, a \in Agents :
    LET c == [scope |-> "app", mem |-> O, ag |-> x] IN
    CallerLive(c) /\ RouteAllows(c, a, "uploadAgents")
W_AppRecording == ~\E x \in Agents :
    LET c == [scope |-> "app", mem |-> O, ag |-> x] IN
    recorded /\ CallerLive(c) /\ RouteAllows(c, A, "recordingGet")
W_FileKilled == ~\E c \in Callers, a \in Agents :
    ~alive[a] /\ roomOpen[agentRoom[a]] /\ store[a] # {} /\ CallerLive(c)
    /\ RouteAllows(c, a, "fileGet")
W_FileGone == ~\E c \in Callers, a \in Agents :
    ~alive[a] /\ ~roomOpen[agentRoom[a]] /\ store[a] # {} /\ CallerLive(c)
    /\ RouteAllows(c, a, "fileGet")
W_Shown == ~\E a \in Agents : "shown" \in store[a]
W_Uploaded == ~\E a \in Agents : "up" \in store[a]
W_Shared == ~\E s \in Members : share[s] # {}
W_ShareOutsideRoom == ~\E s \in Members, a \in Agents :
    a \in share[s] /\ ~Granted(s, agentRoom[a])
W_Watch == ~\E m \in Members : watch[m] # {}
\* A member with a pack, not isolated, opens the editor of an agent that is
\* not theirs.
W_PackedEditor == ~\E a \in Agents :
    pack[M] = "files" /\ role[M] = "member" /\ ~Own(M, a) /\ FrameIn(M)
    /\ sess[M] = "live"
    /\ RouteAllows([scope |-> "user", mem |-> M, ag |-> A], a, "editorOpen")
W_EditorSave == ~\E c \in Callers, a \in Agents : CallerLive(c) /\ RouteAllows(c, a, "editorSave")
W_StaleWatch == ~\E m \in Members, a \in Agents :
    a \in watch[m] /\ sock[m] /\ PushAllowed(PackOf(m), "editor_external_change")
    /\ ~MayWatch(m, a)
W_PackCutsWatch == ~\E m \in Members, a \in Agents :
    a \in watch[m] /\ sock[m] /\ ~PushAllowed(PackOf(m), "editor_external_change")
W_Removed == ~\E m \in Members : ~live[m]
W_RoomGone == ~(~roomOpen[R2])
===============================================================================
