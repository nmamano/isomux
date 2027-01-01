// Simplified Chinese. Policy document titles stay English.
import type { Catalog } from "./en";

export const zh: Catalog = {
  "common.signOut": "退出登录",
  "common.backToOffices": "你的办公室",
  "common.continueToPayment": "继续付款",
  "common.openOfficeAndSignIn": "打开办公室并登录",
  "language.label": "语言",
  "home.officeHeading": "你的办公室",
  "home.ready": "就绪",
  "home.notReady": "尚未就绪",
  "home.ended": "已删除",
  "home.poweredOff": "已关机",
  "home.viewOffice": "查看办公室",
  "home.newOffice": "新建办公室",
  "home.noOffice": "还没有办公室。<link>设置一个</link>。",
  "nav.offices": "办公室",
  "nav.menu": "菜单",
  "signIn.heading": "登录",
  "signIn.google": "使用 Google 继续",
  "signIn.subheading": "以设置或管理你的办公室",
  "signIn.planSubheading": "请先登录或创建账户。",
  "signIn.newHere": "第一次来？<link>查看套餐</link>",
  "signIn.enterpriseSubheading":
    "以获取或管理你的 Isomux for Enterprise 许可证",
  "signIn.enterpriseStepSignIn": "登录",
  "signIn.enterpriseStepAgreement": "选择席位并签署协议",
  "signIn.enterpriseStepOffices": "将账户页面上的密钥粘贴到每个办公室",
  "signIn.or": "或",
  "signIn.emailLabel": "电子邮箱",
  "signIn.emailSubmit": "通过邮件发送登录链接",
  "signIn.emailSent":
    "我们已向 {email} 发送登录链接。该链接只能使用一次，{minutes} 分钟内有效。",
  "signIn.emailAnother": "使用其他邮箱",
  "signIn.emailInvalid": "请输入一个电子邮箱地址。",
  "signIn.emailUnavailable":
    "由于我们这边的问题，邮件登录暂时无法使用。请稍后再试，或写信至 {support}。",
  "signIn.emailFailed": "无法发送邮件。请稍后重试。",
  "signIn.linkFailed": "该登录链接已过期或已被使用。请重新获取。",
  "signIn.googleAccountRefused":
    "你的账户已移除 Google 登录。请通过邮件链接登录。",
  "signIn.linkHeading": "登录",
  "signIn.linkSignInAs": "以 {email} 身份登录",
  "signIn.linkInvalid": "此登录链接无效。<signin>重新获取</signin>。",
  "signIn.mailSubject": "你的 Isomux 登录链接",
  "signIn.mailIntro": "打开此链接登录 Hosted Isomux：",
  "signIn.mailIntroEnterprise": "打开此链接登录 Isomux for Enterprise：",
  "signIn.mailNote":
    "该链接只能使用一次，{minutes} 分钟内有效。如果不是你本人请求的，请忽略此邮件。",
  "home.account": "账户",
  "account.heading": "账户",
  "account.email": "电子邮箱",
  "account.newEmailLabel": "新电子邮箱",
  "account.changeEmailSubmit": "发送确认链接",
  "account.changeEmailSent":
    "我们已向 {email} 发送链接。请在 {minutes} 分钟内打开以确认。",
  "account.changeEmailUnchanged": "这已经是你的电子邮箱。",
  "account.changeEmailTaken": "另一个账户正在使用此电子邮箱。",
  "account.changeEmailUnavailable":
    "由于我们这边的问题，暂时无法更改电子邮箱。请稍后再试，或写信至 {support}。",
  "account.googleHeading": "Google 登录",
  "account.googleOn": "你也可以使用 Google 登录。",
  "account.googleRemove": "移除 Google 登录",
  "account.googleRemoveNote": "移除后，请通过发送到 {email} 的链接登录。",
  "account.googleRemoved": "已移除 Google 登录。",
  "account.googleRemoveFailed": "无法移除 Google 登录。请稍后重试。",
  "apps.heading": "有访问权限的应用",
  "apps.scopeRead":
    "可以查看你的账户、你的办公室及其状态，以及你的企业版许可证",
  "apps.scopeOffices": "可以重启你的办公室，并准备由你确认的变更",
  "apps.scopeLicense":
    "可以重命名和移除你的许可证下的办公室，并准备由你确认的变更",
  "apps.connected": "连接于 {date}",
  "apps.lastUsed": "上次使用于 {date}",
  "apps.revoke": "撤销",
  "apps.revokeConfirm": "撤销访问权限",
  "apps.revokeCancel": "取消",
  "apps.revokeFailed": "无法撤销访问权限。请刷新页面后重试。",
  "consent.heading": "连接 {app}",
  "consent.from": "来自 {host}",
  "consent.asks": "{app} 想要使用你的 Isomux Cloud 账户（{email}）。它可以：",
  "consent.scopeRead": "查看你的账户、你的办公室及其状态，以及你的企业版许可证",
  "consent.cannot": "它不能更改任何内容。你可以在账户页面撤销它的访问权限。",
  "consent.scopeOffices":
    "重启你的办公室，并准备新办公室、取消或账单变更，由你在此确认",
  "consent.cannotMore":
    "它不能更改其他任何内容。你可以在账户页面撤销它的访问权限。",
  "consent.scopeLicense":
    "重命名和移除你的许可证下的办公室，并准备新的许可证或席位变更，由你在此确认",
  "consent.allow": "允许",
  "consent.deny": "拒绝",
  "consent.failed": "操作未成功。请重试。",
  "consent.badRequest": "此连接请求无效。请返回应用重新连接。",
  "consent.signIn": "登录以连接 {app}。",
  "consent.signInButton": "登录",
  "account.confirmHeading": "更改电子邮箱",
  "account.confirmButton": "将电子邮箱更改为 {email}",
  "account.confirmDone": "你的电子邮箱现在是 {email}。",
  "account.confirmFailed": "暂时无法更改你的电子邮箱。请稍后重试。",
  "account.linkInvalid": "此链接无效。<account>重新获取</account>。",
  "account.linkFailed": "此链接已过期或已被使用。<account>重新获取</account>。",
  "account.confirmSignIn":
    "请<signin>登录</signin>提出此更改的账户，然后重新打开邮件中的链接。",
  "account.confirmOtherAccount":
    "你登录的是另一个账户。请<signin>登录</signin>提出此更改的账户，然后重新打开邮件中的链接。",
  "account.mailSubject": "确认你的新 Isomux 电子邮箱",
  "account.mailIntro": "打开此链接，将此地址设为你的 Hosted Isomux 电子邮箱：",
  "account.noticeSubject": "你的 Isomux 电子邮箱已更改",
  "account.noticeBody":
    "你的 Hosted Isomux 电子邮箱现在是 {email}。如果这不是你本人操作的，请写信至 {support}。",
  "signup.heading": "设置办公室",
  "signup.continue": "继续注册",
  "signup.changeNameOrPlan": "选择其他名称或套餐",
  "signup.officeName": "办公室名称",
  "signup.addressPreview":
    "办公室地址将为 <name>{hostname}</name>。设置后无法更改。",
  "signup.choosePlan": "选择办公室",
  "signup.taxNote": "付款时可能会加收税费，价格也可能以你的货币显示。",
  "signup.planChangeNote": "目前尚不支持在注册后更改套餐。",
  "signup.couponLabel": "优惠码（可选）",
  "signup.couponHint": "如果收到了优惠码，请在此输入。",
  "signup.keyLabel": "保存服务器管理员密钥",
  "signup.keyNote":
    "此密钥用于访问整个服务器，而不仅是 Isomux 办公室。以管理员身份安装软件、管理或修复服务器时都需要此密钥。它在浏览器本地生成，仅向你显示。请将其保存在只有你能访问的位置。设置后，我们会移除自己的服务器访问权限，因此之后无法生成新密钥。",
  "signup.keyHowTo":
    "<label>使用方法：</label>这是 SSH 私钥。聊天机器人可以指导你通过终端使用它访问服务器，本地计算机上运行的智能体也可以用它代为访问服务器。",
  "signup.keyHide": "隐藏",
  "signup.keyReveal": "显示",
  "signup.keyCopy": "复制",
  "signup.keyCopied": "已复制",
  "signup.keyDownload": "下载私钥",
  "signup.keySaved": "我已保存",
  "signup.cryptoError":
    "浏览器无法在此页面上创建服务器管理员密钥。请使用当前版本的浏览器，通过 HTTPS 打开此页面后重试。",
  "signup.clipboardError": "无法复制密钥。请点击“显示”后手动复制。",
  "signup.checkoutError": "暂时无法打开付款页面。请稍后重试。",
  "signup.refusedError": "无法继续注册。请重新加载页面后重试。",
  "policy.notice":
    "付款前，请阅读 <terms>Terms of Service</terms>、<privacy>Privacy Policy</privacy> 和 <refund>Refund Policy</refund>。",
  "plan.priceLine": "{amount}/{period}",
  "plan.amount.usd": "{amount}\u00a0USD",
  "plan.amount.eur": "€{amount}",
  "plan.period.month": "月",
  "plan.nameAndPrice": "{plan}，{price}",
  "steps.labelWaitingForPayment": "正在等待付款",
  "steps.labelCreateInstance": "正在订购服务器",
  "steps.labelWaitForAddress": "正在等待服务器地址",
  "steps.labelWaitForSsh": "正在等待服务器响应",
  "steps.labelFirstContact": "正在保护我们的临时访问权限",
  "steps.labelInstallCustomerKey": "正在安装你的 SSH 密钥",
  "steps.labelArmRevocation": "正在设置访问权限到期定时器",
  "steps.labelWaitForPackageManager": "正在等待服务器的软件包管理器",
  "steps.labelSetDns": "正在设置办公室地址",
  "steps.labelRunInstaller": "正在安装 Isomux",
  "steps.labelRestartForUpdates": "正在完成服务器更新",
  "steps.labelVerifyHttps": "正在通过 HTTPS 检查办公室",
  "steps.labelMintInvite": "正在准备所有者邀请",
  "steps.labelRevokeAccess": "正在移除我们的访问权限",
  "steps.labelPowerOff": "正在暂停办公室",
  "steps.labelReboot": "正在重启服务器",
  "steps.labelPowerOn": "正在恢复办公室",
  "steps.labelExpireCheckout": "正在关闭未完成的恢复付款",
  "steps.labelCancelAsset": "正在向提供方取消服务器",
  "steps.labelRemoveDns": "正在移除办公室地址",
  "steps.labelRepointDns": "正在更新办公室地址",
  "steps.labelPaymentNotice": "正在邮件通知删除日期",
  "steps.labelPaymentReminder": "正在邮件提醒删除日期",
  "stepState.waiting": "未开始",
  "stepState.active": "进行中",
  "stepState.checking": "正在检查",
  "stepState.done": "已完成",
  "stepState.failed": "失败",
  "office.duration.hours.one": "{count} 小时",
  "office.duration.hours.other": "{count} 小时",
  "office.duration.minutes.one": "{count} 分钟",
  "office.duration.minutes.other": "{count} 分钟",
  "office.duration.seconds.one": "{count} 秒",
  "office.duration.seconds.other": "{count} 秒",
  "office.runningFor": "已运行 {spoken}",
  "office.took": "，耗时 {spoken}",
  "office.navLabel": "办公室导航",
  "office.completePayment": "完成付款后开始订购服务器。",
  "office.paymentOver":
    "此办公室的付款页面已过期。<link>重新设置办公室</link>。",
  "office.openOffice": "打开办公室",
  "office.setupTime.addKey":
    "设置通常需要约 10 分钟。关闭此页面前，请先添加你的密钥。",
  "office.setupTime.canClose":
    "设置通常需要约 10 分钟。你可以关闭此页面，到时再回来获取邀请。",
  "office.progressHeading": "进度",
  "office.otherWorkHeading": "此办公室的其他工作",
  "office.gettingInHeading": "进入办公室",
  "office.sshAccess": "SSH 访问命令：<cmd>{command}</cmd>",
  "office.sshKeyPath": "私钥文件路径",
  "office.sshKeyNote": "私钥就是你为此办公室保存的服务器管理员密钥。",
  "serverKey.heading": "服务器管理员密钥",
  "serverKey.once": "此操作只能进行一次，请先确认你已保存密钥文件。",
  "serverKey.save": "将此密钥添加到我的服务器",
  "serverKey.saving": "正在保存...",
  "serverKey.failed":
    "无法确认密钥是否已保存。请稍后重试；你下载的密钥不会改变。",
  "serverKey.deadline":
    "请在 {date} 之前完成。此后将无法添加密钥，也无法打开此办公室。",
  "serverKey.installing": "密钥已保存。",
  "serverKey.installed": "密钥已在你的服务器上。",
  "serverKey.foreign":
    "已有另一个页面为此办公室保存了密钥。只有那个页面的密钥文件有效。如果你从本页面下载过密钥文件，请将其删除。",
  "serverKey.missed":
    "设置此办公室访问权限的时间已过，且办公室没有管理员密钥。还没有人打开过此办公室，因此不会丢失任何工作。请发送邮件至 <mail>{address}</mail>，我们会帮助你设置新的办公室。",
  "office.notAnswering": "没有响应",
  "office.attention.seen": "（我们已看到）",
  "office.attention.down.heading": "你的办公室没有响应",
  "office.attention.setup.heading": "我们需要检查设置",
  "office.attention.problem.heading": "我们需要检查你的办公室",
  "office.attention.downSince": "开始时间",
  "office.attention.toldAt": "我们收到通知的时间",
  "office.attention.restartedAt": "上次重启",
  "office.attention.emailAfter": "在此时间之后联系我们",
  "office.attention.restartFailed":
    "重启没有使其恢复。再次重启很可能也没有帮助。",
  "office.attention.downOpens":
    "如果你能打开办公室，请忽略此消息：只是我们的检查未能连通。",
  "office.attention.downWait":
    "我们每分钟检查一次你的办公室。如果在该时间之后仍显示此消息，请发送邮件至 <mail>{address}</mail>。",
  "office.attention.downEmail":
    "请立即发送邮件至 <mail>{address}</mail>，我们会帮助你。",
  "office.attention.downNoAccess":
    "我们无法查看你的服务器内部，所以请立即发送邮件至 <mail>{address}</mail>，我们会帮助你。",
  "office.attention.wait":
    "现在无需采取任何操作。如果在该时间之后仍显示此消息，请发送邮件至 <mail>{address}</mail>。",
  "office.attention.overdue":
    "问题尚未解决。请立即发送邮件至 <mail>{address}</mail>，我们会帮助你。",
  "attention.labelSetupSlow": "某个设置步骤耗时超过预期。",
  "attention.labelSetupOverdue": "某个设置步骤已超过时限。",
  "attention.labelSetupProblem": "某个设置步骤未按预期进行。",
  "attention.labelOfficeProblem": "办公室的某个步骤未按预期完成。",
  "office.access.notStarted": "Hosted Isomux Provisioning 尚未持有服务器密钥。",
  "office.access.gone": "Hosted Isomux Provisioning 已不再持有服务器密钥。",
  "office.access.needsAttention":
    "Hosted Isomux Provisioning 无法确认是否仍持有服务器密钥。",
  "office.access.holdsUntil":
    "Hosted Isomux Provisioning 持有服务器临时密钥，最晚保留至 {date}。",
  "office.access.holds": "Hosted Isomux Provisioning 持有服务器临时密钥。",
  "office.invite.heading": "获取所有者邀请",
  "office.invite.notYet": "请等待办公室开始提供服务。",
  "office.invite.needsKey":
    "服务器管理员密钥添加到服务器后，你就可以获取邀请。",
  "office.invite.get": "获取我的所有者邀请",
  "office.invite.resend": "发送新邀请给我",
  "office.invite.resendCaveat": "新邀请会替换上一个邀请，使其失效。",
  "office.invite.closed":
    "Hosted Isomux Provisioning 已无法为此办公室创建邀请。如果无法进入，请联系支持人员。",
  "office.invite.asking": "正在请求邀请…",
  "office.invite.failed": "无法准备邀请。请再次请求。",
  "office.invite.waiting": "正在准备邀请。这需要几秒钟。",
  "office.invite.gone": "该邀请已不可用。请重新请求。",
  "office.invite.slow": "准备邀请的时间超过预期。请再次请求。",
  "office.invite.askFailed": "暂时无法请求邀请。请稍后重试。",
  "office.invite.linkNote":
    "请在将用于办公室的浏览器配置档案中打开（不要使用无痕模式）。链接只能使用一次，并在五分钟后失效；如果错过，请请求新链接。之后可以在办公室内添加其他设备。",
  "office.signIn.shownOnce":
    "登录链接只显示一次，且不会保留。如果仍需登录，请在上方请求新链接。",
  "office.signIn.adopted": "在上方打开办公室，确认此浏览器可以正常使用。",
  "office.signIn.pending": "邀请准备好后，登录链接将显示在此处。",
  "office.handoff.heading": "确认可以访问办公室，再移除我们的访问权限",
  "office.handoff.warning":
    "<strong>请先打开办公室并登录。</strong>如果在此之前移除我们的访问权限，你可能会无法进入办公室，因为我们无法再为你创建邀请。",
  "office.handoff.confirm": "点击确认办公室已在此浏览器中打开。",
  "office.handoff.inviteRequired": "请先获取所有者邀请并打开办公室，再确认。",
  "office.handoff.remove": "移除 Hosted Isomux Provisioning 访问权限",
  "office.handoff.removing": "正在移除临时访问权限…",
  "office.handoff.pending": "已收到请求。我们正在移除临时访问权限。",
  "office.handoff.failed": "暂时无法移除我们的访问权限。请稍后重试。",
  "office.revocation.heading": "移除访问权限",
  "office.revocation.done":
    "Hosted Isomux Provisioning 已不再持有服务器密钥。我们尝试使用该密钥重新连接并被拒绝，由此确认了这一点。",
  "office.revocation.failed":
    "我们未能移除密钥，已请工作人员完成此操作。服务器自身的到期机制仍会在上方所示的最晚日期移除密钥。",
  "office.revocation.checking":
    "我们正在移除密钥，但尚未确认完成。已请工作人员检查。服务器自身的到期机制仍会在上方所示的最晚日期移除密钥。",
  "office.revocation.removing": "我们正在从服务器中移除密钥。",
  "office.livenessHeading": "是否有响应？",
  "office.liveness.unreachable":
    "办公室在最近 {strikes} 次检查中均未响应：{words}。",
  "office.liveness.strike": "上次检查未能连通：{words}。",
  "office.liveness.ok": "刚刚检查：{words}。",
  "liveness.labelDns": "正在等待域名解析",
  "liveness.labelWrongBox": "域名指向其他位置",
  "liveness.labelTcp": "正在等待办公室接受连接",
  "liveness.labelTls": "正在等待证书",
  "liveness.labelReadyz": "正在等待办公室报告就绪",
  "liveness.labelOk": "办公室正在提供服务",
  "liveness.labelLocked": "办公室已被其所有者锁定",
  "office.restartHeading": "重启",
  "office.restartCaveat":
    "重启会关闭并重新启动整个服务器，而不仅是 Isomux。这会中断所有正在运行的智能体，需要几分钟。",
  "office.restart": "重启我的服务器",
  "office.restarting": "正在重启…",
  "office.action.restartServer": "重启服务器",
  "office.mailRelay.heading": "邮件中继密钥",
  "office.mailRelay.lead":
    "新办公室已有密钥，仅较早的办公室或更换密钥时才需生成。生成新密钥后，登录邮件会停发，直到你在办公室的 设置 → 办公室 → 邮件 中粘贴它。",
  "office.mailRelay.make": "生成密钥",
  "office.mailRelay.confirmWarning":
    "要生成新密钥吗？如果办公室已有密钥，该密钥会立即失效。",
  "office.mailRelay.confirm": "生成密钥",
  "office.mailRelay.once": "请立即复制：它只显示一次。",
  "office.mailRelay.failed": "无法生成密钥，请重试。",
  "office.action.failed": "暂时无法{action}。请稍后重试。",
  "office.planHeading": "你的套餐",
  "office.plan.waitingForPayment": "正在等待付款确认",
  "office.plan.noCharge": "，不收费",
  "office.plan.periodEnds": "本期于 {date} 结束",
  "office.plan.nextInvoice": "下次发票日期为 {date}",
  "appConfirm.offered":
    "一个应用请求了此变更。要进行变更，请选择下方的“{button}”。",
  "office.appConfirm.notOffered": "一个应用请求了此办公室目前不提供的变更。",
  "office.billingPortal": "发票与付款",
  "office.action.openBillingPortal": "打开付款页面",
  "office.cancel.pendingCancel":
    "我们已请求 Stripe 取消订阅。Stripe 确认后，此页面会更新。",
  "office.cancel.pendingUncancel":
    "我们已请求 Stripe 保留订阅。Stripe 确认后，此页面会更新。",
  "office.cancel.ended": "此办公室已删除。",
  "office.cancel.reinstatePending":
    "等待付款期间，办公室将保持关机状态。请在 {deadline} 之前完成付款，以恢复同一个办公室。",
  "office.cancel.reinstateExpired":
    "已到恢复截止时间。此付款已无法恢复办公室。",
  "office.cancel.suspended":
    "办公室已关机。请在 {date} 之前重新订阅以恢复办公室，或联系支持人员获取免费的临时访问权限，以导出数据。{date} 之后，办公室将无法恢复。",
  "office.cancel.retentionEnded": "此办公室的保留期已结束，无法再恢复。",
  "office.cancel.powerOffLaunch":
    "订阅已于 {endedAt} 结束。办公室正在关机。请在 {date} 之前重新订阅以恢复办公室，或联系支持人员获取免费的临时访问权限，以导出数据。{date} 之后，办公室将无法恢复。",
  "office.cancel.restartRefusedLaunch":
    "无法重启此办公室。办公室控制台会显示当前可用的选项。",
  "office.cancel.grace":
    "订阅已于 {endedAt} 结束。办公室将继续提供服务至 {graceEnd}，以便导出工作内容。之后服务器将关机。",
  "office.cancel.restartRefused":
    "办公室暂停后无法在此重启。如需帮助，请联系支持人员。",
  "office.cancel.scheduledLaunch":
    "订阅计划于 {date} 结束。办公室会在已付款的期限内运行，期满后关机。",
  "office.cancel.scheduledLaunchRetention":
    "我们会保留服务器数据 14 天。在此期间，重新订阅可恢复同一个办公室，也可以联系支持人员获取免费的临时访问权限，以导出数据。之后办公室将无法恢复。",
  "office.cancel.scheduled":
    "订阅计划于 {date} 结束。办公室将继续提供服务至 {date}，然后再延长 7 天至 {graceEnd}。",
  "office.cancel.scheduledAfter":
    "{graceEnd} 之后服务器将关机。数据会在服务器上保留一个日历月，然后服务器将被永久删除。",
  "office.cancel.scheduledDispute":
    "订阅计划于 {date} 结束，因为其中一笔付款被提出争议。",
  "office.cancel.scheduledOther": "订阅计划于 {date} 结束。",
  "office.cancel.keepByEmail":
    "如需保留办公室，请发送邮件至 <mail>{address}</mail>。",
  "office.cancel.keep": "保留我的办公室",
  "office.cancel.keepCaveat":
    "保留办公室意味着订阅将于 {date} 续订，并继续正常计费。",
  "office.cancel.caveat": "取消后，办公室会继续运行至已付款期限结束。",
  "office.cancel.cancel": "取消我的办公室",
  "office.cancel.planFailed": "暂时无法更改套餐。请稍后重试。",
  "office.reinstate.return": "返回付款",
  "office.reinstate.reinstate": "恢复此办公室",
  "office.refundNotice":
    "首次付款后 7 天内，可发送邮件至 {address} 申请全额退款。如果退款，我们不会为日后恢复而保留服务器数据 14 天。",
  "errors.reference": "参考编号：{reference}。",
  "errors.checkoutReservedConfiguration":
    "由于我们这边的问题，付款功能暂时无法使用。名称已保留，请稍后再试，或写信至 {support}。",
  "errors.paymentsConfiguration":
    "由于我们这边的问题，付款功能暂时无法使用。请稍后再试，或写信至 {support}。",
  "errors.couponRefusedHeld": "此办公室的优惠码已失效。请写信至 {support}。",
  "errors.couponRefusedSetUpAgain":
    "此办公室的优惠码已失效。请不使用优惠码，重新设置办公室。",
  "errors.checkoutReservedTransient":
    "暂时无法打开付款页面。名称已保留，请稍后重试。",
  "errors.reinstatementTransient": "暂时无法打开恢复付款页面。请稍后重试。",
  "errors.billingChangeAmbiguous":
    "无法向付款提供方确认更改。请稍后查看，再决定是否重试。",
  "errors.providerTransient": "暂时无法连接付款提供方。请稍后重试。",
  "errors.checkoutSessionUnavailable": "暂时无法检查付款页面，请稍后重试。",
  "errors.checkoutSessionUnsaved": "暂时无法保存付款页面，请稍后重试。",
  "errors.reinstatementReconciling": "我们仍在处理你之前的付款。请稍后再查看。",

  "refusals.requestNotYours": "找不到该办公室。",
  "refusals.requestNotFound": "找不到该办公室。",
  "refusals.requestNoBox": "你的服务器尚未订购。",
  "refusals.requestWindowNotStarted":
    "Hosted Isomux Provisioning 尚未持有服务器密钥，因此无法创建邀请。",
  "refusals.requestWindowGone":
    "Hosted Isomux Provisioning 已不再持有服务器密钥，因此无法创建新邀请。如果无法进入，请联系支持人员。",
  "refusals.requestWindowUnknown":
    "Hosted Isomux Provisioning 无法确认是否仍持有服务器密钥，因此不会创建邀请。已有工作人员在处理此办公室。",
  "refusals.requestNotLive": "你的办公室尚未开始服务。",
  "refusals.requestMintInProgress": "邀请正在准备中。请稍后重试。",
  "refusals.requestRevocationInProgress": "我们正在移除访问权限。",
  "refusals.requestAlreadyRevoked":
    "Hosted Isomux Provisioning 已移除其访问权限。",
  "refusals.requestRestartInProgress": "重启已在进行中。",
  "refusals.requestCancellationSuspended":
    "无法重启此办公室。办公室控制台会显示当前可用的选项。",
  "refusals.requestPaymentSuspended":
    "此办公室因付款失败已关机。如需重新开机，请在“你的套餐”中更新银行卡并支付未结发票，或联系支持人员。",
  "refusals.requestKeyNotInstalled":
    "请先在办公室页面上保存服务器管理员密钥。密钥添加到服务器后即可使用此功能。",
  "refusals.requestKeyNotPaid": "请先完成此办公室的付款。",
  "refusals.requestKeyInvalid": "这不是有效的 SSH 公钥。",
  "refusals.requestKeyAlreadySaved":
    "此办公室已有服务器管理员密钥。只有首次保存的私钥有效。",
  "refusals.requestKeyWindowClosed":
    "Hosted Isomux Provisioning 已无法访问你的服务器，因此无法添加密钥。请联系支持人员。",
  "refusals.cancelNotYours": "找不到该办公室。",
  "refusals.cancelNoSubscription": "此办公室还没有订阅。",
  "refusals.cancelAlreadyCancelled": "你的订阅已安排结束。",
  "refusals.cancelNotCancelled": "你的订阅未安排结束。",
  "refusals.cancelNotCustomerCancel":
    "此取消并非由你安排，因此无法在此撤销。如需保留办公室，请联系支持人员。",
  "refusals.cancelSubscriptionEnded":
    "此订阅已结束，无法在此更改。如需帮助，请联系支持人员。",
  "refusals.reinstatementNotCancelled": "此办公室不处于取消后保留状态。",
  "refusals.reinstatementTooLate": "保留期已结束，因此无法发起恢复付款。",
  "refusals.reinstatementPowerOffNotProven":
    "办公室尚未安全完成关机。付款前请联系支持人员。",
  "refusals.reinstatementNotSuspended":
    "保留的办公室尚未安全暂停。付款前请联系支持人员。",
  "refusals.reinstatementDeletionStarted":
    "永久删除已经开始，因此无法恢复此办公室。",
  "refusals.reinstatementAssetNotRetainable": "保留的服务器已无法用于恢复。",
  "refusals.reinstatementOwnershipMismatch":
    "无法证明此办公室的所有订阅都属于你的账户。",
  "refusals.reinstatementNoCustomerAccess":
    "无法证明办公室启动后你可以进入。付款前请联系支持人员。",
  "refusals.reinstatementOfficeNotFound": "找不到该办公室。",
  "refusals.reinstatementSubscriptionNotFound": "找不到该订阅。",
  "refusals.reinstatementAlreadyReinstated": "此办公室已恢复。",
  "refusals.signupNameEmpty": "请输入办公室名称。",
  "refusals.signupNameTooLong": "最多使用 63 个字符。",
  "refusals.signupNameCharacters": "只能使用字母（a-z）、数字和连字符。",
  "refusals.signupNamePunycode": "名称不能以 xn-- 开头。",
  "refusals.signupNameReserved": "此名称为保留名称。请换一个。",
  "refusals.signupNameTaken": "此名称已被使用。请换一个。",
  "refusals.signupCouponRefused": "此优惠码无效。请检查，或将此栏留空。",
  "refusals.signupHeldCheckout":
    "你已使用其他套餐或优惠码开始设置此办公室。请从“你的办公室”完成该付款。",
  "refusals.signupUnpaidOffice":
    "你有一间办公室尚未付款。请先从“你的办公室”完成该付款。",
  "refusals.signupOfficeLimit": "目前无法接受新的办公室。请稍后重试。",
  "errors.rateLimited": "来自你所在网络的尝试次数过多。请几分钟后重试。",
  // ------------------------------------------------------------- enterprise
  "nav.enterprise": "企业",
  "enterprise.setup.heading": "创建企业账户",
  "enterprise.setup.lead":
    "适用于自行托管 Isomux 办公室的公司。一个账户管理所有办公室的席位。",
  "enterprise.setup.company": "公司",
  "enterprise.setup.billingEmail": "账单邮箱",
  "enterprise.setup.plan": "方案",
  "enterprise.setup.monthly": "按月：每席位每月 {price}",
  "enterprise.setup.yearly": "按年：每席位每年 {price}",
  "enterprise.setup.yearlyNote": "年内增加的席位，在当季末按当年剩余时间开票。",
  "enterprise.setup.seats": "席位",
  "enterprise.setup.seatsNote":
    "一个席位就是一名成员，可在你的任意 Isomux 办公室中使用。每个席位不限智能体和设备数量。最少 {min} 个席位。",
  "enterprise.setup.totalMonthly": "合计：每月 {total}",
  "enterprise.setup.totalYearly": "合计：每年 {total}",
  "enterprise.setup.trial": "第一个月免费。无需银行卡：发票会发送到账单邮箱。",
  "enterprise.setup.continue": "继续",
  "enterprise.invalid.company": "请输入公司名称。",
  "enterprise.invalid.billingEmail": "请输入有效的账单邮箱。",
  "enterprise.invalid.seats": "请输入 {min} 到 {max} 之间的整数席位数。",
  "enterprise.failed": "操作未成功，请重试。",
  "enterprise.agreement.heading": "签署协议",
  "enterprise.agreement.lead":
    "{company} 的 Isomux Commercial License Agreement。协议为英文版。",
  "enterprise.agreement.download": "下载协议（PDF）",
  "enterprise.agreement.name": "你的姓名",
  "enterprise.agreement.title": "你的职位",
  "enterprise.agreement.company": "公司",
  "enterprise.agreement.date": "日期",
  "enterprise.agreement.authority": "我有权代表 {company} 签署。",
  "enterprise.agreement.sign": "签署",
  "enterprise.invalid.name": "请输入你的姓名。",
  "enterprise.invalid.title": "请输入你的职位。",
  "enterprise.invalid.authority": "请确认你有权代表公司签署。",
  "enterprise.heading": "企业账户",
  "enterprise.seats.heading": "席位",
  "enterprise.seats.inUse.one": "已使用 {inUse} / {count} 个席位",
  "enterprise.seats.inUse.other": "已使用 {inUse} / {count} 个席位",
  "enterprise.seats.newCount": "新的席位数",
  "enterprise.seats.review": "更改",
  "enterprise.seats.quoteMonthly.one":
    "每月按当月最高席位数开票：{count} 个席位为每月 {total}。",
  "enterprise.seats.quoteMonthly.other":
    "每月按当月最高席位数开票：{count} 个席位为每月 {total}。",
  "enterprise.seats.quoteMonthlyLower.one":
    "本月仍按当月最高席位数开票。从下个月起：{count} 个席位每月 {total}。",
  "enterprise.seats.quoteMonthlyLower.other":
    "本月仍按当月最高席位数开票。从下个月起：{count} 个席位每月 {total}。",
  "enterprise.seats.quoteYearly.one":
    "新增席位：{added} 个，按合同年剩余的 {count} 个月、每席位每月 {price} 计：{amount}，于 {date} 开票。",
  "enterprise.seats.quoteYearly.other":
    "新增席位：{added} 个，按合同年剩余的 {count} 个月、每席位每月 {price} 计：{amount}，于 {date} 开票。",
  "enterprise.seats.confirm": "确认",
  "enterprise.seats.cancel": "取消",
  "enterprise.seats.belowInUse.one":
    "席位数不能低于正在使用的 {count} 个席位。",
  "enterprise.seats.belowInUse.other":
    "席位数不能低于正在使用的 {count} 个席位。",
  "enterprise.seats.yearlyDecrease":
    "按年方案的席位数只能在续约时（{date}）减少。",
  "enterprise.appConfirm.notOffered":
    "一个应用请求了你的许可证目前不提供的变更。",
  "enterprise.seats.stale": "席位数已在此期间变为 {seats}。请重新检查此更改。",
  "enterprise.offices.heading": "办公室",
  "enterprise.offices.empty":
    "还没有办公室加入。办公室所有者在其中粘贴下方的密钥后，该办公室即加入。",
  "enterprise.offices.name": "办公室",
  "enterprise.offices.members": "成员",
  "enterprise.offices.lastSeen": "最近一次签到",
  "enterprise.offices.unnamed": "未命名办公室",
  "enterprise.offices.rename": "重命名",
  "enterprise.offices.remove": "移除",
  "enterprise.offices.save": "保存",
  "enterprise.offices.nameLabel": "办公室名称",
  "enterprise.offices.invalidName": "请输入 1 到 {max} 个字符的名称。",
  "enterprise.offices.removeWarning":
    "移除此办公室？其成员将不再计入你的席位。如果它再次签到，会重新加入。",
  "enterprise.offices.removeConfirm": "移除办公室",
  "enterprise.offices.gone": "此办公室已不在该账户中。请刷新页面。",
  "enterprise.secret.heading": "密钥",
  "enterprise.secret.lead":
    "在你每个 Isomux 办公室的“设置 → 办公室 → 企业”中粘贴此密钥。请妥善保密。",
  "enterprise.secret.show": "显示",
  "enterprise.secret.hide": "隐藏",
  "enterprise.secret.copy": "复制",
  "enterprise.secret.copied": "已复制",
  "enterprise.secret.copyFailed": "无法复制。请点击“显示”后手动复制。",
  "enterprise.secret.renew": "生成新密钥",
  "enterprise.secret.renewWarning":
    "当前密钥将失效。请在每个办公室粘贴新密钥。仍使用旧密钥的办公室会保留其成员和已计入的席位，直到它换上新密钥。",
  "enterprise.secret.renewConfirm": "生成新密钥",
  "enterprise.billing.heading": "账单",
  "enterprise.billing.monthly": "按月，每席位每月 {price}",
  "enterprise.billing.yearly": "按年，每席位每年 {price}",
  "enterprise.billing.negotiatedMonthly": "按月，按协商价格：{note}",
  "enterprise.billing.negotiatedYearly": "按年，按协商价格：{note}",
  "enterprise.seats.quoteNegotiated.one":
    "{count} 个席位，按你协议中的价格开票。",
  "enterprise.seats.quoteNegotiated.other":
    "{count} 个席位，按你协议中的价格开票。",
  "enterprise.billing.renewal": "合同年于 {date} 续约。",
  "enterprise.billing.invoices": "发票发送至 {email}。",
  "enterprise.billing.next": "下一张发票：{date}，目前为 {amount}。",
  "enterprise.billing.nextIfAdded":
    "下一张发票：{date}，仅在此之前增加席位时开具。",
  "enterprise.billing.portal": "发票与付款",
  "enterprise.agreementCard.heading": "协议",
  "enterprise.agreementCard.signed": "由 {name}（{title}）于 {date} 签署。",
  "enterprise.agreementCard.negotiated": "已登记协商协议。",
  "enterprise.over.heading": "超出席位数",
  "enterprise.over.body":
    "当办公室在无法连接 Isomux 时添加了成员，或成员数多于空闲席位的办公室获得密钥时，账户会超出席位数。此时席位数会提高到正在使用的席位数，发票按相同规则计入这些席位。",
  "enterprise.help": "企业支持：{email}",

  "unsubscribe.heading": "退订使用提示",
  "unsubscribe.lead":
    "退订后，我们将不再在你的办公室开通后的头两周通过邮件发送使用提示。",
  "unsubscribe.button": "退订",
  "unsubscribe.done": "已退订。我们不会再向你发送使用提示。",
  "unsubscribe.failed": "暂时无法为你退订。请重试。",
  "unsubscribe.noToken": "此链接不完整。请重新打开邮件中的退订链接。",
};
