# Writes the .cfg files of formal/host-change (README.md, "Run it").
# Run: python3 formal/host-change/configs.py
import os
os.chdir(os.path.dirname(os.path.abspath(__file__)))
ALL = 'OnManagerHost AppOnOwnerHost QuietCopy ReportFromOwnHost NoForeignFolder FilesFollow AppsComeBack NothingHeld'
def s(*xs): return '{}' if not xs else '{' + ', '.join('"%s"' % x for x in xs) + '}'
base = dict(Members=s('O', 'A', 'B'), CanIsolate=s('A', 'B'), InitIso=s('A', 'B'), Agents=s('a1'), InitMgr='<- MgrO',
  InitLive=s('a1'), Apps='{}', InitAppBy='<- ByA1', InitApps='{}', Kinds=s('term', 'cmd', 'engine', 'run'),
  Steps=s('swap', 'followUp', 'fail', 'kill'), MaxMoves=2, MaxSwitches=0, MaxJoins=0, MaxEdits=1, Bugs='{}')
two = dict(Members=s('O', 'A'), CanIsolate=s('A'), InitIso='{}', Agents=s('a1', 'a2'), InitLive=s('a1', 'a2'), MaxMoves=0, MaxSwitches=2, MaxJoins=1, MaxEdits=0)
cfgs = {
 # the first part: terminal, command, engine and run
 'Move': ('An agent moves twice: the office, A and B, who have their own OS users.', {}),
 'Switch': ("A's OS user is switched on and off. a1 is A's; a2 is the owner's and may join.", dict(two, InitMgr='<- MgrAO', Steps=s('swap', 'fail', 'kill'))),
 'SwitchSpawn': ("As Switch, with an agent that is made meanwhile, and edits of the schedules' folders.", dict(two, InitMgr='<- MgrAO', InitLive=s('a2'), Steps=s('fail', 'spawn', 'kill', 'followUp'), Kinds=s('term', 'engine', 'run'), MaxEdits=1)),

 'SwitchBack': ("As Switch, from a member who has an OS user: off, then on.", dict(two, InitIso=s('A'), InitMgr='<- MgrAO', Steps=s('fail'), Kinds=s('term', 'run'))),
 'MoveChild': ("One move, with processes that start a program which outlives them.", dict(MaxMoves=1, MaxEdits=0, Steps=s('child', 'swap', 'fail'))),
 'SwitchChild': ("The same for a switch.", dict(two, InitMgr='<- MgrAO', MaxSwitches=1, Steps=s('child', 'fail'), Kinds=s('term', 'cmd', 'run'), InitLive=s('a1'))),
 # the second part: apps
 'MoveApps': ("An agent with an app moves twice, and registers another app.", dict(Apps=s('x1', 'x2'), InitApps=s('x1'), Kinds='{}', MaxEdits=0, Steps=s('fail', 'appEdit', 'appRegister'))),
 'SwitchApps': ("A's OS user is switched on and off, with an app of a1 and a manager change of each agent.", dict(two, InitMgr='<- MgrAO', Apps=s('x1', 'x2'), InitApps=s('x1'), Kinds='{}', Steps=s('fail', 'appEdit', 'appGive', 'appRegister'))),
 # the third part: a move that crosses a switch
 'Cross': ("a1 moves from A to B, and B's OS user is switched on.", dict(InitIso=s('A'), InitMgr='<- MgrA', Steps=s('swap', 'fail', 'followUp', 'kill'), MaxMoves=2, MaxSwitches=1, MaxJoins=1, MaxEdits=1)),
 'CrossOff': ("a1 moves from A to B, who both have an OS user, B's OS user is switched off, and an agent changes its manager on the office's host.", dict(InitIso=s('A', 'B'), InitMgr='<- MgrA', Kinds=s('term', 'run'), Steps=s('fail', 'followUp', 'kill', 'deleteJob'), MaxMoves=1, MaxSwitches=1, MaxJoins=1, MaxEdits=1)),
 'CrossOffApps': ("The same with apps.", dict(InitIso=s('A', 'B'), InitMgr='<- MgrA', Apps=s('x1', 'x2'), InitApps=s('x1'), Kinds='{}', Steps=s('fail', 'appEdit', 'appRegister'), MaxMoves=1, MaxSwitches=1, MaxJoins=1, MaxEdits=0)),
 'CrossApps': ("The same with an app, and an agent that gets it.", dict(InitIso=s('A'), InitMgr='<- MgrA', Agents=s('a1', 'a2'), InitLive=s('a1', 'a2'), Apps=s('x1'), InitApps=s('x1'), Kinds='{}', Steps=s('fail', 'appEdit', 'appGive'), MaxMoves=1, MaxSwitches=1, MaxJoins=1, MaxEdits=0)),
}
two_changes = dict(InitMgr='<- MgrO', MaxMoves=1, MaxSwitches=0, Kinds=s('run'), Steps=s('fail'))
# <name>: <the checks that are out>, <base>, <the rule that breaks>, <changes of the base>
BUGS = {
 # each start asks a door, and a hold finds and waits for each process
 'termNoDoor': ('termNoDoor', 'Move', 'QuietCopy', {}),
 'cmdNoDoor': ('cmdNoDoor', 'Move', 'QuietCopy', {}),
 'cmdUntracked': ('cmdUntracked', 'Move', 'QuietCopy', {}),
 'cmdUntrackedHost': ('cmdUntracked', 'Move', 'OnManagerHost', {}),
 'cmdUntrackedReport': ('cmdUntracked', 'Move', 'ReportFromOwnHost', {}),
 'engineNoHold': ('engineNoHold engineNoDoor', 'Move', 'QuietCopy', {}),
 'swapUntracked': ('swapUntracked', 'Move', 'QuietCopy', {}),
 'holdDoesNotWait': ('holdDoesNotWait', 'Move', 'QuietCopy', {}),
 'termNoDoorSwitch': ('termNoDoor', 'Switch', 'OnManagerHost', {}),
 'cmdUntrackedSwitch': ('cmdUntracked', 'Switch', 'OnManagerHost', dict(Kinds=s('cmd'))),
 'noSwitchMark': ('noSwitchMark', 'Switch', 'OnManagerHost', {}),
 'joinNoDoor': ('joinNoDoor joinNoClaim', 'Switch', 'OnManagerHost', {}),
 'killedForgotten': ('killedForgotten', 'Switch', 'OnManagerHost', {}),
 'killedByStart': ('killedByStart', 'Switch', 'OnManagerHost', {}),
 # the runs of schedules
 'runNoDoor': ('runNoDoor runNoRecheck', 'Move', 'QuietCopy', {}),
 'runNoRecheck': ('runNoRecheck prepUntracked', 'Move', 'QuietCopy', {}),
 'runUntracked': ('runUntracked', 'Move', 'QuietCopy', {}),
 'runUntrackedHost': ('runUntracked', 'Move', 'OnManagerHost', {}),
 'runUntrackedSwitch': ('runUntracked', 'Switch', 'OnManagerHost', {}),
 'jobNoFolderRule': ('jobNoFolderRule', 'Move', 'NoForeignFolder', {}),
 'jobNotCompared': ('jobNotCompared', 'Move', 'NoForeignFolder', {}),
 'followUpOldHost': ('followUpOldHost', 'Move', 'NoForeignFolder', {}),
 # the folder rule of the office user
 'FolderThirdMember': ('onlyOldManager', 'Cross', 'NoForeignFolder', dict(Kinds=s('term'), Steps=s('fail'))),
 'FolderAfterOff': ('formerOwnerForgotten', 'SwitchBack', 'NoForeignFolder', {}),
 'folderOneHost': ('joinNoFolderRule', 'SwitchBack', 'NoForeignFolder', {}),
 'folderOneHostApp': ('joinNoFolderRule', 'SwitchApps', 'NoForeignFolder', dict(InitIso=s('A'))),
 'folderAtOff': ('offNoFolderRule', 'CrossOff', 'NoForeignFolder', {}),
 'folderAtOffApp': ('offNoFolderRule', 'CrossOffApps', 'NoForeignFolder', {}),
 'folderAtRevive': ('reviveNoFolderRule', 'CrossOff', 'NoForeignFolder', dict(Kinds=s('term'))),
 # an ended run follows the folder rule of its schedule
 'folderOldRun': ('followUpNoFolderRule', 'CrossOff', 'NoForeignFolder', {}),
 'folderOldRunOneHost': ('followUpNoFolderRule', 'SwitchBack', 'NoForeignFolder', dict(Steps=s('fail', 'followUp'), Kinds=s('run'), MaxEdits=1)),
 'folderDeletedRun': ('deletedNoFolderRule', 'CrossOff', 'NoForeignFolder', {}),
 # one manager change of an agent runs at a time
 'secondChange': ('secondChange', 'Cross', 'OnManagerHost', two_changes),
 'secondChangeCopy': ('secondChange', 'Cross', 'QuietCopy', two_changes),
 # a change that ends keeps its mark
 'undoKeepsMark': ('undoKeepsMark', 'Move', 'NothingHeld', {}),
 'switchKeepsMark': ('switchKeepsMark', 'SwitchBack', 'NothingHeld', {}),
 # a program that outlives its process
 'childUntracked': ('childUntracked', 'MoveChild', 'QuietCopy', {}),
 'childUntrackedHost': ('childUntracked', 'MoveChild', 'OnManagerHost', {}),
 'childUntrackedSwitch': ('childUntracked', 'SwitchChild', 'OnManagerHost', {}),
 'childLeft': ('childLeft', 'MoveChild', 'QuietCopy', {}),
 'childLeftHost': ('childLeft', 'MoveChild', 'OnManagerHost', {}),
 'childLeftSwitch': ('childLeft', 'SwitchChild', 'OnManagerHost', {}),
 # a manager change on one host claims both managers
 'joinNoClaim': ('joinNoClaim', 'Switch', 'OnManagerHost', {}),
 # apps
 'appNoDoor': ('appNoDoor', 'MoveApps', 'AppOnOwnerHost', {}),
 'registerDoorEarly': ('registerDoorEarly', 'MoveApps', 'QuietCopy', {}),
 'giveNoDoor': ('giveNoDoor', 'CrossApps', 'QuietCopy', {}),
 'joinNoClaimApp': ('joinNoClaim', 'SwitchApps', 'AppOnOwnerHost', {}),
 'joinNoClaimAppBack': ('joinNoClaim', 'SwitchApps', 'AppsComeBack', {}),
 'appFailedStaysDown': ('appFailedStaysDown', 'MoveApps', 'AppsComeBack', {}),
 'appFailedStaysDownSwitch': ('appFailedStaysDown', 'SwitchApps', 'AppsComeBack', {}),
 'appStopForgotten': ('appStopForgotten', 'MoveApps', 'AppsComeBack', {}),
 'appStopForgottenSwitch': ('appStopForgotten', 'SwitchApps', 'AppsComeBack', {}),
 'appNoteForgotten': ('appNoteForgotten', 'MoveApps', 'AppsComeBack', {}),
 # a move that crosses a switch
 'runByStart': ('runByStart', 'Cross', 'OnManagerHost', {}),
 'claimIsolatedOnly': ('claimIsolatedOnly', 'Cross', 'FilesFollow', {}),
 'claimIsolatedOnlyApps': ('claimIsolatedOnly', 'CrossApps', 'AppsComeBack', {}),
}
# States that the model must reach: a rule that must break.
WITNESSES = {
 'W_MoveDone': 'Move', 'W_ChildAlone': 'MoveChild', 'W_RunMoved': 'Move', 'W_SwapInHold': 'Move', 'W_FollowUp': 'Move', 'W_DeletedFollow': 'CrossOff', 'W_JobOff': 'Move', 'W_RunAsksInHold': 'Move',
 'W_StartBeforeMark': 'SwitchBack', 'W_KillInChange': 'Switch',
 'W_SwitchedBack': 'Switch', 'W_JoinThenSwitch': 'Switch',
 'W_OneHostMove': 'SwitchBack', 'W_LeftAtOff': 'CrossOff', 'W_LeftAtRevive': 'CrossOff', 'W_AppStays': 'CrossOffApps', 'W_AppOffAtOff': 'CrossOffApps', 'W_AppPutBack': 'MoveApps',
}
LIVE = {
 'EndMove': ('Move', 'MovesEnd'), 'EndSwitch': ('Switch', 'SwitchesEnd'),
}
def write(name, what, over, rules, live=None, expect=None):
  with open(name + '.cfg', 'w') as f:
    f.write('\\* %s\n\\* Written by configs.py.\n' % what + ('\\* EXPECT %s\n' % expect if expect else '') + 'SPECIFICATION %s\nCHECK_DEADLOCK FALSE\n%s\nCONSTANTS\n' % ('FairSpec' if live else 'Spec', 'PROPERTIES ' + live if live else 'INVARIANTS ' + rules))
    for k, v in dict(base, **over).items(): f.write('  %s %s\n' % (k, v if str(v).startswith('<-') else '= %s' % v))
if __name__ == '__main__':
  for name, (what, over) in cfgs.items(): write(name, what, over, 'TypeOK ' + ALL)
  for name, (bugs, of, rule, over) in BUGS.items():
    write('bug-' + name, 'Without a check of the code: %s must break.' % rule, dict(cfgs[of][1], Bugs=s(*bugs.split()), **over), rule, expect=rule)
  for name, of in WITNESSES.items(): write(name, 'Reached: the rule must break.', cfgs[of][1], name, expect=name)
  for name, (of, prop) in LIVE.items():
    write(name, 'Each change of host ends.', dict(cfgs[of][1], Kinds=s('term', 'engine'), Steps=s('swap', 'fail')), None, prop)
