// Catalan. Informal register throughout (tu, never vostè), short sentences,
// no filler - Nil's copy rule holds in every language (ruling 1).
//
// Typed as a complete record over the English keys, so a missing entry is a
// compile error rather than a page that quietly reads English.
//
// Buttons take the imperative, as the office's catalogs set in S1. Product
// names, plan names, hostnames, SSH commands and the names of the English legal
// documents stay as they are (ruling 11).

import type { Catalog } from "./en";

export const ca: Catalog = {
  "common.signOut": "Tanca la sessió",
  "common.backToOffices": "Les teves oficines",
  "common.continueToPayment": "Continua al pagament",
  "common.openOfficeAndSignIn": "Obre la teva oficina i inicia la sessió",

  "language.label": "Idioma",

  "home.officeHeading": "La teva oficina",
  "home.ready": "a punt",
  "home.notReady": "encara no està a punt",
  "home.ended": "eliminada",
  "home.poweredOff": "apagada",
  "home.viewOffice": "Vés a l'oficina",
  "home.newOffice": "Nova oficina",
  "home.noOffice": "Encara no tens cap oficina. <link>Configura'n una</link>.",
  "nav.offices": "Oficines",
  "nav.menu": "Menú",

  "signIn.heading": "Inicia la sessió",
  "signIn.google": "Continua amb Google",
  "signIn.subheading": "per configurar o gestionar la teva oficina",
  "signIn.planSubheading": "Primer, inicia la sessió o crea un compte.",
  "signIn.newHere": "Primera vegada aquí? <link>Mira els plans</link>",
  "signIn.enterpriseSubheading":
    "per obtenir o gestionar la teva llicència d'Isomux for Enterprise",
  "signIn.enterpriseStepSignIn": "Inicia la sessió",
  "signIn.enterpriseStepAgreement": "Tria les places i signa l'acord",
  "signIn.enterpriseStepOffices":
    "Enganxa el secret de la pàgina del teu compte a cada oficina",
  "signIn.or": "o",
  "signIn.emailLabel": "Correu electrònic",
  "signIn.emailSubmit": "Envia'm un enllaç per correu",
  "signIn.emailSent":
    "Hem enviat un enllaç d'inici de sessió a {email}. Funciona una vegada, durant {minutes} minuts.",
  "signIn.emailAnother": "Fes servir un altre correu",
  "signIn.emailInvalid": "Escriu una adreça de correu electrònic.",
  "signIn.emailUnavailable":
    "L'inici de sessió per correu no funciona per un problema nostre. Torna-ho a provar més tard o escriu a {support}.",
  "signIn.emailFailed":
    "No hem pogut enviar el correu. Torna-ho a provar més tard.",
  "signIn.linkFailed":
    "Aquest enllaç d'inici de sessió ha caducat o ja s'ha fet servir. Demana'n un de nou.",
  "signIn.googleAccountRefused":
    "S'ha tret l'inici de sessió amb Google del teu compte. Inicia la sessió amb un enllaç per correu.",
  "signIn.linkHeading": "Inicia la sessió",
  "signIn.linkSignInAs": "Inicia la sessió com a {email}",
  "signIn.linkInvalid":
    "Aquest enllaç d'inici de sessió no és vàlid. <signin>Demana'n un de nou</signin>.",
  "signIn.mailSubject": "El teu enllaç d'inici de sessió d'Isomux",
  "signIn.mailIntro":
    "Obre aquest enllaç per iniciar la sessió a Hosted Isomux:",
  "signIn.mailIntroEnterprise":
    "Obre aquest enllaç per iniciar la sessió a Isomux for Enterprise:",
  "signIn.mailNote":
    "Funciona una vegada, durant {minutes} minuts. Si no l'has demanat, ignora aquest correu.",

  "home.account": "Compte",
  "account.heading": "Compte",
  "account.email": "Correu",
  "account.newEmailLabel": "Correu nou",
  "account.changeEmailSubmit": "Envia l'enllaç de confirmació",
  "account.changeEmailSent":
    "Hem enviat un enllaç a {email}. Obre'l en {minutes} minuts per confirmar.",
  "account.changeEmailUnchanged": "Aquest ja és el teu correu.",
  "account.changeEmailTaken": "Un altre compte fa servir aquest correu.",
  "account.changeEmailUnavailable":
    "El canvi de correu no funciona per un problema nostre. Torna-ho a provar més tard o escriu a {support}.",
  "account.googleHeading": "Inici de sessió amb Google",
  "account.googleOn": "També pots iniciar sessió amb Google.",
  "account.googleRemove": "Treu l'inici de sessió amb Google",
  "account.googleRemoveNote":
    "Després, inicies sessió amb un enllaç enviat a {email}.",
  "account.googleRemoved": "Inici de sessió amb Google tret.",
  "account.googleRemoveFailed":
    "No hem pogut treure l'inici de sessió amb Google. Torna-ho a provar d'aquí a un moment.",
  "apps.heading": "Apps amb accés",
  "apps.scopeRead":
    "Pot veure el teu compte, les teves oficines i el seu estat, i la teva llicència Enterprise",
  "apps.scopeOffices":
    "Pot reiniciar les teves oficines i preparar canvis perquè els confirmis",
  "apps.scopeLicense":
    "Pot canviar el nom de les oficines de la teva llicència, treure-les i preparar canvis perquè els confirmis",
  "apps.connected": "Connectada el {date}",
  "apps.lastUsed": "Últim ús el {date}",
  "apps.revoke": "Revoca",
  "apps.revokeConfirm": "Revoca l'accés",
  "apps.revokeCancel": "Cancel·la",
  "apps.revokeFailed":
    "No s'ha pogut revocar l'accés. Torna a carregar la pàgina i torna-ho a provar.",
  "consent.heading": "Connecta {app}",
  "consent.from": "Des de {host}",
  "consent.asks":
    "{app} vol fer servir el teu compte d'Isomux Cloud ({email}). Podrà:",
  "consent.scopeRead":
    "Veure el teu compte, les teves oficines i el seu estat, i la teva llicència Enterprise",
  "consent.cannot":
    "No pot canviar res. Pots revocar-ne l'accés a la pàgina del teu compte.",
  "consent.scopeOffices":
    "Reiniciar les teves oficines i preparar una oficina nova, una cancel·lació o un canvi de facturació perquè el confirmis aquí",
  "consent.cannotMore":
    "No pot canviar res més. Pots revocar-ne l'accés a la pàgina del teu compte.",
  "consent.scopeLicense":
    "Canviar el nom de les oficines de la teva llicència i treure-les, i preparar una llicència nova o un canvi de places perquè el confirmis aquí",
  "consent.allow": "Permet",
  "consent.deny": "Denega",
  "consent.failed": "No ha funcionat. Torna-ho a provar.",
  "consent.badRequest":
    "Aquesta sol·licitud de connexió no és vàlida. Torna a l'app i connecta't de nou.",
  "consent.signIn": "Inicia la sessió per connectar {app}.",
  "consent.signInButton": "Inicia la sessió",
  "account.confirmHeading": "Canvia el correu",
  "account.confirmButton": "Canvia el correu a {email}",
  "account.confirmDone": "El teu correu ara és {email}.",
  "account.confirmFailed":
    "No hem pogut canviar el teu correu ara mateix. Torna-ho a provar d'aquí a un moment.",
  "account.linkInvalid":
    "Aquest enllaç no és vàlid. <account>Demana'n un de nou</account>.",
  "account.linkFailed":
    "Aquest enllaç ha caducat o ja s'ha fet servir. <account>Demana'n un de nou</account>.",
  "account.confirmSignIn":
    "<signin>Inicia la sessió</signin> al compte que ha demanat aquest canvi i torna a obrir l'enllaç del correu.",
  "account.confirmOtherAccount":
    "Has iniciat la sessió en un altre compte. <signin>Inicia la sessió</signin> al que ha demanat aquest canvi i torna a obrir l'enllaç del correu.",
  "account.mailSubject": "Confirma el teu correu nou d'Isomux",
  "account.mailIntro":
    "Obre aquest enllaç perquè aquest sigui el teu correu de Hosted Isomux:",
  "account.noticeSubject": "El teu correu d'Isomux ha canviat",
  "account.noticeBody":
    "El teu correu de Hosted Isomux ara és {email}. Si no has fet aquest canvi, escriu a {support}.",

  "signup.heading": "Configura la teva oficina",
  "signup.continue": "Continua el registre",
  "signup.changeNameOrPlan": "Tria un altre nom o pla",
  "signup.officeName": "Nom de l'oficina",
  "signup.addressPreview":
    "La teva oficina serà <name>{hostname}</name>. No es pot canviar després de la configuració.",
  "signup.choosePlan": "Tria la teva oficina",
  "signup.taxNote":
    "És possible que s'afegeixin impostos en pagar i que el preu aparegui en la teva moneda.",
  "signup.planChangeNote":
    "Canviar de pla després del registre encara no està disponible.",
  "signup.couponLabel": "Codi promocional (opcional)",
  "signup.couponHint": "Si has rebut un codi promocional, introdueix-lo aquí.",
  "signup.keyLabel": "Desa la clau d'administrador del teu servidor",
  "signup.keyNote":
    "Aquesta clau dona accés a tot el teu servidor, no només a l'oficina d'Isomux. La necessites per instal·lar programari com a administrador i per gestionar o reparar el teu servidor. S'ha generat al teu navegador i només se't mostra a tu. Desa-la en un lloc on només tu hi tinguis accés. No en podem crear una altra més tard perquè ens bloquegem l'accés al teu servidor després de la configuració.",
  "signup.keyHowTo":
    "<label>Com fer-la servir:</label> És una clau privada SSH. Un chatbot et pot guiar per fer-la servir i accedir al teu servidor des d'un terminal, o un agent que s'executi al teu ordinador la pot fer servir per accedir al servidor per tu.",
  "signup.keyHide": "Amaga",
  "signup.keyReveal": "Mostra",
  "signup.keyCopy": "Copia",
  "signup.keyCopied": "Copiada",
  "signup.keyDownload": "Descarrega la clau privada",
  "signup.keySaved": "L'he desada",
  "signup.cryptoError":
    "El teu navegador no pot crear la clau d'administrador del servidor en aquesta pàgina. Obre aquesta pàgina per HTTPS en un navegador actual i torna-ho a provar.",
  "signup.clipboardError":
    "No s'ha pogut copiar la clau. Fes servir Mostra i copia-la a mà.",
  "signup.checkoutError":
    "No hem pogut obrir una pàgina de pagament ara mateix. Torna-ho a provar d'aquí a un moment.",
  "signup.refusedError":
    "No hem pogut continuar el registre. Recarrega la pàgina i torna-ho a provar.",

  "policy.notice":
    "Abans de pagar, revisa <terms>Terms of Service</terms>, <privacy>Privacy Policy</privacy> i <refund>Refund Policy</refund>.",

  "plan.priceLine": "{amount}/{period}",
  "plan.amount.usd": "{amount}\u00a0USD",
  "plan.amount.eur": "{amount}\u00a0€",
  "plan.period.month": "mes",
  "plan.nameAndPrice": "{plan}, {price}",

  "steps.labelWaitingForPayment": "Esperant el pagament",
  "steps.labelCreateInstance": "Demanant el teu servidor",
  "steps.labelWaitForAddress": "Esperant l'adreça del servidor",
  "steps.labelWaitForSsh": "Esperant que el servidor respongui",
  "steps.labelFirstContact": "Assegurant el nostre accés temporal",
  "steps.labelInstallCustomerKey": "Instal·lant la teva clau SSH",
  "steps.labelArmRevocation": "Programant la caducitat del nostre accés",
  "steps.labelWaitForPackageManager":
    "Esperant el gestor de paquets del servidor",
  "steps.labelSetDns": "Configurant l'adreça de la teva oficina",
  "steps.labelRunInstaller": "Instal·lant Isomux",
  "steps.labelRestartForUpdates":
    "Acabant les actualitzacions del teu servidor",
  "steps.labelVerifyHttps": "Comprovant la teva oficina per HTTPS",
  "steps.labelMintInvite": "Preparant la teva invitació de propietari",
  "steps.labelRevokeAccess": "Retirant el nostre accés",
  "steps.labelPowerOff": "Suspenent l'oficina",
  "steps.labelReboot": "Reiniciant el teu servidor",
  "steps.labelPowerOn": "Recuperant la teva oficina",
  "steps.labelExpireCheckout":
    "Tancant un pagament de reactivació sense acabar",
  "steps.labelCancelAsset": "Cancel·lant el teu servidor amb el proveïdor",
  "steps.labelRemoveDns": "Retirant l'adreça de la teva oficina",
  "steps.labelRepointDns": "Actualitzant l'adreça de la teva oficina",
  "steps.labelPaymentNotice": "Enviant-te per correu la data d'eliminació",
  "steps.labelPaymentReminder":
    "Enviant-te per correu un recordatori de la data d'eliminació",

  "stepState.waiting": "sense començar",
  "stepState.active": "en curs",
  "stepState.checking": "comprovant",
  "stepState.done": "fet",
  "stepState.failed": "fallit",

  "office.duration.hours.one": "{count} hora",
  "office.duration.hours.other": "{count} hores",
  "office.duration.minutes.one": "{count} minut",
  "office.duration.minutes.other": "{count} minuts",
  "office.duration.seconds.one": "{count} segon",
  "office.duration.seconds.other": "{count} segons",
  "office.runningFor": "en marxa des de fa {spoken}",
  "office.took": ", ha trigat {spoken}",

  "office.navLabel": "Navegació de l'oficina",
  "office.completePayment":
    "Completa el pagament per començar a demanar el teu servidor.",
  "office.paymentOver":
    "La pàgina de pagament d'aquesta oficina ha caducat. <link>Torna a configurar l'oficina</link>.",
  "office.openOffice": "Obre la teva oficina",
  "office.setupTime.addKey":
    "La configuració sol trigar uns 10 minuts. Afegeix la teva clau abans de tancar aquesta pàgina.",
  "office.setupTime.canClose":
    "La configuració sol trigar uns 10 minuts. Pots tancar aquesta pàgina i tornar quan acabi per aconseguir la teva invitació.",
  "office.progressHeading": "Progrés",
  "office.otherWorkHeading": "Altres tasques en aquesta oficina",
  "office.gettingInHeading": "Com entrar-hi",
  "office.sshAccess": "El teu accés SSH: <cmd>{command}</cmd>",
  "office.sshKeyPath": "camí a la teva clau privada",
  "office.sshKeyNote":
    "La teva clau privada és la clau d'administrador del servidor que vas desar per a aquesta oficina.",
  "serverKey.heading": "Clau d'administrador del servidor",
  "serverKey.once":
    "Només ho pots fer una vegada, així que comprova abans que tens el fitxer.",
  "serverKey.save": "Afegeix aquesta clau al meu servidor",
  "serverKey.saving": "S'està desant...",
  "serverKey.failed":
    "No hem pogut confirmar que la clau s'hagi desat. Torna-ho a provar d'aquí a un moment; la clau que vas descarregar continua sent la mateixa.",
  "serverKey.deadline":
    "Fes-ho abans del {date}. Després, ningú podrà afegir una clau ni obrir aquesta oficina.",
  "serverKey.installing": "La teva clau està desada.",
  "serverKey.installed": "La teva clau és al teu servidor.",
  "serverKey.foreign":
    "Ja es va desar una clau per a aquesta oficina des d'una altra pàgina. Només funciona el fitxer de clau d'aquella pàgina. Si vas descarregar un fitxer de clau des d'aquesta pàgina, esborra'l.",
  "serverKey.missed":
    "El termini per configurar l'accés a aquesta oficina s'ha acabat i no té clau d'administrador. Encara ningú ha obert l'oficina, així que no es perd cap feina. Escriu a <mail>{address}</mail> i t'ajudarem a configurar-ne una de nova.",

  "office.notAnswering": "no respon",
  "office.attention.seen": " (ja ho hem vist)",
  "office.attention.down.heading": "La teva oficina no respon",
  "office.attention.setup.heading": "Hem de revisar la teva configuració",
  "office.attention.problem.heading": "Hem de revisar la teva oficina",
  "office.attention.downSince": "Des de",
  "office.attention.toldAt": "Se'ns va avisar",
  "office.attention.restartedAt": "Últim reinici",
  "office.attention.emailAfter": "Escriu-nos després de",
  "office.attention.restartFailed":
    "El reinici no l'ha recuperada. Un altre probablement no ajudarà.",
  "office.attention.downOpens":
    "Si pots obrir la teva oficina, ignora aquest missatge: només fallen les nostres comprovacions.",
  "office.attention.downWait":
    "Comprovem la teva oficina cada minut. Si aquest missatge encara hi és després d'aquesta hora, escriu a <mail>{address}</mail>.",
  "office.attention.downEmail":
    "Escriu ara a <mail>{address}</mail> i t'ajudarem.",
  "office.attention.downNoAccess":
    "No podem veure l'interior del teu servidor, així que escriu ara a <mail>{address}</mail> i t'ajudarem.",
  "office.attention.wait":
    "Ara no has de fer res. Si aquest missatge encara hi és després d'aquesta hora, escriu a <mail>{address}</mail>.",
  "office.attention.overdue":
    "Encara no està resolt. Escriu ara a <mail>{address}</mail> i t'ajudarem.",
  "attention.labelSetupSlow":
    "Un pas de la configuració triga més del que esperàvem.",
  "attention.labelSetupOverdue":
    "Un pas de la configuració ha superat el seu límit de temps.",
  "attention.labelSetupProblem":
    "Un pas de la configuració no ha anat com esperàvem.",
  "attention.labelOfficeProblem":
    "Un pas per a la teva oficina no ha acabat com esperàvem.",

  "office.access.notStarted":
    "Hosted Isomux Provisioning encara no té una clau del teu servidor.",
  "office.access.gone":
    "Hosted Isomux Provisioning ja no té una clau del teu servidor.",
  "office.access.needsAttention":
    "Hosted Isomux Provisioning no pot confirmar si encara té una clau del teu servidor.",
  "office.access.holdsUntil":
    "Hosted Isomux Provisioning té una clau temporal del teu servidor, fins al {date} com a màxim.",
  "office.access.holds":
    "Hosted Isomux Provisioning té una clau temporal del teu servidor.",

  "office.invite.heading": "Aconsegueix la teva invitació de propietari",
  "office.invite.notYet": "Espera que l'oficina estigui servint.",
  "office.invite.needsKey":
    "Podràs aconseguir la invitació quan la clau d'administrador sigui al teu servidor.",
  "office.invite.get": "Aconsegueix la meva invitació de propietari",
  "office.invite.resend": "Envia'm una invitació nova",
  "office.invite.resendCaveat":
    "Una invitació nova substitueix l'anterior, que deixa de funcionar.",
  "office.invite.closed":
    "Hosted Isomux Provisioning ja no pot crear invitacions per a aquesta oficina. Si no hi pots entrar, contacta amb el suport.",
  "office.invite.asking": "Demanant una invitació...",
  "office.invite.failed":
    "No hem pogut preparar una invitació. Torna-la a demanar.",
  "office.invite.waiting": "Preparant la teva invitació. Triga uns segons.",
  "office.invite.gone":
    "Aquesta invitació ja no està disponible. Demana'n una de nova.",
  "office.invite.slow":
    "Preparar la teva invitació triga més del que esperàvem. Torna-la a demanar.",
  "office.invite.askFailed":
    "No hem pogut demanar una invitació ara mateix. Torna-ho a provar d'aquí a un moment.",
  "office.invite.linkNote":
    "Obre'l des del perfil del navegador on faràs servir l'oficina (no en incògnit). Funciona un cop i desapareix al cap de cinc minuts; si el perds, demana'n un altre. Pots afegir els teus altres dispositius més tard des de dins de l'oficina.",

  "office.signIn.shownOnce":
    "El teu enllaç s'ha mostrat un cop i no es desa. Demana'n un altre a dalt si encara has d'iniciar la sessió.",
  "office.signIn.adopted":
    "Obre la teva oficina a dalt i comprova que funciona en aquest navegador.",
  "office.signIn.pending":
    "El teu enllaç d'accés apareixerà aquí quan la invitació estigui a punt.",

  "office.handoff.heading":
    "Confirma l'accés a l'oficina i retira el nostre accés",
  "office.handoff.warning":
    "<strong>Primer obre la teva oficina i inicia la sessió.</strong> Si retires el nostre accés abans de fer-ho, et pots quedar sense poder entrar, perquè ja no et podrem crear cap invitació.",
  "office.handoff.confirm":
    "Fes clic per confirmar que la teva oficina està oberta en aquest navegador.",
  "office.handoff.inviteRequired":
    "Aconsegueix la teva invitació de propietari i obre la teva oficina abans de confirmar.",
  "office.handoff.remove": "Retira l'accés de Hosted Isomux Provisioning",
  "office.handoff.removing": "Retirant l'accés temporal...",
  "office.handoff.pending":
    "Hem rebut la teva sol·licitud. Estem retirant el nostre accés temporal.",
  "office.handoff.failed":
    "No hem pogut retirar el nostre accés ara mateix. Torna-ho a provar d'aquí a un moment.",

  "office.revocation.heading": "Retirada de l'accés",
  "office.revocation.done":
    "Hosted Isomux Provisioning ja no té una clau del teu servidor. Ho hem confirmat intentant reconnectar-hi i sent rebutjats.",
  "office.revocation.failed":
    "No hem pogut retirar la nostra clau i hem demanat a una persona que ho acabi. La caducitat del teu propi servidor la retira igualment en la data màxima que es mostra a dalt.",
  "office.revocation.checking":
    "Estem retirant la nostra clau i encara no ho hem pogut confirmar. Hem demanat a una persona que ho comprovi. La caducitat del teu propi servidor la retira igualment en la data màxima que es mostra a dalt.",
  "office.revocation.removing":
    "Estem retirant la nostra clau del teu servidor.",

  "office.livenessHeading": "Respon?",
  "office.liveness.unreachable":
    "La teva oficina no ha respost a les últimes {strikes} comprovacions: {words}.",
  "office.liveness.strike": "L'última comprovació no ha arribat: {words}.",
  "office.liveness.ok": "Comprovat ara mateix: {words}.",
  "liveness.labelDns": "esperant que el nom es resolgui",
  "liveness.labelWrongBox": "el nom apunta a un altre lloc",
  "liveness.labelTcp": "esperant que l'oficina accepti connexions",
  "liveness.labelTls": "esperant el certificat",
  "liveness.labelReadyz": "esperant que l'oficina es declari a punt",
  "liveness.labelOk": "l'oficina està servint",
  "liveness.labelLocked": "l'oficina està bloquejada pel seu propietari",

  "office.restartHeading": "Reinici",
  "office.restartCaveat":
    "Reiniciar apaga i encén tot el servidor, no només Isomux. Interromp tots els agents que estiguin en marxa i triga un parell de minuts.",
  "office.restart": "Reinicia el meu servidor",
  "office.restarting": "Reiniciant...",
  "office.action.restartServer": "reiniciar el teu servidor",
  "office.mailRelay.heading": "Clau del relé de correu",
  "office.mailRelay.lead":
    "Les oficines noves ja tenen clau: crea'n una només per a oficines antigues o per canviar-la. Una de nova atura el correu d'inici de sessió fins que l'enganxis a l'oficina: Configuració → Oficina → Correu.",
  "office.mailRelay.make": "Crea una clau",
  "office.mailRelay.confirmWarning":
    "Vols crear una clau nova? Si la teva oficina ja en té una, deixa de funcionar a l'instant.",
  "office.mailRelay.confirm": "Crea la clau",
  "office.mailRelay.once": "Copia-la ara: només es mostra una vegada.",
  "office.mailRelay.failed": "No s'ha pogut crear la clau. Torna-ho a provar.",
  "office.action.failed":
    "No hem pogut {action} ara mateix. Torna-ho a provar d'aquí a un moment.",

  "office.planHeading": "El teu pla",
  "office.plan.waitingForPayment": "esperant la confirmació del pagament",
  "office.plan.noCharge": ", sense càrrec",
  "office.plan.periodEnds": "el període acaba el {date}",
  "office.plan.nextInvoice": "propera factura {date}",
  "appConfirm.offered":
    "Una app ha demanat aquest canvi. Per fer-lo, selecciona {button} a sota.",
  "office.appConfirm.notOffered":
    "Una app ha demanat un canvi que aquesta oficina no ofereix ara.",
  "office.billingPortal": "Factures i pagament",
  "office.action.openBillingPortal": "obrir la pàgina de pagament",

  "office.cancel.pendingCancel":
    "Hem demanat a Stripe que cancel·li la teva subscripció. Aquesta pàgina s'actualitza quan Stripe ho confirma.",
  "office.cancel.pendingUncancel":
    "Hem demanat a Stripe que mantingui la teva subscripció. Aquesta pàgina s'actualitza quan Stripe ho confirma.",
  "office.cancel.ended": "Aquesta oficina s'ha eliminat.",
  "office.cancel.reinstatePending":
    "La teva oficina continua apagada mentre el pagament està pendent. Completa el pagament abans del {deadline} per reactivar aquesta mateixa oficina.",
  "office.cancel.reinstateExpired":
    "S'ha arribat a la data límit de reactivació. Aquest pagament ja no pot reactivar l'oficina.",
  "office.cancel.suspended":
    "La teva oficina està apagada. Reactiva la teva subscripció abans del {date} per restaurar-la, o contacta amb el suport per tenir accés temporal gratuït a la teva oficina i treure'n les dades. Després del {date}, la teva oficina no es pot recuperar.",
  "office.cancel.retentionEnded":
    "El període de retenció d'aquesta oficina s'ha acabat. Ja no es pot recuperar.",
  "office.cancel.powerOffLaunch":
    "La teva subscripció es va acabar el {endedAt}. La teva oficina s'està apagant. Reactiva la teva subscripció abans del {date} per restaurar-la, o contacta amb el suport per tenir accés temporal gratuït a la teva oficina i treure'n les dades. Després del {date}, la teva oficina no es pot recuperar.",
  "office.cancel.restartRefusedLaunch":
    "Aquesta oficina no es pot reiniciar. El tauler de la teva oficina mostra les opcions disponibles ara.",
  "office.cancel.grace":
    "La teva subscripció es va acabar el {endedAt}. La teva oficina continua servint fins al {graceEnd} perquè puguis treure la teva feina. Després d'això el teu servidor s'apaga.",
  "office.cancel.restartRefused":
    "Aquesta oficina no es pot reiniciar aquí després de la suspensió. Contacta amb el suport si necessites ajuda.",
  "office.cancel.scheduledLaunch":
    "La teva subscripció està programada per acabar el {date}. La teva oficina funciona durant el període que has pagat i s'apaga quan aquest període s'acaba.",
  "office.cancel.scheduledLaunchRetention":
    "Conservem les dades del servidor durant 14 dies. Durant aquest temps, reactiva la teva subscripció per restaurar la mateixa oficina, o contacta amb el suport per tenir accés temporal gratuït a la teva oficina i treure'n les dades. Després d'això, la teva oficina no es pot recuperar.",
  "office.cancel.scheduled":
    "La teva subscripció està programada per acabar el {date}. La teva oficina continua servint fins al {date}, i després 7 dies més fins al {graceEnd}.",
  "office.cancel.scheduledAfter":
    "Després del {graceEnd} el teu servidor s'apaga. Les teves dades s'hi queden durant un mes natural, i després el servidor s'elimina de manera permanent.",
  "office.cancel.scheduledDispute":
    "La teva subscripció està programada per acabar el {date} perquè se n'ha disputat un pagament.",
  "office.cancel.scheduledOther":
    "La teva subscripció està programada per acabar el {date}.",
  "office.cancel.keepByEmail":
    "Per conservar la teva oficina, escriu a <mail>{address}</mail>.",
  "office.cancel.keep": "Mantén la meva oficina",
  "office.cancel.keepCaveat":
    " Mantenir la teva oficina vol dir que la teva subscripció es renova el {date} i la facturació normal continua.",
  "office.cancel.caveat":
    "Cancel·lar manté la teva oficina en marxa fins al final del període que has pagat.",
  "office.cancel.cancel": "Cancel·la la meva oficina",
  "office.cancel.planFailed":
    "No hem pogut canviar el teu pla ara mateix. Torna-ho a provar d'aquí a un moment.",
  "office.reinstate.return": "Torna al pagament",
  "office.reinstate.reinstate": "Reactiva aquesta oficina",
  "office.refundNotice":
    "Pots demanar un reemborsament complet escrivint a {address} dins dels 7 dies següents al teu primer pagament. Si et reemborsem, no conservem les dades del servidor durant 14 dies per si la vols restaurar més tard.",

  "errors.reference": "Referència: {reference}.",
  "errors.checkoutReservedConfiguration":
    "Els pagaments no funcionen per un problema nostre. El teu nom està reservat, així que torna-ho a provar més tard o escriu a {support}.",
  "errors.paymentsConfiguration":
    "Els pagaments no funcionen per un problema nostre. Torna-ho a provar més tard o escriu a {support}.",
  "errors.couponRefusedHeld":
    "El codi promocional d'aquesta oficina ja no funciona. Escriu a {support}.",
  "errors.couponRefusedSetUpAgain":
    "El codi promocional d'aquesta oficina ja no funciona. Torna a configurar l'oficina sense el codi.",
  "errors.checkoutReservedTransient":
    "No hem pogut obrir una pàgina de pagament ara mateix. El teu nom està reservat, així que torna-ho a provar d'aquí a un moment.",
  "errors.reinstatementTransient":
    "No hem pogut obrir el pagament de reactivació ara mateix. Torna-ho a provar d'aquí a un moment.",
  "errors.billingChangeAmbiguous":
    "No hem pogut confirmar el teu canvi amb el nostre proveïdor de pagaments. Comprova-ho d'aquí a un moment abans de tornar-ho a provar.",
  "errors.providerTransient":
    "No hem pogut contactar amb el nostre proveïdor de pagaments ara mateix. Torna-ho a provar d'aquí a un moment.",
  "errors.checkoutSessionUnavailable":
    "No hem pogut comprovar la teva pàgina de pagament ara mateix - torna-ho a provar d'aquí a un moment.",
  "errors.checkoutSessionUnsaved":
    "No hem pogut desar la teva pàgina de pagament ara mateix - torna-ho a provar d'aquí a un moment.",
  "errors.reinstatementReconciling":
    "Encara estem processant el teu pagament anterior. Torna-ho a consultar d'aquí a un moment.",

  "refusals.requestNotYours": "No hem trobat aquesta oficina.",
  "refusals.requestNotFound": "No hem trobat aquesta oficina.",
  "refusals.requestNoBox": "El teu servidor encara no s'ha demanat.",
  "refusals.requestWindowNotStarted":
    "Hosted Isomux Provisioning encara no té una clau del teu servidor, així que no pot crear una invitació.",
  "refusals.requestWindowGone":
    "Hosted Isomux Provisioning ja no té una clau del teu servidor, així que no pot crear una invitació nova. Si no pots entrar, contacta amb el suport.",
  "refusals.requestWindowUnknown":
    "Hosted Isomux Provisioning no pot confirmar si encara té una clau del teu servidor, així que no crearà cap invitació. Una persona ja està revisant aquesta oficina.",
  "refusals.requestNotLive": "La teva oficina encara no està en servei.",
  "refusals.requestMintInProgress":
    "Ja s'està preparant una invitació. Torna-ho a provar d'aquí a un moment.",
  "refusals.requestRevocationInProgress": "Ja estem retirant el nostre accés.",
  "refusals.requestAlreadyRevoked":
    "Hosted Isomux Provisioning ja ha retirat el seu accés.",
  "refusals.requestRestartInProgress": "Ja hi ha un reinici en curs.",
  "refusals.requestCancellationSuspended":
    "Aquesta oficina no es pot reiniciar. El tauler de la teva oficina mostra les opcions disponibles ara.",
  "refusals.requestPaymentSuspended":
    "Aquesta oficina està apagada perquè ha fallat un pagament. Per tornar-la a engegar, actualitza la targeta i paga la factura pendent a El teu pla, o contacta amb el suport.",
  "refusals.requestKeyNotInstalled":
    "Desa primer la clau d'administrador del teu servidor a la pàgina de la teva oficina. Això funciona quan la clau és al teu servidor.",
  "refusals.requestKeyNotPaid":
    "Completa primer el pagament d'aquesta oficina.",
  "refusals.requestKeyInvalid": "Aquesta no és una clau pública SSH vàlida.",
  "refusals.requestKeyAlreadySaved":
    "Aquesta oficina ja té una clau d'administrador del servidor. Només funciona la clau privada que es va desar primer.",
  "refusals.requestKeyWindowClosed":
    "Hosted Isomux Provisioning ja no té accés al teu servidor, així que no pot afegir cap clau. Contacta amb el suport.",
  "refusals.cancelNotYours": "No hem trobat aquesta oficina.",
  "refusals.cancelNoSubscription":
    "Encara no tenim cap subscripció per a aquesta oficina.",
  "refusals.cancelAlreadyCancelled":
    "La teva subscripció ja està programada per acabar.",
  "refusals.cancelNotCancelled":
    "La teva subscripció no està programada per acabar.",
  "refusals.cancelNotCustomerCancel":
    "No has programat tu aquesta cancel·lació, així que no la pots desfer aquí. Contacta amb el suport per conservar la teva oficina.",
  "refusals.cancelSubscriptionEnded":
    "Aquesta subscripció ha acabat, així que no es pot canviar aquí. Contacta amb el suport si necessites ajuda.",
  "refusals.reinstatementNotCancelled":
    "Aquesta oficina no està cancel·lada i conservada.",
  "refusals.reinstatementTooLate":
    "El període de retenció ha acabat, així que no podem obrir un pagament de reactivació.",
  "refusals.reinstatementPowerOffNotProven":
    "L'oficina encara no ha acabat d'apagar-se de manera segura. Contacta amb el suport abans de pagar.",
  "refusals.reinstatementNotSuspended":
    "L'oficina conservada no està suspesa de manera segura. Contacta amb el suport abans de pagar.",
  "refusals.reinstatementDeletionStarted":
    "L'eliminació definitiva ja ha començat, així que aquesta oficina no es pot reactivar.",
  "refusals.reinstatementAssetNotRetainable":
    "El servidor conservat ja no està disponible per reactivar-lo.",
  "refusals.reinstatementOwnershipMismatch":
    "No hem pogut comprovar que totes les subscripcions d'aquesta oficina pertanyen al teu compte.",
  "refusals.reinstatementNoCustomerAccess":
    "No podem comprovar que puguis entrar a aquesta oficina quan s'iniciï. Contacta amb el suport abans de pagar.",
  "refusals.reinstatementOfficeNotFound": "No hem trobat aquesta oficina.",
  "refusals.reinstatementSubscriptionNotFound":
    "No hem trobat aquesta subscripció.",
  "refusals.reinstatementAlreadyReinstated":
    "Aquesta oficina ja està reactivada.",
  "refusals.signupNameEmpty": "Escriu un nom per a la teva oficina.",
  "refusals.signupNameTooLong": "Fes servir 63 caràcters com a màxim.",
  "refusals.signupNameCharacters":
    "Fes servir només lletres (a-z), números i guions.",
  "refusals.signupNamePunycode": "Un nom no pot començar per xn--.",
  "refusals.signupNameReserved": "Aquest nom està reservat. Tria'n un altre.",
  "refusals.signupNameTaken": "Aquest nom ja està en ús. Tria'n un altre.",
  "refusals.signupCouponRefused":
    "Aquest codi no funciona. Revisa'l o deixa el camp buit.",
  "refusals.signupHeldCheckout":
    "Ja has començat aquesta oficina amb un altre pla o un altre codi promocional. Completa aquell pagament des de Les teves oficines.",
  "refusals.signupUnpaidOffice":
    "Tens una oficina sense pagar. Completa primer aquell pagament des de Les teves oficines.",
  "refusals.signupOfficeLimit":
    "Ara mateix no podem acceptar oficines noves. Torna-ho a provar més tard.",
  "errors.rateLimited":
    "Massa intents des de la teva xarxa. Torna-ho a provar d'aquí a uns minuts.",
  // ------------------------------------------------------------- enterprise
  "nav.enterprise": "Empresa",
  "enterprise.setup.heading": "Crear un compte d'empresa",
  "enterprise.setup.lead":
    "Per a una empresa que allotja les seves pròpies oficines d'Isomux. Un compte reuneix les places de totes.",
  "enterprise.setup.company": "Empresa",
  "enterprise.setup.billingEmail": "Correu de facturació",
  "enterprise.setup.plan": "Pla",
  "enterprise.setup.monthly": "Mensual: {price} per plaça al mes",
  "enterprise.setup.yearly": "Anual: {price} per plaça l'any",
  "enterprise.setup.yearlyNote":
    "Les places que afegeixis durant l'any es facturen al final d'aquell trimestre per la resta de l'any.",
  "enterprise.setup.seats": "Places",
  "enterprise.setup.seatsNote":
    "Una plaça és un membre, en qualsevol de les teves oficines d'Isomux. Agents i dispositius il·limitats per plaça. Mínim {min} places.",
  "enterprise.setup.totalMonthly": "Total: {total} al mes",
  "enterprise.setup.totalYearly": "Total: {total} l'any",
  "enterprise.setup.trial":
    "El primer mes és gratuït. No cal targeta: les factures arriben al correu de facturació.",
  "enterprise.setup.continue": "Continua",
  "enterprise.invalid.company": "Escriu el nom de l'empresa.",
  "enterprise.invalid.billingEmail": "Escriu un correu de facturació vàlid.",
  "enterprise.invalid.seats":
    "Escriu un nombre enter de places, de {min} a {max}.",
  "enterprise.failed": "No ha funcionat. Torna-ho a provar.",
  "enterprise.agreement.heading": "Signar l'acord",
  "enterprise.agreement.lead":
    "L'Isomux Commercial License Agreement per a {company} és en anglès.",
  "enterprise.agreement.download": "Baixa l'acord (PDF)",
  "enterprise.agreement.name": "El teu nom",
  "enterprise.agreement.title": "El teu càrrec",
  "enterprise.agreement.company": "Empresa",
  "enterprise.agreement.date": "Data",
  "enterprise.agreement.authority":
    "Tinc autorització per signar en nom de {company}",
  "enterprise.agreement.sign": "Signa",
  "enterprise.invalid.name": "Escriu el teu nom.",
  "enterprise.invalid.title": "Escriu el teu càrrec.",
  "enterprise.invalid.authority":
    "Confirma que pots signar en nom de l'empresa.",
  "enterprise.heading": "Compte d'empresa",
  "enterprise.seats.heading": "Places",
  "enterprise.seats.inUse.one": "{inUse} de {count} plaça en ús",
  "enterprise.seats.inUse.other": "{inUse} de {count} places en ús",
  "enterprise.seats.newCount": "Nou nombre de places",
  "enterprise.seats.review": "Canvia",
  "enterprise.seats.quoteMonthly.one":
    "Cada mes es factura pel seu nombre més alt de places: {count} plaça és {total} al mes.",
  "enterprise.seats.quoteMonthly.other":
    "Cada mes es factura pel seu nombre més alt de places: {count} places són {total} al mes.",
  "enterprise.seats.quoteMonthlyLower.one":
    "Aquest mes encara es factura pel seu nombre més alt de places. A partir del mes vinent: {total} al mes per {count} plaça.",
  "enterprise.seats.quoteMonthlyLower.other":
    "Aquest mes encara es factura pel seu nombre més alt de places. A partir del mes vinent: {total} al mes per {count} places.",
  "enterprise.seats.quoteYearly.one":
    "Places afegides: {added}, durant {count} mes restant de l'any de contracte, a {price} per plaça al mes: {amount}, facturat el {date}.",
  "enterprise.seats.quoteYearly.other":
    "Places afegides: {added}, durant els {count} mesos restants de l'any de contracte, a {price} per plaça al mes: {amount}, facturat el {date}.",
  "enterprise.seats.confirm": "Confirma",
  "enterprise.seats.cancel": "Cancel·la",
  "enterprise.seats.belowInUse.one":
    "El nombre de places no pot baixar de la {count} plaça en ús.",
  "enterprise.seats.belowInUse.other":
    "El nombre de places no pot baixar de les {count} places en ús.",
  "enterprise.seats.yearlyDecrease":
    "Al pla anual, el nombre de places només baixa a la renovació, el {date}.",
  "enterprise.appConfirm.notOffered":
    "Una app ha demanat un canvi que la teva llicència no ofereix ara.",
  "enterprise.seats.stale":
    "El nombre de places ha canviat a {seats} mentrestant. Revisa el canvi de nou.",
  "enterprise.offices.heading": "Oficines",
  "enterprise.offices.empty":
    "Encara no s'hi ha unit cap oficina. Una oficina s'hi uneix quan un propietari hi enganxa el secret de sota.",
  "enterprise.offices.name": "Oficina",
  "enterprise.offices.members": "Membres",
  "enterprise.offices.lastSeen": "Últim contacte",
  "enterprise.offices.unnamed": "Oficina sense nom",
  "enterprise.offices.rename": "Canvia el nom",
  "enterprise.offices.remove": "Treu",
  "enterprise.offices.save": "Desa",
  "enterprise.offices.nameLabel": "Nom de l'oficina",
  "enterprise.offices.invalidName": "Escriu un nom d'1 a {max} caràcters.",
  "enterprise.offices.removeWarning":
    "Vols treure aquesta oficina? Els seus membres deixen de comptar a les teves places. Torna a unir-se si contacta de nou.",
  "enterprise.offices.removeConfirm": "Treu l'oficina",
  "enterprise.offices.gone":
    "Aquesta oficina ja no és al compte. Torna a carregar la pàgina.",
  "enterprise.secret.heading": "Secret",
  "enterprise.secret.lead":
    "Enganxa aquest secret a Configuració → Oficina → Enterprise de cadascuna de les teves oficines d'Isomux. Mantén-lo en privat.",
  "enterprise.secret.show": "Mostra",
  "enterprise.secret.hide": "Amaga",
  "enterprise.secret.copy": "Copia",
  "enterprise.secret.copied": "Copiat",
  "enterprise.secret.copyFailed":
    "No s'ha pogut copiar. Fes servir Mostra i copia'l a mà.",
  "enterprise.secret.renew": "Crea un secret nou",
  "enterprise.secret.renewWarning":
    "El secret actual deixa de funcionar. Enganxa el nou a cada oficina. Una oficina que encara tingui el secret antic conserva els seus membres i les seves places comptades fins que rebi el nou.",
  "enterprise.secret.renewConfirm": "Crea el secret nou",
  "enterprise.billing.heading": "Facturació",
  "enterprise.billing.monthly": "Mensual, {price} per plaça al mes",
  "enterprise.billing.yearly": "Anual, {price} per plaça l'any",
  "enterprise.billing.negotiatedMonthly": "Mensual, al preu negociat: {note}",
  "enterprise.billing.negotiatedYearly": "Anual, al preu negociat: {note}",
  "enterprise.seats.quoteNegotiated.one":
    "{count} plaça, facturada al preu del teu acord.",
  "enterprise.seats.quoteNegotiated.other":
    "{count} places, facturades al preu del teu acord.",
  "enterprise.billing.renewal": "L'any de contracte es renova el {date}.",
  "enterprise.billing.invoices": "Les factures arriben a {email}.",
  "enterprise.billing.next": "Propera factura el {date}: {amount} fins ara.",
  "enterprise.billing.nextIfAdded":
    "Propera factura el {date}, només si s'hi afegeixen places abans.",
  "enterprise.billing.portal": "Factures i pagament",
  "enterprise.agreementCard.heading": "Acord",
  "enterprise.agreementCard.signed": "Signat per {name}, {title}, el {date}.",
  "enterprise.agreementCard.negotiated": "Acord negociat registrat.",
  "enterprise.over.heading": "Per sobre del nombre de places",
  "enterprise.over.body":
    "Un compte supera el seu nombre de places quan una oficina afegeix membres mentre no pot contactar amb Isomux, o quan una oficina amb més membres que places lliures rep el secret. Aleshores el nombre de places puja fins a les places en ús, i les factures compten aquestes places amb les mateixes regles.",
  "enterprise.help": "Ajuda per a empreses: {email}",

  "unsubscribe.heading": "Donar-se de baixa dels consells",
  "unsubscribe.lead":
    "Així deixes de rebre els consells que enviem per correu les dues primeres setmanes de la teva oficina.",
  "unsubscribe.button": "Dona'm de baixa",
  "unsubscribe.done": "Fet. No t'enviarem més consells.",
  "unsubscribe.failed":
    "No t'hem pogut donar de baixa ara mateix. Torna-ho a provar.",
  "unsubscribe.noToken":
    "Aquest enllaç està incomplet. Torna a obrir l'enllaç de baixa del correu.",
};
