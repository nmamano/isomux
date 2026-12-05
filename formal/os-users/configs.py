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
 PathFence='TRUE', SafeLink='TRUE', TrustedChecks='TRUE', PrivateGroupCheck='FALSE', ReachRules='TRUE',
 FolderRule='TRUE', RemovalGuard='TRUE', UnlockOnlyRecorded='TRUE')
GREEN = {'MCCode','MCOfficeMember','MCShared','MCHomeOx','MCOfficeGroup','MCCloseFixed','MCRootGrantFixed','MCAdoptedSharedGroupFixed','MCRescue','MCSharedGroupBroker',
 'MCEnableNew','MCEnableReopen','MCEnableExisting','MCEnableResume'}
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
 ('MCLinkWritable', 'Mutant: the runtime links a world-writable code file.', dict(SafeLink='FALSE'), 'NoForeignWrite'),
 ('MCHomeOx', 'The office home is o+x; the trusted checks refuse every member user.', dict(HomeOtherSearch='TRUE'), ISO),
 ('MCHomeOxNoCheck', 'Mutant: MCHomeOx without the trusted checks.', dict(HomeOtherSearch='TRUE', TrustedChecks='FALSE'), 'NoForeignRead'),
 ('MCOfficeGroup', 'uA is in the office user\'s group, and the office home is 0750; the trusted checks refuse uA.', dict(ExtraGroups='<- MCExtraOfficeGroup'), ISO),
 ('MCOfficeGroupNoCheck', 'Mutant: MCOfficeGroup without the trusted checks.', dict(ExtraGroups='<- MCExtraOfficeGroup', TrustedChecks='FALSE'), 'NoForeignRead'),
 ('MCNoReach', 'Mutant: an isolated member opens a terminal on (or spawns) an office-user agent.', dict(ReachRules='FALSE'), 'NoForeignExec'),
 ('MCNoFolderRule', 'Mutant: an agent moved to an office-user manager keeps a folder of the old member\'s user.', dict(FolderRule='FALSE'), 'NoForeignExec'),
 ('MCRemoveWithRecord', 'Mutant: a member with an OS user can be removed.', dict(RemovalGuard='FALSE'), 'RemovedRunsNothing'),
 ('MCClose', 'The code\'s disable (H1, G3; task 41ecf13c).', {}, 'DisableCloses'),
 ('MCCloseAtomic', 'The code\'s disable with an atomic pkill: H1 alone (task 41ecf13c).', dict(NonAtomicPkill='FALSE'), 'DisableCloses'),
 ('MCCloseFixedLoop', 'H1 fixed (expire first, the kill loop, then the crontab): G3 alone (task 41ecf13c).', dict(DisableOrder='<- MCFixedDisableLoop'), 'DisableCloses'),
 ('MCCloseFixed', 'H1 and G3 fixed: expire first, kill -1 as the user, then the crontab (task 41ecf13c).', dict(DisableOrder='<- MCFixedDisable'), 'DisableCloses RemovedRunsNothing ' + ISO),
 ('MCRemovedSurvivor', 'The code: a process of a removed member survives its disable (H1, task 41ecf13c).', {}, 'RemovedRunsNothing'),
 ('MCReopenOther', 'H2: mA is disabled and removed; mB\'s enable reopens uA (no join: two members on one user is the documented shared case). A question for Nil: task 7db754d2.', dict(MayJoin='FALSE', InitUser='<- MCInitAOnly', EnableTarget='<- MCTargetBOnA', DisableOrder='<- MCFixedDisable'), 'NoForeignRead'),
 ('MCReopenProc', 'Step probe for ReadProc: MCReopenOther with only that read and the plant.', dict(MayJoin='FALSE', InitUser='<- MCInitAOnly', EnableTarget='<- MCTargetBOnA', DisableOrder='<- MCFixedDisable', AttackSteps='<- MCProcSteps'), 'NoForeignRead'),
 ('MCReopenSignal', 'Step probe for SignalProc: MCReopenOther with only the signal and the plant.', dict(MayJoin='FALSE', InitUser='<- MCInitAOnly', EnableTarget='<- MCTargetBOnA', DisableOrder='<- MCFixedDisable', AttackSteps='<- MCSignalSteps'), 'NoForeignSignal'),
 ('MCRootGrant', 'G2: uA becomes root-capable while unused, then reopen for mA (task fb089b39).', dict(InitUser='<- MCInitAOnly', EnableTarget='<- MCTargetAOnA', RootMayGrant='TRUE', DisableOrder='<- MCFixedDisable'), 'NoRootCapableStart'),
 ('MCRootGrantFixed', 'G2 fixed: the root check runs first (task fb089b39).', dict(InitUser='<- MCInitAOnly', EnableTarget='<- MCTargetAOnA', RootMayGrant='TRUE', DisableOrder='<- MCFixedDisable', ReopenOrder='<- MCFixedReopen', ResumeOrder='<- MCFixedResume'), 'NoRootCapableStart'),
 ('MCAdoptedRoot', 'Known limit: an adopted user that can become root (the page warns).', dict(Adopted='{"uA"}', InitRootCapable='{"uA"}'), 'NoForeignRead'),
 ('MCAdoptedSharedGroup', 'G1: an adopted user whose primary group uB is in (task 4cb4d4fd).', dict(Attackers='{"mB"}', Adopted='{"uA"}', PrimaryGid='<- MCGidsShared', ExtraGroups='<- MCExtraUsers'), 'NoForeignRead'),
 ('MCAdoptedSharedGroupFixed', 'G1 fixed: go-on refuses a primary group that another user is in, so mA stays on the office user (task 4cb4d4fd).', dict(Attackers='{"mB"}', Adopted='{"uA"}', PrimaryGid='<- MCGidsShared', ExtraGroups='<- MCExtraUsers', PrivateGroupCheck='TRUE', EnableTarget='<- MCTargetAOnA'), ISO),
 ('MCSharedGroupBroker', 'Step probe: the G1 shape with only the broker step; the broker\'s peer check refuses uB.', dict(Attackers='{"mB"}', Adopted='{"uA"}', PrimaryGid='<- MCGidsShared', ExtraGroups='<- MCExtraUsers', AttackSteps='<- MCBrokerSteps'), ISO),
 ('MCBrokerNoPeer', 'Mutant: MCSharedGroupBroker without the broker\'s peer check.', dict(Attackers='{"mB"}', Adopted='{"uA"}', PrimaryGid='<- MCGidsShared', ExtraGroups='<- MCExtraUsers', AttackSteps='<- MCBrokerSteps', BrokerPeerCheck='FALSE'), 'NoForeignRead'),
 ('MCLockdown', 'Probe (H3): no member process runs after lockdown --stop.', dict(MayLock='TRUE', MayRemove='FALSE'), 'LockdownStopsMemberCode'),
 ('MCRescue', 'Lockdown and unlock, with a root command that may die part way.', dict(MayLock='TRUE', RootMayStop='TRUE', MayRemove='FALSE'), 'RescueNeverWidens ' + ISO),
 ('MCRescueUnlockAll', 'Mutant: unlock lingers every member user of the office.', dict(MayLock='TRUE', RootMayStop='TRUE', MayRemove='FALSE', UnlockOnlyRecorded='FALSE'), 'RescueNeverWidens'),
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

