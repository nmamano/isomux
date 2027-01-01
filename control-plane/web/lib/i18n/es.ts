// Spanish. Informal register throughout (tú, never usted), short sentences,
// no filler - Nil's copy rule holds in every language (ruling 1).
//
// Typed as a complete record over the English keys, so a missing entry is a
// compile error rather than a page that quietly reads English.
//
// Buttons take the infinitive, headings and inline links take the imperative,
// as the office's catalogs set in S1. Product names, plan names, hostnames, SSH
// commands and the names of the English legal documents stay as they are
// (ruling 11).

import type { Catalog } from "./en";

export const es: Catalog = {
  "common.signOut": "Cerrar sesión",
  "common.backToOffices": "Tus oficinas",
  "common.continueToPayment": "Continuar al pago",
  "common.openOfficeAndSignIn": "Abre tu oficina e inicia sesión",

  "language.label": "Idioma",

  "home.officeHeading": "Tu oficina",
  "home.ready": "lista",
  "home.notReady": "aún no está lista",
  "home.ended": "eliminada",
  "home.poweredOff": "apagada",
  "home.viewOffice": "Ver oficina",
  "home.newOffice": "Nueva oficina",
  "home.noOffice":
    "Todavía no tienes ninguna oficina. <link>Configura una</link>.",
  "nav.offices": "Oficinas",
  "nav.menu": "Menú",

  "signIn.heading": "Iniciar sesión",
  "signIn.google": "Continuar con Google",
  "signIn.subheading": "para configurar o gestionar tu oficina",
  "signIn.planSubheading": "Primero, inicia sesión o crea una cuenta.",
  "signIn.newHere": "¿Primera vez aquí? <link>Ver los planes</link>",
  "signIn.enterpriseSubheading":
    "para obtener o gestionar tu licencia de Isomux for Enterprise",
  "signIn.enterpriseStepSignIn": "Inicia sesión",
  "signIn.enterpriseStepAgreement": "Elige tus puestos y firma el acuerdo",
  "signIn.enterpriseStepOffices":
    "Pega el secreto de tu página de cuenta en cada oficina",
  "signIn.or": "o",
  "signIn.emailLabel": "Correo electrónico",
  "signIn.emailSubmit": "Enviarme un enlace por correo",
  "signIn.emailSent":
    "Hemos enviado un enlace de inicio de sesión a {email}. Funciona una vez, durante {minutes} minutos.",
  "signIn.emailAnother": "Usar otro correo",
  "signIn.emailInvalid": "Escribe una dirección de correo electrónico.",
  "signIn.emailUnavailable":
    "El inicio de sesión por correo no funciona por un problema nuestro. Inténtalo más tarde o escribe a {support}.",
  "signIn.emailFailed":
    "No hemos podido enviar el correo. Vuelve a intentarlo más tarde.",
  "signIn.linkFailed":
    "Ese enlace de inicio de sesión ha caducado o ya se ha usado. Pide uno nuevo.",
  "signIn.googleAccountRefused":
    "Se quitó el inicio de sesión con Google de tu cuenta. Inicia sesión con un enlace por correo.",
  "signIn.linkHeading": "Iniciar sesión",
  "signIn.linkSignInAs": "Iniciar sesión como {email}",
  "signIn.linkInvalid":
    "Este enlace de inicio de sesión no es válido. <signin>Pide uno nuevo</signin>.",
  "signIn.mailSubject": "Tu enlace de inicio de sesión de Isomux",
  "signIn.mailIntro": "Abre este enlace para iniciar sesión en Hosted Isomux:",
  "signIn.mailIntroEnterprise":
    "Abre este enlace para iniciar sesión en Isomux for Enterprise:",
  "signIn.mailNote":
    "Funciona una vez, durante {minutes} minutos. Si no lo has pedido, ignora este correo.",

  "home.account": "Cuenta",
  "account.heading": "Cuenta",
  "account.email": "Correo",
  "account.newEmailLabel": "Nuevo correo",
  "account.changeEmailSubmit": "Enviar enlace de confirmación",
  "account.changeEmailSent":
    "Hemos enviado un enlace a {email}. Ábrelo en {minutes} minutos para confirmar.",
  "account.changeEmailUnchanged": "Este ya es tu correo.",
  "account.changeEmailTaken": "Otra cuenta usa este correo.",
  "account.changeEmailUnavailable":
    "El cambio de correo no funciona por un problema nuestro. Inténtalo más tarde o escribe a {support}.",
  "account.googleHeading": "Inicio de sesión con Google",
  "account.googleOn": "También puedes iniciar sesión con Google.",
  "account.googleRemove": "Quitar el inicio de sesión con Google",
  "account.googleRemoveNote":
    "Después, inicias sesión con un enlace enviado a {email}.",
  "account.googleRemoved": "Inicio de sesión con Google quitado.",
  "account.googleRemoveFailed":
    "No hemos podido quitar el inicio de sesión con Google. Inténtalo de nuevo en un momento.",
  "apps.heading": "Apps con acceso",
  "apps.scopeRead":
    "Puede ver tu cuenta, tus oficinas y su estado, y tu licencia Enterprise",
  "apps.scopeOffices":
    "Puede reiniciar tus oficinas y preparar cambios para que los confirmes",
  "apps.scopeLicense":
    "Puede cambiar el nombre de las oficinas de tu licencia, quitarlas y preparar cambios para que los confirmes",
  "apps.connected": "Conectada el {date}",
  "apps.lastUsed": "Último uso el {date}",
  "apps.revoke": "Revocar",
  "apps.revokeConfirm": "Revocar acceso",
  "apps.revokeCancel": "Cancelar",
  "apps.revokeFailed":
    "No se pudo revocar el acceso. Recarga la página y vuelve a intentarlo.",
  "consent.heading": "Conectar {app}",
  "consent.from": "Desde {host}",
  "consent.asks":
    "{app} quiere usar tu cuenta de Isomux Cloud ({email}). Podrá:",
  "consent.scopeRead":
    "Ver tu cuenta, tus oficinas y su estado, y tu licencia Enterprise",
  "consent.cannot":
    "No puede cambiar nada. Puedes revocar su acceso en la página de tu cuenta.",
  "consent.scopeOffices":
    "Reiniciar tus oficinas y preparar una oficina nueva, una cancelación o un cambio de facturación para que lo confirmes aquí",
  "consent.cannotMore":
    "No puede cambiar nada más. Puedes revocar su acceso en la página de tu cuenta.",
  "consent.scopeLicense":
    "Cambiar el nombre de las oficinas de tu licencia y quitarlas, y preparar una licencia nueva o un cambio de puestos para que lo confirmes aquí",
  "consent.allow": "Permitir",
  "consent.deny": "Denegar",
  "consent.failed": "No ha funcionado. Vuelve a intentarlo.",
  "consent.badRequest":
    "Esta solicitud de conexión no es válida. Vuelve a la app y conéctate de nuevo.",
  "consent.signIn": "Inicia sesión para conectar {app}.",
  "consent.signInButton": "Iniciar sesión",
  "account.confirmHeading": "Cambiar correo",
  "account.confirmButton": "Cambiar el correo a {email}",
  "account.confirmDone": "Tu correo ahora es {email}.",
  "account.confirmFailed":
    "No hemos podido cambiar tu correo ahora mismo. Inténtalo de nuevo en un momento.",
  "account.linkInvalid":
    "Este enlace no es válido. <account>Pide uno nuevo</account>.",
  "account.linkFailed":
    "Este enlace ha caducado o ya se ha usado. <account>Pide uno nuevo</account>.",
  "account.confirmSignIn":
    "<signin>Inicia sesión</signin> en la cuenta que pidió este cambio y vuelve a abrir el enlace del correo.",
  "account.confirmOtherAccount":
    "Has iniciado sesión en otra cuenta. <signin>Inicia sesión</signin> en la que pidió este cambio y vuelve a abrir el enlace del correo.",
  "account.mailSubject": "Confirma tu nuevo correo de Isomux",
  "account.mailIntro":
    "Abre este enlace para que este sea tu correo de Hosted Isomux:",
  "account.noticeSubject": "Tu correo de Isomux ha cambiado",
  "account.noticeBody":
    "Tu correo de Hosted Isomux ahora es {email}. Si no has hecho este cambio, escribe a {support}.",

  "signup.heading": "Configura tu oficina",
  "signup.continue": "Continuar el registro",
  "signup.changeNameOrPlan": "Elegir otro nombre o plan",
  "signup.officeName": "Nombre de la oficina",
  "signup.addressPreview":
    "Tu oficina será <name>{hostname}</name>. No se puede cambiar después de la configuración.",
  "signup.choosePlan": "Elige tu oficina",
  "signup.taxNote":
    "Es posible que se añadan impuestos al pagar y que el precio aparezca en tu moneda.",
  "signup.planChangeNote":
    "Cambiar de plan después del registro todavía no está disponible.",
  "signup.couponLabel": "Código promocional (opcional)",
  "signup.couponHint":
    "Si has recibido un código promocional, introdúcelo aquí.",
  "signup.keyLabel": "Guarda la clave de administrador de tu servidor",
  "signup.keyNote":
    "Esta clave da acceso a todo tu servidor, no solo a la oficina de Isomux. La necesitas para instalar software como administrador y para gestionar o reparar tu servidor. Se ha generado en tu navegador y solo se te muestra a ti. Guárdala en un sitio al que solo tú tengas acceso. No podemos crear otra más tarde porque nos bloqueamos el acceso a tu servidor después de la configuración.",
  "signup.keyHowTo":
    "<label>Cómo usarla:</label> Es una clave privada SSH. Un chatbot puede guiarte para usarla y acceder a tu servidor desde un terminal, o un agente que se ejecute en tu ordenador puede usarla para acceder al servidor por ti.",
  "signup.keyHide": "Ocultar",
  "signup.keyReveal": "Mostrar",
  "signup.keyCopy": "Copiar",
  "signup.keyCopied": "Copiada",
  "signup.keyDownload": "Descargar la clave privada",
  "signup.keySaved": "La he guardado",
  "signup.cryptoError":
    "Tu navegador no puede crear la clave de administrador del servidor en esta página. Abre esta página por HTTPS en un navegador actual y vuelve a intentarlo.",
  "signup.clipboardError":
    "No se ha podido copiar la clave. Usa Mostrar y cópiala a mano.",
  "signup.checkoutError":
    "No hemos podido abrir una página de pago ahora mismo. Vuelve a intentarlo en un momento.",
  "signup.refusedError":
    "No hemos podido continuar el registro. Recarga la página y vuelve a intentarlo.",

  "policy.notice":
    "Antes de pagar, revisa <terms>Terms of Service</terms>, <privacy>Privacy Policy</privacy> y <refund>Refund Policy</refund>.",

  "plan.priceLine": "{amount}/{period}",
  "plan.amount.usd": "{amount}\u00a0USD",
  "plan.amount.eur": "{amount}\u00a0€",
  "plan.period.month": "mes",
  "plan.nameAndPrice": "{plan}, {price}",

  "steps.labelWaitingForPayment": "Esperando el pago",
  "steps.labelCreateInstance": "Pidiendo tu servidor",
  "steps.labelWaitForAddress": "Esperando la dirección del servidor",
  "steps.labelWaitForSsh": "Esperando a que el servidor responda",
  "steps.labelFirstContact": "Asegurando nuestro acceso temporal",
  "steps.labelInstallCustomerKey": "Instalando tu clave SSH",
  "steps.labelArmRevocation": "Programando la caducidad de nuestro acceso",
  "steps.labelWaitForPackageManager":
    "Esperando al gestor de paquetes del servidor",
  "steps.labelSetDns": "Configurando la dirección de tu oficina",
  "steps.labelRunInstaller": "Instalando Isomux",
  "steps.labelRestartForUpdates":
    "Terminando las actualizaciones de tu servidor",
  "steps.labelVerifyHttps": "Comprobando tu oficina por HTTPS",
  "steps.labelMintInvite": "Preparando tu invitación de propietario",
  "steps.labelRevokeAccess": "Retirando nuestro acceso",
  "steps.labelPowerOff": "Suspendiendo la oficina",
  "steps.labelReboot": "Reiniciando tu servidor",
  "steps.labelPowerOn": "Recuperando tu oficina",
  "steps.labelExpireCheckout": "Cerrando un pago de reactivación sin terminar",
  "steps.labelCancelAsset": "Cancelando tu servidor con el proveedor",
  "steps.labelRemoveDns": "Retirando la dirección de tu oficina",
  "steps.labelRepointDns": "Actualizando la dirección de tu oficina",
  "steps.labelPaymentNotice": "Enviándote por correo la fecha de eliminación",
  "steps.labelPaymentReminder":
    "Enviándote por correo un recordatorio de la fecha de eliminación",

  "stepState.waiting": "sin empezar",
  "stepState.active": "en curso",
  "stepState.checking": "comprobando",
  "stepState.done": "hecho",
  "stepState.failed": "fallido",

  "office.duration.hours.one": "{count} hora",
  "office.duration.hours.other": "{count} horas",
  "office.duration.minutes.one": "{count} minuto",
  "office.duration.minutes.other": "{count} minutos",
  "office.duration.seconds.one": "{count} segundo",
  "office.duration.seconds.other": "{count} segundos",
  "office.runningFor": "en marcha desde hace {spoken}",
  "office.took": ", ha tardado {spoken}",

  "office.navLabel": "Navegación de la oficina",
  "office.completePayment":
    "Completa el pago para empezar a pedir tu servidor.",
  "office.paymentOver":
    "La página de pago de esta oficina ha caducado. <link>Vuelve a configurar la oficina</link>.",
  "office.openOffice": "Abrir tu oficina",
  "office.setupTime.addKey":
    "La configuración suele tardar unos 10 minutos. Añade tu clave antes de cerrar esta página.",
  "office.setupTime.canClose":
    "La configuración suele tardar unos 10 minutos. Puedes cerrar esta página y volver cuando termine para conseguir tu invitación.",
  "office.progressHeading": "Progreso",
  "office.otherWorkHeading": "Otro trabajo en esta oficina",
  "office.gettingInHeading": "Cómo entrar",
  "office.sshAccess": "Tu acceso SSH: <cmd>{command}</cmd>",
  "office.sshKeyPath": "ruta a tu clave privada",
  "office.sshKeyNote":
    "Tu clave privada es la clave de administrador del servidor que guardaste para esta oficina.",
  "serverKey.heading": "Clave de administrador del servidor",
  "serverKey.once":
    "Solo puedes hacerlo una vez, así que comprueba antes que tienes el archivo.",
  "serverKey.save": "Añadir esta clave a mi servidor",
  "serverKey.saving": "Guardando...",
  "serverKey.failed":
    "No hemos podido confirmar que la clave se haya guardado. Vuelve a intentarlo en un momento; la clave que descargaste sigue siendo la misma.",
  "serverKey.deadline":
    "Hazlo antes del {date}. Después, nadie podrá añadir una clave ni abrir esta oficina.",
  "serverKey.installing": "Tu clave está guardada.",
  "serverKey.installed": "Tu clave está en tu servidor.",
  "serverKey.foreign":
    "Ya se guardó una clave para esta oficina desde otra página. Solo funciona el archivo de clave de esa página. Si descargaste un archivo de clave desde esta página, bórralo.",
  "serverKey.missed":
    "El plazo para configurar el acceso a esta oficina ha terminado y no tiene clave de administrador. Nadie ha abierto la oficina todavía, así que no se pierde ningún trabajo. Escribe a <mail>{address}</mail> y te ayudaremos a configurar una nueva.",

  "office.notAnswering": "no responde",
  "office.attention.seen": " (ya lo hemos visto)",
  "office.attention.down.heading": "Tu oficina no responde",
  "office.attention.setup.heading": "Tenemos que revisar tu configuración",
  "office.attention.problem.heading": "Tenemos que revisar tu oficina",
  "office.attention.downSince": "Desde",
  "office.attention.toldAt": "Se nos avisó",
  "office.attention.restartedAt": "Último reinicio",
  "office.attention.emailAfter": "Escríbenos después de",
  "office.attention.restartFailed":
    "El reinicio no la ha recuperado. Otro más probablemente no ayudará.",
  "office.attention.downOpens":
    "Si puedes abrir tu oficina, ignora este mensaje: solo fallan nuestras comprobaciones.",
  "office.attention.downWait":
    "Comprobamos tu oficina cada minuto. Si este mensaje sigue aquí después de esa hora, escribe a <mail>{address}</mail>.",
  "office.attention.downEmail":
    "Escribe ahora a <mail>{address}</mail> y te ayudaremos.",
  "office.attention.downNoAccess":
    "No podemos ver el interior de tu servidor, así que escribe ahora a <mail>{address}</mail> y te ayudaremos.",
  "office.attention.wait":
    "Ahora no tienes que hacer nada. Si este mensaje sigue aquí después de esa hora, escribe a <mail>{address}</mail>.",
  "office.attention.overdue":
    "Aún no está resuelto. Escribe ahora a <mail>{address}</mail> y te ayudaremos.",
  "attention.labelSetupSlow":
    "Un paso de la configuración está tardando más de lo esperado.",
  "attention.labelSetupOverdue":
    "Un paso de la configuración ha superado su límite de tiempo.",
  "attention.labelSetupProblem":
    "Un paso de la configuración no ha ido como esperábamos.",
  "attention.labelOfficeProblem":
    "Un paso para tu oficina no ha terminado como esperábamos.",

  "office.access.notStarted":
    "Hosted Isomux Provisioning todavía no tiene una clave de tu servidor.",
  "office.access.gone":
    "Hosted Isomux Provisioning ya no tiene una clave de tu servidor.",
  "office.access.needsAttention":
    "Hosted Isomux Provisioning no puede confirmar si todavía tiene una clave de tu servidor.",
  "office.access.holdsUntil":
    "Hosted Isomux Provisioning tiene una clave temporal de tu servidor, hasta el {date} como máximo.",
  "office.access.holds":
    "Hosted Isomux Provisioning tiene una clave temporal de tu servidor.",

  "office.invite.heading": "Consigue tu invitación de propietario",
  "office.invite.notYet": "Espera a que la oficina esté sirviendo.",
  "office.invite.needsKey":
    "Podrás conseguir tu invitación cuando la clave de administrador esté en tu servidor.",
  "office.invite.get": "Conseguir mi invitación de propietario",
  "office.invite.resend": "Enviarme una invitación nueva",
  "office.invite.resendCaveat":
    "Una invitación nueva sustituye a la anterior, que deja de funcionar.",
  "office.invite.closed":
    "Hosted Isomux Provisioning ya no puede crear invitaciones para esta oficina. Si no puedes entrar, contacta con soporte.",
  "office.invite.asking": "Pidiendo una invitación...",
  "office.invite.failed":
    "No hemos podido preparar una invitación. Vuelve a pedirla.",
  "office.invite.waiting": "Preparando tu invitación. Tarda unos segundos.",
  "office.invite.gone": "Esa invitación ya no está disponible. Pide una nueva.",
  "office.invite.slow":
    "Preparar tu invitación está tardando más de lo esperado. Vuelve a pedirla.",
  "office.invite.askFailed":
    "No hemos podido pedir una invitación ahora mismo. Vuelve a intentarlo en un momento.",
  "office.invite.linkNote":
    "Ábrelo desde el perfil del navegador donde vayas a usar la oficina (no en incógnito). Funciona una vez y desaparece a los cinco minutos; si lo pierdes, pide otro. Puedes añadir tus otros dispositivos más tarde desde dentro de la oficina.",

  "office.signIn.shownOnce":
    "Tu enlace se mostró una vez y no se guarda. Pide otro arriba si todavía necesitas iniciar sesión.",
  "office.signIn.adopted":
    "Abre tu oficina arriba y comprueba que funciona en este navegador.",
  "office.signIn.pending":
    "Tu enlace de acceso aparecerá aquí cuando la invitación esté lista.",

  "office.handoff.heading":
    "Confirma el acceso a la oficina y retira nuestro acceso",
  "office.handoff.warning":
    "<strong>Primero abre tu oficina e inicia sesión.</strong> Si retiras nuestro acceso antes de hacerlo, puedes quedarte sin poder entrar, porque ya no podremos crearte una invitación.",
  "office.handoff.confirm":
    "Haz clic para confirmar que tu oficina está abierta en este navegador.",
  "office.handoff.inviteRequired":
    "Consigue tu invitación de propietario y abre tu oficina antes de confirmar.",
  "office.handoff.remove": "Retirar el acceso de Hosted Isomux Provisioning",
  "office.handoff.removing": "Retirando el acceso temporal...",
  "office.handoff.pending":
    "Hemos recibido tu solicitud. Estamos retirando nuestro acceso temporal.",
  "office.handoff.failed":
    "No hemos podido retirar nuestro acceso ahora mismo. Vuelve a intentarlo en un momento.",

  "office.revocation.heading": "Retirada del acceso",
  "office.revocation.done":
    "Hosted Isomux Provisioning ya no tiene una clave de tu servidor. Lo hemos confirmado intentando reconectar con ella y siendo rechazados.",
  "office.revocation.failed":
    "No hemos podido retirar nuestra clave y hemos pedido a una persona que lo termine. La caducidad de tu propio servidor la retira igualmente en la fecha máxima que se muestra arriba.",
  "office.revocation.checking":
    "Estamos retirando nuestra clave y todavía no lo hemos podido confirmar. Hemos pedido a una persona que lo compruebe. La caducidad de tu propio servidor la retira igualmente en la fecha máxima que se muestra arriba.",
  "office.revocation.removing":
    "Estamos retirando nuestra clave de tu servidor.",

  "office.livenessHeading": "¿Responde?",
  "office.liveness.unreachable":
    "Tu oficina no ha respondido a sus últimas {strikes} comprobaciones: {words}.",
  "office.liveness.strike": "La última comprobación no llegó: {words}.",
  "office.liveness.ok": "Comprobado ahora mismo: {words}.",
  "liveness.labelDns": "esperando a que el nombre se resuelva",
  "liveness.labelWrongBox": "el nombre apunta a otro sitio",
  "liveness.labelTcp": "esperando a que la oficina acepte conexiones",
  "liveness.labelTls": "esperando el certificado",
  "liveness.labelReadyz": "esperando a que la oficina se declare lista",
  "liveness.labelOk": "la oficina está sirviendo",
  "liveness.labelLocked": "la oficina está bloqueada por su propietario",

  "office.restartHeading": "Reinicio",
  "office.restartCaveat":
    "Reiniciar apaga y enciende todo el servidor, no solo Isomux. Interrumpe todos los agentes que estén en marcha y tarda un par de minutos.",
  "office.restart": "Reiniciar mi servidor",
  "office.restarting": "Reiniciando...",
  "office.action.restartServer": "reiniciar tu servidor",
  "office.mailRelay.heading": "Clave del relé de correo",
  "office.mailRelay.lead":
    "Las oficinas nuevas ya tienen clave: crea una solo para oficinas antiguas o para cambiarla. Una nueva detiene el correo de inicio de sesión hasta pegarla en tu oficina: Ajustes → Oficina → Correo.",
  "office.mailRelay.make": "Crear una clave",
  "office.mailRelay.confirmWarning":
    "¿Crear una clave nueva? Si tu oficina ya tiene una, deja de funcionar al momento.",
  "office.mailRelay.confirm": "Crear la clave",
  "office.mailRelay.once": "Cópiala ahora: solo se muestra una vez.",
  "office.mailRelay.failed": "No se pudo crear la clave. Inténtalo de nuevo.",
  "office.action.failed":
    "No hemos podido {action} ahora mismo. Vuelve a intentarlo en un momento.",

  "office.planHeading": "Tu plan",
  "office.plan.waitingForPayment": "esperando la confirmación del pago",
  "office.plan.noCharge": ", sin cargo",
  "office.plan.periodEnds": "el periodo termina el {date}",
  "office.plan.nextInvoice": "próxima factura {date}",
  "appConfirm.offered":
    "Una app ha pedido este cambio. Para hacerlo, selecciona {button} abajo.",
  "office.appConfirm.notOffered":
    "Una app ha pedido un cambio que esta oficina no ofrece ahora.",
  "office.billingPortal": "Facturas y pago",
  "office.action.openBillingPortal": "abrir la página de pago",

  "office.cancel.pendingCancel":
    "Hemos pedido a Stripe que cancele tu suscripción. Esta página se actualiza cuando Stripe lo confirma.",
  "office.cancel.pendingUncancel":
    "Hemos pedido a Stripe que mantenga tu suscripción. Esta página se actualiza cuando Stripe lo confirma.",
  "office.cancel.ended": "Esta oficina se ha eliminado.",
  "office.cancel.reinstatePending":
    "Tu oficina sigue apagada mientras el pago está pendiente. Completa el pago antes del {deadline} para reactivar esta misma oficina.",
  "office.cancel.reinstateExpired":
    "Se ha alcanzado la fecha límite de reactivación. Este pago ya no puede reactivar la oficina.",
  "office.cancel.suspended":
    "Tu oficina está apagada. Reactiva tu suscripción antes del {date} para restaurarla, o contacta con soporte para tener acceso temporal gratuito a tu oficina y sacar tus datos. Después del {date}, tu oficina no se puede recuperar.",
  "office.cancel.retentionEnded":
    "El periodo de retención de esta oficina ha terminado. Ya no se puede recuperar.",
  "office.cancel.powerOffLaunch":
    "Tu suscripción terminó el {endedAt}. Tu oficina se está apagando. Reactiva tu suscripción antes del {date} para restaurarla, o contacta con soporte para tener acceso temporal gratuito a tu oficina y sacar tus datos. Después del {date}, tu oficina no se puede recuperar.",
  "office.cancel.restartRefusedLaunch":
    "Esta oficina no se puede reiniciar. El panel de tu oficina muestra las opciones disponibles ahora.",
  "office.cancel.grace":
    "Tu suscripción terminó el {endedAt}. Tu oficina sigue sirviendo hasta el {graceEnd} para que puedas sacar tu trabajo. Después de eso tu servidor se apaga.",
  "office.cancel.restartRefused":
    "Esta oficina no se puede reiniciar aquí después de la suspensión. Contacta con soporte si necesitas ayuda.",
  "office.cancel.scheduledLaunch":
    "Tu suscripción está programada para terminar el {date}. Tu oficina funciona durante el periodo que has pagado y se apaga cuando ese periodo termina.",
  "office.cancel.scheduledLaunchRetention":
    "Conservamos los datos del servidor durante 14 días. Durante ese tiempo, reactiva tu suscripción para restaurar la misma oficina, o contacta con soporte para tener acceso temporal gratuito a tu oficina y sacar tus datos. Después de eso, tu oficina no se puede recuperar.",
  "office.cancel.scheduled":
    "Tu suscripción está programada para terminar el {date}. Tu oficina sigue sirviendo hasta el {date}, y después 7 días más hasta el {graceEnd}.",
  "office.cancel.scheduledAfter":
    "Después del {graceEnd} tu servidor se apaga. Tus datos se quedan en él durante un mes natural, y después el servidor se elimina de forma permanente.",
  "office.cancel.scheduledDispute":
    "Tu suscripción está programada para terminar el {date} porque se ha disputado uno de sus pagos.",
  "office.cancel.scheduledOther":
    "Tu suscripción está programada para terminar el {date}.",
  "office.cancel.keepByEmail":
    "Para conservar tu oficina, escribe a <mail>{address}</mail>.",
  "office.cancel.keep": "Mantener mi oficina",
  "office.cancel.keepCaveat":
    " Mantener tu oficina significa que tu suscripción se renueva el {date} y la facturación normal continúa.",
  "office.cancel.caveat":
    "Cancelar mantiene tu oficina en marcha hasta el final del periodo que has pagado.",
  "office.cancel.cancel": "Cancelar mi oficina",
  "office.cancel.planFailed":
    "No hemos podido cambiar tu plan ahora mismo. Vuelve a intentarlo en un momento.",
  "office.reinstate.return": "Volver al pago",
  "office.reinstate.reinstate": "Reactivar esta oficina",
  "office.refundNotice":
    "Puedes pedir un reembolso completo escribiendo a {address} dentro de los 7 días siguientes a tu primer pago. Si te reembolsamos, no conservamos los datos del servidor durante 14 días por si quieres restaurarlo más tarde.",

  "errors.reference": "Referencia: {reference}.",
  "errors.checkoutReservedConfiguration":
    "Los pagos no funcionan por un problema nuestro. Tu nombre está reservado, así que inténtalo más tarde o escribe a {support}.",
  "errors.paymentsConfiguration":
    "Los pagos no funcionan por un problema nuestro. Inténtalo más tarde o escribe a {support}.",
  "errors.couponRefusedHeld":
    "El código promocional de esta oficina ya no funciona. Escribe a {support}.",
  "errors.couponRefusedSetUpAgain":
    "El código promocional de esta oficina ya no funciona. Vuelve a configurar la oficina sin él.",
  "errors.checkoutReservedTransient":
    "No hemos podido abrir una página de pago ahora mismo. Tu nombre está reservado, así que vuelve a intentarlo en un momento.",
  "errors.reinstatementTransient":
    "No hemos podido abrir el pago de reactivación ahora mismo. Vuelve a intentarlo en un momento.",
  "errors.billingChangeAmbiguous":
    "No hemos podido confirmar tu cambio con nuestro proveedor de pagos. Compruébalo dentro de un momento antes de volver a intentarlo.",
  "errors.providerTransient":
    "No hemos podido contactar con nuestro proveedor de pagos ahora mismo. Vuelve a intentarlo en un momento.",
  "errors.checkoutSessionUnavailable":
    "No hemos podido comprobar tu página de pago ahora mismo - vuelve a intentarlo en un momento.",
  "errors.checkoutSessionUnsaved":
    "No hemos podido guardar tu página de pago ahora mismo - vuelve a intentarlo en un momento.",
  "errors.reinstatementReconciling":
    "Todavía estamos procesando tu pago anterior. Vuelve a consultarlo en un momento.",

  "refusals.requestNotYours": "No hemos encontrado esa oficina.",
  "refusals.requestNotFound": "No hemos encontrado esa oficina.",
  "refusals.requestNoBox": "Tu servidor todavía no se ha pedido.",
  "refusals.requestWindowNotStarted":
    "Hosted Isomux Provisioning todavía no tiene una clave de tu servidor, así que no puede crear una invitación.",
  "refusals.requestWindowGone":
    "Hosted Isomux Provisioning ya no tiene una clave de tu servidor, así que no puede crear una invitación nueva. Si no puedes entrar, contacta con soporte.",
  "refusals.requestWindowUnknown":
    "Hosted Isomux Provisioning no puede confirmar si todavía tiene una clave de tu servidor, así que no creará una invitación. Una persona ya está revisando esta oficina.",
  "refusals.requestNotLive": "Tu oficina todavía no está en servicio.",
  "refusals.requestMintInProgress":
    "Ya se está preparando una invitación. Vuelve a intentarlo en un momento.",
  "refusals.requestRevocationInProgress":
    "Ya estamos retirando nuestro acceso.",
  "refusals.requestAlreadyRevoked":
    "Hosted Isomux Provisioning ya ha retirado su acceso.",
  "refusals.requestRestartInProgress": "Ya hay un reinicio en curso.",
  "refusals.requestCancellationSuspended":
    "Esta oficina no se puede reiniciar. El panel de tu oficina muestra las opciones disponibles ahora.",
  "refusals.requestPaymentSuspended":
    "Esta oficina está apagada porque falló un pago. Para volver a encenderla, actualiza tu tarjeta y paga la factura pendiente en Tu plan, o contacta con soporte.",
  "refusals.requestKeyNotInstalled":
    "Guarda primero la clave de administrador de tu servidor en la página de tu oficina. Esto funciona cuando la clave está en tu servidor.",
  "refusals.requestKeyNotPaid": "Completa primero el pago de esta oficina.",
  "refusals.requestKeyInvalid": "Esa no es una clave pública SSH válida.",
  "refusals.requestKeyAlreadySaved":
    "Esta oficina ya tiene una clave de administrador del servidor. Solo funciona la clave privada que se guardó primero.",
  "refusals.requestKeyWindowClosed":
    "Hosted Isomux Provisioning ya no tiene acceso a tu servidor, así que no puede añadir una clave. Contacta con soporte.",
  "refusals.cancelNotYours": "No hemos encontrado esa oficina.",
  "refusals.cancelNoSubscription":
    "Todavía no tenemos ninguna suscripción para esta oficina.",
  "refusals.cancelAlreadyCancelled":
    "Tu suscripción ya está programada para terminar.",
  "refusals.cancelNotCancelled":
    "Tu suscripción no está programada para terminar.",
  "refusals.cancelNotCustomerCancel":
    "No programaste tú esta cancelación, así que no puedes deshacerla aquí. Contacta con soporte para conservar tu oficina.",
  "refusals.cancelSubscriptionEnded":
    "Esta suscripción ha terminado, así que no se puede cambiar aquí. Contacta con soporte si necesitas ayuda.",
  "refusals.reinstatementNotCancelled":
    "Esta oficina no está cancelada y conservada.",
  "refusals.reinstatementTooLate":
    "El periodo de retención ha terminado, así que no podemos abrir un pago de reactivación.",
  "refusals.reinstatementPowerOffNotProven":
    "La oficina todavía no ha terminado de apagarse de forma segura. Contacta con soporte antes de pagar.",
  "refusals.reinstatementNotSuspended":
    "La oficina conservada no está suspendida de forma segura. Contacta con soporte antes de pagar.",
  "refusals.reinstatementDeletionStarted":
    "La eliminación definitiva ya ha empezado, así que esta oficina no se puede reactivar.",
  "refusals.reinstatementAssetNotRetainable":
    "El servidor conservado ya no está disponible para reactivarlo.",
  "refusals.reinstatementOwnershipMismatch":
    "No hemos podido comprobar que todas las suscripciones de esta oficina pertenecen a tu cuenta.",
  "refusals.reinstatementNoCustomerAccess":
    "No podemos comprobar que puedas entrar en esta oficina cuando se inicie. Contacta con soporte antes de pagar.",
  "refusals.reinstatementOfficeNotFound": "No hemos encontrado esa oficina.",
  "refusals.reinstatementSubscriptionNotFound":
    "No hemos encontrado esa suscripción.",
  "refusals.reinstatementAlreadyReinstated": "Esta oficina ya está reactivada.",
  "refusals.signupNameEmpty": "Escribe un nombre para tu oficina.",
  "refusals.signupNameTooLong": "Usa 63 caracteres como máximo.",
  "refusals.signupNameCharacters": "Usa solo letras (a-z), números y guiones.",
  "refusals.signupNamePunycode": "Un nombre no puede empezar por xn--.",
  "refusals.signupNameReserved": "Este nombre está reservado. Elige otro.",
  "refusals.signupNameTaken": "Este nombre ya está en uso. Elige otro.",
  "refusals.signupCouponRefused":
    "Este código no funciona. Revísalo o deja el campo vacío.",
  "refusals.signupHeldCheckout":
    "Ya has empezado esta oficina con otro plan u otro código promocional. Completa ese pago desde Tus oficinas.",
  "refusals.signupUnpaidOffice":
    "Tienes una oficina sin pagar. Completa primero ese pago desde Tus oficinas.",
  "refusals.signupOfficeLimit":
    "Ahora mismo no podemos aceptar oficinas nuevas. Inténtalo más tarde.",
  "errors.rateLimited":
    "Demasiados intentos desde tu red. Vuelve a intentarlo en unos minutos.",
  // ------------------------------------------------------------- enterprise
  "nav.enterprise": "Empresa",
  "enterprise.setup.heading": "Crear una cuenta de empresa",
  "enterprise.setup.lead":
    "Para una empresa que aloja sus propias oficinas de Isomux. Una cuenta reúne los puestos de todas ellas.",
  "enterprise.setup.company": "Empresa",
  "enterprise.setup.billingEmail": "Correo de facturación",
  "enterprise.setup.plan": "Plan",
  "enterprise.setup.monthly": "Mensual: {price} por puesto al mes",
  "enterprise.setup.yearly": "Anual: {price} por puesto al año",
  "enterprise.setup.yearlyNote":
    "Los puestos que añadas durante el año se facturan al final de ese trimestre por el resto del año.",
  "enterprise.setup.seats": "Puestos",
  "enterprise.setup.seatsNote":
    "Un puesto es un miembro, en cualquiera de tus oficinas de Isomux. Agentes y dispositivos ilimitados por puesto. Mínimo {min} puestos.",
  "enterprise.setup.totalMonthly": "Total: {total} al mes",
  "enterprise.setup.totalYearly": "Total: {total} al año",
  "enterprise.setup.trial":
    "El primer mes es gratis. No hace falta tarjeta: las facturas llegan al correo de facturación.",
  "enterprise.setup.continue": "Continuar",
  "enterprise.invalid.company": "Escribe el nombre de la empresa.",
  "enterprise.invalid.billingEmail": "Escribe un correo de facturación válido.",
  "enterprise.invalid.seats":
    "Escribe un número entero de puestos, de {min} a {max}.",
  "enterprise.failed": "No ha funcionado. Inténtalo de nuevo.",
  "enterprise.agreement.heading": "Firmar el acuerdo",
  "enterprise.agreement.lead":
    "El Isomux Commercial License Agreement para {company} está en inglés.",
  "enterprise.agreement.download": "Descargar el acuerdo (PDF)",
  "enterprise.agreement.name": "Tu nombre",
  "enterprise.agreement.title": "Tu cargo",
  "enterprise.agreement.company": "Empresa",
  "enterprise.agreement.date": "Fecha",
  "enterprise.agreement.authority":
    "Tengo autorización para firmar en nombre de {company}",
  "enterprise.agreement.sign": "Firmar",
  "enterprise.invalid.name": "Escribe tu nombre.",
  "enterprise.invalid.title": "Escribe tu cargo.",
  "enterprise.invalid.authority":
    "Confirma que puedes firmar en nombre de la empresa.",
  "enterprise.heading": "Cuenta de empresa",
  "enterprise.seats.heading": "Puestos",
  "enterprise.seats.inUse.one": "{inUse} de {count} puesto en uso",
  "enterprise.seats.inUse.other": "{inUse} de {count} puestos en uso",
  "enterprise.seats.newCount": "Nuevo número de puestos",
  "enterprise.seats.review": "Cambiar",
  "enterprise.seats.quoteMonthly.one":
    "Cada mes se factura por su mayor número de puestos: {count} puesto es {total} al mes.",
  "enterprise.seats.quoteMonthly.other":
    "Cada mes se factura por su mayor número de puestos: {count} puestos son {total} al mes.",
  "enterprise.seats.quoteMonthlyLower.one":
    "Este mes se sigue facturando por su mayor número de puestos. Desde el mes que viene: {total} al mes por {count} puesto.",
  "enterprise.seats.quoteMonthlyLower.other":
    "Este mes se sigue facturando por su mayor número de puestos. Desde el mes que viene: {total} al mes por {count} puestos.",
  "enterprise.seats.quoteYearly.one":
    "Puestos añadidos: {added}, durante {count} mes restante del año de contrato, a {price} por puesto al mes: {amount}, facturado el {date}.",
  "enterprise.seats.quoteYearly.other":
    "Puestos añadidos: {added}, durante los {count} meses restantes del año de contrato, a {price} por puesto al mes: {amount}, facturado el {date}.",
  "enterprise.seats.confirm": "Confirmar",
  "enterprise.seats.cancel": "Cancelar",
  "enterprise.seats.belowInUse.one":
    "El número de puestos no puede bajar del {count} puesto en uso.",
  "enterprise.seats.belowInUse.other":
    "El número de puestos no puede bajar de los {count} puestos en uso.",
  "enterprise.seats.yearlyDecrease":
    "En el plan anual, el número de puestos solo baja en la renovación, el {date}.",
  "enterprise.appConfirm.notOffered":
    "Una app ha pedido un cambio que tu licencia no ofrece ahora.",
  "enterprise.seats.stale":
    "El número de puestos ha cambiado a {seats} mientras tanto. Revisa el cambio de nuevo.",
  "enterprise.offices.heading": "Oficinas",
  "enterprise.offices.empty":
    "Todavía no se ha unido ninguna oficina. Una oficina se une cuando un propietario pega en ella el secreto de abajo.",
  "enterprise.offices.name": "Oficina",
  "enterprise.offices.members": "Miembros",
  "enterprise.offices.lastSeen": "Último contacto",
  "enterprise.offices.unnamed": "Oficina sin nombre",
  "enterprise.offices.rename": "Cambiar nombre",
  "enterprise.offices.remove": "Quitar",
  "enterprise.offices.save": "Guardar",
  "enterprise.offices.nameLabel": "Nombre de la oficina",
  "enterprise.offices.invalidName":
    "Escribe un nombre de 1 a {max} caracteres.",
  "enterprise.offices.removeWarning":
    "¿Quitar esta oficina? Sus miembros dejan de contar en tus puestos. Vuelve a unirse si contacta de nuevo.",
  "enterprise.offices.removeConfirm": "Quitar oficina",
  "enterprise.offices.gone":
    "Esta oficina ya no está en la cuenta. Recarga la página.",
  "enterprise.secret.heading": "Secreto",
  "enterprise.secret.lead":
    "Pega este secreto en Ajustes → Oficina → Enterprise de cada una de tus oficinas de Isomux. Mantenlo en privado.",
  "enterprise.secret.show": "Mostrar",
  "enterprise.secret.hide": "Ocultar",
  "enterprise.secret.copy": "Copiar",
  "enterprise.secret.copied": "Copiado",
  "enterprise.secret.copyFailed":
    "No se ha podido copiar. Usa Mostrar y cópialo a mano.",
  "enterprise.secret.renew": "Crear un secreto nuevo",
  "enterprise.secret.renewWarning":
    "El secreto actual deja de funcionar. Pega el nuevo en cada oficina. Una oficina que siga con el secreto antiguo conserva sus miembros y sus puestos contados hasta que reciba el nuevo.",
  "enterprise.secret.renewConfirm": "Crear el secreto nuevo",
  "enterprise.billing.heading": "Facturación",
  "enterprise.billing.monthly": "Mensual, {price} por puesto al mes",
  "enterprise.billing.yearly": "Anual, {price} por puesto al año",
  "enterprise.billing.negotiatedMonthly":
    "Mensual, al precio negociado: {note}",
  "enterprise.billing.negotiatedYearly": "Anual, al precio negociado: {note}",
  "enterprise.seats.quoteNegotiated.one":
    "{count} puesto, facturado al precio de tu acuerdo.",
  "enterprise.seats.quoteNegotiated.other":
    "{count} puestos, facturados al precio de tu acuerdo.",
  "enterprise.billing.renewal": "El año de contrato se renueva el {date}.",
  "enterprise.billing.invoices": "Las facturas llegan a {email}.",
  "enterprise.billing.next": "Próxima factura el {date}: {amount} hasta ahora.",
  "enterprise.billing.nextIfAdded":
    "Próxima factura el {date}, solo si se añaden puestos antes.",
  "enterprise.billing.portal": "Facturas y pago",
  "enterprise.agreementCard.heading": "Acuerdo",
  "enterprise.agreementCard.signed": "Firmado por {name}, {title}, el {date}.",
  "enterprise.agreementCard.negotiated": "Acuerdo negociado registrado.",
  "enterprise.over.heading": "Por encima del número de puestos",
  "enterprise.over.body":
    "Una cuenta supera su número de puestos cuando una oficina añade miembros mientras no puede contactar con Isomux, o cuando una oficina con más miembros que puestos libres recibe el secreto. Entonces el número de puestos sube hasta los puestos en uso, y las facturas cuentan esos puestos con las mismas reglas.",
  "enterprise.help": "Ayuda para empresas: {email}",

  "unsubscribe.heading": "Darse de baja de los consejos",
  "unsubscribe.lead":
    "Así dejas de recibir los consejos que enviamos por correo en las dos primeras semanas de tu oficina.",
  "unsubscribe.button": "Darme de baja",
  "unsubscribe.done": "Listo. No te enviaremos más consejos.",
  "unsubscribe.failed":
    "No hemos podido darte de baja en este momento. Vuelve a intentarlo.",
  "unsubscribe.noToken":
    "Este enlace está incompleto. Vuelve a abrir el enlace de baja del correo.",
};
