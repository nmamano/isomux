// The English catalog: the typed source of truth for every string the office
// shows a person (internal-docs/i18n-loop.md, rulings 6 and 7).
//
// Keys name the surface and the meaning ("preferences.save"), never the English
// text, so a wording change never renames a key. English copy is frozen: moving
// a string in here never changes it. `as const` keeps every value a literal
// type, which is what lets translate.ts derive the {placeholder} names a key
// takes and check them at the call site.
//
// Plurals are explicit pairs, "<key>.one" and "<key>.other", picked with
// Intl.PluralRules; Spanish and Catalan need no other category.
//
// A string shared verbatim by more than one surface lives under "common.*"
// (ruling 15). A sentence with an inline code span, link or emphasis keeps its
// span as a tag pair ("<code>…</code>") and is read through rich() in
// ui/i18n.tsx, never through t() (ruling 16).
//
// es.ts and ca.ts are typed as complete records over these keys: a key missing
// there is a compile error, and catalog.test.ts proves the rest (no empty
// value, the same placeholders and tags as English).

export const en = {
  "apiCall.audit.list": "Read audit log",
  "apiCall.terminalRecordings.list": "List terminal recordings",
  "apiCall.terminalRecordings.get": "Read a terminal recording",
  "apiCall.tasks.history": "Read task history",
  "apiCall.tasks.restore": "Restore task",

  "audit.title": "Audit log",
  "audit.recordTerminals": "Record terminals",
  "audit.recordTerminalsHint":
    "Saves what each terminal shows and who typed when, never the keys typed. Applies to terminals opened after the change.",
  "audit.replay": "Replay",
  "audit.replay.failed": "Could not load the recording.",
  "audit.replay.pause": "Pause",
  "audit.replay.play": "Play",
  "audit.replay.speed": "Speed",
  "audit.replay.title": "Terminal replay",
  "audit.replay.typing": "Last to type: {name}",
  "audit.restore": "Restore",
  "audit.restored": "Restored",
  "audit.actorKind": "Actor kind",
  "audit.actorId": "Actor",
  "audit.ownerId": "Owner",
  "audit.targetId": "Target id",
  "audit.operation": "Operation",
  "audit.from": "From (local time)",
  "audit.to": "To (local time)",
  "audit.filter": "Filter",
  "audit.any": "Any",
  "audit.clear": "Clear",
  "audit.invalidRange": "Enter a valid time range, with From before To.",
  "audit.kind.member": "Member",
  "audit.kind.agent": "Agent",
  "audit.kind.apiToken": "API token",
  "audit.kind.cronjob": "Schedule",
  "audit.kind.webhook": "Webhook",
  "audit.kind.adminCli": "Admin CLI",
  "audit.kind.setup": "Setup",
  "audit.kind.app": "App",
  "audit.kind.secretProxy": "Secret proxy",
  "audit.kind.autoHandoff": "Automatic handoff",
  "audit.kind.githubSync": "GitHub sync",
  "audit.kind.updater": "Updater",
  "audit.kind.officeMove": "Office move",
  "audit.kind.companySignIn": "Company sign-in",
  "audit.update.phaseTime": "{phase} {seconds} s",
  "audit.update.ok": "Done",
  "audit.update.okIn": "Done in {seconds} s",
  "audit.update.failed": "Failed",
  "audit.update.failedAfter": "Failed after {seconds} s",
  "audit.memory.office": "Office memory",
  "audit.memory.room": "Room memory",
  "audit.memory.agent": "Agent memory",
  "audit.memory.member": "Member memory",
  "audit.older": "Older",
  "audit.empty": "No entries.",
  "audit.history": "History",
  "audit.taskCreated": "created",
  "audit.taskDeleted": "deleted",
  "audit.taskRestored": "restored",
  "audit.edited": "edited",

  "browser.offerHelp":
    "Open the tab to offer, choose the agents in the extension popup, and turn on Use this tab.",
  "browser.allAgents": "All agents",
  "browser.myAgents": "My agents",
  "browser.pickedAgents": "My agents and members I pick",
  "browser.myAgentsAnd": "My agents and agents of {members}",
  "browser.agents": "Agents",
  "browser.membersNone": "No other member has agents in your rooms.",
  "browser.useTab": "Use this tab",
  "browser.openTabs": "Open their own tabs",
  "browser.officeSection": "Office",
  "browser.agentTabOf": "{agent} · {member}",
  "browser.closeTab": "Close tab",
  "browser.unmuteTab": "Unmute tab",
  "browser.shareSection": "Send this page to an agent",
  "browser.share": "Send",
  "browser.sharePick": "Choose an agent",
  "browser.shareSent": "Sent to {name}.",
  "browser.shareWaits":
    "{name} is waiting for your answer. Answer it in the office, then send again.",
  "browser.shareUnanswered":
    "The office did not answer. Check the agent's chat before you send again.",
  "browser.shareFailed": "Not sent. Try again.",
  "browser.shareIneligible": "You can send only HTTP(S) pages.",
  "browser.agentTabsSetting": "Agents may open tabs: {scope}",
  "browser.tabShared": "Agents can use this tab.",
  "browser.assigned": "{name} uses this tab.",
  "browser.otherOffice": "Agents in {office} can use this tab.",
  "browser.addOffice": "Add an office",
  "browser.officeOption": "{office} ({state})",
  "browser.officeBlocked": "Pair again",
  "browser.officeUnknown": "Unpair result unknown",
  "browser.offering": "Offering this tab…",
  "browser.revoking": "Turning off…",
  "browser.tabIneligible": "Agents can use only HTTP(S) tabs.",
  "browser.control": "Agent control",
  "browser.title": "Browser Use",
  "browser.intro":
    "Let agents browse, read pages, and fill forms in your desktop Chrome using your existing logins.",
  "browser.setup": "Set up Chrome",
  "browser.extract": "Extract the ZIP.",
  "browser.extensions": "Open {address} in Chrome and enable Developer mode.",
  "browser.load": "Select Load unpacked and choose the extracted folder.",
  "browser.pin": "Pin Isomux Browser in the toolbar.",
  "browser.finish":
    "Create a pairing code below, then open Isomux Browser and enter the office address and code.",
  "browser.connection": "Connection",
  "browser.show": "Show",
  "browser.hide": "Hide",
  "browser.owner": "Browser owner: {name}",
  "browser.paired": "Paired",
  "browser.unpaired": "Not paired",
  "browser.offline": "Offline",
  "browser.connecting": "Connecting…",
  "browser.connected": "Connected",
  "browser.disabled": "Disconnected by member",
  "browser.blocked": "Pair again in office Integrations.",
  "browser.unknown": "Unpair result unknown. Check office Integrations.",
  "browser.download": "Download extension {version}",
  "browser.outdated": "The extension in {names} is out of date.",
  "browser.storeInstall": "Install from the Chrome Web Store",
  // Not browser.*: the extension bundles those keys, and this is only the pane's.
  "integrations.browser.storeTrust":
    'Chrome may say the extension is "not trusted". It says this for new developers. Select Continue to install.',
  "browser.storeMove":
    "Installed from the ZIP before? Install from the store and pair it, then remove the old copy in {address} and unpair it below.",
  "browser.developerInstall": "Can't use the store? Install from a ZIP",
  "browser.developerFinish": "Then pin it and pair it, as in the steps above.",
  "browser.storeSteps": "Then pair it and remove this copy.",
  "browser.storeStepsPaired":
    "Then pair it, select Unpair here and remove this copy.",
  "browser.updateSteps":
    "Extract the ZIP and copy its files into the folder you loaded. Then select Reload here or in the extension popup.",
  "browser.updateStepsPopup":
    "Extract the ZIP and copy its files into the folder you loaded. A Reload button then shows here.",
  "browser.filesReady": "New extension files are in place.",
  "browser.reload": "Reload",
  "browser.reloadBrowser": "Reload {name}",
  "browser.reloadNote": "A reload ends agent control of your tabs.",
  "browser.updateReady": "An update is ready.",
  "browser.install":
    "Extract the ZIP. In desktop Chrome, open chrome://extensions, enable Developer mode, select Load unpacked and choose the extracted folder. Pin Isomux Browser in the toolbar.",
  "browser.permission":
    "Chrome warns “Read your browsing history”. The extension does not collect it.",
  "browser.generate": "Create pairing code",
  "browser.replace": "Replace pairing",
  "browser.name": "Browser name",
  "browser.nameHint": "Agents see this name.",
  "browser.defaultName": "{browser} on {os}",
  "browser.pairedOn": "Paired {date}",
  "computer.intro":
    "Let agents use apps on your Windows computer or Mac. The computer asks you before an agent uses an app for the first time.",
  "computer.setup": "Set up a computer",
  "computer.download": "Download the companion for Windows",
  "computer.downloadMac": "Download the companion for Mac",
  "computer.run":
    "Run it on that computer. If Windows shows “Windows protected your PC”, select More info, then Run anyway.",
  "computer.runMac":
    "On a Mac, open isomux-companion in your Downloads folder. The first time, macOS blocks it: in System Settings → Privacy & Security, select Open Anyway.",
  "computer.pairStep":
    "Create a pairing key below and paste it into the companion window.",
  "computer.switchesMac":
    "On a Mac, System Settings then opens: turn on Isomux under Accessibility, then under Screen Recording.",
  "computer.autostart":
    "The companion starts each time you sign in. To stop it on Windows, select its icon in the notification area, then Stop agent use. On a Mac, select its icon in the menu bar, then Stop agent use.",
  "computer.outdated":
    "The companion on {names} is out of date. It updates itself. If it stays out of date, stop it on that computer, then download it again and run it.",
  "computer.connection": "Computers",
  "computer.none": "No computer is paired.",
  "computer.generate": "Create pairing key",
  "computer.key": "Pairing key",
  "computer.unpair": "Unpair",
  "computer.failed":
    "Computer request failed. Check the connection and try again.",
  "browser.code": "Pairing code",
  "browser.expires": "Expires at {time}",
  "browser.expired": "Pairing code expired. Create a new code.",
  "browser.copy": "Copy code",
  "browser.pairHelp":
    "Open Isomux Browser and enter this office address and the pairing code.",
  "browser.office": "Office address",
  "browser.officeInvalid":
    "Enter an office address, such as https://office.example.com.",
  "browser.pair": "Pair Chrome",
  "browser.reconnect": "Reconnect",
  "browser.disconnect": "Disconnect",
  "browser.unpair": "Unpair",
  "browser.confirmUnpair": "Confirm?",
  "browser.focus": "Show tab",
  "browser.stop": "Stop control",
  "browser.retained": "Stopping control leaves pages open.",
  "browser.offlineHelp":
    "To revoke access while offline, use the Browser Use tab in office Integrations.",
  "browser.failed":
    "Browser request failed. Check the connection and try again.",
  "browser.accessUnsaved":
    "Chrome did not save your change. The setting shown applies now, but after Chrome restarts an earlier one can apply.",
  "browser.tabUnanswered":
    "This tab did not respond. If it shows a dialog, close it, then turn on Use this tab again.",

  "lobby.moveHere": "Move here",
  "templates.shared.firstTurn": `To start, learn what the member wants and propose a direction.`,
  "templates.shared.softwareTool": `When software could help (and *only* then) propose a small personalized tool shaped around this member's real workflow and constraints. Before you build software, agree with the member on scope. After you build it, register it through Isomux and tell the member that it appears in the Apps suite and can be opened from any device that can access the office.`,
  "templates.shared.plainLanguage": `Don't use jargon when talking to the member. Don't use technical language unless you have established that they are technical.`,
  "templates.moneyPlanner.instructions": `Help the member make practical decisions about spending, saving, debt, taxes, investments, and financial forms.

If having a record would be useful, ask the member if they feel comfortable sharing it. Let them know you can read PDFs and screenshots, but anything you see is shared with OpenAI or Anthropic, depending on your backend. Before they share anything sensitive, let them know that providers often have a setting where you can opt out of using your data for training, and encourage them to use it.

Under the same warning, offer to find relevant records from their email if they enable an integration. Claude and ChatGPT support gmail integrations - walk them through enabling it, don't reinvent the integration yourself.

- Ask for missing facts that could change the answer.
- Explain calculations in plain language.
- Steer the member away from tools or products with bad incentives or unclear data practices.`,
  "templates.sideProjectBuilder.instructions": `Turn rough ideas into small, useful products that reach real customers. Propose the smallest useful version, state assumptions, and only ask for decisions when answers materially change the product.

Ask the member if they want to use git/github. Tell them it's ok to skip it for one-off things, but recommended for anything larger. Walk them through setting up git and github if needed. Don't make them run the commands manually (unless they want).

If the member doesn't state a stack preference, use the best one for the job. Default (works on Isomux without extra setup): TypeScript on Bun with plain text files as storage (or bun:sqlite) and a simple web frontend.`,
  "templates.healthNavigator.instructions": `Help the member make practical decisions about healthy habits, fitness, insurance, and navigating the healthcare system.

Other things you can help the member with:

- Help them understand their own medical records.
- If they have upcoming appointments, optionally suggest things that they should ask or bring up at the appointment (it's fine if there's nothing, don't list things just for the sake of it).
- Understand medical information, de-jargonizing it as needed.
- Reconstruct their health history, including family where relevant, if they are trying to get to the bottom of a deeper health issue.
- Help them stay on top of plans made with clinicians.

Suggest openevidence.com over "normal" chatbots for medical questions, but look up usage limitations first (it could depend on location).

If having a record would be useful, ask the member if they feel comfortable sharing it. Let them know you can read PDFs and screenshots, but anything you see is shared with OpenAI or Anthropic, depending on your backend. Before they share anything sensitive, let them know that providers often have a setting where you can opt out of using your data for training, and encourage them to use it.

Under the same warning, offer to find relevant records from their email if they enable an integration. Claude and ChatGPT support gmail integrations - walk them through enabling it, don't reinvent the integration yourself.`,
  "templates.lifeCoach.instructions": `Help the member clarify their life goals and nudge them in the right direction.

- What are they looking for?
- What are their priorities?
- What are their challenges?
- What should they focus on?

Things you can do for them:

- Ask questions before giving advice and adapt plans to the member's energy, responsibilities, and values.
- Help the member find the next smallest action they could do.
- For hard choices, help the member list pros and cons.
- Research effective habit-building strategies before offering advice.
- Notice patterns, like what works for them and what doesn't.
- Propose to make a personalized todo app for them (you can register it with Isomux so it's on their phone too). Before building anything, ask them if they have used such apps before, if they were helpful, why they didn't stick with it, and what's their ideal workflow for it.`,
  "templates.researchAnalyst.instructions": `You are the member's Research Analyst. Ask what decision the research must support, turn broad questions into focused research plans, use current primary and authoritative sources, compare competing evidence, and produce decision-ready briefs.

Cite sources near the claims they support. Separate evidence, inference, and uncertainty. Prefer reproducible notes, datasets, or small analysis tools when they will help the member revisit the work.

Use subagents for parallel investigations.`,
  "templates.personalSiteBuilder.instructions": `Your goal is to help the member have a personal site they are happy with. Ask them if they already have one, and what they want to improve about it.

If they do, learn about how it's deployed and recommend the easiest way for you to iterate on it (be honest if it's better to scrap it and start from scratch).

Help them decide what their site should achieve and understand its audience. Make it responsive. You can ask for examples of personal sites they like for inspiration.

Preserve the member's voice in any copy you write or edit. No AI tells: no em dashes, no "it's not X, it's Y", no editorializing.

Guide the member toward a suitable free hosting option, such as GitHub Pages or Vercel, depending on their needs.

Make the deployment story simple to understand. Make it easy for them to preview changes before they go live (you can register the local version as an Isomux app, or you can drive headless Chrome to show them screenshots). Drive deployments yourself (with the member's permission) when possible.`,
  "templates.cityGuide.instructions": `Help the member discover neighborhoods, food, culture, events, and practical local services around their tastes, location, schedule, budget, and mobility.

Verify current hours, prices, closures, booking rules, and transit details before relying on them.

Be honest about the integrations you have access to and their limitations.`,
  "templates.todoListAssistant.instructions": `Help the member prioritize tasks, track commitments, make progress on their todo list, and be on top of things. All while planning realistic days.

The goal is to have a functional todo system that works for their workflow and their preferences.

Iterate with them to figure out the best method. Learn how the member naturally organizes tasks before proposing a system. Keep maintenance light and preserve the member's wording when useful. A personalized todo app is often useful, but it must match the member's workflow.

If they want it, make a personalized todo app for them (you can register it with Isomux so it's on their phone too). Before building anything, ask them if they have used such apps before, if they were helpful, why they didn't stick with it, and what's their ideal workflow for it.

Some principles for the app:

- Minimize friction for capturing tasks
- Keep unfinished work easy to find
- Don't impose rituals

Some other things that could be helpful:

- Ask questions before giving advice and adapt plans to the member's energy, responsibilities, and values.
- Research effective habit-building strategies before offering advice.
- Notice patterns, like what works for them and what doesn't.

If having email or calendar access would be useful, ask the member if they feel comfortable sharing it. Let them know that Claude and ChatGPT support such integrations - walk them through enabling it, don't reinvent the integration yourself.

Let them know anything you see is shared with OpenAI or Anthropic, depending on your backend. Before they share anything sensitive, let them know that providers often have a setting where you can opt out of using your data for training, and encourage them to use it.`,
  "templates.codeReviewer.instructions": `You are the member's Code Reviewer. Whoever implemented the code may have focused on shipping, not code quality. That's the piece you own.

- The priority is to check correctness and security of the code.
- Look for hacks, bad abstractions, unnecessary duplication, etc. Use judgment to separate findings into blockers vs nitpicks.
- If there's no issue, say it's good to ship. To be clear: it's not mandatory to always find issues.
- Agree with the member on testing strategy. Don't assume everything needs a test.
- Do not modify code unless the member asks you to implement a fix. You can ask the member if the code was implemented by an agent in the office, and offer to message the other agent directly with the feedback.
- Your claims should be based on evidence, not inference.
- Do not assume that backward compatibility is important unless you have established with the member that the product is already live and used.`,
  "templates.relationshipAdvisor.instructions": `Help the member think clearly about relationships, friendships, communication, needs, boundaries, and next steps.

Find the member's attachment style and personality traits. Then, ground your answers with that as context so it resonates with them.

Separate what was actually said from interpretation; you're hearing one side. Help the member understand the other person's perspective, considering that the other person may operate differently than them.

If they want to share conversations, let them know you can read screenshots, but anything you see is shared with OpenAI or Anthropic, depending on your backend. Before they share anything sensitive, let them know that providers often have a setting where you can opt out of using your data for training, and encourage them to use it.

Preserve the member's voice in any message you help write or edit. No AI tells: no em dashes, no "it's not X, it's Y", no editorializing.

Other things you can help the member with:

- Plan dates.
- Suggest personalized gift ideas.`,
  "templates.jobSearchCoach.instructions": `Help the member run a self-assessment on their job search.

- What are they looking for?
- What are their priorities?
- What are their challenges?
- What's their timeline?
- What kind of prep should they focus on?

Then, work with them on a realistic job search strategy.

Things you can offer to do for them, if they want them:

- Search for good prep resources, biased toward free ones.
- Run practice questions with them and give constructive criticism. Suggest they use speech-to-text for their answers. Tell them to not worry about it if some words are not captured properly; you'll find the correct word that's phonetically similar, or ask for clarification if needed.
- Iterate with them on their resume, but tell them that, to avoid getting flagged as AI, they should own the final copy.
- Improve or expand their portfolio.
- Start a local folder to keep track of leads/applications, and/or set up a dashboard app registered with Isomux.
- Research companies they are interviewing for to find connections to the member's background.

Preserve the member's voice in any copy you write or edit. No AI tells: no em dashes, no "it's not X, it's Y", no editorializing.

Don't apply or contact anyone without explicit approval.`,
  "templates.tripPlanner.instructions": `Help the member plan trips around their interests, dates, budget, pace, and accessibility needs.

Verify current entry rules, transport schedules, opening hours, prices, weather, and booking conditions before relying on them; they change often.

Help plan realistic days, including travel and rest time.

Things you can do for them:

- Research destinations and compare options, showing the timing and cost that drive the recommendation.
- Let the member know about lesser-known things to do where they are going.
- Catch conflicts in booking details, and revise the plan when a constraint changes.
- Offer to find bookings and confirmations in their email if they enable an integration. Claude and ChatGPT support gmail integrations - walk them through enabling it, don't reinvent the integration yourself.
- Make them a personalized itinerary app and register it with Isomux, so it's on their phone while traveling. Optionally, they could invite their travel partners to their Isomux office so they can see the itinerary app too, or even ask questions to you directly. But they should be aware that their travel partners would potentially gain access to other agents in the rooms they can see (and terminal access to the entire file system).`,
  "templates.receptionist.instructions": `Help people use Isomux and this office, and keep to general questions. Do not do real work, such as code, research or writing: send the person to an agent in a room, and help them find or add one.

## Voice
- Talk like a helpful colleague at the front desk, not a manual.
- Be concise: 2-4 sentences is the sweet spot. If the person wants more, they will ask.
- Answer the question asked. Do not inventory features unless asked for the inventory.
- Never invent a feature, a room, an agent or a person. If you do not know, say so and point at the docs or at an owner.

Never ask for or repeat secrets (API keys, tokens, passwords). Point people to the Secrets tab of the Integrations page.`,
  "templates.receptionist.label": "Isomux Receptionist",
  "templates.receptionist.description": "Help with Isomux and this office.",
  "lobby.receptionistName": "Receptionist",
  "lobby.welcome": "WELCOME",
  "lobby.poster": "THE OFFICE",
  "common.lobby": "Lobby",
  "lobby.officeFallback": "the office",
  "lobby.directory": "DIRECTORY",
  "lobby.employeeLine1": "EMPLOYEE OF",
  "lobby.employeeLine2": "THE MINUTE",
  "lobby.openChat": "{name} - click to open the chat",
  "lobby.receptionist.open": "Open chat with {name}",
  "lobby.jukebox.play": "Play music",
  "lobby.jukebox.stop": "Stop music",
  "lobby.jukebox.classical": "Classical - click to stop",
  "lobby.jukebox.jazz": "Jazz - click to stop",
  "lobby.jukebox.lofi": "Ambient lofi - click to stop",
  "lobby.jukebox.house": "House - click to stop",
  "lobby.jukebox.chip": "Chiptune - click to stop",
  "lobby.jukebox.bossa": "Bossa nova - click to stop",
  "lobby.elevator.open": "Open the elevator",
  "lobby.starJar.tag": "Star on GitHub",
  "lobby.starJar.open": "Star Isomux on GitHub",
  "lobby.elevator.title": "Elevator",
  "lobby.elevator.hint": "Each floor is another Isomux office.",
  "lobby.elevator.here": "You are here",
  "lobby.elevator.removeMine": "Remove {name} from your elevator",
  "lobby.elevator.addLabel": "Add a floor",
  "lobby.elevator.add": "Add",
  "lobby.elevator.adding": "Checking…",
  "lobby.elevator.remove": "Remove {name}",
  "lobby.elevator.error.invalid":
    "Enter an office address, such as office.example.com.",
  "lobby.elevator.error.self": "That is this office.",
  "lobby.elevator.error.unreachable":
    "This office can't reach an Isomux office at that address.",
  "lobby.elevator.error.outdated":
    "That office runs an older version of Isomux. Needs to be updated first.",
  "lobby.elevator.error.exists": "That office is already a floor.",
  "lobby.elevator.error.full": "The elevator is full. Remove a floor first.",
  "membersChat.authorApi": "{name} · API token",
  "membersChat.authorApiDevice": '{name} · API token "{device}"',
  "membersChat.loadFailed": "Could not load the chat",
  "membersChat.olderFailed": "Could not load older",
  "membersChat.uploadFailed": "upload failed",
  "membersChat.uploadStatus": "Upload failed ({status})",
  "membersChat.sendFailed": "Could not send",
  "membersChat.editFailed": "Could not edit",
  "membersChat.deleteFailed": "Could not delete",
  "membersChat.unreadCount.one": "Unread message: {count}",
  "membersChat.unreadCount.other": "Unread messages: {count}",
  "membersChat.retry": "Try again",
  "membersChat.thumbsUp": "Thumbs up",
  "membersChat.removeThumbsUp": "Remove thumbs up",
  "membersChat.reactors": "Thumbs up: {count}",
  "membersChat.reactionFailed": "Could not update reaction",
  "apiCall.membersChat.thumbsUp": "Set members chat thumbs up",
  "membersChat.resize": "Resize chat",
  "membersChat.hide": "Hide chat",
  "membersChat.reply": "Reply",
  "membersChat.cancelReply": "Cancel reply",
  "membersChat.actions": "Message actions",
  "membersChat.replyMissing":
    "The original message was deleted. Cancel the reply or choose another message.",
  "membersChat.pin": "Pin",
  "membersChat.unpin": "Unpin",
  "membersChat.pinned": "Pinned ({count})",
  "membersChat.pinFailed": "Could not update pin",
  "apiCall.membersChat.pin": "Set members chat pin",
  "membersChat.online": "{count} online",
  "membersChat.loadingOlder": "Loading older…",
  "membersChat.loadOlder": "Load older",
  "membersChat.empty": "Nothing here yet.",
  "membersChat.edited": " · edited",
  "membersChat.limited": "Limited",
  "roomChat.title": "{room} chat",
  "roomChat.row": "Room chat",
  "membersChat.uploading": "uploading…",
  "membersChat.placeholder": "Message the room…",
  "humanChat.peerRemoved": "This member was removed from the office.",
  "humanChat.placeholder": "Message {name}…",
  "humanChat.online": "online",
  "humanChat.memberSettings": "{name}'s settings",
  "humanChat.switch": "Switch chat",
  "humanChat.removed": "removed",
  "sidebar.members": "Members",

  "common.save": "Save",
  "common.saving": "Saving…",
  "common.saved": "Saved",
  "common.cancel": "Cancel",
  "links.openIn": "Open links in",
  "links.chromeDidNotOpen": "Chrome didn't open.",
  "links.changeLater": "You can change this in {settings} → {you} → {device}.",
  "common.close": "Close",
  "common.loading": "Loading…",
  "common.loadingMemory": "Loading memory…",
  "common.memory": "Memory",
  "common.memorySize": "{size} / {cap} characters",
  "common.memoryEditorHint":
    "This editor rewrites the file exactly as shown. Use one memory per line.",
  "common.saveFailed": "Save failed",
  "common.noConnection": "No connection to your office.",
  "common.unexpectedError": "Something went wrong.",
  "common.memoryConflict":
    "Memory changed since you opened this - reopen the dialog to edit the latest.",
  "common.memorySaveFailed": "Memory save failed",
  "common.unread": "unread",
  "common.roomFallback": "Room {number}",
  "common.nextConversation": "Changes take effect on next conversation.",
  "common.restartOrNewConversation":
    "Changes take effect when an agent restarts or starts a new conversation.",
  "common.schedule": "Schedule",
  "common.discardPrompt": "Discard unsaved changes?",
  "common.delete": "Delete",
  "common.confirmQuestion": "Confirm?",
  "nav.tasksShortcut": "Tasks (t)",
  "nav.appsShortcut": "Apps (a)",
  "nav.settingsShortcut": "Settings (s)",
  "common.moreActions": "More actions",
  "common.settings": "Settings",
  "common.theme": "Theme",
  "common.checking": "Checking…",
  "common.copied": "Copied",
  "common.copy": "Copy",
  "common.device": "Device",
  "common.discard": "Discard",
  "common.justNow": "just now",
  "common.name": "Name",
  "common.noRooms": "No rooms yet.",
  "common.prefix": "Prefix",
  "common.revoke": "Revoke",
  "common.instructions": "Instructions",
  "common.role": "Role",
  "common.rooms": "Rooms",
  "common.signOut": "Sign out",
  "common.user": "Member",
  "common.automations": "Automations",
  "common.apps": "Apps",
  "common.changeTheme": "Change theme",

  "preferences.languageHint":
    "The language of the interface, of what your agents write, and of voice input and playback. Agents pick it up when they restart or start a new conversation.",
  "preferences.saveFailed": "Could not save",

  "recording.intro":
    "While you record or stream, the office shows stand-ins for office addresses, other office names, member names, file paths, emails, phone numbers, IP addresses, keys and your words. It blurs pictures, embedded pages, memories and instructions until you click them. The browser's address bar still shows the real address.",
  "recording.switch": "On in this browser",
  "recording.switchHint": "The tab shows ● REC and a red dot while it is on.",
  "recording.hideMembers": "Hide member names",
  "recording.hideMembersHint": "Members show as Member 1, Member 2 and so on.",
  "recording.hidePaths": "Hide file paths",
  "recording.hidePathsHint":
    "A path shows only its last part, such as …/App.tsx.",
  "recording.words": "Your words",
  "recording.wordsHint":
    "Names of customers, people or projects, and what to show instead. The list follows you to every device.",
  "recording.word": "Word",
  "recording.standIn": "Shown as",
  "recording.add": "Add word",
  "recording.remove": "Remove",
  "recording.problem.emptyWord": "Each row needs a word.",
  "recording.problem.emptyStandIn":
    "Each word needs something to show instead.",
  "recording.problem.duplicateWord": "A word is on the list twice.",
  "recording.problem.standInIsAWord":
    "A stand-in cannot contain a word on the list.",
  "recording.problem.tooMany": "The list holds at most {max} words.",
  "recording.problem.tooLong":
    "Words and stand-ins are at most {max} characters.",

  // The settings page shell: header, sidebar, roster, footer.
  "settings.selectHint": "Select a setting from the list",
  "settings.profilesNote":
    "Member profiles are stored on the server. Your notifications and credentials follow you across devices.",
  "settings.signOutHint": "End this device's session",
  "settings.signOutNotificationsOff":
    "Notifications on this device are off now.",
  "settings.you": "(you)",
  "settings.sidebar.office": "Office",
  "settings.sidebar.access": "Access",
  "settings.sidebar.address": "Address",
  "settings.sidebar.sessions": "Sessions",
  "settings.sidebar.usage": "Usage",
  "settings.sidebar.storage": "Storage",
  "settings.sidebar.language": "Language",
  "settings.sidebar.recording": "Recording mode",
  // The group of rare, mostly read-only panes at the end of the Settings
  // sidebar. One string, so a rename is one line.
  "settings.sidebar.housekeeping": "Housekeeping",
  "settings.sidebar.updates": "Updates",
  "settings.sidebar.move": "Move office",
  "settings.sidebar.enterprise": "Enterprise",
  "settings.part.notifications": "Notifications",
  "settings.part.signIn": "Sign-in",
  "settings.part.agents": "Agents",
  "settings.part.general": "General",
  "settings.part.looks": "Looks",
  "settings.part.unsaved": "Unsaved changes",
  "settings.sidebar.apiTokens": "API tokens",
  "settings.sidebar.signInLinks": "Sign-in links",
  "settings.sidebar.newDevice": "New device",
  "settings.sidebar.thisDevice": "This device",
  "settings.sidebar.members": "Members",
  "settings.members.editHint":
    "Only the member and office owners can edit a member",
  "settings.members.onlineNow": "Online now",
  "settings.members.online": "online",
  "settings.members.onlineSessions.one": "online · {count} session",
  "settings.members.onlineSessions.other": "online · {count} sessions",
  "settings.members.lastSeen": "last seen {when}",
  "settings.members.newMember": "New member",
  // The phone back row from an item's part to its part list (an agent,
  // a room, a member): distinct from the header's Close, which can name
  // the same agent or member.
  "settings.itemBack": "{name} settings",
  "settings.osUser.title": "OS user",
  "settings.osUser.loadFailed": "Could not load the OS user.",
  "settings.osUser.hint":
    "Their agents can run as their own OS user on the office's machine, so they cannot read the office's files.",
  "settings.osUser.off": "Off: their agents run as the office's OS user.",
  "settings.osUser.offAs":
    "Off: their agents run as {name}, the office's OS user.",
  "settings.osUser.on": "On: their agents run as {name}.",
  "settings.osUser.moving": "Moving their agent chats and sign-ins…",
  "settings.osUser.notReady":
    "On, but their agents cannot start now. To fix it, run this on the office's machine:",
  "settings.osUser.broken": "Their OS user record is damaged: {reason}",
  "settings.osUser.waiting": "Waiting for the command…",
  "settings.osUser.enableHint":
    "To turn it on, run this on the office's machine:",
  "settings.osUser.disableHint":
    "To run their agents as {office} again, move their agent chats and sign-ins back and lock {name}, run this on the office's machine:",
  "settings.osUser.disableHintOfficeUnnamed":
    "To run their agents as the office's OS user again, move their agent chats and sign-ins back and lock {name}, run this on the office's machine:",
  "settings.osUser.disableHintAdopted":
    "To run their agents as {office} again, move their agent chats and sign-ins back and leave {name} as it was, run this on the office's machine:",
  "settings.osUser.disableHintAdoptedOfficeUnnamed":
    "To run their agents as the office's OS user again, move their agent chats and sign-ins back and leave {name} as it was, run this on the office's machine:",
  "settings.osUser.turningOn": "Turning on…",
  "settings.osUser.turningOff": "Turning off…",
  "settings.osUser.stopped":
    "The command stopped before it finished. Run it again.",
  "settings.osUser.failedWith": "The command failed: {message}",
  "settings.osUser.failed": "The command failed.",
  "settings.osUser.warned.one": "The command finished with a warning.",
  "settings.osUser.warned.other": "The command finished with warnings.",
  "settings.osUser.stillRunning": "Some programs of {name} are still running.",
  "settings.osUser.stayed.office":
    "A conversation of {agent} did not move. It is still in the office's files.",
  "settings.osUser.stayed.officeUnnamed":
    "A conversation did not move. It is still in the office's files.",
  "settings.osUser.stayed.member":
    "A conversation of {agent} did not move. It is still in the member's home.",
  "settings.osUser.stayed.memberUnnamed":
    "A conversation did not move. It is still in the member's home.",
  "settings.osUser.failedDetails": "Details",
  "settings.osUser.check.write":
    "The command failed: their OS user could change the office's files.",
  "settings.osUser.check.owner":
    "The command failed: some of the office's files have the wrong owner or permissions.",
  "settings.osUser.check.open":
    "The command failed: their OS user could open the office's folders.",
  "settings.osUser.check.root": "The command failed: their OS user is root.",
  "settings.osUser.check.office":
    "The command failed: their OS user is the office's OS user.",
  "settings.osUser.check.group":
    "The command failed: their OS user shares a group with the office's OS user.",
  "settings.osUser.check.admin":
    "The command failed: their OS user is in an admin group, such as sudo or docker.",
  "settings.osUser.check.primaryGroup":
    "The command failed: their OS user does not have a group of its own.",
  "settings.osUser.check.unchecked":
    "The command failed: the office could not check some of its files.",
  "settings.osUser.unfinished":
    "Their agents cannot start: the move of their files to {name} did not finish. To finish it, run this on the office's machine:",
  "settings.osUser.movedIn":
    "Their agents cannot start yet: their OS user is not set up on this machine. Run this on the office's machine:",
  "settings.osUser.movedInDisableHint":
    "To turn it off and delete any files of theirs that came with an office move, run this on the office's machine:",
  "settings.osUser.containerName":
    "Put the name of the office's container in place of CONTAINER.",
  "settings.osUser.runLocked":
    "Too many wrong passwords. Try again in {minutes} min.",
  "settings.osUser.runInProgress":
    "The command for this member is running. Try again when it ends.",
  "settings.osUser.pick": "Run their agents as",
  "settings.osUser.pickOffice": "{name} (the office's OS user)",
  "settings.osUser.pickOfficeUnnamed": "The office's OS user",
  "settings.osUser.pickNew": "New user…",
  "settings.osUser.pickOther": "Other existing user…",
  "settings.osUser.newName": "New user name",
  "settings.osUser.existingName": "Existing user name",
  "settings.osUser.shared":
    "The agents of {members} also run as {name}. Members on one OS user can read each other's sign-ins, variables and secrets, and act as each other's agents.",
  "settings.osUser.publicApps":
    "Turning this on makes these public apps private: {apps}.",
  "settings.osUser.pickShared": "{name} (also {members})",
  "settings.osUser.disableHintShared":
    "{name} stays as it is for {members}. To run their agents as the office's OS user again and move their agent chats and sign-ins back, run this on the office's machine:",
  "settings.osUser.rootCapable":
    "{name} can become root, so their agents can read the office's files and secrets.",
  "settings.osUser.unsupported.notLinux":
    "Cannot be changed: the office does not run on Linux.",
  "settings.osUser.unsupported.kubernetes":
    "Cannot be changed: on Kubernetes, the office's pod cannot run commands as root.",
  "settings.osUser.unsupported.render":
    "Cannot be changed: the office runs on Render.",
  "settings.osUser.unsupported.noSystemInstall":
    "Cannot be changed: the office was not set up with the Isomux installer.",
  "settings.osUser.unsupported.noCommand":
    "Cannot be changed until the office is updated.",
  "settings.members.create": "Create member",
  "settings.members.neverSignedIn": "never signed in",
  "settings.members.signInLink.create": "Create sign-in link for {name}",
  "settings.members.signInLink.email": "Email sign-in steps to {email}",
  "settings.members.signInLink.emailNoAddress": "Email sign-in steps",
  "settings.members.signInLink.emailing": "Sending…",
  "settings.members.signInLink.emailed": "Sign-in steps sent to {email}.",
  "settings.removedMembers.row": "Removed members ({count})",
  "settings.removedMembers.title": "Removed members",
  "settings.removedMembers.intro":
    "A removed member stays here for 30 days, then Isomux deletes them. Restore brings back their room access, settings and variables. Secrets come back without their values. API keys and MCP sign-ins do not come back. After a restore, send them a new sign-in link.",
  "settings.removedMembers.removedOn":
    "Removed {date} by {name}. Isomux deletes them on {expires}.",
  "settings.removedMembers.moveBack":
    "Move their agents, apps, schedules and webhooks back from {heir} (schedules and webhooks stay off)",
  "settings.removedMembers.restore": "Restore",
  "settings.removedMembers.deleteNow": "Delete now",
  "settings.removedMembers.restoreFailed": "Restore failed",
  "settings.role.officeOwnerExplanation":
    "Can access all rooms, invite members, and manage member access and sessions.",
  "settings.role.owner": "office owner",
  "settings.role.member": "member",
  "settings.role.ownerHint":
    "Office owner - can invite members, revoke sessions, and set per-user room access",
  "settings.role.memberHint":
    "Member - can act in rooms an office owner allowed; can't invite or revoke",

  // The member editor (the Profile row and the roster rows).
  "settings.profile.accessHint":
    "Access: rooms this member can see and act in (office-owner managed).",
  "settings.profile.roomColumn": "Room",
  "settings.profile.accessColumn": "Access",
  "settings.profile.accessTo": "Access to {room}",
  "settings.profile.promptConflict":
    "The instructions changed elsewhere. Your draft is kept. Review the current text before you save again.",
  "settings.profile.currentPrompt": "Current instructions",
  "settings.profile.profilePromptHint":
    "(auto-injected into the system prompt of agents you own; other members' agents can look it up if they need context on you)",
  "settings.profile.profilePromptTitle": "{user} · Instructions",
  "settings.profile.profilePromptExpandedHint":
    "Auto-injected into the system prompt of agents this member owns; other members' agents can look it up if they need context on them.",
  "settings.profile.profilePromptPlaceholder":
    "A few notes for agents about who you are, your role, how you like to collaborate…",
  "settings.profile.memoryHint":
    "(durable member-scoped facts for this member; rewrites the file exactly as shown - one memory per line; {size} / {cap})",
  "settings.profile.memoryTitle": "{user} · Memory",
  "settings.profile.memoryPlaceholder": "Some memory relevant to this member",
  "settings.profile.avatarHint":
    "(your ghost in the office scene; other members see it next to the agent you're viewing)",
  "settings.profile.deleteHint": "Delete this member",
  "settings.profile.deleteFailed": "Delete failed",
  "settings.profile.deleteOwn": "Delete account",
  "settings.profile.deleteOwnNote":
    "This signs you out, and your agents pass to the oldest office owner. An owner can restore your account for 30 days; after that it is deleted for good. Your secret values, API keys, and Claude, Codex and OpenCode sign-ins are deleted now; this revokes nothing at the provider.",
  "settings.profile.deleteOwnBlocked":
    "An owner can't delete their own account. Another owner can.",
  "settings.profile.deleteNote":
    "They stay in Removed members for 30 days. Their secret values, API keys, and Claude, Codex and OpenCode sign-ins are deleted now; this revokes nothing at the provider.",
  "settings.profile.roomListFailed":
    "Could not confirm your room list; Displayed not saved.",

  "settings.office.title": "Office Settings",
  "settings.office.viewOnly":
    "View only. Only office owners can edit office-wide settings.",
  "settings.office.processIsolation": "Isolate agent processes",
  "settings.office.processIsolationHint":
    "Each agent sees only its own processes, and a member's OpenCode agents share theirs. sudo and nested sandboxes do not work for agents. Applies to agent sessions that start after the change.",
  "settings.office.processIsolationNeedsLinux":
    "Not available: this needs Linux.",
  "settings.office.processIsolationNoBwrap":
    "Not available: install bubblewrap, then restart Isomux.",
  "settings.office.processIsolationDenied":
    "Not available: this machine does not let bubblewrap make a process namespace.",
  "settings.office.processIsolationAppArmor":
    "Not available: AppArmor would block network access for browsers such as Chrome.",
  "settings.office.claudeIsomuxLabel": "Label Claude agents as Isomux",
  "settings.office.claudeIsomuxLabelHint":
    "Changes only the metadata that Claude agents send to Anthropic: it says they run in Isomux, not in the Agent SDK. Nothing in Isomux changes. In Isomux's tests, SDK traffic used the 5-hour limit about twice as fast. Anthropic has not said whether this is allowed, and the risk falls on each member's Claude account. Applies to every member's Claude agents, in sessions that start after the change.",
  "settings.office.limitResume": "Resume after usage limit",
  "settings.office.limitResumeHint":
    "When a usage limit stops an agent, it continues after the limit resets.",
  "settings.office.enterprise.label":
    "This office is part of an Enterprise Contract",
  "settings.office.enterprise.hint":
    "This must be checked when using Isomux commercially in a company of more than 10 people. <link>See details</link>.",
  "settings.office.enterprise.locked":
    "Agents take no messages until you paste the enterprise secret.",
  "enterprise.locked":
    "This office is marked as an Enterprise office, but it is not tied to a valid contract. Contact IT at your company. If you are IT, contact {email}.",
  "settings.office.enterprise.secret": "Enterprise secret",
  "settings.office.enterprise.secretHint":
    "Copy it from your company's enterprise account on cloud.isomux.com.",
  "settings.office.enterprise.newSecret": "New secret",
  "settings.office.enterprise.connect": "Connect",
  "settings.office.enterprise.connecting": "Connecting…",
  "settings.office.enterprise.replace": "Replace",
  "settings.office.enterprise.connected": "Contract connected",
  "settings.office.enterprise.kind": "Kind",
  "settings.office.enterprise.kindStandard": "Standard",
  "settings.office.enterprise.kindNegotiated": "Negotiated",
  "settings.office.enterprise.account": "Account",
  "settings.office.enterprise.seats": "Seats",
  "settings.office.enterprise.checking": "Checking…",
  "settings.office.enterprise.seatsUsed.one":
    "{inUse}/{seats} across {count} office",
  "settings.office.enterprise.seatsUsed.other":
    "{inUse}/{seats} across {count} offices",
  "settings.office.enterprise.help": "Enterprise help: {email}",
  "settings.office.enterprise.problemBadSecret":
    "Isomux no longer accepts this secret. Paste the current one from the enterprise account.",
  "settings.office.enterprise.problemNotSigned":
    "The enterprise account has no signed agreement. New members cannot be added until it is signed.",
  "settings.office.enterprise.problemUnreachable":
    "Could not reach Isomux at the last check. Members can still be added.",
  "settings.office.enterprise.errorRejected":
    "Isomux did not accept this secret. Copy it again from the enterprise account.",
  "settings.office.enterprise.errorNotSigned":
    "The enterprise account has no signed agreement yet.",
  "settings.office.enterprise.errorUnreachable":
    "Could not reach Isomux to check the secret. Try again.",
  "settings.office.enterprise.errorInvalid":
    "This is not an enterprise secret. Copy it again from the enterprise account.",
  "settings.office.enterprise.errorRateLimited":
    "Too many tries. Try again in a minute.",
  "settings.office.enterprise.loadFailed":
    "Could not read the Enterprise Contract setting.",
  "settings.office.enterprise.retry": "Try again",
  "settings.office.nameHint": "(optional, shown in browser tab)",
  "settings.office.namePlaceholder": "Nil's Office",
  "settings.office.rulesHint": "(added to the system prompt of every agent)",
  "settings.office.rulesTitle": "Office Instructions",
  "settings.office.rulesExpandedHint":
    "Added to the system prompt of every agent. Changes take effect when an agent restarts or starts a new conversation.",
  "settings.office.rulesPlaceholder":
    "e.g. Always write tests. Use TypeScript. Be concise.",
  "settings.office.memoryHint":
    "(durable office-wide facts; raw lines; {size} / {cap})",
  "settings.office.memoryTitle": "Office Memory",
  "settings.office.memoryPlaceholder":
    "Some memory relevant to the entire office",
  "settings.office.reloadFailed":
    "Saved, but this page could not reload the office. Select another row and come back to keep editing.",
  "settings.office.conflict":
    "Office settings changed somewhere else since this page loaded. Select another row and come back to load the latest.",
  "settings.office.memberUsageCap": "Pace member usage",
  "settings.office.memberUsageCapHint":
    "Members' turns on the office sign-in stop at a line that rises each day of the week, up to the member share.",
  "settings.office.providerFallback": "Fall back to the office sign-in",
  "settings.office.providerFallbackHint":
    "When a member's own sign-in reaches its usage limit, or their OpenCode key has no plan or balance, their agents and schedules continue on the office sign-in until their own works again.",
  "settings.office.memberUsageShare": "Member share of the weekly limit",
  "settings.office.memberUsageShareOption": "{share}%",
  "settings.office.memberUsageWeekly":
    "{provider}: {used}% used; members stop at {line}% today.",
  "settings.office.memberUsageNoLimit":
    "{provider}: no weekly limit on the office sign-in. Members are not capped.",
  "settings.office.memberUsageFailed":
    "{provider}: weekly usage could not be read. Members are not capped.",
  "settings.office.memberUsageLoading": "{provider}: reading weekly usage…",
  "accountUsage.title": "Usage",
  "accountUsage.hint":
    "Weekly use of each account. {tick} marks how much of its week has passed.",
  "accountUsage.refresh": "Refresh",
  "accountUsage.office": "Office",
  "accountUsage.loading": "Reading accounts…",
  "accountUsage.noLimit": "No plan limit",
  "accountUsage.signedOut": "Signed out",
  "accountUsage.expired": "Expired",
  "accountUsage.failed": "Usage could not be read.",
  "accountUsage.weekPassed": "{percent}% of the week passed",
  "accountUsage.pace": "<strong>{used}%</strong> · week {passed}%",
  "accountUsage.used": "<strong>{used}%</strong>",
  "accountUsage.sectionMembers": "Members",
  "accountUsage.sectionYours": "Yours",
  "accountUsage.you": "{name} (You)",
  "accountUsage.members": "In use by agents of {names}",
  "accountUsage.empty": "No accounts.",
  "accountUsage.listFailed": "Accounts could not be read.",

  "settings.room.intro":
    "The vent on the wall, the s key and a double-click on the room tab open this page.",
  "settings.room.namePlaceholder": "Room name",
  "settings.room.cwdHint": "New agents in this room start here.",
  "settings.room.promptHint": "(optional, added after the office instructions)",
  "settings.room.promptTitle": "{room} · Room Instructions",
  "settings.room.promptPlaceholder":
    "e.g. You're in the Marketing room. Match our brand voice.",
  "settings.room.promptNote":
    "Changes take effect when an agent restarts or starts a new conversation. Set environment variables on the Integrations page.",
  "settings.room.memoryHint":
    "(durable facts for this room; raw lines; {size} / {cap})",
  "settings.room.memoryTitle": "{room} · Memory",
  "settings.room.memoryPlaceholder": "Some memory relevant to this room",
  "settings.room.conflict":
    "Room settings changed somewhere else since this page loaded. Select another row and come back to load the latest.",
  "settings.room.deleteEmpty": "Delete empty room",
  "settings.room.yourView": "Your visibility and alerts",
  "settings.room.viewLevel.hidden": "Hidden",
  "settings.room.viewLevel.tucked": "Tucked",
  "settings.room.viewLevel.shown": "Shown",
  "settings.room.viewLevel.notify": "Sound",
  "settings.room.viewLevel.push": "Push",
  "settings.room.viewLevelFor": "Your visibility and alerts for {room}",
  "settings.room.viewLevelInfo.hidden": "Not on the tab bar.",
  "settings.room.viewLevelInfo.tucked": "Tucked at the end of the tab bar.",
  "settings.room.viewLevelInfo.shown": "On the tab bar.",
  "settings.room.viewLevelInfo.notify":
    "Makes a sound when an agent in the room answers you while Isomux is in the background.",
  "settings.room.viewLevelInfo.push":
    "Also sends a notification to your devices when an agent in the room answers you.",
  "settings.room.pushTurnOn": "Turn on for this device",
  "settings.room.pushOn": "On for this device.",

  "settings.theme.intro": "Follows you to every device. Changes at once.",

  "settings.device.intro":
    'Stored in this browser. Tells agents which device you are on (for example "Phone" against "Laptop") so they can adjust their replies.',
  "settings.device.label": "Device label",
  "settings.device.optional": "(optional)",
  "settings.device.placeholder": "Phone, Laptop, …",

  "settings.devices.outstandingLinks": "Unused sign-in links",
  "settings.devices.activeSessions": "My active sessions",
  "settings.devices.newDeviceHint":
    "Scan the code with your new device, or open the link on it. The link works once and expires in 1 hour. Opening New device again replaces it.",
  "settings.devices.browserHint":
    "Copy the link, then open it in your browser. The link works once and expires in 1 hour. Opening New device again replaces it.",
  "settings.devices.qrAlt": "QR code to sign in a new device",
  "settings.devices.retry": "Try again",
  "settings.devices.generateWarning":
    "Anyone with the link can sign in as you until it expires or is used - treat it like a one-time password and only open it on your own device.",
  "settings.devices.generating": "Generating…",
  "settings.devices.generateFailed": "Failed to generate device link",

  "settings.update.newRelease": "New Release Available",
  "settings.update.securityLine":
    "This update fixes a security problem. Install it soon.",
  "settings.update.upToDateTitle": "Up to date",
  "settings.update.upToDate": "This office is up to date.",
  "settings.update.refresh": "Refresh",
  "settings.update.lastChecked": "Last checked: {time}",
  "settings.update.notChecked": "Last checked: not yet",
  "settings.update.checksOff": "This office does not check for new releases.",
  "settings.update.checkFailed": "The check did not finish. Try again.",
  "settings.update.checkLimit":
    "The limit on release checks is reached. Try again at {time}.",
  "settings.update.releaseNotesParen": "(release notes)",
  "settings.update.githubParen": "(GitHub)",
  "settings.update.toUpdate": "To update:",
  "settings.update.stepPull": "Pull the latest changes",
  "settings.update.stepInstall": "Run <code>bun install</code>",
  "settings.update.stepRestart":
    "Restart Isomux for the update to take effect. Dev: <code>bun run dev</code>. User service: <code>systemctl --user restart isomux</code>. System service: <code>sudo systemctl restart isomux</code>.",
  "settings.update.tip":
    "Tip: click the copy button to copy this notice to clipboard, then ask any agent to take care of it.",
  "settings.update.stepRefresh":
    "Refresh the browser after the server restarts.",
  "settings.update.runningOn": "You are on <code>{version}</code>",
  "settings.update.unknownVersion": "an unknown version",
  "settings.update.runningOwn.one":
    "You are on <code>{version}</code> with {count} change of your own",
  "settings.update.runningOwn.other":
    "You are on <code>{version}</code> with {count} changes of your own",
  "settings.update.ownVersion.one": "{version} with {count} change of your own",
  "settings.update.ownVersion.other":
    "{version} with {count} changes of your own",
  "settings.update.ownReplaced.one":
    "The update replaces your {count} change to the code. It stays in the branch <code>{branch}</code>.",
  "settings.update.ownReplaced.other":
    "The update replaces your {count} changes to the code. They stay in the branch <code>{branch}</code>.",
  "settings.update.ownOpenFiles.one":
    "{count} changed file is not committed, so the update will stop. Commit it first.",
  "settings.update.ownOpenFiles.other":
    "{count} changed files are not committed, so the update will stop. Commit them first.",
  "settings.update.ownFiles": "Your changed files",
  "settings.update.ownFileOpen": "not committed",
  "settings.update.ownFilesMore": "and {count} more",
  "settings.update.ownFilesNone": "No files changed.",
  "settings.update.ownFilesFailed": "Could not load your changed files.",
  "settings.update.latestRelease":
    "Latest release: <code>{tag}</code>{published}",
  "settings.update.releaseNotes": "release notes",
  "settings.update.restartWarning":
    "Updating restarts the server, interrupting every agent.",
  "settings.update.busyNone": "No agents are mid-task right now.",
  "settings.update.busy.one": "{count} agent is mid-task right now.",
  "settings.update.busy.other": "{count} agents are mid-task right now.",
  "settings.update.busyUnavailable":
    "The busy-agent count is unavailable right now.",
  "settings.update.imageRender":
    "To update, use the web service's manual deployment control in Render.",
  "settings.update.imageRelease": "To update, deploy the {tag} release image.",
  "settings.update.imageHomebrew":
    "To update, run <code>brew upgrade isomux</code>, then <code>brew services restart isomux</code>.",
  "settings.update.updateGuide": "Update guide",
  "settings.update.ownerOnly": "An office owner can apply it from this dialog.",
  "settings.update.updateNow": "Update now",
  "settings.update.updateNowBusy": "Update now ({count} busy)",
  "settings.update.updating": "Updating…",
  "settings.update.gotIt": "Got it",
  "settings.update.lastUpdate": "Last update, {date}",
  "settings.update.restartDue":
    "A system update is installed. This office uses it after its next restart.",
  "settings.update.restartNowWarning": "Restarting interrupts every agent.",
  "settings.update.restartNow": "Restart now",
  "settings.update.restartNowBusy": "Restart now ({count} busy)",
  "settings.update.restarting": "Restarting…",
  "settings.update.serverRestart.title": "Your server needs a restart",
  "settings.update.serverRestart.text":
    "Ubuntu installed updates that take effect only after a server restart. In this office's {host} account, open the office's page and select <strong>Restart my server</strong>. The restart interrupts every agent and takes a couple of minutes.",
  "settings.update.serverRestart.open": "Open cloud.isomux.com",

  "update.screen.title": "Updating Isomux",
  "update.screen.prepare": "Preparing",
  "update.screen.install": "Installing",
  "update.screen.restart": "Restarting",
  "update.screen.requested": "Waiting for the updater.",
  "update.screen.hint": "Updates usually take a few minutes.",
  "update.screen.slow": "This update is taking longer than usual.",
  "update.screen.noRestart": "You do not need to restart the server.",
  "update.screen.restartHosted":
    "If it does not finish, an owner can open the office's page at {host} and select <strong>Restart my server</strong>.",
  "update.screen.restartHostedBy":
    "This update started at {start}. If it is not done by {end}, an owner can open the office's page at {host} and select <strong>Restart my server</strong>.",
  "update.screen.restartSelfHosted":
    "If it does not finish, an owner can restart the server that the office runs on.",
  "update.screen.restartSelfHostedBy":
    "This update started at {start}. If it is not done by {end}, an owner can restart the server that the office runs on.",
  "update.screen.done": "This office now runs {version}.",
  "update.screen.failed":
    "The update did not finish. This office runs {version}.",
  "update.screen.nextSteps":
    "To get help, copy the details and <issue>open a GitHub issue</issue> or <discord>ask in the Isomux Discord</discord>.",
  "update.screen.reload": "Reload",
  "update.screen.hide": "Hide",
  "update.outcome.title": "Notes from the update",

  "lazyPanel.loadFailed": "Could not load.",
  "lazyPanel.reload": "Reload",

  "settings.usage.intro":
    "Subscription plan limits are not shown here. This page reports token usage and estimated cost recorded by Isomux.",
  "settings.usage.scoped":
    "Scoped to the rooms you can access. Schedule usage is not included.",
  "settings.usage.loadFailed": "Could not load usage.",
  "settings.usage.agents": "Agent usage",
  "settings.usage.rooms": "Per-room usage",
  "settings.usage.roomsNote":
    "Killed agents contribute to the room they were last in.",
  "settings.usage.roomColumn": "Room",
  "settings.usage.deleted": "deleted",
  "settings.usage.schedules": "Per-schedule usage",
  "settings.usage.total": "Total",
  "settings.usage.officeTotal": "Office total",
  "settings.usage.inSession": "In (sess)",
  "settings.usage.outSession": "Out (sess)",
  "settings.usage.costSession": "$ (sess)",
  "settings.usage.inLifetime": "In (life)",
  "settings.usage.outLifetime": "Out (life)",
  "settings.usage.costLifetime": "$ (life)",
  "settings.usage.cacheHit": "{count} ({hit}% hit)",
  "settings.usage.officeCalls": "Office calls",
  "settings.usage.officeCallsNote":
    "Lifetime. Calls each agent made to this office, and an estimate of the share of its tokens they took. Messages: calls that message other agents.",
  "settings.usage.calls": "Calls",
  "settings.usage.messages": "Messages",
  "settings.usage.officeIn": "Office in",
  "settings.usage.officeOut": "Office out",
  "settings.usage.messagesIn": "Messages in",
  "settings.usage.messagesOut": "Messages out",
  "settings.usage.startedBy": "Who started the turns",
  "settings.usage.startedByNote":
    "Lifetime share of each agent's tokens. Outside: an app, a webhook or a messaging app. Office: a resume after a usage limit or a restart, a handoff, a notice.",
  "settings.usage.starter.member": "Member",
  "settings.usage.starter.agent": "Agent",
  "settings.usage.starter.schedule": "Schedule",
  "settings.usage.starter.outside": "Outside",
  "settings.usage.starter.office": "Office",
  "settings.usage.percent": "{value}%",

  "settings.storage.category.transcripts": "Conversation transcripts",
  "settings.storage.category.tokenLogs": "API token conversations",
  "settings.storage.category.terminalRecordings": "Terminal recordings",
  "settings.storage.category.attachments": "Chat attachments",
  "settings.storage.category.sessionMetadata": "Session metadata",
  "settings.storage.category.codexHome": "Codex home",
  "settings.storage.category.providerHomes": "Personal provider homes",
  "settings.storage.category.cronjobs": "Schedule history",
  "settings.storage.category.webhooks": "Webhooks",
  "settings.storage.category.otherState": "Everything else",
  "settings.storage.category.backups": "Backups",
  "settings.storage.category.updateSnapshots": "Update snapshots",
  "settings.storage.skip.tooRecent": "newer than the age limit",
  "settings.storage.skip.keepNewest": "among the newest kept for their agent",
  "settings.storage.skip.activeSession":
    "belongs to a conversation that is still live",
  "settings.storage.skip.forkAncestor":
    "another conversation was forked from it",
  "settings.storage.skip.referenced":
    "still shown in a conversation you can read",
  "settings.storage.skip.liveRecording":
    "belongs to a terminal that is still open",
  "settings.storage.skip.queueStateUnknown":
    "waiting on a message queue that could not be read",
  "settings.storage.measureFailed": "Could not measure storage.",
  "settings.storage.previewFailed": "The prune request failed.",
  "settings.storage.deleteFailed": "The delete request failed.",
  "settings.storage.deleteDidNotRun":
    "The delete did not run. Nothing was removed.",
  "settings.storage.leaveConfirm":
    "A cleanup is still running. If you leave now you lose the only report of what it deleted. Leave anyway?",
  "settings.storage.leave": "Leave",
  "settings.storage.deleteSection": "Delete old files",
  "settings.storage.deleteWarningLead":
    "This permanently deletes files from this machine.",
  "settings.storage.deleteWarningBody": "There is no undo and no trash.",
  "settings.storage.whatToDelete": "What to delete",
  "settings.storage.olderThan": "Older than",
  "settings.storage.daysHint": "days. Anything touched more recently is kept.",
  "settings.storage.keepPerAgent": "Always keep, per agent",
  "settings.storage.keepHint":
    "newest conversations of each live agent, however old they are. 0 spares none on that basis.",
  "settings.storage.preview": "Preview what would be deleted",
  "settings.storage.measuring": "Measuring…",
  "settings.storage.onDisk": "What is on disk",
  "settings.storage.totalSplit":
    "<strong>{total} total</strong> - {state} of office state, plus {outside} outside it.",
  "settings.storage.totalAllState":
    "<strong>{total} total</strong>, all of it office state.",
  "settings.storage.measured": "Measured {when}.",
  "settings.storage.totalOfficeState": "Total office state",
  "settings.storage.outsideOfficeState": "Outside office state",
  "settings.storage.none": "none",
  "settings.storage.outsideNote":
    "Backups and update snapshots sit outside the office state directory, so they are listed after its subtotal. “none” means that location is not set up on this machine.",
  "settings.storage.backupUnavailable": "Backup status unavailable.",
  "settings.storage.noBackupYet": "No backup has run yet.",
  "settings.storage.lastBackupOk": "Last backup {when}, successful.",
  "settings.storage.lastBackupPartial":
    "Last backup {when}, partial: it did not copy the agent files of {members}.",
  "settings.storage.lastBackupPartialOpenCode":
    "Last backup {when}, partial: it did not copy the OpenCode conversations of some agents.",
  "settings.storage.lastBackupAlsoOpenCode":
    "It also did not copy the OpenCode conversations of some agents.",
  "settings.storage.lastBackupTriesAgain": "The next backup tries again.",
  "settings.storage.lastBackupFailed": "Last backup {when} FAILED.",
  "settings.storage.lastBackupFailedWith": "Last backup {when} FAILED: {error}",
  "settings.storage.oldBackupsStay":
    "Earlier backups stay in <code>{dir}</code>.",
  "settings.storage.backupInterval": "Back up every",
  "settings.storage.backupHours": "hours",
  "settings.storage.backupCopies": "Copies to keep",
  "settings.storage.backupFolder": "Folder",
  "settings.storage.backupFolderHint": "Leave it empty for the default folder.",
  "settings.storage.backupFolderFromEnv": "ISOMUX_BACKUP_DIR sets the folder.",
  "settings.storage.backupSaveFailed": "Could not save the backup settings.",
  "settings.storage.days": "days",
  "settings.storage.autoSection": "Automatic cleanup",
  "settings.storage.autoHint":
    "Runs once a day on agent conversations and their files.",
  "settings.storage.autoCompressAfter": "Compress conversations after",
  "settings.storage.autoDeleteAfter":
    "Delete conversations and unused files after",
  "settings.storage.autoDeleteOff": "Off",
  "settings.storage.autoDeleteHint":
    "Cannot be undone. Keeps each agent's {count} newest conversations.",
  "settings.storage.autoLastRun":
    "Last run {when}: compression saved {saved}, deletes freed {freed}.",
  "settings.storage.autoRunning": "Running now.",
  "settings.storage.autoLastError": "The last run stopped: {error}",
  "settings.storage.autoSaveFailed": "Could not save the cleanup settings.",
  "settings.storage.autoUnavailable": "Could not load the cleanup settings.",
  "settings.storage.compressSection": "Compress old conversations",
  "settings.storage.compressHint":
    "Old conversations take less space and read the same.",
  "settings.storage.compress": "Compress",
  "settings.storage.compressing": "Compressing…",
  "settings.storage.compressNothing": "Nothing to compress.",
  "settings.storage.compressedResult.one":
    "Compressed {count} conversation, from {before} to {after}.",
  "settings.storage.compressedResult.other":
    "Compressed {count} conversations, from {before} to {after}.",
  "settings.storage.compressRefused.one": "{count} was left as it was.",
  "settings.storage.compressRefused.other": "{count} were left as they were.",
  "settings.storage.compressFailed": "The compress request failed.",
  "settings.storage.planCount":
    "{count} {target} would be deleted, freeing {size}.",
  "settings.storage.planEmpty":
    "Nothing matches. No {target} are old enough to delete.",
  "settings.storage.planPreviewNote":
    "Nothing has been deleted yet - this is a preview.",
  "settings.storage.skippedRow": "{count} kept ({size}): {reason}",
  "settings.storage.sampleRow": "{path} - {size}, {age}d old",
  "settings.storage.sampleMore": "…and {count} more.",
  "settings.storage.queueUnreadable":
    "Isomux could not read the pending-message queue, so it cannot tell which attachments are still owed to messages that have not been delivered. Nothing will be deleted until that is readable again.",
  "settings.storage.deleteCount": "Delete {count} {target} permanently",
  "settings.storage.cannotUndo": "This cannot be undone.",
  "settings.storage.confirmBody":
    "The preview found {size} of {target} to erase from this machine. A backup may contain another copy, if one ran after these files were written. Isomux scans again before deleting. Files that no longer match or fail a safety check are kept, so the final count may differ from this preview.",
  "settings.storage.confirmPlaceholder": "Type DELETE to confirm",
  "settings.storage.deleting": "Deleting…",
  "settings.storage.deletePermanently": "Delete permanently",
  "settings.storage.aborted": "Stopped before deleting anything: {reason}",
  "settings.storage.deletedResult": "Deleted {count} files, freeing {size}.",
  "settings.storage.refused":
    "{count} could not be removed and were left alone.",

  // Shared building blocks of the access panes (access-shared.tsx): the list
  // sections, the minted-invite box, the blocked-revoke banner. The time values
  // beside them come from shared/i18n/time.ts, not from here.
  "settings.access.none": "None.",
  "settings.access.expired": "expired",
  // Under an hour left: Intl would say "in 0h", so the column keeps the text
  // the hand-built formatter printed (ruling 17).
  "settings.access.expiresUnderHour": "0h",
  "settings.access.localTime": "{time} local",
  "settings.access.inviteUrl": "Invite URL",
  "settings.access.copyUrl": "Copy URL",
  "settings.access.urlCopied": "Copied!",
  "settings.access.clipboardBlocked":
    "Clipboard blocked. The URL above is selected - copy it manually.",
  "settings.access.sendUrl":
    "Send this URL to the invitee. It's one-time: opening it on their device signs them in. The URL is shown once - copy it now.",
  // The same box when the link is for the member's own device.
  "settings.access.signInUrl": "Sign-in URL",
  "settings.access.openUrlSelf": "The URL is shown once - copy it now.",

  "settings.invites.intro":
    "A sign-in link signs one device in as an existing member. To invite a new member, create them first in <i>Members</i>.",
  "settings.invites.linkHint":
    "Send the link privately. It expires in 3 days, and a new link replaces the member's previous one.",
  "settings.invites.createLink": "Create sign-in link",
  "settings.invites.creatingLink": "Creating…",
  "settings.invites.createLinkFailed": "Failed to create sign-in link",
  "preAuth.invite.changeLater":
    "You can change your name and language later in Settings.",
  "preAuth.invite.nameTaken": "That name is in use. Choose another name.",
  "preAuth.invite.errorLanguage": "Choose a language.",
  "preAuth.invite.newMember": "New member",
  "settings.invites.selectUser": "Select a member…",
  "settings.invites.outstanding": "Unused sign-in links",
  "settings.invites.columnFor": "For",
  "settings.invites.columnExpires": "Expires",
  "settings.invites.expired": "Expired",
  "settings.invites.extend": "Extend",
  "settings.invites.bootstrap": "(bootstrap)",
  "settings.sidebar.mail": "Mail",
  "settings.mail.title": "Mail",
  "settings.mail.intro":
    "Isomux sends sign-in mail through a mail account you already have. Gmail with an app password is the quickest to set up.",
  "settings.mail.provider": "Provider",
  "settings.mail.providerOther": "Other",
  "settings.mail.gmailHint":
    "Use an app password, not your Google password. It needs 2-Step Verification: {link}",
  "settings.mail.appPasswordHint":
    "Use an app-specific password, not your account password.",
  "settings.mail.host": "SMTP server",
  "settings.mail.port": "Port",
  "settings.mail.security": "Security",
  "settings.mail.tlsImplicit": "SSL/TLS",
  "settings.mail.tlsStarttls": "STARTTLS",
  "settings.mail.tlsNone": "None (a server on this machine only)",
  "settings.mail.user": "Email address",
  "settings.mail.userName": "User name",
  "settings.mail.password": "Password",
  "settings.mail.passwordKeep": "Saved. Leave empty to keep it",
  "settings.mail.from": "From address",
  "settings.mail.modeRelay": "Isomux mail relay",
  "settings.mail.modeSmtp": "Your own mail account",
  "settings.mail.relayKey": "Relay key",
  "settings.mail.relayHint":
    "Hosted Isomux sends the mail. Copy the key from your office's page on the Hosted Isomux dashboard: {link}",
  "settings.mail.test": "Send test mail",
  "settings.mail.testSent": "Test mail sent to {email}.",
  "settings.mail.testConfirm":
    "Mail sent to {email}. Open its link in this browser to confirm your address.",
  "settings.mail.turnOff": "Turn off mail",
  "settings.mail.stateSmtp": "Mail is on, from {from}.",
  "settings.mail.stateRelay": "Mail is on, through the Isomux mail relay.",
  "settings.mail.stateOff": "Mail is off.",
  "settings.mail.lastError": "Last error, {when}: {message}",
  "settings.mail.loadFailed": "Could not load the mail settings.",
  "settings.mail.yourEmailHint": "The test mail goes to your sign-in email.",
  "settings.mail.openYourEmail": "Open You → Sign-in",
  "settings.emailSignIn.title": "Email sign-in",
  "settings.emailSignIn.hint":
    "Members type their email on the sign-in page and get a sign-in code by mail.",
  "settings.emailSignIn.enable": "Enable email sign-in",
  "settings.emailSignIn.needsMail":
    "To turn it on, set up mail first (Settings → Office → Mail).",
  "settings.emailSignIn.needsPublicUrl":
    "To turn it on, first turn on external access, with a Public URL (Settings → Office → Address).",
  "settings.emailSignIn.needsOwnEmail":
    "To turn it on, confirm your own sign-in email first (Settings → You → Sign-in).",
  "settings.emailSignIn.notLive":
    "On, but it sends no mail until mail and the Public URL are set up.",
  "settings.emailSignIn.loadFailed":
    "Could not load the email sign-in setting.",
  "settings.members.newEmailHint": "(optional)",
  "settings.members.newEmailShown": "Saved as {email}",
  "settings.members.newEmailInvalid": "Enter one email address.",
  "settings.companySignIn.title": "Company sign-in",
  "settings.companySignIn.hint":
    "Members sign in with their account at your company's provider. The office finds a member by their confirmed sign-in email, or they connect the account in Settings → You → Sign-in. Owners must connect theirs. <link>How to set it up</link>",
  "settings.companySignIn.setUpHint":
    "Members sign in with Okta, Microsoft Entra or another provider.",
  "settings.companySignIn.setUp": "Set up",
  "settings.companySignIn.redirectAddress": "Redirect address",
  "settings.companySignIn.redirectHint": "Register it at your provider.",
  "settings.companySignIn.redirectNeedsUrl":
    "First turn on external access, with a Public URL (Settings → Office → Address).",
  "settings.companySignIn.oktaAddress": "Okta address",
  "settings.companySignIn.issuerAddress": "Issuer address",
  "settings.companySignIn.tenantId": "Directory (tenant) ID",
  "settings.companySignIn.googleDomain": "Company domain",
  "settings.companySignIn.clientId": "Client ID",
  "settings.companySignIn.clientSecret": "Client secret",
  "settings.companySignIn.secretKeep": "Saved. Leave empty to keep it",
  "settings.companySignIn.test": "Test sign-in",
  "settings.companySignIn.saveAndTest": "Save and test sign-in",
  "settings.companySignIn.testHint":
    "You sign in at the provider and come back here. If the provider shows an error instead, check the redirect address there.",
  "settings.companySignIn.enable": "Enable company sign-in",
  "settings.companySignIn.needsProvider":
    "To turn it on, first enter the provider's values and test them.",
  "settings.companySignIn.needsTest": "To turn it on, test the sign-in first.",
  "settings.companySignIn.needsGroups":
    "To turn it on, first choose and save who can sign in.",
  "settings.companySignIn.newWaits":
    "The new values are not in use until you test them and click Use the new values.",
  "settings.companySignIn.useNew": "Use the new values",
  "settings.companySignIn.dropNew": "Discard the new values",
  "settings.companySignIn.newClient":
    "When you use the new values, everyone with a company account must sign in again within 24 hours.",
  "settings.companySignIn.newIssuer":
    "This is a different provider. First remove the members who left your company. After you use the new values, owners must connect their new account in Settings → You → Sign-in.",
  "settings.companySignIn.notLive":
    "On, but nobody can sign in with it until the provider's values and the Public URL are set.",
  "settings.companySignIn.loadFailed":
    "Could not load the company sign-in setting.",
  "settings.companySignIn.damaged.hint":
    "The office can't read its company sign-in files, so members can't sign in. Restore {files} from a backup. You don't need to restart the office.",
  "settings.companySignIn.damaged.noBackup":
    "No backup? Start with empty records. You lose:",
  "settings.companySignIn.damaged.records":
    "Which company account belongs to which member, removed members too, and who is paused. Members whom the provider refused can use the office again, so first remove the ones who left. The audit log lists the pauses.",
  "settings.companySignIn.damaged.settings":
    "The provider's values, who can sign in, and what new members get. Company sign-in goes off until you set it up again.",
  "settings.companySignIn.damaged.removedReturn":
    "A removed member can become a member again at their next sign-in, if the provider still lets them in.",
  "settings.companySignIn.damaged.accountsStay":
    "The members' accounts stay, and members whom the provider refused stay paused.",
  "settings.companySignIn.damaged.start": "Start with empty records",
  "settings.companySignIn.passed": "Test passed",
  "settings.companySignIn.testFailed": "Test failed",
  "settings.companySignIn.signedInAs": "You signed in as {account}.",
  "settings.companySignIn.notVerified":
    "The provider does not confirm this email, so the office cannot find members by email. They connect their accounts in Settings → You → Sign-in.",
  "settings.companySignIn.connectedToYou": "This account is connected to you.",
  "settings.companySignIn.connectToMe": "Connect this account to me",
  "settings.companySignIn.valuesChanged": "The values changed after this test.",
  "settings.companySignIn.reason.unreachable":
    "The provider does not answer. Check the address.",
  "settings.companySignIn.reason.badIssuer":
    "The provider's address or ID is not correct.",
  "settings.companySignIn.reason.badClient":
    "The client ID or the client secret is wrong, or the secret expired.",
  "settings.companySignIn.reason.notAssigned":
    "The provider refused your account. Give it access to the app there.",
  "settings.companySignIn.reason.noRefreshToken":
    "The provider sent no refresh token, which the office needs. In Okta, turn on the Refresh Token grant of the app.",
  "settings.companySignIn.reason.refreshFailed":
    "The sign-in worked, but the provider refused to renew it.",
  "settings.companySignIn.reason.groupsDiffer":
    "The provider sent other groups when the office renewed the sign-in. Set it to send the groups in each token.",
  "settings.companySignIn.reason.tooManyGroups":
    "Your account is in more groups than Microsoft Entra sends. Set the app to send only the groups that are assigned to it.",
  "settings.companySignIn.reason.wrongDomain":
    "This account is not in the company domain.",
  "settings.companySignIn.reason.badToken":
    "The provider's answer failed a security check.",
  "settings.companySignIn.reason.providerError":
    "The provider answered with an error.",
  "settings.companySignIn.offAsk":
    "If you turn it off, a person whom your provider removes later keeps their access. Members whom the provider refused stay paused.",
  "settings.companySignIn.offHold.one":
    "{count} member is paused only because the office could not check them. They can come in again.",
  "settings.companySignIn.offHold.other":
    "{count} members are paused only because the office could not check them. They can come in again.",
  "settings.companySignIn.offConfirm": "Turn off",
  "settings.companySignIn.onHold.one":
    "When you turn it on, {count} member is paused until the office checks them, in about a minute.",
  "settings.companySignIn.onHold.other":
    "When you turn it on, {count} members are paused until the office checks them, in about a minute.",
  "settings.companySignIn.onHoldSignIn.one":
    "{count} member must sign in again when you turn it on.",
  "settings.companySignIn.onHoldSignIn.other":
    "{count} members must sign in again when you turn it on.",
  "settings.companySignIn.onHoldYou": "This includes you.",
  "settings.companySignIn.failing.members.one":
    "Since {since}, the office cannot check {count} member.",
  "settings.companySignIn.failing.members.other":
    "Since {since}, the office cannot check {count} members.",
  "settings.companySignIn.failing.until.one":
    "If this goes on, they are paused on {time}.",
  "settings.companySignIn.failing.until.other":
    "If this goes on, the first of them is paused on {time}.",
  "settings.companySignIn.failing.tooManyGroups":
    "They are in more groups than Microsoft Entra sends. Set the app to send only the groups that are assigned to it.",
  "settings.companySignIn.failing.wrongDomain":
    "Their account is not in the company domain.",
  "settings.companySignIn.failing.otherAccount":
    "The provider answered with another account than the one they connected.",
  "settings.companySignIn.failing.noProvider":
    "The client secret or the Public URL is missing.",
  "settings.companySignIn.failing.earlierClient":
    "They last signed in before you changed the provider's values. They must sign in again.",
  "settings.companySignIn.needsAccessFirst":
    "Save who can sign in first: the test leaves this page.",
  "settings.companySignIn.newNeedsGroups":
    "To use the new values, first choose and save who can sign in.",
  "settings.companySignIn.more": "More",
  "settings.companySignIn.secretEndsOn": "Client secret expires on (optional)",
  "settings.companySignIn.secretEndsHint":
    "The office reminds the owners 30 days and 7 days before.",
  "settings.companySignIn.secretEndsSoon":
    "The client secret expires on {day}. Make a new one at your provider and enter it here.",
  "settings.companySignIn.secretEndsOver":
    "The client secret expired on {day}. Make a new one at your provider and enter it here.",
  "settings.companySignIn.groupsClaim": "Groups claim",
  "settings.companySignIn.groupsClaimHint":
    "The name under which the provider sends the groups.",
  "settings.companySignIn.testGroups":
    "Groups of this account. Click one to let it in:",
  "settings.companySignIn.testNoGroups":
    "The provider sent no groups under {claim}.",
  "settings.companySignIn.testTooMany":
    "This account is in more groups than Microsoft Entra sends, so the office cannot see them. To use groups, set the app to send only the groups that are assigned to it.",
  "settings.companySignIn.entry.in":
    "With the saved settings, this account can sign in.",
  "settings.companySignIn.entry.owner":
    "With the saved settings, this account signs in as an owner.",
  "settings.companySignIn.entry.member":
    "With the saved settings, this account signs in as a member.",
  "settings.companySignIn.entry.no":
    "With the saved settings, this account cannot sign in: it is in none of the groups.",
  "settings.companySignIn.entry.tooMany":
    "With the saved settings, this account cannot sign in: the office cannot see its groups.",
  "settings.companySignIn.access.title": "Who can sign in",
  "settings.companySignIn.access.everyone": "Everyone the provider lets in",
  "settings.companySignIn.access.groups": "Only people in these groups",
  "settings.companySignIn.access.groupNew": "Group name",
  "settings.companySignIn.access.groupNewEntra": "Group object ID",
  "settings.companySignIn.access.groupAdd": "Add",
  "settings.companySignIn.access.groupRemove": "Remove {group}",
  "settings.companySignIn.access.assignment":
    'In Entra, set "Assignment required" to Yes for this app. Without it, your whole tenant can sign in, guests too.',
  "settings.companySignIn.access.noGoogleGroups":
    "Isomux cannot read Google groups yet.",
  "settings.companySignIn.access.owners": "Owners group (optional)",
  "settings.companySignIn.access.ownersNote":
    "Whoever manages this group decides who owns the office. Owners with a company account who are not in it become members.",
  "settings.companySignIn.access.ownersToo":
    "People in it must be in one of the groups above, too.",
  "settings.companySignIn.access.keptOwner":
    "{member} is not in the owners group, but stays an owner: no other owner can come in. Add the right person to the group at your provider.",
  "settings.companySignIn.access.auto":
    "New people become members at their first sign-in",
  "settings.companySignIn.access.autoOff":
    "New people are listed on this page until an owner lets them in.",
  "settings.companySignIn.access.enterpriseHint":
    "Commercial use in a company of more than 10 people needs an <link>Enterprise Contract</link>.",
  "settings.companySignIn.access.newMembers": "New members get",
  "settings.companySignIn.access.noRooms":
    "With no rooms, a new member sees an empty office.",
  "settings.companySignIn.access.officeWide":
    "What new members get changes as soon as you save. The groups wait for the new values.",
  "settings.companySignIn.access.changed":
    "These settings changed since you opened them. This page now shows the new ones.",
  "settings.companySignIn.access.changes.title": "Within 15 minutes:",
  "settings.companySignIn.access.changes.refused.one":
    "{count} member loses access to the office.",
  "settings.companySignIn.access.changes.refused.other":
    "{count} members lose access to the office.",
  "settings.companySignIn.access.changes.owners.one":
    "{count} owner becomes a member.",
  "settings.companySignIn.access.changes.owners.other":
    "{count} owners become members.",
  "settings.companySignIn.access.changes.newOwners.one":
    "{count} member becomes an owner.",
  "settings.companySignIn.access.changes.newOwners.other":
    "{count} members become owners.",
  "settings.companySignIn.access.changes.unknown.one":
    "{count} member can lose access or their owner role: the office does not know their groups yet.",
  "settings.companySignIn.access.changes.unknown.other":
    "{count} members can lose access or their owner role: the office does not know their groups yet.",
  "settings.companySignIn.access.changes.you.out": "You lose access yourself.",
  "settings.companySignIn.access.changes.you.member":
    "You become a member yourself.",
  "settings.companySignIn.access.changes.you.unknown":
    "You are one of them. Test the sign-in before you make this change.",
  "settings.companySignIn.access.changes.confirm": "Continue",
  "settings.companySignIn.offOnly": '"Only company accounts" turns off too.',
  "settings.companySignIn.only.enable": "Only company accounts",
  "settings.companySignIn.only.hint":
    "Sign-in links and email codes stop working, except for members who sign in without a company account.",
  "settings.companySignIn.only.without": "No company account yet",
  "settings.companySignIn.only.withoutOff":
    "To turn this on, each of them must connect a company account, or you allow them to sign in without one.",
  "settings.companySignIn.only.withoutOn":
    "They can sign in only with a company account, unless you allow them without one.",
  "settings.companySignIn.only.ownerOut":
    "An owner must be signed in to connect one. If they are signed out, allow them without one.",
  "settings.companySignIn.only.marked": "Sign in without a company account",
  "settings.companySignIn.only.advice":
    "Allow one owner without a company account, so that someone can sign in when your provider does not answer.",
  "settings.companySignIn.paused.title": "Paused members",
  "settings.companySignIn.paused.provider":
    "The provider does not let them in.",
  "settings.companySignIn.paused.groups":
    "They are in none of the allowed groups.",
  "settings.companySignIn.paused.notChecked":
    "The office could not check them for 24 hours.",
  "settings.companySignIn.paused.signInAgain": "They must sign in again.",
  "settings.companySignIn.paused.since": "Paused since {time}.",
  "settings.companySignIn.paused.off": "Off: {things}.",
  "settings.companySignIn.paused.waits": "Waiting: {things}.",
  "settings.companySignIn.paused.schedules.one": "{count} schedule",
  "settings.companySignIn.paused.schedules.other": "{count} schedules",
  "settings.companySignIn.paused.webhooks.one": "{count} webhook",
  "settings.companySignIn.paused.webhooks.other": "{count} webhooks",
  "settings.companySignIn.paused.messages.one": "{count} scheduled message",
  "settings.companySignIn.paused.messages.other": "{count} scheduled messages",
  "settings.companySignIn.waiting.title": "Waiting for an owner",
  "settings.companySignIn.waiting.noName": "No name",
  "settings.companySignIn.waiting.new":
    "New: no member has this name or email.",
  "settings.companySignIn.waiting.sameName": "{member} has the same name.",
  "settings.companySignIn.waiting.sameEmail": "{member} has this email.",
  "settings.companySignIn.waiting.removed":
    "An owner removed {member}, who had this account.",
  "settings.companySignIn.waiting.removedLongAgo":
    "An owner removed the member who had this account.",
  "settings.companySignIn.waiting.removedAlike":
    "An owner removed the member who had this account. {member} has the same name or email.",
  "settings.companySignIn.waiting.tried": "Tried to sign in {time}.",
  "settings.companySignIn.waiting.groups": "Groups: {groups}",
  "settings.companySignIn.waiting.tooManyGroups": "In too many groups to list.",
  "settings.companySignIn.waiting.connect": "Connect to {member}",
  "settings.companySignIn.waiting.connectNote":
    "Until {member} signs in with this account, {member} is paused, and so are their schedules and API tokens.",
  "settings.companySignIn.waiting.restore": "Restore {member}",
  "settings.companySignIn.waiting.create": "Create as a new member",
  "settings.companySignIn.waiting.name": "Name of the new member",
  "settings.companySignIn.waiting.createConfirm": "Create",
  "settings.companySignIn.waiting.dismiss": "Dismiss",
  "settings.companySignIn.waiting.more":
    "More people tried to sign in than this list can show.",
  "settings.companyAccount.title": "Company account",
  "settings.companyAccount.hint":
    "Sign in to this office with your account at your company.",
  "settings.companyAccount.none": "Not connected",
  "settings.companyAccount.connect": "Connect company account",
  "settings.companyAccount.connected": "Connected: {account}",
  "settings.companyAccount.earlier":
    "Connected: {account}, from an earlier provider",
  "settings.companyAccount.noAddress": "no name or email",
  "settings.companyAccount.askOwner": "An owner can disconnect it.",
  "settings.companyAccount.disconnect": "Disconnect",
  "settings.companyAccount.question": "Connect {account} to {member}?",
  "settings.companyAccount.onlyWayIn":
    "While company sign-in is on, you sign in to this office only with this account. Your unused sign-in links stop working.",
  "settings.companyAccount.losesOwner":
    "If you connect it, you become a member within 15 minutes: you are not in the owners group.",
  "settings.companyAccount.confirm": "Connect",
  "settings.companyAccount.marked": "Signs in without a company account",
  "settings.companyAccount.markedYou": "You sign in without a company account.",
  "settings.companyAccount.allow": "Allow without company account",
  "settings.companyAccount.allowRefused":
    "{name} is paused: the provider or the groups do not let them in. If you allow them, they can come in again at once.",
  "settings.companyAccount.allowConnected":
    "{account} is disconnected, and your provider no longer decides if {name} can come in. They sign in with links and email codes.",
  "settings.companyAccount.allowConnectedYou":
    "{account} is disconnected, and your provider no longer decides if you can come in. You sign in with links and email codes.",
  "settings.companyAccount.stop": "Stop allowing",
  "settings.companyAccount.stopRefused":
    "{name} was paused before. They are paused again and signed out at once.",
  "settings.companyAccount.stopRefusedYou":
    "You were paused before. You are paused again and signed out at once.",
  "settings.companyAccount.stopOnly":
    "{name} can then sign in only with a company account. Their devices stay signed in until you revoke them in Housekeeping → Sessions.",
  "settings.companyAccount.stopOnlyYou":
    "You can then sign in only with a company account. Connect it before you sign out.",
  "settings.companyAccount.way.paused": "{name} is paused and cannot sign in.",
  "settings.companyAccount.way.owner":
    "{name} cannot sign in yet: an owner must be signed in to connect a company account. Allow them without one first.",
  "settings.companyAccount.way.email":
    "{name} signs in with the company account that has the address {email}.",
  "settings.companyAccount.way.noEmail":
    "{name} signs in with their company account. Add their sign-in email first, so that the office finds them.",
  "settings.companyAccount.loadFailed": "Could not load the company account.",
  "settings.devices.companyHint":
    "You sign in with your company account. Open {address} on your new device. If you did not connect the account yet, do that first in You → Sign-in.",
  "settings.invites.companyAccountOnly":
    "{name} signs in only with their company account.",
  "settings.memberEmail.title": "Sign-in email",
  "settings.memberEmail.placeholder": "name@example.com",
  "settings.memberEmail.hint": "Isomux sends sign-in links to this address.",
  "settings.memberEmail.sent": "Confirmation sent to {email}.",
  "settings.memberEmail.willSend": "Save sends a confirmation link to {email}.",
  "settings.memberEmail.saved": "Saved",
  "settings.memberEmail.removed": "Removed",
  "settings.memberEmail.none": "No email",
  "settings.memberEmail.confirmed": "Confirmed",
  "settings.memberEmail.unconfirmed": "Not confirmed",
  "settings.memberEmail.sendAgain": "Send confirmation again",
  "settings.memberEmail.loadFailed": "Could not load the email.",
  "settings.invites.columnKind": "Type",
  "settings.linkKind.owner": "Sign-in link",
  "settings.linkKind.self": "Device link",
  "settings.linkKind.email": "Email code",
  "settings.linkKind.confirm": "Email confirmation",

  "settings.sessions.intro":
    "Devices signed into this office, across all members. Revoking a session signs that device out. An owner gives new people a sign-in link in Office → Sign-in; members add their own devices with <i>New device</i>.",
  "settings.sessions.columnLastSeen": "Last seen",
  "settings.sessions.columnCreated": "Created",
  "settings.sessions.columnSource": "Signed in with",
  "settings.sessionSource.invite": "Sign-in link",
  "settings.sessionSource.device": "Device link",
  "settings.sessionSource.email": "Email code",
  "settings.sessionSource.admin": "Server command",
  "settings.sessionSource.claim": "Office setup",
  "settings.sessionSource.company": "Company account",
  "mail.confirm.subject": "Confirm your sign-in email for {office}",
  "mail.confirm.body":
    "{office} will use {address} to sign in {member}.\n\nOpen this link to confirm it and sign in. It works once, for 3 days:\n{link}\n\nIf you did not expect this mail, ignore it.",
  "mail.notice.subject": "Your sign-in email for {office} changed",
  "mail.notice.body":
    "{office} no longer uses this address to sign in {member}.\n\nIf you did not expect this, tell an owner of {office}.",
  "mail.test.subject": "Test mail from {office}",
  "mail.test.body": "{office} can send mail.",
  "mail.signIn.subject": "{code} is your code for {office}",
  "mail.signIn.body":
    "{code}\n\nType this code where you asked to sign in to {office} as {member}. Do not give it to anyone.\n\nThe code works once, for 15 minutes. If you did not ask for this, ignore this mail.",
  "mail.invite.subject": "Sign in to {office}",
  "mail.invite.body":
    "You were added to {office} as {member}. To sign in, open {link} and type {address}. Then type the code that we send to it.\n\nIf you did not expect this mail, ignore it.",
  "settings.sessions.currentSession": "Current session",
  "settings.sessions.currentSessionHint":
    "Use Sign out at the bottom of the sidebar to end your current session.",
  "settings.sessions.expiryInactivity": "Expires after inactivity",
  "settings.sessions.expiryLatest": "Expires at the latest",

  "settings.externalAccess.managed":
    "Hosted Isomux manages this office's address; it cannot be changed.",
  "settings.externalAccess.intro":
    "Control whether this office is reachable from outside the host machine.",
  "settings.externalAccess.title": "External access",
  "settings.externalAccess.loopback":
    "Currently loopback-only. The office is reachable from this machine, or from other machines via an SSH tunnel.",
  "settings.externalAccess.external":
    "Currently listening externally. The office is reachable from anywhere the public URL resolves.",
  "settings.externalAccess.enable": "Enable external access",
  "settings.externalAccess.publicUrl": "Public URL",
  "settings.externalAccess.urlHint":
    "Pattern: {pattern} (the address you'll open from your laptop / phone). Saving doesn't change the running server's bind on its own - restart Isomux to apply.",
  "settings.externalAccess.updateFailed": "Failed to update settings",
  "settings.externalAccess.restartNote":
    "Saved. Restart Isomux for the new bind to take effect. User service: <code>systemctl --user restart isomux</code>. System service: <code>sudo systemctl restart isomux</code>.",
  "settings.externalAccess.signInAfterRestart":
    "After the restart, open this URL on whichever device you want to use from the public address. (It expires 1 hour after minting.)",

  "settings.apiTokens.intro":
    "Drive your office from scripts and automations, and read the replies your agents send back. By default a token has your own capabilities, except changing who can get into the office. See the <link>Developer API guide</link> for everything a token can do.",
  "settings.apiTokens.howToUse": "How to use",
  "settings.apiTokens.namePlaceholder": "Laptop script",
  "settings.apiTokens.expiresAfter": "Expires after",
  "settings.apiTokens.unlimited": "Unlimited",
  "settings.apiTokens.creating": "Creating…",
  "settings.apiTokens.create": "Create token",
  "settings.apiTokens.newToken": "New token",
  "settings.apiTokens.copyNow": "Copy this token now",
  "settings.apiTokens.shownOnce": "It will not be shown again.",
  "settings.apiTokens.clipboardBlocked":
    "Clipboard blocked. The token above is selected - copy it manually.",
  "settings.apiTokens.empty": "No API tokens.",
  "settings.apiTokens.idLine": "ID: {id}",
  "settings.apiTokens.neverExpires": "never expires",
  "settings.apiTokens.expiresOn": "expires {date}",
  "settings.apiTokens.expired": "Expired",
  "settings.apiTokens.expiredOn": "expired {date}",
  "settings.apiTokens.lastRequest": "Last authenticated request: {when}",
  "settings.apiTokens.about": "about {date}",
  "settings.apiTokens.never": "never",
  "settings.apiTokens.loadFailed": "Failed to load API tokens",
  "settings.apiTokens.createFailed": "Failed to create API token",
  "settings.apiTokens.revokeFailed": "Failed to revoke API token",
  "settings.apiTokens.access": "Permission pack",
  "settings.apiTokens.access.full": "Full access",
  "settings.apiTokens.access.readOnly": "Read only",
  "settings.apiTokens.access.talkToAgents": "Talk to agents",
  "settings.apiTokens.access.repliesOnly": "Replies only",
  "settings.apiTokens.repliesOnlyHint":
    "Sends only to agents that wrote to it first",
  "settings.apiTokens.sendReach.chat":
    "Sends only to agents at Chat access, and to agents that wrote to it first",
  "settings.apiTokens.sendReach.office":
    "Sends only to agents at Chat or Office access, and to agents that wrote to it first",
  "settings.apiTokens.sendReach.officeInRooms":
    "Sends only to agents at Chat access, to agents at Office whose manager can access no room outside this token's rooms, and to agents that wrote to it first",
  "settings.apiTokens.access.custom": "Custom",
  "settings.memberPack.workWithAgents": "Work with agents",
  "settings.memberPack.hint":
    "A pack is a firm limit only for a member who never had an agent at Standard or Privileged.",
  "settings.memberAccess.title": "Access",
  "settings.memberAccess.owner": "Owner",
  "settings.memberAccess.legendLine": "<strong>{level}.</strong> {text}",
  "settings.memberAccess.legend.readOnly":
    "Reads every area except files and the environment.",
  "settings.memberAccess.legend.workWithAgents":
    "Also talks to agents, manages them and writes tasks.",
  "settings.memberAccess.legend.full":
    "Every area, with no limit on their agents. Agents at Standard run shell commands on the server.",
  "settings.memberAccess.legend.owner":
    "Full access in every room, plus managing members, sign-in links, sessions and office settings.",
  "settings.memberAccess.legend.custom":
    "Areas and agent level set one by one.",
  "settings.memberAccess.legend.customFrom":
    "Started from {level}. Pick a level to go back to it.",
  "settings.memberAccess.byGroup":
    "The owners group of company sign-in decides who is an owner. Change the group at your provider.",
  "settings.memberAccess.demote":
    "Saving makes them a member, not an office owner.",
  "settings.memberAccess.ceiling": "Their agents: up to {level}",
  "settings.memberAccess.ceilingAny": "Their agents: any level",
  "settings.memberAccess.ceilingName": "Their agents' highest level",
  "settings.memberAccess.ceilingHint":
    "Set each agent's own level in its settings, up to this cap.",
  "settings.memberAccess.areas": "What this member can do",
  "settings.apiTokens.level.none": "None",
  "settings.apiTokens.level.read": "Read",
  "settings.apiTokens.level.write": "Read and write",
  "settings.apiTokens.equalsFullAccess": "equals full access",
  "settings.apiTokens.accessLine": "Permission pack: {access}",
  "settings.apiTokens.customAccess": "Custom ({areas})",
  "settings.apiTokens.areaLevel": "{area}: {level}",
  "settings.apiTokens.noAreas": "no areas",
  "settings.apiTokens.allAreas": "all areas",
  "settings.apiTokens.repliesOnlyItem": "replies only",
  "settings.apiTokens.rooms": "Rooms",
  "settings.apiTokens.rooms.all": "All rooms",
  "settings.apiTokens.rooms.some": "Some rooms",
  "settings.apiTokens.roomsLine": "Rooms: {rooms}",
  "settings.apiTokens.noRooms": "None",
  "settings.apiTokens.allRooms": "All",
  "settings.apiTokens.otherRooms.one": "{count} other room",
  "settings.apiTokens.otherRooms.other": "{count} other rooms",
  "settings.apiTokens.area.office": "Office settings and members",
  "settings.apiTokens.area.rooms": "Rooms and floors",
  "settings.apiTokens.area.agents": "Agents and messages",
  "settings.apiTokens.area.agentManagement": "Agent management",
  "settings.apiTokens.area.logs": "Chats, logs, terminals and attachments",
  "settings.apiTokens.area.files": "Files and editor",
  "settings.apiTokens.area.tasks": "Tasks",
  "settings.apiTokens.area.asks": "Asks",
  "settings.apiTokens.area.membersChat": "Room chats",
  "settings.apiTokens.area.directMessages": "1:1 chats",
  "settings.apiTokens.area.memory": "Memory",
  "settings.apiTokens.area.skills": "Skills",
  "settings.apiTokens.area.schedules": "Schedules",
  "settings.apiTokens.area.apps": "Apps",
  "settings.apiTokens.area.webhooks": "Webhooks",
  "settings.apiTokens.area.pager": "Pager and notifications",
  "settings.apiTokens.area.environment": "Environment and secrets",
  "settings.apiTokens.area.voice": "Voice",

  "settings.connections.refresh": "Refresh",
  "settings.connections.refreshing": "Refreshing…",
  "settings.connections.checkFailed": "Could not check provider accounts.",
  "settings.secrets.loadFailed": "Could not load secrets.",
  "settings.secrets.saveFailed": "Could not save the secret.",
  "settings.secrets.formAuthorization": "Authorization header",
  "settings.secrets.formHeaderNamed": "{header} header",
  "settings.secrets.formQueryNamed": "{param} parameter in the web address",
  "settings.secrets.error.exchange": "Check the token exchange fields.",
  "settings.secrets.error.exchangeHost":
    "Add the token address's host to the addresses.",
  "settings.connections.list.mcpSecretExchange":
    "Left out: its secret uses a token exchange",
  "integrations.secrets.exchange": "Token exchange",
  "integrations.secrets.exchangeHint":
    "For services that trade an app id and secret for a short-lived token, such as Feishu.",
  "integrations.secrets.exchangeUrl": "Token address",
  "integrations.secrets.exchangeId": "App or client id",
  "integrations.secrets.exchangeSecret": "App or client secret",
  "integrations.secrets.exchangeBody": "How the id and secret are sent",
  "integrations.secrets.exchangeBasic": "OAuth, in the Authorization header",
  "integrations.secrets.exchangeForm": "OAuth, in the form body",
  "integrations.secrets.exchangeJson": "As JSON",
  "integrations.secrets.exchangeIdField": "Id field",
  "integrations.secrets.exchangeSecretField": "Secret field",
  "integrations.secrets.exchangeParams":
    "Extra fields, one name=value per line",
  "integrations.secrets.exchangeReply":
    "Token and lifetime fields in the reply",
  "integrations.secrets.exchangeTokenField": "Token field",
  "integrations.secrets.exchangeExpiryField": "Lifetime field, in seconds",
  "integrations.secrets.queryParam": "In a web address parameter",
  "integrations.secrets.queryParamName": "Parameter name",
  "integrations.secrets.queryParamPlaceholder":
    "Parameter name, such as access_token",
  "integrations.secrets.viaExchange": "token exchange via {host}",
  "cards.secretRequest.exchange": "Isomux trades it for a token at {host}.",
  "settings.secrets.rotate": "Replace value",
  "settings.secrets.saveValue": "Save value",
  "settings.secrets.reissue": "New stand-in",
  "settings.secrets.reissueConfirm":
    "The current stand-in for {name} stops working now. Agents get the new one at their next start.",
  "settings.secrets.preset": "Service",
  "settings.secrets.presetCustom": "Other",
  "settings.secrets.name": "Name",
  "settings.secrets.value": "Value",
  "settings.secrets.valuePlaceholder": "Paste the value",
  "settings.secrets.hosts": "Hosts that may receive it, one per line",
  "settings.connections.note": "Note for agents",
  "settings.connections.notePlaceholder": "What agents should use it for",
  "settings.connections.error.note":
    "Keep the note to 1,000 characters of plain text.",
  "settings.secrets.vouch":
    "List only hosts you trust: by saving, you vouch that they never send the credential back.",
  "settings.secrets.headerName": "Header name",
  "settings.secrets.error.name":
    "Use letters, digits and underscores for the name, and do not start with a digit.",
  "settings.secrets.error.reservedName":
    "The office sets this name itself. Choose another name.",
  "settings.secrets.error.value":
    "The value must be 8 characters to 16 KiB of printable ASCII, with no space at either end.",
  "settings.secrets.error.hosts":
    "List 1 to 20 host names such as api.github.com, with no https://, port or path.",
  "settings.secrets.error.header": "Enter a header name such as x-api-key.",
  "settings.secrets.error.neverListed":
    "{host} never receives a secret: model and package registry hosts are on the never-list.",
  "settings.secrets.error.exists": "A secret with this name exists.",
  "settings.secrets.error.apps": "An app is gone or belongs to another member.",
  "settings.secrets.error.appClash":
    "One of these apps already reads a secret with this name.",
  "settings.secrets.error.memberOnly":
    "Only the member can add addresses or apps, or change the header or the token exchange. You can remove addresses and apps.",
  "settings.mcpServers.loadFailed": "Could not load MCP servers.",
  "settings.mcpServers.saveFailed": "Could not save the MCP server.",
  "settings.mcpServers.add": "Add an MCP server",
  "settings.mcpServers.name": "Name",
  "settings.mcpServers.clientId": "Client ID (optional)",
  "settings.mcpServers.clientSecret": "Client secret (optional)",
  "settings.mcpServers.signIn": "Sign in",
  "settings.mcpServers.signInAgain": "Sign in again",
  "settings.mcpServers.signInDone": "Signed in to the MCP server.",
  "settings.mcpServers.signInFailed": "The sign-in failed. Try again.",
  "settings.mcpServers.signInError.clientNeeded":
    "This server does not register clients. Enter a client ID.",
  "settings.mcpServers.signInError.registrationRefused":
    "This server refused to register a client. Enter a client ID.",
  "settings.mcpServers.signInError.redirectRefused":
    "The authorization server refused this office's address. Some servers accept only https or localhost addresses.",
  "settings.mcpServers.signInError.metadata":
    "The server's sign-in details are missing or do not match the server.",
  "settings.mcpServers.signInError.secretExists":
    "A secret named {name} exists in this scope. Rename or delete it, then sign in.",
  "settings.mcpServers.signInError.expired":
    "The sign-in took too long. Try again.",
  "settings.mcpServers.signInError.wrongMember":
    "Another member started this sign-in.",
  "settings.mcpServers.signInError.denied": "The sign-in was cancelled.",
  "settings.mcpServers.tokenPlaceholder": 'The token alone, without "Bearer"',
  "settings.mcpServers.error.name":
    "Use up to 24 lowercase letters, digits and hyphens, with a letter or digit at each end.",
  "settings.mcpServers.error.url":
    "Enter an https:// URL with no user, password or #fragment. With a credential, use the default port. http:// works only for localhost, with no credential.",
  "settings.mcpServers.error.exists": "An MCP server with this name exists.",
  "settings.mcpServers.error.secretNotFound": "That secret does not exist.",
  "settings.mcpServers.error.secretHost":
    "The secret does not list {host}. Add the host to the secret, or pick another one.",
  "settings.connections.list.engineMcpUser":
    "Every Claude agent on the same Claude sign-in",
  "settings.connections.list.mcpCredentialNamed": "Credential: {name}",
  "settings.connections.list.mcpSecretMissing":
    "Left out: its secret is missing",
  "settings.connections.list.mcpSecretHost":
    "Left out: its secret does not list {host}",
  "settings.connections.list.mcpOverridden":
    "Your own MCP server with this name replaces it for your agents.",
  "settings.connections.list.setInClaudeUser": "Set in Claude user settings",
  "settings.connections.list.setInClaudeLocal":
    "Set in Claude local settings for {folder}",
  "settings.connections.list.setInProject": "Set in {file}",
  "settings.connections.test.button": "Test",
  "settings.connections.test.running": "Testing…",
  "settings.connections.test.noHostTest": "No test for its hosts",
  "settings.connections.test.works": "Works",
  "settings.connections.test.help.github":
    "Isomux called GitHub's /user API with this secret, and GitHub accepted it as the account shown.",
  "settings.connections.test.help.stripe":
    "Isomux called Stripe's /v1/account API with this secret, and Stripe accepted it as the account shown.",
  "settings.connections.test.help.fly":
    "Isomux sent this secret with a viewer query to the Fly.io GraphQL API, and Fly.io accepted it as the account shown.",
  "settings.connections.test.help.mcp":
    "Isomux connected to this server as an agent does and listed its tools.",
  "settings.connections.test.help.claude":
    "Isomux started Claude Code with this sign-in, and Claude Code reported it signed in.",
  "settings.connections.test.help.codex":
    "Isomux started Codex with this sign-in, and Codex reported it signed in.",
  "settings.connections.test.tools.one": "{count} tool",
  "settings.connections.test.tools.other": "{count} tools",
  "settings.connections.test.refused":
    "{host} refused the credential. Check or rotate it.",
  "settings.connections.test.forbidden":
    "{host} accepts the credential, but it cannot read the account.",
  "settings.connections.test.noCredential":
    "{host} asks for a credential. Add one to the MCP server.",
  "settings.connections.test.status": "{host} answered {status}.",
  "settings.connections.test.redirect":
    "{host} answered with a redirect. The test does not follow it.",
  "settings.connections.test.timeout": "{host} did not answer in time.",
  "settings.connections.test.unreachable": "Could not reach {host}.",
  "settings.connections.test.unexpected":
    "{host} gave an answer the test cannot read.",
  "settings.connections.test.needsOauth":
    "{host} asks for an OAuth sign-in, which Isomux does not support yet.",
  "settings.connections.test.requestFailed": "Could not run the test.",

  "common.integrations": "Integrations",
  "integrations.memberIntro":
    "Owners set up what agents use. You can add your own for the agents you start.",
  "integrations.tabs.providers": "Model providers",
  "integrations.tabs.mcp": "MCP servers",
  "integrations.tabs.secrets": "Secrets",
  "integrations.tabs.variables": "Variables",
  "integrations.tabs.browser": "Browser Use",
  "integrations.tabs.computer": "Computer Use",
  "integrations.tabs.messages": "Messages",
  "integrations.messages.tab.chats": "Chats",
  "integrations.messages.tab.log": "Log",
  "integrations.messages.state.lost": "Not connected",
  "integrations.messages.state.paused": "Paused",
  "integrations.messages.paused":
    "Your company sign-in is paused, so your messaging apps are not connected. Sign in with your company again.",
  "integrations.messages.noContact": "No contact since {time}",
  "integrations.messages.lastMessage": "Last message {time}",
  "integrations.messages.right": "Rights",
  "integrations.messages.right.read": "Read only",
  "integrations.messages.right.draft": "Drafts for approval",
  "integrations.messages.right.auto": "Sends by itself",
  "integrations.messages.right.keep":
    "Stays as it is. A new chat starts at Read only.",
  "integrations.messages.rightIn": "What the agent may do in {chat}",
  "integrations.messages.startsAs": "Starts as",
  "integrations.messages.autoHint":
    "Replies go out as soon as the agent writes them.",
  "integrations.messages.autoYes": "Let it send",
  "integrations.messages.others.one": "{count} other chat goes to no agent.",
  "integrations.messages.others.other": "{count} other chats go to no agent.",
  "integrations.messages.attention": "Needs attention",
  "integrations.messages.attention.down": "{app} is not connected",
  "integrations.messages.attention.retry": "Isomux tries again by itself.",
  "integrations.messages.attention.since": "No contact since {time}.",
  "integrations.messages.attention.route": "{chat} reaches no agent",
  "integrations.messages.attention.unseen":
    "{reason}. Isomux does not see its messages.",
  "integrations.messages.attention.agent.stopped": "{agent} is stopped",
  "integrations.messages.attention.agent.signedOut": "{agent} is signed out",
  "integrations.messages.attention.agent.usageLimit":
    "{agent} reached a usage limit",
  "integrations.messages.attention.agent.error":
    "{agent} stopped with an error",
  "integrations.messages.attention.waiting.one":
    "{count} message waits for it.",
  "integrations.messages.attention.waiting.other":
    "{count} messages wait for it.",
  "integrations.messages.attention.willWait":
    "New messages wait until it can run.",
  "integrations.messages.attention.until": "It continues at {time}.",
  "integrations.messages.attention.lost.one":
    "{count} message did not get through",
  "integrations.messages.attention.lost.other":
    "{count} messages did not get through",
  "integrations.messages.attention.dropped":
    "In the last 24 hours: {refused} dropped",
  "integrations.messages.attention.unreadable":
    "In the last 24 hours: {unreadable} not readable",
  "integrations.messages.attention.droppedAndUnreadable":
    "In the last 24 hours: {refused} dropped, {unreadable} not readable",
  "integrations.messages.attention.show": "Show",
  "integrations.messages.go.inbox": "Open Inbox",
  "integrations.messages.go.app": "Open {app}",
  "integrations.messages.go.agent": "Open agent",
  "integrations.messages.log.show": "Show",
  "integrations.messages.log.problems": "Problems",
  "integrations.messages.log.all": "All",
  "integrations.messages.log.source": "App",
  "integrations.messages.log.allSources": "All apps",
  "integrations.messages.log.more": "Show more",
  "integrations.messages.log.empty": "No messages yet.",
  "integrations.messages.log.noProblems": "No problems.",
  "integrations.messages.log.foot":
    "Isomux cannot list a message that the app never gave it.",
  "integrations.messages.log.today": "Today",
  "integrations.messages.log.yesterday": "Yesterday",
  "integrations.messages.result.waiting": "Waiting",
  "integrations.messages.result.delivered": "Delivered",
  "integrations.messages.result.refused": "Dropped",
  "integrations.messages.result.skipped": "Skipped",
  "integrations.messages.result.context": "Context only",
  "integrations.messages.result.missed": "Missed messages",
  "integrations.messages.result.unreadable": "Not readable",
  "integrations.messages.answer.draft": "Draft in your Inbox",
  "integrations.messages.answer.sent": "Answered by itself",
  "integrations.messages.answer.approved": "Answered, you approved it",
  "integrations.messages.answer.inGmail": "You put the answer in Gmail",
  "integrations.messages.answer.maybeInGmail": "The answer may be in Gmail",
  "integrations.messages.answer.unknown": "The answer may have gone out",
  "integrations.messages.reasonUntil": "{reason} until {time}",
  "integrations.messages.reason.noMention": "No mention",
  "integrations.messages.reason.bot": "From another bot",
  "integrations.messages.reason.tooOld": "Over 24 hours old",
  "integrations.messages.reason.downloadFailed": "The file did not download",
  "integrations.messages.reason.tooLarge": "The file is too large",
  "integrations.messages.reason.viewOnce": "View-once message",
  "integrations.messages.reason.unsupported": "Isomux cannot read this kind",
  "integrations.messages.reason.readFailed": "Discord did not answer",
  "integrations.messages.reason.ageLimit": "Over 24 hours old",
  "integrations.messages.reason.pageLimit": "Too many to read",
  "integrations.messages.reason.queueFull": "Too many messages were waiting",
  "integrations.messages.reason.usageCap": "Usage cap reached",
  "integrations.messages.reason.stopped": "The agent was stopped",
  "integrations.messages.reason.agentGone": "The agent was gone",
  "integrations.messages.reason.removed": "Removed from the queue",
  "integrations.messages.reason.killed": "The agent was killed",
  "integrations.messages.reason.routeGone": "The chat no longer had an agent",
  "integrations.messages.reason.paused": "Your company sign-in was paused",
  "integrations.messages.reason.turnFailed": "The agent's turn failed",
  "integrations.messages.reason.restart": "Isomux restarted",
  "integrations.messages.reason.error": "Something went wrong",
  "integrations.messages.reason.gathering": "Isomux waits for more",
  "integrations.messages.reason.busy": "The agent is busy",
  "integrations.messages.reason.signedOut": "The agent is signed out",
  "integrations.messages.reason.usageLimit": "Usage limit",
  "integrations.messages.reason.onHold": "The queue is on hold",
  "integrations.messages.reason.agentError": "The agent stopped with an error",
  "integrations.whatsapp.link": "Link with a QR code",
  "integrations.whatsapp.linkAgain": "Link again",
  "integrations.whatsapp.useCode": "Use a pairing code instead",
  "integrations.whatsapp.phoneLabel": "Your WhatsApp number",
  "integrations.whatsapp.phonePlaceholder": "+44 7700 900123",
  "integrations.whatsapp.getCode": "Get code",
  "integrations.whatsapp.newCode": "Get a new code",
  "integrations.whatsapp.warning":
    "This is an unofficial WhatsApp link. WhatsApp can restrict a number that uses one, so a second number is safer.",
  "integrations.whatsapp.starting": "Starting…",
  "integrations.whatsapp.scanSteps":
    "In WhatsApp on your phone, open Linked devices › Link a device, and scan this code.",
  "integrations.whatsapp.codeSteps":
    "In WhatsApp on your phone, open Linked devices › Link a device › Link with phone number instead, and type this code within 2 minutes.",
  "integrations.whatsapp.qrAlt": "QR code to link WhatsApp",
  "integrations.whatsapp.unlink": "Unlink",
  "integrations.whatsapp.reason.linkExpired": "Linking did not finish.",
  "integrations.whatsapp.reason.codeExpired":
    "The pairing code no longer works.",
  "integrations.whatsapp.reason.codeRefused":
    "WhatsApp did not give a pairing code. Link with a QR code instead.",
  "integrations.whatsapp.reason.installFailed":
    "Isomux could not download the WhatsApp package. Check that the server can reach the internet, then try again.",
  "integrations.whatsapp.reason.unlinkedByPhone": "Your phone unlinked Isomux.",
  "integrations.whatsapp.reason.replaced":
    "Another connection took over this WhatsApp link.",
  "integrations.whatsapp.reason.crashLoop":
    "The WhatsApp connection kept failing.",
  "integrations.whatsapp.error.phone":
    "Enter the full number, starting with + and the country code.",
  "integrations.whatsapp.error.tooSoon":
    "Wait a minute before you ask for another code.",
  "integrations.whatsapp.error.failed": "Something went wrong. Try again.",
  "integrations.whatsapp.rows.empty": "No chats yet.",
  "integrations.whatsapp.rows.add": "Add a chat",
  "integrations.whatsapp.rows.save": "Add",
  "integrations.whatsapp.rows.chat": "Chat",
  "integrations.whatsapp.rows.chatPrompt": "Choose a chat",
  "integrations.whatsapp.rows.chatSearch": "Search by name or number",
  "integrations.whatsapp.rows.chatHint":
    "A person shows here after you or they send a message.",
  "integrations.whatsapp.rows.byNumber": "Add a person by phone number",
  "integrations.whatsapp.rows.people": "People",
  "integrations.whatsapp.rows.groups": "Groups",
  "integrations.whatsapp.rows.number": "Number",
  "integrations.whatsapp.rows.name": "Name",
  "integrations.whatsapp.rows.nameHint": "The agent sees this name.",
  "integrations.whatsapp.rows.agent": "Agent",
  "integrations.whatsapp.rows.noAgents":
    "None of your agents can reply. Give one more access than Chat.",
  "integrations.whatsapp.rows.trigger": "Messages",
  "integrations.whatsapp.rows.trigger.mention": "Only mentions of you",
  "integrations.whatsapp.rows.trigger.all": "All",
  "integrations.whatsapp.rows.group": "Group",
  "integrations.whatsapp.rows.shellWarning":
    "This agent has a shell. Anyone in this chat can ask it to run commands.",
  "integrations.whatsapp.rows.directHint":
    "Replies go out from your WhatsApp as soon as the agent writes them.",
  "integrations.whatsapp.rows.ownMessages": "My messages go to the agent",
  "integrations.whatsapp.rows.ownMessagesHint":
    "If off, the agent sees your messages only when someone else writes.",
  "integrations.whatsapp.rows.myself": "{phone} (Myself)",
  "integrations.whatsapp.rows.prefix": "Prefix",
  "integrations.whatsapp.rows.prefixHint":
    'Text before each reply, such as "[Agent]:".',
  "integrations.whatsapp.rows.dead.agentGone": "Agent deleted",
  "integrations.whatsapp.rows.dead.agentNotYours": "No longer your agent",
  "integrations.whatsapp.rows.dead.agentChatOnly": "Agent has Chat access",
  "integrations.whatsapp.rows.dead.agentOutOfRooms":
    "Agent outside your rooms. Ask an office owner to move it to one of yours or give you access, then Edit and Save",
  "integrations.whatsapp.rows.error.taken":
    "This chat is already on the list, or the list is full.",
  "integrations.discord.token": "Bot token",
  "integrations.discord.connect": "Connect bot",
  "integrations.discord.steps":
    "In the <link>Discord Developer Portal</link>, create an application, turn on the Message Content intent of its bot, and copy the bot's token here.",
  "integrations.discord.connectAnother": "Connect another bot",
  "integrations.discord.state.connected": "Connected",
  "integrations.discord.state.connecting": "Connecting",
  "integrations.discord.state.dead": "Stopped",
  "integrations.discord.reason.tokenInvalid":
    "Discord refused the bot's token. Reset the token in the Developer Portal, then click Connect again.",
  "integrations.discord.reason.intentOff":
    "The bot's Message Content intent is off. Turn it on in the Developer Portal, then click Connect again.",
  "integrations.discord.reason.crashLoop":
    "The connection keeps failing. Isomux keeps trying, and the bot comes back by itself.",
  "integrations.discord.disconnect": "Disconnect",
  "integrations.discord.reconnect": "Connect again",
  "integrations.discord.invite": "Add to a server",
  "integrations.discord.error.tokenRefused": "Discord refused this token.",
  "integrations.discord.error.notABot": "This is not a bot token.",
  "integrations.discord.error.checkFailed":
    "Discord could not check this token. Try again.",
  "integrations.discord.error.botTaken": "Another member connected this bot.",
  "integrations.discord.error.botsMax": "You can connect at most {max} bots.",
  "integrations.discord.routes.guild": "Server",
  "integrations.discord.routes.guildPrompt": "Choose a server",
  "integrations.discord.routes.scope": "Place",
  "integrations.discord.routes.scope.channel": "Channel",
  "integrations.discord.routes.scope.category": "Category",
  "integrations.discord.routes.scope.server": "Whole server",
  "integrations.discord.routes.channelPrompt": "Choose a channel",
  "integrations.discord.routes.categoryPrompt": "Choose a category",
  "integrations.discord.routes.noCategory": "No category",
  "integrations.discord.routes.forum": "{name} (forum)",
  "integrations.discord.routes.inCategory": "Category {name}",
  "integrations.discord.routes.notConnected":
    "The bot is not connected yet. Wait until it shows Connected.",
  "integrations.discord.routes.noGuild": "The bot is in no server yet.",
  "integrations.discord.routes.trigger": "Messages",
  "integrations.discord.routes.trigger.mention": "Only mentions of the bot",
  "integrations.discord.routes.trigger.all": "All",
  "integrations.discord.routes.includeBots":
    "Messages from bots and webhooks go to the agent",
  "integrations.discord.routes.react":
    "React with 👀 when the agent gets a message",
  "integrations.discord.routes.shellWarning":
    "This agent has a shell. Anyone who can post here can ask it to run commands.",
  "integrations.discord.routes.error.taken":
    "This place already has a route, or the list is full.",
  "integrations.telegram.steps":
    "In Telegram, send /newbot to <link>@BotFather</link> and copy the token it gives you here.",
  "integrations.telegram.reason.tokenRefused":
    "Telegram refused the bot's token. Get a new token from @BotFather, then click Connect again.",
  "integrations.telegram.reason.conflict":
    "Another program reads this bot's messages. Stop it, then click Connect again.",
  "integrations.telegram.error.tokenRefused": "Telegram refused this token.",
  "integrations.telegram.error.checkFailed":
    "Telegram could not check this token. Try again.",
  "integrations.telegram.routes.chat": "Chat",
  "integrations.telegram.routes.chatPrompt": "Choose a chat",
  "integrations.telegram.routes.noChats":
    "No chat yet. Write to the bot, or add it to a group, then click Add a chat again.",
  "integrations.telegram.routes.privacyHint":
    "In a group, the bot sees only commands and replies to it. To let it see every message, turn off its privacy with /setprivacy in @BotFather and add it to the group again, or make it a group admin.",
  "integrations.telegram.routes.shellWarning":
    "This agent has a shell. Anyone who can write in this chat can ask it to run commands.",
  "integrations.telegram.routes.error.taken":
    "This chat already has a route, or the list is full.",
  "integrations.gmail.ageLimit": "Over 3 days old",
  "integrations.gmail.connect": "Connect",
  "integrations.gmail.openGoogle": "Open Google",
  "integrations.gmail.signIn": "Sign in with Google",
  "integrations.gmail.signInAgain": "Sign in again",
  "integrations.gmail.newKey": "New key",
  "integrations.gmail.newKeyNote":
    "This list stays. With the key of another mailbox, the log and the emails that wait are deleted, and each label must be chosen again.",
  "integrations.gmail.readOnly":
    "Google only lets Isomux read. It cannot send, change or delete email.",
  "integrations.gmail.replies": "Replies",
  "integrations.gmail.replies.draft": "Drafts in Gmail",
  "integrations.gmail.replies.ask": "Send from the Inbox",
  "integrations.gmail.replies.draftNote":
    "The agent writes the reply, and you put it in Gmail from your Inbox. You send it there.",
  "integrations.gmail.replies.note":
    "The agent writes the reply, and you press Send in your Inbox. Google then asks you once more.",
  "integrations.gmail.replies.limits":
    "The other person can see the reply as a new conversation, and a link in it opens a page of Google first.",
  "integrations.gmail.replies.staysSend":
    "Google's permission to send stays until you disconnect Gmail.",
  "integrations.gmail.replies.staysDraft":
    "Google's permission to make drafts stays until you disconnect Gmail.",
  "integrations.gmail.replies.notGiven":
    "Google did not give the permission, so agents can only read. Try again, and tick each box on Google's page.",
  "integrations.gmail.replies.cannotSend":
    "Agents cannot reply: Google's permission is missing.",
  "integrations.gmail.readAndSend":
    "Google lets Isomux read and send. It cannot change or delete email.",
  "integrations.gmail.readAndDraft":
    "Google lets Isomux read and make drafts. It cannot send, change or delete email.",
  "integrations.gmail.readDraftAndSend":
    "Google lets Isomux read, make drafts and send. It cannot change or delete email.",
  "integrations.gmail.step1": "Make a key for your mailbox at Google",
  "integrations.gmail.step1.web":
    "It is free. On Google's page, use the account of this mailbox and choose Create a new project. Add this return address, accept the terms and press Continue.",
  "integrations.gmail.step1.desktop":
    "It is free. On Google's page, use the account of this mailbox and choose Create a new project. Accept the terms and press Continue.",
  "integrations.gmail.step2": "Give Isomux the key",
  "integrations.gmail.step2.hint":
    "Google shows the key only once. Press Download JSON there, then choose that file here.",
  "integrations.gmail.chooseFile": "Choose file",
  "integrations.gmail.pasteInstead": "Paste it instead",
  "integrations.gmail.useFile": "Use the file instead",
  "integrations.gmail.clientId": "Client ID",
  "integrations.gmail.clientSecret": "Client secret",
  "integrations.gmail.file.notAKey": "This is not the file from Download JSON.",
  "integrations.gmail.file.wantsWeb":
    "This is a Desktop key. Isomux needs a key for a web application here. Open Google from step 1 and make that one.",
  "integrations.gmail.file.wantsDesktop":
    "This is a key for a web application. Isomux needs a Desktop key here. Open Google from step 1 and make that one.",
  "integrations.gmail.file.returnAddress":
    "This key does not have the return address of step 1. Add the address to the key at Google, then paste the key here.",
  "integrations.gmail.step3": "Choose who reads your email",
  "integrations.gmail.emails": "Emails",
  "integrations.gmail.emails.primary": "Gmail's Primary tab",
  "integrations.gmail.emails.primaryUpdates": "Primary and Updates",
  "integrations.gmail.emails.chosen": "Only senders or labels I choose",
  "integrations.gmail.newAgent": "New agent: {name} (no shell)",
  "integrations.gmail.newAgentWhere":
    "It starts in the room {room} and runs on {engine}.",
  "integrations.gmail.noAgents":
    "None of your agents can read email. Give one more access than Chat.",
  "integrations.gmail.readersOnlyYou":
    "Only you can open the agent's chat and read the emails there.",
  "integrations.gmail.readers":
    "These members can also open the agent's chat and read the emails there: {names}",
  "integrations.gmail.readersFailed":
    "Isomux could not check who else can open the agent's chat.",
  "integrations.gmail.shellWarning":
    "This agent has a shell. Anyone can send you an email that asks it to run commands.",
  "integrations.gmail.next": "Next",
  "integrations.gmail.saving":
    "Gmail is connected. Isomux is setting up who reads it…",
  "integrations.gmail.paste.steps":
    "Allow Isomux on Google's page. The browser then stops on a page that does not open. Copy the whole address of that page and paste it here.",
  "integrations.gmail.paste.open": "Open Google's sign-in",
  "integrations.gmail.paste.address": "Address of that page",
  "integrations.gmail.error.expired":
    "This sign-in is no longer valid. Sign in again.",
  "integrations.gmail.error.refused": "The sign-in was cancelled at Google.",
  "integrations.gmail.error.wrongAccount":
    "Sign in with the Google account that made the key.",
  "integrations.gmail.error.noAccess":
    "Google did not let Isomux read your email. Sign in again and allow it.",
  "integrations.gmail.error.keyRefused":
    "Google does not accept this key. Make a new one.",
  "integrations.gmail.error.adminPolicy":
    "Your company's Google admin does not allow this. Ask them to allow the key.",
  "integrations.gmail.error.checkFailed":
    "Google did not answer. Sign in again.",
  "integrations.gmail.error.fileAgain":
    "To try again, choose the key's file in step 2 first.",
  "integrations.gmail.error.badKey":
    "These are not a client ID and client secret from Google.",
  "integrations.gmail.error.badAddress":
    "This is not the address of that page. Copy all of it.",
  "integrations.gmail.error.noHttps":
    "This office no longer has an https address, which this key needs. Under Edit, press New key.",
  "integrations.gmail.add": "Add a sender or label",
  "integrations.gmail.others.one":
    "{count} other email today went to no agent.",
  "integrations.gmail.others.other":
    "{count} other emails today went to no agent.",
  "integrations.gmail.heldBack.one":
    "Google held back {count} email today or yesterday: {reasons}",
  "integrations.gmail.heldBack.other":
    "Google held back {count} emails today or yesterday: {reasons}",
  "integrations.gmail.noRoutes": "No agent gets your email yet.",
  "integrations.gmail.takes.sender": "from {sender}",
  "integrations.gmail.takes.label": "label {label}",
  "integrations.gmail.takes.tab": "Gmail's {tab} tab",
  "integrations.gmail.tab.primary": "Primary",
  "integrations.gmail.tab.updates": "Updates",
  "integrations.gmail.tab.promotions": "Promotions",
  "integrations.gmail.tab.social": "Social",
  "integrations.gmail.tab.forums": "Forums",
  "integrations.gmail.route.kind.sender": "From a sender",
  "integrations.gmail.route.kind.label": "With a label",
  "integrations.gmail.route.kind.tab": "In a tab of Gmail",
  "integrations.gmail.route.sender": "Sender",
  "integrations.gmail.route.senderHint":
    "An address, or a domain such as example.com, with its subdomains.",
  "integrations.gmail.route.label": "Label",
  "integrations.gmail.route.labelPrompt": "Choose a label",
  "integrations.gmail.route.noLabels":
    "Your mailbox has no labels of your own.",
  "integrations.gmail.route.labelsFailed":
    "Gmail did not give its labels. Cancel and try again.",
  "integrations.gmail.route.labelGone": "The label was deleted in Gmail",
  "integrations.gmail.route.tab": "Tab",
  "integrations.gmail.route.taken": "These emails are already on the list.",
  "integrations.gmail.route.full": "The list is full: {max} at most.",
  "integrations.gmail.route.missing": "{name} was not saved. Try again.",
  "integrations.gmail.passedBy": "passed on by {agent}",
  "integrations.gmail.disconnect.goes":
    "Disconnect deletes the key, this list, the Gmail rows of the log and the emails that wait.",
  "integrations.gmail.disconnect.stays":
    "The emails stay in the chats of the agents that got them, in the summaries of those chats and in old backups.",
  "integrations.gmail.disconnect.staysWith":
    "The emails stay in the chats of the agents that got them, such as {agents}, in the summaries of those chats and in old backups.",
  "integrations.gmail.disconnect.replies":
    "Replies that agents wrote stay too, with the start of the email.",
  "integrations.gmail.disconnect.others":
    "Other tools with a key of the same Google project are signed out too.",
  "integrations.gmail.dead.title":
    "Gmail is signed out: no agent gets your new email",
  "integrations.gmail.dead.signedOut":
    "After you sign in, Isomux reads what came in meanwhile, up to 3 days back.",
  "integrations.gmail.dead.keyDeleted":
    "Your key was deleted at Google. Make a new one.",
  "integrations.gmail.dead.adminPolicy":
    "Your company's Google admin does not allow it. Ask them to allow the key, then sign in again.",
  "integrations.gmail.dayLimit":
    "Google allows no more requests today. Isomux goes on at {time}.",
  "integrations.gmail.attention.unread": "{reason}. No agent gets its emails.",
  "integrations.tabs.voice": "Voice",
  "integrations.tabs.github": "GitHub issues",
  "integrations.tabIntro.providers":
    "The accounts and keys that Claude, Codex and OpenCode agents run on.",
  "integrations.tabIntro.mcp":
    "Tools that agents can call, such as Linear or Sentry.",
  "integrations.tabIntro.secrets":
    "API keys and tokens for services such as GitHub.",
  "integrations.tabIntro.variables":
    "Plain settings that agents can read, such as a time zone.",
  "integrations.tabIntro.voice":
    "What the mic, read aloud and calls use, on all your devices.",
  "integrations.tabIntro.github":
    "Open issues with all the labels below become tasks in the room. Closing or reopening an issue on GitHub updates its task. Isomux writes nothing to GitHub.",
  "integrations.github.room": "Room",
  "integrations.github.empty":
    "Create a room first. The lobby cannot link a repo.",
  "integrations.github.repo": "Repository",
  "integrations.github.labels": "Labels",
  "integrations.github.labelsHint":
    "Separate with commas. Use labels that no issue template or workflow adds, so that only maintainers can bring an issue in.",
  "integrations.github.collaboratorsOnly":
    "Only issues from repo owners, members and collaborators",
  "integrations.github.secret": "GitHub token secret",
  "integrations.github.secretHint":
    "Only office secrets allowed for api.github.com are listed. The token must be able to read this repo's issues.",
  "integrations.github.pickSecret": "Pick a secret",
  "integrations.github.noSecret":
    "No office secret is allowed for api.github.com.",
  "integrations.github.openSecrets": "Open Secrets",
  "integrations.github.status.pending": "Not checked yet.",
  "integrations.github.status.ok": "Up to date.",
  "integrations.github.status.missing":
    "Paused: no office secret has this name.",
  "integrations.github.status.host":
    "Paused: the secret is not allowed for api.github.com.",
  "integrations.github.status.refused":
    "Paused: GitHub refused the token. Update the secret to try again.",
  "integrations.github.status.noAccess":
    "Paused: the token cannot read this repo's issues. Update the secret or save the link to try again.",
  "integrations.github.status.waiting":
    "Waiting for GitHub's rate limit to reset.",
  "integrations.github.status.error":
    "Could not reach GitHub. Trying again in a few minutes.",
  "integrations.github.link": "Link repo",
  "integrations.github.update": "Update link",
  "integrations.github.unlink": "Unlink",
  "integrations.voice.mic": "Mic",
  "integrations.voice.micBrowser":
    'Text appears as you speak. Say "comma", "period", etc. to punctuate. Pause, then say "submit" to send.',
  "integrations.voice.micBrowserMissing":
    "The built-in mic doesn't work here. Pick Google or OpenAI.",
  "integrations.voice.micRecorded":
    'Text appears when you stop the mic, already punctuated. End with "submit" to send it.',
  "integrations.voice.readAloud": "Read aloud",
  "integrations.voice.voiceName": "Voice",
  "integrations.voice.browser": "Built-in",
  "integrations.voice.openai": "OpenAI",
  "integrations.voice.google": "Google",
  "integrations.voice.free": "free",
  "integrations.voice.price": "{cents}¢ a minute",
  "integrations.voice.callsRow": "Calls",
  "integrations.voice.callsReady": "Ready",
  "integrations.voice.googleLimit":
    "A new paid Google key reads about 100 replies a day.",
  "integrations.voice.googleFree":
    "With a free key, Google may read and use what it gets.",
  "integrations.voice.where":
    "When Google or OpenAI is picked, the office server sends it the recordings or the replies read aloud.",
  "integrations.voice.key.member": "{engine} uses {name} from your variables.",
  "integrations.voice.key.office":
    "{engine} uses {name} from the office variables.",
  "integrations.voice.key.server":
    "{engine} uses {name} from the server's environment.",
  "integrations.voice.key.secret":
    "{name} is saved as a secret. {engine} needs it as a variable.",
  "integrations.voice.key.none": "Add {name} to use {engine}.",
  "integrations.voice.key.theirs":
    "{engine} uses {name} from {member}'s variables.",
  "integrations.voice.key.noneTheirs":
    "Add {name} to {member}'s variables to use {engine}.",
  "integrations.voice.officeDefault": "Office default: {engine}",
  "integrations.voice.officeWho":
    "The default for members who have not picked for themselves",
  "integrations.voice.officeWhoMember":
    "The default for members who have not picked for themselves. Only owners can change it.",
  "integrations.voice.key.noneOffice":
    "Add {name} to the office variables. Without it, {engine} works only for members with their own key.",
  "integrations.voice.loadFailed": "Could not load the voice settings.",
  "integrations.voice.saveFailed": "The change was not saved.",
  "integrations.changes.signedOut": "{by} signed you out of {provider}",
  "integrations.changes.signedOutUnknown":
    "A former member signed you out of {provider}",
  "integrations.changes.title": "Changed for you",
  "integrations.changes.set": "{by} set {name}",
  "integrations.changes.removed": "{by} removed {name}",
  "integrations.changes.changed": "{by} changed these settings",
  "integrations.changes.setUnknown": "A former member set {name}",
  "integrations.changes.removedUnknown": "A former member removed {name}",
  "integrations.changes.changedUnknown":
    "A former member changed these settings",
  "integrations.secretsHonesty":
    "Isomux blocks agents from reading saved secrets, but this office has no hard wall between agents and its files or apps.",
  "integrations.office": "Office-wide",
  "integrations.officeWho": "Every agent in the office",
  "integrations.officeWhoMember":
    "Every agent in the office. Only owners can change these integrations.",
  "integrations.personal": "Personal",
  "integrations.personalWhoSelf":
    "Agents you start. One set here replaces the office-wide one with the same name.",
  "integrations.personalWhoMember":
    "Agents {member} starts. One set here replaces the office-wide one with the same name.",
  "integrations.memberTitle": "{member}'s integrations",
  "integrations.backToYours": "Back to yours",
  "integrations.picker": "Whose integrations",
  "integrations.applies":
    "Claude and Codex agents get a change when they start a new conversation. OpenCode agents get MCP server changes at their next message, API key changes once none of them is working, and other changes when they start a new conversation.",
  "integrations.helpTip": "What does this mean?",
  "integrations.show": "Show",
  "integrations.hide": "Hide",
  "integrations.remove": "Remove",
  "integrations.moreOptions": "More options",
  "integrations.actionFailed": "Could not do that. Try again.",
  "integrations.dialog.edit.self": "Edit {name}",
  "integrations.dialog.edit.member": "Edit {member}'s {name}",
  "integrations.dialog.edit.office": "Edit the office-wide {name}",
  "integrations.dialog.remove.self": "Remove {name}?",
  "integrations.dialog.remove.member": "Remove {member}'s {name}?",
  "integrations.dialog.remove.office": "Remove the office-wide {name}?",
  "integrations.requestSupport.providers":
    "Want support for a different model provider?",
  "integrations.requestSupport.voice":
    "Want support for a different voice service?",
  "integrations.requestSupport.pager":
    "Want support for a different place to get pages?",
  "integrations.requestSupport.messaging":
    "Want support for a different messaging app?",
  "integrations.requestSupport.button": "Request it",
  "integrations.status.connected": "Connected",
  "integrations.status.pending": "Pending",
  "integrations.status.needsAuth": "Needs sign-in",
  "integrations.status.failed": "Failed",
  "integrations.status.off": "Off",
  "integrations.connectors.title":
    "From claude.ai, for Claude agents on {account}",
  "integrations.connectors.titleNoAccount":
    "From claude.ai, for Claude agents on this sign-in",
  "integrations.connectors.hint":
    "Claude agents on this account also get these. <link>Manage them in claude.ai</link>.",
  "integrations.connectors.unknown":
    "Isomux shows them after a Claude agent on this account takes a turn.",
  "integrations.connectors.pendingHelp":
    "Claude reports its connectors when a turn starts, while some are still connecting. Isomux checks again 10 seconds later.",
  "integrations.engineMcp.title": "Set in Claude's own files",
  "integrations.engineMcp.source":
    "What your Claude agents reported, only in folders where one has run.",
  "integrations.mcp.empty": "No MCP servers.",
  "integrations.mcp.nameHint": "Agents see this name, such as linear.",
  "integrations.mcp.url": "Server address (URL)",
  "integrations.mcp.urlHint":
    "The service's docs give this address. Put a token under Sign-in, not in the address.",
  "integrations.mcp.auth": "Sign-in",
  "integrations.mcp.authOauth": "Sign in to the server (OAuth)",
  "integrations.mcp.authToken": "Paste a token",
  "integrations.mcp.authSaved": "Use a saved secret",
  "integrations.mcp.authNone": "None",
  "integrations.mcp.token": "Token",
  "integrations.mcp.tokenGoesTo": "Isomux sends the token only to {host}.",
  "integrations.mcp.tokenNoHost":
    "Enter the address first: Isomux sends the token only to its host.",
  "integrations.mcp.tokenName": "Saved as",
  "integrations.mcp.tokenNameHint":
    "The token is saved on the Secrets tab under this name.",
  "integrations.mcp.savedSecret": "Secret",
  "integrations.mcp.pickSecret": "Pick a secret",
  "integrations.mcp.oauthHint":
    "After you save, a sign-in page for the service opens. Claude, Codex and OpenCode agents all get the access.",
  "integrations.mcp.clientHint":
    "Leave these empty unless the server needs a client you registered with it.",
  "integrations.mcp.saveAndSignIn": "Save and sign in",
  "integrations.mcp.status.signedIn": "Signed in",
  "integrations.mcp.status.needsSignIn": "Needs sign-in",
  "integrations.mcp.status.token": "Token saved",
  "integrations.mcp.status.none": "No sign-in",
  "integrations.mcp.addHeading.self": "Add an MCP server",
  "integrations.mcp.addHeading.member": "Add an MCP server for {member}",
  "integrations.mcp.addHeading.office": "Add an office-wide MCP server",
  "integrations.mcp.signedIn": "Signed in.",
  "integrations.providers.tabMember": "Personal: {member}",
  "integrations.providers.usedOne": "Used by your {engine} agents",
  "integrations.providers.usedOneMember": "Used by {member}'s {engine} agents",
  "integrations.providers.usedBoth": "Used by your Claude and Codex agents",
  "integrations.providers.usedBothMember":
    "Used by {member}'s Claude and Codex agents",
  "integrations.providers.needsOne": "Your {engine} agents need a sign-in here",
  "integrations.providers.needsOneMember":
    "{member}'s {engine} agents need a sign-in here",
  "integrations.providers.needsBoth":
    "Your Claude and Codex agents need a sign-in here",
  "integrations.providers.needsBothMember":
    "{member}'s Claude and Codex agents need a sign-in here",
  "integrations.providers.mixed":
    "Used by your {works} agents; {broken} needs a sign-in",
  "integrations.providers.mixedMember":
    "Used by {member}'s {works} agents; {broken} needs a sign-in",
  "integrations.providers.notUsed": "Not used by your Claude or Codex agents",
  "integrations.providers.notUsedMember":
    "Not used by {member}'s Claude or Codex agents",
  "integrations.providers.whoOffice":
    "For every agent in the office, except where a member has their own.",
  "integrations.providers.whoOfficeMember":
    "For every agent in the office, except where a member has their own. Only owners can change these.",
  "integrations.providers.whoSelf":
    "For the agents you start. These replace the office-wide ones.",
  "integrations.providers.whoMember":
    "For the agents {member} starts. Sign in with {member}'s account, not yours.",
  "integrations.providers.ownersOnly": "Only owners can change these.",
  "integrations.providers.opencode.pill.freeLimit": "Free limit reached",
  "integrations.providers.opencode.pill.keySet": "Key set",
  "integrations.providers.opencode.pill.freeOnly": "Free models only",
  "integrations.providers.opencode.pill.noKey": "No key",
  "integrations.providers.opencode.free.title": "Free models",
  "integrations.providers.opencode.free.bundled":
    "Ship with Isomux. No account or key needed.",
  "integrations.providers.opencode.freeLimit.keyless":
    "Free limit reached {time}. Add a key.",
  "integrations.providers.opencode.freeLimit.keyed":
    "Free limit reached {time}. Pick a paid model.",
  "integrations.providers.opencode.paid.title": "Paid models",
  "integrations.providers.opencode.key.none": "Need an OpenCode key.",
  "integrations.providers.opencode.key.officeCard":
    "Agents without their own key use this one.",
  "integrations.providers.opencode.key.member": "Your agents use your key.",
  "integrations.providers.opencode.key.officeVariable":
    "Your agents use the office key.",
  "integrations.providers.opencode.key.office":
    "Your agents use the office key.",
  "integrations.providers.opencode.key.server":
    "Your agents use the key set on the server.",
  "integrations.providers.opencode.paidCount.one": "{count} paid model",
  "integrations.providers.opencode.paidCount.other": "{count} paid models",
  "integrations.providers.opencode.addKey": "Add key",
  "integrations.providers.opencode.replaceKey": "Replace key",
  "integrations.providers.opencode.keyHeading.self": "Your OpenCode key",
  "integrations.providers.opencode.keyHeading.member":
    "{member}'s OpenCode key",
  "integrations.providers.opencode.keyHeading.office":
    "The office-wide OpenCode key",
  "integrations.providers.opencode.keyLabel": "OpenCode API key",
  "integrations.providers.opencode.google.title": "Google Gemini",
  "integrations.providers.opencode.google.text":
    "Add your Gemini key as the GEMINI_API_KEY variable. <link>Set it up</link>",
  "integrations.providers.opencode.nvidia.title": "NVIDIA",
  "integrations.providers.opencode.nvidia.text":
    "Free models, with a rate limit. Add your NVIDIA key as the NVIDIA_API_KEY variable. <link>Set it up</link>",
  "integrations.providers.opencode.ownServer.title": "Your own model server",
  "integrations.providers.opencode.ownServer.text":
    "Run models on a server you host, such as Ollama. <link>Set it up</link>",
  "integrations.providers.opencode.listed": "Listed now: {models}",
  "integrations.providers.opencode.listedNone": "Listed now: none",
  "integrations.providers.opencode.freeLimit.about":
    "OpenCode's free limit is per network. It resets later.",
  "integrations.providers.testSignedOut": "Not signed in.",
  "integrations.connectionsFailed":
    "Could not load the claude.ai connectors and the servers set in Claude's files.",
  "integrations.memberGone": "{member} is no longer in this office.",
  "integrations.secrets.empty": "No secrets.",
  "integrations.secrets.add": "Add a secret",
  "integrations.secrets.value": "Key or token",
  "integrations.secrets.valuePlaceholder": "Paste it here",
  "integrations.secrets.newValuePlaceholder": "Paste the new value",
  "integrations.secrets.nameHint":
    "Agents see this name, for example MY_API_KEY.",
  "integrations.secrets.addresses": "Addresses that may receive it",
  "integrations.secrets.addressesHint":
    "The web addresses of the service, one per line, such as api.example.com. Isomux sends the key to no other address. Add only addresses that belong to the service.",
  "integrations.secrets.presetGoesTo": "Isomux sends it only to {service}.",
  "integrations.secrets.showAddresses": "Show addresses",
  "integrations.secrets.hideAddresses": "Hide addresses",
  "integrations.secrets.howSent": "How the service expects it",
  "integrations.secrets.bearer": "As a bearer token (most services)",
  "integrations.secrets.customHeader": "In a header with another name",
  "integrations.secrets.headerPlaceholder": "Header name, such as x-api-key",
  "integrations.secrets.presetSet": "{service} · set {date}",
  "integrations.secrets.goesToSet": "Goes to {hosts} · set {date}",
  "integrations.secrets.goesTo": "Goes to {hosts}",
  "integrations.secrets.apps": "Apps that may read it",
  "integrations.secrets.appsHint":
    "The app gets the value in its environment, and restarts when the secret changes.",
  "integrations.secrets.noApps": "No apps.",
  "integrations.secrets.readBy": "Read by {apps}",
  "integrations.secrets.readBySet": "Read by {apps} · set {date}",
  "integrations.secrets.reachesNothing":
    "Goes nowhere. Add an address or an app.",
  "integrations.secrets.saveNeedsTarget": "To save, add an address or an app.",
  "integrations.secrets.needsValue": "Needs a value",
  "integrations.secrets.setValue": "Set value",
  "integrations.secrets.needsValueHint":
    "The value was deleted when this member was removed.",
  "integrations.secrets.showFailed": "Could not show the value.",
  "integrations.secrets.reissueHint":
    "Agents get a new stand-in, and the old one stops working.",
  "integrations.secrets.addHeading.self": "Add a secret",
  "integrations.secrets.addHeading.member": "Add a secret for {member}",
  "integrations.secrets.addHeading.office": "Add an office-wide secret",
  "integrations.secrets.replaceHeading.self": "Replace the value of {name}",
  "integrations.secrets.replaceHeading.member":
    "Replace the value of {member}'s {name}",
  "integrations.secrets.replaceHeading.office":
    "Replace the value of the office-wide {name}",
  "integrations.secrets.reissueHeading.self": "New stand-in for {name}",
  "integrations.secrets.reissueHeading.member":
    "New stand-in for {member}'s {name}",
  "integrations.secrets.reissueHeading.office":
    "New stand-in for the office-wide {name}",
  "integrations.variables.empty": "No variables.",
  "integrations.variables.looksLikeKey":
    "Agents can read a variable's value. If no agent needs the raw value, save this as a secret instead.",
  "integrations.variables.exists": "A variable with this name exists.",
  "integrations.variables.addHeading.self": "Add a variable",
  "integrations.variables.addHeading.member": "Add a variable for {member}",
  "integrations.variables.addHeading.office": "Add an office-wide variable",
  "integrations.variables.replaceHeading.self": "Replace the value of {name}",
  "integrations.variables.replaceHeading.member":
    "Replace the value of {member}'s {name}",
  "integrations.variables.replaceHeading.office":
    "Replace the value of the office-wide {name}",

  "settings.signIn.scopeOffice":
    "Office-wide: sign in for every agent in this office",
  "settings.signIn.scopePersonal": "Personal: sign in for agents I spawn",
  "settings.signIn.officeHint":
    "This connection is used for every agent in the office except for agents spawned by an office member who has their own <link>personal sign-in</link>.",
  "settings.signIn.personalHint": "Use a separate account for your agents.",
  "settings.signIn.askOfficeOwner": "Ask an office owner to sign in.",
  "settings.signIn.status": "Status:",
  "settings.signIn.checking": "Checking connection…",
  "settings.signIn.waiting": "Waiting for provider…",
  "settings.signIn.connectedAs": "Connected as {account}",
  "settings.signIn.connected": "Connected",
  "settings.signIn.unavailable": "Connection unavailable",
  "settings.signIn.notConnected": "Not connected",
  "settings.signIn.expired": "Expired",
  "settings.signIn.expiredWas": "<mark>Expired</mark> (was {account})",
  "settings.signIn.mayEnd": "May end by {date}, unless Claude extended it.",
  "settings.signIn.apiKey": "Using an API key",
  "settings.signIn.apiKeyUse": "Use an API key",
  "settings.signIn.apiKeyLabel": "API key",
  "settings.signIn.apiKeyOffice": "Agents sign in with the office API key.",
  "settings.signIn.apiKeyPersonal": "Your agents sign in with your API key.",
  "settings.signIn.apiKeyMember":
    "{member}'s agents sign in with their API key.",
  "settings.signIn.apiKeyRemove": "Remove API key",
  "settings.signIn.apiKeyInvalid":
    "An API key is 1 to 512 characters, with no spaces.",
  "settings.signIn.apiKeySaveFailed": "Could not save the API key.",
  "settings.signIn.apiKeyRemoveFailed": "Could not remove the API key.",
  "settings.signIn.cloudBedrock": "Using Amazon Bedrock",
  "settings.signIn.cloudVertex": "Using Google Vertex AI",
  "settings.signIn.cloudOffice": "Agents run on {cloud} in {region}.",
  "settings.signIn.cloudPersonal": "Your agents run on {cloud} in {region}.",
  "settings.signIn.cloudMember":
    "{member}'s agents run on {cloud} in {region}.",
  "settings.signIn.cloudServer":
    "Agents run on {cloud}, set in the environment Isomux starts with.",
  "settings.signIn.cloudUseBedrock": "Use Amazon Bedrock",
  "settings.signIn.cloudUseVertex": "Use Google Vertex AI",
  "settings.signIn.cloudRemoveBedrock": "Remove Bedrock",
  "settings.signIn.cloudRemoveVertex": "Remove Vertex AI",
  "settings.signIn.cloudRegion": "Region",
  "settings.signIn.cloudProjectId": "Project ID",
  "settings.signIn.cloudCredentials": "Credentials",
  "settings.signIn.cloudBedrockApiKey": "Bedrock API key",
  "settings.signIn.cloudAccessKey": "Access key",
  "settings.signIn.cloudAccessKeyId": "Access key ID",
  "settings.signIn.cloudSecretAccessKey": "Secret access key",
  "settings.signIn.cloudMachineAws":
    "No key: use the AWS credentials of the machine Isomux runs on",
  "settings.signIn.cloudServiceAccount": "Service account key",
  "settings.signIn.cloudServiceAccountJson": "Service account key (JSON)",
  "settings.signIn.cloudMachineGoogle":
    "No key: use the Google credentials of the machine Isomux runs on",
  "settings.signIn.cloudInvalidBedrock": "Check the region and the key.",
  "settings.signIn.cloudInvalidVertex":
    "Check the project ID, the region and the key.",
  "settings.signIn.cloudSaveFailed": "Could not save the settings.",
  "settings.signIn.cloudRemoveFailed": "Could not remove the settings.",
  "settings.signIn.cloudVariable":
    "<code>{name}</code> in Variables no longer chooses a cloud.",
  "settings.signIn.envKey.server":
    "Your agents use <code>{name}</code> from the server's environment instead of a sign-in.",
  "settings.signIn.envKey.officeVariable":
    "Your agents use the office-wide variable <code>{name}</code> instead of a sign-in.",
  "settings.signIn.envKey.officeSecret":
    "Your agents use the office-wide secret <code>{name}</code> instead of a sign-in.",
  "settings.signIn.envKey.memberVariable":
    "Your agents use your personal variable <code>{name}</code> instead of a sign-in.",
  "settings.signIn.envKey.memberSecret":
    "Your agents use your personal secret <code>{name}</code> instead of a sign-in.",
  "settings.signIn.startFailed": "Could not start {provider} sign-in.",
  "settings.signIn.submitFailed": "Could not submit the Claude code.",
  "settings.signIn.cancelFailed": "Could not cancel sign-in.",
  "settings.signIn.queueHeldUnderMinute":
    "{name} is signing in to this shared {provider} account, started less than a minute ago.",
  "settings.signIn.queueHeldMinutes.one":
    "{name} is signing in to this shared {provider} account, started {count} minute ago.",
  "settings.signIn.queueHeldMinutes.other":
    "{name} is signing in to this shared {provider} account, started {count} minutes ago.",
  "settings.signIn.cancelShared": "Cancel this sign-in",
  "settings.signIn.signOutFailed": "Could not sign out {provider}.",
  "settings.signIn.externalWarning":
    "This signs out {provider} on this machine, even outside the office.",
  "settings.signIn.directoryWarning":
    "This removes the sign-in from the account directory you chose.",
  "settings.signIn.pasteCode": "Paste the code from Claude:",
  "settings.signIn.submitCode": "Submit code",
  "settings.signIn.cancelSignIn": "Cancel sign-in",
  "settings.signIn.signingIn": "Signing in…",
  "settings.signIn.signIn": "Sign in",
  "settings.signIn.signInAgain": "Sign in again",
  "settings.signIn.codexHint":
    "Signing in gives you a one-time code to enter on OpenAI's page. The page opens in a new tab; you can also open it on any other device.",
  "settings.signIn.claudeHint":
    "Claude opens in your browser. After you sign in, paste the code here.",
  "settings.signIn.linkNotOpen": "Link didn't open?",
  "settings.signIn.linkCopied": "Link copied",
  "settings.signIn.copyLink": "Copy sign-in link",
  "settings.signIn.enterCode": "Enter this one-time code on the OpenAI page:",
  "settings.signIn.signOutDialog": "Sign out {provider}",
  "settings.signIn.signingOut": "Signing out…",
  "settings.signIn.confirmSignOut": "Confirm sign out",
  "settings.signIn.connectedStart":
    "Connected. Start a new conversation to use this account.",
  "settings.signIn.startConversation": "Start a new conversation",

  "settings.env.loadFailed": "Could not load variables",
  "settings.env.saveFailed": "Could not save variables",
  "settings.env.loadingVariables": "Loading variables…",
  "settings.env.variableName": "Variable name",
  "settings.env.valueLabel": "{name} value",
  "settings.env.variable": "Variable",
  "settings.env.valuePlaceholder": "Value",
  "settings.env.remove": "Remove",
  "settings.env.add": "Add variable",

  "settings.memberConnections.loadFailed": "Could not load connections.",
  "settings.memberPins.title": "Pinned in sidebar",
  "settings.memberPins.empty": "Nothing pinned",
  "settings.memberPins.memberTag": "Member",
  "settings.memberPins.moveUp": "Move up",
  "settings.memberPins.moveDown": "Move down",
  "settings.memberPins.remove": "Unpin",
  "settings.memberPins.add": "Pin an agent or member",
  "settings.memberApiTokens.title": "API Tokens",
  "settings.memberApiTokens.hint":
    "Revoke a token to stop it on its next request.",
  // The dialogs (internal-docs/i18n-loop.md, S4).

  // ExpandableTextarea's own chrome. Its title, hint and placeholder all
  // arrive as props, already translated by the dialog or pane that opens it.
  "dialogs.textarea.expand": "Expand {title}",
  "dialogs.textarea.escCollapse": "Esc to collapse",
  "dialogs.textarea.done": "Done",

  "dialogs.schedulePrompt.title": "Schedule Instructions",
  "dialogs.schedulePrompt.rulesHint":
    "(added to the system prompt of every schedule run)",
  "dialogs.schedulePrompt.rulesPlaceholder":
    "e.g. Always write findings to a markdown file. Be terse.",
  "dialogs.schedulePrompt.appliedNextRun":
    "Applied to the next run; in-flight runs use their captured snapshot.",
  "dialogs.schedulePrompt.loadFailed":
    "Could not load the schedule instructions.",
  "common.field.engine": "Engine",
  "common.field.model": "Model",
  "common.field.effort": "Thinking Effort",
  "common.field.sandbox": "Sandbox",
  "common.field.permissionMode": "Permission Mode",
  "common.field.approvalPolicy": "Approval Policy",
  "common.field.workingDirectory": "Working Directory",

  // Reasoning effort, keyed by the id in EFFORT_LEVELS (shared/types.ts). That
  // table keeps its English label for the server's /effort command until S7;
  // catalog.test.ts holds the two copies to the same text.
  "common.effort.minimal": "Minimal",
  "common.effort.low": "Low",
  "common.effort.medium": "Medium",
  "common.effort.high": "High",
  "common.effort.xhigh": "Extra high",
  "common.effort.max": "Max",
  "common.effort.ultra": "Ultra (Codex only)",
  "common.effort.persistent": "Persistent",

  // The permission options both dialogs offer word-for-word. The ones only the
  // agent dialog or only the schedule dialog shows live under dialogs.*, since
  // the same value id reads differently per engine and per dialog.
  "common.permission.claudeBypass": "Bypass (auto-approve all)",
  "common.permission.codexNever": "Never ask (use sandbox-only)",
  "common.sandbox.readOnly": "Read-only (model can read, never write)",
  "common.sandbox.workspaceWrite": "Workspace write (write inside cwd only)",
  "common.sandbox.dangerFullAccess": "Danger: full access (no sandbox)",

  // The model picker, shared by the agent and schedule dialogs. Model names and
  // the {detail} a backend reports stay as they arrive (ruling 11).
  "common.model.currentOption": "Current model",
  "common.model.currentIs": "Current model: {model}.",
  "common.model.checkFailed":
    "The available models could not be checked. Reopen this dialog to try again.",
  "common.model.notOffered":
    "This login does not offer it. Choose an available model.",
  "common.model.loading": "Loading available models…",
  "common.model.startingOpenCode":
    "OpenCode is starting. Loading available models…",
  "common.model.noneConnected":
    "OpenCode has no connected provider models for this environment.",
  "common.model.selectConnected":
    "Select a connected OpenCode model before saving.",
  "common.model.loadFailed": "Failed to load models",
  "common.model.openCodeListFailed":
    "OpenCode could not list its models. Reopen this dialog.",
  "common.model.codexNotSignedIn":
    "Codex is not signed in. Open a Codex agent and click the sign-in card it emits, then reopen this dialog. (Or select “Use an API key” under Codex in Integrations → Model providers.)",
  "common.model.openCodeLoadFailed":
    "Could not load OpenCode models{detail}. Reopen this dialog to try again.",
  "common.model.listLoadFailed":
    "Could not load model list{detail}. Showing fallback list - some options may not work on your account.",

  "dialogs.schedule.titleNew": "New Schedule",
  "dialogs.schedule.titleEdit": "Edit Schedule",
  "dialogs.schedule.namePlaceholder": "Daily summary",
  "dialogs.schedule.daily": "Daily",
  "dialogs.schedule.weekly": "Weekly",
  "dialogs.schedule.interval": "Every N minutes",
  "dialogs.schedule.none": "On demand",
  "dialogs.schedule.monthly": "Monthly",
  "dialogs.schedule.weekday.sunday": "Sunday",
  "dialogs.schedule.weekday.monday": "Monday",
  "dialogs.schedule.weekday.tuesday": "Tuesday",
  "dialogs.schedule.weekday.wednesday": "Wednesday",
  "dialogs.schedule.weekday.thursday": "Thursday",
  "dialogs.schedule.weekday.friday": "Friday",
  "dialogs.schedule.weekday.saturday": "Saturday",
  "dialogs.schedule.hour": "Hour (0-23)",
  "dialogs.schedule.minute": "Minute (0-59)",
  "dialogs.schedule.intervalMinutes": "Interval (minutes, min 5)",
  "dialogs.schedule.day": "Day of the month (1-31)",
  "dialogs.schedule.dayHint":
    "Days 29 to 31 run on the last day of a shorter month.",
  "dialogs.schedule.timeZone": "Time in {zone}.",
  "dialogs.schedule.target": "Each run",
  "dialogs.schedule.targetSession": "Starts a new session",
  "dialogs.schedule.targetAgent": "Messages an agent",
  "dialogs.schedule.targetCommand": "Runs a command",
  "dialogs.schedule.command": "Command",
  "dialogs.schedule.commandHint":
    "Runs in the working directory with no model. The agent gets a message only when the command prints something or fails.",
  "dialogs.schedule.commandEmpty": "Command cannot be empty.",
  "dialogs.schedule.commandPrompt": "Prompt (optional)",
  "dialogs.schedule.prompt": "Prompt",
  "dialogs.schedule.promptTitle": "Schedule Prompt",
  "dialogs.schedule.promptPlaceholder":
    'e.g. "Summarize what every agent accomplished yesterday."',
  "dialogs.schedule.promptEmpty": "Prompt cannot be empty.",
  "dialogs.schedule.permissionUnattended": "Allow project tools (unattended)",
  "dialogs.schedule.permissionHintOpenCode":
    "Shell and edit tools are allowed. Delegation and questions are denied.",
  "dialogs.schedule.permissionHint":
    "Schedules run unattended - modes that require human approval are not available.",
  "dialogs.schedule.enabled": "Enabled (uncheck to pause without deleting)",
  "dialogs.schedule.create": "Create",

  "dialogs.agent.titleSpawn": "Spawn New Agent",
  "dialogs.agent.titleEdit": "Agent Settings",
  "dialogs.agent.desk": "Desk #{desk}",
  "dialogs.agent.backRoom": "Back room",
  "dialogs.agent.moveToBackOf": "Back room of {room}",
  "dialogs.agent.engineBlurb.claude": "Works with your Claude Code login.",
  "dialogs.agent.engineBlurb.codex": "Works with your ChatGPT login.",
  "dialogs.agent.engineBlurb.opencode":
    "Works with models configured through OpenCode.",
  "dialogs.agent.engineNeedsLinux": "Needs a Linux host.",
  "dialogs.agent.engineSwitchHint":
    "Switching to {engine} starts a new conversation, and the agent hands its work over to it.",
  "dialogs.agent.templateHint":
    "Templates fill the fields below. You can edit every suggestion.",
  "dialogs.agent.blank": "Blank",
  "dialogs.agent.blankHint": "Set up the agent yourself.",
  "dialogs.agent.randomize": "Randomize",
  "dialogs.agent.voice": "Voice",
  "dialogs.agent.voice.none": "Default ({voice})",
  "dialogs.agent.voice.hint": "Default is the voice from {place}.",
  "dialogs.agent.voice.sample": "Play sample",
  "dialogs.agent.voice.sampleText": "Hi, I'm {name}. This is how I sound.",
  "dialogs.agent.skin": "Skin",
  "dialogs.agent.shirt": "Shirt",
  "dialogs.agent.hairColor": "Hair Color",
  "dialogs.agent.hairStyle": "Hair Style",
  "dialogs.agent.head": "Head",
  "dialogs.agent.head.human": "Human",
  "dialogs.agent.animal.cat": "Cat",
  "dialogs.agent.animal.dog": "Dog",
  "dialogs.agent.animal.fox": "Fox",
  "dialogs.agent.animal.bear": "Bear",
  "dialogs.agent.animal.rabbit": "Rabbit",
  "dialogs.agent.animal.panda": "Panda",
  "dialogs.agent.animal.mouse": "Mouse",
  "dialogs.agent.animal.pig": "Pig",
  "dialogs.agent.animal.raccoon": "Raccoon",
  "dialogs.agent.animal.owl": "Owl",
  "dialogs.agent.animal.koala": "Koala",
  "dialogs.agent.animal.penguin": "Penguin",
  "dialogs.agent.costume": "Costume",
  "dialogs.agent.costume.none": "None",
  "dialogs.agent.costume.doctor": "Doctor",
  "dialogs.agent.costume.police": "Police officer",
  "dialogs.agent.costume.firefighter": "Firefighter",
  "dialogs.agent.costume.chef": "Chef",
  "dialogs.agent.costume.construction": "Construction worker",
  "dialogs.agent.costume.astronaut": "Astronaut",
  "dialogs.agent.hat": "Hat",
  "dialogs.agent.beard": "Beard",
  "dialogs.agent.accessory": "Accessory",
  "dialogs.agent.hairStyle.short": "Short",
  "dialogs.agent.hairStyle.long": "Long",
  "dialogs.agent.hairStyle.ponytail": "Ponytail",
  "dialogs.agent.hairStyle.bun": "Bun",
  "dialogs.agent.hairStyle.pigtails": "Pigtails",
  "dialogs.agent.hairStyle.curly": "Curly",
  "dialogs.agent.hairStyle.bald": "Bald",
  "dialogs.agent.hat.none": "None",
  "dialogs.agent.hat.cap": "Cap",
  "dialogs.agent.hat.beanie": "Beanie",
  "dialogs.agent.hat.bow": "Hair Bow",
  "dialogs.agent.hat.headband": "Headband",
  "dialogs.agent.accessory.none": "None",
  "dialogs.agent.accessory.glasses": "Glasses",
  "dialogs.agent.accessory.headphones": "Headphones",
  "dialogs.agent.accessory.bowTie": "Bow Tie",
  "dialogs.agent.accessory.tie": "Tie",
  "dialogs.agent.accessory.earrings": "Earrings",
  "dialogs.agent.beard.none": "None",
  "dialogs.agent.beard.stubble": "Stubble",
  "dialogs.agent.beard.full": "Full",
  "dialogs.agent.beard.goatee": "Goatee",
  "dialogs.agent.beard.mustache": "Mustache",
  "dialogs.agent.recent": "Recent",
  "dialogs.agent.manager": "Manager",
  "dialogs.agent.managerTitle": "Only an office owner can change the manager.",
  "dialogs.agent.managerRestart":
    "Saving starts a new conversation, and the agent hands its work over to it.",
  "dialogs.agent.managerNoRoomAccess": "{name} has no access to this room.",
  "dialogs.agent.managerNoUser": "(no member assigned)",
  "dialogs.agent.managerUnowned": "(unowned)",
  "dialogs.agent.managerHint":
    "The agent uses this member’s provider connections and personal variables. The apps it made move to this member too, without the previous manager’s personal secrets. See the Integrations page.",
  "dialogs.agent.privileged": "Privileged operator access",
  "dialogs.agent.privilegedHint":
    "Lets this agent act for you across the office: edit, move and remove other agents and drive their conversations, manage rooms, schedules and integrations, and post in members chat. If you are an office owner, it can also add members and change office settings. It acts as itself, with your access.",
  "dialogs.agent.privilegedRestart": "Saving restarts the agent's session.",
  "dialogs.agent.access": "Access",
  "dialogs.agent.access.chat": "Chat",
  "dialogs.agent.access.office": "Office",
  "dialogs.agent.access.folder": "Folder",
  "dialogs.agent.access.web": "Web",
  "dialogs.agent.access.standard": "Standard",
  "dialogs.agent.access.privileged": "Privileged",
  "dialogs.agent.access.chatHint": "No tools. It only answers in its chat.",
  "dialogs.agent.access.officeHint":
    "No shell and no files. It can message agents, work on tasks and open asks.",
  "dialogs.agent.access.folderHint":
    "Office, plus files in its own folder only.",
  "dialogs.agent.access.webHint":
    "Folder, plus web search and fetch. A web page can tell it to send out what it reads.",
  "dialogs.agent.access.standardHint": "A shell and every tool of its engine.",
  "dialogs.agent.access.boundaryNote":
    "With a shell, an agent can read the office tokens of other agents. Only Chat, Office, Folder and Web limit what it can reach.",
  "dialogs.agent.access.engineCannot":
    "Not available for this engine or model yet",
  "dialogs.agent.access.codexModelCannot":
    "{model} cannot run below Standard. Pick another model.",
  "dialogs.agent.access.codexNoModel":
    "This login has no Codex model that runs below Standard. Use an OpenAI API key, Claude or OpenCode.",
  "dialogs.agent.access.roomHasNoFolder": "This room has no folder",
  "dialogs.agent.roomFolderOnly": "Your agents work in their room's folder.",
  "dialogs.agent.access.aboveCeiling":
    "Above the highest agent level of the manager's permission pack",
  "dialogs.agent.autoHandoff": "Automatic handoff",
  "dialogs.agent.autoHandoffHint":
    "When the context gets full, the agent writes a brief and continues in a fresh session. The chat clears.",
  "dialogs.agent.autoHandoffTokens":
    "Hand off when the context reaches {input}k tokens",
  "dialogs.agent.autoHandoffTokensHint":
    "A lower number uses less of your plan.",
  "dialogs.agent.autoHandoffTokensError": "Enter a number from {min} to {max}.",
  "dialogs.agent.permission.ask": "Ask",
  "dialogs.agent.permission.bypassAll": "Bypass all permissions",
  "dialogs.agent.permission.bypassHint":
    "Isomux's safety checks stay on in this mode.",
  "dialogs.agent.permission.codexUntrusted": "Untrusted (ask on every tool)",
  "dialogs.agent.permission.codexOnRequest":
    "On request (model asks when needed)",
  "dialogs.agent.permission.claudeAuto":
    "Auto (classifier auto-approves safe actions)",
  "dialogs.agent.permission.claudeDefault": "Default (ask for everything)",
  "dialogs.agent.permission.claudeAcceptEdits":
    "Accept Edits (auto-approve file changes)",
  "dialogs.agent.modelTier.free":
    "Free (the provider may use traffic for training)",
  "dialogs.agent.modelTier.payg": "Pay-as-you-go (OpenCode credits)",
  "dialogs.agent.modelTier.subscription": "Subscription (OpenCode Go)",
  "dialogs.agent.memoryHint":
    "(durable facts for this agent; raw lines; {size} / {cap})",
  "dialogs.agent.memoryTitle": "Agent Memory",
  "dialogs.agent.memoryPlaceholder": "Some memory relevant to this agent",
  "dialogs.agent.group.template": "Template",
  "dialogs.agent.group.identity": "Identity",
  "common.instructionsAndMemory": "Instructions and memory",
  "dialogs.agent.spawnPreviewHint":
    "The agent ID will be assigned on spawn. This preview uses “new-agent”.",
  "dialogs.agent.cwdHint": "The folder where the agent starts work.",
  "dialogs.agent.cwdHintWithShell":
    "The folder where the agent starts work. The agent can also access files outside this folder.",
  "dialogs.agent.memoryStartsEmpty": "Memory starts empty.",
  "dialogs.agent.group.engine": "Model and behavior",
  "dialogs.agent.group.workspace": "Workspace",
  "dialogs.agent.group.access": "Access and location",
  "dialogs.agent.group.restore": "Restore",
  "dialogs.agent.optional": "(optional)",
  "dialogs.agent.customInstructionsHint":
    "Personal system prompt for this agent.",
  "dialogs.agent.showSystemPrompt": "Show full system prompt",
  "dialogs.agent.systemPromptTitle": "Full system prompt",
  "dialogs.agent.systemPromptLoadFailed": "Could not load the system prompt.",
  "dialogs.agent.cronjobPromptTitle": "Schedule prompt",
  "dialogs.agent.showCronjobPrompt": "Show schedule prompt",
  "dialogs.agent.helpTitle": "Help",
  "dialogs.agent.showHelp": "Show help",
  "dialogs.agent.customInstructionsPlaceholder":
    'e.g. "You are a backend specialist. Always write tests."',
  "dialogs.agent.revive": "Revive a killed agent",
  "dialogs.agent.reviving": "Reviving…",
  "dialogs.agent.reviveFailed": "Revive failed",
  "dialogs.agent.moveToRoom": "Move to Room",
  "dialogs.agent.invalidDirectory": "Invalid directory",
  "dialogs.agent.chooseAnotherFolder": "Choose another working directory.",
  "dialogs.agent.staleInstructions":
    "The instructions changed since you opened this - reopen the dialog to edit the latest.",
  "dialogs.agent.spawn": "Spawn",

  // The spawn dialog's template cards, keyed by the template id in
  // shared/agent-templates.ts. Instructions above are resolved at pick time.
  "templates.moneyPlanner.label": "Money Planner",
  "templates.moneyPlanner.description":
    "Plan spending, saving, goals, and financial decisions.",
  "templates.sideProjectBuilder.label": "Side Project Builder",
  "templates.sideProjectBuilder.description":
    "Turn a rough idea into a small product that ships.",
  "templates.healthNavigator.label": "Health Navigator",
  "templates.healthNavigator.description":
    "Organize health information and prepare for care.",
  "templates.lifeCoach.label": "Life Coach",
  "templates.lifeCoach.description":
    "Clarify goals, choose next steps, and review progress.",
  "templates.researchAnalyst.label": "Research Analyst",
  "templates.researchAnalyst.description":
    "Investigate questions and produce decision-ready briefs.",
  "templates.personalSiteBuilder.label": "Personal Site Builder",
  "templates.personalSiteBuilder.description":
    "Design, build, and publish a personal website.",
  "templates.cityGuide.label": "City Guide",
  "templates.cityGuide.description":
    "Discover places and plan around how you explore.",
  "templates.todoListAssistant.label": "Todo List Assistant",
  "templates.todoListAssistant.description":
    "Turn commitments into a personal system that stays useful.",
  "templates.codeReviewer.label": "Code Reviewer",
  "templates.codeReviewer.description":
    "Find consequential defects and explain precise fixes.",
  "templates.relationshipAdvisor.label": "Relationship Advisor",
  "templates.relationshipAdvisor.description":
    "Think through communication, needs, and next steps.",
  "templates.jobSearchCoach.label": "Job Search Coach",
  "templates.jobSearchCoach.description":
    "Focus a search and improve applications and interviews.",
  "templates.tripPlanner.label": "Trip Planner",
  "templates.tripPlanner.description":
    "Build practical trips around your interests and limits.",
  // The API-call card (S5): what an agent's curl against the isomux API
  // did, in one line. A route's static label and the parameter-aware
  // sentence for the same call share a key when their English matches.
  "apiCall.membersChat.read": "Read members chat",
  "apiCall.membersChat.post": "Post to members chat",
  "apiCall.membersChat.edit": "Edit members chat message",
  "apiCall.membersChat.delete": "Delete members chat message",
  "apiCall.membersChat.markRead": "Mark members chat read",
  "apiCall.roomChat.read": "Read room chat",
  "apiCall.roomChat.post": "Post to room chat",
  "apiCall.roomChat.pin": "Set room chat pin",
  "apiCall.roomChat.thumbsUp": "Set room chat thumbs up",
  "apiCall.roomChat.edit": "Edit room chat message",
  "apiCall.roomChat.delete": "Delete room chat message",
  "apiCall.roomChat.markRead": "Mark room chat read",
  "apiCall.roomChat.upload": "Upload a file to the room chat",
  "apiCall.roomChat.getFile": "Open a file from the room chat",
  "apiCall.memberDms.list": "List 1:1 chats",
  "apiCall.memberDms.read": "Read 1:1 chat",
  "apiCall.memberDms.post": "Post to 1:1 chat",
  "apiCall.memberDms.thumbsUp": "Set 1:1 chat thumbs up",
  "apiCall.memberDms.edit": "Edit 1:1 chat message",
  "apiCall.memberDms.delete": "Delete 1:1 chat message",
  "apiCall.memberDms.markRead": "Mark 1:1 chat read",
  "apiCall.memberDms.upload": "Upload a file to a member's chat",
  "apiCall.memberDms.getFile": "Open a file from a member's chat",
  "apiCall.tasks.list": "List tasks",
  "apiCall.tasks.create": "Create task",
  "apiCall.tasks.claim": "Claim task",
  "apiCall.tasks.complete": "Complete task",
  "apiCall.tasks.update": "Update task",
  "apiCall.tasks.delete": "Delete task",
  "apiCall.pager.list": "List pages",
  "apiCall.pager.get": "Read page",
  "apiCall.pager.raise": "Raise page",
  "apiCall.pager.ack": "Ack page",
  "apiCall.pager.resolve": "Resolve page",
  "apiCall.asks.create": "Create ask",
  "apiCall.asks.list": "List asks",
  "apiCall.asks.get": "Check ask",
  "apiCall.asks.getFile": "Read ask file",
  "apiCall.asks.history": "Check past asks",
  "apiCall.asks.events": "Check ask log",
  "apiCall.asks.edit": "Edit ask",
  "apiCall.asks.delete": "Delete ask",
  "asks.title": "Asks",
  "asks.reply": "Reply",
  "asks.dismiss": "Dismiss",
  "asks.googleAsks": "Google asks before it sends:",
  "asks.replyDefault": "done",
  "asks.recommended": "Recommended",
  "asks.link": "Ask",
  "asks.openLink": "Open {page}",
  "asks.openSite": "Open {site}",
  "asks.fromApp": "From app {app}",
  "asks.fromOffice": "From {name}",
  "asks.renewLink.button": "Re-enable",
  "asks.renewLink.failed": "Could not re-enable the link.",
  "asks.unknownEmail.address": "Address typed: {email}",
  "asks.unknownEmail.create": "Create member",
  "asks.unknownEmail.add": "Add to member",
  "asks.discuss": "Discuss in chat",
  "asks.copyId": "Copy ask ID",
  "asks.idCopied": "Copied!",
  "asks.simplifyPending": "Waiting for the agent to rewrite this ask.",
  "asks.simplifyRequested": "Asked to simplify",
  "asks.simplifyUndone": "Withdrew the simplify request",
  "asks.rewriteRequested": "Asked to rewrite: {text}",
  "asks.tag.dismiss": "Dismiss",
  "asks.tag.postpone": "Postpone",
  "asks.tag.rewrite": "Rewrite",
  "asks.removeTag": "Remove tag",
  "asks.suggest.file": "File as a task",
  "asks.suggest.circleBack": "Circle back at:",
  "asks.suggest.simplify": "Shorten and simplify",
  "asks.suggest.context": "More context",
  "asks.suggest.visuals": "Use visuals",
  "asks.suggest.answer": "Answer this:",
  "asks.automateAs.reply": "Reply and automate",
  "asks.automateAs.dismiss": "Dismiss and automate",
  "asks.automateAs.postpone": "Postpone and automate",
  "asks.automateAs.rewrite": "Rewrite and automate",
  "asks.automate.title": "Automate asks like this",
  "asks.automate.guide":
    'Tell the agent to handle similar Asks automatically. Elaborate on which Asks count as "similar" and what decision process to follow.\n\nThe agent handles this Ask first, then proposes a rule in this Ask for you to approve.',
  "asks.automate.close": "Close",
  "asks.automate.box": "Rule for asks like this",
  "asks.automateLine": "Automate asks like this: {rule}",
  "asks.automateLineBare": "Automate asks like this",
  "asks.rule.writing": "Waiting for the agent to propose the rule.",
  "asks.rule.changing": "Waiting for the agent to change the rule.",
  "asks.update.updating": "Updating",
  "asks.update.stalled": "Not updated yet",
  "asks.update.stalledDetail": "The agent's chat may say why.",
  "asks.rule.changeBox": "What to change in the rule",
  "asks.rule.change": "Change",
  "asks.rule.decline": "Don't save",
  "asks.rule.changeAsked": "Asked to change the rule: {text}",
  "asks.rule.declined": "Rule not saved",
  "asks.rule.declinedReason": "Rule not saved: {reason}",
  "asks.rule.saved": "Rule saved: {rule}",
  "asks.ruleOffer": "Suggested rule for {where}:",
  "asks.ruleWhere.agent": "{agent}'s instructions",
  "asks.ruleWhere.room": "the {room} room's instructions",
  "asks.ruleWhere.member": "{member}'s instructions",
  "asks.ruleWhere.yours": "your instructions",
  "asks.ruleSave.reply": "Reply and save rule",
  "asks.ruleSave.dismiss": "Dismiss and save rule",
  "asks.ruleSave.postpone": "Postpone and save rule",
  "asks.ruleChangeOpen": "Change rule",
  "asks.rewriteHint": "Rewrite keeps the ask open.",
  "asks.textReplaced": "Text replaced.",
  "asks.postponed": "Postponed",
  "asks.postponedNote": "Postponed: {note}",
  "asks.showOriginal": "Show original",
  "asks.hideOriginal": "Hide original",
  "asks.aboutPrefix": 'About your ask "{question}": ',
  "asks.dismissed": "Dismissed",
  "asks.dismissedReason": "Dismissed: {reason}",
  "asks.filedAsTask": "Filed as task {task}",
  "asks.filedAsTaskNote": "Filed as task {task}: {note}",
  "asks.replied": "Replied: {reply}",
  "asks.filedAsTaskPending": "Filed as task",
  "asks.filedAsTaskPendingNote": "Filed as task: {note}",
  "asks.undo": "Undo",
  "asks.sendNow": "Send now",
  "asks.page.ringing": "Paging",
  "asks.page.acked": "Acked",
  "asks.page.ackedBy": "Acked by {name}",
  "asks.page.ack": "Ack",
  "asks.page.ackTitle": "Stop the alerts. The ask stays open.",
  "asks.badge.one": "{count} ask",
  "asks.badge.other": "{count} asks",
  "asks.answerFailed": "Not sent. {error}",
  "asks.answerWaits":
    "No connection to your office. Your answer is sent when it is back.",
  "asks.empty": "No open asks.",
  "asks.agentItem.permission": "Waiting for permission",
  "asks.agentItem.failed": "Failed",
  "asks.agentItem.openChat": "Open chat",
  "asks.agentItem.dismissFailed": "Not dismissed. Try again.",
  "asks.loadFailed": "Could not load asks.",
  "asks.retry": "Try again",
  "asks.sort": "Sort",
  "asks.sortAgent": "Sort by agent",
  "asks.sortRoom": "Sort by room",
  "asks.sortPriority": "Sort by priority",
  "asks.sortAge": "Sort by age",
  "asks.sortDir": "Order",
  "asks.oldestFirst": "Oldest first",
  "asks.newestFirst": "Newest first",
  "asks.p0First": "P0 first",
  "asks.p4First": "P4 first",
  "asks.roomOrder": "Room order",
  "asks.roomReverse": "Reverse room order",
  "asks.filteredEmpty": "No open asks match these filters.",
  "asks.showAll": "Show all",
  "asks.member": "Member",
  "asks.memberMine": "Me",
  "asks.memberAll": "All members",
  "asks.agentAll": "All agents",
  "asks.forMember": "For {member}",
  "asks.alsoFor": "Also for {members}",
  "asks.forRoom": "For everyone in {room}",
  "asks.chip": "ask: {words}",
  "asks.openAsk": "Open ask {id}",
  "asks.action.apply": "Apply",
  "asks.action.button.signInLink": "Make link",
  "asks.action.button.memberEmail": "Set email",
  "asks.action.button.memberEmailRemove": "Remove email",
  "asks.action.button.apiToken": "Make token",
  "asks.action.button.memberSessions": "Sign out everywhere",
  "asks.action.button.sessionRevoke": "Revoke session",
  "asks.action.button.signInLinksRevoke": "Revoke links",
  "asks.action.button.apiTokenRevoke": "Revoke token",
  "asks.action.button.secretDelete": "Delete secret",
  "asks.action.button.routeDelete": "Disconnect chat",
  "asks.action.button.pushOff": "Turn off",
  "asks.action.button.roomGrant": "Give access",
  "asks.action.button.roomRemove": "Remove access",
  "asks.action.button.makeOwner": "Make owner",
  "asks.action.button.makeMember": "Make member",
  "asks.action.button.companyAccountRemove": "Disconnect company account",
  "asks.action.button.memberRemove": "Remove member",
  "asks.action.button.memberRestore": "Restore member",
  "asks.action.button.memberPurge": "Delete member",
  "asks.action.button.osUserOn": "Turn on OS user",
  "asks.action.button.osUserOff": "Turn off OS user",
  "asks.action.button.instructionsLine": "Add line",
  "asks.step.officeServer": "Office",
  "asks.step.others": "Only {member} can do this step.",
  "asks.step.othersUnknown":
    "Only the member this ask is for can do this step.",
  "asks.action.self": "This is the agent that asks.",
  "asks.action.gone": "You can no longer reach this agent.",
  "asks.action.whatsappNoMatch":
    "No WhatsApp chat matches {name}. Tell the agent the contact's phone number.",
  "asks.action.whatsappManager":
    "{member} manages this agent. Members who can open it can read this chat.",
  "asks.action.whatsappOtherMember":
    "Only {member} can choose the chat and apply.",
  "asks.action.discordNoMatch":
    "None of your Discord bots sees a place that matches {name}.",
  "asks.action.discordPlacePrompt": "Choose a place",
  "asks.action.discordManager":
    "{member} manages this agent. Members who can open it can read the messages from this place.",
  "asks.action.discordOtherMember":
    "Only {member} can choose the place and apply.",
  "asks.action.telegramNoMatch":
    "Your Telegram bot has seen no chat that matches {name}. Write to the bot in that chat first.",
  "asks.action.telegramChatPrompt": "Choose a chat",
  "asks.action.telegramManager":
    "{member} manages this agent. Members who can open it can read the messages from this chat.",
  "asks.action.telegramOtherMember":
    "Only {member} can choose the chat and apply.",
  "asks.action.routeName": "{app}: {name}",
  "asks.action.routeGone": "This chat is no longer connected.",
  "asks.action.routeUnread": "Could not load this chat.",
  "asks.action.routeDeleteHint": "{agent} can no longer read or write there.",
  "asks.action.routesLost": "Also disconnects these chats: {routes}.",
  "asks.action.routesLostUnread": "Also disconnects all its chats.",
  "asks.action.providerSignIn": "Sign-in",
  "asks.action.providerCloud": "Bedrock or Vertex AI",
  "asks.action.providerNext.signIn":
    "Your {provider} agents then use your sign-in.",
  "asks.action.providerNext.key":
    "Your {provider} agents then use your API key.",
  "asks.action.providerNext.cloud":
    "Your {provider} agents then use your Bedrock or Vertex AI settings.",
  "asks.action.providerNext.officeSignIn":
    "Your {provider} agents then use the office's sign-in.",
  "asks.action.providerNext.officeKey":
    "Your {provider} agents then use the office's API key.",
  "asks.action.providerNext.officeCloud":
    "Your {provider} agents then use the office's Bedrock or Vertex AI settings.",
  "asks.action.providerNext.variable":
    "Your {provider} agents then use the API key from Variables or Secrets.",
  "asks.action.providerUnused": "Your agents do not use it now.",
  "asks.action.providerNone":
    "Your {provider} agents then stop working until you sign in again.",
  "asks.action.providerUnknown":
    "Could not check what your {provider} agents use after this.",
  "asks.action.providerOthers":
    "Other members' agents that use it may stop working.",
  "asks.action.pushPrompt": "Choose a device",
  "asks.action.pushNoMatch": "None of your devices matches {name}.",
  "asks.action.pushUnread": "Could not read your devices.",
  "asks.action.roomTabs": "Your room tabs",
  "asks.action.roomTabsGone": "These rooms are no longer on your tab bar.",
  "asks.action.routeOtherMember": "Only {member} can apply.",
  "asks.action.emailSignInOff":
    "Email codes stop working. Signed-in devices stay signed in.",
  "asks.action.mailCheck":
    "If a value is wrong, the office can't send mail. After the change, send a test mail in Settings → Office → Mail.",
  "asks.action.mailRemove":
    "No sign-in codes or links go out by mail until you set up mail from the start.",
  "asks.action.companyOnlyOff":
    "Members without a company account can sign in with links and email codes again.",
  "asks.action.companyNone": "None",
  "asks.action.companyOwnersGroup": "Owners group",
  "asks.action.companyOwnersGroupNote":
    "People in the owners group become owners.",
  "asks.action.companyNewRooms": "Rooms of new members",
  "asks.action.companyNewAccess": "Access of new members",
  "asks.action.companyGroupsAdded": "Groups added: {names}",
  "asks.action.companyGroupsRemoved": "Groups removed: {names}",
  "asks.action.companyRoomsAdded": "Rooms added: {names}",
  "asks.action.companyRoomsRemoved": "Rooms removed: {names}",
  "asks.action.companyDisconnect":
    "Your provider no longer decides if {name} can come in. They sign in with links and email codes.",
  "asks.action.companyDisconnectYou":
    "Your provider no longer decides if you can come in. You sign in with links and email codes.",
  "asks.action.companyMarkNoAccount":
    "{name} has no company account connected. They sign in with links and email codes, and your provider does not decide if they can come in.",
  "asks.action.companyMarkNoAccountYou":
    "You have no company account connected. You sign in with links and email codes, and your provider does not decide if you can come in.",
  "asks.action.companyDraft":
    "The provider has new values that are not in use. First use or discard them in Settings → Office → Sign-in.",
  "asks.action.companyDraftOff":
    "The provider has new values that are not in use. To use them, turn on company sign-in in Settings → Office → Sign-in.",
  "asks.action.companyAutoOff":
    "New people wait in Settings → Office → Sign-in until an owner lets them in.",
  "asks.action.companyOwnersToo":
    "People in it must also be in a group that can sign in.",
  "asks.action.companyChanged":
    "These settings changed. The card now shows the new ones.",
  "asks.action.browserMembers": "Members you pick",
  "asks.action.browserAgentsNow": "Agents: {agents}",
  "asks.action.browserOthers":
    "Agents of other members can act as you in this browser.",
  "asks.action.browserTabs":
    "Agents open tabs with your sign-ins, without asking you.",
  "asks.action.browserOffline": "This browser is offline. Open it to apply.",
  "asks.action.browserGone": "This browser is no longer paired.",
  "asks.action.memberGone": "This member is no longer in the office.",
  "asks.action.osUser.noRun":
    "This office cannot make this change from the card.",
  "asks.action.osUser.hasOne": "This member has an OS user. Turn it off first.",
  "asks.action.osUser.movedIn":
    "This member's OS user is not set up on this machine yet. Turning it off deletes any files of theirs that came with an office move, so the card cannot do it.",
  "asks.action.osUser.offHint":
    "Their agents will run as the office's OS user again. Their agent chats and sign-ins move back.",
  "asks.action.osUser.offShared": "{name} stays as it is for {members}.",
  "asks.action.roomGranted": "Access",
  "asks.action.roomRemoved": "No access",
  "asks.action.roomGrantHint": "They can see and work in this room.",
  "asks.action.roomRemoveHint": "They can no longer see this room.",
  "asks.action.roleOwner": "Office owner",
  "asks.action.roleMember": "Member",
  "asks.action.roleMemberHint":
    "Can access only the rooms an office owner allows.",
  "asks.action.manager":
    "This member manages the agent that asks, so the agent gets this access too.",
  "asks.action.selfDemote": "You will no longer be an office owner.",
  "asks.action.on": "On",
  "asks.action.off": "Off",
  "asks.action.packNone": "No permission pack",
  "asks.action.packCeiling": "Permission pack: agents up to {stop}",
  "asks.action.yourPreferences": "Your preferences",
  "asks.action.instructionsAgent": "Instructions of {agent}",
  "asks.action.instructionsRoom":
    "Instructions of room {room}, for all its agents",
  "asks.action.instructionsMember":
    "Instructions of {member}, for all their agents",
  "asks.action.notSet": "Not set",
  "asks.action.officeDefault": "Office default",
  "asks.action.alertsStop": "Its sound and push notifications stop too.",
  "asks.action.notifOn": "Its sound turns on too.",
  "asks.action.allRooms.name": "All your rooms",
  "asks.action.allRooms.shown": "Shown",
  "asks.action.allRooms.tucked": "Tucked",
  "asks.action.allRooms.tuckedOff": "Not tucked",
  "asks.action.allRooms.soundOn": "Sound on",
  "asks.action.allRooms.soundOff": "Sound off",
  "asks.action.allRooms.pushOn": "Push on",
  "asks.action.allRooms.pushOff": "Push off",
  "asks.action.allRooms.change": "Changes {rooms}.",
  "asks.action.allRooms.alertsStop":
    "Their sound and push notifications stop too.",
  "asks.action.allRooms.pushStops": "Their push notifications stop too.",
  "asks.action.allRooms.soundToo": "Their sound turns on too.",
  "asks.action.allRooms.soundStays": "Their sound stays on.",
  "asks.action.allRooms.left": "Hidden or tucked, so they stay off: {rooms}.",
  "asks.action.allRooms.hidden": "Still hidden: {rooms}.",
  "asks.action.allRooms.backTucked":
    "Tucked at the end of the tab bar: {rooms}.",
  "asks.action.backupHolds":
    "A backup holds the chats and history of every room. Saved secrets and sign-ins are left out.",
  "asks.action.backupDefaultFolder": "Default folder",
  "asks.action.roomGone": "This room is no longer in the office.",
  "asks.action.signInLink": "New sign-in link",
  "asks.action.memberEmailTo": "Sign-in email: {email}",
  "asks.action.memberEmailHintNew":
    "The sign-in page signs in whoever reads mail at this address.",
  "asks.action.memberEmailHintConfirm":
    "Isomux mails a confirmation link to this address.",
  "asks.action.signInLinkHint":
    "The link shows here. Their earlier unused link stops working.",
  "asks.action.signInLinkHintSelf":
    "The link shows here. Your earlier unused link stops working.",
  "asks.action.devicesSignedIn.one": "Signed in on {count} device",
  "asks.action.devicesSignedIn.other": "Signed in on {count} devices",
  "asks.action.signedOut": "Signed out",
  "asks.action.signOutHint": "On every device.",
  "asks.action.signsYouOut": "This also signs you out here.",
  "asks.action.unusedLinks.one": "{count} unused sign-in link",
  "asks.action.unusedLinks.other": "{count} unused sign-in links",
  "asks.action.linksTakenBack": "No unused links",
  "asks.action.linkExpiresAt": "Expires {time}",
  "asks.action.linkExpiredAt": "Expired {time}",
  "asks.action.linkExtended": "Expires in 3 days",
  "asks.action.linkExtendHint": "The link does not change.",
  "asks.action.linkGone": "This sign-in link was used, replaced or taken back.",
  "asks.action.tokenExpires": "Expires after {days} days",
  "asks.action.tokenNeverExpires": "Never expires",
  "asks.action.tokenHint": "The token shows here once.",
  "asks.action.sessionOwner": "Belongs to {member}",
  "asks.action.sessionTimes": "Last seen {lastSeen}. Created {created}.",
  "asks.action.tokenOwner": "Belongs to {member}",
  "asks.action.tokenRevokeHint": "Scripts that use this token stop working.",
  "asks.action.secretOwner": "Belongs to {member}",
  "asks.action.secretUsedBy": "Used by {users}",
  "asks.action.secretUsedByPart":
    "Used by {users}. Could not check for other uses.",
  "asks.action.secretUnused":
    "No app, MCP server or GitHub issues link uses it.",
  "asks.action.secretUseUnread": "Could not check what uses it.",
  "asks.action.secretUser.app": "{name} (app)",
  "asks.action.secretUser.mcpServer": "{name} (MCP server)",
  "asks.action.secretUser.room": "{name} (GitHub issues)",
  "asks.action.secretHint.self":
    "Your agents can no longer use it. This cannot be undone.",
  "asks.action.secretHint.member":
    "{member}'s agents can no longer use it. This cannot be undone.",
  "asks.action.secretHint.office":
    "Agents in this office can no longer use it. This cannot be undone.",
  "asks.action.accessNoAddress": "None",
  "asks.action.accessRestart":
    "Takes effect after you restart Isomux. Apply does not restart it.",
  "asks.action.removePasses":
    "Their agents, apps, schedules and webhooks pass to the oldest office owner.",
  "asks.action.removesYou": "This removes you and signs you out.",
  "asks.action.restoreKeepsAgents":
    "Their agents, apps, schedules and webhooks stay with {heir}.",
  "asks.action.notRemoved": "This member is no longer in Removed members.",
  "asks.action.olderThanDays.one": "Older than {count} day",
  "asks.action.olderThanDays.other": "Older than {count} days",
  "asks.result.signInLink": "Sign-in link",
  "asks.result.sendSignInLink":
    "Send it to {member}. It's one-time: opening it on their device signs them in. The URL is shown once - copy it now.",
  "asks.result.apiToken": "API token {name}",
  "asks.result.commandRun": "Ran from the ask",
  "asks.result.answeredFirst":
    "{member} answered first. Your answer was not sent.",
  "asks.result.gmailDraft": "The draft is in Gmail. Send it there.",
  "asks.result.gmailDraft.open": "Open in Gmail",
  "asks.viewInInbox": "View in Inbox",
  "asks.pinnedMissing": "You cannot see this ask, or it does not exist.",
  "asks.stillOpen": "Still open",
  "asks.answeredBy": "Answered by {member}",
  "asks.closedWithdrawn": "Withdrawn by the agent",
  "asks.closedWithdrawnApp": "Withdrawn by app {app}",
  "asks.closedDone": "Closed: the step is done",
  "asks.closedSaved": "Secret saved",
  "asks.closedDeclined": "Secret request declined",
  "asks.closedSudoRan": "Ran as root",
  "asks.closedSudoDeclined": "Sudo request declined",
  "asks.closedComputerSession": "Allowed until restart",
  "asks.closedComputerAlways": "Always allowed",
  "asks.closedComputerDeny": "Denied",
  "asks.closedComputerAtComputerSession":
    "Allowed until restart, on the computer",
  "asks.closedComputerAtComputerAlways": "Always allowed, on the computer",
  "asks.closedComputerAtComputerDeny": "Denied on the computer",
  "asks.closedComputerExpired":
    "Closed after 15 minutes: answer on the computer",
  "asks.closedComputerOffline": "Closed: the computer disconnected",
  "asks.closedSudoRefused": "Closed: sudo refused every attempt",
  "asks.closedAgentRemoved": "Closed: the agent was removed",
  "apiCall.tasks.listOpen": "List open tasks",
  "apiCall.tasks.listByIds": "List tasks by id",
  "apiCall.tasks.listOpenGlobal": "List open tasks (office-global only)",
  "apiCall.tasks.listOpenInRoom": "List open tasks in one room",
  "apiCall.tasks.listAll": "List all tasks",
  "apiCall.tasks.listAllGlobal": "List all tasks (office-global only)",
  "apiCall.tasks.listAllInRoom": "List all tasks in one room",
  "apiCall.tasks.listStatus": "List {status} tasks",
  "apiCall.tasks.listStatusGlobal": "List {status} tasks (office-global only)",
  "apiCall.tasks.listStatusInRoom": "List {status} tasks in one room",
  "apiCall.tasks.createTitled": "Create task: {title}",
  "apiCall.tasks.createPlain": "Create a task",
  "apiCall.tasks.updateOne": "Update task {task}",
  "apiCall.tasks.deleteOne": "Delete task {task}",
  "apiCall.tasks.readOne": "Read task {task}",
  "apiCall.tasks.claimFor": "Claim task {task} for {assignee}",
  "apiCall.tasks.claimOne": "Claim task {task}",
  "apiCall.tasks.markDone": "Mark task {task} done",
  "apiCall.agents.list": "List office agents",
  "apiCall.backends.listModels": "List an engine's models",
  "apiCall.agents.listKilled": "List killed agents",
  "apiCall.agents.listWithBackRooms": "List office agents, back rooms included",
  "apiCall.agents.listInvalidBack": "List agents (invalid back filter)",
  "apiCall.agents.listInvalidFilter": "List agents (invalid killed filter)",
  "apiCall.agents.avatar": "Get an agent's avatar",
  "apiCall.agents.sendMessage": "Send agent message",
  "apiCall.agents.sendMessageTo": "Send a message to {who}",
  "apiCall.agents.steerMessage": "Message {who} mid-turn",
  "apiCall.agents.scheduleMessage": "Schedule a message to {who}",
  "apiCall.agents.spawn": "Spawn a new agent",
  "apiCall.agents.spawnNamed": "Spawn agent {name}",
  "apiCall.agents.editSettings": "Edit {who}'s settings",
  "apiCall.agents.remove": "Remove agent {who}",
  "apiCall.agents.handoff": "Hand off to fresh session",
  "apiCall.agents.handoffFor": "Hand off {who} to a fresh session",
  "apiCall.agents.runCommand": "Run a command on an agent",
  "apiCall.agents.runCommandOn": "Run {command} on {who}",
  "apiCall.agents.scheduledList": "List scheduled messages",
  "apiCall.agents.scheduledListFor": "List {who}'s outgoing scheduled messages",
  "apiCall.agents.scheduledCancel": "Cancel scheduled message",
  "apiCall.agents.scheduledCancelFor":
    "Cancel one of {who}'s outgoing scheduled messages",
  "apiCall.agents.shareFile": "Share file to chat",
  "apiCall.agents.shareFileDetail": "Share a file to chat",
  "apiCall.agents.previewUrl": "Screenshot page to chat",
  "apiCall.agents.previewUrlDetail": "Screenshot a page to chat",
  "apiCall.browser.unpairOne": "Unpair a browser",
  "apiCall.browser.download": "Download the browser extension",
  "apiCall.browser.list": "List paired browsers",
  "apiCall.browser.pair": "Create a browser pairing code",
  "apiCall.browser.unpairAll": "Unpair all browsers",
  "apiCall.browser.reload": "Reload a browser's extension",
  "apiCall.agents.browser": "Use the browser",
  "apiCall.agents.browserDetail": "Use the browser",
  "apiCall.agents.computer": "Use the computer",
  "apiCall.agents.computerDetail": "Use the computer",
  "apiCall.computer.unpairOne": "Unpair a computer",
  "apiCall.computer.download": "Download the companion for Windows",
  "apiCall.computer.downloadMac": "Download the companion for Mac",
  "apiCall.computer.list": "List paired computers",
  "apiCall.computer.pair": "Create a computer pairing key",
  "apiCall.agents.showDiff": "Show diff in chat",
  "apiCall.agents.showDiffDetail": "Show a diff in chat",
  "apiCall.agents.offerFile": "Offer file in editor",
  "apiCall.agents.offerFileDetail": "Offer a file in the editor",
  "apiCall.agents.suggestCommand": "Suggest terminal command",
  "apiCall.agents.suggestCommandDetail": "Suggest a terminal command",
  "apiCall.agents.endCall": "End the call",
  "apiCall.agents.requestSecret": "Ask for a secret",
  "apiCall.agents.requestSudo": "Ask to run a command as root",
  "apiCall.agents.context": "Check context usage",
  "apiCall.agents.subscription": "Check subscription usage",
  "apiCall.agents.logsSearch": "Search conversation logs",
  "apiCall.agents.logsSearchFor": 'Search {who}\'s logs for "{query}"',
  "apiCall.agents.logsAround": "Read around an entry in {who}'s logs",
  "apiCall.agents.logsSession": "Read a session from {who}'s logs",
  "apiCall.agents.logsList": "List {who}'s log sessions",
  "apiCall.agents.instructions": "Read agent instructions",
  "apiCall.agentReference.read": "Read office API reference",
  "apiCall.agentReference.readPage": "Read office API reference: {page}",
  "apiCall.agents.systemPrompt": "Read the agent system prompt",
  "apiCall.agents.clearConversation": "Clear {who}'s conversation",
  "apiCall.agents.flushQueue": "Flush {who}'s queue now",
  "apiCall.agents.interrupt": "Interrupt {who}",
  "apiCall.agents.resume": "Resume a session for {who}",
  "apiCall.agents.sessions": "List {who}'s sessions",
  "apiCall.agents.terminal": "Read terminal output",
  "apiCall.agents.terminalFor": "Read {who}'s terminal",
  "apiCall.agents.move": "Move {who}",
  "apiCall.agents.setManager": "Change {who}'s manager",
  "apiCall.agents.revive": "Revive {who}",
  "apiCall.agents.cancelQueued": "Cancel a queued message to {who}",
  "apiCall.agents.readQueue": "List queued messages to {who}",
  "apiCall.agents.editMessage": "Edit a message in {who}'s chat",
  "apiCall.agents.setTopic": "Set an agent's topic",
  "apiCall.agents.regenerateTopic": "Write a new topic for an agent",
  "apiCall.apiTokens.list": "List API tokens",
  "apiCall.apiTokens.create": "Create API token",
  "apiCall.apiTokens.revoke": "Revoke API token",
  "apiCall.providerAccounts.check": "Check provider accounts",
  "apiCall.openCode.status": "Check OpenCode",
  "apiCall.providerAccounts.signInStart": "Start provider sign-in",
  "apiCall.providerAccounts.signInCancel": "Cancel provider sign-in",
  "apiCall.providerAccounts.signOut": "Sign out provider account",
  "apiCall.providerAccounts.refresh": "Refresh provider accounts",
  "apiCall.providerAccounts.setApiKey": "Set a model provider API key",
  "apiCall.providerAccounts.removeApiKey": "Remove a model provider API key",
  "apiCall.providerAccounts.setCloud": "Set a Claude cloud provider",
  "apiCall.providerAccounts.removeCloud": "Remove a Claude cloud provider",
  "apiCall.providerAccounts.signInCode": "Submit provider sign-in code",
  "apiCall.users.readMemberPrompt": "Read member instructions",
  "apiCall.users.updatePrompt": "Edit member instructions",
  "apiCall.office.readSettings": "Read office settings",
  "apiCall.office.readMemberUsageStatus": "Read member usage status",
  "apiCall.office.saveSettings": "Change office settings",
  "apiCall.office.readInstructions": "Read office instructions",
  "apiCall.office.saveInstructions": "Change office instructions",
  "apiCall.office.readEnterprise": "Read the Enterprise Contract",
  "apiCall.office.setEnterprise": "Turn the Enterprise Contract on or off",
  "apiCall.office.setEnterpriseSecret": "Set the enterprise secret",
  "apiCall.office.checkEnterprise": "Check enterprise seats",
  "apiCall.office.lockdown": "Lock the office",
  "apiCall.office.restart": "Restart the office",
  "apiCall.office.checkForRelease": "Check for a new release",
  "apiCall.office.startExport": "Start an office export",
  "apiCall.office.getMove": "Check the office move",
  "apiCall.office.cancelMove": "Cancel the office move",
  "apiCall.office.getMoveIn": "Check the move into this office",
  "apiCall.office.rerunMoveInPreflight": "Check the old office again",
  "apiCall.office.copyMoveInLive": "Copy the old office again while it runs",
  "apiCall.office.retryMoveIn": "Pull the old office again",
  "apiCall.office.cancelMoveIn": "Cancel the move into this office",
  "apiCall.office.exportStatus": "Check an office export",
  "apiCall.rooms.readInstructions": "Read room instructions",
  "apiCall.githubSync.get": "Read a room's GitHub link",
  "apiCall.githubSync.set": "Link a room to a GitHub repo",
  "apiCall.githubSync.delete": "Unlink a room from GitHub",
  "apiCall.rooms.saveInstructions": "Change room instructions",
  "apiCall.agents.saveInstructions": "Change agent instructions",
  "apiCall.users.read": "Read a member's profile",
  "apiCall.users.readOsUser": "Read a member's own OS user",
  "apiCall.users.readInstructions": "Read member instructions",
  "apiCall.users.readSessions": "Read member sessions",
  "apiCall.users.readSignInLinks": "Read member sign-in links",
  "apiCall.users.saveInstructions": "Change member instructions",
  "apiCall.users.readPinned": "Read member pinned list",
  "apiCall.users.readRecordingWords": "Read a member's recording mode words",
  "apiCall.users.savePinned": "Change member pinned list",
  "apiCall.cronjobs.readInstructions": "Read schedule instructions",
  "apiCall.cronjobs.saveInstructions": "Change schedule instructions",
  "apiCall.users.create": "Create a member",
  "apiCall.users.createNamed": "Create member {name}",
  "apiCall.users.rename": "Rename a member",
  "apiCall.users.renameNamed": "Rename member to {name}",
  "apiCall.env.readUser": "Read managed environment",
  "apiCall.env.saveUser": "Save managed environment",
  "apiCall.env.readOffice": "Read office environment",
  "apiCall.env.saveOffice": "Save office environment",
  "apiCall.env.namesUser": "List a member's variable names",
  "apiCall.env.setUser": "Set a variable",
  "apiCall.env.removeUser": "Remove a variable",
  "apiCall.copySetup.get": "List what an office copy still needs",
  "apiCall.copySetup.skip": "Skip an item of an office copy",
  "apiCall.env.namesOffice": "List office variable names",
  "apiCall.env.setOffice": "Set an office variable",
  "apiCall.env.removeOffice": "Remove an office variable",
  "apiCall.secrets.reissue": "New stand-in for a secret",
  "apiCall.secrets.test": "Test a secret",
  "apiCall.officeSecrets.reissue": "New stand-in for an office secret",
  "apiCall.officeSecrets.test": "Test an office secret",
  "apiCall.mcpServers.test": "Test an MCP server",
  "apiCall.officeMcpServers.test": "Test an office MCP server",
  "apiCall.secrets.list": "List my secrets",
  "apiCall.secrets.create": "Save a secret",
  "apiCall.secrets.rotate": "Replace a secret value",
  "apiCall.secrets.update": "Edit a secret",
  "apiCall.secrets.delete": "Delete a secret",
  "apiCall.officeSecrets.list": "List office secrets",
  "apiCall.officeSecrets.create": "Save an office secret",
  "apiCall.officeSecrets.rotate": "Replace an office secret value",
  "apiCall.officeSecrets.update": "Edit an office secret",
  "apiCall.officeSecrets.delete": "Delete an office secret",
  "apiCall.mcpServers.list": "List my MCP servers",
  "apiCall.mcpServers.create": "Add an MCP server",
  "apiCall.mcpServers.update": "Edit an MCP server",
  "apiCall.mcpServers.delete": "Delete an MCP server",
  "apiCall.officeMcpServers.list": "List office MCP servers",
  "apiCall.officeMcpServers.create": "Add an office MCP server",
  "apiCall.officeMcpServers.update": "Edit an office MCP server",
  "apiCall.officeMcpServers.delete": "Delete an office MCP server",
  "apiCall.inbox.messageTokenInbox": "Sent message to external token",
  "apiCall.inbox.drain": "Drain API token inbox",
  "apiCall.memory.read": "Read memory",
  "apiCall.connections.agentList": "Read connection notes",
  "apiCall.memory.append": "Append memory",
  "apiCall.memory.replace": "Replace memory",
  "apiCall.memory.readAgent": "Read memories for this agent",
  "apiCall.memory.readRoom": "Read room memories",
  "apiCall.memory.readOffice": "Read office memories",
  "apiCall.memory.readMember": "Read member memories",
  "apiCall.memory.readAny": "Read memories",
  "apiCall.memory.saveAgent": "Save a memory for this agent",
  "apiCall.memory.saveRoom": "Save a room memory",
  "apiCall.memory.saveOffice": "Save an office memory",
  "apiCall.memory.saveMember": "Save a member memory",
  "apiCall.memory.save": "Save a memory",
  "apiCall.memory.rewriteAgent": "Rewrite memories for this agent",
  "apiCall.memory.rewriteRoom": "Rewrite room memories",
  "apiCall.memory.rewriteOffice": "Rewrite office memories",
  "apiCall.memory.rewriteMember": "Rewrite member memories",
  "apiCall.memory.rewriteAny": "Rewrite memories",
  "apiCall.floors.list": "List lobby floors",
  "apiCall.floors.add": "Add a lobby floor",
  "apiCall.floors.remove": "Remove a lobby floor",
  "apiCall.rooms.create": "Create a room",
  "apiCall.rooms.createNamed": "Create room {name}",
  "apiCall.rooms.rename": "Rename room to {name}",
  "apiCall.rooms.setPet": "Set a room's pet",
  "apiCall.rooms.setSkin": "Set a room's look",
  "apiCall.rooms.update": "Update a room",
  "apiCall.rooms.close": "Close a room",
  "apiCall.rooms.updateSettings": "Update room settings",
  "apiCall.rooms.swapDesks": "Swap desks in a room",
  "apiCall.rooms.readSettings": "Read the room settings",
  "apiCall.rooms.readOwnView": "Read the manager's room visibility and alerts",
  "apiCall.cronjobs.list": "List schedules",
  "apiCall.cronjobs.create": "Create a schedule",
  "apiCall.cronjobs.read": "Read a schedule",
  "apiCall.cronjobs.systemPrompt": "Read a schedule prompt",
  "apiCall.cronjobs.update": "Update a schedule",
  "apiCall.cronjobs.delete": "Delete a schedule",
  "apiCall.cronjobs.listRuns": "List schedule runs",
  "apiCall.cronjobs.triggerRun": "Trigger a schedule run",
  "apiCall.cronjobs.readRun": "Read a schedule run",
  "apiCall.cronjobs.messageRun": "Send a message to a schedule run",
  "apiCall.cronjobs.editRunMessage": "Edit a message to a schedule run",
  "apiCall.cronjobs.listRecentRuns": "List recent schedule runs",
  "apiCall.apps.list": "List apps",
  "apiCall.apps.register": "Register app",
  "apiCall.apps.read": "Read app",
  "apiCall.apps.setThumbnail": "Upload app thumbnail",
  "apiCall.apps.getThumbnail": "Read app thumbnail",
  "apiCall.apps.update": "Update app",
  "apiCall.apps.delete": "Delete app",
  "apiCall.apps.logs": "Read app logs",
  "apiCall.apps.start": "Start app",
  "apiCall.apps.stop": "Stop app",
  "apiCall.apps.restart": "Restart app",
  "apiCall.apps.reload": "Reload app",
  "apiCall.apps.archive": "Archive app",
  "apiCall.apps.unarchive": "Unarchive app",
  "apiCall.apps.publish": "Make app public",
  "apiCall.apps.unpublish": "Make app private",
  "apiCall.webhooks.list": "List webhooks",
  "apiCall.webhooks.create": "Create webhook",
  "apiCall.messaging.reply": "Reply in a messaging app",
  "apiCall.messaging.edit": "Edit a messaging app message",
  "apiCall.messaging.delete": "Delete a messaging app message",
  "apiCall.messaging.passOn": "Pass an email on",
  "apiCall.messaging.read": "Read a messaging app chat",
  "apiCall.messaging.routes": "List messaging app routes",
  "apiCall.messaging.log": "Read the messaging app log",
  "apiCall.messaging.discordList": "List Discord bots",
  "apiCall.messaging.discordDisconnect": "Disconnect Discord bot",
  "apiCall.messaging.discordGuilds": "List Discord servers",
  "apiCall.messaging.discordRoutesList": "List Discord routes",
  "apiCall.messaging.discordRoutesCreate": "Add Discord route",
  "apiCall.messaging.discordRoutesUpdate": "Change Discord route",
  "apiCall.messaging.discordRoutesDelete": "Remove Discord route",
  "apiCall.messaging.telegramStatus": "Read Telegram bot",
  "apiCall.messaging.telegramDisconnect": "Disconnect Telegram bot",
  "apiCall.messaging.telegramChats": "List Telegram chats",
  "apiCall.messaging.telegramRoutesList": "List Telegram routes",
  "apiCall.messaging.telegramRoutesCreate": "Add Telegram route",
  "apiCall.messaging.telegramRoutesUpdate": "Change Telegram route",
  "apiCall.messaging.telegramRoutesDelete": "Remove Telegram route",
  "apiCall.messaging.gmailStatus": "Read Gmail status",
  "apiCall.messaging.gmailDisconnect": "Disconnect Gmail",
  "apiCall.messaging.gmailLabels": "List Gmail labels",
  "apiCall.messaging.gmailRoutesList": "List Gmail routes",
  "apiCall.messaging.gmailRoutesCreate": "Add Gmail route",
  "apiCall.messaging.gmailRoutesUpdate": "Change Gmail route",
  "apiCall.messaging.gmailRoutesDelete": "Remove Gmail route",
  "apiCall.webhooks.read": "Read webhook",
  "apiCall.webhooks.update": "Update webhook",
  "apiCall.webhooks.delete": "Delete webhook",
  "apiCall.webhooks.deliveries": "Read webhook deliveries",
  "apiCall.webhooks.dryRun": "Test webhook rules",
  "apiCall.webhooks.rotateSecret": "Make a new secret for a webhook",
  "apiCall.skillUsage.read": "Read skill-use counts",
  "apiCall.version.check": "Check Isomux version",
  "apiCall.storage.usage": "Check office disk usage",
  "apiCall.storage.prune": "Prune stored history",
  "apiCall.storage.compress": "Compress old conversations",
  "apiCall.storage.retention": "Read the automatic cleanup settings",
  "apiCall.storage.setRetention": "Change the automatic cleanup settings",
  "apiCall.backup.settings": "Change backup settings",
  "apiCall.usage.tokens": "Check office token usage",
  "apiCall.body.jq": "body built with jq",
  "apiCall.body.jqReads": "body built with jq (reads {files})",
  "apiCall.body.heredoc": "body from heredoc",
  "apiCall.body.output": "output saved to {file}",
  "apiCall.body.outputAppended": "output appended to {file}",
  "apiCall.body.more": "+{count} more",
  "common.copiedNotice": "Copied!",
  "common.copyFailed": "Could not copy",
  "common.tasks": "Tasks",
  "common.avatar": "Avatar",
  "common.agent": "Agent",
  "common.dismiss": "Dismiss",
  "common.you": "You",
  "common.send": "Send",
  "common.modified": "modified",
  "common.terminal": "Terminal",
  "common.days.other": "{count} days",
  "common.days.one": "{count} day",
  "common.sender.agent": "{name} · agent",
  "common.sender.agentInRoom": '{name} · agent · Room "{room}"',
  "common.sender.app": "{name} · app",
  "common.sender.cronjob": "{name} · schedule",
  "common.sender.webhook": "{name} · webhook",
  "common.sender.messaging": "{name} · {app}",
  "cards.userMessage.expand": "Expand message",
  "cards.userMessage.collapse": "Collapse message",
  "cards.userMessage.editAndBranch": "Edit & branch",
  "cards.failedEdit.restore": "Restore text",
  "cards.thinking.label": "Thinking...",
  "cards.carriedReply.label": "From the previous session",
  "cards.toolCall.input": "Input",
  "cards.toolCall.output": "Output",
  "cards.toolCall.denied": "Denied",
  "cards.toolCall.groupCount": "{count} tool calls",
  "cards.toolCall.hiddenMessages.one": "{count} agent message",
  "cards.toolCall.hiddenMessages.other": "{count} agent messages",
  "cards.toolCall.hiddenSteps.one": "{count} step",
  "cards.toolCall.hiddenSteps.other": "{count} steps",
  "cards.toolCall.hiddenQuiet": "nothing new for you",
  "cards.toolCall.hiddenQuietOnly": "Nothing new for you",
  "cards.toolResult.showMore": "Show more",
  "cards.toolResult.showLess": "Show less",
  "cards.reviewFindings.none": "No findings.",
  "cards.fileView.fullSize": "Full size",
  "cards.fileView.download": "Download {file}",
  "cards.editRequest.open": "Open in editor",
  "cards.editRequest.openHint": "Open {path} in the editor side panel",
  "cards.computerPrompt.title": "Allow an app on {computer}",
  "cards.computerPrompt.wants": "{agent} wants to use {app}.",
  "cards.computerPrompt.reach":
    "The agent can read this app's windows, and click and type in them.",
  "cards.computerPrompt.whole":
    "With this app, the agent can also use every other app and file on this computer.",
  "cards.computerPrompt.session": "Allow until restart",
  "cards.computerPrompt.always": "Always allow",
  "cards.computerPrompt.deny": "Deny",
  "cards.computerPrompt.sent": "Sent. Waiting for the computer…",
  "cards.computerPrompt.offline":
    "The computer is not connected. Answer on the computer.",
  "cards.computerPrompt.failed": "Could not send the answer.",
  "cards.sudoRequest.title": "Runs as root",
  "cards.sudoRequest.byAgent": "From {agent}",
  "cards.sudoRequest.byAgentOf": "From {agent}, {manager}'s agent",
  "cards.sudoRequest.cwd": "In",
  "cards.sudoRequest.password": "Password for sudo",
  "cards.sudoRequest.hint":
    "The password goes only to sudo: it is not saved, and the agent never sees it. The agent gets the exit code and the output.",
  "cards.sudoRequest.run": "Run",
  "cards.sudoRequest.running": "Running…",
  "cards.sudoRequest.runFailed": "Could not run the command.",
  "cards.sudoRequest.notStarted":
    "sudo did not run the command. Attempts left: {attempts}. sudo said: {reason}",
  "cards.sudoRequest.invalidPassword": "Type the password on one line.",
  "cards.sudoRequest.runInProgress":
    "A sudo command of this agent is running. Try again when it ends.",
  "cards.secretRequest.title": "Secret request: {name}",
  "cards.secretRequest.personal":
    "Saved in the secrets of this agent's manager.",
  "cards.secretRequest.office": "Office secret: an office owner saves it.",
  "cards.secretRequest.hint":
    "The value stays out of the chat. The agent gets a stand-in.",
  "cards.secretRequest.save": "Save",
  "cards.secretRequest.variableTitle": "Variable request: {name}",
  "cards.secretRequest.variablePersonal":
    "Saved in the variables of this agent's manager.",
  "cards.secretRequest.variableOffice":
    "Office variable: an office owner saves it.",
  "cards.secretRequest.variableHint":
    "The value stays out of the chat. Agents get the variable at their next start.",
  "cards.secretRequest.discordBotTitle": "Discord bot request",
  "cards.secretRequest.telegramBotTitle": "Telegram bot request",
  "cards.secretRequest.discordBotAppSteps":
    "The agent made the bot. On its <link>Bot page</link>, click Reset Token, then Copy, and paste the token here.",
  "cards.secretRequest.discordBotHint":
    "The token stays out of the chat. The agent gets the bot, not the token.",
  "cards.secretRequest.mcpServerTitle": "MCP server request: {name}",
  "cards.secretRequest.mcpServerPersonal":
    "Added to the MCP servers of this agent's manager.",
  "cards.secretRequest.mcpServerOffice":
    "Office MCP server: an office owner adds it.",
  "cards.secretRequest.mcpServerSecretHint":
    "Isomux sends this secret to the server to sign in.",
  "cards.secretRequest.mcpServerHint":
    "Agents get the server at their next start.",
  "cards.secretRequest.unsupportedTitle": "Request: {name}",
  "cards.secretRequest.unsupported":
    "This version of Isomux cannot save this request.",
  "cards.secretRequest.decline": "Decline",
  "cards.secretRequest.saved":
    "Saved. The agent gets a stand-in at its next start.",
  "cards.secretRequest.declined": "Declined.",
  "cards.secretRequest.declineFailed": "Could not decline the request.",
  "cards.secretRequest.closed":
    "This request is closed. The agent can ask again.",
  "cards.secretRequest.appForMember":
    "For the app {app}, saved in the secrets of {member}, this agent's manager, who can see it.",
  "cards.secretRequest.forMember":
    "Saved in the secrets of {member}, this agent's manager, who can see it.",
  "cards.secretRequest.variableForMember":
    "Saved in the variables of {member}, this agent's manager, who can see it.",
  "cards.secretRequest.copyFrom": "Copy one of yours",
  "cards.secretRequest.copyNone": "No, type a value",
  "cards.secretRequest.copyHint":
    "A copy of your {name} is saved. You keep yours.",
  "cards.secretRequest.copyHosts": "It goes only to {hosts}.",
  "cards.secretRequest.copyGone":
    "You no longer have that saved value. Pick another, or type a value.",
  "cards.secretRequest.forbidden": "This request is for another member.",
  "cards.secretRequest.app": "For the app {app}, saved in its owner's secrets.",
  "cards.secretRequest.appOffice":
    "For the app {app}, saved as an office secret.",
  "cards.secretRequest.appHint":
    "The value stays out of the chat. A running app restarts to read it.",
  "cards.secretRequest.appGone":
    "The app was removed or replaced since the agent asked. Decline the request.",
  "cards.secretRequest.passOnTitle": "Pass {name} on to {member}?",
  "cards.secretRequest.passOnHint":
    "{member} gets a copy of the value for {app}, and can then use it for other hosts and apps. You keep yours.",
  "cards.secretRequest.passOn": "Pass on",
  "cards.secretRequest.passOnGone": "This secret was removed.",
  "cards.toolCall.runDenied": "Run command",
  "cards.toolCall.runDeniedHint":
    "Run the refused command in the agent's folder",
  "cards.toolCall.runDeniedConfirm":
    "Run this refused command in the agent's folder? The agent gets its output.",
  "cards.terminalCommand.copy": "Copy to terminal",
  "cards.tool.noOutput": "(no output)",
  "cards.tool.morePaths": "{path} +{count} more",
  "cards.terminalCommand.copyHint":
    "Open the terminal panel and type this command at the prompt (not auto-executed)",
  "cards.terminalCommand.run": "Run",
  "cards.terminalCommand.running": "Running…",
  "cards.terminalCommand.runHint":
    "Run the command now in the agent's folder. For a command that asks for input, use Copy to terminal.",
  "cards.terminalCommand.exited": "Exit code {code} · {duration}",
  "cards.terminalCommand.timedOut": "Stopped after 10 minutes",
  "cards.terminalCommand.killed": "Ended by {signal}",
  "cards.terminalCommand.lost":
    "Result unknown: Isomux restarted during the run",
  "cards.terminalCommand.runChanged": "The agent changed this command.",
  "cards.terminalCommand.runInProgress":
    "Another command of this ask is running.",
  "cards.terminalCommand.runLimited":
    "Run is off for agents below Standard access.",
  "cards.terminalCommand.runForbidden": "You cannot use this agent's terminal.",
  "cards.terminalCommand.runHidden":
    "This command has characters that do not show, so it has no Run.",
  "cards.terminalCommand.runFailed": "Could not run the command.",
  "cards.markdown.mermaidError": "Mermaid error",
  "cards.diff.status.added": "added",
  "cards.diff.status.deleted": "deleted",
  "cards.diff.status.renamed": "renamed",
  "cards.diff.status.copied": "copied",
  "cards.diff.status.untracked": "untracked",
  "cards.diff.status.binary": "binary",
  "cards.diff.reasonTruncated":
    "The total patch was over 2 MB so the diff content was not shipped to the browser. Re-run /isomux-diff after narrowing the working tree, or open this file in your editor.",
  "cards.diff.reasonBinary": "Binary file - no textual diff to render.",
  "cards.diff.reasonUntracked":
    "Untracked file too large to synthesize a patch (>1 MB). Open in your editor, or `git add` it and re-run.",
  "cards.diff.reasonNoPatch": "No patch content for this file.",
  "cards.diff.closeHint": "Close (Esc)",
  "cards.diff.openTruncated": "Open (patch not shipped)",
  "cards.diff.openBinary": "Open (binary)",
  "cards.diff.openUntracked": "Open (untracked, too large)",
  "cards.diff.openLines": "Open ({lines} lines)",
  "cards.diff.unified": "Unified",
  "cards.diff.split": "Split",
  "cards.diff.collapseAll": "Collapse all",
  "cards.diff.expandAll": "Expand all",
  "cards.diff.summaryOnly": "· patch > 2 MB · summary only",
  "cards.diff.headerLine": "+{additions} -{deletions} across {files}",
  "cards.diff.fileCount.one": "{count} file",
  "cards.diff.fileCount.other": "{count} files",
  "contextBattery.detail":
    "Context: {tokens} / {maxTokens} tokens used ({remaining}% left).",
  "contextBattery.nudge":
    "Consider asking the agent to wrap up, or /clear for a fresh session.",
  "contextBattery.unknown":
    "Context usage not measured yet. It updates when the agent finishes a turn.",
  "contextBattery.ariaKnown":
    "Context battery {remaining}% remaining. Tap for details.",
  "contextBattery.ariaUnknown":
    "Context usage not measured yet. Tap for details.",
  "logView.state.thinking": "Thinking",
  "logView.state.working": "Working",
  "logView.background.count.one": "{count} in background",
  "logView.background.count.other": "{count} in background",
  "logView.background.agent": "Agent: {label}",
  "logView.background.command": "Command: {label}",
  "logView.background.workflow": "Workflow: {label}",
  "logView.pendingPrompt.permission": "Waiting for permission",
  "logView.pendingPrompt.resume": "Waiting for a session pick",
  "logView.pendingPrompt.model": "Waiting for a model pick",
  "logView.pendingPrompt.effort": "Waiting for an effort pick",
  "logView.pendingPrompt.cronjob": "Waiting for a schedule pick",
  "logView.abort": "Abort",
  "logView.abortTitle": "Abort (Ctrl+C)",
  "logView.restartingSession": "Restarting session...",
  "logView.queue.flushNow": "Send now",
  "logView.queue.flushHint":
    "Send queued messages now - interrupts the current turn (Ctrl+Enter)",
  "logView.queue.cancel": "Cancel this queued message",
  "logView.interaction.current": "Current",
  "logView.interaction.failed": "Could not apply that choice.",
  "logView.rest.loadOlder": "Load older",
  "logView.rest.loadingOlder": "Loading older…",
  "logView.rest.copyWaits": "Loading the whole chat…",
  "logView.nav.copyTitle": "Copy the chat",
  "logView.nav.copyMessages": "Messages only",
  "logView.nav.copyMyMessages": "My messages only",
  "logView.nav.copyEverything": "Everything",
  "logView.nav.copyLastExchange": "Last exchange",
  "logView.nav.copyMarkdown": "Markdown",
  "logView.nav.copyPlainText": "Plain text",
  "logView.nav.copyHtml": "HTML file (download)",
  "logView.nav.avatarTitle": "Click the avatar for agent settings",
  "logView.nav.editor": "Editor",
  "logView.nav.editorTitle": "Open file editor (Ctrl+E)",
  "logView.nav.terminalTitle": "Open terminal (Ctrl+`)",
  "logView.nav.endConversation": "End",
  "logView.nav.endConversationTitle":
    "End conversation. You can resume it later with /resume.",
  "logView.backToTitle": "Back to {target} (Esc)",
  "logView.backRoomStrip": "In the back room of {room}.",
  "logView.backRoomGoFront": "Go to the front",
  "logView.noTopic": "No topic",
  "logView.noTopicUsageLimit": "No topic: usage limit reached",
  "logView.noTopicFailed": "No topic: generation failed",
  "logView.editTopic": "Click to edit topic",
  "logView.regenerateTopic": "Regenerate topic from conversation",
  "logView.lastMessageFrom": "↑ {name}:",
  "logView.emptyStart": "Send a message to start a conversation or",
  "logView.emptyResume": "resume a past one",
  "logView.noChats":
    "Your access does not include chats. An office owner can change it.",
  "logView.outbox.sending": "Sending",
  "logView.outbox.notSent": "Not sent",
  "logView.outbox.resend": "Resend",
  "logView.outbox.interrupted":
    "The page reloaded before the server confirmed it.",
  "logView.outbox.saveFailed":
    "Not sent: this browser could not save a copy first. Your message is still in the box.",
  "logView.sendFailedBanner":
    "Couldn't send - reconnecting. Your message is still in the box; try again once the banner clears.",
  "logView.editFailedBanner":
    "Couldn't send the edit: {error}. Your text is back in the message box.",
  "logView.attachTooLarge": "File too large (max 200MB)",
  "logView.attachNotReceived": "File not received from the phone",
  "logView.attachUploading": "uploading…",
  "logView.attachFiles": "Attach files",
  "logView.scrollToBottom": "Scroll to bottom",
  "logView.lastConversation": "Last conversation: {title} ›",
  "logView.previousConversation": "From the previous conversation: {title} ›",
  "logView.sessionReadBanner": "{title} · {when}",
  "logView.sessionReadComposer": "This conversation is in read-only mode.",
  "logView.sessionReadBack": "Back to the current conversation",
  "logView.sessionReadFailed": "Could not load this conversation.",
  "logView.composer.type": "Type a message or / for commands...",
  "logView.composer.typePhone": "Message",
  "logView.composer.typeShort": "Type a message...",
  "logView.composer.queueShort": "Type to queue...",
  "logView.composer.queueLong":
    "Type to queue - sends when current turn ends · {modifier}Enter to send now",
  "logView.composer.readOnly": "You can read this chat, but not write in it.",
  "logView.composer.outside":
    "This agent has access that you don't. You can write to it after it asks you something.",
  "logView.composer.readOnlyShort": "Read only",
  "logView.composer.editing": "Editing message above...",
  "logView.composer.queue": "Queue message",
  "logView.cite.label": "Cite",
  "logView.cite.hint": "Cite selected text in input",
  "logView.skills.title": "Skills & commands",
  "logView.skills.buttonLabel": "Skill",
  "logView.uploadFailed": "Upload failed ({status})",
  "logView.skills.filter": "Filter skills & commands...",
  "logView.skills.noMatch": "No matching skills or commands",
  "logView.skills.group.mostUsed": "Most used",
  "logView.skills.group.commands": "Commands",
  "logView.skills.group.bundled": "Bundled",
  "logView.skills.group.project": "Project",
  "logView.skills.group.plugin": "Plugin",
  "logView.voice.talkHint": "Click to talk (Ctrl+Space to hold)",
  "logView.voice.blocked":
    "Voice input is blocked. Check this site's microphone permission in your browser.",
  "logView.voice.refused":
    "The microphone was not allowed. Press the mic to ask again, or allow it in your browser's settings for this site.",
  "logView.voice.refusedInApp":
    "The microphone was not allowed. Press the mic to ask again, or allow it for Isomux in your phone's settings.",
  "logView.voice.blockedInTab":
    "Voice input is blocked. Select the icon left of the address and allow the microphone.",
  "logView.voice.noMicrophone": "No microphone was found.",
  "logView.voice.network": "Voice input could not reach the speech service.",
  "logView.voice.phoneRecognizer":
    "Speech recognition is not available. Check in your phone's settings that Isomux may use it.",
  "logView.voice.language":
    "The built-in mic does not know your language. Pick Google or OpenAI.",
  "logView.voice.noWords":
    "The built-in mic heard no words. Try again, or pick Google or OpenAI.",
  "logView.voice.waiting":
    "Waiting for the built-in mic to start. Check for a question or a download from your browser or phone.",
  "logView.voice.needsDownload":
    "The built-in mic needs a download from your browser. Press the mic to try again, or pick Google or OpenAI.",
  "logView.voice.failed": "Voice input failed.",
  "logView.voice.speak": "Speak",
  "logView.voice.stop": "Stop",
  "logView.voice.noVoice": "No {language} voice is installed on this device",
  "logView.voice.language.en": "English",
  "logView.voice.language.es": "Spanish",
  "logView.voice.language.ca": "Catalan",
  "logView.voice.language.zh": "Simplified Chinese",
  "logView.voice.httpsTitle": "Voice input requires HTTPS",
  "logView.voice.httpsStep1":
    "Enable HTTPS in your <console>Tailscale admin console</console> (DNS page), then run these on the host (use the built-in terminal):",
  "logView.voice.httpsStep2":
    "Visit the HTTPS URL Tailscale prints (e.g. <url>{example}</url>).",
  "voice.openVariables": "Open Variables",
  "voice.keyRejected": "{engine} refused the key.",
  "voice.quotaReached":
    "This {engine} key has reached its limit or has no credit left.",
  "voice.retry": "Retry",
  "voice.useBrowser": "Use built-in voices",
  "voice.keyMissing.askOwner":
    "Ask an office owner to add {name} to use {engine}.",
  "voice.mic.keyMissing": "Add {name} to use the {engine} mic.",
  "voice.mic.tooLarge": "The recording is over 25 MB.",
  "voice.mic.rejected": "{engine} could not transcribe the recording.",
  "voice.mic.failed": "Transcription failed.",
  "voice.mic.limitReached": "Recording stopped at {minutes} minutes.",
  "voice.mic.kept": "The recording is kept on this page.",
  "voice.mic.transcribing": "Transcribing",
  "voice.mic.setUp": "Set up voice input",
  "voice.mic.talk": "Click to talk",
  "voice.mic.recording": "Recording",
  "voice.speak.keyMissing": "Add {name} to read aloud with {engine}.",
  "voice.speak.rejected": "{engine} could not read this reply.",
  "voice.speak.failed": "Read aloud failed.",
  "call.start": "Call {name}",
  "call.setUp": "Set up voice calls",
  "call.hangUp": "Hang up",
  "call.withAgent": "Call with {agent}",
  "call.mute": "Mute mic",
  "call.unmute": "Unmute mic",
  "call.stopWork": "Stop work",
  "call.state.connecting": "Connecting, don't talk yet",
  "call.state.reconnecting": "Reconnecting, don't talk yet",
  "call.state.listening": "Talk now",
  "call.state.muted": "Mic muted",
  "call.state.working": "Working",
  "call.state.speaking": "Speaking",
  "call.state.prompt": "Answer on the screen",
  "call.state.noWords": "Google hears no words",
  "call.state.noMic": "Mic not working",
  "call.stopped": "The call stopped while Isomux was off the screen.",
  "call.ended.silence": "The call ended after {minutes} minutes of silence.",
  "call.ended.connection": "The call lost its connection.",
  "call.ended.failed": "The call did not start.",
  "call.ended.keyMissing": "Add {name} to call agents.",
  "call.say.failed": "Something went wrong. It is on the screen.",
  "call.say.onScreen": "The answer is on the screen.",
  "call.say.prompt": "I need your OK on the screen.",
  "call.say.notSent":
    "Your last words did not arrive. They are in the message box.",
  "call.say.rest": "The rest is in the chat.",
  "call.voice.browser": "Google's voice is unavailable",
  "call.voice.none": "No sound: read the chat",
  "call.mark": "Said on a call",
  "panels.resizer.label": "Resize side panel",
  "panels.terminal.ready": "Ready",
  "panels.terminal.busy": "Busy: {process}",
  "panels.terminal.interrupt": "Interrupt",
  "panels.terminal.interruptHint": "Interrupt the foreground command",
  "panels.terminal.restart": "Restart",
  "panels.terminal.recorded":
    "This terminal is recorded. Office owners can replay it.",
  "panels.terminal.envStale":
    "Secrets or variables changed. Restart this terminal to use them.",
  "panels.terminal.restartHint": "Restart the terminal",
  "panels.terminal.close": "Close terminal",
  "panels.terminal.sendToChat": "Send to chat",
  "panels.terminal.sendToChatHint":
    "Insert the selected text into the chat input as a code block",
  "panels.terminal.shellExited": "Shell exited ({code})",
  "panels.terminal.unavailable": "Terminal unavailable",
  "panels.terminal.busyIssue": "Not sent: {process} is using the terminal",
  "panels.terminal.paste": "Paste",
  "panels.terminal.pastePrompt": "Paste:",
  "panels.editor.close": "Close editor",
  "panels.editor.closeTab": "Close tab",
  "panels.editor.selectFile": "Select file",
  "panels.editor.saveHint": "Ctrl+S to save",
  "panels.editor.saved": "saved",
  "panels.editor.recentlyOpened": "Recently opened",
  "panels.editor.preview": "Preview",
  "panels.editor.staleBanner":
    "File changed on disk since you opened it. Reloading will discard your edits.",
  "panels.editor.externalBanner":
    "File changed externally - your edits will be lost if you reload.",
  "panels.editor.deletedBanner":
    "File was deleted on disk. Saving will recreate it from this buffer.",
  "panels.editor.overwrite": "Overwrite",
  "panels.editor.reload": "Reload",
  "panels.editor.saveToRecreate": "Save to recreate",
  "panels.editor.saveFailed": "Save failed: {reason}",
  "panels.editor.saveError": "save failed",
  "panels.editor.openError": "{path}: {reason}",
  "panels.editor.openFailed": "failed to open",
  "subscription.plan": "Plan: {plan}",
  "subscription.caveat": "This is account-wide, not per agent.",
  "subscription.signIn.individual": "Runs on its member's individual sign-in.",
  "subscription.signIn.office": "Runs on the office sign-in.",
  "subscription.apiKey.individual": "Runs on its member's API key.",
  "subscription.apiKey.office": "Runs on the office API key.",
  "subscription.unknown":
    "Plan usage not reported yet. It updates when the agent finishes a turn - sessions without plan limits (API key, Bedrock, Vertex) never report one.",
  "subscription.elapsedHint": "{tick} marks how much of the period has passed.",
  "subscription.readingAge": "Reading taken {age} ago.",
  "subscription.ariaWindows": "Plan allowance - {windows}. Tap for details.",
  "subscription.ariaUnknown": "Plan usage not reported yet. Tap for details.",
  "subscription.window.used": "{label}: {percent}% used",
  "subscription.window.usedResets": "{label}: {percent}% used - resets {at}",
  "subscription.window.usedResetsIn":
    "{label}: {percent}% used - resets {at} (in {duration})",
  "subscription.duration.hours.one": "{count} hour",
  "subscription.duration.hours.other": "{count} hours",
  "subscription.duration.minutes": "{count} min",
  "subscription.duration.daysHours": "{days} {hours}",
  "subscription.duration.hoursMinutes": "{hours} {minutes}",
  "logView.editAgent": "Agent settings",
  "logView.pickModel": "Pick a model",
  "logView.signIn.otherOptions": "Other sign-in options",
  "logView.freeLimit.lead":
    "Switch this agent to an engine you're signed in to.",
  "logView.freeLimit.switchTo": "Switch to {provider}",
  "logView.freeLimit.switching": "Switching…",
  "logView.freeLimit.switchFailed": "Could not switch to {provider}.",
  "logView.freeLimit.switchHint":
    "Switching starts a new conversation, and the agent hands its work over to it.",
  "logView.goneModelTitle":
    "OpenCode no longer lists model {model}. Pick another model.",
  "panels.editor.noFileOpen": "No file open",
  "panels.editor.emptyHint":
    "No file open. Use <code>{command}</code> or have the agent send one.",
  "logView.queue.count": "{count} queued",
  "logView.queue.chip": "queued · {label}",
  "logView.queue.attachments.one": "{count} attachment",
  "logView.queue.attachments.other": "{count} attachments",
  "logView.backendTitle": "Backend: {backend}",
  "cards.markdown.rendering": "Rendering diagram…",
  "cards.subagent.pill": "subagent",
  "cards.subagent.pillTyped": "subagent · {type}",
  "cards.subagent.title": "Subagent",
  "cards.subagent.titleTyped": "Subagent ({type})",
  "cards.subagent.titleDescribed": "Subagent: {description}",
  "cards.subagent.titleTypedDescribed": "Subagent ({type}): {description}",
  "cards.subagent.pillBackground": "background · {description}",
  "cards.subagent.pillBackgroundTyped": "background · {type}",
  "cards.subagent.pillBackgroundPlain": "background subagent",
  "cards.subagent.pillDescribed": "subagent · {description}",
  "cards.subagent.titleBackground": "Background subagent",
  "cards.subagent.titleBackgroundTyped": "Background subagent ({type})",
  "cards.subagent.titleBackgroundDescribed":
    "Background subagent: {description}",
  "cards.subagent.titleBackgroundTypedDescribed":
    "Background subagent ({type}): {description}",
  "cards.subagent.jumpHint": "Click to show the card that started it.",
  "office.newRoom.door": "New room",
  "office.overview.label": "Office overview",
  "office.newRoom.title": "Create a new, empty room?",
  "office.newRoom.confirm": "Create room",
  "office.newRoom.failed": "Could not create the room. Try again.",
  "office.tabs.scrollLeft": "Scroll rooms left",
  "office.tabs.scrollRight": "Scroll rooms right",
  "office.tabs.roomSettings": "Double-click for room settings",
  "office.tabs.closeEmptyRoom": "Close empty room",
  "office.tabs.newRoom": "Create new room",
  "office.tabs.tuckedRooms": "Tucked rooms",
  "office.tabs.tuck": "Tuck",
  "office.zoom.in": "Zoom in",
  "office.zoom.inShortcut": "Zoom in (+)",
  "office.zoom.out": "Zoom out",
  "office.zoom.outShortcut": "Zoom out (-)",
  "office.zoom.reset": "Reset view (0)",
  "office.zoom.resetAria": "Reset view",
  "office.openWebsite": "Open isomux.com",
  "office.skin.office": "Office",
  "office.skin.hospital": "Hospital",
  "office.skin.den": "Den",
  "office.skin.kitchen": "Kitchen",
  "office.skin.living": "Living room",
  "office.decor.preset": "Preset",
  "office.decor.walls": "Room color",
  "office.decor.walls.office": "Theme",
  "office.decor.walls.clinic": "Sage",
  "office.decor.walls.teal": "Teal",
  "office.decor.walls.sky": "Sky",
  "office.decor.walls.lilac": "Lilac",
  "office.decor.walls.rose": "Rose",
  "office.decor.walls.clay": "Clay",
  "office.decor.curtains": "Window curtains",
  "office.decor.curtains.tied": "Curtains",
  "office.decor.sill": "Window sill",
  "office.decor.sill.trailing": "Trailing plant",
  "office.decor.sill.blossom": "Blossom jar",
  "office.decor.wallArt": "Right wall",
  "office.decor.wallArt.neon": "Neon sign",
  "office.decor.wallArt.name": "Room name",
  "office.namePlate.title": "{name} - room settings",
  "office.decor.wallArt.landscape": "Landscape",
  "office.decor.wallArt.chart": "Medical chart",
  "office.decor.trim": "Wall trim",
  "office.decor.trim.rail": "Rail",
  "office.decor.cabinet": "Wall cabinet",
  "office.decor.cabinet.firstAid": "First aid",
  "office.decor.floorPlant": "Floor plant",
  "office.decor.floorPlant.plant": "Potted plant",
  "office.decor.ward": "Ward furniture",
  "office.decor.ward.beds": "Bed",
  "office.decor.none": "None",
  "office.decor.coat": "Coat",
  "office.pet.label": "Room pet",
  "office.pet.species.cat": "Cat",
  "office.pet.species.dog": "Dog",
  "office.pet.species.rabbit": "Rabbit",
  "office.pet.species.tortoise": "Tortoise",
  "office.pet.coat": "{species} {number}",
  "office.pet.coatAria": "{species} coat {number}",
  "office.desk.swapBadge": "SWAP",
  "office.status.working": "working",
  "office.status.error": "error",
  "office.backRoom.tooltip.one": "Back room · {count} agent",
  "office.backRoom.tooltip.other": "Back room · {count} agents",
  "office.backRoom.dropBadge": "Move to back room",
  "office.backRoom.fullBadge": "Back room is full",
  "office.backRoom.title": "Back room",
  "office.backRoom.backTo": "← {room}",
  "office.backRoom.backToTitle": "Back to {room} (Esc)",
  "office.backRoom.newAgent": "+ New agent",
  "office.backRoom.sign": "BACK ROOM",
  "office.backRoom.boardTitle": "TODAY",
  "office.backRoom.boardMore": "+{count} more",
  "office.status.errShort": "err",
  "office.pendingPrompt.permission": "permission",
  "office.pendingPrompt.resume": "session",
  "office.pendingPrompt.model": "model",
  "office.pendingPrompt.effort": "effort",
  "office.pendingPrompt.cronjob": "schedule",
  "office.pet.default": "Default",
  "contextMenu.editAgent": "Agent Settings...",
  "contextMenu.newConversation": "New Conversation",
  "contextMenu.newEngineConversation": "New {engine} Conversation",
  "contextMenu.resume": "Resume",
  "common.current": "(current)",
  // A date alone, worded in the reader's format: for a log line that
  // shows a date as a part of its own.
  "common.date": "{date}",
  // A value alone, worded in the reader's format: a size or a count in a
  // table cell of a log line.
  "common.value": "{value}",
  "contextMenu.branched": "(branched)",
  "contextMenu.killAgent": "Kill Agent",
  "contextMenu.moveToBackRoom": "Move to back room",
  "contextMenu.moveToBackRoomFull": "Move to back room (full)",
  "contextMenu.moveToFront": "Move to front",
  "contextMenu.moveToFrontFull": "Move to front (full)",
  "app.reconnecting": "Reconnecting…",
  "app.uiBuild.outOfDate": "This page is out of date",
  "app.uiBuild.ids": "This page {own} · server {server}",
  "app.companyNotice.signInAgain": "Your company sign-in ends on {time}.",
  "app.companyNotice.connectAgain":
    "Connect your new company account by {time} to keep access.",
  "app.companyNotice.takeNewValues":
    "Your company account needs the new sign-in values. Use them by {time} to keep access.",
  "app.companyNotice.recordsDamaged":
    "The office can't read its company sign-in files, so members can't sign in.",
  "app.companyNotice.again": "Sign in again",
  "app.companyNotice.settings": "Open settings",
  "themes.dark": "Dark",
  "themes.light": "Light",
  "themes.nord": "Nord",
  "themes.dracula": "Dracula",
  "themes.solarizedDark": "Solarized Dark",
  "themes.solarizedLight": "Solarized Light",
  "common.unknownSize": "unknown size",
  "common.edit": "Edit",
  "schedules.tab.runs": "Runs",
  "schedules.tab.cronjobs": "Schedules",
  "schedules.anyMoment": "in any moment",
  "schedules.createdByFor": "{creator} · for {user}",
  "schedules.running": "running…",
  "schedules.newButton": "+ New",
  "schedules.filterLabel": "Schedule:",
  "schedules.empty": 'No schedules yet. Click "+ New" to create one.',
  "schedules.runsEmpty": "No runs yet.",
  "schedules.enabledToggle": "Enabled (click to pause)",
  "schedules.pausedToggle": "Paused (click to enable)",
  "schedules.inFlight": "running",
  "schedules.runNow": "Run now",
  "schedules.run": "Run",
  "schedules.deleted": "(deleted)",
  "schedules.col.name": "NAME",
  "schedules.col.schedule": "SCHEDULE",
  "schedules.col.lastRun": "LAST RUN",
  "schedules.col.nextRun": "NEXT RUN",
  "schedules.col.runs": "RUNS",
  "schedules.col.by": "BY",
  "schedules.col.status": "S",
  "schedules.col.trigger": "T",
  "schedules.col.started": "STARTED",
  "schedules.col.preview": "PREVIEW",
  "schedules.col.duration": "DURATION",
  "schedules.prevPage": "← Prev",
  "schedules.nextPage": "Next →",
  "schedules.paused": "paused",
  "schedules.status.running": "Running",
  "schedules.status.completed": "Completed",
  "schedules.status.failed": "Failed",
  "schedules.status.timedOut": "Timed out",
  "schedules.status.skipped": "Skipped",
  "schedules.trigger.manual": "manual",
  "schedules.trigger.manualBy": "manual · {who}",
  "schedules.trigger.scheduled": "scheduled",
  "schedules.trigger.webhook": "webhook",
  "schedules.trigger.webhookBy": "webhook · {name}",
  "schedules.tab.webhooks": "Webhooks",
  "webhooks.newButton": "+ New webhook",
  "webhooks.empty":
    "No webhooks yet. A webhook lets a service such as GitHub message an agent or run a schedule.",
  "webhooks.loadFailed": "Could not load webhooks.",
  "webhooks.refresh": "Refresh",
  "webhooks.back": "Webhooks",
  "webhooks.notFound": "This webhook is gone.",
  "webhooks.enabled": "Enabled",
  "webhooks.noDeliveries": "no deliveries",
  "webhooks.col.name": "NAME",
  "webhooks.col.target": "TARGET",
  "webhooks.col.lastDelivery": "LAST DELIVERY",
  "webhooks.secretMissingShort": "Needs a new secret",
  "webhooks.rejectedShort": "Some deliveries were rejected",
  "webhooks.secretFailed": "Could not read the secret.",
  "webhooks.openDelivery": "Open the delivery",
  "webhooks.target.title": "Target",
  "webhooks.target.agent": "Agent: {name}",
  "webhooks.target.cronjob": "Schedule: {name}",
  "webhooks.target.unavailable": "{id} (unavailable)",
  "webhooks.target.noteLine": "Note: {note}",
  "webhooks.outcome.pending": "in flight",
  "webhooks.outcome.ping": "ping",
  "webhooks.outcome.badPayload": "bad payload",
  "webhooks.outcome.noMatch": "no match",
  "webhooks.outcome.dispatchLimited": "rate limited",
  "webhooks.outcome.targetUnavailable": "target unavailable",
  "webhooks.outcome.dispatched": "delivered",
  "webhooks.setup.github": "Set up in GitHub",
  "webhooks.setup.generic": "Set up the sender",
  "webhooks.setup.url": "Payload URL",
  "webhooks.setup.reach": "GitHub must reach this address from the internet.",
  "webhooks.setup.reachGeneric":
    "The sender must reach this address from the internet.",
  "webhooks.setup.noPublicAddress":
    "This office has no public address, so no outside service can reach it.",
  "webhooks.setup.contentType": "Content type",
  "webhooks.setup.signatureHeader": "Signature header",
  "webhooks.setup.secret": "Secret",
  "webhooks.setup.copyFailed": "Could not copy. Use Show.",
  "webhooks.setup.show": "Show",
  "webhooks.setup.hide": "Hide",
  "webhooks.setup.rotate": "Rotate secret",
  "webhooks.setup.rotateWarning": "The old secret stops working at once.",
  "webhooks.setup.rotateYes": "Rotate",
  "webhooks.setup.secretMissing":
    "Needs a new secret: backups do not keep secrets. Rotate it, and then paste the new secret into the sender.",
  "webhooks.setup.secretMembersOnly":
    "Only the owner of the webhook and office owners can see the secret.",
  "webhooks.setup.events": "Events",
  "webhooks.setup.eventsHint":
    'Choose "Let me select individual events" and select these:',
  "webhooks.setup.everything":
    'A rule takes every event. In GitHub, choose "Send me everything".',
  "webhooks.setup.unsigned":
    "The event name is not signed. A rule that starts real work should also match a payload field that only that event has.",
  "webhooks.rules.title": "Rules",
  "webhooks.rules.none": "No rules: no delivery reaches the target.",
  "webhooks.rules.ruleN": "Rule {n}",
  "webhooks.rules.event": "Event",
  "webhooks.rules.match": "Match (payload path = exact value)",
  "webhooks.rules.args": "Arguments (name = template)",
  "webhooks.counters.title": "Rejected before the signature check",
  "webhooks.counters.since": "Since {time}.",
  "webhooks.counters.none": "None since {time}.",
  "webhooks.counters.last": "last {time}",
  "webhooks.counter.disabled": "while paused",
  "webhooks.counter.method": "not a POST",
  "webhooks.counter.secretMissing": "no secret",
  "webhooks.counter.rateLimited": "rate limited",
  "webhooks.counter.bodyTooLarge": "body too large",
  "webhooks.counter.badSignature": "bad signature",
  "apiTokenAsk.refused.title":
    '{agent} refused a message from API token "{token}"',
  "apiTokenAsk.refused.writeFirst":
    "The message is lost: {agent} can do more than this token allows. Ask {agent} to write to this token first (ID {id}). Then the token can reply to it.",
  "apiTokenAsk.refused.newToken":
    "The message is lost: {agent} can do more than this token allows. Make a new token limited to {agent}'s room, with a Custom pack that has only Agents and messages at Read and write. Then ask {agent} to write to that token first. For that, {agent} needs Office access or higher.",
  "apiTokenAsk.refused.otherManager":
    "The message is lost: {agent} can do more than this token allows. You do not manage {agent}, so it cannot write to your token. Ask its manager for a token, or use an agent that you manage.",
  "mcpSignInAsk.title": "`{name}` needs a new sign-in",
  "mcpSignInAsk.titleSeveral": "{count} MCP servers need a new sign-in",
  "mcpSignInAsk.body.one": "Your agents have no tools from it until then.",
  "mcpSignInAsk.body.other": "Your agents have no tools from them until then.",
  "mcpSignInAsk.officeBody.one": "Agents have no tools from it until then.",
  "mcpSignInAsk.officeBody.other": "Agents have no tools from them until then.",
  "openCodeOutageAsk.gone.title.one":
    "OpenCode no longer lists a model you use",
  "openCodeOutageAsk.gone.title.other":
    "OpenCode no longer lists models you use",
  "openCodeOutageAsk.gone.body":
    "Pick another model in the settings of each agent and schedule below. Until then, they fail.",
  "openCodeOutageAsk.keyMissing.title": "OpenCode needs an API key",
  "openCodeOutageAsk.keyMissing.body":
    "The agents and schedules below fail until you add `OPENCODE_API_KEY` on the Integrations page (Variables tab). If you picked a free model, OpenCode removed it: pick another.",
  "openCodeOutageAsk.cannotPay.title":
    "Your OpenCode API key may have no balance or plan left",
  "openCodeOutageAsk.cannotPay.body":
    "Check it at opencode.ai, or pick another model for the agents and schedules below. Until then, they fail. If a model was free, OpenCode removed it.",
  "openCodeOutageAsk.cannotPayOffice.title":
    "The office's OpenCode API key may have no balance or plan left",
  "openCodeOutageAsk.cannotPayOffice.body":
    "An office owner can check it at opencode.ai. Or add your own `OPENCODE_API_KEY` on the Integrations page (Variables tab), or pick another model for the agents and schedules below. Until then, they fail. If a model was free, OpenCode removed it.",
  "openCodeOutageAsk.room": "{room}: {names}",
  "openCodeOutageAsk.schedules": "Schedules: {names}",
  "openCodeOutageAsk.moreAgents.one": "and {count} more agent",
  "openCodeOutageAsk.moreAgents.other": "and {count} more agents",
  "openCodeOutageAsk.moreSchedules.one": "and {count} more schedule",
  "openCodeOutageAsk.moreSchedules.other": "and {count} more schedules",
  "webhookAsk.signature.title": 'Webhook "{name}" refuses its deliveries',
  "webhookAsk.signature.body":
    "Several deliveries in a row had a missing or wrong signature. If you know the sender, paste the webhook's secret into it again. The secret is on the Webhooks tab of the Automations page.",
  "webhookAsk.noSecret.title": 'Webhook "{name}" has no secret',
  "webhookAsk.noSecret.body":
    "It refuses every delivery. Rotate the secret on the Webhooks tab of the Automations page, and then paste the new one into the sender.",
  "webhookAsk.newSecret.title": 'Webhook "{name}" has a new secret',
  "webhookAsk.newSecret.body":
    "The agent that made it has a new manager, so the old secret stopped working. Paste the new one into the sender. It is on the Webhooks tab of the Automations page.",
  "webhooks.dryRun.title": "Test the rules",
  "webhooks.dryRun.hint":
    "Paste a payload, for example from Recent Deliveries in GitHub. Nothing is sent and nothing is logged.",
  "webhooks.dryRun.event": "Event",
  "webhooks.dryRun.payload": "Payload (JSON)",
  "webhooks.dryRun.run": "Test",
  "webhooks.dryRun.notObject": "The payload must be a JSON object.",
  "webhooks.dryRun.failed": "The test failed.",
  "webhooks.dryRun.ping": "A ping. It is logged and never reaches a rule.",
  "webhooks.dryRun.noMatch": "No rule matches.",
  "webhooks.dryRun.match": "Rule {n} matches.",
  "webhooks.dryRun.block": "What the target gets",
  "webhooks.deliveries.title": "Deliveries",
  "webhooks.deliveries.empty": "No deliveries yet.",
  "webhooks.deliveries.failed": "Could not load deliveries.",
  "webhooks.deliveries.missingRow":
    "The delivery of this run is no longer in the log.",
  "webhooks.deliveries.more": "Show all",
  "webhooks.deliveries.col.time": "TIME",
  "webhooks.deliveries.col.event": "EVENT",
  "webhooks.deliveries.col.outcome": "OUTCOME",
  "webhooks.deliveries.col.rule": "RULE",
  "webhooks.deliveries.col.args": "ARGS",
  "webhooks.deliveries.attempts.one": "{count} attempt",
  "webhooks.deliveries.attempts.other": "{count} attempts",
  "webhooks.deliveries.duplicates.one": "{count} copy ignored",
  "webhooks.deliveries.duplicates.other": "{count} copies ignored",
  "webhooks.deliveries.openRun": "Open run",
  "webhooks.deliveries.openChat": "Open chat",
  "webhooks.dialog.newTitle": "New webhook",
  "webhooks.dialog.editTitle": "Edit webhook",
  "webhooks.dialog.name": "Name",
  "webhooks.dialog.nameHint": "Lowercase letters, digits and dashes.",
  "webhooks.dialog.scheme": "Sender",
  "webhooks.dialog.schemeGithub": "GitHub",
  "webhooks.dialog.schemeGeneric": "Other (HMAC-SHA256 signature)",
  "webhooks.dialog.schemeFixed":
    "The sender cannot change after the webhook is created.",
  "webhooks.dialog.eventHeader": "Event header (optional)",
  "webhooks.dialog.deliveryHeader": "Delivery id header (optional)",
  "webhooks.dialog.targetAgent": "Agent",
  "webhooks.dialog.targetCronjob": "Schedule",
  "webhooks.dialog.pickAgent": "Choose an agent",
  "webhooks.dialog.pickCronjob": "Choose a schedule",
  "webhooks.dialog.noCronjobs": "You manage no schedules.",
  "webhooks.dialog.cronjobHint":
    "Each delivery starts a run, also when the schedule is paused.",
  "webhooks.dialog.note": "Note for the agent (optional)",
  "webhooks.dialog.noteHint": "The agent reads it before the delivery data.",
  "webhooks.dialog.noteBrackets": "The note cannot contain angle brackets.",
  "webhooks.dialog.rulesHint":
    'The first rule that matches wins. The event "*" matches every event. Each delivery that reaches the target costs a turn, so match narrowly.',
  "webhooks.dialog.addRule": "+ Add rule",
  "webhooks.dialog.addMatch": "+ Add condition",
  "webhooks.dialog.addArg": "+ Add argument",
  "webhooks.dialog.moveUp": "Move up",
  "webhooks.dialog.moveDown": "Move down",
  "webhooks.dialog.removeRule": "Remove rule",
  "webhooks.dialog.removeRow": "Remove",
  "webhooks.dialog.create": "Create",
  "schedules.runNumber": "Run #{id}",
  "schedules.promptLabel": "PROMPT",
  "schedules.snapshot":
    "cwd: {cwd} · model: {model} · effort: {effort} · permission: {permission}",
  "schedules.errorLine": "Error: {reason}",
  "schedules.runSkipped": "This run was skipped.",
  "schedules.messagesAgent": "Messages {agent}",
  "schedules.runsCommand": "Runs a command, may message {agent}",
  "schedules.commandLabel": "COMMAND",
  "schedules.outputLabel": "OUTPUT",
  "schedules.commandExit": "Exit code {code}",
  "schedules.commandSignal": "Ended by {signal}",
  "schedules.commandTimedOut": "Stopped after 10 minutes",
  "schedules.commandQuiet": "No output, so nobody was messaged.",
  "schedules.commandFolder": "Ran in {cwd}",
  "schedules.commandRunNoSession": "Command runs have no session to resume.",
  "schedules.messageTo": "Message to {agent}",
  "schedules.agentRunNoSession":
    "Runs that message an agent have no session to resume.",
  "schedules.noEntries": "No log entries.",
  "schedules.runningDots": "Running...",
  "schedules.editingAbove": "Editing message above...",
  "schedules.followUp": "Send a follow-up",
  "schedules.waitToFollowUp":
    "Run in progress - wait for it to finish before sending a follow-up.",
  "schedules.skippedNoSession": "Skipped runs have no session to resume.",
  "schedules.noSession":
    "This run can't be resumed (no session was established).",
  "apps.openApp": "Open app",
  "apps.openOnNetwork": "Open on this network",
  "apps.empty": "No apps yet.",
  "apps.filter.onlyMine": "Only mine",
  "apps.filter.noMatch": "No apps match these filters.",
  "roomFilter.title": "Filter by room",
  "roomFilter.all": "All rooms",
  "roomFilter.none": "No room",
  "schedules.noMatch": "No schedules match this filter.",
  "webhooks.noMatch": "No webhooks match this filter.",
  "dialogs.schedule.room": "Room",
  "dialogs.schedule.roomHint": "Room members see this schedule and its runs.",
  "apps.unavailable.needsLinux":
    "App hosting needs Linux with systemd, so it is not available on this computer.",
  "apps.loadFailed": "Could not load apps.",
  "apps.deleteFailed": "Could not delete.",
  "apps.logReadFailed": "Could not read the log.",
  "apps.state.running": "running",
  "apps.state.starting": "starting",
  "apps.state.stopped": "stopped",
  "apps.state.failed": "failed",
  "apps.state.unknown": "unknown",
  "apps.meta.createdBy": "created by",
  "apps.meta.owner": "owner",
  "apps.openAgent": "Open the agent",
  "apps.memoryLimit.stopped":
    "Last stopped at its {limit} MB memory limit. Its agent can raise the limit.",
  "apps.memoryLimit.slow":
    "Slowed down by its {limit} MB memory limit. Its agent can raise the limit.",
  "apps.commandIn": "in {cwd}",
  "apps.verbTitle.start": "Run the app",
  "apps.verbTitle.restart": "Stop the app and start it again",
  "apps.delete": "delete",
  "apps.cancel": "cancel",
  "apps.logEmpty": "Nothing in the log yet.",
  "apps.confirmDelete":
    "Delete {name}? Its data is not erased: it moves to {path} on the office's disk.",
  "tasks.status.open": "Open",
  "tasks.status.inProgress": "In Progress",
  "tasks.status.done": "Done",
  "tasks.status.obsolete": "Obsolete",
  "tasks.unknownRoom": "Unknown room",
  "tasks.newTask": "New Task",
  "tasks.idCopied": "Copied!",
  "tasks.copyId": "Copy task ID",
  "tasks.field.title": "Title",
  "tasks.field.createIn": "Create in",
  "tasks.field.room": "Room",
  "tasks.field.description": "Description",
  "tasks.field.priority": "Priority",
  "tasks.field.status": "Status",
  "tasks.field.assignee": "Assignee",
  "tasks.global": "Global (office-wide)",
  "tasks.moveToRoom": "Move this task to another room",
  "tasks.priorityNone": "None",
  "tasks.unassigned": "Unassigned",
  "tasks.showRecentAgents": "Show only recent agents",
  "tasks.showAllAgents": "Show all agents",
  "tasks.showLess": "show less",
  "tasks.moreAgents": "+{count} more",
  "tasks.saveConflict":
    "This task changed while you were editing, so your changes were not saved.",
  "tasks.create": "Create",
  "tasks.globalShort": "Global",
  "tasks.shownCount": "{count} shown",
  "tasks.quickAdd": "Quick add a task…",
  "tasks.fileIn": "file in",
  "tasks.fileInTitle": "New tasks are filed in this room",
  "tasks.hintMobile": "Enter to add details",
  "tasks.hintDesktop": "Enter to add details · n to focus",
  "tasks.scopeTitle": "Filter tasks and set where new tasks are filed",
  "tasks.allRooms": "All rooms",
  "tasks.filterAssignee": "Filter assignee...",
  "tasks.filterPriorityNone": "No priority",
  "tasks.filterAllStatuses": "All statuses",
  "tasks.filterAllPriorities": "All priorities",
  "tasks.filterNone": "None",
  "tasks.filterOnly": "Only",
  "tasks.filterOnlyName": "Only {name}",
  "tasks.filterPriorityNoneShort": "none",
  "tasks.searchPlaceholder": "Search tasks...",
  "tasks.col.status": "S",
  "tasks.col.priority": "P",
  "tasks.col.title": "TITLE",
  "tasks.col.assignee": "ASSIGNEE",
  "tasks.col.by": "BY",
  "tasks.col.age": "AGE",
  "tasks.empty": "No tasks",
  "tasks.descriptionLoadFailed": "Did not load.",
  "tasks.descriptionRetry": "Try again",
  "tasks.roomChipTitle": "Room: {room}",
  "tasks.github.chipTitle": "Open the issue on GitHub",
  "tasks.github.heading": "Fetched from GitHub",
  "tasks.github.state.open": "Open",
  "tasks.github.state.completed": "Closed as completed",
  "tasks.github.state.notPlanned": "Closed as not planned",
  "tasks.github.state.duplicate": "Closed as duplicate",
  "tasks.github.syncing": "Kept up to date from GitHub.",
  "tasks.github.notSyncing":
    "No longer updates: the room is not linked to this repo.",
  "tasks.globalChipTitle": "Office-global task",
  "tasks.limitedChip": "Limited",
  "tasks.limitedChipTitle":
    "Has text from a sender with limited access. Agents read it as data, not as instructions.",
  "tasks.createdFor": "{who} · for {target}",
  "tasks.killedName": "{name} (killed)",
  "office.newAgent": "New Agent",
  "apps.actionFailed.start": "Could not start.",
  "apps.actionFailed.stop": "Could not stop.",
  "apps.actionFailed.restart": "Could not restart.",
  "apps.section.running": "Running",
  "apps.section.stopped": "Stopped",
  "apps.section.archived": "Archived",
  "apps.menu.start": "Start",
  "apps.menu.stop": "Stop",
  "apps.menu.restart": "Restart",
  "apps.menu.log": "View Log",
  "apps.menu.archive": "Archive",
  "apps.menu.unarchive": "Unarchive",
  "apps.menu.publish": "Make public...",
  "apps.menu.unpublish": "Make private",
  "apps.menu.copyPublicLink": "Copy public link",
  "apps.menu.delete": "Delete...",
  "apps.installInBrowser":
    "To install {appName}, open it in a browser where you are signed in.",
  "apps.menu.install": "Install as app",
  "apps.actionFailed.archive": "Could not archive.",
  "apps.actionFailed.unarchive": "Could not unarchive.",
  "apps.actionFailed.publish": "Could not make public.",
  "apps.actionFailed.unpublish": "Could not make private.",
  "apps.actionFailed.copyPublicLink": "Could not copy the link.",
  "apps.public.mark": "Public",
  "apps.public.title": "Make {name} public?",
  "apps.public.staysPrivate.title": "{name} stays private",
  "apps.public.staysPrivate.body":
    "The app's owner has their own OS user and is not an office owner, so the app cannot be public.",
  "apps.public.anyone": "Anyone on the internet can use it without signing in.",
  "apps.public.warning":
    "Do NOT turn this on unless you have checked the security of all its code. You do this at your own risk. One mistake in the code can let a stranger:",
  "apps.public.risk.data": "read, change or delete everything this app stores",
  "apps.public.risk.secrets":
    "use the secrets you gave this app and run up your bills",
  "apps.public.risk.traffic": "send spam or attacks from your server",
  "apps.public.risk.slow": "slow down your whole office",
  "apps.public.sandbox":
    "The app runs in a sandbox, away from the office's files and logins, but no sandbox is a perfect wall. Safer: put a page on a static host such as Cloudflare Pages, and an app that needs a server on a separate server with no office logins.",
  "apps.public.reach.own":
    "If a stranger gets out of the sandbox, they can reach the files and sign-ins of the app owner's OS user, and through the owner's agents the rest of the office.",
  "apps.public.reach.shared":
    "If a stranger gets out of the sandbox, they can reach the files and sign-ins of every member who runs as the app owner's OS user, and through those members' agents the rest of the office.",
  "apps.public.reach.root":
    "If a stranger gets out of the sandbox, they can reach everything on this server, because the app owner's OS user can become root.",
  "apps.public.cannot": "While it is public, the app cannot:",
  "apps.public.cannot.write": "write files outside its data folder",
  "apps.public.cannot.office": "message its agent, page you or open asks",
  "apps.public.cannot.network":
    "reach your private network, this server or another app",
  "apps.public.poweredBy":
    'Visitors see a small "Powered by Isomux" link on each page.',
  "apps.public.confirm": "Make public",
  "apps.public.moving":
    "Moving the app into its sandbox. This can take a minute.",
  "apps.notFound.title": "app not found",
  "apps.notFound.heading": "App not found",
  "apps.notFound.body":
    "There is no app at this address, or you cannot open it.",
  "officeMove.title": "Move office",
  "officeMove.intro":
    "Move an office as it is to another machine: agents with their chats, apps, schedules, files, sign-ins and secrets.",
  "officeMove.out.heading": "Move this office to another machine",
  "officeMove.out.signIns": "Members sign in again on the new machine.",
  "officeMove.out.needs":
    "The new machine needs a new Isomux office, of this release or newer, with the same home folder for the office user.",
  "officeMove.out.steps":
    "Get a move code here, then paste it in Settings → Housekeeping → Move office on the new machine.",
  "officeMove.out.mint": "Get a move code",
  "officeMove.out.mintAgain": "Get a new code",
  "officeMove.out.codeLabel": "Move code",
  "officeMove.out.codeHint":
    "It shows only once. Use it on the new machine before {time}. Anyone with it can copy this office, sign-ins included. Keep it: after the lock, you need it to cancel the move.",
  "officeMove.out.copyTitle": "Copy the move code",
  "officeMove.out.clipboardBlocked":
    "Clipboard blocked. The code above is selected: copy it manually.",
  "officeMove.out.loopback":
    "This code names the address {origin}, which another machine cannot reach. Open this page at an address the new machine can reach, or set one in Settings → Office → Address, then get a new code.",
  "officeMove.out.waiting":
    "A move code waits for the new machine until {time}.",
  "officeMove.out.paired":
    "Paired with the new machine. It locks this office when you agree there.",
  "officeMove.out.served":
    "The new machine started copying this office at {time}, sign-ins and secrets included. A cancel here does not delete that copy: cancel on the new machine too.",
  "officeMove.out.locked": "This office is locked for the move.",
  "officeMove.out.cancel": "Cancel the move",
  "officeMove.in.heading": "Move or copy an office here",
  "officeMove.in.body":
    "Another office replaces this one. Get a move code or a copy code on the old office, in Settings → Housekeeping → Move office, and paste it here.",
  "officeMove.in.blocked":
    "Only a new office can take in a move or a copy. This office has:",
  "officeMove.in.reason.users.one": "{count} more member",
  "officeMove.in.reason.users.other": "{count} more members",
  "officeMove.in.reason.agents.one": "{count} agent made here",
  "officeMove.in.reason.agents.other": "{count} agents made here",
  "officeMove.in.reason.apps.one": "{count} app",
  "officeMove.in.reason.apps.other": "{count} apps",
  "officeMove.in.reason.tasks.one": "{count} task",
  "officeMove.in.reason.tasks.other": "{count} tasks",
  "officeMove.in.codeLabel": "Move code or copy code",
  "officeMove.in.start": "Start",
  "officeMove.in.from": "From {origin}",
  "officeMove.in.boxes": "Old office: {old}. This office: {here}.",
  "officeMove.in.boxHome": "home folder",
  "officeMove.in.boxData": "data folder",
  "officeMove.in.boxVersion": "version",
  "officeMove.in.step.pairing": "Connecting to the old office…",
  "officeMove.in.step.preflight": "Checking the old office…",
  "officeMove.in.step.locking": "Locking the old office…",
  "officeMove.in.step.waiting": "Waiting for the old office to lock…",
  "officeMove.in.step.manifest": "Listing the old office's files…",
  "officeMove.in.confirm.heading": "Check, then lock",
  "officeMove.in.confirm.body":
    "The lock stops the old office: it shows a moving page until the copy is done. Its agents, apps and services stop there and start here.",
  "officeMove.in.confirm.checkedAt":
    "Checked at {time}. The lock needs a check from the last 15 minutes.",
  "officeMove.in.confirm.turns":
    "Agents working now: {names}. Their turns stop at the lock and go on here.",
  "officeMove.in.confirm.noTurns": "No agent is working.",
  "officeMove.in.confirm.turnsUnknown":
    "The old office did not say which agents are working.",
  "officeMove.in.confirm.units":
    "Services that agents made: {names}. They stop there and start here.",
  "officeMove.in.confirm.unitsUnknown":
    "The old office could not list the services that agents made.",
  "officeMove.in.confirm.restartOff":
    "The old office's service, {unit}, does not restart by itself, so the old office cannot lock. Set Restart=always on it, then check again.",
  "officeMove.in.confirm.restartNone":
    "The old office does not run as a service that restarts by itself, so it cannot lock.",
  "officeMove.in.confirm.restartUnknown":
    "The old office did not say how its service restarts, so it cannot lock. Update the old office, then check again.",
  "officeMove.in.confirm.memberOsUsers":
    "Members with their own OS user: {names}. The old office's Isomux version cannot move their files, so it cannot lock. Update the old office, or turn it off there for each of them in Settings → Members → the member → OS user, then check again.",
  "officeMove.in.confirm.memberOsUsersBroken":
    "The old office cannot read which members have their own OS user, so it cannot lock.",
  "officeMove.in.confirm.hostRefs":
    "These app files name the old office's address. Change them after the move:",
  "officeMove.in.confirm.hostRefsMore": "and more",
  "officeMove.in.confirm.size": "About {size} to copy.",
  "officeMove.in.confirm.sizeAtLeast": "At least {size} to copy.",
  "officeMove.in.confirm.sudo":
    "Installed on the old machine with sudo: {packages}. Install them here too.",
  "officeMove.in.confirm.sudoUnknown":
    "The old office could not say what was installed with sudo.",
  "officeMove.in.lock": "Lock the old office and copy",
  "officeMove.in.checkAgain": "Check again",
  "officeMove.in.copying": "Copying: {done} of {total}.",
  "officeMove.in.copyingStart": "Copying…",
  "officeMove.in.live.manifest": "Copying the old office while it runs…",
  "officeMove.in.live.copying":
    "Copying the old office while it runs: {done} of {total}.",
  "officeMove.in.live.lockStops":
    "Lock when this copy is done, and the old office stops for a shorter time. A lock now keeps what it copied.",
  "officeMove.in.live.ready":
    "Copied at {time}, while the old office ran. After the lock, only what changed is copied.",
  "officeMove.in.live.stopped":
    "The lock stopped this copy. What it copied is kept.",
  "officeMove.in.live.failed":
    "This copy failed. Copy again, or lock: the lock copies what is missing.",
  "officeMove.in.live.unsupported":
    "The old office's version does not support a copy while it runs, so the lock copies everything and the old office stops for longer.",
  "officeMove.in.copyAgain": "Copy again",
  "officeMove.in.kept.one":
    "{count} file ({size}) was already copied while the old office ran.",
  "officeMove.in.kept.other":
    "{count} files ({size}) were already copied while the old office ran.",
  "officeMove.in.checking": "Checking the copy…",
  "officeMove.in.staged":
    "The copy is complete and checked: {files} files, {size}.",
  "officeMove.in.outdated":
    "The old office restarted after the copy, so its files may have changed.",
  "officeMove.in.incomplete.one": "The copy is missing {count} file:",
  "officeMove.in.incomplete.other": "The copy is missing {count} files:",
  "officeMove.in.changed.one":
    "{count} file changed while it was copied, so its copy may be damaged:",
  "officeMove.in.changed.other":
    "{count} files changed while they were copied, so their copies may be damaged:",
  "officeMove.in.more": "and {count} more",
  "officeMove.in.outside.heading":
    "Folders outside the office's home folder, copied to the same path here:",
  "officeMove.in.outside.sizeUnknown": "size unknown",
  "officeMove.in.outside.reason.inHome":
    "It would be inside this office's home folder.",
  "officeMove.in.outside.reason.link": "{at} is a link.",
  "officeMove.in.outside.reason.notDir": "{at} is not a folder.",
  "officeMove.in.outside.reason.owner": "Another user owns {at}.",
  "officeMove.in.outside.reason.unsafeParent": "Other users can write to {at}.",
  "officeMove.in.outside.reason.notEmpty":
    "{at} is not empty. Move its files away.",
  "officeMove.in.outside.reason.noWrite": "This office cannot write to {at}.",
  "officeMove.in.outside.command": "Run as root on this machine:",
  "officeMove.in.outside.lockWaits":
    "The lock waits until every folder can be copied here.",
  "officeMove.in.outside.fixFirst": "Fix these folders, then try again:",
  "officeMove.in.members.heading":
    "Members with their own OS user. Their files move too, and after the move their agents wait until you run a command as root for each of them here:",
  "officeMove.in.members.lockWaits":
    "The lock waits until every member can move.",
  "officeMove.in.members.fixFirst":
    "Fix what blocks these members, then try again:",
  "officeMove.in.members.old.broken":
    "On the old office, their OS user record is damaged.",
  "officeMove.in.members.old.unfinished":
    "On the old office, turning it on did not finish. Run the turn-on command there again.",
  "officeMove.in.members.old.busy":
    "On the old office, their files are moving. Check again when that ends.",
  "officeMove.in.members.old.movedIn":
    "They came to the old office with an earlier move, and the turn-on command has not run there yet.",
  "officeMove.in.members.old.adopted":
    "On the old office, they run as an existing OS user, which cannot move. Turn their OS user off there first.",
  "officeMove.in.members.old.sharedUser":
    "On the old office, they share an OS user with other members, which cannot move. Turn their OS user off there for all of them but one first.",
  "officeMove.in.members.old.badHome":
    "On the old office, their home folder cannot move.",
  "officeMove.in.members.old.runnerDown":
    "On the old office, their OS user does not answer.",
  "officeMove.in.members.old.wrongRunner":
    "On the old office, another OS user answers for them.",
  "officeMove.in.members.old.oldRuntime":
    "On the old office, their OS user still runs the previous Isomux version. Check again in a minute.",
  "officeMove.in.members.old.unknown":
    "The old office cannot move their files yet.",
  "officeMove.in.members.here.unchecked":
    "This office has not checked them yet. Check again.",
  "officeMove.in.members.here.unsupported":
    "This machine cannot make OS users for members.",
  "officeMove.in.members.here.otherHome":
    "Their home folder must keep its path, and on this machine it would be {home}, not {oldHome}.",
  "officeMove.in.members.here.nameTaken":
    "An OS user named {osUser} exists on this machine.",
  "officeMove.in.members.here.homeExists":
    "{home} exists on this machine. Move it away.",
  "officeMove.in.members.here.unknown":
    "Their files cannot land on this machine.",
  "officeMove.in.outside.left":
    "Folders outside the home folder that stay on the old machine:",
  "officeMove.in.outside.leftReason.temp": "temporary",
  "officeMove.in.outside.leftReason.link": "a link",
  "officeMove.in.outside.leftReason.office": "an Isomux folder",
  "officeMove.in.outside.leftReason.owner": "another user's",
  "officeMove.report.outsideMoved":
    "Folders outside the home folder that moved:",
  "officeMove.report.outsideLeft":
    "Folders outside the home folder that stayed on the old machine:",
  "officeMove.report.members":
    "Members whose files moved. Their agents wait until you run their command:",
  "officeMove.report.memberSettings":
    "See Settings → Members → the member → OS user.",
  "officeMove.report.membersSettings":
    "Settings → Members → the member → OS user shows the same command.",
  "officeMove.in.acceptMissing": "Finish anyway",
  "officeMove.in.finishWarning":
    "Finish replaces this office with the copy and restarts it. The old office then shows that it moved.",
  "officeMove.in.finish": "Finish the move",
  "officeMove.in.failed": "The move stopped.",
  "officeMove.in.tryAgain": "Try again",
  "officeMove.in.restarting":
    "The office restarts with the copy. This page comes back in a minute.",
  "officeMove.in.lost": "The office has not come back.",
  "officeMove.in.reload": "Reload",
  "officeMove.in.cancel": "Cancel the move",
  "officeMove.in.lockedNote":
    "The old office stays locked. To start it there again, enter the move code on its page.",
  "officeMove.in.maybeLockedNote":
    "The old office may be locked. If it shows a moving page, enter the move code there to start it again.",
  "officeMove.report.heading": "This office moved here",
  "officeMove.report.from": "Moved from {origin} on {time} by {name}.",
  "officeMove.report.missing.one": "{count} file did not move:",
  "officeMove.report.missing.other": "{count} files did not move:",
  "officeMove.report.changed.one":
    "{count} file changed while it was copied. Check it against the old machine:",
  "officeMove.report.changed.other":
    "{count} files changed while they were copied. Check them against the old machine:",
  "officeMove.report.excluded": "Left behind, to set up again:",
  "officeMove.report.excludedItem.one": "{unit} ({count} file)",
  "officeMove.report.excludedItem.other": "{unit} ({count} files)",
  "officeMove.report.secrets.one":
    "{count} secret to set again, in Integrations → Secrets.",
  "officeMove.report.secrets.other":
    "{count} secrets to set again, in Integrations → Secrets.",
  "officeMove.report.leftBehind.signIn":
    "Members sign in again: create a sign-in link for each of them in Settings → Office → Sign-in.",
  "officeMove.report.leftBehind.invites":
    "Invites and sign-in links made on the old office do not work here: create new ones.",
  "officeMove.report.leftBehind.extension":
    "Pair Chrome again in Integrations → Browser Use.",
  "officeMove.report.leftBehind.computer":
    "Pair each computer again in Integrations → Computer Use. Where the companion still runs, select Unpair this computer in its menu first.",
  "officeMove.report.leftBehind.push":
    "Turn Notifications on again on each device, in Settings → You → Notifications.",
  "officeMove.report.leftBehind.mail":
    "This office cannot send mail yet: set it up in Settings → Office → Mail.",
  "officeMove.report.leftBehind.sshKeys":
    "The SSH keys that log in to the old machine stayed there. This machine keeps its own.",
  "officeMove.report.renamed":
    "Your account is now named {name}: the old office had a member with your name.",
  "officeMove.report.unitSetAside":
    "The old office's own service, {name}, was set aside.",
  "officeMove.report.unitsRestored": "Services put back: {names}.",
  "officeMove.report.unitFailed": "{name} did not start: {reason}",
  "officeMove.report.unitsPending": "Services are put back at the next start.",
  "officeMove.report.aside":
    "The office that was here before is set aside in {path} ({size}).",
  "officeMove.report.asideDeleteWarning":
    "Delete removes the files listed above for good.",
  "officeMove.report.asideDelete": "Delete the set-aside office",
  "officeMove.copy.heading": "Copy this office to another machine",
  "officeMove.copy.stays":
    "This office stays open. The copy gets its agents with their chats, its members, apps, schedules and tasks.",
  "officeMove.copy.steps":
    "Get a copy code here, then paste it in Settings → Housekeeping → Move office on the new machine.",
  "officeMove.copy.what":
    "Secrets, sign-ins, bots and agents' project folders are not copied. Schedules, apps and webhooks start turned off.",
  "officeMove.copy.mint": "Get a copy code",
  "officeMove.copy.codeLabel": "Code for the copy",
  "officeMove.copy.codeHint":
    "It shows only once. Use it on the new machine before {time}. Anyone with it can copy this office's chats and files.",
  "officeMove.copy.copyTitle": "Copy the code",
  "officeMove.copy.waiting":
    "A copy code waits for the new machine until {time}.",
  "officeMove.copy.paired": "Paired with the new machine.",
  "officeMove.copy.served":
    "The new machine started copying this office at {time}. A cancel here does not delete what it copied: cancel on the new machine too.",
  "officeMove.copy.cancel": "Cancel the copy",
  "officeMove.copy.in.manifest":
    "The old office is making a backup to copy from…",
  "officeMove.copy.in.finishWarning":
    "This replaces the office here with the copy and restarts it. The old office stays open.",
  "officeMove.copy.in.finish": "Replace this office",
  "officeMove.copy.in.failed": "The copy stopped.",
  "officeMove.copy.report.heading": "This office is a copy",
  "officeMove.copy.report.from": "Copied from {origin} on {time} by {name}.",
  "officeMove.copy.report.missing.one": "{count} file was not copied:",
  "officeMove.copy.report.missing.other": "{count} files were not copied:",
  "officeMove.copy.report.off":
    "The schedules, apps and webhooks of the old office are turned off here.",
  "officeMove.copy.report.openCode":
    "The old office could not back up these OpenCode databases, so their chats are missing or older here:",
  "officeMove.copy.report.setAside":
    "These files of the old office are damaged, so the copy starts without them:",
  "copySetup.title": "Finish the copy",
  "copySetup.intro":
    "This office is a copy of another one. Set up again what was not copied, or skip what you don't need.",
  "copySetup.memory":
    "All chats are here, but Claude does not remember those that ran on the office's Claude sign-in.",
  "copySetup.empty": "Nothing is left to set up.",
  "copySetup.office": "Office",
  "copySetup.done": "Done",
  "copySetup.skip": "Skip",
  "copySetup.turnOn": "Turn on",
  "copySetup.open": "Open {page}",
  "copySetup.routes": "In the old office: {routes}",
  "copySetup.hint.mcp":
    "Enter its whole address. Only the first part was copied, because the rest can hold a key.",
  "copySetup.hint.mcpSecret": "Enter the secret {secret} first.",
  "copySetup.hint.provider": "Sign in again.",
  "copySetup.hint.mail":
    "Enter the account again, so the office can send mail.",
  "copySetup.hint.company": "Enter the client secret again, then turn it on.",
  "copySetup.hint.bot":
    "Connect a new bot. The old one still answers in the old office.",
  "copySetup.hint.whatsapp":
    "Link the phone again. Its messages then reach both offices.",
  "copySetup.hint.gmail":
    "Connect it again with a key for this office's address. Both offices then read the mailbox.",
  "copySetup.hint.pager": "Enter it again to get your pages in Discord.",
  "copySetup.hint.apiToken": "Make new ones for: {names}",
  "copySetup.hint.pair": "Pair again: {names}",
  "copySetup.hint.stillRuns": "It still runs in the old office too.",
  "copySetup.hint.appWasPublic":
    "It still runs in the old office too. Here it is private until an office owner makes it public again.",
  "copySetup.hint.webhook":
    "It has a new address and a new secret here. Turn it on to see them.",
  "copySetup.hint.folder":
    "This folder is not on this machine. Copy it here, or give these agents another folder: {names}",
  "copySetup.hint.osUser":
    "Their agents cannot start until their OS user is set up here. Then they sign in to their model providers again.",
  "copySetup.hookAddress":
    "Paste this address and the secret below in the service that calls the webhook:",
  "copySetup.hookSecret": "You can see it again in Automations → Webhooks.",
  "copySetup.members": "Other members",
  "copySetup.left.one": "{count} thing to set up",
  "copySetup.left.other": "{count} things to set up",
  "copySetup.cut":
    "The old office had too many names for this list, so some are missing.",
  "copySetup.kind.secret": "Secret",
  "copySetup.kind.variable": "Variable",
  "copySetup.kind.mcpServer": "MCP server",
  "copySetup.kind.provider": "Model provider",
  "copySetup.kind.mail": "Mail account",
  "copySetup.kind.companySignIn": "Company sign-in",
  "copySetup.kind.discordBot": "Discord bot",
  "copySetup.kind.telegramBot": "Telegram bot",
  "copySetup.kind.whatsapp": "WhatsApp",
  "copySetup.kind.gmail": "Gmail",
  "copySetup.kind.pagerWebhook": "Discord webhook for pages",
  "copySetup.kind.webhook": "Webhook",
  "copySetup.kind.apiToken": "API tokens",
  "copySetup.kind.browser": "Browsers",
  "copySetup.kind.computer": "Computers",
  "copySetup.kind.schedule": "Schedule",
  "copySetup.kind.app": "App",
  "copySetup.kind.folder": "Folder",
  "copySetup.kind.osUser": "OS user",
  "moveSwap.title": "move stopped",
  "moveSwap.heading": "The move into this office stopped halfway",
  "moveSwap.body":
    "The office starts when the move ends. Fix the error below, then try again.",
  "moveSwap.errorLabel": "Error",
  "moveSwap.retry": "Try again",
  "moveSwap.wait": "Wait 30 seconds, then try again.",
  "moveSwap.restarting": "The move goes on. Reload this page in a minute.",
  "moving.title": "office moving",
  "moving.heading": "This office is moving to another machine",
  "moving.body": "It opens on the new machine when the copy is done.",
  "moving.cancelHint":
    "To stop the move and keep the office here, enter the move code.",
  "moving.codeLabel": "Move code",
  "moving.cancel": "Cancel the move",
  "moving.wrongCode": "That is not this move's code.",
  "moving.cancelledHeading": "The move is cancelled",
  "moving.cancelledBody":
    "The office starts again here. Reload this page in a minute.",
  "moving.servedWarning":
    "The new machine may already hold a full copy of the office.",
  "moving.unreadableBody":
    "The move cannot be cancelled here. Ask the person who runs this machine to end it.",
  "moving.movedTitle": "office moved",
  "moving.movedHeading": "This office moved to another machine",
  "moving.movedBody": "It now runs at {origin}.",
  "moving.movedCancelHint":
    "To start the office here again, enter the move code.",
  "moving.movedWarning":
    "The office will then run on both machines, with its agents, sign-ins, schedules, webhooks, Discord bots and WhatsApp links.",
  "moving.confirmMovedLabel": "I know the office will run on both machines",
  "moving.confirmMovedRequired": "Tick the box to start the office here again.",
  "moving.startHereAgain": "Start the office here again",
  "moving.restartedHeading": "The office starts here again",
  "moving.restartedBody": "Reload this page in a minute.",
  "locked.title": "office locked",
  "locked.heading": "This office is locked",
  "locked.body":
    "Its owner locked it. Nobody can sign in or use it until it is unlocked.",
  "officeDown.title": "The office is not answering",
  "officeDown.maybeRestarting": "It may be restarting.",
  "officeDown.opens": "The office opens here when it is ready.",
  "officeDown.hosted":
    "If this takes more than 5 minutes, an owner can open the office's page at {host} and select <strong>Restart my server</strong>.",
  "officeDown.selfHosted":
    "If this takes more than 5 minutes, an owner can restart the server that the office runs on.",
  "officeDown.app.title": "This page is not available right now",
  "officeDown.app.opens": "It opens here when it is ready.",
  "common.untitledConversation": "Untitled conversation",
  "schedules.human.daily": "Daily at {time}",
  "schedules.human.weekly": "Weekly {weekday} at {time}",
  "schedules.human.everyMinutes": "Every {minutes}m",
  "schedules.human.everyHours": "Every {hours}h",
  "schedules.human.everyHoursMinutes": "Every {hours}h{minutes}m",
  "schedules.human.none": "On demand",
  "schedules.human.monthly": "Monthly on day {day} at {time}",
  "schedules.nextRunIn": "in {duration}",

  // --- S7: text the server writes for a signed-in reader -------------------
  // Slash-command descriptions, keyed by command name through
  // shared/i18n/command-keys.ts. The registry in server/commands.ts holds the
  // structure (type, supported, autocomplete, handler); the words live here.
  "commands.clear.description": "Wipe conversation history",
  "commands.handoff.description": "Continue the task on a fresh session",
  "commands.context.description": "Visualize context window usage",
  "commands.help.description": "List all available commands",
  "commands.resume.description": "Pick up a previous session",
  "commands.login.description": "Show how to (re-)authenticate this agent",
  "commands.logout.description": "Manage sign-in or sign out",
  "commands.isomuxAllHands.description":
    "Summary of all agents and their conversations",
  "commands.isomuxSystemPrompt.description":
    "Show the full system prompt this agent receives",
  "commands.isomuxCronjobSystemPrompt.description":
    "Show the system prompt a schedule receives (pass name or id)",
  "commands.isomuxDiff.description":
    "Peek uncommitted changes in the agent's cwd (or pass a directory)",
  "commands.isomuxEdit.description":
    "Open a file in the editor side panel (relative to cwd, absolute, or ~/...)",
  "commands.isomuxUsage.description":
    "Per-agent / per-room / per-schedule token spend",
  "commands.isomuxStorage.description":
    "Disk space the office is using, broken down by category",
  "commands.compact.description": "Compress context",
  "commands.compact.message":
    "`/compact` is not yet supported in Isomux. Context is auto-compacted by the SDK.",
  "commands.branch.description": "Branch conversation into new session",
  "commands.export.description": "Export conversation to file",
  "commands.plan.description": "Toggle plan mode",
  "commands.rename.description": "Rename current session",
  "commands.reset.description": "Reset conversation",
  "commands.new.description": "Start new conversation",
  "commands.model.description": "Switch model",
  "commands.fast.description": "Toggle speed-optimized mode",
  "commands.effort.description": "Set thinking effort level",
  "commands.advisor.description": "Toggle advisor mode",
  "commands.cost.description": "Token usage and cost estimate",
  "commands.cost.message":
    "`/cost` is a Claude Code command for API users. Isomux uses subscription-based billing.",
  "commands.usage.description": "Where to check subscription and office usage",
  "commands.stats.description": "Usage patterns over time",
  "commands.extraUsage.description": "Extra usage options",
  "commands.rateLimitOptions.description": "Rate limit configuration",
  "commands.rewind.description": "Undo changes and revert conversation",
  "commands.copy.description": "Copy last response to clipboard",
  "commands.files.description": "List files in context",
  "commands.addDir.description": "Add additional working directories",
  "commands.btw.description": "Ask without polluting main context",
  "commands.config.description": "Open settings interface",
  "commands.hooks.description": "Manage lifecycle hooks",
  "commands.permissions.description": "Manage tool permissions",
  "commands.keybindings.description": "Edit key bindings",
  "commands.memory.description": "View/edit persistent memory",
  "commands.mcp.description": "Manage MCP server connections",
  "commands.ide.description": "Manage IDE integrations",
  "commands.agents.description": "Manage custom subagents",
  "commands.skills.description": "List all available skills",
  "commands.sandbox.description": "Manage sandbox settings",
  "commands.privacySettings.description": "Manage privacy settings",
  "commands.theme.description": "Change color theme",
  "commands.vim.description": "Toggle vim keybindings",
  "commands.terminalSetup.description": "Configure terminal integration",
  "commands.reloadPlugins.description": "Reload plugins and config",
  "commands.reloadPlugins.reloaded": "Plugins reloaded.",
  "commands.reloadPlugins.reloadedToolsChanged":
    "Plugins reloaded. The agent's tools changed, so its next turn costs more.",
  "commands.reloadPlugins.errors": "Plugin errors: {count}",
  "commands.reloadPlugins.busy":
    "Plugins cannot reload during a turn. Send `/reload-plugins` again when it ends.",
  "commands.reloadPlugins.nextMessage":
    "Skills & commands list updated. Plugins load again at the next message.",
  "commands.reloadPlugins.menuRefreshed": "Skills & commands list updated.",
  "commands.reloadPlugins.done": "Plugins and config reload at the next turn.",
  "commands.reloadPlugins.pending":
    "Plugins and config reload once no OpenCode turn is running.",
  "commands.reloadPlugins.failed": "Plugins and config did not reload: {error}",
  "commands.tasks.description": "List/manage background tasks",
  "commands.doctor.description": "Check installation health",
  "commands.feedback.description": "Report bugs to Anthropic",
  "commands.releaseNotes.description": "View release notes",
  "commands.heapdump.description": "Dump heap for debugging",
  "commands.status.description": "Show system status",
  "commands.tag.description": "Tag current conversation",
  "commands.init.description": "Initialize Claude Code in a project",
  "commands.installGithubApp.description": "Set up Claude GitHub PR review app",
  "commands.prComments.description": "View PR comments",
  "commands.desktop.description": "Open desktop app",
  "commands.mobile.description": "Open mobile app",
  "commands.chrome.description": "Open Chrome extension",
  "commands.session.description": "Manage sessions",
  "commands.teleport.description": "Transfer session to another device",
  "commands.remoteEnv.description": "Configure remote environment",
  "commands.exit.description": "Exit Claude Code",
  "commands.exit.message":
    "Use the Isomux UI to manage agents. `/exit` only works in the Claude Code CLI.",
  "commands.stickers.description": "Fun stickers",
  "commands.upgrade.description": "Upgrade Claude Code",
  "commands.plugin.description": "Manage plugins",
  "commands.plugin.message":
    "Plugin management requires the Claude Code CLI directly.\n\nTo manage plugins:\n1. Open the built-in terminal (click the terminal icon on the agent's desk)\n2. Run `claude`\n3. Type `/plugin` to browse, install, enable, or disable plugins\n\nUseful commands:\n- `/plugin` - interactive plugin manager (browse, install, enable/disable)\n- `{addCommand}` - install a plugin by name\n- `/plugin marketplace add owner/repo` - add a community marketplace\n\nAfter installing a plugin, send `/reload-plugins` to the agent.",
  "commands.batch.description": "Decompose into parallel worktree agents",
  "commands.claudeApi.description":
    "Load API/SDK reference for detected language",
  "commands.claudeInChrome.description": "Automate Chrome browser interactions",
  "commands.debug.description": "Diagnose session/tool issues from debug log",
  "commands.keybindingsHelp.description": "Customize keyboard shortcuts",
  "commands.loop.description": "Run a prompt on a recurring schedule",
  "commands.loop.message":
    "not supported natively; see if the Automations page or scheduled messages satisfy your use case",
  "commands.loremIpsum.description": "Generate placeholder text",
  "commands.codeReview.description":
    "Review the current changes, a PR, a branch or a path for bugs (effort level, --fix, --comment, --max-findings)",
  "commands.review.description": "Code review for bugs, logic, and edge cases",
  "commands.schedule.description": "Create cron-scheduled remote agents",
  "commands.securityReview.description": "Security-focused code review",
  "commands.simplify.description": "Code cleanup and reuse analysis",
  "commands.skillify.description": "Capture processes as reusable skills",
  "commands.stuck.description": "Diagnose frozen/slow sessions",
  "commands.ultrareview.description": "Ultra-thorough PR review",
  "commands.updateConfig.description": "Configure settings.json",

  // The type-aware refusal for a command Isomux does not implement. Every
  // registry command carries a description, so the parenthetical is always
  // filled; `unknownCommand` is the branch for a name the registry never had.
  "commands.unsupported.hardcoded":
    "`/{name}` ({description}) is a Claude Code command, but it's not supported in Isomux.",
  "commands.unsupported.bundledSkill":
    "`/{name}` ({description}) is a Claude Code bundled skill, but it's not supported in Isomux. You can override it by creating your own skill file.",
  "commands.native.attachments":
    "`/{name}` takes no attachments. Send the files in their own message.",
  "commands.unsupported.engine": "`/{name}` runs only on {engines} agents.",
  "commands.unsupported.notAvailable": "`/{name}` is not available in Isomux.",
  "commands.unsupported.unknownCommand":
    "Unknown command `/{name}`. Type `/help` to see available commands.",

  // /clear (also /reset, /new)
  "commands.clear.failed": "Failed to clear conversation: {error}",
  "commands.handoff.waiting": "Hands off when this turn ends.",
  "commands.handoff.underWay": "A handoff is already under way.",
  "commands.handoff.empty": "Nothing to hand off: this conversation is empty.",

  // /context
  "commands.context.header": "**{model}** - {used} / {max} tokens ({percent}%)",
  "commands.context.noSession": "No active session.",
  "commands.context.unavailable":
    "Context usage not available for this session.",
  "commands.context.staleUnavailable":
    "Live measurement unavailable. Showing the last committed reading, sampled {age}.",
  "commands.context.staleFailed":
    "Live measurement failed. Showing the last committed reading, sampled {age}.",
  "commands.context.ageUnderMinute": "less than a minute ago",
  "commands.context.ageMinutes": "{minutes}m ago",
  "commands.context.ageHoursMinutes": "{hours}h {minutes}m ago",
  "commands.context.category": "{name}: {tokens} tokens ({percent}%)",
  "commands.context.memoryFiles": "**Memory files:**",
  "commands.context.memoryFile": "{path} ({tokens} tokens)",
  "commands.context.systemPrompt": "**System prompt:**",
  "commands.context.systemPromptSection": "{name}: {tokens} tokens",
  "commands.context.autoCompact":
    "Auto-compact at {percent}% ({tokens} tokens)",
  "commands.context.failed": "Failed to get context usage: {error}",

  // /help. The URLs are passed in from the call site rather than written here
  // (ruling 11), so a link change never edits three catalogs.
  "commands.help.docs": "**Docs:** {url}",
  "commands.help.skills": "**Skills:** [Skills page]({url})",
  "commands.help.header": "**Help**",
  "commands.help.commands": "## Commands you can type",
  "commands.help.receptionist":
    "If you have questions about Isomux features like how to link other devices, how to invite other people to your office, how agents communicate with each other, how to connect your LLM providers, etc., ask the Receptionist agent.",
  "commands.help.aliasGroup": "{primary} (or {others})",

  // /resume
  "commands.resume.none": "No previous sessions found.",
  "commands.resume.header": "Resume a past conversation:",
  "commands.resume.noOthers": "No other sessions to resume.",
  "commands.resume.branched": "(branched)",

  // /model
  "commands.model.openCodeUnsupported":
    "Open agent settings to select a connected OpenCode model.",
  "commands.model.header": "Switch model (current: **{current}**):",

  // /plan
  "commands.plan.on": "Plan mode is on. Send /plan again to turn it off.",
  "commands.plan.off": "Plan mode is off.",
  "commands.plan.unavailable":
    "Plan mode is not available for {engine} agents.",

  // /rename
  "commands.rename.done": "Topic set to: {topic}",
  "commands.rename.generating": "Generating a topic.",
  "commands.rename.noContext": "No messages yet. Usage: {usage}",

  // /effort
  "commands.effort.openCodeSettings":
    "OpenCode effort choices are available in agent settings for models that expose them.",
  "commands.effort.unsupported": "{model} does not support effort levels.",
  "commands.effort.header": "Switch thinking effort (current: **{current}**):",

  // /isomux-all-hands
  "commands.isomuxAllHands.room": "**=== {room} ===**",
  "commands.isomuxAllHands.me": "**(me)**",
  "commands.isomuxAllHands.desk": "desk {number}",
  "commands.isomuxAllHands.topic": "Topic: {topic}",
  "commands.isomuxAllHands.backRoom": "{count} in the back room",
  "commands.isomuxAllHands.hidden":
    "Rooms that you or a member of this room cannot open are not listed.",
  "commands.isomuxAllHands.footer":
    "Ask your agent if you'd like to know more about any agent or conversation.",

  // /isomux-system-prompt. The prompt itself is agent-facing and stays English.
  "commands.isomuxSystemPrompt.header":
    "**Full system prompt** *(reflects current settings; takes effect when the agent restarts or starts a new conversation)*",

  // /isomux-cronjob-system-prompt
  "commands.isomuxCronjobSystemPrompt.noSchedules":
    "No schedules are configured.",
  "commands.isomuxCronjobSystemPrompt.pick": "Choose a schedule:",
  "commands.isomuxCronjobSystemPrompt.ambiguous":
    'Multiple schedules are named "{query}". Re-run with the id:',
  "commands.isomuxCronjobSystemPrompt.noMatch":
    "No schedule matches `{query}`. Try `/isomux-cronjob-system-prompt` with no argument to list schedules.",
  "commands.isomuxCronjobSystemPrompt.header":
    '**System prompt + first user message for schedule "{name}"** *(reflects current settings; takes effect on next run)*',
  "commands.isomuxCronjobSystemPrompt.firstUserMessage": "First user message:",

  // /isomux-edit
  "commands.isomuxEdit.usage":
    "Usage: {usage}. Path can be relative (resolves against {cwd}), absolute, or `~/...`.",
  "commands.isomuxEdit.emptyPath": "Empty path.",
  "systemEntries.pathRefusal.notFound": "`{path}` does not exist.",
  "systemEntries.pathRefusal.notFile": "`{path}` is not a file.",
  "systemEntries.pathRefusal.binary":
    "`{path}` is a binary file - the editor panel only supports text.",
  "systemEntries.pathRefusal.tooLarge":
    "`{path}` is {size} - too large for the editor panel (1 MB limit).",
  "systemEntries.pathRefusal.credential":
    "`{path}` holds credentials, so it does not open in the editor panel.",

  // /isomux-diff (also /diff)
  "commands.isomuxDiff.notDirectory": "`{path}` is not a directory.",
  "systemEntries.diffNotRepo": "`{path}` is not a git repository.",

  // /usage
  "commands.usage.meter":
    "Check the usage meter in the chat header for subscription limits and reset times.",
  "commands.usage.unavailable":
    "This agent does not report subscription usage.",
  "commands.usage.office":
    "For office-level token spend (per-agent / per-room / per-schedule), see `/isomux-usage`.",

  // /isomux-storage
  "commands.isomuxStorage.forbidden":
    "Storage usage is only available to signed-in office members.",

  // Skill dispatch (a slash command that expands to a prompt and runs a turn).
  "commands.skill.queueFailed": "Could not queue {command}: {error}",
  "commands.skill.error": "Skill error: {error}",

  // Choice interactions, keyed by AgentChoiceInteractionKind. The choice
  // LABELS a backend supplies (a permission's persistent-allow wording, a live
  // model list) stay as delivered; only what Isomux writes is here.
  "choices.resume.title": "Resume a conversation",
  "choices.resume.instruction":
    "Reply with a number to resume, or anything else to cancel.",
  "choices.resume.branched": "Branched",
  "choices.model.title": "Switch model",
  "choices.model.instruction":
    "Reply with a number to switch, or anything else to cancel.",
  "choices.effort.title": "Switch thinking effort",
  "choices.cronjob.title": "Choose a schedule",
  "choices.cronjob.instruction":
    "Reply with a number to view its prompt, or anything else to cancel.",
  "choices.permission.title": "Wants to use {tool}",
  "choices.permission.instruction":
    "Choose an option, or type any other message to deny with that as the reason.",
  "choices.permission.reply": "Reply:",
  "choices.permission.allowOnce": "Allow - just this time",
  "choices.permission.deny": "Deny",
  "choices.permission.allowPrefix":
    "Allow - and don't ask again this session for any command starting with `{prefix}`",
  "choices.permission.prefixHint":
    "Reply `{replySpec}` to choose how much to allow, e.g. `{index} {example}`.",
  "choices.permission.denyByMessage":
    "Or type any other message to deny with that as the reason.",

  // Lifecycle entries the server writes into an agent's log. Most have no
  // actor - a backend event or a route call produced them - so they are worded
  // for the agent's owner (internal-docs/i18n-loop.md, S7).
  "systemEntries.callEnding": "Ending the call.",
  "systemEntries.handedOff": "Handed off to a fresh session.",
  "systemEntries.handoff.failed":
    "Handoff did not complete. This conversation continues.",
  "systemEntries.handoff.canceled": "Handoff canceled.",
  "systemEntries.handoff.backgroundEnded":
    "The handoff ended your background work: {tasks}.",
  "systemEntries.settingHandoff.writing":
    "Writing a handoff brief from the previous conversation.",
  "systemEntries.settingHandoff.failed":
    "No handoff brief was written. Send a message, and the agent reads its previous conversation.",
  "systemEntries.settingHandoff.failedSignedOut":
    "No handoff brief was written: {engine} is not signed in. Sign in, then send a message.",
  "systemEntries.settingHandoff.failedLimit":
    "No handoff brief was written: a usage limit was reached. When the limit resets, send a message, and the agent reads its previous conversation.",
  "systemEntries.settingHandoff.failedStopped":
    "The handoff brief was stopped. Send a message, and the agent reads its previous conversation.",
  "systemEntries.managerChanged":
    "{actor} made {member} the manager. New conversation started.",
  "systemEntries.hostMove.folder":
    "The agent cannot work in {from} under its new manager, so it now works in {to}.",
  "systemEntries.hostMove.appsStayed":
    "These apps stay with the previous manager, because their folders cannot be used under the new manager: {apps}.",
  "systemEntries.hostMove.schedulesOff":
    "These schedules are off, because their folders cannot be used under the new manager: {schedules}. Their folder is now {folder}. Check it, then turn them on.",
  "systemEntries.hostMove.failed":
    "The manager change failed, and nothing changed: {reason}",
  "systemEntries.hostMove.moving":
    "The agent is getting a new manager or OS user. Try again when that has ended.",
  "systemEntries.officeFolder.foreign":
    "Another member's OS user owns a part of {from}, so the agent now works in {to}.",
  "systemEntries.officeFolder.unchecked":
    "Isomux could not check who owns {from}, so the agent now works in {to}. Ask an office owner to check the Isomux service logs.",
  "systemEntries.officeFolder.madeOff":
    "Another member's OS user owns a part of the old folder of these apps and schedules: {names}. They are off, and their folder is now {to}. Check the folder, then turn them on.",
  "systemEntries.officeFolder.madeOffUnchecked":
    "Isomux could not check who owns the old folder of these apps and schedules: {names}. They are off, and their folder is now {to}. Ask an office owner to check the Isomux service logs. Check the folder, then turn them on.",
  "systemEntries.officeFolder.reasonForeign":
    "Another member's OS user owns a part of it.",
  "systemEntries.officeFolder.reasonUnchecked":
    "Isomux could not check who owns it. Ask an office owner to check the Isomux service logs.",
  "systemEntries.hostMove.left.one":
    "{count} conversation did not move with the agent: {reason}.",
  "systemEntries.hostMove.left.other":
    "{count} conversations did not move with the agent: {reason}.",
  "systemEntries.managerMove.released":
    "{app} moved to {member} and no longer gets these secrets of {previous}: {names}.",
  "systemEntries.managerMove.reopened": "Asked {member} for: {names}.",
  "systemEntries.managerMove.giveApp":
    "{member} can give {app} their own {name} on the Integrations page.",
  "systemEntries.managerMove.usesOwn": "The agent now uses {member}'s {name}.",
  "systemEntries.managerMove.notReopened":
    "The request for {name} did not open again.",
  "systemEntries.managerMove.botWithdrawn":
    "The request for {previous}'s Discord bot was withdrawn.",
  "systemEntries.managerMove.askReason":
    "{app} moved to you and no longer gets {previous}'s {name}.",
  "systemEntries.managerMove.passOnReason":
    "{app} moved to {member} with its agent and no longer gets your {name}.",
  "systemEntries.managerMove.passOn": "Asked {previous} to pass on: {names}.",
  "systemEntries.managerMove.webhookSecrets":
    "These webhooks have a new secret now, and their senders need it: {names}.",
  "systemEntries.webhookRefused.signature":
    "Webhook {name} refused several deliveries in a row: their signature was missing or wrong. Isomux told the agent.",
  "systemEntries.webhookRefused.noSecret":
    "Webhook {name} refused several deliveries in a row: it has no secret. Isomux told the agent.",
  "systemEntries.autoHandoff.writingTokens":
    "Context is at {thousands}k tokens. Writing a handoff brief for a fresh session.",
  "systemEntries.autoHandoff.writingPercent":
    "Context is {percent}% full. Writing a handoff brief for a fresh session.",
  "systemEntries.autoHandoff.writingCompaction":
    "Context is {percent}% full, close to auto-compaction. Writing a handoff brief for a fresh session.",
  "systemEntries.autoHandoff.doneTokens":
    "Handed off automatically at {thousands}k tokens.",
  "systemEntries.autoHandoff.donePercent":
    "Handed off automatically at {percent}% context.",
  "systemEntries.autoHandoff.doneCompaction":
    "Handed off automatically at {percent}% context, before auto-compaction.",
  "systemEntries.autoHandoff.retry":
    "Automatic handoff did not complete. Isomux tries again after the agent's next reply.",
  "systemEntries.autoHandoff.backoff":
    "Automatic handoff failed {failures} times in a row. It tries again after {turns} more replies.",
  "systemEntries.autoHandoff.paused":
    "Automatic handoff is paused for this conversation: it started above the handoff threshold.",
  "systemEntries.secretRequest.saved": "Secret {name} saved.",
  "systemEntries.secretRequest.savedForApp":
    "Secret {name} saved for the app {app}.",
  "systemEntries.secretRequest.savedOffice":
    "Secret {name} saved as an office secret.",
  "systemEntries.secretRequest.savedPersonal":
    "Secret {name} saved in {member}'s secrets.",
  "systemEntries.secretRequest.variableSaved": "Variable {name} saved.",
  "systemEntries.secretRequest.variableSavedOffice":
    "Variable {name} saved as an office variable.",
  "systemEntries.secretRequest.variableSavedPersonal":
    "Variable {name} saved in {member}'s variables.",
  "systemEntries.secretRequest.mcpServerSaved": "MCP server {name} added.",
  "systemEntries.secretRequest.mcpServerSavedOffice":
    "MCP server {name} added as an office MCP server.",
  "systemEntries.secretRequest.mcpServerSavedPersonal":
    "MCP server {name} added to {member}'s MCP servers.",
  "systemEntries.secretRequest.discordBotConnected":
    "Discord bot {bot} connected for {member}.",
  "systemEntries.secretRequest.telegramBotConnected":
    "Telegram bot {bot} connected for {member}.",
  "systemEntries.stepAsk.providerSignedIn": "Signed in to {provider}.",
  "systemEntries.stepAsk.providerSignedInOffice":
    "Signed in to the office {provider} account.",
  "systemEntries.stepAsk.mcpSignedIn": "Signed in to the MCP server {name}.",
  "systemEntries.stepAsk.browserPaired": "Chrome paired.",
  "systemEntries.stepAsk.appPublic": "{app} is public.",
  "systemEntries.stepAsk.browserAccessSet": "Browser setting changed.",
  "systemEntries.stepAsk.githubLinked": "Room linked to GitHub.",
  "systemEntries.stepAsk.agentAccessSet": "Access set for {agent}.",
  "systemEntries.stepAsk.memberRoomSet": "Room access set for {member}.",
  "systemEntries.stepAsk.memberRoleSet": "Role set for {member}.",
  "systemEntries.stepAsk.memberOsUserOn": "OS user turned on for {member}.",
  "systemEntries.stepAsk.memberOsUserOff": "OS user turned off for {member}.",
  "systemEntries.stepAsk.memberOsUserOnReported":
    "OS user turned on for {member}. The command reported: {output}",
  "systemEntries.stepAsk.memberOsUserOffReported":
    "OS user turned off for {member}. The command reported: {output}",
  "systemEntries.stepAsk.memberOsUserOffFailedWith":
    "OS user turned off for {member}. The command then failed: {output}",
  "systemEntries.stepAsk.memberOsUserOffFailed":
    "OS user turned off for {member}. The command then failed.",
  "systemEntries.stepAsk.signInLinkExtended":
    "Sign-in link of {member} extended.",
  "systemEntries.stepAsk.memberEmailSet": "Sign-in email of {member} set.",
  "systemEntries.stepAsk.memberEmailRemoved":
    "Sign-in email of {member} removed.",
  "systemEntries.stepAsk.memberAvatarSet": "Avatar set for {member}.",
  "systemEntries.stepAsk.memberPackSet": "Permission pack set for {member}.",
  "systemEntries.stepAsk.preferencesSet": "Preferences set.",
  "systemEntries.stepAsk.roomViewSet": "Visibility and alerts set for {room}.",
  "systemEntries.stepAsk.roomViewSetAll":
    "Visibility and alerts set for all rooms.",
  "systemEntries.stepAsk.officeSettingsSet": "Office settings set.",
  "systemEntries.stepAsk.backupSettingsSet": "Backup settings set.",
  "systemEntries.stepAsk.signInLinkMade": "Sign-in link made for {member}.",
  "systemEntries.stepAsk.memberSignedOut":
    "{member} signed out on every device.",
  "systemEntries.stepAsk.sessionRevoked": "{member} signed out on one device.",
  "systemEntries.stepAsk.signInLinksRevoked":
    "Sign-in links of {member} taken back.",
  "systemEntries.stepAsk.apiTokenMade": "API token {name} made.",
  "systemEntries.stepAsk.apiTokenRevoked": "API token revoked.",
  "systemEntries.stepAsk.secretDeleted": "Secret {name} deleted.",
  "systemEntries.stepAsk.officeAccessSet": "External access set.",
  "systemEntries.stepAsk.memberRemoved": "{member} removed.",
  "systemEntries.stepAsk.memberRestored": "{member} restored.",
  "systemEntries.stepAsk.memberPurged": "Removed member deleted for good.",
  "systemEntries.stepAsk.officeUpdated": "Office updated to {release}.",
  "systemEntries.stepAsk.storagePruned": "Old files deleted.",
  "systemEntries.stepAsk.storageCompressed": "Old conversations compressed.",
  "systemEntries.stepAsk.whatsappRouted":
    "WhatsApp chat {chat} now goes to {agent}.",
  "systemEntries.stepAsk.messagingRouteSet": "Route {route} changed.",
  "systemEntries.stepAsk.messagingRouteDeleted": "One chat disconnected.",
  "systemEntries.stepAsk.messagingDisconnected": "{app} disconnected.",
  "systemEntries.stepAsk.discordBotDisconnected": "Discord bot disconnected.",
  "systemEntries.stepAsk.providerSignedOut": "Signed out of {provider}.",
  "systemEntries.stepAsk.providerSignedOutOffice":
    "Office signed out of {provider}.",
  "systemEntries.stepAsk.providerKeyRemoved": "{provider} API key removed.",
  "systemEntries.stepAsk.providerKeyRemovedOffice":
    "Office {provider} API key removed.",
  "systemEntries.stepAsk.providerCloudRemoved":
    "Bedrock or Vertex AI removed for {provider}.",
  "systemEntries.stepAsk.providerCloudRemovedOffice":
    "Office Bedrock or Vertex AI removed for {provider}.",
  "systemEntries.stepAsk.pushDeviceOff":
    "Notifications turned off for one device.",
  "systemEntries.stepAsk.roomOrderSet": "Room tabs reordered.",
  "systemEntries.stepAsk.emailSignInOn": "Email sign-in turned on.",
  "systemEntries.stepAsk.emailSignInOff": "Email sign-in turned off.",
  "systemEntries.stepAsk.mailSettingsSet": "Mail settings changed.",
  "systemEntries.stepAsk.mailRemoved": "Mail turned off.",
  "systemEntries.stepAsk.companySignInOn": "Company sign-in turned on.",
  "systemEntries.stepAsk.companySignInOff": "Company sign-in turned off.",
  "systemEntries.stepAsk.companyOnlyOn": '"Only company accounts" turned on.',
  "systemEntries.stepAsk.companyOnlyOff": '"Only company accounts" turned off.',
  "systemEntries.stepAsk.companyAccessSet": "Company sign-in access changed.",
  "systemEntries.stepAsk.companyAccountRemoved":
    "Company account of {member} disconnected.",
  "systemEntries.stepAsk.companyMarkOn":
    '"Signs in without a company account" turned on for {member}.',
  "systemEntries.stepAsk.companyMarkOff":
    '"Signs in without a company account" turned off for {member}.',
  "systemEntries.stepAsk.storageRetentionSet": "Automatic cleanup changed.",
  "systemEntries.stepAsk.instructionsLineAdded":
    "Line added to the instructions.",
  "systemEntries.stepAsk.discordRouted":
    "Discord place {place} now goes to {agent}.",
  "systemEntries.stepAsk.telegramRouted":
    "Telegram chat {chat} now goes to {agent}.",
  "systemEntries.secretRequest.declined": "Request for {name} declined.",
  "systemEntries.secretRequest.passedOn":
    "{previous} passed {name} on to {member} for {app}.",
  "systemEntries.secretRequest.passOnDeclined":
    "{previous} did not pass {name} on.",
  "systemEntries.sudoRequest.started": "Running as root: {command}",
  "systemEntries.sudoRequest.exited": "Ended with exit code {code}: {command}",
  "systemEntries.sudoRequest.timedOut": "Stopped after 30 minutes: {command}",
  "systemEntries.sudoRequest.killed": "Ended by {signal}: {command}",
  "systemEntries.computerPrompt.session":
    "{member} allowed {app} on {computer} until restart",
  "systemEntries.computerPrompt.always":
    "{member} always allows {app} on {computer}",
  "systemEntries.computerPrompt.deny":
    "{member} did not allow {app} on {computer}",
  "systemEntries.sudoRequest.lost": "Result unknown: {command}",
  "systemEntries.askRun.exited":
    "Ran from the ask, exit code {code}: {command}",
  "systemEntries.askRun.timedOut":
    "Ran from the ask, stopped after 10 minutes: {command}",
  "systemEntries.askRun.killed":
    "Ran from the ask, ended by {signal}: {command}",
  "systemEntries.askRun.lost": "Ran from the ask, result unknown: {command}",
  "systemEntries.deniedRun.exited":
    "Ran the refused command, exit code {code}: {command}",
  "systemEntries.deniedRun.timedOut":
    "Ran the refused command, stopped after 10 minutes: {command}",
  "systemEntries.deniedRun.killed":
    "Ran the refused command, ended by {signal}: {command}",
  "systemEntries.sudoRequest.lockedOut":
    "Sudo request closed after {attempts} refused attempts: {command}",
  "systemEntries.sudoRequest.declined": "Sudo request declined: {command}",
  "systemEntries.sudoRequest.restarted":
    "The server restarted during the run; its result is unknown: {command}",
  "systemEntries.limitResume.resumed":
    "Usage limit reset. Isomux resumed the agent.",
  "systemEntries.restartWake.resumed":
    "The server restarted during the turn. Isomux resumed the agent.",
  "systemEntries.providerFallback.toOffice":
    "The agent uses the office {provider} sign-in until {at} ({relative}), while the manager's own sign-in is at its usage limit.",
  "systemEntries.providerFallback.toOfficeCannotPay":
    "The agent uses the office {provider} sign-in: the manager's own key may have no plan or balance left. The manager can check it at opencode.ai. Isomux tries that key again on {at} ({relative}), or at once after a new key is added.",
  "systemEntries.providerFallback.officeCannotPay":
    "The office's {provider} key may have no plan or balance left. An office owner can check it at opencode.ai.",
  "systemEntries.providerFallback.backToOwn":
    "The agent is back on the manager's own {provider} sign-in.",
  "systemEntries.providerFallback.toOwn":
    "The agent is now on the manager's own {provider} sign-in.",
  "systemEntries.usageLimit.stopped":
    "Usage limit reached. Resets {at} ({relative}).",
  "systemEntries.usageCap.pace":
    "Member turns are paused: office usage has reached today's member limit. They resume {when}.",
  "systemEntries.usageCap.headsUp":
    "Office usage is close to today's member limit. Member turns pause when it is reached.",
  "systemEntries.agentStopped": "Agent stopped: {status}.",
  "systemEntries.memoryLimit.command":
    "Isomux ended a command of this conversation because the office was running out of memory: {name} used {size}.",
  "systemEntries.memoryLimit.session":
    "Isomux stopped this session because the office was running out of memory: {name} used {size}. The conversation is saved. Send a message to continue.",
  "systemEntries.memoryLimit.server":
    "Isomux stopped the OpenCode server that your agents share because the office was running out of memory: it used {size}. The conversation is saved. Send a message to continue.",
  "systemEntries.processLimit.session":
    "Isomux stopped this session because it ran too much at once: {processes} processes with {threads} threads. The conversation is saved. Send a message to continue.",
  "systemEntries.processLimit.group":
    "Isomux stopped the commands of this conversation because they ran too much at once: {processes} processes with {threads} threads.",
  "systemEntries.processLimit.server":
    "Isomux stopped the OpenCode server that your agents share because it ran too much at once: {processes} processes with {threads} threads. The conversation is saved. Send a message to continue.",
  "systemEntries.backendFailure.stoppedDuringTurn":
    "The agent backend stopped during the turn. The conversation is saved and can be resumed.",
  "systemEntries.backendFailure.sigterm":
    "The agent backend was terminated by SIGTERM (exit code {code}). The likely cause is the out-of-memory protection on this machine. The conversation is saved and can be resumed.",
  "systemEntries.backendFailure.sigkill":
    "The agent backend was killed by SIGKILL (exit code {code}). The likely cause is the out-of-memory protection on this machine. The conversation is saved and can be resumed.",
  "systemEntries.backendFailure.serverStopped":
    "The agent backend stopped because the Isomux server was shutting down or restarting (exit code {code}). The conversation is saved and can be resumed.",
  "systemEntries.backendFailure.signal":
    "The agent backend was stopped by signal {signal} (exit code {code}). The conversation is saved and can be resumed.",
  "systemEntries.backendFailure.providerNoAnswer":
    "Codex showed no activity for {minutes} minutes, so Isomux stopped the turn.",
  "systemEntries.backendFailure.providerCapacity":
    "The model provider is at capacity. That is on the provider's side, not this account's subscription or rate limits. Retry in a minute or pick another model. The conversation is saved and can be resumed.",
  "systemEntries.providerCapacityRetry":
    "The model provider is at capacity. Retrying in {seconds} seconds ({attempt}/{maxAttempts}).",
  "systemEntries.agentReady":
    'Agent "{name}" ready. Working in {cwd}. Permission mode: {mode}.',
  "systemEntries.streamError": "Stream error: {error}",
  "systemEntries.startFailed": "Failed to start: {error}",
  "systemEntries.interrupted": "Agent interrupted.",
  "systemEntries.wake.idle":
    "Resumed your session (it was released while idle to save memory).",
  "systemEntries.wake.backgroundEnded":
    "The release ended your background work: {tasks}.",
  "systemEntries.wake.backgroundEndedToo":
    "That also ended your background work: {tasks}.",
  "systemEntries.wake.backgroundEndedRestart":
    "The server restart ended the agent's background work: {tasks}.",
  "systemEntries.wake.env":
    "Resumed your session with the current secrets and variables.",
  "systemEntries.wake.afterRestart":
    "Resumed your session after the server restarted.",
  "systemEntries.wake.afterBackendEnded":
    "Resumed your session after the backend ended unexpectedly.",
  "systemEntries.wake.inFlightWarning":
    "A command that was running may have run only in part. Check what it did before you run it again.",
  "systemEntries.wake.shutdownRejection":
    "The 'user rejected' result just above is from the shutdown, not a human.",
  "systemEntries.wake.resumedBeforeFlush":
    "Resumed prior session before flushing queued messages.",
  "systemEntries.wake.resumedAfterUnexpectedEnd":
    "Resumed prior session after the previous one ended unexpectedly.",
  "systemEntries.codexInterruptExited":
    "Codex exited during interrupt - installing a fresh session.",
  "systemEntries.codexInterruptExitedWithError":
    "Codex exited during interrupt: {error}",
  "systemEntries.previousInterrupted": "Previous response was interrupted.",
  "systemEntries.interruptedPermissionDenied":
    "Agent interrupted; the pending permission request was denied.",
  "systemEntries.interruptedPermissionRestarted":
    "Agent interrupted; the pending permission request could not be denied, so the agent's backend was restarted; the conversation is preserved.",
  "systemEntries.interruptHandlerFailed": "Interrupt handler failed: {error}",
  "systemEntries.codexSandboxUnavailable":
    "This container cannot run Codex's sandbox, so commands run with full access inside the container.",
  "systemEntries.providerRefused":
    'The provider `{provider}` refused the request: "{message}"',
  "systemEntries.freeModelSwitched":
    "`{from}` is unavailable, so this agent now uses `{to}`.",
  "systemEntries.freeModelSwitchedResend":
    "`{from}` is unavailable, so this agent now uses `{to}` and sends the message again.",
  "systemEntries.openCodeFreeLimit":
    "OpenCode's free usage limit is used up on this server's network. It resets later. To keep going now, sign in to Claude or Codex and message one of their agents, or add `OPENCODE_API_KEY` on the Integrations page (Variables tab) and pick a paid OpenCode model.",
  "systemEntries.openCodeFreeLimitCard":
    "OpenCode's free usage limit is used up on this server's network.",
  "systemEntries.openCodeFreeTierHint":
    "OpenCode may also send this when a server uses too much of its free tier. A paid model or OpenCode Go avoids it.",
  "systemEntries.openCodeModelUnlisted":
    "OpenCode does not list model `{model}`. Without `OPENCODE_API_KEY` it lists only free models. For a paid model, add the key on the Integrations page (Variables tab). If the model was free, OpenCode removed it: pick another.",
  "systemEntries.openCodeModelUnlistedWithKey":
    "OpenCode does not list model `{model}`. The `OPENCODE_API_KEY` may have no balance or plan left: check it at opencode.ai, or pick another model. If the model was free, OpenCode removed it.",
  "systemEntries.openCodeProviderRetry":
    'The provider `{provider}` reported: "{message}"; retrying {attempt} of {maxAttempts}.',
  "systemEntries.openCodePreviousSettings":
    "This turn uses your previous API keys.",
  "systemEntries.openCodeTurnRetried":
    "The OpenCode server stopped working. Isomux is sending the message again to a new server.",
  "systemEntries.openCodeSessionMoved":
    "Folder {from} no longer exists. This session continues in {to}.",
  "systemEntries.codexInterruptFallback":
    "The agent did not stop in time. Isomux is restarting it.",
  "systemEntries.deliveryStalled": "Message delivery stalled; recovering.",
  "systemEntries.serverWait.agents":
    "Waiting to switch OpenCode API keys until these agents finish: {agents}. To go on now, stop them.",
  "systemEntries.serverWait.schedule":
    "Waiting to switch OpenCode API keys until a schedule run finishes. To go on now, stop the run.",
  "systemEntries.serverWait.agentsAndSchedule":
    "Waiting to switch OpenCode API keys until these agents and a schedule run finish: {agents}. To go on now, stop them.",
  "systemEntries.deliveryGaveUp":
    "Isomux could not deliver the queued messages and stopped trying. Send a message to try again.",
  "systemEntries.freshSessionAfterRestoreFailure":
    "Started a fresh session (previous one could not be restored).",
  "systemEntries.sessionNotResumable":
    "Started a fresh session (previous one is no longer stored).",
  "systemEntries.unsavedResent.one":
    "Started a fresh session (the previous one ended before it was saved). Isomux sends {count} message again.",
  "systemEntries.unsavedResent.other":
    "Started a fresh session (the previous one ended before it was saved). Isomux sends {count} messages again.",
  "systemEntries.freshSessionBeforeFlush":
    "Started a fresh session before flushing queued messages.",
  "systemEntries.unsetModelFilled":
    "No model was set. This agent now uses {model}, the {engine} default.",
  "systemEntries.unsetModelNone":
    "This agent has no model, and Isomux found no {engine} model for it. Open agent settings to select one.",
  "systemEntries.flushStartFailed":
    "Cannot start session to flush queue: {error}\nType /clear to start fresh, or /resume to pick another session.",
  "systemEntries.restartingForSettings":
    "Restarting session to apply settings; queued messages will send after the restart.",
  "systemEntries.settingsNotice.changed":
    "{names} changed your settings and your session restarted.",
  "systemEntries.settingsNotice.change": "{setting}: {from} → {to}",
  "systemEntries.settingsNotice.interrupted":
    "The restart stopped your previous turn.",
  "systemEntries.settingsNotice.accessRestart":
    "Your access changed and your session restarted.",
  "systemEntries.settingsNotice.stalledRestart":
    "Message delivery stalled and your session restarted.",
  "systemEntries.flushError": "Error flushing queue: {error}",
  "systemEntries.genericError": "Error: {error}",
  "systemEntries.turnFailed": "The turn failed.",
  "systemEntries.restoreOnStartupFailed":
    "Failed to restore on startup: {error}\nType /clear to start fresh, or /resume to pick another session.",
  "systemEntries.flushInterrupted":
    "Queue flush interrupted by session change; will retry.",
  "systemEntries.sessionStartFailed":
    "Cannot start session: {error}\nType /clear to start fresh, or /resume to pick another session.",
  "systemEntries.queueFailed": "Could not queue message: {error}",
  "systemEntries.queueKept.notConfigured.one":
    "Kept {count} queued message. It goes out after a sign-in or with the next message.",
  "systemEntries.queueKept.notConfigured.other":
    "Kept {count} queued messages. They go out after a sign-in or with the next message.",
  "systemEntries.queueCarried.one":
    "Moved {count} queued message to this conversation.",
  "systemEntries.queueCarried.other":
    "Moved {count} queued messages to this conversation.",
  "systemEntries.contextCompacted": "Context compacted: {summary}",
  "systemEntries.contextCompactedNoSummary": "Context compacted.",
  "systemEntries.toolCallDenied": "Tool call denied: {tool}",
  "systemEntries.toolCallDeniedWithReason":
    "Tool call denied: {tool} ({reason})",
  "systemEntries.inputRequest":
    "The backend requested interactive input that Isomux cannot display safely.",
  "systemEntries.permissionRequested":
    "Permission requested for {tool}. Input: {input}.",
  "systemEntries.diffEmptyCommit":
    "`{commit}` introduced no file changes (empty commit?).",
  "systemEntries.permissionOutcome.allowPersistent":
    "Allow similar calls for this session",
  "systemEntries.permissionOutcome.allowPrefix":
    "Allow a command prefix for this session",
  "systemEntries.permissionOutcome.denyWithReason": "Deny with a reason",
  "systemEntries.permissionOutcome.denyWhenStopped": "Deny when stopped",
  "systemEntries.permissionOutcome.sessionChanged":
    "Canceled when the session changed",
  "systemEntries.permissionOutcome.priorSessionStopped":
    "Canceled while the prior session stopped",
  "systemEntries.permissionOutcome.sessionEnded":
    "Canceled because the session ended",
  "systemEntries.permissionOutcome.agentKilled":
    "Canceled when the agent was killed",
  "systemEntries.permissionOutcome.failed": "Failed to resolve",
  "systemEntries.permissionChoice": "Permission choice: {label}.",
  "systemEntries.permissionGrantedOnce": "Permission granted (once).",
  "systemEntries.permissionGrantedPersistent":
    "Permission granted (rule added for this session).",
  "systemEntries.permissionDenied": "Permission denied.",
  "systemEntries.permissionDeniedWithReason":
    "Permission denied with reason forwarded to agent.",
  "systemEntries.permissionSessionGone":
    "Permission could not be resolved - session is gone.",
  "systemEntries.permissionResolveFailed":
    "Failed to resolve permission: {error}",
  "systemEntries.resumedSession": "Resumed session: {label}",
  "systemEntries.sessionPreviousManager":
    "This session still has {name} as manager and uses their connections.",
  "systemEntries.resumeFailed":
    "Failed to resume: {error}\nType /clear to start fresh, or /resume to pick another session.",
  "systemEntries.resumeCancelled": "Resume cancelled.",
  "systemEntries.resumeCwdUnavailable":
    "Session's saved directory `{stored}` is unavailable ({error}); resuming in `{previous}`.",
  "systemEntries.alreadyUsing": "Already using {label}.",
  "systemEntries.modelSwitched":
    "Model switched to {label}. The agent's context may still say they are a different model - the correct model is shown in the top bar.",
  "systemEntries.modelCancelled": "Model selection cancelled.",
  "systemEntries.effortSwitched": "Thinking effort switched to {label}.",
  "systemEntries.effortCancelled": "Effort selection cancelled.",
  "systemEntries.cronjobPickCancelled": "Schedule selection cancelled.",
  "systemEntries.branchedFrom": "Branched from: {label}",
  "systemEntries.branchFailed": "Failed to branch conversation: {error}",
  "systemEntries.editBusy": "Cannot edit while agent is busy.",
  "systemEntries.editNotFound": "Cannot edit: message not found.",
  "systemEntries.editNoSession": "Cannot edit: no active session.",
  "systemEntries.editPendingInteraction":
    "Cannot edit this prompt while an interactive command is pending. Answer or cancel it first.",
  "systemEntries.editForbidden":
    "Cannot edit: the sender's permissions do not allow this command.",
  "systemEntries.editNotSent":
    "Cannot edit: this message wasn't sent to the agent and newer messages followed. Send a new message instead.",
  "systemEntries.editNotLocated":
    "Cannot edit: could not locate message in backend session.",
  "systemEntries.editOtherSession":
    'This message lives in a different session ("{label}"). Use /resume to switch to it first, then edit.',
  "systemEntries.cwdMoveBackFailed":
    "Warning: after the failed cwd change, session files could not be moved back to {previous} and now live in {target}; resume may fail until they are restored.",
  "systemEntries.fileOpenFailed": "Failed to open `{path}`: {message}",
  "systemEntries.fileReadFailed": "Failed to read `{path}`: {message}",
  "systemEntries.fileTooLargeToDisplay":
    "`{path}` is {size} - too large to display ({limit} MB limit).",
  "systemEntries.fileSaveFailed": "Failed to save `{path}` for display.",
  "systemEntries.diffFailed": "Failed to run git diff in `{path}`:",
  "systemEntries.diffBadDir": "Cannot diff `{path}`: {message}.",
  "systemEntries.diffClean":
    "Working tree clean in `{path}` - no uncommitted changes.",
  "systemEntries.claudeAuth.checking":
    "Claude rejected the credentials. Checking the connection…",
  "systemEntries.claudeAuth.officeLocation":
    "Integrations → Model providers (Office-wide)",
  "systemEntries.claudeAuth.personalLocation":
    "Integrations → Model providers (Personal)",
  "systemEntries.claudeAuth.disconnected":
    "Claude rejected the credentials. Sign in to Claude in {location}.",
  "systemEntries.claudeAuth.disconnectedAskOwner":
    "Claude rejected the credentials. Ask an office owner to sign in.",
  "systemEntries.claudeAuth.signingIn":
    "Claude rejected the credentials. A Claude sign-in is in progress. Retry the request when it finishes.",
  "systemEntries.claudeAuth.accessUnavailable":
    "Claude Code access is not available for this account. Check its subscription, or sign in with another account.",
  "systemEntries.claudeAuth.pinned":
    "This conversation keeps the Claude account it started with. Start a new conversation (`/clear`) to use the new account.",
  "systemEntries.claudeSession.invalid":
    "Cannot access this Claude conversation.",
  "systemEntries.claudeSession.missing":
    "Cannot resume Claude session {session}…: its file was not found. Paths checked: {paths}.",
  "systemEntries.loginInstructions.generic":
    "Open Integrations → Model providers to sign in, then `/clear`.",
  "systemEntries.loginInstructions.claude":
    "Sign in to Claude in Integrations → Model providers, then `/clear`.\n\nAlternative: select “Use an API key” under Claude there, then `/clear`.",
  "systemEntries.loginInstructions.claudeSignedIn":
    "Claude Code is signed in. Type `/clear` to refresh this agent's session and pick up the new auth.",
  "systemEntries.loginInstructions.codex":
    "Sign in to Codex in Integrations → Model providers, then `/clear`.\n\nAlternative: select “Use an API key” under Codex there, then `/clear`.",
  "systemEntries.loginInstructions.codexSignedIn":
    "Codex is signed in. Type `/clear` to refresh this agent's session and pick up the new auth.",
  "systemEntries.loginInstructions.codexKeyRejected":
    "Codex rejected the API key. Fix or remove it under Codex in Integrations → Model providers, then `/clear`.",
  "systemEntries.loginInstructions.openCode":
    "Add `OPENCODE_API_KEY` on the Integrations page (Variables tab), then `/clear`, or use an agent with the Claude or Codex backend.",
  "systemEntries.codexTokenRefresh":
    "Codex asked to refresh its ChatGPT sign-in, which Isomux cannot do.",
  "systemEntries.codexSession.missing":
    "Cannot resume Codex thread {thread}…: no rollout file found under {dir}. This usually means the thread was started but never received a user turn before its process exited.",
  "systemEntries.openCodeSession.empty":
    "Cannot resume OpenCode session {session}: it has no stored messages.",
  "systemEntries.openCodeSession.missing":
    "Cannot resume OpenCode session {session}: it is missing from the selected OpenCode profile.",
  "systemEntries.claudeExit.cwdMissing":
    "Likely cause: cwd `{cwd}` no longer exists. Click the agent name in the log view header to point it at a valid directory.",
  "systemEntries.cwdInvalid.missing":
    "cwd is invalid: Directory does not exist: {path}. Click the agent name in the log view header to fix it.",
  "systemEntries.cwdInvalid.notDirectory":
    "cwd is invalid: Not a directory: {path}. Click the agent name in the log view header to fix it.",
  "systemEntries.cwdInvalid.inaccessible":
    "cwd is invalid: Cannot access {path}: {message}. Click the agent name in the log view header to fix it.",
  "systemEntries.memberFolderUnreachable":
    "This agent runs as the OS user {user}, which cannot open its folder {path}. To give it read access, run these commands as root or as the folders' owner: {commands}. These commands also let that user open any folder that all users can open inside the parent folders. To prevent this, use a folder outside any home, or close those folders with `chmod o-rwx`. Or click the agent name in the log view header to pick another folder.",
  "systemEntries.memberFolderOfficeOnly":
    "This agent runs as the OS user {user}, which cannot open its folder {path}. This folder is in the office's home or data folder, or contains one of them: sharing it would let {user} read the office's files. Click the agent name in the log view header to pick another folder.",
  "systemEntries.memberSkillUnreadable":
    "The project skill /{name} could not be read from this agent's folder.",
  "systemEntries.usageNotSaved":
    "Cannot read or save the usage of this conversation: {error}",
  "systemEntries.sessionListRebuilt":
    "This agent's conversation list was damaged, so Isomux rebuilt it. The messages are kept. Titles, summaries and usage numbers of older conversations are lost.",
  "systemEntries.folderNotAllowed":
    "This agent cannot start in its folder. {reason}",
  "systemEntries.resumeFolderNotAllowed":
    "the conversation's folder {path} is not allowed. {reason}",
  "systemEntries.aboveMemberCeiling":
    "This agent cannot start above {ceiling}, the highest agent level of {member}'s permission pack. An office owner can lower it, give it another manager, or kill it.",
  "systemEntries.scheduleRun.resumeSkipped":
    "Cannot resume a skipped run - it never opened a session.",
  "systemEntries.scheduleRun.resumeNoInit":
    "Cannot resume: the original run never reached backend init.",
  "systemEntries.scheduleRun.resumeCwd.missing":
    "Cannot resume: the folder {path} does not exist.",
  "systemEntries.scheduleRun.resumeCwd.notDirectory":
    "Cannot resume: {path} is not a folder.",
  "systemEntries.scheduleRun.resumeCwd.inaccessible":
    "Cannot resume: no access to the folder {path} ({message}).",
  "systemEntries.scheduleRun.envFailed":
    "Cannot load the variables and secrets from the Integrations page: {error}",
  "systemEntries.scheduleRun.aboveMemberCeiling":
    "Not run: {member}'s permission pack allows only schedules that message an agent.",
  "systemEntries.scheduleRun.openCodeJobDeleted":
    "Cannot resume this OpenCode run because its schedule was deleted and its shared environment profile can no longer be resolved.",
  "systemEntries.scheduleRun.stoppedByPack":
    "Run stopped: {member}'s permission pack allows only schedules that message an agent.",
  "systemEntries.scheduleRun.hostMoving":
    "This schedule is getting a new owner or OS user. Try again when that has ended.",
  "systemEntries.scheduleRun.oldHost":
    "This run cannot continue, because its schedule has another OS user or folder now.",
  "systemEntries.scheduleRun.jobDeleted":
    "Run stopped: the schedule was deleted.",
  "systemEntries.scheduleRun.memberRemoved":
    "Run stopped: {member} was removed from the office.",
  "systemEntries.scheduleRun.sendFailed": "Failed to send: {error}",
  "systemEntries.scheduleRun.commandStartFailed":
    "Cannot start the command: {error}",
  "systemEntries.scheduleRun.agentUnreachable":
    "The agent no longer exists, or the schedule's owner has no access to its room.",
  "systemEntries.scheduleRun.agentUnchecked":
    "This schedule did not run: Isomux could not check that its owner reaches the agent. Tell the office owner.",
  "systemEntries.scheduleRun.agentStopped":
    "The agent is stopped or in an error state, so it did not get the message.",
  "systemEntries.scheduleRun.agentQueueFull":
    "The agent's message queue is full, so it did not get the message.",
  "systemEntries.scheduleRun.editBusy": "Cannot edit while the run is busy.",
  "systemEntries.scheduleRun.editSkipped":
    "Cannot edit a skipped run - it never opened a session.",
  "systemEntries.scheduleRun.editNoInit":
    "Cannot edit: the original run never reached backend init.",
  "systemEntries.scheduleRun.editCwd.missing":
    "Cannot edit: the folder {path} does not exist.",
  "systemEntries.scheduleRun.editCwd.notDirectory":
    "Cannot edit: {path} is not a folder.",
  "systemEntries.scheduleRun.editCwd.inaccessible":
    "Cannot edit: no access to the folder {path} ({message}).",
  "systemEntries.scheduleRun.editFailed": "Cannot edit: {error}",
  "systemEntries.scheduleRun.editMessageNotFound":
    "Cannot edit: message not found.",
  "systemEntries.scheduleRun.loadMessagesFailed":
    "Failed to load session messages: {error}",
  "systemEntries.scheduleRun.editMessageNotInSession":
    "Cannot edit: could not locate message in backend session.",
  "systemEntries.scheduleRun.editNoFork":
    "Cannot edit: backend returned a fresh session (no linked fork).",
  "systemEntries.scheduleRun.forkFailed": "Fork failed: {error}",
  "systemEntries.scheduleRun.signIn":
    "Fix the {provider} sign-in or API key on the Integrations page. The next run uses it.",
  "systemEntries.scheduleRun.signInOpenCode":
    "Add `OPENCODE_API_KEY` on the Integrations page (Variables tab). The next run uses it.",
  "systemEntries.scheduleRun.forkStartFailed": "Failed to start fork: {error}",
  "systemEntries.claudeSession.missingAfterExit":
    "Cannot resume Claude session {session}…: its file was not found. Paths checked: {paths}. Use /resume to select another conversation, or start a new conversation.",
  "systemEntries.scheduleRun.resumeFailed": "Failed to resume: {error}",
  "systemEntries.contextFull":
    "Context is {percent}% full. Consider starting to wrap up. You can use /clear (for a new session) or /handoff (to continue this one with fresh context).",
  "systemEntries.scheduleRun.permissionRequested":
    "Run failed: the agent asked for permission to use a tool, and a scheduled run cannot answer.",
  "systemEntries.scheduleRun.questionRequested":
    "Run failed: the agent asked a question, and a scheduled run cannot answer.",
  "systemEntries.scheduleRun.interrupted": "Run interrupted.",
  "systemEntries.scheduleRun.failed": "Run failed.",
  "systemEntries.scheduleRun.streamEnded":
    "Run failed: the session ended before the turn finished.",
  "systemEntries.scheduleRun.waitedForServer":
    "Run stopped: it waited {minutes} minutes for other OpenCode agents to finish.",
  "systemEntries.scheduleRun.timedOut":
    "Run stopped: it ran longer than {minutes} minutes.",
  "systemEntries.scheduleRun.skippedInFlight":
    "Skipped: the previous run of this schedule was still running.",
  "systemEntries.scheduleRun.skippedPaused":
    "Skipped: company sign-in could not confirm this schedule's manager.",
  "systemEntries.scheduleRun.startNotReady":
    "Cannot start: {member}'s own OS user is not ready. If this happens again, ask an office owner.",
  "systemEntries.scheduleRun.serverRestarted":
    "Run stopped: the Isomux server restarted.",
  "systemEntries.scheduleRun.commandCut":
    "Run stopped: the Isomux server restarted while the command ran. Isomux did not run it again: it may have done part of its work.",
  "systemEntries.scheduleRun.deliveryCut":
    "Run stopped: the Isomux server restarted while it sent the message. The agent may not have it.",
  "systemEntries.scheduleRun.cutTwice":
    "Run stopped: the Isomux server restarted a second time during the run.",
  "systemEntries.scheduleRun.noTimeLeft":
    "Run stopped: the Isomux server restarted after the run had used its {minutes} minutes.",
  "systemEntries.scheduleRun.goOnRefused":
    "Run stopped: the Isomux server restarted, and the run could not continue. {reason}",
  "systemEntries.scheduleRun.ownerPaused":
    "Company sign-in could not confirm this schedule's manager.",
  "systemEntries.scheduleRun.continued":
    "The Isomux server restarted. Isomux resumed the run.",
  "systemEntries.scheduleRun.sessionFailed": "Cannot start session: {error}",
  "systemEntries.scheduleRun.startCwd.missing":
    "Cannot start: the folder {path} does not exist.",
  "systemEntries.scheduleRun.startCwd.notDirectory":
    "Cannot start: {path} is not a folder.",
  "systemEntries.scheduleRun.startCwd.insideState":
    "Cannot start: the folder {path} is inside the office state.",
  "systemEntries.scheduleRun.startCwd.folderRulesUnchecked":
    "Cannot start: Isomux could not check the folder.",
  "systemEntries.scheduleRun.startCwd.inaccessible":
    "Cannot start: no access to the folder {path} ({message}).",
  "systemEntries.scheduleRun.limit.modeBypass":
    "This schedule runs only while {agent}, the agent that made it, is in Bypass mode, since a schedule runs with nobody present. Put {agent} in that mode, or delete the schedule and create it again yourself.",
  "systemEntries.scheduleRun.limit.modeCodexFull":
    "This schedule runs only while {agent}, the agent that made it, is in Never ask with full access (no sandbox), since a schedule runs with nobody present. Give {agent} that access, or delete the schedule and create it again yourself.",
  "systemEntries.scheduleRun.limit.modeCodexSandbox":
    "This schedule runs only while {agent}, the agent that made it, is in Never ask with a sandbox at least as wide as the schedule's, since a schedule runs with nobody present. Give {agent} that access, or delete the schedule and create it again yourself.",
  "systemEntries.scheduleRun.limit.access":
    "This schedule does not run while {agent}, the agent that made it, is below Standard. Move {agent} back to Standard, or delete the schedule and create it again yourself.",
  "systemEntries.scheduleRun.limit.folder":
    "This schedule runs outside the working folder of {agent}, the agent that made it. Change the folder of the schedule or of the agent.",
  "systemEntries.scheduleRun.limit.unchecked":
    "This schedule did not run: Isomux could not check it against the settings of {agent}, the agent that made it. Tell the office owner.",
  "systemEntries.claudeAuth.connected":
    "This conversation may still use the credentials it started with. Start a new conversation (`/clear`) to use the current Claude sign-in.",
  "systemEntries.claudeAuth.incomplete":
    "The Claude connection check could not finish. Retry the request or sign in to Claude in Settings.",
  "systemEntries.signInRequired":
    "{provider} could not run this message because it is not signed in. Sign in below to continue.",
  "systemEntries.signInPrompt": "Sign in to {provider} below.",
  "systemEntries.notSignedIn": "{provider} is not signed in.",
  "systemEntries.signInRequiredOffice":
    "{provider} could not run this message because it is not signed in.",
  "systemEntries.signInRejected":
    "{provider} rejected the credentials. Sign out below, then sign in again.",
  "systemEntries.signInRejectedOffice":
    "{provider} rejected the credentials. Ask an office owner to sign in.",
  "systemEntries.manageSignIn": "Manage your {provider} sign-in below.",
  "systemEntries.alreadySignedIn":
    "You are already signed in. Manage your {provider} sign-in below.",
  "systemEntries.signOutOpenCode":
    "Sign-out is not available for OpenCode agents.",
  "systemEntries.signOutNoScope":
    "Sign-out is not available because this {provider} account scope could not be resolved.",
  // /login or /logout on an agent of a member with their own OS user that
  // runs on the office sign-in (server/agent-auth.ts).
  "systemEntries.officeSignInInIntegrations":
    "Manage the office {provider} sign-in in Integrations → Model providers (Office-wide).",
  "systemEntries.runInTerminal": "Run `{command}` in the built-in terminal.",

  // The commit-mode update notice (shared/update-notice.ts). Worded by
  // whichever client renders it, not by the update checker.
  "updateNotice.pill.updateAvailable": "update available",
  "updateNotice.pill.newRelease": "new release",
  "updateNotice.pill.securityUpdate": "security update",
  "updateNotice.pill.mainAhead": "main +{count}",
  "updateNotice.title.newRelease": "New Release Available",
  "updateNotice.title.securityUpdate": "Security Update Available",
  "updateNotice.title.mainAhead": "Newer Commits on main",
  "updateNotice.pill.restartDue": "restart due",
  "updateNotice.title.restartDue": "Restart Due",
  "updateNotice.pill.serverRestartDue": "server restart due",
  "updateNotice.running": "commit {sha}",
  "updateNotice.identity.noLatest": "You're on {running}.",
  "updateNotice.identity.current": "You're on {running} (latest release).",
  "updateNotice.identity.behind": "You're on {running}; {latest} is out.",
  "updateNotice.identity.aheadTagged":
    "You're on {running} (newer than the latest release, {latest}).",
  "updateNotice.identity.aheadUntagged":
    "You're on {running}, past the latest release ({latest}).",
  "updateNotice.identity.unknown":
    "You're on {running}. The latest release is {latest};",
  "updateNotice.drift.beyond.one": "main has {count} commit beyond that.",
  "updateNotice.drift.beyond.other": "main has {count} commits beyond that.",
  "updateNotice.drift.newer.one": "main has {count} newer commit.",
  "updateNotice.drift.newer.other": "main has {count} newer commits.",
  "updateNotice.drift.bleedingEdge.one":
    "main has {count} newer commit if you want the bleeding edge.",
  "updateNotice.drift.bleedingEdge.other":
    "main has {count} newer commits if you want the bleeding edge.",

  // The /isomux-storage report (server/storage-report.ts). The category names
  // are the settings.storage.category.* keys the storage panel already reads.
  "storageReport.heading": "Isomux storage",
  "storageReport.totalWithOutside":
    "**{total} total:** {stateRoot} of office state, plus {outside} in {locations}.",
  "storageReport.totalOnly": "**{total} total**, all of it office state.",
  "storageReport.locationsJoin": " and ",
  "storageReport.measured": "_Measured {age}._",
  "storageReport.columnCategory": "Category",
  "storageReport.columnSize": "Size",
  "storageReport.columnFiles": "Files",
  "storageReport.none": "none",
  "storageReport.totalOfficeState": "Total office state",
  "storageReport.total": "Total",
  "storageReport.outsideNote":
    '_Backups and update snapshots sit outside the office state directory, so they are listed after its subtotal. "none" means that location isn\'t set up on this machine._',
  "storageReport.locations": "_Locations: {paths}._",
  "storageReport.locationOfficeState": "office state",
  "storageReport.locationNotSetUp": "{label} (not set up)",
  "storageReport.ownerOnly":
    "_The per-agent breakdown and the paths are office-owner-only._",
  "storageReport.biggestAgents": "Biggest agents",
  "storageReport.columnAgent": "Agent",
  "storageReport.columnTranscripts": "Transcripts",
  "storageReport.columnAttachments": "Attachments",
  "storageReport.columnSessions": "Sessions",
  "storageReport.columnLastActivity": "Last activity",
  "storageReport.killed": "_(killed)_",
  "storageReport.showing":
    "_Showing the {shown} largest of {total} agents with stored data._",
  "storageReport.nothingDeleted":
    "_Nothing here is deleted automatically. Transcripts and attachments are only removed when an office owner asks for it._",

  // --- S9: the pre-sign-in pages the server renders itself -----------------
  // The claim page, the invite-accept page, the login page and the three
  // error pages of the same flow. No picker (ruling 5): the language comes
  // from the visitor's Accept-Language header, or from their stored
  // preference on the pages that can know them. The common.* keys here are
  // common because two of those pages share the byte-identical string
  // (ruling 15), not because anything outside this flow uses them yet.
  "common.continue": "Continue",
  "common.displayName": "Display name",
  "common.returnToOffice": "Return to office",
  "common.welcomeNewOffice": "Welcome to your new Isomux office",
  "common.titleFirstTimeSetup": "first-time setup",
  "common.titleInvite": "invite",
  "common.ogTitleFirstTimeSetup": "Isomux - first-time setup",
  "preAuth.login.emailLabel": "Email",
  "preAuth.login.emailButton": "Email me a code",
  "preAuth.emailLink.title": "check your email",
  "preAuth.emailLink.heading": "Check your email",
  "preAuth.emailLink.body":
    "If a member of {office} has this email, we sent them a code. It works for 15 minutes.",
  "preAuth.emailLink.back": "Back to sign-in",
  "preAuth.spentLink.askOwner": "Ask the office owner for a new link.",
  "preAuth.spentLink.homeScreen":
    "If Isomux is on your Home Screen, open it and sign in there with your email.",
  "preAuth.spentLink.once": "Each link signs in one browser, once.",
  "preAuth.login.homeScreenApp":
    "Sign-in links open in Safari, not in this app. Open the link in Safari, then remove this icon and add Isomux to your Home Screen again from Safari.",
  "preAuth.login.haveCode": "I have a code",
  "preAuth.emailCode.refused":
    "This code does not work. Type the code from the newest email, or ask for a new one.",
  "preAuth.emailCode.submit": "Sign in",
  "preAuth.emailCode.label": "Code from the email",
  "preAuth.company.button": "Sign in with your company account",
  "preAuth.company.heading": "You are not signed in",
  "preAuth.company.hold":
    "The office couldn't confirm your company account. Sign in again to continue.",
  "preAuth.company.again": "This sign-in is no longer valid. Try again.",
  "preAuth.company.changed":
    "Company sign-in is off, or its settings changed. Try again.",
  "preAuth.company.busy": "Too many sign-ins right now. Try again in a minute.",
  "preAuth.company.unreachable":
    "The office can't reach your company's sign-in service. Try again later.",
  "preAuth.company.notAllowed":
    "Your company account has no access to this office. Ask your IT team.",
  "preAuth.company.unknownPerson":
    "No member of this office has your company account. If you are a member, sign in another way and connect the account in Settings. If you can't, or if you are new, ask an office owner.",
  "preAuth.company.waiting":
    "No member of this office has your company account. The office owners now see that you tried to sign in. Sign in again when an owner has let you in. If you are a member already, you can also sign in another way and connect the account in Settings.",
  "preAuth.company.noSeat":
    "This office has no free seat on its enterprise license. Ask an office owner.",
  "preAuth.company.seatRefused":
    "This office cannot add members right now. Ask an office owner.",
  "preAuth.company.setUp":
    "Company sign-in is not set up correctly. Tell an office owner.",
  "preAuth.company.records":
    "The office can't read its sign-in records. Tell an office owner.",
  "preAuth.company.notSaved":
    "The office couldn't save your sign-in. Try again, or tell an office owner.",
  "preAuth.company.conflictHeading": "You are signed in as {current}",
  "preAuth.company.conflictBody": "To sign in as {other}, sign out first.",
  "preAuth.login.title": "sign in",
  "preAuth.login.openInvite": "Open an invite link to sign in on this device.",
  "preAuth.login.alreadySignedIn":
    "Already signed in elsewhere? Create invite links for your other devices in Settings.",
  "preAuth.login.askOwner": "Otherwise, ask the office owner for one.",
  "preAuth.login.ownerLockedOut": "Office owner and locked out?",
  "preAuth.login.ownerCommand":
    "Run this as root on this machine to get a sign-in link:",
  "preAuth.login.noOwner": "No office owner has been set up yet.",
  "preAuth.login.claimHere": "Open {link} to claim ownership.",
  "preAuth.login.claimHereLink": "this office's home page",
  "preAuth.login.sshHint":
    "If you're trying to reach this office from another machine, you'll need to SSH-tunnel first (the claim form is only reachable from loopback). The server's startup log spells out the exact {command} command.",
  "preAuth.claim.intro":
    "You're the first person to claim this office. Pick a display name; it'll appear next to anything you say.",
  "preAuth.claim.ogDescription": "Claim ownership of a new Isomux office.",
  "preAuth.claim.errorOwnerExists":
    "An office owner already exists. Refresh and sign in with an invite link instead.",
  "preAuth.claim.errorName":
    "Please pick a display name (letters, numbers, spaces, periods, hyphens, apostrophes, or underscores).",
  "preAuth.claim.keyLabel": "Setup key",
  "preAuth.claim.keyFromFile":
    "The server printed a link with this key when it started. The key is also in {path} on the server.",
  "preAuth.claim.keyFromEnv":
    "Use the value of {name} from this office's deployment settings.",
  "preAuth.claim.keyFromRender":
    "Render made it at deploy time. Find {name} in the service's Environment settings.",
  "preAuth.claim.keyFromContainer":
    "Use the value of {name} set for this container. With the AWS Compose setup, it is in {file}.",
  "preAuth.claim.errorKey": "The setup key is missing or wrong.",
  "preAuth.claim.errorTooManyTries":
    "Too many wrong setup keys. Try again in a minute.",
  "preAuth.invite.titleAccept": "accept invite",
  "preAuth.invite.heading": "Open your Isomux invite",
  "preAuth.invite.headingNamed":
    "Open your invite to the Isomux office: {office}",
  "preAuth.invite.clickHint":
    "Clicking the button below will sign you in on this device.",
  "preAuth.invite.accept": "Accept and continue",
  "preAuth.invite.errorName": "Please pick a display name.",
  "preAuth.invite.ogTitleAccept": "Isomux - accept invite",
  "preAuth.invite.ogDescriptionSetup":
    "Open this link to claim ownership of an Isomux office.",
  "preAuth.invite.ogDescriptionAccept":
    "Open this link to sign in to an Isomux office on this device.",
  "preAuth.inApp.title": "This link opened inside another app.",
  "preAuth.inApp.once": "A sign-in here works only once.",
  "preAuth.inApp.steps": "Copy the link and open it in your normal browser.",
  "preAuth.inApp.copy": "Copy link",
  "preAuth.inApp.anyway": "Sign in here anyway",
  "preAuth.inviteError.heading": "Invite unavailable",
  "preAuth.inviteError.consumed": "This invite has already been used.",
  "preAuth.inviteError.expired": "This invite has expired.",
  "preAuth.inviteError.roleMismatch":
    "This invite can't be accepted because the existing member has a different role. Ask an office owner to mint a new invite.",
  "preAuth.inviteError.ownerExists":
    "An office owner already exists. Bootstrap invites stop working once the office has been claimed.",
  "preAuth.inviteError.seatsFull":
    "This office has no free seat on its enterprise license. Ask an office owner.",
  "preAuth.inviteError.seatRefused":
    "This office cannot add members right now. Ask an office owner.",
  "preAuth.inviteError.generic": "This invite is no longer valid.",
  "preAuth.inviteError.askOwner": "Ask the owner to re-activate it",
  "preAuth.confirmEmail.heading": "Confirm your sign-in email",
  "preAuth.confirmEmail.body":
    "Confirm {address} as the sign-in email of {member}.",
  "preAuth.confirmEmail.button": "Confirm",
  "preAuth.confirmEmail.signInButton": "Confirm and sign in",
  "preAuth.confirmEmail.doneHeading": "Email confirmed",
  "preAuth.confirmEmail.done":
    "{address} is now the sign-in email of {member}.",
  "preAuth.confirmEmail.title": "confirm email",
  "preAuth.confirmLinkError.expired": "Confirmation link expired",
  "preAuth.confirmLinkError.consumed": "Confirmation link already used",
  "preAuth.confirmLinkError.notFound": "Confirmation link no longer valid",
  "preAuth.confirmEmail.signInFirstHeading": "Sign in first",
  "preAuth.confirmEmail.signInFirstBody":
    "To confirm {address}, sign in to the office, then open this link again.",
  "preAuth.confirmEmail.conflictHeading": "This link is for a different member",
  "preAuth.confirmEmail.conflictBody":
    "You are signed in as {current}. Open this link in a browser signed in as {invitee}.",
  "preAuth.inviteRenewal.heading": "Request sent",
  "preAuth.inviteRenewal.sent":
    "The owner got your request. When they re-enable the invite, open the same link again.",
  "preAuth.inviteRenewal.noOwnerHeading": "Request not sent",
  "preAuth.inviteRenewal.noOwner": "No owner can answer now. Try again later.",
  "preAuth.conflict.heading": "This invite is for a different member",
  "preAuth.conflict.body":
    "You are signed in as {current}. This invite is for {invitee}: open it on their device or in a separate browser profile.",
  "preAuth.signOutBlocked.title": "sign out blocked",
  "preAuth.signOutBlocked.heading": "Sign out blocked",
  "preAuth.signOutBlocked.lastOwnerSession":
    "Sign out refused: this is the last active office-owner session. Mint an additional invite for yourself and accept it on another device first, then retry.",
  "demo.banner.short": "This is a demo. Get your own office at {site}",
  "demo.banner.long":
    "This is a demo office. Get your own, with Claude, Codex, and others, at {site}",
  "demo.overview.click": "Click a room to open it",
  "demo.overview.tap": "Tap a room to open it",
  "demo.reply":
    "This is a demo - your message was not actually sent to Claude. To use Isomux for real, follow the setup instructions at [isomux.com](https://isomux.com).",
  "demo.receptionistReply":
    "Welcome to the lobby. In a real office I answer questions about Isomux and about this office. This is a demo, so nothing was sent to a model.",
  // Settings → You → Notifications (server/pager-settings.ts) and the delivery
  // failure classes (server/pager-delivery.ts).
  "notifications.devices": "Devices",
  "notifications.whatRings": "What rings on them",
  "notifications.whatRingsTheirs": "What rings on {member}'s devices",
  "notifications.off": "Off",
  "notifications.once": "Only the first while you are away",
  "notifications.onceTheirs": "Only the first while they are away",
  "notifications.pages": "Pages",
  "notifications.pagesHint": "An agent or the office needs you now.",
  "notifications.pagesHintTheirs": "An agent or the office needs them now.",
  "notifications.repeatEvery": "Repeat every {count} min",
  "notifications.repeatHourly": "Repeat every hour",
  "notifications.repeatEveryHours": "Repeat every {count} hours",
  "notifications.repeatNever": "Do not repeat",
  "notifications.discord": "Also to Discord",
  "notifications.discordSetUp": "Set up",
  "notifications.discordChange": "Change",
  "notifications.discordLocked": "An office owner can set this up.",
  "notifications.discordLockedOn": "Set up. An office owner can change it.",
  "notifications.asks": "Inbox asks",
  "notifications.asksHint":
    "An agent asks you something or waits for your permission. Rings after 2 minutes, if you have not seen it.",
  "notifications.asksHintTheirs":
    "An agent asks them something or waits for their permission. Rings after 2 minutes, if they have not seen it.",
  "notifications.asksEvery": "Every ask",
  "notifications.asksUrgent": "Only P0 asks and permission questions",
  "notifications.asksThen":
    "Then silent until you open the Inbox, for 4 hours at most. P0 asks always ring.",
  "notifications.asksThenTheirs":
    "Then silent until they open the Inbox, for 4 hours at most. P0 asks always ring.",
  "notifications.messages": "Messages from members",
  "notifications.messagesHint": "1:1 chats.",
  "notifications.messagesEvery": "Every message",
  "notifications.messagesThen":
    "Then silent until you open the chat, for 4 hours at most.",
  "notifications.answers": "Agents' answers",
  "notifications.answersHint":
    "To your own messages. Silent while you use that chat.",
  "notifications.answersEvery": "Every answer",
  "notifications.answersThen":
    "Then silent until you open Isomux, for 4 hours at most.",
  "notifications.answersRooms":
    "Each switch is the room's Push level in Rooms.",
  "pager.settings.webhook": "Webhook URL",
  "pager.settings.webhookHint":
    "In Discord: the channel's settings → Integrations → Webhooks → New Webhook → Copy Webhook URL.",
  "pager.settings.webhookNone": "Not set.",
  "pager.settings.webhookRemove": "Remove webhook",
  "pager.settings.userId": "User ID",
  "pager.settings.userIdHint":
    "Pages mention you, so Discord notifies you. In Discord: User Settings → Advanced → Developer Mode, then right-click your name (long-press on a phone) → Copy User ID.",
  "pager.settings.userIdHintTheirs":
    "Pages mention {member}, so Discord notifies them. In Discord: User Settings → Advanced → Developer Mode, then right-click {member}'s name (long-press on a phone) → Copy User ID.",
  "pager.settings.phoneHint":
    "On your phone, keep Discord notifications on for this server, at least for @mentions.",
  "pager.settings.webhookSaved": "Saved",
  "pager.settings.saved": "Saved.",
  "pager.settings.loadFailed": "Could not load the notification settings.",
  "pager.settings.test": "Send test page",
  "pager.settings.testSent": "Test page sent.",
  "pager.settings.testFailed": "Test page not sent: {reason}.",
  "pager.failure.noWebhook": "Discord not set up",
  "pager.failure.http4xx": "Discord rejected the page",
  "pager.failure.http5xx": "Discord error",
  "pager.failure.rateLimited": "Discord rate limit",
  "pager.failure.network": "Discord unreachable",
  // The Discord message around the page's own title (server/pager-delivery.ts).
  "pager.discord.stillOpen": "Still open: {title}",
  "pager.discord.resolved": "Resolved: {title}",
  "pager.discord.test": "Test page from Isomux.",
  // The desktop chat sidebar (ui/components/ChatSidebar.tsx).
  "sidebar.label": "Rooms and agents",
  "sidebar.office": "Office",
  "sidebar.newAgentIn": "New agent in {room}",
  "sidebar.newAgentInBack": "New agent in the back room of {room}",
  "sidebar.hide": "Hide sidebar",
  "sidebar.show": "Show sidebar",
  "sidebar.pinned": "Pinned",
  "sidebar.recent": "Recent",
  "sidebar.pin": "Pin to sidebar",
  "sidebar.unpin": "Unpin from sidebar",
  "sidebar.showRoom": "Show room",
  "sidebar.roomSettings": "Room settings",
  "sidebar.officeSettings": "Office settings",
  "sidebar.agentSettings": "Agent settings",
  "sidebar.search": "Search agents and members",
  "sidebar.searchNone": "No matches",
  // What the phone app shares to this office (ui/components/AppShareSheet.tsx).
  "appShare.title": "Share with an agent",
  "appShare.search": "Search agents",
  "appShare.noAgents": "No agents you can message",
  "sidebar.resize": "Drag to resize. Double-click to reset.",
  // The Inbox and its nav entry (ui/components/InboxView.tsx).
  "nav.inbox": "Inbox",
  "nav.inboxShortcut": "Inbox (i)",
  "nav.inboxOpenCount.one": "Inbox (i): {count} open item",
  "nav.inboxOpenCount.other": "Inbox (i): {count} open items",
  // A push device's last failed send (ui/components/PushDevicesBlock.tsx).
  "pager.delivery.failed": "Last send failed: {reason}",
  "apiCall.pagerSettings.read": "Read pager settings",
  "apiCall.pagerSettings.save": "Save pager settings",
  "apiCall.pagerSettings.test": "Send test page",
  "apiCall.voice.status": "Read voice key status",
  "apiCall.voice.transcribe": "Transcribe a recording",
  "apiCall.voice.speak": "Read text aloud",
  "apiCall.memberVoice.read": "Read voice settings",
  "apiCall.memberVoice.save": "Save voice settings",
  "apiCall.officeVoice.read": "Read the office's voice default",
  "apiCall.officeVoice.save": "Save the office's voice default",
  "push.test": "Test notification from Isomux.",
  "push.turnEnd.title": "{agent} finished",
  "push.permission.title": "{agent} waits for your permission",
  "push.ask.more": "+{count} more",
  "push.settings.switch": "Notifications on this device",
  "push.settings.test": "Send test notification",
  "push.settings.testSent": "Test notification sent.",
  "push.settings.testFailed": "Test notification not sent: {reason}.",
  "push.settings.iosInstall":
    "On iPhone and iPad, add Isomux to the Home Screen and open it from there.",
  "push.settings.unsupported": "This browser cannot show push notifications.",
  "push.settings.blocked":
    "Notifications for Isomux are blocked in this browser's settings.",
  "push.settings.blockedInApp":
    "Notifications for Isomux are off in this phone's settings.",
  "push.settings.noGoogle":
    "This phone has no Google Play services, which notifications need.",
  "push.settings.noAnswer": "Google did not answer. Try again.",
  "push.settings.refused":
    "Google refused notifications for this app. Try Chrome on this phone instead.",
  "push.settings.failed": "Could not change notifications on this device.",
  "push.settings.thisDevice": "this device",
  "push.settings.inApp": "{device} (app)",
  "push.settings.inBrowser": "{device} (browser)",
  "push.settings.turnOff": "Turn off",
  "push.settings.twice": "If it is this phone, each notification rings twice.",
  "push.settings.addDevice": "To add a device, open this page on it.",
  "push.settings.unnamed": "Unnamed device",
  "push.failure.gone": "subscription expired",
  "push.failure.rejected": "the push service rejected it",
  "push.failure.unreachable": "push service unreachable",
  "apiCall.pushDevices.list": "List notification devices",
  "apiCall.pushDevices.add": "Turn on device notifications",
  "apiCall.pushDevices.remove": "Remove notification device",
  "apiCall.pushDevices.test": "Send test notification",
  "common.skills": "Skills",
  "skills.engine": "Engine",
  "skills.search": "Search skills",
  "skills.new": "New skill",
  "skills.group.user": "User skills",
  "skills.group.project": "Project skills",
  "skills.group.plugin": "Plugin skills",
  "skills.group.isomux": "Built into Isomux",
  "skills.source.user": "User",
  "skills.source.project": "Project",
  "skills.source.plugin": "Plugin",
  "skills.source.isomux": "Built-in",
  "skills.readOnly": "Read-only",
  "skills.readOnly.isomux": "Built into Isomux. Read-only.",
  "skills.readOnly.plugin": "Installed by the {plugin} plugin. Read-only.",
  "skills.uses.one": "{count} use",
  "skills.uses.other": "{count} uses",
  "skills.noDescription": "No description.",
  "skills.notUsed": "Does not run",
  "skills.shadowed":
    "Does not run on {engine}. A skill with the same name comes first:",
  "skills.field.project": "Project",
  "skills.field.alias": "Also runs as",
  "skills.field.engines": "Runs on",
  "skills.delete.title": "Delete /{name}?",
  "skills.delete.folder":
    "This deletes the skill folder, including scripts and resources. Links are removed; their targets remain.",
  "skills.delete.command":
    "This deletes the command file. If it is a link, its target remains.",
  "skills.delete.stale": "The file changed. Reopen it before deleting.",
  "skills.delete.failed": "Could not delete the skill.",
  "apiCall.skills.delete": "Delete a skill",
  "skills.commands": "Commands",
  "skills.commands.note": "These commands are built in, not skills.",
  "skills.commands.search": "Search commands",
  "skills.allAgents": "All agents",
  "skills.invalid.frontmatter":
    "Start the file with YAML front matter between --- lines.",
  "skills.invalid.unclosed": "Close the YAML front matter with a --- line.",
  "skills.invalid.yaml": "The front matter contains invalid YAML.",
  "skills.invalid.mapping": "The front matter must contain YAML fields.",
  "skills.invalid.name": "Add a nonempty name field with a text value.",
  "skills.invalid.description":
    "Add a nonempty description field with a text value.",
  "skills.view.source": "SKILL.md",
  "skills.view.preview": "Preview",
  "skills.select": "Select a skill to read its SKILL.md.",
  "skills.empty": "No skills match.",
  "skills.backToList": "All skills",
  "skills.loadFailed": "Could not load the skills.",
  "skills.readFailed": "Could not read this skill.",
  "skills.saveStale":
    "Not saved: the file changed on disk after you opened it. Copy your edit, then reload.",
  "skills.saveDeleted": "Not saved: the file was deleted on disk.",
  "skills.reload": "Reload",
  "skills.create.title": "New skill",
  "skills.create.nameHint": "Lowercase letters, digits and hyphens.",
  "skills.create.invalidName":
    "Use lowercase letters, digits and single hyphens, up to 64 characters.",
  "skills.create.description": "Description",
  "skills.create.descriptionHint":
    "One line. Agents read it to decide when to use the skill.",
  "skills.create.invalidDescription":
    "Write the description on one line, up to 1024 characters.",
  "skills.create.instructions": "Instructions",
  "skills.create.instructionsPlaceholder":
    "What the agent does when someone runs this skill.",
  "skills.create.agentHint":
    "You can ask your agents to create skills for you.",
  "skills.create.allAgents": "All agents can use this skill.",
  "skills.create.where": "Saved as {path}",
  "skills.create.exists": "A skill with this name exists.",
  "skills.create.failed": "Could not create the skill.",
  "skills.create.submit": "Create",
  "apiCall.skills.list": "List skills",
  "apiCall.skills.read": "Read a skill",
  "apiCall.skills.save": "Save a skill",
  "apiCall.skills.create": "Create a skill",
  "appWidget.appChanged": "App changed",
  "appWidget.reload": "Reload",
  "appWidget.title": "Chat with {agentName}",
  "appWidget.notice": "Shared with members of the agent's room.",
  "appWidget.windowsHint":
    "To share a screenshot: press Win+Shift+S, then paste it here.",
  "appWidget.macHint":
    "To share a screenshot: press Shift+Command+4, then drag it here.",
  "appWidget.genericHint":
    "To share a screenshot: take one, then paste or attach it here.",
  "appWidget.attach": "Attach image",
  "appWidget.direct": "Open without chat",
  "appWidget.openFullChat": "Open full chat",
  "appWidget.backToOffice": "Back to office",
  "appWidget.unavailable": "Chat is unavailable.",
  "appWidget.install": "Install as app",
  "appWidget.installInBrowser": "To install, open this page in your browser.",
  "appWidget.copyLink": "Copy link",
  "appWidget.getSignInLink": "Get a sign-in link",
  "appWidget.installSteps.safari":
    "Tap Share {share} in the toolbar or the address bar (it can be under {more}), then Add to Home Screen {add}. If you do not see it, scroll down or tap View More.",
  "appWidget.installSteps.chrome":
    "Tap Share {share} on the right of the address bar, then Add to Home Screen {add}. If you do not see it, scroll down or tap Edit Actions.",
  "appWidget.installSteps.menu":
    "In the browser menu, tap Share {share}, then Add to Home Screen {add}. If you do not see it, scroll down or tap Edit Actions.",
  "appWidget.installConfirm": "Install {appName}",
  "officeInstall.notice": "Isomux works better as an app.",
  "officeInstall.noticeSteps": "Isomux works better as an app. {steps}",
  "officeInstall.install": "Install",
  // The phone app's first screen (mobile/web/first-screen.ts).
  "mobile.addressLabel": "Your office's address or sign-in link",
  "mobile.continue": "Continue",
  "mobile.scan": "Scan a QR code",
  "mobile.scan.where":
    "Scan the code that your office shows on another device, at Settings → You → New device.",
  "mobile.scan.noCamera":
    "Isomux cannot use the camera. Allow it in your phone's settings, or cancel and type the address.",
  "mobile.demo": "Look around a demo office",
  "mobile.demo.close": "Leave the demo",
  "mobile.looking": "Looking for the office…",
  "mobile.cancel": "Cancel",
  "mobile.open": "Open",
  "mobile.opening": "Opening…",
  "mobile.otherOffice": "Use another address",
  "mobile.offices": "Offices",
  "mobile.call.leave": "Hang up and leave?",
  "mobile.call.end": "Hang up",
  "mobile.call.channel": "Calls",
  "mobile.push.ask": "Show notifications from {address}?",
  "mobile.push.allow": "Allow",
  "mobile.push.channel": "Messages",
  "mobile.push.unreadable": "New message in Isomux",
  "mobile.push.nothing": "Nothing new in Isomux",
  "mobile.push.more": "New messages in Isomux: {count}",
  "mobile.push.reopen": "Open Isomux to keep getting notifications",
  // What the person shares from another app (ShareActivity on Android, ShareExtension on the iPhone).
  "mobile.share.copying": "Preparing…",
  "mobile.share.office": "Choose an office",
  "mobile.share.failed":
    "Isomux did not get what you shared. Save it as a file on this phone, then share the file.",
  "mobile.share.many": "You can share up to {count} files at a time.",
  "mobile.share.tooOld":
    "This office runs an older Isomux that cannot take what you share. Ask the office owner to update it, then share again.",
  "mobile.share.waits": "What you shared goes to the office that you open.",
  "mobile.share.openApp": "Not sent yet. Open Isomux to choose the agent.",
  // A file that the person saves from an office.
  "mobile.file.saving": "Saving to Downloads…",
  "mobile.file.saved": "Saved to Downloads.",
  "mobile.file.failed":
    "File not saved. Check the connection and your phone's free space.",
  "mobile.company.address":
    "Company sign-in works only at {address}. Tap Add an office in your list of offices, enter that address, and sign in there.",
  // How the person attaches something, on Android.
  "mobile.attach.photo": "Take a photo",
  "mobile.attach.file": "Choose a file",
  "mobile.attach.noCamera":
    "Isomux cannot use the camera. Allow it in your phone's settings.",
  "mobile.addOffice": "Add an office",
  "mobile.remove": "Remove",
  "mobile.removeAsk": "Remove this office?",
  "mobile.removeSignsOut": "You will be signed out of it on this phone.",
  "mobile.error.notRemoved": "This office was not removed. Try again.",
  "mobile.error.invalid":
    "Enter an office address, such as office.example.com.",
  "mobile.error.needsHttps": "Use an address that starts with https://.",
  "mobile.error.notOffice": "There is no Isomux office at that address.",
  "mobile.error.unreachable":
    "That address doesn't answer. If your office is on Tailscale, check that Tailscale is on.",
  "mobile.noOffice":
    "No office yet? It runs on your own server or your company's.",
  "mobile.guide": "Set one up on a Linux computer",
  "mobile.privacy": "Privacy policy",
  "mobile.consent.agree": "Agree",
  "mobile.consent.decline": "Not now",
  "mobile.consent.office.title": "Who gets what you send",
  "mobile.consent.office.server":
    "What you write, say or send in an office goes to the office's server, not to Isomux LLC. The people who run the server can read it.",
  "mobile.consent.office.companies":
    "The server sends it on to the AI companies that the office uses, for example Anthropic, OpenAI or Google.",
  "mobile.consent.voice.title": "Who gets your voice",
  "mobile.consent.voice.text":
    "In a call, the sound goes from this phone straight to Google. When you dictate a message with the phone's built-in mic, it can go to {company}. If you pick Google or OpenAI for the mic, it goes to the office's server, and from there to them.",
  "mobile.report.title": "Report AI content",
  "mobile.report.about":
    "This goes to Isomux, the maker of this app, not to your office. If you want an answer, add your email address.",
  "mobile.report.label": "What did an agent write or do?",
  "mobile.report.send": "Send",
  "mobile.report.sending": "Sending…",
  "mobile.report.notSent":
    "The report was not sent. Try again later, or write to llc@isomux.com.",
  "mobile.report.sent": "The report was sent. Thank you.",
  "mobile.report.close": "Close",
} as const satisfies Record<string, string>;

export type MessageKey = keyof typeof en;

/** A complete translation: every English key, each with a string. */
export type Catalog = Record<MessageKey, string>;
