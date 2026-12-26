# Writes the .cfg files of formal/os-users (README.md, "Run it"): one per
# model, from the base constants (the code, with the pessimistic kernel flags)
# and the changes of each model. Run: python3 formal/os-users/configs.py
import os
os.chdir(os.path.dirname(os.path.abspath(__file__)))
base = dict(
 Members='{"mA", "mB"}', Attackers='{"mA"}', AttackSteps='<- MCAllSteps', MemberUids='{"uA", "uB"}',
 InitUser='<- MCInitBoth', EnableTarget='<- MCTargetNone', Adopted='{}', InitRootCapable='{}',
 PrimaryGid='<- MCGids', ExtraGroups='<- MCNoExtra', Peers='<- MCNoPeers',
 HomeGroupSearch='TRUE', HomeOtherSearch='FALSE', CodeWorldWritable='TRUE',
 MaxRootRuns='2', KillRounds='2',
 DisableOrder='<- DISABLE_STEPS', ReopenOrder='<- REOPEN_STEPS', ResumeOrder='<- RESUME_STEPS',
 NewOrder='<- ENABLE_NEW_STEPS', ExistingOrder='<- ENABLE_EXISTING_STEPS',
 RootMayGrant='FALSE', RootMayStop='FALSE', MayRemove='TRUE', MayLock='FALSE', MayJoin='TRUE',
 LingerRestartsManager='TRUE', DisableLingerStopsManager='FALSE', PamSystemdCron='FALSE', NonAtomicPkill='TRUE',
 HostNoFallback='TRUE', RunnerPeerCheck='TRUE', BrokerPeerCheck='TRUE', EnvTag='TRUE', KillThroughRunner='TRUE',
 PathFence='TRUE', SafeLink='TRUE', TrustedChecks='TRUE', PrivateGroupCheck='TRUE', ReachRules='TRUE',
 FolderRule='TRUE', RemovalGuard='TRUE', UnlockOnlyRecorded='TRUE', ReopenOnlyRan='TRUE',
 MayApps='FALSE', KeepOrder='<- KEEP_STEPS', StopApps='TRUE', CheckApps='TRUE')
GREEN = {'MCCode','MCOfficeMember','MCShared','MCHomeOx','MCOfficeGroup','MCClose','MCRootGrant','MCAdoptedSharedGroup','MCRescue','MCSharedGroupBroker',
 'MCAppsShared','MCAppsAdopted','MCAppsReopen','MCReopenOther','MCEnableNew','MCEnableReopen','MCEnableExisting','MCEnableResume'}
APPS = dict(MayApps='TRUE', AttackSteps='{}')
APPS_SHARED = dict(APPS, InitUser='<- MCInitShared', Peers='<- MCPeersAB')
APPS_ADOPTED = dict(APPS, InitUser='<- MCInitAOnly', Adopted='{"uA"}')
APPS_REOPEN = dict(APPS_SHARED, EnableTarget='<- MCTargetAOnA', MaxRootRuns='3')
OLD = dict(StopApps='FALSE', CheckApps='FALSE')
ISO = 'NoForeignRead NoForeignWrite NoForeignSignal NoForeignExec NeverFallsBack'
cfgs = [
 ('MCCode', 'Two members on their own users, the code.', {}, ISO),
 ('MCOfficeMember', 'mB runs as the office user; mA on its own user.', dict(InitUser='<- MCInitAOnly'), ISO),
 ('MCShared', 'mA and mB on one user, on purpose (design 2.5).', dict(InitUser='<- MCInitShared', Peers='<- MCPeersAB'), ISO),
 ('MCEnableNew', 'mB enables onto uB, which does not exist: enable_systemd, while mA is isolated.', dict(InitUser='<- MCInitAOnly', EnableTarget='<- MCTargetBOnB'), ISO),
 ('MCEnableReopen', 'mA is disabled (the code\'s disable), then enabled again onto uA: reopen.', dict(EnableTarget='<- MCTargetAOnA'), ISO),
 ('MCEnableExisting', 'uA is a person\'s user that mA took; mA is disabled, then enabled again onto uA: enable_existing.', dict(Adopted='{"uA"}', EnableTarget='<- MCTargetAOnA'), ISO),
 ('MCEnableResume', 'mB joins uA, which mA runs as: resume. mA and mB are peers, so only the office, root and other users are foreign.', dict(InitUser='<- MCInitAOnly', EnableTarget='<- MCTargetBOnA', Peers='<- MCPeersAB'), ISO),
 ('MCFallback', 'Mutant: hostFor falls back to the office user while the runner is down.', dict(HostNoFallback='FALSE'), 'NeverFallsBack'),
 ('MCRunnerNoPeer', 'Mutant: the runner serves any peer uid.', dict(RunnerPeerCheck='FALSE'), 'NoForeignExec'),
 ('MCEnvMisroute', 'Mutant: no env tag; an env built for a member reaches another member\'s host.', dict(EnvTag='FALSE'), 'NoForeignExec'),
 ('MCKillAsOffice', 'Mutant: the office signals a pid that a runner sent, itself.', dict(KillThroughRunner='FALSE'), 'NoForeignSignal'),
 ('MCNoFence', 'Mutant: the office reads a path an isolated agent names.', dict(PathFence='FALSE'), 'NoForeignRead'),
 ('MCLinkWritable', 'Mutant: the runtime links the code file, which a package manager can make world-writable later.', dict(SafeLink='FALSE'), 'NoForeignWrite'),
 ('MCHomeOx', 'The office home is o+x; the trusted checks refuse every member user.', dict(HomeOtherSearch='TRUE'), ISO),
 ('MCHomeOxNoCheck', 'Mutant: MCHomeOx without the trusted checks.', dict(HomeOtherSearch='TRUE', TrustedChecks='FALSE'), 'NoForeignRead'),
 ('MCOfficeGroup', 'uA is in the office user\'s group, and the office home is 0750; the trusted checks refuse uA.', dict(ExtraGroups='<- MCExtraOfficeGroup'), ISO),
 ('MCOfficeGroupNoCheck', 'Mutant: MCOfficeGroup without the trusted checks.', dict(ExtraGroups='<- MCExtraOfficeGroup', TrustedChecks='FALSE'), 'NoForeignRead'),
 ('MCNoReach', 'Mutant: an isolated member opens a terminal on (or spawns) an office-user agent.', dict(ReachRules='FALSE'), 'NoForeignExec'),
 ('MCNoFolderRule', 'Mutant: an agent moved to an office-user manager keeps a folder of the old member\'s user.', dict(FolderRule='FALSE'), 'NoForeignExec'),
 ('MCRemoveWithRecord', 'Mutant: a member with an OS user can be removed.', dict(RemovalGuard='FALSE'), 'RemovedRunsNothing'),
 ('MCClose', 'The code\'s disable: the account expires first, one kill -1 as the user, then the crontab (H1, G3; task 41ecf13c).', {}, 'DisableCloses RemovedRunsNothing ' + ISO),
 ('MCCloseAtomic', 'Mutant: the old disable order (kill, crontab, then expire) with an atomic pkill: H1 alone (task 41ecf13c).', dict(DisableOrder='<- MCOldDisable', NonAtomicPkill='FALSE'), 'DisableCloses'),
 ('MCCloseFixedLoop', 'Mutant: the code\'s order with the old kill loop in place of kill -1: G3 alone (task 41ecf13c).', dict(DisableOrder='<- MCFixedDisableLoop'), 'DisableCloses'),
 ('MCReopenOther', 'H2: mA is disabled and removed; mB\'s enable onto uA is refused, since mB never ran on it (no join: two members on one user is the documented shared case). Task 7db754d2.', dict(MayJoin='FALSE', InitUser='<- MCInitAOnly', EnableTarget='<- MCTargetBOnA'), ISO),
 ('MCReopenOtherNoCheck', 'Mutant: MCReopenOther without the refusal; mB\'s enable reopens uA (H2).', dict(MayJoin='FALSE', InitUser='<- MCInitAOnly', EnableTarget='<- MCTargetBOnA', ReopenOnlyRan='FALSE'), 'NoForeignRead'),
 ('MCReopenProc', 'Step probe for ReadProc: MCReopenOtherNoCheck with only that read and the plant.', dict(MayJoin='FALSE', InitUser='<- MCInitAOnly', EnableTarget='<- MCTargetBOnA', AttackSteps='<- MCProcSteps', ReopenOnlyRan='FALSE'), 'NoForeignRead'),
 ('MCReopenSignal', 'Step probe for SignalProc: MCReopenOtherNoCheck with only the signal and the plant.', dict(MayJoin='FALSE', InitUser='<- MCInitAOnly', EnableTarget='<- MCTargetBOnA', AttackSteps='<- MCSignalSteps', ReopenOnlyRan='FALSE'), 'NoForeignSignal'),
 ('MCRootGrant', 'uA becomes root-capable while unused, then reopen for mA; the code runs the root check first (G2, task fb089b39).', dict(InitUser='<- MCInitAOnly', EnableTarget='<- MCTargetAOnA', RootMayGrant='TRUE'), 'NoRootCapableStart'),
 ('MCRootGrantLate', 'Mutant: MCRootGrant with the old reopen and resume, which checked root after the user started (G2).', dict(InitUser='<- MCInitAOnly', EnableTarget='<- MCTargetAOnA', RootMayGrant='TRUE', ReopenOrder='<- MCOldReopen', ResumeOrder='<- MCOldResume'), 'NoRootCapableStart'),
 ('MCAdoptedRoot', 'Known limit: an adopted user that can become root (the page warns).', dict(Adopted='{"uA"}', InitRootCapable='{"uA"}'), 'NoForeignRead'),
 ('MCAdoptedSharedGroup', 'An adopted user whose primary group uB is in: go-on refuses it, so mA stays on the office user (G1, task 4cb4d4fd).', dict(Attackers='{"mB"}', Adopted='{"uA"}', PrimaryGid='<- MCGidsShared', ExtraGroups='<- MCExtraUsers', EnableTarget='<- MCTargetAOnA'), ISO),
 ('MCAdoptedSharedGroupNoCheck', 'Mutant: MCAdoptedSharedGroup without the private group check (G1).', dict(Attackers='{"mB"}', Adopted='{"uA"}', PrimaryGid='<- MCGidsShared', ExtraGroups='<- MCExtraUsers', EnableTarget='<- MCTargetAOnA', PrivateGroupCheck='FALSE'), 'NoForeignRead'),
 ('MCSharedGroupBroker', 'Step probe: the G1 shape without the private group check, so uB reaches the socket, with only the broker step; the broker\'s peer check refuses uB.', dict(Attackers='{"mB"}', Adopted='{"uA"}', PrimaryGid='<- MCGidsShared', ExtraGroups='<- MCExtraUsers', AttackSteps='<- MCBrokerSteps', PrivateGroupCheck='FALSE'), ISO),
 ('MCBrokerNoPeer', 'Mutant: MCSharedGroupBroker without the broker\'s peer check.', dict(Attackers='{"mB"}', Adopted='{"uA"}', PrimaryGid='<- MCGidsShared', ExtraGroups='<- MCExtraUsers', AttackSteps='<- MCBrokerSteps', PrivateGroupCheck='FALSE', BrokerPeerCheck='FALSE'), 'NoForeignRead'),
 ('MCLockdown', 'Probe (H3): no member process runs after lockdown --stop.', dict(MayLock='TRUE', MayRemove='FALSE'), 'LockdownStopsMemberCode'),
 ('MCRescue', 'Lockdown and unlock, with a root command that may die part way.', dict(MayLock='TRUE', RootMayStop='TRUE', MayRemove='FALSE'), 'RescueNeverWidens ' + ISO),
 ('MCRescueUnlockAll', 'Mutant: unlock lingers every member user of the office.', dict(MayLock='TRUE', RootMayStop='TRUE', MayRemove='FALSE', UnlockOnlyRecorded='FALSE'), 'RescueNeverWidens'),
 ('MCAppsShared', 'mA and mB on one user, each with an app; a disable may keep the files (F5, task 0b07e33e).', APPS_SHARED, 'AppsRunWhereRecorded'),
 ('MCAppsSharedOld', 'Mutant: MCAppsShared, and --keep-files stops no app (F5).', dict(APPS_SHARED, **OLD), 'AppsRunWhereRecorded'),
 ('MCAppsSharedNoCheck', 'Mutant: MCAppsShared without the second stop: a runner that connects between the two calls starts the app again (F5).', dict(APPS_SHARED, CheckApps='FALSE'), 'AppsRunWhereRecorded'),
 ('MCAppsAdopted', 'mA with an app on a person\'s user that it took; a disable may keep the files (F5).', APPS_ADOPTED, 'AppsRunWhereRecorded'),
 ('MCAppsAdoptedOld', 'Mutant: MCAppsAdopted, and --keep-files stops no app (F5).', dict(APPS_ADOPTED, **OLD), 'AppsRunWhereRecorded'),
 ('MCAppsReopen', 'MCAppsShared, then mA enabled again onto uA after both disables: reopen (F5).', APPS_REOPEN, 'AppsRunWhereRecorded'),
 ('MCAppsReopenLeft', 'Mutant: MCAppsReopen, and the disable that closes uA leaves the app\'s unit in its home (F5).', dict(APPS_REOPEN, KeepOrder='<- MCKeepLeaves'), 'AppsRunWhereRecorded'),
 ('MCWitness', 'Every step family, for the witnesses (check.sh puts one in place of WITNESS).', dict(EnableTarget='<- MCTargetBothOnA', RootMayGrant='TRUE', MayLock='TRUE', MaxRootRuns='3'), 'WITNESS'),
]
order = list(base)
expect = {n: (inv if n not in GREEN and n != 'MCWitness' else '') for n,_,_,inv in cfgs}
for name, desc, over, inv in cfgs:
    c = dict(base); c.update(over)
    lines = [f'\\* {desc}']
    if expect.get(name): lines.append(f'\\* EXPECT {expect[name]}')
    lines += ['SPECIFICATION Spec', 'CONSTANTS']
    for k in order:
        v = c[k]
        lines.append(f'    {k} {v}' if v.startswith('<-') else f'    {k} = {v}')
    lines.append('INVARIANTS ' + inv)
    open(f'{name}.cfg', 'w').write('\n'.join(lines) + '\n')

# The folder models (Folders.tla). A red one breaks NoForeignFolder.
ASKS = ['move', 'onehost', 'off', 'revive', 'heir', 'back', 'resume']
def asks(*without):
    return '{' + ', '.join(f'"{a}"' for a in ASKS if a not in without) + '}'
fd = dict(Members='{"mA", "mB", "mH"}', Heir='"mH"', MemberUids='{"uA", "uB", "uH"}', InitUid='<- FdInitOwn',
 MayOn='<- FdOnOwn', MayOff='{"mA", "mB", "mH"}', Adopted='{}', Open='{"uA", "uB", "uH", "O"}', InitFolder='"uA"',
 Asks=asks(), Reads='"ties"', MayBreak='FALSE', FailClosed='TRUE')
SHARED = dict(InitUid='<- FdInitShared', MayOn='<- FdOnSharedA')
fds = [
 ('FdCode', True, 'The code: mA and mB on their own users, a folder of uA that every host can enter.', {}),
 ('FdClosed', True, 'As FdCode, but only the user itself can enter its folder.', dict(Open='{"O"}')),
 ('FdAdopted', True, 'uA is a person\'s user, which a disable does not lock.', dict(Adopted='{"uA"}')),
 ('FdShared', True, 'mA and mB on uA.', SHARED),
 ('FdHeir', True, 'The heir can have an OS user too.', dict(MayOn='<- FdOnHeir')),
 ('FdBroken', True, 'The tie file can become unreadable.', dict(MayBreak='TRUE')),
 ('FdOld', False, 'Mutant: only the move asks, and it compares with the old manager\'s user alone.', dict(Asks='{"move"}', Reads='"old"')),
 ('FdOldTwoMoves', False, 'Mutant: each change asks, and compares with the old manager\'s user alone; no disable runs.', dict(Reads='"old"', MayOff='{}')),
 ('FdRecords', False, 'Mutant: the rule reads the members of today and not the ties.', dict(Reads='"records"')),
 ('FdBrokenOpen', False, 'Mutant: FdAdopted, and an unreadable tie file takes no folder.', dict(Adopted='{"uA"}', MayBreak='TRUE', FailClosed='FALSE')),
 ('FdNoMove', False, 'Mutant: the move between hosts does not ask.', dict(Asks=asks('move'))),
 ('FdNoOneHost', False, 'Mutant: the manager change on one host does not ask.', dict(Asks=asks('onehost'))),
 ('FdNoOff', False, 'Mutant: the disable does not ask.', dict(Asks=asks('off'))),
 ('FdNoRevive', False, 'Mutant: the revive does not ask.', dict(Asks=asks('revive'))),
 ('FdNoHeir', False, 'Mutant: FdAdopted, and a record that goes to the heir does not ask.', dict(Adopted='{"uA"}', Asks=asks('heir'))),
 ('FdNoBack', False, 'Mutant: a record that a restore gives back does not ask.', dict(Asks=asks('back'), MayOn='<- FdOnHeir')),
 ('FdNoResume', False, 'Mutant: the resume of an old conversation does not ask.', dict(Asks=asks('resume'))),
 ('FdLateUser', False, 'Known limit: mB gets uB while an agent of mA already works in a folder of uB.', dict(InitUid='<- FdInitNone', InitFolder='"uB"')),
 ('FdDroppedTie', False, 'Known limit: a new record of a shared user drops the member who left it from its tie.', dict(SHARED, MayOn='<- FdOnShared')),
]
for name, green, desc, over in fds:
    c = dict(fd); c.update(over)
    lines = [f'\\* {desc}'] + ([] if green else ['\\* EXPECT NoForeignFolder']) + ['SPECIFICATION Spec', 'CONSTANTS']
    for k, v in c.items():
        lines.append(f'    {k} {v}' if v.startswith('<-') else f'    {k} = {v}')
    lines.append('INVARIANTS NoForeignFolder')
    open(f'{name}.cfg', 'w').write('\n'.join(lines) + '\n')

