// The English catalog: the typed source of truth for this app's copy
// (internal-docs/i18n-loop.md, ruling 7). `es.ts` and `ca.ts` are complete
// records over these keys, so a missing translation is a compile error.
//
// Moving a string in here never changes it (ruling 6). Product names, plan
// names, hostnames, SSH commands, ISO dates and Stripe's own status words are
// not copy and are not here (ruling 11).
//
// A `<tag>...</tag>` pair marks a span the caller wraps in an element, and is
// read only through rich() (ruling 16): one key per sentence, because word
// order differs per language. `{name}` is a value the caller supplies.

export const en = {
  // ------------------------------------------------------------- shared
  "common.signOut": "Sign out",
  "common.backToOffices": "Your offices",
  "common.continueToPayment": "Continue to payment",
  "common.openOfficeAndSignIn": "Open your office and sign in",

  // ------------------------------------------------------------- language switch
  "language.label": "Language",

  // ------------------------------------------------------------- dashboard
  "home.officeHeading": "Your office",
  "home.ready": "ready",
  "home.notReady": "not ready yet",
  "home.ended": "deleted",
  "home.poweredOff": "powered off",
  "home.viewOffice": "View office",
  "home.newOffice": "New office",
  "home.noOffice": "You have no office yet. <link>Set one up</link>.",
  "nav.offices": "Offices",
  "nav.menu": "Menu",

  // ------------------------------------------------------------- sign in
  "signIn.heading": "Sign in",
  "signIn.google": "Continue with Google",
  "signIn.subheading": "to set up or manage your office",
  "signIn.planSubheading": "First, sign in or create an account.",
  "signIn.newHere": "New here? <link>See the plans</link>",
  "signIn.enterpriseSubheading":
    "to get or manage your Isomux for Enterprise license",
  "signIn.enterpriseStepSignIn": "Sign in",
  "signIn.enterpriseStepAgreement": "Choose your seats and sign the agreement",
  "signIn.enterpriseStepOffices":
    "Paste the secret from your account page in each office",
  "signIn.or": "or",
  "signIn.emailLabel": "Email",
  "signIn.emailSubmit": "Email me a sign-in link",
  "signIn.emailSent":
    "We sent a sign-in link to {email}. It works once, for {minutes} minutes.",
  "signIn.emailAnother": "Use another email",
  "signIn.emailInvalid": "Enter one email address.",
  "signIn.emailUnavailable":
    "Email sign-in is down on our side. Try again later, or write to {support}.",
  "signIn.emailFailed": "We could not send the email. Try again later.",
  "signIn.linkFailed":
    "That sign-in link has expired or was already used. Ask for a new one.",
  "signIn.googleAccountRefused":
    "Google sign-in was removed from your account. Sign in with an email link.",
  "signIn.linkHeading": "Sign in",
  "signIn.linkSignInAs": "Sign in as {email}",
  "signIn.linkInvalid":
    "This sign-in link is not valid. <signin>Ask for a new one</signin>.",
  "signIn.mailSubject": "Your Isomux sign-in link",
  "signIn.mailIntro": "Open this link to sign in to Hosted Isomux:",
  "signIn.mailIntroEnterprise":
    "Open this link to sign in to Isomux for Enterprise:",
  "signIn.mailNote":
    "It works once, for {minutes} minutes. If you did not ask for it, ignore this email.",

  // ------------------------------------------------------------- account
  "home.account": "Account",
  "account.heading": "Account",
  "account.email": "Email",
  "account.newEmailLabel": "New email",
  "account.changeEmailSubmit": "Send confirmation link",
  "account.changeEmailSent":
    "We sent a link to {email}. Open it within {minutes} minutes to confirm.",
  "account.changeEmailUnchanged": "This is already your email.",
  "account.changeEmailTaken": "Another account uses this email.",
  "account.changeEmailUnavailable":
    "Email change is down on our side. Try again later, or write to {support}.",
  "account.googleHeading": "Google sign-in",
  "account.googleOn": "You can also sign in with Google.",
  "account.googleRemove": "Remove Google sign-in",
  "account.googleRemoveNote":
    "After this, you sign in with an email link to {email}.",
  "account.googleRemoved": "Google sign-in removed.",
  "account.googleRemoveFailed":
    "We could not remove Google sign-in. Try again in a moment.",
  "apps.heading": "Apps with access",
  "apps.scopeRead":
    "Can see your account, your offices and their status, and your Enterprise license",
  "apps.scopeOffices":
    "Can restart your offices and prepare changes for you to confirm",
  "apps.scopeLicense":
    "Can rename and remove your license's offices and prepare changes for you to confirm",
  "apps.connected": "Connected {date}",
  "apps.lastUsed": "Last used {date}",
  "apps.revoke": "Revoke",
  "apps.revokeConfirm": "Revoke access",
  "apps.revokeCancel": "Cancel",
  "apps.revokeFailed":
    "Could not revoke access. Reload the page and try again.",
  "consent.heading": "Connect {app}",
  "consent.from": "From {host}",
  "consent.asks":
    "{app} wants to use your Isomux Cloud account ({email}). It can:",
  "consent.scopeRead":
    "See your account, your offices and their status, and your Enterprise license",
  "consent.cannot":
    "It cannot change anything. You can revoke its access on your account page.",
  "consent.scopeOffices":
    "Restart your offices, and prepare a new office, a cancellation or a billing change for you to confirm here",
  "consent.cannotMore":
    "It cannot change anything else. You can revoke its access on your account page.",
  "consent.scopeLicense":
    "Rename and remove your license's offices, and prepare a new license or a seat change for you to confirm here",
  "consent.allow": "Allow",
  "consent.deny": "Deny",
  "consent.failed": "That did not work. Try again.",
  "consent.badRequest":
    "This connection request is not valid. Go back to the app and connect again.",
  "consent.signIn": "Sign in to connect {app}.",
  "consent.signInButton": "Sign in",
  "account.confirmHeading": "Change email",
  "account.confirmButton": "Change email to {email}",
  "account.confirmDone": "Your email is now {email}.",
  "account.confirmFailed":
    "We could not change your email just now. Try again in a moment.",
  "account.linkInvalid":
    "This link is not valid. <account>Ask for a new one</account>.",
  "account.linkFailed":
    "This link has expired or was already used. <account>Ask for a new one</account>.",
  "account.confirmSignIn":
    "<signin>Sign in</signin> to the account that asked for this change, then open the link in the email again.",
  "account.confirmOtherAccount":
    "You are signed in to a different account. <signin>Sign in</signin> to the one that asked for this change, then open the link in the email again.",
  "account.mailSubject": "Confirm your new Isomux email",
  "account.mailIntro":
    "Open this link to make this address your Hosted Isomux email:",
  "account.noticeSubject": "Your Isomux email changed",
  "account.noticeBody":
    "Your Hosted Isomux email is now {email}. If you did not make this change, write to {support}.",

  // ------------------------------------------------------------- sign up
  "signup.heading": "Set up your office",
  "signup.continue": "Continue signup",
  "signup.changeNameOrPlan": "Choose another name or plan",
  "signup.officeName": "Office name",
  "signup.addressPreview":
    "Your office will be <name>{hostname}</name>. It cannot be changed after setup.",
  "signup.choosePlan": "Choose your office",
  "signup.taxNote":
    "Tax may be added at payment, and the price may show in your currency.",
  "signup.planChangeNote": "Changing plans after signup is not available yet.",
  "signup.couponLabel": "Promotional code (optional)",
  "signup.couponHint": "If you received a promotional code, enter it here.",
  "signup.keyLabel": "Save your server administrator key",
  "signup.keyNote":
    "This key is for accessing your entire server, not just the Isomux office. You need it to install software as an administrator and manage or repair your server. It was generated locally in your browser and is shown only to you. Save it somewhere only you can access. We cannot create a new one after the fact because we lock ourselves out of your server after setup.",
  "signup.keyHowTo":
    "<label>How to use it:</label> This is an SSH private key. A chatbot can walk you through how to use it to access your server through a terminal, or an agent running locally on your computer can use it to access the server for you.",
  "signup.keyHide": "Hide",
  "signup.keyReveal": "Show",
  "signup.keyCopy": "Copy",
  "signup.keyCopied": "Copied",
  "signup.keyDownload": "Download private key",
  "signup.keySaved": "I saved it",
  "signup.cryptoError":
    "Your browser cannot create the server administrator key on this page. Open this page over HTTPS in a current browser and try again.",
  "signup.clipboardError":
    "Could not copy the key. Use Show and copy it by hand.",
  "signup.checkoutError":
    "We could not open a payment page just now. Try again in a moment.",
  "signup.refusedError":
    "We could not continue signup. Reload the page and try again.",

  // ------------------------------------------------------------- policy notice
  "policy.notice":
    "Before you pay, review the <terms>Terms of Service</terms>, <privacy>Privacy Policy</privacy>, and <refund>Refund Policy</refund>.",

  // ------------------------------------------------------------- plan price
  "plan.priceLine": "{amount}/{period}",
  "plan.amount.usd": "${amount}",
  "plan.amount.eur": "€{amount}",
  "plan.period.month": "month",
  "plan.nameAndPrice": "{plan}, {price}",

  // ------------------------------------------------------------- progress steps
  "steps.labelWaitingForPayment": "Waiting for payment",
  "steps.labelCreateInstance": "Ordering your server",
  "steps.labelWaitForAddress": "Waiting for the server address",
  "steps.labelWaitForSsh": "Waiting for the server to answer",
  "steps.labelFirstContact": "Securing our temporary access",
  "steps.labelInstallCustomerKey": "Installing your SSH key",
  "steps.labelArmRevocation": "Setting a timer for our access to expire",
  "steps.labelWaitForPackageManager":
    "Waiting for the server's package manager",
  "steps.labelSetDns": "Setting your office's address",
  "steps.labelRunInstaller": "Installing Isomux",
  "steps.labelRestartForUpdates": "Finishing your server's updates",
  "steps.labelVerifyHttps": "Checking your office over HTTPS",
  "steps.labelMintInvite": "Preparing your owner invite",
  "steps.labelRevokeAccess": "Removing our access",
  "steps.labelPowerOff": "Suspending the office",
  "steps.labelReboot": "Restarting your server",
  "steps.labelPowerOn": "Bringing your office back",
  "steps.labelExpireCheckout": "Closing an unfinished reinstatement payment",
  "steps.labelCancelAsset": "Cancelling your server with the provider",
  "steps.labelRemoveDns": "Removing your office's address",
  "steps.labelRepointDns": "Updating your office's address",
  "steps.labelPaymentNotice": "Emailing you the deletion date",
  "steps.labelPaymentReminder": "Emailing you a reminder of the deletion date",

  "stepState.waiting": "not started",
  "stepState.active": "in progress",
  "stepState.checking": "checking",
  "stepState.done": "done",
  "stepState.failed": "failed",

  // ------------------------------------------------------------- durations
  "office.duration.hours.one": "{count} hour",
  "office.duration.hours.other": "{count} hours",
  "office.duration.minutes.one": "{count} minute",
  "office.duration.minutes.other": "{count} minutes",
  "office.duration.seconds.one": "{count} second",
  "office.duration.seconds.other": "{count} seconds",
  "office.runningFor": "running for {spoken}",
  "office.took": ", took {spoken}",

  // ------------------------------------------------------------- office page
  "office.navLabel": "Office navigation",
  "office.completePayment": "Complete payment to start ordering your server.",
  "office.paymentOver":
    "The payment page for this office expired. <link>Set up the office again</link>.",
  "office.openOffice": "Open your office",
  "office.setupTime.addKey":
    "Setup usually takes about 10 minutes. Add your key before you close this page.",
  "office.setupTime.canClose":
    "Setup usually takes about 10 minutes. You can close this page and come back then for your invite.",
  "office.progressHeading": "Progress",
  "office.otherWorkHeading": "Other work on this office",
  "office.gettingInHeading": "Getting in",
  "office.sshAccess": "Your SSH access: <cmd>{command}</cmd>",
  "office.sshKeyPath": "path to your private key",
  "office.sshKeyNote":
    "Your private key is the server administrator key you saved for this office.",
  "serverKey.heading": "Server administrator key",
  "serverKey.once":
    "You can do this only once, so check first that you have the file.",
  "serverKey.save": "Add this key to my server",
  "serverKey.saving": "Saving...",
  "serverKey.failed":
    "We could not confirm that the key was saved. Try again in a moment; the key you downloaded stays the same.",
  "serverKey.deadline":
    "Do this before {date}. After that, nobody can add a key or open this office.",
  "serverKey.installing": "Your key is saved.",
  "serverKey.installed": "Your key is on your server.",
  "serverKey.foreign":
    "A key for this office was already saved from another page. Only the key file from that page works. If you downloaded a key file from this page, delete it.",
  "serverKey.missed":
    "The time to set up access to this office is over, and it has no administrator key. Nobody has opened the office yet, so no work is lost. Email <mail>{address}</mail> and we will help you set up a new one.",

  "office.notAnswering": "not answering",
  "office.attention.seen": " (we have seen it)",
  "office.attention.down.heading": "Your office is not answering",
  "office.attention.setup.heading": "We need to check your setup",
  "office.attention.problem.heading": "We need to check your office",
  "office.attention.downSince": "Since",
  "office.attention.toldAt": "We were told",
  "office.attention.restartedAt": "Last restart",
  "office.attention.emailAfter": "Email us after",
  "office.attention.restartFailed":
    "The restart did not bring it back. One more will probably not help.",
  "office.attention.downOpens":
    "If your office opens for you, ignore this message: only our checks do not get through.",
  "office.attention.downWait":
    "We check your office again every minute. If this message is still here after that time, email <mail>{address}</mail>.",
  "office.attention.downEmail":
    "Email <mail>{address}</mail> now and we will help you.",
  "office.attention.downNoAccess":
    "We can't look inside your server, so email <mail>{address}</mail> now and we will help you.",
  "office.attention.wait":
    "You do not need to do anything now. If this message is still here after that time, email <mail>{address}</mail>.",
  "office.attention.overdue":
    "It is not fixed yet. Email <mail>{address}</mail> now and we will help you.",
  "attention.labelSetupSlow": "A setup step is taking longer than expected.",
  "attention.labelSetupOverdue": "A setup step passed its time limit.",
  "attention.labelSetupProblem": "A setup step did not go as expected.",
  "attention.labelOfficeProblem":
    "A step for your office did not finish as expected.",

  "office.access.notStarted":
    "Hosted Isomux Provisioning does not have a key to your server yet.",
  "office.access.gone":
    "Hosted Isomux Provisioning no longer has a key to your server.",
  "office.access.needsAttention":
    "Hosted Isomux Provisioning cannot confirm whether it still has a key to your server.",
  "office.access.holdsUntil":
    "Hosted Isomux Provisioning holds a temporary key to your server, until {date} at the latest.",
  "office.access.holds":
    "Hosted Isomux Provisioning holds a temporary key to your server.",

  "office.invite.heading": "Get your owner invite",
  "office.invite.notYet": "Wait until the office is serving.",
  "office.invite.needsKey":
    "You can get your invite when your server administrator key is on your server.",
  "office.invite.get": "Get my owner invite",
  "office.invite.resend": "Send me a new invite",
  "office.invite.resendCaveat":
    "A new invite replaces the previous one, which stops working.",
  "office.invite.closed":
    "Hosted Isomux Provisioning can no longer create invites for this office. If you cannot get in, contact support.",
  "office.invite.asking": "Asking for an invite...",
  "office.invite.failed": "We could not prepare an invite. Try asking again.",
  "office.invite.waiting": "Preparing your invite. This takes a few seconds.",
  "office.invite.gone":
    "That invite is no longer available. Ask for a new one.",
  "office.invite.slow":
    "Preparing your invite is taking longer than expected. Try asking again.",
  "office.invite.askFailed":
    "We could not ask for an invite just now. Try again in a moment.",
  "office.invite.linkNote":
    "Open this from the browser profile where you'll use the office (not incognito). It works once and is gone after five minutes; if you miss it, ask for a new one. You can add your other devices later from inside the office.",

  "office.signIn.shownOnce":
    "Your link was shown once and is not kept. Ask for a new one above if you still need to sign in.",
  "office.signIn.adopted":
    "Open your office above and make sure it works in this browser.",
  "office.signIn.pending":
    "Your sign-in link will appear here after the invite is ready.",

  "office.handoff.heading": "Confirm office access, then remove our access",
  "office.handoff.warning":
    "<strong>First open your office and sign in.</strong> If you remove our access before that, you can lock yourself out, because we can no longer make you an invite.",
  "office.handoff.confirm":
    "Click to confirm that your office is open in this browser.",
  "office.handoff.inviteRequired":
    "Get your owner invite and open your office before you confirm.",
  "office.handoff.remove": "Remove Hosted Isomux Provisioning access",
  "office.handoff.removing": "Removing temporary access...",
  "office.handoff.pending":
    "Your request was received. We are removing our temporary access now.",
  "office.handoff.failed":
    "We could not remove our access just now. Try again in a moment.",

  "office.revocation.heading": "Access removal",
  "office.revocation.done":
    "Hosted Isomux Provisioning no longer has a key to your server. We confirmed this by trying to reconnect with it and being refused.",
  "office.revocation.failed":
    "We could not remove our key, and a person has been asked to finish it. Your server's own expiry still removes it at the latest date shown above.",
  "office.revocation.checking":
    "We are removing our key and could not confirm it yet. A person has been asked to check. Your server's own expiry still removes it at the latest date shown above.",
  "office.revocation.removing": "We are removing our key from your server.",

  "office.livenessHeading": "Is it answering?",
  "office.liveness.unreachable":
    "Your office has not answered its last {strikes} checks: {words}.",
  "office.liveness.strike": "The last check did not get through: {words}.",
  "office.liveness.ok": "Checked just now: {words}.",
  "liveness.labelDns": "waiting for the name to resolve",
  "liveness.labelWrongBox": "the name points somewhere else",
  "liveness.labelTcp": "waiting for the office to accept connections",
  "liveness.labelTls": "waiting for the certificate",
  "liveness.labelReadyz": "waiting for the office to report ready",
  "liveness.labelOk": "the office is serving",
  "liveness.labelLocked": "the office is locked by its owner",

  "office.restartHeading": "Restart",
  "office.restartCaveat":
    "Restarting powers the whole server off and on, not just Isomux. It interrupts every agent that is running and takes a couple of minutes.",
  "office.restart": "Restart my server",
  "office.restarting": "Restarting...",
  "office.action.restartServer": "restart your server",
  "office.mailRelay.heading": "Mail relay key",
  "office.mailRelay.lead":
    "New offices have a key: make one only for older offices or to replace it. A new key stops sign-in mail until you paste it in your office: Settings → Office → Mail.",
  "office.mailRelay.make": "Make a key",
  "office.mailRelay.confirmWarning":
    "Make a new key? If your office already has one, it stops working at once.",
  "office.mailRelay.confirm": "Make the key",
  "office.mailRelay.once": "Copy it now: it is shown only once.",
  "office.mailRelay.failed": "Could not make a key. Try again.",
  "office.action.failed":
    "We could not {action} just now. Try again in a moment.",

  "office.planHeading": "Your plan",
  "office.plan.waitingForPayment": "waiting for payment to be confirmed",
  "office.plan.noCharge": ", no charge",
  "office.plan.periodEnds": "period ends {date}",
  "office.plan.nextInvoice": "next invoice {date}",
  "appConfirm.offered":
    "An app asked for this change. To make it, select {button} below.",
  "office.appConfirm.notOffered":
    "An app asked for a change that this office does not offer now.",
  "office.billingPortal": "Invoices and payment",
  "office.action.openBillingPortal": "open the payment page",

  "office.cancel.pendingCancel":
    "We have asked Stripe to cancel your subscription. This page updates when Stripe confirms it.",
  "office.cancel.pendingUncancel":
    "We have asked Stripe to keep your subscription. This page updates when Stripe confirms it.",
  "office.cancel.ended": "This office has been deleted.",
  "office.cancel.reinstatePending":
    "Your office remains powered off while payment is pending. Complete payment before {deadline} to reinstate this same office.",
  "office.cancel.reinstateExpired":
    "The reinstatement deadline has been reached. This payment can no longer reinstate the office.",
  "office.cancel.suspended":
    "Your office is powered off. Restart your subscription by {date} to restore it, or contact support for free temporary access to your office so you can get your data out. After {date}, your office cannot be recovered.",
  "office.cancel.retentionEnded":
    "The retention period for this office has ended. It can no longer be recovered.",
  "office.cancel.powerOffLaunch":
    "Your subscription ended on {endedAt}. Your office is being powered off. Restart your subscription by {date} to restore it, or contact support for free temporary access to your office so you can get your data out. After {date}, your office cannot be recovered.",
  "office.cancel.restartRefusedLaunch":
    "This office cannot be restarted. Your office dashboard shows the options available now.",
  "office.cancel.grace":
    "Your subscription ended on {endedAt}. Your office keeps serving until {graceEnd} so you can take your work out. After that your server is powered off.",
  "office.cancel.restartRefused":
    "This office cannot be restarted here after suspension. Contact support if you need help.",
  "office.cancel.scheduledLaunch":
    "Your subscription is scheduled to end on {date}. Your office runs through the period you paid for and is powered off when that period ends.",
  "office.cancel.scheduledLaunchRetention":
    "We retain the server data for 14 days. During that time, restart your subscription to restore the same office, or contact support for free temporary access to your office so you can get your data out. After that, your office cannot be recovered.",
  "office.cancel.scheduled":
    "Your subscription is scheduled to end on {date}. Your office keeps serving until {date}, and then for a further 7 days until {graceEnd}.",
  "office.cancel.scheduledAfter":
    "After {graceEnd} your server is powered off. Your data stays on it for one calendar month, and then the server is permanently deleted.",
  "office.cancel.scheduledDispute":
    "Your subscription is scheduled to end on {date} because a payment for it was disputed.",
  "office.cancel.scheduledOther":
    "Your subscription is scheduled to end on {date}.",
  "office.cancel.keepByEmail":
    "To keep your office, email <mail>{address}</mail>.",
  "office.cancel.keep": "Keep my office",
  "office.cancel.keepCaveat":
    " Keeping your office means your subscription renews on {date} and normal billing continues.",
  "office.cancel.caveat":
    "Cancelling keeps your office running until the end of the period you have paid for.",
  "office.cancel.cancel": "Cancel my office",
  "office.cancel.planFailed":
    "We could not change your plan just now. Try again in a moment.",
  "office.reinstate.return": "Return to payment",
  "office.reinstate.reinstate": "Reinstate this office",
  "office.refundNotice":
    "You can request a full refund by emailing {address} within 7 days of your first payment. If we refund you, we don't retain the server data for 14 days in case you want to restore it later.",

  // ------------------------------------------------------------- payment failures
  // The sentences of lib/customer-error.ts. The reference code they carry is a
  // support handle, not copy: it stays byte-identical in every language.
  "errors.reference": "Reference: {reference}.",
  "errors.checkoutReservedConfiguration":
    "Payments are down on our side. Your name is reserved, so try again later, or write to {support}.",
  "errors.paymentsConfiguration":
    "Payments are down on our side. Try again later, or write to {support}.",
  "errors.couponRefusedHeld":
    "The promotional code for this office no longer works. Write to {support}.",
  "errors.couponRefusedSetUpAgain":
    "The promotional code for this office no longer works. Set up the office again without it.",
  "errors.checkoutReservedTransient":
    "We could not open a payment page just now. Your name is reserved, so try again in a moment.",
  "errors.reinstatementTransient":
    "We could not open reinstatement payment just now. Try again in a moment.",
  "errors.billingChangeAmbiguous":
    "We could not confirm your change with our payment provider. Check back in a moment before trying again.",
  "errors.providerTransient":
    "We could not reach our payment provider just now. Try again in a moment.",
  "errors.checkoutSessionUnavailable":
    "We could not check your payment page just now - try again in a moment.",
  "errors.checkoutSessionUnsaved":
    "We could not save your payment page just now - try again in a moment.",
  "errors.reinstatementReconciling":
    "We are still processing your earlier payment. Check back in a moment.",

  // ------------------------------------------------------------- refusals
  // The control plane's refusal tables (requests.ts, cancel.ts,
  // reinstatement.ts), keyed by table and code: the office page derives the key
  // from the code the server sends beside its English.
  "refusals.requestNotYours": "We could not find that office.",
  "refusals.requestNotFound": "We could not find that office.",
  "refusals.requestNoBox": "Your server has not been ordered yet.",
  "refusals.requestWindowNotStarted":
    "Hosted Isomux Provisioning does not have a key to your server yet, so it cannot create an invite.",
  "refusals.requestWindowGone":
    "Hosted Isomux Provisioning no longer has a key to your server, so it cannot create a new invite. Contact support if you cannot get in.",
  "refusals.requestWindowUnknown":
    "Hosted Isomux Provisioning cannot confirm whether it still has a key to your server, so it will not create an invite. This office is already with a person.",
  "refusals.requestNotLive": "Your office is not serving yet.",
  "refusals.requestMintInProgress":
    "An invite is already being prepared. Try again in a moment.",
  "refusals.requestRevocationInProgress": "We are already removing our access.",
  "refusals.requestAlreadyRevoked":
    "Hosted Isomux Provisioning has already removed its access.",
  "refusals.requestRestartInProgress": "A restart is already running.",
  "refusals.requestCancellationSuspended":
    "This office cannot be restarted. Your office dashboard shows the options available now.",
  "refusals.requestPaymentSuspended":
    "This office is powered off because a payment failed. To power it back on, update your card and pay the open invoice under Your plan, or contact support.",
  "refusals.requestKeyNotInstalled":
    "Save your server administrator key on your office's page first. This works when the key is on your server.",
  "refusals.requestKeyNotPaid": "Complete the payment for this office first.",
  "refusals.requestKeyInvalid": "That is not a valid SSH public key.",
  "refusals.requestKeyAlreadySaved":
    "This office already has a server administrator key. Only the private key from the first save works.",
  "refusals.requestKeyWindowClosed":
    "Hosted Isomux Provisioning no longer has access to your server, so it cannot add a key. Contact support.",
  "refusals.cancelNotYours": "We could not find that office.",
  "refusals.cancelNoSubscription":
    "We have no subscription for this office yet.",
  "refusals.cancelAlreadyCancelled":
    "Your subscription is already scheduled to end.",
  "refusals.cancelNotCancelled": "Your subscription is not scheduled to end.",
  "refusals.cancelNotCustomerCancel":
    "You did not schedule this cancellation, so you cannot undo it here. Contact support to keep your office.",
  "refusals.cancelSubscriptionEnded":
    "This subscription has ended, so it cannot be changed here. Contact support if you need help.",
  "refusals.reinstatementNotCancelled":
    "This office is not in retained cancellation.",
  "refusals.reinstatementTooLate":
    "The retention period has ended, so we cannot open a reinstatement payment.",
  "refusals.reinstatementPowerOffNotProven":
    "The office has not finished powering off safely. Contact support before paying.",
  "refusals.reinstatementNotSuspended":
    "The retained office is not safely suspended. Contact support before paying.",
  "refusals.reinstatementDeletionStarted":
    "Permanent deletion has already started, so this office cannot be reinstated.",
  "refusals.reinstatementAssetNotRetainable":
    "The retained server is no longer available for reinstatement.",
  "refusals.reinstatementOwnershipMismatch":
    "We could not prove that every subscription for this office belongs to your account.",
  "refusals.reinstatementNoCustomerAccess":
    "We cannot prove that you can enter this office after it starts. Contact support before paying.",
  "refusals.reinstatementOfficeNotFound": "We could not find that office.",
  "refusals.reinstatementSubscriptionNotFound":
    "We could not find that subscription.",
  "refusals.reinstatementAlreadyReinstated":
    "This office is already reinstated.",
  "refusals.signupNameEmpty": "Enter a name for your office.",
  "refusals.signupNameTooLong": "Use 63 characters or fewer.",
  "refusals.signupNameCharacters":
    "Use only letters (a-z), digits and hyphens.",
  "refusals.signupNamePunycode": "A name cannot start with xn--.",
  "refusals.signupNameReserved": "This name is reserved. Choose another one.",
  "refusals.signupNameTaken": "This name is taken. Choose another one.",
  "refusals.signupCouponRefused":
    "This code does not work. Check it, or leave the field empty.",
  "refusals.signupHeldCheckout":
    "You already started this office with another plan or promotional code. Complete that payment from Your offices.",
  "refusals.signupUnpaidOffice":
    "You have an office that is not paid yet. Complete that payment from Your offices first.",
  "refusals.signupOfficeLimit":
    "We cannot accept new offices right now. Try again later.",

  // The refusal of lib/rate-limit.server.ts, past a per-address quota.
  "errors.rateLimited":
    "Too many attempts from your network. Try again in a few minutes.",

  // ------------------------------------------------------------- enterprise
  // The enterprise account of a company's IT (/enterprise): set up, the
  // agreement, and one account page. The agreement text itself is English only
  // (lib/enterprise-agreement-text.ts).
  "nav.enterprise": "Enterprise",
  "enterprise.setup.heading": "Set up an enterprise account",
  "enterprise.setup.lead":
    "For a company that hosts its own Isomux offices. One account holds the seats of all of them.",
  "enterprise.setup.company": "Company",
  "enterprise.setup.billingEmail": "Billing email",
  "enterprise.setup.plan": "Plan",
  "enterprise.setup.monthly": "Monthly: {price} per seat per month",
  "enterprise.setup.yearly": "Yearly: {price} per seat per year",
  "enterprise.setup.yearlyNote":
    "Seats you add during the year are invoiced at the end of that quarter for the rest of the year.",
  "enterprise.setup.seats": "Seats",
  "enterprise.setup.seatsNote":
    "A seat is one member, in any of your Isomux offices. Unlimited agents and devices per seat. Minimum {min} seats.",
  "enterprise.setup.totalMonthly": "Total: {total} per month",
  "enterprise.setup.totalYearly": "Total: {total} per year",
  "enterprise.setup.trial":
    "The first month is free. No card needed: invoices go to the billing email.",
  "enterprise.setup.continue": "Continue",
  "enterprise.invalid.company": "Enter the company name.",
  "enterprise.invalid.billingEmail": "Enter a valid billing email.",
  "enterprise.invalid.seats":
    "Enter a whole number of seats, from {min} to {max}.",
  "enterprise.failed": "That did not work. Try again.",

  "enterprise.agreement.heading": "Sign the agreement",
  "enterprise.agreement.lead":
    "The Isomux Commercial License Agreement for {company} is in English.",
  "enterprise.agreement.download": "Download the agreement (PDF)",
  "enterprise.agreement.name": "Your name",
  "enterprise.agreement.title": "Your title",
  "enterprise.agreement.company": "Company",
  "enterprise.agreement.date": "Date",
  "enterprise.agreement.authority": "I am authorized to sign for {company}",
  "enterprise.agreement.sign": "Sign",
  "enterprise.invalid.name": "Enter your name.",
  "enterprise.invalid.title": "Enter your title.",
  "enterprise.invalid.authority": "Confirm that you may sign for the company.",

  "enterprise.heading": "Enterprise account",
  "enterprise.seats.heading": "Seats",
  "enterprise.seats.inUse.one": "{inUse} of {count} seat in use",
  "enterprise.seats.inUse.other": "{inUse} of {count} seats in use",
  "enterprise.seats.newCount": "New seat count",
  "enterprise.seats.review": "Change",
  "enterprise.seats.quoteMonthly.one":
    "Each month is invoiced for its highest seat count: {count} seat is {total} a month.",
  "enterprise.seats.quoteMonthly.other":
    "Each month is invoiced for its highest seat count: {count} seats is {total} a month.",
  "enterprise.seats.quoteMonthlyLower.one":
    "This month is still invoiced for its highest seat count. From next month: {total} a month for {count} seat.",
  "enterprise.seats.quoteMonthlyLower.other":
    "This month is still invoiced for its highest seat count. From next month: {total} a month for {count} seats.",
  "enterprise.seats.quoteYearly.one":
    "Added seats: {added}, for the {count} month left in the contract year, at {price} per seat per month: {amount}, invoiced on {date}.",
  "enterprise.seats.quoteYearly.other":
    "Added seats: {added}, for the {count} months left in the contract year, at {price} per seat per month: {amount}, invoiced on {date}.",
  "enterprise.seats.confirm": "Confirm",
  "enterprise.seats.cancel": "Cancel",
  "enterprise.seats.belowInUse.one":
    "The seat count cannot go below the {count} seat in use.",
  "enterprise.seats.belowInUse.other":
    "The seat count cannot go below the {count} seats in use.",
  "enterprise.seats.yearlyDecrease":
    "On the yearly plan, the seat count goes down only at renewal, on {date}.",
  "enterprise.appConfirm.notOffered":
    "An app asked for a change that your license does not offer now.",
  "enterprise.seats.stale":
    "The seat count changed to {seats} in the meantime. Check the change again.",

  "enterprise.offices.heading": "Offices",
  "enterprise.offices.empty":
    "No office has joined yet. An office joins when an owner pastes the secret below in it.",
  "enterprise.offices.name": "Office",
  "enterprise.offices.members": "Members",
  "enterprise.offices.lastSeen": "Last check-in",
  "enterprise.offices.unnamed": "Unnamed office",
  "enterprise.offices.rename": "Rename",
  "enterprise.offices.remove": "Remove",
  "enterprise.offices.save": "Save",
  "enterprise.offices.nameLabel": "Office name",
  "enterprise.offices.invalidName": "Enter a name of 1 to {max} characters.",
  "enterprise.offices.removeWarning":
    "Remove this office? Its members stop counting toward your seats. It rejoins if it checks in again.",
  "enterprise.offices.removeConfirm": "Remove office",
  "enterprise.offices.gone":
    "This office is no longer on the account. Reload the page.",

  "enterprise.secret.heading": "Secret",
  "enterprise.secret.lead":
    "Paste this secret in Settings → Office → Enterprise of each of your Isomux offices. Keep it private.",
  "enterprise.secret.show": "Show",
  "enterprise.secret.hide": "Hide",
  "enterprise.secret.copy": "Copy",
  "enterprise.secret.copied": "Copied",
  "enterprise.secret.renew": "Make a new secret",
  "enterprise.secret.copyFailed":
    "Could not copy. Use Show and copy it by hand.",
  "enterprise.secret.renewWarning":
    "The current secret stops working. Paste the new one in each office. An office still on the old secret keeps its members and its counted seats until it gets the new one.",
  "enterprise.secret.renewConfirm": "Make the new secret",

  "enterprise.billing.heading": "Billing",
  "enterprise.billing.monthly": "Monthly, {price} per seat per month",
  "enterprise.billing.yearly": "Yearly, {price} per seat per year",
  "enterprise.billing.negotiatedMonthly":
    "Monthly, at the negotiated price: {note}",
  "enterprise.billing.negotiatedYearly":
    "Yearly, at the negotiated price: {note}",
  "enterprise.seats.quoteNegotiated.one":
    "{count} seat, invoiced at the price in your agreement.",
  "enterprise.seats.quoteNegotiated.other":
    "{count} seats, invoiced at the price in your agreement.",
  "enterprise.billing.renewal": "The contract year renews on {date}.",
  "enterprise.billing.invoices": "Invoices go to {email}.",
  "enterprise.billing.next": "Next invoice on {date}: {amount} so far.",
  "enterprise.billing.nextIfAdded":
    "Next invoice on {date}, only if seats are added before then.",
  "enterprise.billing.portal": "Invoices and payment",

  "enterprise.agreementCard.heading": "Agreement",
  "enterprise.agreementCard.signed": "Signed by {name}, {title}, on {date}.",
  "enterprise.agreementCard.negotiated": "Negotiated agreement on record.",

  "enterprise.over.heading": "Over the seat count",
  "enterprise.over.body":
    "An account goes over its seat count when an office adds members while it cannot reach Isomux, or when an office with more members than the free seats gets the secret. The seat count then goes up to the seats in use, and the invoices count those seats by the same rules.",
  "enterprise.help": "Enterprise help: {email}",

  // ------------------------------------------------------------- unsubscribe
  // The page the unsubscribe link in a welcome mail opens.
  "unsubscribe.heading": "Unsubscribe from the tips",
  "unsubscribe.lead":
    "This stops the tips we email in the first two weeks of your office.",
  "unsubscribe.button": "Unsubscribe",
  "unsubscribe.done": "Done. We will not email you more tips.",
  "unsubscribe.failed": "We could not unsubscribe you just now. Try again.",
  "unsubscribe.noToken":
    "This link is incomplete. Open the unsubscribe link in the email again.",
} as const;

export type Catalog = Readonly<Record<keyof typeof en, string>>;
export type MessageKey = keyof typeof en;
