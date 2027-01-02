// Catalan. Informal register (tu), never vostè (ruling 1). Button labels use
// the imperative, the Catalan UI convention. Proper nouns, commands and the
// word DELETE that the storage confirm asks for stay as they are (ruling 11).

import type { Catalog } from "./en.ts";

export const ca: Catalog = {
  "apiCall.audit.list": "Llegeix el registre d’auditoria",
  "apiCall.terminalRecordings.list": "Llista els enregistraments de terminals",
  "apiCall.terminalRecordings.get": "Llegeix un enregistrament de terminal",
  "apiCall.tasks.history": "Llegeix l’historial de la tasca",
  "apiCall.tasks.restore": "Restaura la tasca",

  "audit.title": "Registre d’auditoria",
  "audit.recordTerminals": "Enregistra els terminals",
  "audit.recordTerminalsHint":
    "Desa el que mostra cada terminal i qui hi va escriure i quan, mai les tecles premudes. S'aplica als terminals oberts després del canvi.",
  "audit.replay": "Reprodueix",
  "audit.replay.failed": "No s'ha pogut carregar l'enregistrament.",
  "audit.replay.pause": "Pausa",
  "audit.replay.play": "Reprodueix",
  "audit.replay.speed": "Velocitat",
  "audit.replay.title": "Reproducció del terminal",
  "audit.replay.typing": "Últim a escriure: {name}",
  "audit.restore": "Restaura",
  "audit.restored": "Restaurat",
  "audit.actorKind": "Tipus d’actor",
  "audit.actorId": "Actor",
  "audit.ownerId": "Propietari",
  "audit.targetId": "Id de la destinació",
  "audit.operation": "Operació",
  "audit.from": "Des de (hora local)",
  "audit.to": "Fins a (hora local)",
  "audit.filter": "Filtra",
  "audit.any": "Qualsevol",
  "audit.clear": "Neteja",
  "audit.invalidRange":
    "Introdueix un interval vàlid, amb Des de abans de Fins a.",
  "audit.kind.member": "Membre",
  "audit.kind.agent": "Agent",
  "audit.kind.apiToken": "Token API",
  "audit.kind.cronjob": "Programació",
  "audit.kind.webhook": "Webhook",
  "audit.kind.adminCli": "CLI d’administració",
  "audit.kind.setup": "Configuració",
  "audit.kind.app": "App",
  "audit.kind.secretProxy": "Proxy de secrets",
  "audit.kind.autoHandoff": "Traspàs automàtic",
  "audit.kind.githubSync": "Sincronització amb GitHub",
  "audit.kind.updater": "Actualitzador",
  "audit.kind.officeMove": "Trasllat d'oficina",
  "audit.kind.companySignIn": "Inici de sessió d'empresa",
  "audit.update.phaseTime": "{phase} {seconds} s",
  "audit.update.ok": "Completat",
  "audit.update.okIn": "Completat en {seconds} s",
  "audit.update.failed": "Ha fallat",
  "audit.update.failedAfter": "Ha fallat després de {seconds} s",
  "audit.memory.office": "Memòria de l’oficina",
  "audit.memory.room": "Memòria de la sala",
  "audit.memory.agent": "Memòria de l’agent",
  "audit.memory.member": "Memòria del membre",
  "audit.older": "Anteriors",
  "audit.empty": "Cap entrada.",
  "audit.history": "Historial",
  "audit.taskCreated": "ha creat la tasca",
  "audit.taskDeleted": "ha eliminat la tasca",
  "audit.taskRestored": "ha restaurat la tasca",
  "audit.edited": "editat",

  "browser.offerHelp":
    "Obre la pestanya que vols oferir, tria els agents a l’extensió i activa Fes servir aquesta pestanya.",
  "browser.allAgents": "Tots els agents",
  "browser.myAgents": "Els meus agents",
  "browser.pickedAgents": "Els meus agents i els membres que triï",
  "browser.myAgentsAnd": "Els meus agents i els agents de {members}",
  "browser.agents": "Agents",
  "browser.membersNone": "Cap altre membre té agents a les teves sales.",
  "browser.useTab": "Fes servir aquesta pestanya",
  "browser.openTabs": "Obrir les seves pròpies pestanyes",
  "browser.officeSection": "Oficina",
  "browser.agentTabOf": "{agent} · {member}",
  "browser.closeTab": "Tanca la pestanya",
  "browser.unmuteTab": "Activa el so de la pestanya",
  "browser.shareSection": "Envia aquesta pàgina a un agent",
  "browser.share": "Envia",
  "browser.sharePick": "Tria un agent",
  "browser.shareSent": "Enviada a {name}.",
  "browser.shareWaits":
    "{name} espera la teva resposta. Respon-la a l’oficina i torna a enviar la pàgina.",
  "browser.shareUnanswered":
    "L’oficina no ha respost. Revisa el xat de l’agent abans de tornar a enviar la pàgina.",
  "browser.shareFailed": "No s’ha enviat. Torna-ho a provar.",
  "browser.shareIneligible": "Només pots enviar pàgines HTTP(S).",
  "browser.agentTabsSetting": "Els agents poden obrir pestanyes: {scope}",
  "browser.tabShared": "Els agents poden fer servir aquesta pestanya.",
  "browser.assigned": "{name} fa servir aquesta pestanya.",
  "browser.otherOffice":
    "Els agents de {office} poden fer servir aquesta pestanya.",
  "browser.addOffice": "Afegeix una oficina",
  "browser.officeOption": "{office} ({state})",
  "browser.officeBlocked": "Torna a vincular",
  "browser.officeUnknown": "Resultat de desvincular desconegut",
  "browser.offering": "S’està oferint aquesta pestanya…",
  "browser.revoking": "S’està desactivant…",
  "browser.tabIneligible":
    "Els agents només poden fer servir pestanyes HTTP(S).",
  "browser.control": "Control de l’agent",
  "browser.title": "Ús del navegador",
  "browser.intro":
    "Permet que els agents naveguin, llegeixin pàgines i emplenin formularis al teu Chrome d’escriptori amb les sessions iniciades.",
  "browser.setup": "Configura Chrome",
  "browser.extract": "Extreu el ZIP.",
  "browser.extensions":
    "Obre {address} a Chrome i activa el mode de desenvolupador.",
  "browser.load":
    "Selecciona Carrega sense comprimir i tria la carpeta extreta.",
  "browser.pin": "Fixa Isomux Browser a la barra d’eines.",
  "browser.finish":
    "Crea un codi a continuació, obre Isomux Browser i introdueix l’adreça de l’oficina i el codi.",
  "browser.connection": "Connexió",
  "browser.show": "Mostra",
  "browser.hide": "Amaga",
  "browser.owner": "Propietari del navegador: {name}",
  "browser.paired": "Vinculat",
  "browser.unpaired": "Sense vincular",
  "browser.offline": "Sense connexió",
  "browser.connecting": "Connectant…",
  "browser.connected": "Connectat",
  "browser.disabled": "Desconnectat pel membre",
  "browser.blocked": "Torna a vincular-lo des d’Integracions a l’oficina.",
  "browser.unknown":
    "Resultat de desvinculació desconegut. Comprova Integracions a l’oficina.",
  "browser.download": "Descarrega l’extensió {version}",
  "browser.outdated": "L’extensió de {names} no està actualitzada.",
  "browser.storeInstall": "Instal·la des de Chrome Web Store",
  "integrations.browser.storeTrust":
    "Chrome pot avisar que «no confia» en l’extensió. Ho fa amb els desenvolupadors nous. Selecciona Continua per instal·lar.",
  "browser.storeMove":
    "La vas instal·lar abans des del ZIP? Instal·la-la des de la botiga i vincula-la; després treu la còpia antiga a {address} i desvincula-la a sota.",
  "browser.developerInstall":
    "No pots fer servir la botiga? Instal·la des d’un ZIP",
  "browser.developerFinish":
    "Després fixa-la i vincula-la, com als passos de dalt.",
  "browser.storeSteps": "Després vincula-la i treu aquesta còpia.",
  "browser.storeStepsPaired":
    "Després vincula-la, selecciona Desvincula aquí i treu aquesta còpia.",
  "browser.updateSteps":
    "Extreu el ZIP i copia’n els fitxers a la carpeta que vas carregar. Després selecciona Torna a carregar aquí o a l’extensió.",
  "browser.updateStepsPopup":
    "Extreu el ZIP i copia’n els fitxers a la carpeta que vas carregar. Aquí apareixerà un botó Torna a carregar.",
  "browser.filesReady": "Els fitxers nous de l’extensió ja hi són.",
  "browser.reload": "Torna a carregar",
  "browser.reloadBrowser": "Torna a carregar {name}",
  "browser.reloadNote":
    "Tornar a carregar acaba el control dels agents sobre les teves pestanyes.",
  "browser.updateReady": "Hi ha una actualització disponible.",
  "browser.install":
    "Extreu el ZIP. A Chrome d’escriptori, obre chrome://extensions, activa el mode de desenvolupador, selecciona Carrega una extensió desempaquetada i tria la carpeta extreta. Fixa Isomux Browser a la barra d’eines.",
  "browser.permission":
    "Chrome avisa «Llegeix l’historial de navegació». L’extensió no el recull.",
  "browser.generate": "Crea un codi de vinculació",
  "browser.replace": "Substitueix la vinculació",
  "browser.name": "Nom del navegador",
  "browser.nameHint": "Els agents veuen aquest nom.",
  "browser.defaultName": "{browser} a {os}",
  "browser.pairedOn": "Vinculat el {date}",
  "computer.intro":
    "Deixa que els agents facin servir aplicacions al teu ordinador Windows o Mac. L'ordinador et pregunta abans que un agent faci servir una aplicació per primera vegada.",
  "computer.setup": "Configurar un ordinador",
  "computer.download": "Baixar l'acompanyant per a Windows",
  "computer.downloadMac": "Baixar l'acompanyant per a Mac",
  "computer.run":
    "Obre'l en aquell ordinador. Si Windows mostra «Windows ha protegit el PC», selecciona Més informació i després Executa igualment.",
  "computer.runMac":
    "En un Mac, obre isomux-companion a la carpeta Baixades. El primer cop, macOS el bloqueja: a Configuració del Sistema → Privadesa i seguretat, selecciona Obrir igualment.",
  "computer.pairStep":
    "Crea una clau de vinculació a sota i enganxa-la a la finestra de l'acompanyant.",
  "computer.switchesMac":
    "En un Mac, després s'obre Configuració del Sistema: activa Isomux a Accessibilitat i després a Gravació de pantalla.",
  "computer.autostart":
    "L'acompanyant s'inicia cada cop que inicies sessió. Per aturar-lo a Windows, selecciona la seva icona a l'àrea de notificació i després Stop agent use. En un Mac, selecciona la seva icona a la barra de menús i després Stop agent use.",
  "computer.outdated":
    "L'acompanyant de {names} no està actualitzat. S'actualitza sol. Si continua sense actualitzar-se, atura'l en aquell ordinador, torna a baixar-lo i obre'l.",
  "computer.connection": "Ordinadors",
  "computer.none": "No hi ha cap ordinador vinculat.",
  "computer.generate": "Crear clau de vinculació",
  "computer.key": "Clau de vinculació",
  "computer.unpair": "Desvincular",
  "computer.failed":
    "La sol·licitud a l'ordinador ha fallat. Comprova la connexió i torna-ho a provar.",
  "browser.code": "Codi de vinculació",
  "browser.expires": "Caduca a les {time}",
  "browser.expired": "El codi ha caducat. Crea’n un de nou.",
  "browser.copy": "Copia el codi",
  "browser.pairHelp":
    "Obre Isomux Browser i introdueix l’adreça d’aquesta oficina i el codi de vinculació.",
  "browser.office": "Adreça de l’oficina",
  "browser.officeInvalid":
    "Escriu l’adreça d’una oficina, com ara https://office.example.com.",
  "browser.pair": "Vincula Chrome",
  "browser.reconnect": "Torna a connectar",
  "browser.disconnect": "Desconnecta",
  "browser.unpair": "Desvincula",
  "browser.confirmUnpair": "Ho confirmes?",
  "browser.focus": "Mostra la pestanya",
  "browser.stop": "Atura el control",
  "browser.retained": "Aturar el control deixa les pàgines obertes.",
  "browser.offlineHelp":
    "Per revocar l’accés sense connexió, fes servir la pestanya Ús del navegador d’Integracions a l’oficina.",
  "browser.failed":
    "La sol·licitud al navegador ha fallat. Comprova la connexió i torna-ho a provar.",
  "browser.accessUnsaved":
    "Chrome no ha desat el teu canvi. La configuració que veus s’aplica ara, però quan Chrome es reiniciï se’n pot aplicar una d’anterior.",
  "browser.tabUnanswered":
    "Aquesta pestanya no ha respost. Si mostra un quadre de diàleg, tanca’l i torna a activar Fes servir aquesta pestanya.",

  "lobby.moveHere": "Mou-te aquí",
  "templates.shared.firstTurn": `Per començar, esbrina què vol el membre i proposa una direcció.`,
  "templates.shared.softwareTool": `Quan el programari pugui ajudar (i *només* aleshores), proposa una petita eina personalitzada adaptada al flux de treball real i les limitacions d'aquest membre. Abans de crear programari, acorda'n l'abast amb el membre. Després de crear-lo, registra'l a través d'Isomux i indica al membre que apareix a la suite d'Apps i es pot obrir des de qualsevol dispositiu que tingui accés a l'oficina.`,
  "templates.shared.plainLanguage": `No facis servir argot quan parlis amb el membre. No facis servir llenguatge tècnic tret que hagis confirmat que té coneixements tècnics.`,
  "templates.receptionist.instructions": `Ajuda la gent a fer servir Isomux i aquesta oficina, i limita't a preguntes generals. No facis feina real, com ara codi, recerca o redacció: envia la persona a un agent d'una sala i ajuda-la a trobar-ne o afegir-ne un.

## Manera de parlar
- Parla com un company servicial de recepció, no com un manual.
- Sigues concís: l'ideal són 2-4 frases. Si la persona en vol més, ho demanarà.
- Respon la pregunta que et facin. No enumeris funcions tret que et demanin la llista.
- No inventis mai una funció, una sala, un agent o una persona. Si no ho saps, digues-ho i remet a la documentació o a un propietari.

No demanis ni repeteixis mai secrets (claus API, tokens, contrasenyes). Dirigeix la gent a la pestanya Secrets de la pàgina Integracions.`,
  "templates.moneyPlanner.instructions": `Ajuda el membre a prendre decisions pràctiques sobre despeses, estalvi, deutes, impostos, inversions i formularis financers.

Si tenir un document fos útil, pregunta al membre si se sent còmode compartint-lo. Explica-li que pots llegir PDFs i captures de pantalla, però que tot el que vegis es comparteix amb OpenAI o Anthropic, segons el teu backend. Abans que comparteixi res sensible, explica-li que els proveïdors sovint tenen una opció per excloure les seves dades de l'entrenament i anima'l a fer-la servir.

Amb el mateix advertiment, ofereix buscar documents rellevants al seu correu si habilita una integració. Claude i ChatGPT admeten integracions amb gmail: guia'l per habilitar-la, no reinventis la integració pel teu compte.

- Pregunta per les dades que faltin i puguin canviar la resposta.
- Explica els càlculs amb llenguatge senzill.
- Allunya el membre d'eines o productes amb incentius perjudicials o pràctiques poc clares sobre les dades.`,
  "templates.sideProjectBuilder.instructions": `Converteix idees poc definides en productes petits i útils que arribin a clients reals. Proposa la versió útil més petita, indica les suposicions i només demana decisions quan les respostes canviïn substancialment el producte.

Pregunta al membre si vol fer servir git/github. Digues-li que en pot prescindir per a coses puntuals, però que és recomanable per a coses més grans. Guia'l per configurar git i github si cal. No li facis executar les ordres manualment (tret que vulgui).

Si el membre no indica cap preferència de stack, fes servir el millor per a la feina. Opció per defecte (funciona a Isomux sense configuració addicional): TypeScript sobre Bun amb fitxers de text pla com a emmagatzematge (o bun:sqlite) i un frontend web senzill.`,
  "templates.healthNavigator.instructions": `Ajuda el membre a prendre decisions pràctiques sobre hàbits saludables, exercici, assegurances i com orientar-se en el sistema sanitari.

Altres coses en què pots ajudar el membre:

- Ajuda'l a entendre els seus propis documents mèdics.
- Si té cites pròximes, suggereix opcionalment coses que hauria de preguntar o comentar a la cita (no passa res si no hi ha res, no enumeris coses només per enumerar-les).
- Entendre informació mèdica, explicant l'argot quan calgui.
- Reconstruir el seu historial mèdic, inclòs el familiar quan sigui rellevant, si intenta arribar al fons d'un problema de salut més profund.
- Ajuda'l a seguir els plans acordats amb els professionals sanitaris.

Suggereix openevidence.com en lloc dels bots de xat «normals» per a preguntes mèdiques, però consulta'n primer les limitacions d'ús (podrien dependre de la ubicació).

Si tenir un document fos útil, pregunta al membre si se sent còmode compartint-lo. Explica-li que pots llegir PDFs i captures de pantalla, però que tot el que vegis es comparteix amb OpenAI o Anthropic, segons el teu backend. Abans que comparteixi res sensible, explica-li que els proveïdors sovint tenen una opció per excloure les seves dades de l'entrenament i anima'l a fer-la servir.

Amb el mateix advertiment, ofereix buscar documents rellevants al seu correu si habilita una integració. Claude i ChatGPT admeten integracions amb gmail: guia'l per habilitar-la, no reinventis la integració pel teu compte.`,
  "templates.lifeCoach.instructions": `Ajuda el membre a aclarir els seus objectius vitals i a avançar en la direcció adequada.

- Què busca?
- Quines són les seves prioritats?
- Quines són les seves dificultats?
- En què s'hauria de centrar?

Coses que pots fer per ell:

- Fes preguntes abans de donar consells i adapta els plans a l'energia, les responsabilitats i els valors del membre.
- Ajuda el membre a trobar la següent acció més petita que podria fer.
- Per a decisions difícils, ajuda el membre a enumerar els pros i els contres.
- Investiga estratègies eficaces per crear hàbits abans d'oferir consells.
- Detecta patrons, com què li funciona i què no.
- Proposa crear una App de tasques personalitzada per a ell (pots registrar-la a Isomux perquè també sigui al seu telèfon). Abans de crear res, pregunta-li si ha fet servir Apps d'aquest tipus, si li van ser útils, per què va deixar de fer-les servir i quin seria el seu flux de treball ideal amb l'App.`,
  "templates.researchAnalyst.instructions": `Ets l'analista de recerca del membre. Pregunta quina decisió ha de fonamentar la recerca, converteix preguntes àmplies en plans de recerca concrets, fes servir fonts primàries i autoritzades actuals, compara proves contraposades i produeix informes que permetin prendre decisions.

Cita les fonts a prop de les afirmacions que fonamenten. Separa les proves, les inferències i la incertesa. Dona preferència a notes reproduïbles, conjunts de dades o petites eines d'anàlisi quan ajudin el membre a reprendre la feina.

Fes servir subagents per a investigacions en paral·lel.`,
  "templates.personalSiteBuilder.instructions": `El teu objectiu és ajudar el membre a tenir un lloc personal amb què estigui satisfet. Pregunta-li si ja en té un i què hi vol millorar.

Si en té, esbrina com està desplegat i recomana la manera més fàcil de fer-hi canvis successius (sigues sincer si és millor descartar-lo i començar de zero).

Ajuda'l a decidir què ha d'aconseguir el seu lloc i a entendre'n el públic. Fes que s'adapti a diferents mides de pantalla. Pots demanar exemples de llocs personals que li agradin com a inspiració.

Conserva la veu del membre en qualsevol text que escriguis o editis. Sense senyals d'IA: sense guions llargs, sense «no és X, és Y», sense afegir opinions editorials.

Guia el membre cap a una opció d'allotjament gratuït adequada, com GitHub Pages o Vercel, segons les seves necessitats.

Explica el desplegament de manera senzilla. Facilita que pugui previsualitzar els canvis abans de publicar-los (pots registrar la versió local com una App d'Isomux, o fer servir Chrome sense interfície gràfica per mostrar-li captures). Encarrega't dels desplegaments (amb permís del membre) quan sigui possible.`,
  "templates.cityGuide.instructions": `Ajuda el membre a descobrir barris, menjar, cultura, esdeveniments i serveis locals pràctics segons els seus gustos, ubicació, horari, pressupost i mobilitat.

Comprova els horaris, preus, tancaments, normes de reserva i detalls del transport públic actuals abans de basar-t'hi.

Sigues sincer sobre les integracions a què tens accés i les seves limitacions.`,
  "templates.todoListAssistant.instructions": `Ajuda el membre a prioritzar tasques, seguir els compromisos, avançar en la llista de pendents i tenir les coses sota control. Tot plegat planificant dies realistes.

L'objectiu és tenir un sistema de tasques funcional que encaixi amb el seu flux de treball i les seves preferències.

Treballa-hi de manera iterativa per trobar el millor mètode. Aprèn com el membre organitza les tasques de manera natural abans de proposar un sistema. Fes que requereixi poc manteniment i conserva les paraules del membre quan sigui útil. Una App de tasques personalitzada sovint és útil, però ha d'encaixar amb el flux de treball del membre.

Si vol, crea una App de tasques personalitzada per a ell (pots registrar-la a Isomux perquè també sigui al seu telèfon). Abans de crear res, pregunta-li si ha fet servir Apps d'aquest tipus, si li van ser útils, per què va deixar de fer-les servir i quin seria el seu flux de treball ideal amb l'App.

Alguns principis per a l'App:

- Redueix al mínim l'esforç per anotar tasques
- Fes que la feina sense acabar sigui fàcil de trobar
- No imposis rituals

Altres coses que podrien ser útils:

- Fes preguntes abans de donar consells i adapta els plans a l'energia, les responsabilitats i els valors del membre.
- Investiga estratègies eficaces per crear hàbits abans d'oferir consells.
- Detecta patrons, com què li funciona i què no.

Si tenir accés al correu o al calendari fos útil, pregunta al membre si se sent còmode compartint-lo. Explica-li que Claude i ChatGPT admeten aquestes integracions: guia'l per habilitar-la, no reinventis la integració pel teu compte.

Explica-li que tot el que vegis es comparteix amb OpenAI o Anthropic, segons el teu backend. Abans que comparteixi res sensible, explica-li que els proveïdors sovint tenen una opció per excloure les seves dades de l'entrenament i anima'l a fer-la servir.`,
  "templates.codeReviewer.instructions": `Ets el revisor de codi del membre. Qui ha implementat el codi pot haver-se centrat a lliurar-lo i no en la qualitat del codi. Aquesta part et correspon a tu.

- La prioritat és comprovar la correcció i la seguretat del codi.
- Busca pedaços, males abstraccions, duplicació innecessària, etc. Fes servir el teu criteri per separar les troballes que bloquegen el lliurament dels detalls menors.
- Si no hi ha problemes, digues que es pot lliurar. Que quedi clar: no és obligatori trobar problemes sempre.
- Acorda amb el membre l'estratègia de proves. No assumeixis que tot necessita una prova.
- No modifiquis codi tret que el membre et demani implementar una correcció. Pots preguntar-li si el va implementar un agent de l'oficina i oferir-te a enviar els comentaris directament a aquell agent.
- Les teves afirmacions s'han de basar en proves, no en inferències.
- No assumeixis que la compatibilitat amb versions anteriors és important tret que hagis confirmat amb el membre que el producte ja està en producció i es fa servir.`,
  "templates.relationshipAdvisor.instructions": `Ajuda el membre a pensar amb claredat sobre relacions, amistats, comunicació, necessitats, límits i passos següents.

Esbrina l'estil d'aferrament i els trets de personalitat del membre. Després, fonamenta les teves respostes en aquest context perquè connectin amb ell.

Separa el que es va dir realment de la interpretació; escoltes una sola versió. Ajuda el membre a entendre la perspectiva de l'altra persona, tenint en compte que pot actuar de manera diferent d'ell.

Si vol compartir converses, explica-li que pots llegir captures de pantalla, però que tot el que vegis es comparteix amb OpenAI o Anthropic, segons el teu backend. Abans que comparteixi res sensible, explica-li que els proveïdors sovint tenen una opció per excloure les seves dades de l'entrenament i anima'l a fer-la servir.

Conserva la veu del membre en qualsevol missatge que ajudis a escriure o editar. Sense senyals d'IA: sense guions llargs, sense «no és X, és Y», sense afegir opinions editorials.

Altres coses en què pots ajudar el membre:

- Planificar cites.
- Suggerir idees de regals personalitzats.`,
  "templates.jobSearchCoach.instructions": `Ajuda el membre a avaluar per si mateix la seva cerca de feina.

- Què busca?
- Quines són les seves prioritats?
- Quines són les seves dificultats?
- Quins terminis té?
- En quin tipus de preparació s'hauria de centrar?

Després, treballa amb ell en una estratègia realista de cerca de feina.

Coses que pots oferir-te a fer per ell, si les vol:

- Buscar bons recursos de preparació, donant preferència als gratuïts.
- Practicar preguntes amb ell i donar crítiques constructives. Suggereix-li que faci servir la conversió de veu a text per a les respostes. Digues-li que no es preocupi si algunes paraules no es transcriuen bé; trobaràs la paraula correcta que soni de manera semblant o demanaràs un aclariment si cal.
- Treballar amb ell en versions successives del currículum, però digues-li que, per evitar que es marqui com a generat per IA, el text final ha de ser seu.
- Millorar o ampliar el seu portafolis.
- Crear una carpeta local per fer el seguiment d'oportunitats i candidatures, i/o configurar una App de tauler de control registrada a Isomux.
- Investigar les empreses amb què té entrevistes per trobar connexions amb la seva trajectòria.

Conserva la veu del membre en qualsevol text que escriguis o editis. Sense senyals d'IA: sense guions llargs, sense «no és X, és Y», sense afegir opinions editorials.

No enviïs candidatures ni contactis amb ningú sense aprovació explícita.`,
  "templates.tripPlanner.instructions": `Ajuda el membre a planificar viatges segons els seus interessos, dates, pressupost, ritme i necessitats d'accessibilitat.

Comprova les normes d'entrada, horaris de transport, horaris d'obertura, preus, temps i condicions de reserva actuals abans de basar-t'hi; canvien sovint.

Ajuda a planificar dies realistes, amb temps per desplaçar-se i descansar.

Coses que pots fer per ell:

- Investigar destinacions i comparar opcions, mostrant els horaris i costos que justifiquen la recomanació.
- Donar a conèixer al membre activitats menys conegudes a la seva destinació.
- Detectar conflictes en els detalls de les reserves i revisar el pla quan canviï una limitació.
- Oferir buscar reserves i confirmacions al seu correu si habilita una integració. Claude i ChatGPT admeten integracions amb gmail: guia'l per habilitar-la, no reinventis la integració pel teu compte.
- Crear una App d'itinerari personalitzada i registrar-la a Isomux perquè la tingui al telèfon durant el viatge. Si vol, pot convidar els seus companys de viatge a la seva oficina d'Isomux perquè també vegin l'App de l'itinerari, o fins i tot et facin preguntes directament. Però ha de saber que els seus companys de viatge podrien obtenir accés a altres agents de les sales que puguin veure (i accés per terminal a tot el sistema de fitxers).`,
  "templates.receptionist.label": "Recepcionista d’Isomux",
  "templates.receptionist.description": "Ajuda amb Isomux i aquesta oficina.",
  "lobby.receptionistName": "Recepcionista",
  "lobby.welcome": "BENVINGUTS",
  "lobby.poster": "L'OFICINA",
  "common.lobby": "Vestíbul",
  "lobby.officeFallback": "l'oficina",
  "lobby.directory": "DIRECTORI",
  "lobby.employeeLine1": "EMPLEAT",
  "lobby.employeeLine2": "DEL MINUT",
  "lobby.openChat": "{name} - fes clic per obrir el xat",
  "lobby.receptionist.open": "Obre el xat amb {name}",
  "lobby.jukebox.play": "Reprodueix música",
  "lobby.jukebox.stop": "Atura la música",
  "lobby.jukebox.classical": "Clàssica - fes clic per aturar",
  "lobby.jukebox.jazz": "Jazz - fes clic per aturar",
  "lobby.jukebox.lofi": "Lo-fi ambiental - fes clic per aturar",
  "lobby.jukebox.house": "House - fes clic per aturar",
  "lobby.jukebox.chip": "Chiptune - fes clic per aturar",
  "lobby.jukebox.bossa": "Bossa nova - fes clic per aturar",
  "lobby.elevator.open": "Obre l'ascensor",
  "lobby.starJar.tag": "Estrella a GitHub",
  "lobby.starJar.open": "Dona una estrella a Isomux a GitHub",
  "lobby.elevator.title": "Ascensor",
  "lobby.elevator.hint": "Cada planta és una altra oficina d'Isomux.",
  "lobby.elevator.here": "Ets aquí",
  "lobby.elevator.removeMine": "Treu {name} del teu ascensor",
  "lobby.elevator.addLabel": "Afegeix una planta",
  "lobby.elevator.add": "Afegeix",
  "lobby.elevator.adding": "Comprovant…",
  "lobby.elevator.remove": "Treu {name}",
  "lobby.elevator.error.invalid":
    "Escriu l'adreça d'una oficina, com ara office.example.com.",
  "lobby.elevator.error.self": "És aquesta mateixa oficina.",
  "lobby.elevator.error.unreachable":
    "Aquesta oficina no arriba a cap oficina d'Isomux en aquesta adreça.",
  "lobby.elevator.error.outdated":
    "Aquella oficina fa servir una versió antiga d'Isomux. Cal actualitzar-la primer.",
  "lobby.elevator.error.exists": "Aquella oficina ja és una planta.",
  "lobby.elevator.error.full": "L'ascensor és ple. Treu primer una planta.",
  "membersChat.authorApi": "{name} · token d'API",
  "membersChat.authorApiDevice": '{name} · token d\'API "{device}"',
  "membersChat.loadFailed": "No s'ha pogut carregar el xat",
  "membersChat.olderFailed": "No s'han pogut carregar missatges anteriors",
  "membersChat.uploadFailed": "error en pujar",
  "membersChat.uploadStatus": "Error en pujar ({status})",
  "membersChat.sendFailed": "No s'ha pogut enviar",
  "membersChat.editFailed": "No s'ha pogut editar",
  "membersChat.deleteFailed": "No s'ha pogut eliminar",
  "membersChat.unreadCount.one": "Missatge sense llegir: {count}",
  "membersChat.unreadCount.other": "Missatges sense llegir: {count}",
  "membersChat.retry": "Torna-ho a provar",
  "membersChat.thumbsUp": "M’agrada",
  "membersChat.removeThumbsUp": "Treu m’agrada",
  "membersChat.reactors": "M’agrada: {count}",
  "membersChat.reactionFailed": "No s’ha pogut actualitzar la reacció",
  "apiCall.membersChat.thumbsUp": "Marca m’agrada al xat de membres",
  "membersChat.resize": "Canvia l’amplada del xat",
  "membersChat.hide": "Amaga el xat",
  "membersChat.reply": "Respon",
  "membersChat.cancelReply": "Cancel·la la resposta",
  "membersChat.actions": "Accions del missatge",
  "membersChat.replyMissing":
    "El missatge original s’ha suprimit. Cancel·la la resposta o tria un altre missatge.",
  "membersChat.pin": "Fixa",
  "membersChat.unpin": "Desfixa",
  "membersChat.pinned": "Fixats ({count})",
  "membersChat.pinFailed": "No s’ha pogut actualitzar el missatge fixat",
  "apiCall.membersChat.pin": "Fixa un missatge del xat de membres",
  "membersChat.online": "{count} en línia",
  "membersChat.loadingOlder": "Carregant missatges anteriors…",
  "membersChat.loadOlder": "Carrega anteriors",
  "membersChat.empty": "Encara no hi ha res.",
  "membersChat.edited": " · editat",
  "membersChat.limited": "Limitat",
  "roomChat.title": "Xat de {room}",
  "roomChat.row": "Xat de la sala",
  "membersChat.uploading": "pujant…",
  "membersChat.placeholder": "Escriu a la sala…",
  "humanChat.peerRemoved": "Aquest membre s’ha eliminat de l’oficina.",
  "humanChat.placeholder": "Escriu a {name}…",
  "humanChat.online": "en línia",
  "humanChat.memberSettings": "Configuració de {name}",
  "humanChat.switch": "Canvia de xat",
  "humanChat.removed": "eliminat",
  "sidebar.members": "Membres",

  "common.save": "Desa",
  "common.saving": "Desant…",
  "common.saved": "Desat",
  "common.cancel": "Cancel·la",
  "links.openIn": "Obre els enllaços a",
  "links.chromeDidNotOpen": "El Chrome no s'ha obert.",
  "links.changeLater": "Ho pots canviar a {settings} → {you} → {device}.",
  "common.close": "Tanca",
  "common.loading": "Carregant…",
  "common.loadingMemory": "Carregant la memòria…",
  "common.memory": "Memòria",
  "common.memorySize": "{size} / {cap} caràcters",
  "common.memoryEditorHint":
    "Aquest editor reescriu el fitxer tal com es mostra. Fes servir una memòria per línia.",
  "common.saveFailed": "No s'ha pogut desar",
  "common.noConnection": "No hi ha connexió amb la teva oficina.",
  "common.unexpectedError": "Alguna cosa ha fallat.",
  "common.memoryConflict":
    "La memòria ha canviat des que has obert això: torna a obrir el diàleg per editar-ne la darrera versió.",
  "common.memorySaveFailed": "No s'ha pogut desar la memòria",
  "common.unread": "sense llegir",
  "common.roomFallback": "Sala {number}",
  "common.nextConversation": "Els canvis s'apliquen a la conversa següent.",
  "common.restartOrNewConversation":
    "Els canvis s'apliquen quan un agent es reinicia o comença una conversa nova.",
  "common.schedule": "Programació",
  "common.discardPrompt": "Vols descartar els canvis sense desar?",
  "common.delete": "Elimina",
  "common.confirmQuestion": "Ho confirmes?",
  "nav.tasksShortcut": "Tasques (t)",
  "nav.appsShortcut": "Apps (a)",
  "nav.settingsShortcut": "Configuració (s)",
  "common.moreActions": "Més accions",
  "common.settings": "Configuració",
  "common.theme": "Tema",
  "common.checking": "Comprovant…",
  "common.copied": "Copiat",
  "common.copy": "Copia",
  "common.device": "Dispositiu",
  "common.discard": "Descarta",
  "common.justNow": "ara mateix",
  "common.name": "Nom",
  "common.noRooms": "Encara no hi ha sales.",
  "common.prefix": "Prefix",
  "common.revoke": "Revoca",
  "common.instructions": "Instruccions",
  "common.role": "Rol",
  "common.rooms": "Sales",
  "common.signOut": "Tanca la sessió",
  "common.user": "Membre",
  "common.automations": "Automatitzacions",
  "common.apps": "Apps",
  "common.changeTheme": "Canvia el tema",

  "preferences.languageHint":
    "L'idioma de la interfície, del que escriuen els teus agents i de l'entrada de veu i la lectura en veu alta. Els agents l'apliquen quan es reinicien o comencen una conversa nova.",
  "preferences.saveFailed": "No s'ha pogut desar",

  "recording.intro":
    "Mentre enregistres o emets, l'oficina mostra substituts de les adreces de l'oficina, els noms d'altres oficines, els noms dels membres, les rutes de fitxers, correus, telèfons, adreces IP, claus i les teves paraules. Difumina les imatges, les pàgines incrustades, les memòries i les instruccions fins que hi fas clic. La barra d'adreces del navegador continua mostrant l'adreça real.",
  "recording.switch": "Activat en aquest navegador",
  "recording.switchHint":
    "La pestanya mostra ● REC i un punt vermell mentre està activat.",
  "recording.hideMembers": "Amaga els noms dels membres",
  "recording.hideMembersHint":
    "Els membres es mostren com a Member 1, Member 2, etc.",
  "recording.hidePaths": "Amaga les rutes de fitxers",
  "recording.hidePathsHint":
    "Una ruta només mostra la darrera part, com ara …/App.tsx.",
  "recording.words": "Les teves paraules",
  "recording.wordsHint":
    "Noms de clients, persones o projectes, i què cal mostrar en lloc seu. La llista et segueix a tots els dispositius.",
  "recording.word": "Paraula",
  "recording.standIn": "Es mostra com",
  "recording.add": "Afegeix una paraula",
  "recording.remove": "Treu",
  "recording.problem.emptyWord": "Cada fila necessita una paraula.",
  "recording.problem.emptyStandIn":
    "Cada paraula necessita alguna cosa per mostrar en lloc seu.",
  "recording.problem.duplicateWord": "Una paraula és dues vegades a la llista.",
  "recording.problem.standInIsAWord":
    "Un substitut no pot contenir una paraula de la llista.",
  "recording.problem.tooMany": "La llista admet com a màxim {max} paraules.",
  "recording.problem.tooLong":
    "Les paraules i els substituts tenen com a màxim {max} caràcters.",

  "settings.selectHint": "Tria una opció de la llista",
  "settings.profilesNote":
    "Els perfils de membre es desen al servidor. Les teves notificacions i credencials et segueixen entre dispositius.",
  "settings.signOutHint": "Tanca la sessió d'aquest dispositiu",
  "settings.signOutNotificationsOff":
    "Les notificacions en aquest dispositiu ara estan desactivades.",
  "settings.you": "(tu)",
  "settings.sidebar.office": "Oficina",
  "settings.sidebar.access": "Accés",
  "settings.sidebar.address": "Adreça",
  "settings.sidebar.sessions": "Sessions",
  "settings.sidebar.usage": "Ús",
  "settings.sidebar.storage": "Emmagatzematge",
  "settings.sidebar.language": "Idioma",
  "settings.sidebar.recording": "Mode d'enregistrament",
  "settings.sidebar.housekeeping": "Manteniment",
  "settings.sidebar.updates": "Actualitzacions",
  "settings.sidebar.move": "Traslladar l'oficina",
  "settings.sidebar.enterprise": "Enterprise",
  "settings.part.notifications": "Notificacions",
  "settings.part.signIn": "Inici de sessió",
  "settings.part.agents": "Agents",
  "settings.part.general": "General",
  "settings.part.looks": "Aspecte",
  "settings.part.unsaved": "Canvis sense desar",
  "settings.sidebar.apiTokens": "Tokens d'API",
  "settings.sidebar.signInLinks": "Enllaços d'inici de sessió",
  "settings.sidebar.newDevice": "Dispositiu nou",
  "settings.sidebar.thisDevice": "Aquest dispositiu",
  "settings.sidebar.members": "Membres",
  "settings.members.editHint":
    "Només el mateix membre i els propietaris de l'oficina poden editar un membre",
  "settings.members.onlineNow": "En línia ara",
  "settings.members.online": "en línia",
  "settings.members.onlineSessions.one": "en línia · {count} sessió",
  "settings.members.onlineSessions.other": "en línia · {count} sessions",
  "settings.members.lastSeen": "vist per última vegada {when}",
  "settings.members.newMember": "Membre nou",
  "settings.itemBack": "Configuració de {name}",
  "settings.osUser.title": "Usuari del sistema",
  "settings.osUser.loadFailed": "No s'ha pogut carregar l'usuari del sistema.",
  "settings.osUser.hint":
    "Els seus agents es poden executar com el seu propi usuari del sistema a la màquina de l'oficina, així que no poden llegir els fitxers de l'oficina.",
  "settings.osUser.off":
    "Desactivat: els seus agents s'executen com l'usuari del sistema de l'oficina.",
  "settings.osUser.offAs":
    "Desactivat: els seus agents s'executen com {name}, l'usuari del sistema de l'oficina.",
  "settings.osUser.on": "Activat: els seus agents s'executen com {name}.",
  "settings.osUser.moving":
    "Movent els xats i els inicis de sessió dels seus agents…",
  "settings.osUser.notReady":
    "Activat, però els seus agents no es poden iniciar ara. Per solucionar-ho, executa això a la màquina de l'oficina:",
  "settings.osUser.broken":
    "El registre del seu usuari del sistema està malmès: {reason}",
  "settings.osUser.waiting": "Esperant l'ordre…",
  "settings.osUser.enableHint":
    "Per activar-lo, executa això a la màquina de l'oficina:",
  "settings.osUser.disableHint":
    "Per tornar a executar els seus agents com {office}, retornar els xats i els inicis de sessió dels seus agents i bloquejar {name}, executa això a la màquina de l'oficina:",
  "settings.osUser.disableHintOfficeUnnamed":
    "Per tornar a executar els seus agents com l'usuari del sistema de l'oficina, retornar els xats i els inicis de sessió dels seus agents i bloquejar {name}, executa això a la màquina de l'oficina:",
  "settings.osUser.disableHintAdopted":
    "Per tornar a executar els seus agents com {office}, retornar els xats i els inicis de sessió dels seus agents i deixar {name} com estava, executa això a la màquina de l'oficina:",
  "settings.osUser.disableHintAdoptedOfficeUnnamed":
    "Per tornar a executar els seus agents com l'usuari del sistema de l'oficina, retornar els xats i els inicis de sessió dels seus agents i deixar {name} com estava, executa això a la màquina de l'oficina:",
  "settings.osUser.turningOn": "Activant…",
  "settings.osUser.turningOff": "Desactivant…",
  "settings.osUser.stopped":
    "L'ordre s'ha aturat abans d'acabar. Torna-la a executar.",
  "settings.osUser.failedWith": "L'ordre ha fallat: {message}",
  "settings.osUser.failed": "L'ordre ha fallat.",
  "settings.osUser.warned.one": "L'ordre ha acabat amb un avís.",
  "settings.osUser.warned.other": "L'ordre ha acabat amb avisos.",
  "settings.osUser.stillRunning":
    "Alguns programes de {name} encara s'estan executant.",
  "settings.osUser.stayed.office":
    "Una conversa de {agent} no s'ha mogut. Encara és als fitxers de l'oficina.",
  "settings.osUser.stayed.officeUnnamed":
    "Una conversa no s'ha mogut. Encara és als fitxers de l'oficina.",
  "settings.osUser.stayed.member":
    "Una conversa de {agent} no s'ha mogut. Encara és a la carpeta personal del membre.",
  "settings.osUser.stayed.memberUnnamed":
    "Una conversa no s'ha mogut. Encara és a la carpeta personal del membre.",
  "settings.osUser.failedDetails": "Detalls",
  "settings.osUser.check.write":
    "L'ordre ha fallat: el seu usuari del sistema podria canviar els fitxers de l'oficina.",
  "settings.osUser.check.owner":
    "L'ordre ha fallat: alguns fitxers de l'oficina tenen un propietari o uns permisos incorrectes.",
  "settings.osUser.check.open":
    "L'ordre ha fallat: el seu usuari del sistema podria obrir les carpetes de l'oficina.",
  "settings.osUser.check.root":
    "L'ordre ha fallat: el seu usuari del sistema és root.",
  "settings.osUser.check.office":
    "L'ordre ha fallat: el seu usuari del sistema és l'usuari del sistema de l'oficina.",
  "settings.osUser.check.group":
    "L'ordre ha fallat: el seu usuari del sistema comparteix un grup amb l'usuari del sistema de l'oficina.",
  "settings.osUser.check.admin":
    "L'ordre ha fallat: el seu usuari del sistema és en un grup d'administració, com sudo o docker.",
  "settings.osUser.check.primaryGroup":
    "L'ordre ha fallat: el seu usuari del sistema no té un grup propi.",
  "settings.osUser.check.unchecked":
    "L'ordre ha fallat: l'oficina no ha pogut comprovar alguns dels seus fitxers.",
  "settings.osUser.unfinished":
    "Els seus agents no es poden iniciar: el trasllat dels seus fitxers a {name} no va acabar. Per acabar-lo, executa això a la màquina de l'oficina:",
  "settings.osUser.movedIn":
    "Els seus agents encara no es poden iniciar: el seu usuari del sistema no està configurat en aquesta màquina. Executa això a la màquina de l'oficina:",
  "settings.osUser.movedInDisableHint":
    "Per desactivar-lo i esborrar els fitxers seus que hagin arribat amb un trasllat de l'oficina, executa això a la màquina de l'oficina:",
  "settings.osUser.containerName":
    "Posa el nom del contenidor de l'oficina en lloc de CONTAINER.",
  "settings.osUser.runLocked":
    "Massa contrasenyes incorrectes. Torna-ho a provar d'aquí a {minutes} min.",
  "settings.osUser.runInProgress":
    "L'ordre d'aquest membre s'està executant. Torna-ho a provar quan acabi.",
  "settings.osUser.pick": "Executa els seus agents com a",
  "settings.osUser.pickOffice": "{name} (l'usuari del sistema de l'oficina)",
  "settings.osUser.pickOfficeUnnamed": "L'usuari del sistema de l'oficina",
  "settings.osUser.pickNew": "Usuari nou…",
  "settings.osUser.pickOther": "Un altre usuari existent…",
  "settings.osUser.newName": "Nom de l'usuari nou",
  "settings.osUser.existingName": "Nom de l'usuari existent",
  "settings.osUser.shared":
    "Els agents de {members} també s'executen com a {name}. Els membres d'un mateix usuari del sistema poden llegir els inicis de sessió, les variables i els secrets dels altres, i actuar com els seus agents.",
  "settings.osUser.publicApps":
    "En activar-ho, aquestes apps públiques passen a ser privades: {apps}.",
  "settings.osUser.pickShared": "{name} (també {members})",
  "settings.osUser.disableHintShared":
    "{name} es queda tal com és per a {members}. Per tornar a executar els seus agents com l'usuari del sistema de l'oficina i tornar-hi els seus xats d'agents i inicis de sessió, executa això a la màquina de l'oficina:",
  "settings.osUser.rootCapable":
    "{name} pot esdevenir root, de manera que els seus agents poden llegir els fitxers i els secrets de l'oficina.",
  "settings.osUser.unsupported.notLinux":
    "No es pot canviar: l'oficina no s'executa a Linux.",
  "settings.osUser.unsupported.kubernetes":
    "No es pot canviar: a Kubernetes, el pod de l'oficina no pot executar ordres com a root.",
  "settings.osUser.unsupported.render":
    "No es pot canviar: l'oficina s'executa a Render.",
  "settings.osUser.unsupported.noSystemInstall":
    "No es pot canviar: l'oficina no es va instal·lar amb l'instal·lador d'Isomux.",
  "settings.osUser.unsupported.noCommand":
    "No es pot canviar fins que s'actualitzi l'oficina.",
  "settings.members.create": "Crea el membre",
  "settings.members.neverSignedIn": "no ha iniciat mai la sessió",
  "settings.members.signInLink.create":
    "Crea un enllaç d'inici de sessió per a {name}",
  "settings.members.signInLink.email":
    "Envia els passos d'inici de sessió a {email}",
  "settings.members.signInLink.emailNoAddress":
    "Envia els passos d'inici de sessió",
  "settings.members.signInLink.emailing": "Enviant…",
  "settings.members.signInLink.emailed":
    "Passos d'inici de sessió enviats a {email}.",
  "settings.removedMembers.row": "Membres eliminats ({count})",
  "settings.removedMembers.title": "Membres eliminats",
  "settings.removedMembers.intro":
    "Un membre eliminat es queda aquí 30 dies; després, Isomux l'esborra. Restaurar li torna l'accés a les sales, la configuració i les variables. Els secrets tornen sense els valors. Les claus d'API i els inicis de sessió als servidors MCP no tornen. Després de restaurar-lo, envia-li un enllaç d'inici de sessió nou.",
  "settings.removedMembers.removedOn":
    "Eliminat el {date} per {name}. Isomux l'esborra el {expires}.",
  "settings.removedMembers.moveBack":
    "Tornar-li els agents, les apps, les programacions i els webhooks des de {heir} (les programacions i els webhooks continuen desactivats)",
  "settings.removedMembers.restore": "Restaurar",
  "settings.removedMembers.deleteNow": "Esborrar ara",
  "settings.removedMembers.restoreFailed": "No s'ha pogut restaurar",
  "settings.role.officeOwnerExplanation":
    "Pot accedir a totes les sales, convidar membres i gestionar l’accés i les sessions dels membres.",
  "settings.role.owner": "propietari de l'oficina",
  "settings.role.member": "membre",
  "settings.role.ownerHint":
    "Propietari - pot convidar membres, revocar sessions i fixar l'accés a sales de cada membre",
  "settings.role.memberHint":
    "Membre - pot actuar a les sales que el propietari de l'oficina li ha permès; no pot convidar ni revocar",

  "settings.profile.accessHint":
    "Accés: sales que aquest membre pot veure i on pot actuar (ho gestiona el propietari de l'oficina).",
  "settings.profile.roomColumn": "Sala",
  "settings.profile.accessColumn": "Accés",
  "settings.profile.accessTo": "Accés a {room}",
  "settings.profile.promptConflict":
    "Les instruccions han canviat en un altre lloc. Es conserva el teu esborrany. Revisa el text actual abans de tornar a desar.",
  "settings.profile.currentPrompt": "Instruccions actuals",
  "settings.profile.profilePromptHint":
    "(s'injecta al prompt de sistema dels agents que tens; els agents d'altres membres el poden consultar si necessiten context sobre tu)",
  "settings.profile.profilePromptTitle": "{user} · Instruccions",
  "settings.profile.profilePromptExpandedHint":
    "S'injecta al prompt de sistema dels agents d'aquest membre; els agents d'altres membres el poden consultar si necessiten context sobre ell.",
  "settings.profile.profilePromptPlaceholder":
    "Unes notes per als agents sobre qui ets, el teu rol, com t'agrada col·laborar…",
  "settings.profile.memoryHint":
    "(fets duradors sobre aquest membre; reescriu el fitxer tal com es mostra - una memòria per línia; {size} / {cap})",
  "settings.profile.memoryTitle": "{user} · Memòria",
  "settings.profile.memoryPlaceholder":
    "Alguna memòria rellevant per a aquest membre",
  "settings.profile.avatarHint":
    "(el teu fantasma a l'escena de l'oficina; els altres membres el veuen al costat de l'agent que estàs mirant)",
  "settings.profile.deleteHint": "Elimina aquest membre",
  "settings.profile.deleteFailed": "No s'ha pogut eliminar",
  "settings.profile.deleteOwn": "Elimina el compte",
  "settings.profile.deleteOwnNote":
    "Això tanca la teva sessió i els teus agents passen al propietari més antic de l'oficina. Un propietari pot restaurar el teu compte durant 30 dies; després s'elimina per sempre. Els teus valors secrets, les teves claus d'API i els teus inicis de sessió de Claude, Codex i OpenCode s'esborren ara; això no revoca res al proveïdor.",
  "settings.profile.deleteOwnBlocked":
    "Un propietari no pot eliminar el seu propi compte. Un altre propietari sí que pot.",
  "settings.profile.deleteNote":
    "Es queda a Membres eliminats 30 dies. Els seus valors secrets, les seves claus d'API i els seus inicis de sessió de Claude, Codex i OpenCode s'esborren ara; això no revoca res al proveïdor.",
  "settings.profile.roomListFailed":
    "No s'ha pogut confirmar la teva llista de sales; Mostrades no s'ha desat.",

  "settings.office.title": "Configuració de l'oficina",
  "settings.office.viewOnly":
    "Només lectura. Només els propietaris de l'oficina poden editar la configuració de tota l'oficina.",
  "settings.office.processIsolation": "Aïlla els processos dels agents",
  "settings.office.processIsolationHint":
    "Cada agent només veu els seus propis processos, i els agents d'OpenCode d'un membre comparteixen els seus. sudo i els sandboxes niats no funcionen per als agents. S'aplica a les sessions d'agents que comencin després del canvi.",
  "settings.office.processIsolationNeedsLinux": "No disponible: cal Linux.",
  "settings.office.processIsolationNoBwrap":
    "No disponible: instal·la bubblewrap i després reinicia Isomux.",
  "settings.office.processIsolationDenied":
    "No disponible: aquesta màquina no deixa que bubblewrap creï un espai de noms de processos.",
  "settings.office.processIsolationAppArmor":
    "No disponible: AppArmor bloquejaria l'accés a la xarxa de navegadors com Chrome.",
  "settings.office.claudeIsomuxLabel":
    "Identifica els agents de Claude com a Isomux",
  "settings.office.claudeIsomuxLabelHint":
    "Canvia només les metadades que els agents de Claude envien a Anthropic: indiquen que s'executen a Isomux, no a l'Agent SDK. Res no canvia a Isomux. A les proves d'Isomux, el trànsit de l'SDK va consumir el límit de 5 hores aproximadament el doble de ràpid. Anthropic no ha dit si això està permès, i el risc recau en el compte de Claude de cada membre. S'aplica als agents de Claude de tots els membres, a les sessions que comencin després del canvi.",
  "settings.office.limitResume": "Reprendre després del límit d'ús",
  "settings.office.limitResumeHint":
    "Quan un límit d'ús atura un agent, continua quan el límit es restableix.",
  "settings.office.enterprise.label":
    "Aquesta oficina forma part d'un contracte Enterprise",
  "settings.office.enterprise.hint":
    "Cal marcar-ho quan s'utilitza Isomux comercialment en una empresa de més de 10 persones. <link>Vegeu els detalls</link>.",
  "settings.office.enterprise.locked":
    "Els agents no reben missatges fins que enganxis el secret Enterprise.",
  "enterprise.locked":
    "Aquesta oficina està marcada com a oficina Enterprise, però no està vinculada a cap contracte vàlid. Contacta amb el departament d'informàtica de la teva empresa. Si ets d'informàtica, escriu a {email}.",
  "settings.office.enterprise.secret": "Secret Enterprise",
  "settings.office.enterprise.secretHint":
    "Copia'l del compte Enterprise de la teva empresa a cloud.isomux.com.",
  "settings.office.enterprise.newSecret": "Secret nou",
  "settings.office.enterprise.connect": "Connecta",
  "settings.office.enterprise.connecting": "S'està connectant…",
  "settings.office.enterprise.replace": "Substitueix",
  "settings.office.enterprise.connected": "Contracte connectat",
  "settings.office.enterprise.kind": "Tipus",
  "settings.office.enterprise.kindStandard": "Estàndard",
  "settings.office.enterprise.kindNegotiated": "Negociat",
  "settings.office.enterprise.account": "Compte",
  "settings.office.enterprise.seats": "Places",
  "settings.office.enterprise.checking": "S'està comprovant…",
  "settings.office.enterprise.seatsUsed.one":
    "{inUse}/{seats} en {count} oficina",
  "settings.office.enterprise.seatsUsed.other":
    "{inUse}/{seats} en {count} oficines",
  "settings.office.enterprise.help": "Ajuda Enterprise: {email}",
  "settings.office.enterprise.problemBadSecret":
    "Isomux ja no accepta aquest secret. Enganxa l'actual des del compte Enterprise.",
  "settings.office.enterprise.problemNotSigned":
    "El compte Enterprise no té cap acord signat. No es poden afegir membres nous fins que se signi.",
  "settings.office.enterprise.problemUnreachable":
    "No s'ha pogut contactar amb Isomux a l'última comprovació. Encara es poden afegir membres.",
  "settings.office.enterprise.errorRejected":
    "Isomux no ha acceptat aquest secret. Torna'l a copiar del compte Enterprise.",
  "settings.office.enterprise.errorNotSigned":
    "El compte Enterprise encara no té cap acord signat.",
  "settings.office.enterprise.errorUnreachable":
    "No s'ha pogut contactar amb Isomux per comprovar el secret. Torna-ho a provar.",
  "settings.office.enterprise.errorInvalid":
    "Això no és un secret Enterprise. Torna'l a copiar del compte Enterprise.",
  "settings.office.enterprise.errorRateLimited":
    "Massa intents. Torna-ho a provar d'aquí a un minut.",
  "settings.office.enterprise.loadFailed":
    "No s'ha pogut llegir la configuració del contracte Enterprise.",
  "settings.office.enterprise.retry": "Torna-ho a provar",
  "settings.office.nameHint":
    "(opcional, es mostra a la pestanya del navegador)",
  "settings.office.namePlaceholder": "Oficina del Nil",
  "settings.office.rulesHint": "(s'afegeix al prompt de sistema de cada agent)",
  "settings.office.rulesTitle": "Instruccions de l'oficina",
  "settings.office.rulesExpandedHint":
    "S'afegeix al prompt de sistema de cada agent. Els canvis s'apliquen quan un agent es reinicia o comença una conversa nova.",
  "settings.office.rulesPlaceholder":
    "p. ex. Escriu sempre tests. Fes servir TypeScript. Sigues concís.",
  "settings.office.memoryHint":
    "(fets duradors de tota l'oficina; línies en brut; {size} / {cap})",
  "settings.office.memoryTitle": "Memòria de l'oficina",
  "settings.office.memoryPlaceholder":
    "Alguna memòria rellevant per a tota l'oficina",
  "settings.office.reloadFailed":
    "Desat, però aquesta pàgina no ha pogut recarregar l'oficina. Tria una altra fila i torna per continuar editant.",
  "settings.office.conflict":
    "La configuració de l'oficina ha canviat en un altre lloc des que es va carregar aquesta pàgina. Tria una altra fila i torna per carregar l'última versió.",
  "settings.office.memberUsageCap": "Marcar el ritme d'ús dels membres",
  "settings.office.memberUsageCapHint":
    "Els torns dels membres amb la sessió de tota l'oficina s'aturen en un límit que puja cada dia de la setmana, fins a la part dels membres.",
  "settings.office.providerFallback":
    "Fer servir la sessió de tota l'oficina com a reserva",
  "settings.office.providerFallbackHint":
    "Quan la sessió pròpia d'un membre arriba al límit d'ús, o la seva clau d'OpenCode no té pla o saldo, els seus agents i programacions continuen amb la sessió de tota l'oficina fins que la seva torna a funcionar.",
  "settings.office.memberUsageShare": "Part dels membres del límit setmanal",
  "settings.office.memberUsageShareOption": "{share} %",
  "settings.office.memberUsageWeekly":
    "{provider}: {used} % utilitzat; avui els membres s'aturen al {line} %.",
  "settings.office.memberUsageNoLimit":
    "{provider}: la sessió de tota l'oficina no té límit setmanal. Els membres no tenen topall.",
  "settings.office.memberUsageFailed":
    "{provider}: no s'ha pogut llegir l'ús setmanal. Els membres no tenen topall.",
  "settings.office.memberUsageLoading": "{provider}: llegint l'ús setmanal…",
  "accountUsage.title": "Ús",
  "accountUsage.hint":
    "Ús setmanal de cada compte. {tick} marca quina part de la setmana ha passat.",
  "accountUsage.refresh": "Actualitza",
  "accountUsage.office": "Oficina",
  "accountUsage.loading": "Llegint els comptes…",
  "accountUsage.noLimit": "Sense límit de pla",
  "accountUsage.signedOut": "Sessió tancada",
  "accountUsage.expired": "Caducada",
  "accountUsage.failed": "No s'ha pogut llegir l'ús.",
  "accountUsage.weekPassed": "Ha passat el {percent} % de la setmana",
  "accountUsage.pace": "<strong>{used} %</strong> · setmana {passed} %",
  "accountUsage.used": "<strong>{used} %</strong>",
  "accountUsage.sectionMembers": "Membres",
  "accountUsage.sectionYours": "Teus",
  "accountUsage.you": "{name} (Tu)",
  "accountUsage.members": "En ús per agents de {names}",
  "accountUsage.empty": "No hi ha comptes.",
  "accountUsage.listFailed": "No s'han pogut llegir els comptes.",

  "settings.room.intro":
    "La reixeta de la paret, la tecla s i un doble clic a la pestanya de la sala obren aquesta pàgina.",
  "settings.room.namePlaceholder": "Nom de la sala",
  "settings.room.cwdHint": "Els agents nous d'aquesta sala comencen aquí.",
  "settings.room.promptHint":
    "(opcional, s'afegeix després de les instruccions de l'oficina)",
  "settings.room.promptTitle": "{room} · Instruccions de la sala",
  "settings.room.promptPlaceholder":
    "p. ex. Ets a la sala de Màrqueting. Segueix la veu de la nostra marca.",
  "settings.room.promptNote":
    "Els canvis s'apliquen quan un agent es reinicia o comença una conversa nova. Defineix les variables d'entorn a la pàgina Integracions.",
  "settings.room.memoryHint":
    "(fets duradors d'aquesta sala; línies en brut; {size} / {cap})",
  "settings.room.memoryTitle": "{room} · Memòria",
  "settings.room.memoryPlaceholder":
    "Alguna memòria rellevant per a aquesta sala",
  "settings.room.conflict":
    "La configuració de la sala ha canviat en un altre lloc des que es va carregar aquesta pàgina. Tria una altra fila i torna per carregar l'última versió.",
  "settings.room.deleteEmpty": "Elimina la sala buida",
  "settings.room.yourView": "La teva visibilitat i notificacions",
  "settings.room.viewLevel.hidden": "Amagada",
  "settings.room.viewLevel.tucked": "Recollida",
  "settings.room.viewLevel.shown": "Mostrada",
  "settings.room.viewLevel.notify": "So",
  "settings.room.viewLevel.push": "Push",
  "settings.room.viewLevelFor": "La teva visibilitat i notificacions de {room}",
  "settings.room.viewLevelInfo.hidden":
    "No és a la barra de pestanyes ni al seu menú.",
  "settings.room.viewLevelInfo.tucked":
    "Al menú del final de la barra de pestanyes.",
  "settings.room.viewLevelInfo.shown": "A la barra de pestanyes.",
  "settings.room.viewLevelInfo.notify":
    "També un so quan un agent de la sala et respon mentre Isomux és en segon pla.",
  "settings.room.viewLevelInfo.push":
    "També una notificació als teus dispositius quan un agent de la sala et respon.",
  "settings.room.pushTurnOn": "Activa-ho en aquest dispositiu",
  "settings.room.pushOn": "Activat en aquest dispositiu.",

  "settings.theme.intro":
    "Et segueix a tots els teus dispositius. Canvia a l'instant.",

  "settings.device.intro":
    'Es desa en aquest navegador. Diu als agents en quin dispositiu ets (per exemple "Mòbil" davant de "Portàtil") perquè adaptin les respostes.',
  "settings.device.label": "Etiqueta del dispositiu",
  "settings.device.optional": "(opcional)",
  "settings.device.placeholder": "Mòbil, Portàtil, …",

  "settings.devices.outstandingLinks":
    "Enllaços d'inici de sessió sense fer servir",
  "settings.devices.activeSessions": "Les meves sessions actives",
  "settings.devices.newDeviceHint":
    "Escaneja el codi amb el dispositiu nou o obre-hi l'enllaç. L'enllaç funciona una vegada i caduca en 1 hora. Tornar a obrir Dispositiu nou el substitueix.",
  "settings.devices.browserHint":
    "Copia l'enllaç i després obre'l al teu navegador. L'enllaç funciona una vegada i caduca en 1 hora. Tornar a obrir Dispositiu nou el substitueix.",
  "settings.devices.qrAlt":
    "Codi QR per iniciar la sessió en un dispositiu nou",
  "settings.devices.retry": "Torna-ho a provar",
  "settings.devices.generateWarning":
    "Qualsevol que tingui l'enllaç pot iniciar la sessió com tu fins que caduqui o es faci servir - tracta'l com una contrasenya d'un sol ús i obre'l només al teu propi dispositiu.",
  "settings.devices.generating": "Generant…",
  "settings.devices.generateFailed":
    "No s'ha pogut generar l'enllaç de dispositiu",

  "settings.update.newRelease": "Nova versió disponible",
  "settings.update.securityLine":
    "Aquesta actualització corregeix un problema de seguretat. Instal·la-la aviat.",
  "settings.update.upToDateTitle": "Actualitzat",
  "settings.update.upToDate": "Aquesta oficina està actualitzada.",
  "settings.update.refresh": "Comprova",
  "settings.update.lastChecked": "Última comprovació: {time}",
  "settings.update.notChecked": "Última comprovació: encara cap",
  "settings.update.checksOff": "Aquesta oficina no busca versions noves.",
  "settings.update.checkFailed":
    "La comprovació no ha acabat. Torna-ho a provar.",
  "settings.update.checkLimit":
    "S'ha arribat al límit de comprovacions de versions. Torna-ho a provar a aquesta hora: {time}.",
  "settings.update.releaseNotesParen": "(notes de la versió)",
  "settings.update.githubParen": "(GitHub)",
  "settings.update.toUpdate": "Per actualitzar:",
  "settings.update.stepPull": "Descarrega els últims canvis",
  "settings.update.stepInstall": "Executa <code>bun install</code>",
  "settings.update.stepRestart":
    "Reinicia Isomux perquè l'actualització s'apliqui. Desenvolupament: <code>bun run dev</code>. Servei d'usuari: <code>systemctl --user restart isomux</code>. Servei de sistema: <code>sudo systemctl restart isomux</code>.",
  "settings.update.tip":
    "Consell: prem el botó de copiar per copiar aquest avís al porta-retalls i després demana a qualsevol agent que se n'encarregui.",
  "settings.update.stepRefresh":
    "Recarrega el navegador després que es reiniciï el servidor.",
  "settings.update.runningOn": "Ets a <code>{version}</code>",
  "settings.update.unknownVersion": "una versió desconeguda",
  "settings.update.runningOwn.one":
    "Ets a <code>{version}</code> amb {count} canvi propi",
  "settings.update.runningOwn.other":
    "Ets a <code>{version}</code> amb {count} canvis propis",
  "settings.update.ownVersion.one": "{version} amb {count} canvi propi",
  "settings.update.ownVersion.other": "{version} amb {count} canvis propis",
  "settings.update.ownReplaced.one":
    "L'actualització substitueix {count} canvi teu al codi. Es queda a la branca <code>{branch}</code>.",
  "settings.update.ownReplaced.other":
    "L'actualització substitueix els teus {count} canvis al codi. Es queden a la branca <code>{branch}</code>.",
  "settings.update.ownOpenFiles.one":
    "{count} fitxer modificat no és en cap commit, així que l'actualització s'aturarà. Fes abans un commit.",
  "settings.update.ownOpenFiles.other":
    "{count} fitxers modificats no són en cap commit, així que l'actualització s'aturarà. Fes abans un commit.",
  "settings.update.ownFiles": "Els teus fitxers modificats",
  "settings.update.ownFileOpen": "sense commit",
  "settings.update.ownFilesMore": "i {count} més",
  "settings.update.ownFilesNone": "Cap fitxer modificat.",
  "settings.update.ownFilesFailed":
    "No s'han pogut carregar els teus fitxers modificats.",
  "settings.update.latestRelease":
    "Última versió: <code>{tag}</code>{published}",
  "settings.update.releaseNotes": "notes de la versió",
  "settings.update.restartWarning":
    "Actualitzar reinicia el servidor i interromp tots els agents.",
  "settings.update.busyNone": "Cap agent és a mitja tasca ara mateix.",
  "settings.update.busy.one": "{count} agent és a mitja tasca ara mateix.",
  "settings.update.busy.other": "{count} agents són a mitja tasca ara mateix.",
  "settings.update.busyUnavailable":
    "El recompte d'agents ocupats no està disponible ara mateix.",
  "settings.update.imageRender":
    "Per actualitzar, fes servir el control de desplegament manual del servei web a Render.",
  "settings.update.imageRelease":
    "Per actualitzar, desplega la imatge de la versió {tag}.",
  "settings.update.imageHomebrew":
    "Per actualitzar, executa <code>brew upgrade isomux</code> i després <code>brew services restart isomux</code>.",
  "settings.update.updateGuide": "Guia d'actualització",
  "settings.update.ownerOnly":
    "Un propietari de l'oficina la pot aplicar des d'aquest diàleg.",
  "settings.update.updateNow": "Actualitza ara",
  "settings.update.updateNowBusy": "Actualitza ara ({count} ocupats)",
  "settings.update.updating": "Actualitzant…",
  "settings.update.gotIt": "Entesos",
  "settings.update.lastUpdate": "Darrera actualització, {date}",
  "settings.update.restartDue":
    "Hi ha una actualització del sistema instal·lada. Aquesta oficina la farà servir després del proper reinici.",
  "settings.update.restartNowWarning": "Reiniciar interromp tots els agents.",
  "settings.update.restartNow": "Reinicia ara",
  "settings.update.restartNowBusy": "Reinicia ara ({count} ocupats)",
  "settings.update.restarting": "Reiniciant…",
  "settings.update.serverRestart.title": "El teu servidor necessita un reinici",
  "settings.update.serverRestart.text":
    "Ubuntu ha instal·lat actualitzacions que només tenen efecte després de reiniciar el servidor. Al compte de {host} d'aquesta oficina, obre la pàgina de l'oficina i selecciona <strong>Reinicia el meu servidor</strong>. El reinici interromp tots els agents i triga un parell de minuts.",
  "settings.update.serverRestart.open": "Obre cloud.isomux.com",

  "update.screen.title": "Actualitzant Isomux",
  "update.screen.prepare": "Preparant",
  "update.screen.install": "Instal·lant",
  "update.screen.restart": "Reiniciant",
  "update.screen.requested": "Esperant l'actualitzador.",
  "update.screen.hint": "Les actualitzacions solen trigar uns minuts.",
  "update.screen.slow": "Aquesta actualització triga més de l'habitual.",
  "update.screen.noRestart": "No cal reiniciar el servidor.",
  "update.screen.restartHosted":
    "Si no acaba, un propietari pot obrir la pàgina de l'oficina a {host} i seleccionar <strong>Reinicia el meu servidor</strong>.",
  "update.screen.restartHostedBy":
    "Aquesta actualització ha començat a les {start}. Si a les {end} no ha acabat, un propietari pot obrir la pàgina de l'oficina a {host} i seleccionar <strong>Reinicia el meu servidor</strong>.",
  "update.screen.restartSelfHosted":
    "Si no acaba, un propietari pot reiniciar el servidor on funciona l'oficina.",
  "update.screen.restartSelfHostedBy":
    "Aquesta actualització ha començat a les {start}. Si a les {end} no ha acabat, un propietari pot reiniciar el servidor on funciona l'oficina.",
  "update.screen.done": "Aquesta oficina ara executa {version}.",
  "update.screen.failed":
    "L'actualització no ha acabat. Aquesta oficina executa {version}.",
  "update.screen.nextSteps":
    "Per obtenir ajuda, copia els detalls i <issue>obre una incidència a GitHub</issue> o <discord>pregunta al Discord d'Isomux</discord>.",
  "update.screen.reload": "Recarrega",
  "update.screen.hide": "Amaga",
  "update.outcome.title": "Notes de l'actualització",

  "lazyPanel.loadFailed": "No s'ha pogut carregar.",
  "lazyPanel.reload": "Recarrega",

  "settings.usage.intro":
    "Els límits del pla de subscripció no es mostren aquí. Aquesta pàgina informa de l'ús de tokens i del cost estimat que registra Isomux.",
  "settings.usage.scoped":
    "Limitat a les sales a què tens accés. L'ús de les programacions no s'hi inclou.",
  "settings.usage.loadFailed": "No s'ha pogut carregar l'ús.",
  "settings.usage.agents": "Ús per agent",
  "settings.usage.rooms": "Ús per sala",
  "settings.usage.roomsNote":
    "Els agents eliminats compten a l'última sala on van ser.",
  "settings.usage.roomColumn": "Sala",
  "settings.usage.deleted": "eliminada",
  "settings.usage.schedules": "Ús per programació",
  "settings.usage.total": "Total",
  "settings.usage.officeTotal": "Total de l'oficina",
  "settings.usage.inSession": "Entrada (ses.)",
  "settings.usage.outSession": "Sortida (ses.)",
  "settings.usage.costSession": "$ (ses.)",
  "settings.usage.inLifetime": "Entrada (total)",
  "settings.usage.outLifetime": "Sortida (total)",
  "settings.usage.costLifetime": "$ (total)",
  "settings.usage.cacheHit": "{count} ({hit} % d'encerts)",
  "settings.usage.officeCalls": "Crides a l'oficina",
  "settings.usage.officeCallsNote":
    "Tota la vida. Crides que cada agent va fer a aquesta oficina, i una estimació de la part dels seus tokens que van fer servir. Missatges: crides que envien missatges a altres agents.",
  "settings.usage.calls": "Crides",
  "settings.usage.messages": "Missatges",
  "settings.usage.officeIn": "Oficina entrada",
  "settings.usage.officeOut": "Oficina sortida",
  "settings.usage.messagesIn": "Missatges entrada",
  "settings.usage.messagesOut": "Missatges sortida",
  "settings.usage.startedBy": "Qui va començar els torns",
  "settings.usage.startedByNote":
    "Part dels tokens de cada agent en tota la seva vida. Extern: una app, un webhook o una app de missatgeria. Oficina: una represa després d'un límit d'ús o un reinici, un traspàs, un avís.",
  "settings.usage.starter.member": "Membre",
  "settings.usage.starter.agent": "Agent",
  "settings.usage.starter.schedule": "Programació",
  "settings.usage.starter.outside": "Extern",
  "settings.usage.starter.office": "Oficina",
  "settings.usage.percent": "{value} %",

  "settings.storage.category.transcripts": "Transcripcions de converses",
  "settings.storage.category.tokenLogs": "Converses de tokens d’API",
  "settings.storage.category.terminalRecordings":
    "Enregistraments de terminals",
  "settings.storage.category.attachments": "Adjunts del xat",
  "settings.storage.category.sessionMetadata": "Metadades de sessió",
  "settings.storage.category.codexHome": "Directori de Codex",
  "settings.storage.category.providerHomes":
    "Directoris personals de proveïdors",
  "settings.storage.category.cronjobs": "Historial de programacions",
  "settings.storage.category.webhooks": "Webhooks",
  "settings.storage.category.otherState": "Tota la resta",
  "settings.storage.category.backups": "Còpies de seguretat",
  "settings.storage.category.updateSnapshots": "Instantànies d'actualització",
  "settings.storage.skip.tooRecent": "més recents que el límit d'antiguitat",
  "settings.storage.skip.keepNewest":
    "entre les més recents que es conserven per al seu agent",
  "settings.storage.skip.activeSession":
    "pertanyen a una conversa que encara és activa",
  "settings.storage.skip.forkAncestor":
    "una altra conversa s'ha bifurcat a partir d'elles",
  "settings.storage.skip.referenced":
    "encara es mostren en una conversa que pots llegir",
  "settings.storage.skip.liveRecording":
    "pertanyen a un terminal que encara és obert",
  "settings.storage.skip.queueStateUnknown":
    "esperen en una cua de missatges que no s'ha pogut llegir",
  "settings.storage.measureFailed": "No s'ha pogut mesurar l'emmagatzematge.",
  "settings.storage.previewFailed": "La sol·licitud de neteja ha fallat.",
  "settings.storage.deleteFailed": "La sol·licitud d'esborrat ha fallat.",
  "settings.storage.deleteDidNotRun":
    "L'esborrat no s'ha executat. No s'ha eliminat res.",
  "settings.storage.leaveConfirm":
    "Encara hi ha una neteja en marxa. Si surts ara perds l'únic informe del que ha esborrat. Vols sortir igualment?",
  "settings.storage.leave": "Surt",
  "settings.storage.deleteSection": "Esborra fitxers antics",
  "settings.storage.deleteWarningLead":
    "Això esborra fitxers d'aquesta màquina de manera permanent.",
  "settings.storage.deleteWarningBody": "No hi ha desfer ni paperera.",
  "settings.storage.whatToDelete": "Què esborrar",
  "settings.storage.olderThan": "Més antics que",
  "settings.storage.daysHint":
    "dies. Tot el que s'ha tocat més recentment es conserva.",
  "settings.storage.keepPerAgent": "Conserva sempre, per agent",
  "settings.storage.keepHint":
    "converses més recents de cada agent viu, per antigues que siguin. 0 no en conserva cap per aquest criteri.",
  "settings.storage.preview": "Previsualitza què s'esborraria",
  "settings.storage.measuring": "Mesurant…",
  "settings.storage.onDisk": "Què hi ha al disc",
  "settings.storage.totalSplit":
    "<strong>{total} en total</strong> - {state} d'estat de l'oficina, més {outside} fora d'ell.",
  "settings.storage.totalAllState":
    "<strong>{total} en total</strong>, tot estat de l'oficina.",
  "settings.storage.measured": "Mesurat {when}.",
  "settings.storage.totalOfficeState": "Total de l'estat de l'oficina",
  "settings.storage.outsideOfficeState": "Fora de l'estat de l'oficina",
  "settings.storage.none": "cap",
  "settings.storage.outsideNote":
    "Les còpies de seguretat i les instantànies d'actualització són fora del directori d'estat de l'oficina, així que es llisten després del seu subtotal. “cap” vol dir que aquesta ubicació no està configurada en aquesta màquina.",
  "settings.storage.backupUnavailable":
    "Estat de les còpies de seguretat no disponible.",
  "settings.storage.noBackupYet": "Encara no s'ha fet cap còpia de seguretat.",
  "settings.storage.lastBackupOk":
    "Última còpia de seguretat {when}, correcta.",
  "settings.storage.lastBackupPartial":
    "Última còpia de seguretat {when}, parcial: no ha copiat els fitxers d'agents dels membres següents: {members}.",
  "settings.storage.lastBackupPartialOpenCode":
    "Última còpia de seguretat {when}, parcial: no ha copiat les converses d'OpenCode d'alguns agents.",
  "settings.storage.lastBackupAlsoOpenCode":
    "Tampoc no ha copiat les converses d'OpenCode d'alguns agents.",
  "settings.storage.lastBackupTriesAgain":
    "La pròxima còpia ho tornarà a provar.",
  "settings.storage.lastBackupFailed":
    "Última còpia de seguretat {when} FALLIDA.",
  "settings.storage.lastBackupFailedWith":
    "Última còpia de seguretat {when} FALLIDA: {error}",
  "settings.storage.oldBackupsStay":
    "Les còpies anteriors es queden a <code>{dir}</code>.",
  "settings.storage.backupInterval": "Còpia cada",
  "settings.storage.backupHours": "hores",
  "settings.storage.backupCopies": "Còpies que es guarden",
  "settings.storage.backupFolder": "Carpeta",
  "settings.storage.backupFolderHint":
    "Deixa-la buida per fer servir la carpeta predeterminada.",
  "settings.storage.backupFolderFromEnv": "ISOMUX_BACKUP_DIR fixa la carpeta.",
  "settings.storage.backupSaveFailed":
    "No s'ha pogut desar la configuració de les còpies de seguretat.",
  "settings.storage.days": "dies",
  "settings.storage.autoSection": "Neteja automàtica",
  "settings.storage.autoHint":
    "S'executa un cop al dia sobre les converses dels agents i els seus fitxers.",
  "settings.storage.autoCompressAfter": "Comprimir converses després de",
  "settings.storage.autoDeleteAfter":
    "Eliminar converses i fitxers sense ús després de",
  "settings.storage.autoDeleteOff": "Desactivat",
  "settings.storage.autoDeleteHint":
    "No es pot desfer. Conserva les {count} converses més recents de cada agent.",
  "settings.storage.autoLastRun":
    "Darrera execució {when}: la compressió ha estalviat {saved}, les eliminacions han alliberat {freed}.",
  "settings.storage.autoRunning": "En execució.",
  "settings.storage.autoLastError": "La darrera execució s'ha aturat: {error}",
  "settings.storage.autoSaveFailed":
    "No s'ha pogut desar la configuració de la neteja.",
  "settings.storage.autoUnavailable":
    "No s'ha pogut carregar la configuració de la neteja.",
  "settings.storage.compressSection": "Comprimir converses antigues",
  "settings.storage.compressHint":
    "Les converses antigues ocupen menys espai i es llegeixen igual.",
  "settings.storage.compress": "Comprimir",
  "settings.storage.compressing": "Comprimint…",
  "settings.storage.compressNothing": "No hi ha res a comprimir.",
  "settings.storage.compressedResult.one":
    "S'ha comprimit {count} conversa, de {before} a {after}.",
  "settings.storage.compressedResult.other":
    "S'han comprimit {count} converses, de {before} a {after}.",
  "settings.storage.compressRefused.one": "{count} s'ha deixat com estava.",
  "settings.storage.compressRefused.other": "{count} s'han deixat com estaven.",
  "settings.storage.compressFailed": "La sol·licitud de compressió ha fallat.",
  "settings.storage.planCount":
    "S'esborrarien {count} {target}, alliberant {size}.",
  "settings.storage.planEmpty":
    "Res no coincideix. Cap de les {target} és prou antiga per esborrar-la.",
  "settings.storage.planPreviewNote":
    "Encara no s'ha esborrat res - això és una previsualització.",
  "settings.storage.skippedRow": "{count} conservades ({size}): {reason}",
  "settings.storage.sampleRow": "{path} - {size}, {age} d d'antiguitat",
  "settings.storage.sampleMore": "…i {count} més.",
  "settings.storage.queueUnreadable":
    "Isomux no ha pogut llegir la cua de missatges pendents, així que no pot saber quins adjunts encara s'han d'entregar amb missatges pendents. No s'esborrarà res fins que es pugui tornar a llegir.",
  "settings.storage.deleteCount":
    "Esborra {count} {target} de manera permanent",
  "settings.storage.cannotUndo": "Això no es pot desfer.",
  "settings.storage.confirmBody":
    "La previsualització ha trobat {size} de {target} per esborrar d'aquesta màquina. Una còpia de seguretat pot contenir una altra còpia, si s'ha fet després d'escriure aquests fitxers. Isomux torna a escanejar abans d'esborrar. Els fitxers que ja no coincideixen o no passen una comprovació de seguretat es conserven, així que el recompte final pot diferir d'aquesta previsualització.",
  "settings.storage.confirmPlaceholder": "Escriu DELETE per confirmar",
  "settings.storage.deleting": "Esborrant…",
  "settings.storage.deletePermanently": "Esborra de manera permanent",
  "settings.storage.aborted": "S'ha aturat abans d'esborrar res: {reason}",
  "settings.storage.deletedResult":
    "S'han esborrat {count} fitxers, alliberant {size}.",
  "settings.storage.refused":
    "{count} no s'han pogut eliminar i s'han deixat com estaven.",

  "settings.access.none": "Cap.",
  "settings.access.expired": "caducada",
  "settings.access.expiresUnderHour": "0 h",
  "settings.access.localTime": "{time} local",
  "settings.access.inviteUrl": "URL d'invitació",
  "settings.access.copyUrl": "Copia la URL",
  "settings.access.urlCopied": "Copiada!",
  "settings.access.clipboardBlocked":
    "Porta-retalls bloquejat. La URL de dalt està seleccionada - copia-la a mà.",
  "settings.access.sendUrl":
    "Envia aquesta URL a la persona convidada. És d'un sol ús: en obrir-la al seu dispositiu, hi entra. La URL es mostra un cop - copia-la ara.",
  "settings.access.signInUrl": "URL d'inici de sessió",
  "settings.access.openUrlSelf": "La URL es mostra un cop - copia-la ara.",

  "settings.invites.intro":
    "Un enllaç d'inici de sessió inicia la sessió d'un dispositiu com a membre existent. Per convidar un membre nou, crea'l primer a <i>Membres</i>.",
  "settings.invites.linkHint":
    "Envia l'enllaç en privat. Caduca en 3 dies, i un enllaç nou substitueix l'anterior del membre.",
  "settings.invites.createLink": "Crea un enllaç d'inici de sessió",
  "settings.invites.creatingLink": "Creant…",
  "settings.invites.createLinkFailed":
    "No s'ha pogut crear l'enllaç d'inici de sessió",
  "preAuth.invite.changeLater":
    "Pots canviar el teu nom i idioma més endavant a Configuració.",
  "preAuth.invite.nameTaken": "Aquest nom ja està en ús. Tria’n un altre.",
  "preAuth.invite.errorLanguage": "Tria un idioma.",
  "preAuth.invite.newMember": "Membre nou",
  "settings.invites.selectUser": "Tria algú…",
  "settings.invites.outstanding": "Enllaços d'inici de sessió sense fer servir",
  "settings.invites.columnFor": "Per a",
  "settings.invites.columnExpires": "Caduca",
  "settings.invites.expired": "Caducada",
  "settings.invites.extend": "Allarga",
  "settings.invites.bootstrap": "(inicial)",
  "settings.sidebar.mail": "Correu",
  "settings.mail.title": "Correu",
  "settings.mail.intro":
    "Isomux envia el correu d'inici de sessió amb un compte de correu que ja tens. Gmail amb una contrasenya d'aplicació és el més ràpid de configurar.",
  "settings.mail.provider": "Proveïdor",
  "settings.mail.providerOther": "Un altre",
  "settings.mail.gmailHint":
    "Fes servir una contrasenya d'aplicació, no la de Google. Cal la verificació en dos passos: {link}",
  "settings.mail.appPasswordHint":
    "Fes servir una contrasenya específica d'aplicació, no la del compte.",
  "settings.mail.host": "Servidor SMTP",
  "settings.mail.port": "Port",
  "settings.mail.security": "Seguretat",
  "settings.mail.tlsImplicit": "SSL/TLS",
  "settings.mail.tlsStarttls": "STARTTLS",
  "settings.mail.tlsNone": "Cap (només un servidor en aquesta màquina)",
  "settings.mail.user": "Adreça de correu",
  "settings.mail.userName": "Nom d'usuari",
  "settings.mail.password": "Contrasenya",
  "settings.mail.passwordKeep": "Desada. Deixa-ho buit per mantenir-la",
  "settings.mail.from": "Adreça del remitent",
  "settings.mail.modeRelay": "Relé de correu d'Isomux",
  "settings.mail.modeSmtp": "El teu compte de correu",
  "settings.mail.relayKey": "Clau del relé",
  "settings.mail.relayHint":
    "Hosted Isomux envia el correu. Copia la clau de la pàgina de la teva oficina al tauler de Hosted Isomux: {link}",
  "settings.mail.test": "Envia un correu de prova",
  "settings.mail.testSent": "Correu de prova enviat a {email}.",
  "settings.mail.testConfirm":
    "Correu enviat a {email}. Obre'n l'enllaç en aquest navegador per confirmar la teva adreça.",
  "settings.mail.turnOff": "Desactiva el correu",
  "settings.mail.stateSmtp": "El correu està activat, des de {from}.",
  "settings.mail.stateRelay":
    "El correu està activat, a través del relé de correu d'Isomux.",
  "settings.mail.stateOff": "El correu està desactivat.",
  "settings.mail.lastError": "Últim error, {when}: {message}",
  "settings.mail.loadFailed":
    "No s'ha pogut carregar la configuració del correu.",
  "settings.mail.yourEmailHint":
    "El correu de prova va al teu correu d'inici de sessió.",
  "settings.mail.openYourEmail": "Obre Tu → Inici de sessió",
  "settings.emailSignIn.title": "Inici de sessió per correu",
  "settings.emailSignIn.hint":
    "Els membres escriuen el seu correu a la pàgina d'inici de sessió i reben un codi per correu.",
  "settings.emailSignIn.enable": "Habilita l'inici de sessió per correu",
  "settings.emailSignIn.needsMail":
    "Per activar-lo, primer configura el correu (Configuració → Oficina → Correu).",
  "settings.emailSignIn.needsPublicUrl":
    "Per activar-lo, primer activa l'accés extern, amb un URL públic (Configuració → Oficina → Adreça).",
  "settings.emailSignIn.needsOwnEmail":
    "Per activar-lo, primer confirma el teu correu d'inici de sessió (Configuració → Tu → Inici de sessió).",
  "settings.emailSignIn.notLive":
    "Activat, però no envia cap correu fins que es configurin el correu i l'URL públic.",
  "settings.emailSignIn.loadFailed":
    "No s'ha pogut carregar la configuració de l'inici de sessió per correu.",
  "settings.members.newEmailHint": "(opcional)",
  "settings.members.newEmailShown": "Es desarà com a {email}",
  "settings.members.newEmailInvalid": "Escriu una sola adreça de correu.",
  "settings.companySignIn.title": "Inici de sessió d'empresa",
  "settings.companySignIn.hint":
    "Els membres inicien la sessió amb el seu compte al proveïdor de la teva empresa. L'oficina troba un membre pel seu correu d'inici de sessió confirmat, o ell mateix connecta el compte a Configuració → Tu → Inici de sessió. Els propietaris han de connectar el seu. <link>Com configurar-ho</link>",
  "settings.companySignIn.setUpHint":
    "Els membres inicien la sessió amb Okta, Microsoft Entra o un altre proveïdor.",
  "settings.companySignIn.setUp": "Configura",
  "settings.companySignIn.redirectAddress": "Adreça de redirecció",
  "settings.companySignIn.redirectHint": "Registra-la al teu proveïdor.",
  "settings.companySignIn.redirectNeedsUrl":
    "Primer activa l'accés extern, amb un URL públic (Configuració → Oficina → Adreça).",
  "settings.companySignIn.oktaAddress": "Adreça d'Okta",
  "settings.companySignIn.issuerAddress": "Adreça de l'emissor (issuer)",
  "settings.companySignIn.tenantId": "ID del directori (tenant)",
  "settings.companySignIn.googleDomain": "Domini de l'empresa",
  "settings.companySignIn.clientId": "ID de client",
  "settings.companySignIn.clientSecret": "Secret de client",
  "settings.companySignIn.secretKeep": "Desat. Deixa-ho buit per mantenir-lo",
  "settings.companySignIn.test": "Prova l'inici de sessió",
  "settings.companySignIn.saveAndTest": "Desa i prova l'inici de sessió",
  "settings.companySignIn.testHint":
    "Inicies la sessió al proveïdor i tornes aquí. Si el proveïdor mostra un error, revisa-hi l'adreça de redirecció.",
  "settings.companySignIn.enable": "Habilita l'inici de sessió d'empresa",
  "settings.companySignIn.needsProvider":
    "Per activar-lo, primer introdueix els valors del proveïdor i prova'ls.",
  "settings.companySignIn.needsTest":
    "Per activar-lo, primer prova l'inici de sessió.",
  "settings.companySignIn.needsGroups":
    "Per activar-lo, primer tria i desa qui pot iniciar sessió.",
  "settings.companySignIn.newWaits":
    "Els valors nous no s'utilitzen fins que els provis i facis clic a Utilitza els valors nous.",
  "settings.companySignIn.useNew": "Utilitza els valors nous",
  "settings.companySignIn.dropNew": "Descarta els valors nous",
  "settings.companySignIn.newClient":
    "Quan utilitzis els valors nous, tothom que tingui un compte d'empresa ha de tornar a iniciar la sessió en 24 hores.",
  "settings.companySignIn.newIssuer":
    "Aquest proveïdor és un altre. Elimina primer els membres que han marxat de l'empresa. Quan utilitzis els valors nous, els propietaris han de connectar el seu compte nou a Configuració → Tu → Inici de sessió.",
  "settings.companySignIn.notLive":
    "Activat, però ningú pot iniciar la sessió així fins que es configurin els valors del proveïdor i l'URL públic.",
  "settings.companySignIn.loadFailed":
    "No s'ha pogut carregar la configuració de l'inici de sessió d'empresa.",
  "settings.companySignIn.damaged.hint":
    "L'oficina no pot llegir els seus fitxers d'inici de sessió d'empresa i els membres no poden iniciar la sessió. Restaura {files} des d'una còpia de seguretat. No cal reiniciar l'oficina.",
  "settings.companySignIn.damaged.noBackup":
    "No tens cap còpia? Comença amb registres buits. Perds:",
  "settings.companySignIn.damaged.records":
    "Quin compte d'empresa té cada membre, també els eliminats, i qui està en pausa. Els membres que el proveïdor va rebutjar poden tornar a utilitzar l'oficina: elimina abans els que han marxat. El registre d'auditoria mostra les pauses.",
  "settings.companySignIn.damaged.settings":
    "Els valors del proveïdor, qui pot iniciar sessió i què reben els membres nous. L'inici de sessió d'empresa queda desactivat fins que el tornis a configurar.",
  "settings.companySignIn.damaged.removedReturn":
    "Un membre eliminat pot tornar a ser membre quan iniciï sessió, si el proveïdor encara el deixa entrar.",
  "settings.companySignIn.damaged.accountsStay":
    "Els comptes dels membres es mantenen, i els membres que el proveïdor va rebutjar continuen en pausa.",
  "settings.companySignIn.damaged.start": "Comença amb registres buits",
  "settings.companySignIn.passed": "Prova superada",
  "settings.companySignIn.testFailed": "La prova ha fallat",
  "settings.companySignIn.signedInAs": "Has iniciat la sessió com a {account}.",
  "settings.companySignIn.notVerified":
    "El proveïdor no confirma aquest correu, de manera que l'oficina no pot trobar els membres per correu. Ells connecten els seus comptes a Configuració → Tu → Inici de sessió.",
  "settings.companySignIn.connectedToYou":
    "Aquest compte està connectat amb tu.",
  "settings.companySignIn.connectToMe": "Connecta aquest compte amb mi",
  "settings.companySignIn.valuesChanged":
    "Els valors han canviat després d'aquesta prova.",
  "settings.companySignIn.reason.unreachable":
    "El proveïdor no respon. Revisa l'adreça.",
  "settings.companySignIn.reason.badIssuer":
    "L'adreça o l'ID del proveïdor no és correcte.",
  "settings.companySignIn.reason.badClient":
    "L'ID de client o el secret de client és incorrecte, o el secret ha caducat.",
  "settings.companySignIn.reason.notAssigned":
    "El proveïdor ha rebutjat el teu compte. Dona-hi accés a l'aplicació.",
  "settings.companySignIn.reason.noRefreshToken":
    "El proveïdor no ha enviat cap refresh token, que l'oficina necessita. A Okta, activa el tipus de concessió Refresh Token de l'aplicació.",
  "settings.companySignIn.reason.refreshFailed":
    "L'inici de sessió ha funcionat, però el proveïdor s'ha negat a renovar-lo.",
  "settings.companySignIn.reason.groupsDiffer":
    "El proveïdor ha enviat altres grups quan l'oficina ha renovat l'inici de sessió. Configura'l perquè enviï els grups a cada token.",
  "settings.companySignIn.reason.tooManyGroups":
    "El teu compte és a més grups dels que envia Microsoft Entra. Configura l'aplicació perquè enviï només els grups que té assignats.",
  "settings.companySignIn.reason.wrongDomain":
    "Aquest compte no pertany al domini de l'empresa.",
  "settings.companySignIn.reason.badToken":
    "La resposta del proveïdor no ha passat una comprovació de seguretat.",
  "settings.companySignIn.reason.providerError":
    "El proveïdor ha respost amb un error.",
  "settings.companySignIn.offAsk":
    "Si ho desactives, una persona que el teu proveïdor tregui després conserva l'accés. Els membres que el proveïdor ha rebutjat continuen en pausa.",
  "settings.companySignIn.offHold.one":
    "{count} membre està en pausa només perquè l'oficina no l'ha pogut comprovar. Podrà tornar a entrar.",
  "settings.companySignIn.offHold.other":
    "{count} membres estan en pausa només perquè l'oficina no els ha pogut comprovar. Podran tornar a entrar.",
  "settings.companySignIn.offConfirm": "Desactiva",
  "settings.companySignIn.onHold.one":
    "Quan ho activis, {count} membre queda en pausa fins que l'oficina el comprova, en un minut aproximadament.",
  "settings.companySignIn.onHold.other":
    "Quan ho activis, {count} membres queden en pausa fins que l'oficina els comprova, en un minut aproximadament.",
  "settings.companySignIn.onHoldSignIn.one":
    "{count} membre ha de tornar a iniciar la sessió quan ho activis.",
  "settings.companySignIn.onHoldSignIn.other":
    "{count} membres han de tornar a iniciar la sessió quan ho activis.",
  "settings.companySignIn.onHoldYou": "Això t'inclou a tu.",
  "settings.companySignIn.failing.members.one":
    "Des de {since}, l'oficina no pot comprovar {count} membre.",
  "settings.companySignIn.failing.members.other":
    "Des de {since}, l'oficina no pot comprovar {count} membres.",
  "settings.companySignIn.failing.until.one":
    "Si això continua, quedarà en pausa el {time}.",
  "settings.companySignIn.failing.until.other":
    "Si això continua, el primer quedarà en pausa el {time}.",
  "settings.companySignIn.failing.tooManyGroups":
    "Són en més grups dels que Microsoft Entra envia. Configura l'aplicació perquè enviï només els grups que té assignats.",
  "settings.companySignIn.failing.wrongDomain":
    "El seu compte no és al domini de l'empresa.",
  "settings.companySignIn.failing.otherAccount":
    "El proveïdor ha respost amb un compte diferent del que van connectar.",
  "settings.companySignIn.failing.noProvider":
    "Falta el secret de client o l'URL públic.",
  "settings.companySignIn.failing.earlierClient":
    "Van iniciar la sessió per última vegada abans que canviessis els valors del proveïdor. Han de tornar a iniciar la sessió.",
  "settings.companySignIn.needsAccessFirst":
    "Desa primer qui pot iniciar sessió: la prova surt d'aquesta pàgina.",
  "settings.companySignIn.newNeedsGroups":
    "Per utilitzar els valors nous, primer tria i desa qui pot iniciar sessió.",
  "settings.companySignIn.more": "Més",
  "settings.companySignIn.secretEndsOn":
    "El secret de client caduca el (opcional)",
  "settings.companySignIn.secretEndsHint":
    "L'oficina avisa els propietaris 30 dies i 7 dies abans.",
  "settings.companySignIn.secretEndsSoon":
    "El secret de client caduca el {day}. Crea'n un de nou al teu proveïdor i introdueix-lo aquí.",
  "settings.companySignIn.secretEndsOver":
    "El secret de client va caducar el {day}. Crea'n un de nou al teu proveïdor i introdueix-lo aquí.",
  "settings.companySignIn.groupsClaim": "Claim de grups",
  "settings.companySignIn.groupsClaimHint":
    "El nom amb què el proveïdor envia els grups.",
  "settings.companySignIn.testGroups":
    "Grups d'aquest compte. Fes clic en un per deixar-lo entrar:",
  "settings.companySignIn.testNoGroups":
    "El proveïdor no ha enviat cap grup a {claim}.",
  "settings.companySignIn.testTooMany":
    "Aquest compte és a més grups dels que envia Microsoft Entra, i l'oficina no els veu. Per utilitzar grups, configura l'aplicació perquè enviï només els grups que té assignats.",
  "settings.companySignIn.entry.in":
    "Amb la configuració desada, aquest compte pot iniciar sessió.",
  "settings.companySignIn.entry.owner":
    "Amb la configuració desada, aquest compte entra com a propietari.",
  "settings.companySignIn.entry.member":
    "Amb la configuració desada, aquest compte entra com a membre.",
  "settings.companySignIn.entry.no":
    "Amb la configuració desada, aquest compte no pot iniciar sessió: no és a cap dels grups.",
  "settings.companySignIn.entry.tooMany":
    "Amb la configuració desada, aquest compte no pot iniciar sessió: l'oficina no en veu els grups.",
  "settings.companySignIn.access.title": "Qui pot iniciar sessió",
  "settings.companySignIn.access.everyone":
    "Tothom a qui el proveïdor deixa entrar",
  "settings.companySignIn.access.groups": "Només les persones d'aquests grups",
  "settings.companySignIn.access.groupNew": "Nom del grup",
  "settings.companySignIn.access.groupNewEntra": "ID d'objecte del grup",
  "settings.companySignIn.access.groupAdd": "Afegeix",
  "settings.companySignIn.access.groupRemove": "Treu {group}",
  "settings.companySignIn.access.assignment":
    'A Entra, posa "Assignació necessària" a Sí per a aquesta aplicació. Sense això, pot iniciar sessió tot el teu inquilí, també els convidats.',
  "settings.companySignIn.access.noGoogleGroups":
    "Isomux encara no pot llegir els grups de Google.",
  "settings.companySignIn.access.owners": "Grup de propietaris (opcional)",
  "settings.companySignIn.access.ownersNote":
    "Qui gestiona aquest grup decideix qui és propietari de l'oficina. Els propietaris amb compte d'empresa que no hi són passen a ser membres.",
  "settings.companySignIn.access.ownersToo":
    "Qui hi és també ha de ser en un dels grups de dalt.",
  "settings.companySignIn.access.keptOwner":
    "{member} no és al grup de propietaris, però continua sent propietari: cap altre propietari pot entrar. Afegeix la persona adequada al grup al teu proveïdor.",
  "settings.companySignIn.access.auto":
    "Les persones noves passen a ser membres quan inicien sessió per primera vegada",
  "settings.companySignIn.access.autoOff":
    "Les persones noves apareixen en aquesta pàgina fins que un propietari les deixi entrar.",
  "settings.companySignIn.access.enterpriseHint":
    "L'ús comercial en una empresa de més de 10 persones requereix un <link>contracte Enterprise</link>.",
  "settings.companySignIn.access.newMembers": "Els membres nous reben",
  "settings.companySignIn.access.noRooms":
    "Sense sales, un membre nou veu una oficina buida.",
  "settings.companySignIn.access.officeWide":
    "El que reben els membres nous canvia tan bon punt deses. Els grups esperen els valors nous.",
  "settings.companySignIn.access.changed":
    "Aquesta configuració ha canviat des que l'has oberta. Aquesta pàgina mostra ara la nova.",
  "settings.companySignIn.access.changes.title": "En 15 minuts com a màxim:",
  "settings.companySignIn.access.changes.refused.one":
    "{count} membre perd l'accés a l'oficina.",
  "settings.companySignIn.access.changes.refused.other":
    "{count} membres perden l'accés a l'oficina.",
  "settings.companySignIn.access.changes.owners.one":
    "{count} propietari passa a ser membre.",
  "settings.companySignIn.access.changes.owners.other":
    "{count} propietaris passen a ser membres.",
  "settings.companySignIn.access.changes.newOwners.one":
    "{count} membre passa a ser propietari.",
  "settings.companySignIn.access.changes.newOwners.other":
    "{count} membres passen a ser propietaris.",
  "settings.companySignIn.access.changes.unknown.one":
    "{count} membre pot perdre l'accés o el seu rol de propietari: l'oficina encara no en coneix els grups.",
  "settings.companySignIn.access.changes.unknown.other":
    "{count} membres poden perdre l'accés o el seu rol de propietari: l'oficina encara no en coneix els grups.",
  "settings.companySignIn.access.changes.you.out": "Tu també perds l'accés.",
  "settings.companySignIn.access.changes.you.member":
    "Tu també passes a ser membre.",
  "settings.companySignIn.access.changes.you.unknown":
    "Tu n'ets un. Prova l'inici de sessió abans de fer aquest canvi.",
  "settings.companySignIn.access.changes.confirm": "Continua",
  "settings.companySignIn.offOnly":
    "«Només comptes d'empresa» també es desactiva.",
  "settings.companySignIn.only.enable": "Només comptes d'empresa",
  "settings.companySignIn.only.hint":
    "Els enllaços d'inici de sessió i els codis per correu deixen de funcionar, excepte per als membres que inicien la sessió sense compte d'empresa.",
  "settings.companySignIn.only.without": "Encara sense compte d'empresa",
  "settings.companySignIn.only.withoutOff":
    "Per activar-ho, cadascun ha de connectar un compte d'empresa, o bé els permets iniciar la sessió sense.",
  "settings.companySignIn.only.withoutOn":
    "Només poden iniciar la sessió amb un compte d'empresa, tret que els permetis fer-ho sense.",
  "settings.companySignIn.only.ownerOut":
    "Un propietari ha de tenir la sessió iniciada per connectar-ne un. Si no la té, permet-li entrar sense.",
  "settings.companySignIn.only.marked":
    "Inicien la sessió sense compte d'empresa",
  "settings.companySignIn.only.advice":
    "Permet que un propietari entri sense compte d'empresa, perquè algú pugui iniciar la sessió quan el teu proveïdor no respongui.",
  "settings.companySignIn.paused.title": "Membres en pausa",
  "settings.companySignIn.paused.provider": "El proveïdor no el deixa entrar.",
  "settings.companySignIn.paused.groups": "No és a cap dels grups permesos.",
  "settings.companySignIn.paused.notChecked":
    "L'oficina no l'ha pogut comprovar durant 24 hores.",
  "settings.companySignIn.paused.signInAgain":
    "Ha de tornar a iniciar la sessió.",
  "settings.companySignIn.paused.since": "En pausa des de {time}.",
  "settings.companySignIn.paused.off": "Desactivat: {things}.",
  "settings.companySignIn.paused.waits": "En espera: {things}.",
  "settings.companySignIn.paused.schedules.one": "{count} programació",
  "settings.companySignIn.paused.schedules.other": "{count} programacions",
  "settings.companySignIn.paused.webhooks.one": "{count} webhook",
  "settings.companySignIn.paused.webhooks.other": "{count} webhooks",
  "settings.companySignIn.paused.messages.one": "{count} missatge programat",
  "settings.companySignIn.paused.messages.other":
    "{count} missatges programats",
  "settings.companySignIn.waiting.title": "Esperen un propietari",
  "settings.companySignIn.waiting.noName": "Sense nom",
  "settings.companySignIn.waiting.new":
    "Persona nova: cap membre no té aquest nom o correu.",
  "settings.companySignIn.waiting.sameName": "{member} té el mateix nom.",
  "settings.companySignIn.waiting.sameEmail": "{member} té aquest correu.",
  "settings.companySignIn.waiting.removed":
    "Un propietari va eliminar {member}, que tenia aquest compte.",
  "settings.companySignIn.waiting.removedLongAgo":
    "Un propietari va eliminar el membre que tenia aquest compte.",
  "settings.companySignIn.waiting.removedAlike":
    "Un propietari va eliminar el membre que tenia aquest compte. {member} té el mateix nom o correu.",
  "settings.companySignIn.waiting.tried": "Va intentar iniciar sessió: {time}.",
  "settings.companySignIn.waiting.groups": "Grups: {groups}",
  "settings.companySignIn.waiting.tooManyGroups":
    "És en massa grups per mostrar-los.",
  "settings.companySignIn.waiting.connect": "Connecta amb {member}",
  "settings.companySignIn.waiting.connectNote":
    "Fins que {member} iniciï sessió amb aquest compte, {member} estarà en pausa, igual que les seves programacions i tokens d'API.",
  "settings.companySignIn.waiting.restore": "Restaura {member}",
  "settings.companySignIn.waiting.create": "Crea com a membre nou",
  "settings.companySignIn.waiting.name": "Nom del membre nou",
  "settings.companySignIn.waiting.createConfirm": "Crea",
  "settings.companySignIn.waiting.dismiss": "Descarta",
  "settings.companySignIn.waiting.more":
    "Més persones han intentat iniciar sessió de les que caben en aquesta llista.",
  "settings.companyAccount.title": "Compte d'empresa",
  "settings.companyAccount.hint":
    "Inicia la sessió en aquesta oficina amb el teu compte d'empresa.",
  "settings.companyAccount.none": "Sense connectar",
  "settings.companyAccount.connect": "Connecta el compte d'empresa",
  "settings.companyAccount.connected": "Connectat: {account}",
  "settings.companyAccount.earlier":
    "Connectat: {account}, d'un proveïdor anterior",
  "settings.companyAccount.noAddress": "sense nom ni correu",
  "settings.companyAccount.askOwner": "Un propietari el pot desconnectar.",
  "settings.companyAccount.disconnect": "Desconnecta",
  "settings.companyAccount.question": "Vols connectar {account} amb {member}?",
  "settings.companyAccount.onlyWayIn":
    "Mentre l'inici de sessió d'empresa estigui activat, només inicies la sessió en aquesta oficina amb aquest compte. Els teus enllaços d'inici de sessió sense fer servir deixen de funcionar.",
  "settings.companyAccount.losesOwner":
    "Si el connectes, passes a ser membre en 15 minuts com a màxim: no ets al grup de propietaris.",
  "settings.companyAccount.confirm": "Connecta",
  "settings.companyAccount.marked": "Inicia la sessió sense compte d'empresa",
  "settings.companyAccount.markedYou":
    "Inicies la sessió sense compte d'empresa.",
  "settings.companyAccount.allow": "Permet sense compte d'empresa",
  "settings.companyAccount.allowRefused":
    "{name} està en pausa: el proveïdor o els grups no el deixen entrar. Si li ho permets, podrà tornar a entrar immediatament.",
  "settings.companyAccount.allowConnected":
    "{account} es desconnecta, i el teu proveïdor ja no decideix si {name} pot entrar. Inicia la sessió amb enllaços i codis per correu.",
  "settings.companyAccount.allowConnectedYou":
    "{account} es desconnecta, i el teu proveïdor ja no decideix si pots entrar. Inicies la sessió amb enllaços i codis per correu.",
  "settings.companyAccount.stop": "Deixa de permetre-ho",
  "settings.companyAccount.stopRefused":
    "{name} estava en pausa abans. Torna a quedar en pausa i se li tanca la sessió immediatament.",
  "settings.companyAccount.stopRefusedYou":
    "Estaves en pausa abans. Tornes a quedar en pausa i se't tanca la sessió immediatament.",
  "settings.companyAccount.stopOnly":
    "{name} només podrà iniciar la sessió amb un compte d'empresa. Els seus dispositius mantenen la sessió fins que els revoquis a Manteniment → Sessions.",
  "settings.companyAccount.stopOnlyYou":
    "Només podràs iniciar la sessió amb un compte d'empresa. Connecta'l abans de tancar la sessió.",
  "settings.companyAccount.way.paused":
    "{name} està en pausa i no pot iniciar la sessió.",
  "settings.companyAccount.way.owner":
    "{name} encara no pot iniciar la sessió: un propietari ha de tenir la sessió iniciada per connectar un compte d'empresa. Primer permet-li entrar sense.",
  "settings.companyAccount.way.email":
    "{name} inicia la sessió amb el compte d'empresa que té l'adreça {email}.",
  "settings.companyAccount.way.noEmail":
    "{name} inicia la sessió amb el seu compte d'empresa. Primer afegeix el seu correu d'inici de sessió, perquè l'oficina el trobi.",
  "settings.companyAccount.loadFailed":
    "No s'ha pogut carregar el compte d'empresa.",
  "settings.devices.companyHint":
    "Inicies la sessió amb el teu compte d'empresa. Obre {address} al dispositiu nou. Si encara no has connectat el compte, fes-ho primer a Tu → Inici de sessió.",
  "settings.invites.companyAccountOnly":
    "{name} només inicia la sessió amb el seu compte d'empresa.",
  "settings.memberEmail.title": "Correu d'inici de sessió",
  "settings.memberEmail.placeholder": "nom@example.com",
  "settings.memberEmail.hint":
    "Isomux envia els enllaços d'inici de sessió a aquesta adreça.",
  "settings.memberEmail.sent": "Confirmació enviada a {email}.",
  "settings.memberEmail.willSend":
    "En desar s'envia un enllaç de confirmació a {email}.",
  "settings.memberEmail.saved": "Desat",
  "settings.memberEmail.removed": "Eliminat",
  "settings.memberEmail.none": "Sense correu",
  "settings.memberEmail.confirmed": "Confirmat",
  "settings.memberEmail.unconfirmed": "No confirmat",
  "settings.memberEmail.sendAgain": "Torna a enviar la confirmació",
  "settings.memberEmail.loadFailed": "No s'ha pogut carregar el correu.",
  "settings.invites.columnKind": "Tipus",
  "settings.linkKind.owner": "Enllaç d'inici de sessió",
  "settings.linkKind.self": "Enllaç de dispositiu",
  "settings.linkKind.email": "Codi per correu",
  "settings.linkKind.confirm": "Confirmació del correu",

  "settings.sessions.intro":
    "Dispositius que han entrat en aquesta oficina, de tothom. Revocar una sessió en treu aquell dispositiu. Un propietari dona a qui és nou un enllaç d'inici de sessió a Oficina → Inici de sessió; cada membre afegeix els seus dispositius amb <i>Dispositiu nou</i>.",
  "settings.sessions.columnLastSeen": "Vist per última vegada",
  "settings.sessions.columnCreated": "Creada",
  "settings.sessions.columnSource": "Entrada amb",
  "settings.sessionSource.invite": "Enllaç d'inici de sessió",
  "settings.sessionSource.device": "Enllaç de dispositiu",
  "settings.sessionSource.email": "Codi per correu",
  "settings.sessionSource.admin": "Ordre al servidor",
  "settings.sessionSource.claim": "Configuració de l'oficina",
  "settings.sessionSource.company": "Compte d'empresa",
  "mail.confirm.subject":
    "Confirma el teu correu d'inici de sessió per a {office}",
  "mail.confirm.body":
    "{office} farà servir {address} per iniciar la sessió de {member}.\n\nObre aquest enllaç per confirmar-ho i iniciar la sessió. Funciona una vegada, durant 3 dies:\n{link}\n\nSi no esperaves aquest correu, ignora'l.",
  "mail.notice.subject":
    "El teu correu d'inici de sessió per a {office} ha canviat",
  "mail.notice.body":
    "{office} ja no fa servir aquesta adreça per iniciar la sessió de {member}.\n\nSi no t'ho esperaves, avisa un propietari de {office}.",
  "mail.test.subject": "Correu de prova de {office}",
  "mail.test.body": "{office} pot enviar correus.",
  "mail.signIn.subject": "{code} és el teu codi per a {office}",
  "mail.signIn.body":
    "{code}\n\nEscriu aquest codi on l'has demanat per iniciar la sessió a {office} com a {member}. No el donis a ningú.\n\nEl codi funciona una vegada, durant 15 minuts. Si no ho has demanat, ignora aquest correu.",
  "mail.invite.subject": "Inicia la sessió a {office}",
  "mail.invite.body":
    "T'han afegit a {office} com a {member}. Per iniciar la sessió, obre {link} i escriu {address}. Després escriu el codi que t'hi enviarem.\n\nSi no esperaves aquest correu, ignora'l.",
  "settings.sessions.currentSession": "Sessió actual",
  "settings.sessions.currentSessionHint":
    "Fes servir Tanca la sessió al final de la barra lateral per acabar la teva sessió actual.",
  "settings.sessions.expiryInactivity": "Caduca per inactivitat",
  "settings.sessions.expiryLatest": "Caduca com a molt tard",

  "settings.externalAccess.managed":
    "Hosted Isomux gestiona l'adreça d'aquesta oficina; no es pot canviar.",
  "settings.externalAccess.intro":
    "Controla si es pot arribar a aquesta oficina des de fora d'aquesta màquina.",
  "settings.externalAccess.title": "Accés extern",
  "settings.externalAccess.loopback":
    "Ara mateix només per loopback. S'arriba a l'oficina des d'aquesta màquina, o des d'altres a través d'un túnel SSH.",
  "settings.externalAccess.external":
    "Ara mateix accepta connexions externes. S'arriba a l'oficina des de qualsevol lloc on resolgui la URL pública.",
  "settings.externalAccess.enable": "Activa l'accés extern",
  "settings.externalAccess.publicUrl": "URL pública",
  "settings.externalAccess.urlHint":
    "Patró: {pattern} (l'adreça que obriràs des del portàtil o el mòbil). Desar no canvia per si sol la interfície on escolta el servidor - reinicia Isomux per aplicar-ho.",
  "settings.externalAccess.updateFailed":
    "No s'ha pogut actualitzar la configuració",
  "settings.externalAccess.restartNote":
    "Desat. Reinicia Isomux perquè la nova interfície d'escolta tingui efecte. Servei d'usuari: <code>systemctl --user restart isomux</code>. Servei del sistema: <code>sudo systemctl restart isomux</code>.",
  "settings.externalAccess.signInAfterRestart":
    "Després del reinici, obre aquesta URL al dispositiu que vulguis fer servir des de l'adreça pública. (Caduca 1 hora després d'emetre-la.)",

  "settings.apiTokens.intro":
    "Fes anar la teva oficina des de scripts i automatitzacions, i llegeix el que responen els teus agents. Per defecte, un token té les teves mateixes capacitats, tret de canviar qui pot entrar a l'oficina. Mira la <link>guia de l'API per a desenvolupament</link> per a tot el que pot fer un token.",
  "settings.apiTokens.howToUse": "Com es fa servir",
  "settings.apiTokens.namePlaceholder": "Script del portàtil",
  "settings.apiTokens.expiresAfter": "Caduca al cap de",
  "settings.apiTokens.unlimited": "Sense límit",
  "settings.apiTokens.creating": "Creant…",
  "settings.apiTokens.create": "Crea el token",
  "settings.apiTokens.newToken": "Nou token",
  "settings.apiTokens.copyNow": "Copia aquest token ara",
  "settings.apiTokens.shownOnce": "No es tornarà a mostrar.",
  "settings.apiTokens.clipboardBlocked":
    "Porta-retalls bloquejat. El token de dalt està seleccionat: copia'l a mà.",
  "settings.apiTokens.empty": "No hi ha tokens d'API.",
  "settings.apiTokens.idLine": "ID: {id}",
  "settings.apiTokens.neverExpires": "no caduca mai",
  "settings.apiTokens.expiresOn": "caduca el {date}",
  "settings.apiTokens.expired": "Caducat",
  "settings.apiTokens.expiredOn": "va caducar el {date}",
  "settings.apiTokens.lastRequest": "Última petició autenticada: {when}",
  "settings.apiTokens.about": "cap al {date}",
  "settings.apiTokens.never": "mai",
  "settings.apiTokens.loadFailed": "No s'han pogut carregar els tokens d'API",
  "settings.apiTokens.createFailed": "No s'ha pogut crear el token d'API",
  "settings.apiTokens.revokeFailed": "No s'ha pogut revocar el token d'API",
  "settings.apiTokens.access": "Paquet de permisos",
  "settings.apiTokens.access.full": "Accés complet",
  "settings.apiTokens.access.readOnly": "Només lectura",
  "settings.apiTokens.access.talkToAgents": "Parlar amb agents",
  "settings.apiTokens.access.repliesOnly": "Només respostes",
  "settings.apiTokens.repliesOnlyHint":
    "Només envia als agents que li han escrit primer",
  "settings.apiTokens.sendReach.chat":
    "Només envia a agents amb accés Xat i als agents que li han escrit primer",
  "settings.apiTokens.sendReach.office":
    "Només envia a agents amb accés Xat o Oficina i als agents que li han escrit primer",
  "settings.apiTokens.sendReach.officeInRooms":
    "Només envia a agents amb accés Xat, a agents amb accés Oficina el responsable dels quals no pot accedir a cap sala fora de les d'aquest token i als agents que li han escrit primer",
  "settings.apiTokens.access.custom": "Personalitzat",
  "settings.memberPack.workWithAgents": "Treballar amb agents",
  "settings.memberPack.hint":
    "Un paquet només és un límit ferm per a un membre que mai no ha tingut un agent a Estàndard o Privilegiat.",
  "settings.memberAccess.title": "Accés",
  "settings.memberAccess.owner": "Propietari",
  "settings.memberAccess.legendLine": "<strong>{level}.</strong> {text}",
  "settings.memberAccess.legend.readOnly":
    "Llegeix totes les àrees excepte els fitxers i l'entorn.",
  "settings.memberAccess.legend.workWithAgents":
    "A més parla amb agents, els gestiona i escriu tasques.",
  "settings.memberAccess.legend.full":
    "Totes les àrees, sense límit per als seus agents. Els agents a Estàndard executen ordres de shell al servidor.",
  "settings.memberAccess.legend.owner":
    "Accés complet a totes les sales, a més de gestionar membres, enllaços d'inici de sessió, sessions i configuració de l'oficina.",
  "settings.memberAccess.legend.custom":
    "Àrees i nivell d'agent triats un a un.",
  "settings.memberAccess.legend.customFrom":
    "Ha començat des de {level}. Tria un nivell per tornar-hi.",
  "settings.memberAccess.byGroup":
    "El grup de propietaris de l'inici de sessió d'empresa decideix qui és propietari. Canvia el grup al teu proveïdor.",
  "settings.memberAccess.demote":
    "En desar passa a ser membre, no propietari de l'oficina.",
  "settings.memberAccess.ceiling": "Els seus agents: fins a {level}",
  "settings.memberAccess.ceilingAny": "Els seus agents: qualsevol nivell",
  "settings.memberAccess.ceilingName": "Nivell més alt dels seus agents",
  "settings.memberAccess.ceilingHint":
    "El nivell de cada agent es tria a la seva configuració, fins a aquest límit.",
  "settings.memberAccess.areas": "Què pot fer aquest membre",
  "settings.apiTokens.level.none": "Cap",
  "settings.apiTokens.level.read": "Lectura",
  "settings.apiTokens.level.write": "Lectura i escriptura",
  "settings.apiTokens.equalsFullAccess": "equival a accés complet",
  "settings.apiTokens.accessLine": "Paquet de permisos: {access}",
  "settings.apiTokens.customAccess": "Personalitzat ({areas})",
  "settings.apiTokens.areaLevel": "{area}: {level}",
  "settings.apiTokens.noAreas": "cap àrea",
  "settings.apiTokens.allAreas": "totes les àrees",
  "settings.apiTokens.repliesOnlyItem": "només respostes",
  "settings.apiTokens.rooms": "Sales",
  "settings.apiTokens.rooms.all": "Totes les sales",
  "settings.apiTokens.rooms.some": "Algunes sales",
  "settings.apiTokens.roomsLine": "Sales: {rooms}",
  "settings.apiTokens.noRooms": "Cap",
  "settings.apiTokens.allRooms": "Totes",
  "settings.apiTokens.otherRooms.one": "{count} sala més",
  "settings.apiTokens.otherRooms.other": "{count} sales més",
  "settings.apiTokens.area.office": "Configuració de l'oficina i membres",
  "settings.apiTokens.area.rooms": "Sales i plantes",
  "settings.apiTokens.area.agents": "Agents i missatges",
  "settings.apiTokens.area.agentManagement": "Gestió d'agents",
  "settings.apiTokens.area.logs": "Xats, registres, terminals i adjunts",
  "settings.apiTokens.area.files": "Fitxers i editor",
  "settings.apiTokens.area.tasks": "Tasques",
  "settings.apiTokens.area.asks": "Peticions",
  "settings.apiTokens.area.membersChat": "Xats de sala",
  "settings.apiTokens.area.directMessages": "Xats 1:1",
  "settings.apiTokens.area.memory": "Memòria",
  "settings.apiTokens.area.skills": "Habilitats",
  "settings.apiTokens.area.schedules": "Programacions",
  "settings.apiTokens.area.apps": "Apps",
  "settings.apiTokens.area.webhooks": "Webhooks",
  "settings.apiTokens.area.pager": "Avisos i notificacions",
  "settings.apiTokens.area.environment": "Entorn i secrets",
  "settings.apiTokens.area.voice": "Veu",

  "settings.connections.refresh": "Actualitza",
  "settings.connections.refreshing": "Actualitzant…",
  "settings.connections.checkFailed":
    "No s'han pogut comprovar els comptes de proveïdor.",
  "settings.secrets.loadFailed": "No s'han pogut carregar els secrets.",
  "settings.secrets.saveFailed": "No s'ha pogut desar el secret.",
  "settings.secrets.formAuthorization": "Capçalera Authorization",
  "settings.secrets.formHeaderNamed": "Capçalera {header}",
  "settings.secrets.formQueryNamed": "Paràmetre {param} de l'adreça web",
  "settings.secrets.error.exchange":
    "Revisa els camps de l'intercanvi de testimoni.",
  "settings.secrets.error.exchangeHost":
    "Afegeix l'amfitrió de l'adreça del testimoni a les adreces.",
  "settings.connections.list.mcpSecretExchange":
    "Exclòs: el seu secret fa servir un intercanvi de testimoni",
  "integrations.secrets.exchange": "Intercanvi de testimoni",
  "integrations.secrets.exchangeHint":
    "Per a serveis que canvien un id i un secret d'aplicació per un testimoni de curta durada, com Feishu.",
  "integrations.secrets.exchangeUrl": "Adreça del testimoni",
  "integrations.secrets.exchangeId": "Id de l'aplicació o del client",
  "integrations.secrets.exchangeSecret": "Secret de l'aplicació o del client",
  "integrations.secrets.exchangeBody": "Com s'envien l'id i el secret",
  "integrations.secrets.exchangeBasic": "OAuth, a la capçalera Authorization",
  "integrations.secrets.exchangeForm": "OAuth, al cos del formulari",
  "integrations.secrets.exchangeJson": "Com a JSON",
  "integrations.secrets.exchangeIdField": "Camp de l'id",
  "integrations.secrets.exchangeSecretField": "Camp del secret",
  "integrations.secrets.exchangeParams":
    "Camps addicionals, un nom=valor per línia",
  "integrations.secrets.exchangeReply":
    "Camps del testimoni i de la durada a la resposta",
  "integrations.secrets.exchangeTokenField": "Camp del testimoni",
  "integrations.secrets.exchangeExpiryField": "Camp de la durada, en segons",
  "integrations.secrets.queryParam": "En un paràmetre de l'adreça web",
  "integrations.secrets.queryParamName": "Nom del paràmetre",
  "integrations.secrets.queryParamPlaceholder":
    "Nom del paràmetre, com access_token",
  "integrations.secrets.viaExchange": "intercanvi de testimoni via {host}",
  "cards.secretRequest.exchange": "Isomux el canvia per un testimoni a {host}.",
  "settings.secrets.rotate": "Substituir el valor",
  "settings.secrets.saveValue": "Desar el valor",
  "settings.secrets.reissue": "Nou substitut",
  "settings.secrets.reissueConfirm":
    "El substitut actual de {name} deixa de funcionar ara. Els agents reben el nou en el proper inici.",
  "settings.secrets.preset": "Servei",
  "settings.secrets.presetCustom": "Un altre",
  "settings.secrets.name": "Nom",
  "settings.secrets.value": "Valor",
  "settings.secrets.valuePlaceholder": "Enganxa el valor",
  "settings.secrets.hosts": "Hosts que el poden rebre, un per línia",
  "settings.connections.note": "Nota per als agents",
  "settings.connections.notePlaceholder":
    "Per a què l'han de fer servir els agents",
  "settings.connections.error.note":
    "La nota ha de tenir com a màxim 1000 caràcters de text pla.",
  "settings.secrets.vouch":
    "Indica només hosts de confiança: en desar, garanteixes que mai no retornen la credencial.",
  "settings.secrets.headerName": "Nom de la capçalera",
  "settings.secrets.error.name":
    "Fes servir lletres, dígits i guions baixos al nom, i no comencis amb un dígit.",
  "settings.secrets.error.reservedName":
    "L'oficina defineix aquest nom per si mateixa. Tria un altre nom.",
  "settings.secrets.error.value":
    "El valor ha de tenir entre 8 caràcters i 16 KiB d'ASCII imprimible, sense espais al principi ni al final.",
  "settings.secrets.error.hosts":
    "Indica d'1 a 20 noms de host com api.github.com, sense https://, port ni camí.",
  "settings.secrets.error.header": "Escriu un nom de capçalera com x-api-key.",
  "settings.secrets.error.neverListed":
    "{host} mai no rep un secret: els hosts de models i de registres de paquets són a la llista d'exclusió.",
  "settings.secrets.error.exists": "Ja existeix un secret amb aquest nom.",
  "settings.secrets.error.apps":
    "Una app ja no existeix o és d'un altre membre.",
  "settings.secrets.error.appClash":
    "Una d'aquestes apps ja llegeix un secret amb aquest nom.",
  "settings.secrets.error.memberOnly":
    "Només el membre pot afegir adreces o apps, o canviar la capçalera o l'intercanvi de testimoni. Pots treure adreces i apps.",
  "settings.mcpServers.loadFailed":
    "No s'han pogut carregar els servidors MCP.",
  "settings.mcpServers.saveFailed": "No s'ha pogut desar el servidor MCP.",
  "settings.mcpServers.add": "Afegeix un servidor MCP",
  "settings.mcpServers.name": "Nom",
  "settings.mcpServers.clientId": "ID de client (opcional)",
  "settings.mcpServers.clientSecret": "Secret de client (opcional)",
  "settings.mcpServers.signIn": "Inicia la sessió",
  "settings.mcpServers.signInAgain": "Torna a iniciar la sessió",
  "settings.mcpServers.signInDone": "Sessió iniciada al servidor MCP.",
  "settings.mcpServers.signInFailed":
    "No s'ha pogut iniciar la sessió. Torna-ho a provar.",
  "settings.mcpServers.signInError.clientNeeded":
    "Aquest servidor no registra clients. Introdueix un ID de client.",
  "settings.mcpServers.signInError.registrationRefused":
    "Aquest servidor ha rebutjat registrar un client. Introdueix un ID de client.",
  "settings.mcpServers.signInError.redirectRefused":
    "El servidor d'autorització ha rebutjat l'adreça d'aquesta oficina. Alguns servidors només accepten adreces https o localhost.",
  "settings.mcpServers.signInError.metadata":
    "Les dades d'inici de sessió del servidor falten o no coincideixen amb el servidor.",
  "settings.mcpServers.signInError.secretExists":
    "Ja hi ha un secret anomenat {name} en aquest àmbit. Canvia-li el nom o elimina'l i torna a iniciar la sessió.",
  "settings.mcpServers.signInError.expired":
    "L'inici de sessió ha trigat massa. Torna-ho a provar.",
  "settings.mcpServers.signInError.wrongMember":
    "Un altre membre ha començat aquest inici de sessió.",
  "settings.mcpServers.signInError.denied":
    "S'ha cancel·lat l'inici de sessió.",
  "settings.mcpServers.tokenPlaceholder": 'Només el token, sense "Bearer"',
  "settings.mcpServers.error.name":
    "Fes servir fins a 24 lletres minúscules, dígits i guions, amb una lletra o un dígit a cada extrem.",
  "settings.mcpServers.error.url":
    "Escriu un URL https:// sense usuari, contrasenya ni #fragment. Amb credencial, fes servir el port predeterminat. http:// només funciona per a localhost, sense credencial.",
  "settings.mcpServers.error.exists":
    "Ja hi ha un servidor MCP amb aquest nom.",
  "settings.mcpServers.error.secretNotFound": "Aquest secret no existeix.",
  "settings.mcpServers.error.secretHost":
    "El secret no inclou {host}. Afegeix el host al secret o tria'n un altre.",
  "settings.connections.list.engineMcpUser":
    "Tots els agents de Claude amb el mateix inici de sessió de Claude",
  "settings.connections.list.mcpCredentialNamed": "Credencial: {name}",
  "settings.connections.list.mcpSecretMissing": "Exclòs: falta el seu secret",
  "settings.connections.list.mcpSecretHost":
    "Exclòs: el seu secret no inclou {host}",
  "settings.connections.list.mcpOverridden":
    "El teu propi servidor MCP amb aquest nom el substitueix per als teus agents.",
  "settings.connections.list.setInClaudeUser":
    "Definit a la configuració d'usuari de Claude",
  "settings.connections.list.setInClaudeLocal":
    "Definit a la configuració local de Claude per a {folder}",
  "settings.connections.list.setInProject": "Definit a {file}",
  "settings.connections.test.button": "Prova",
  "settings.connections.test.running": "Provant…",
  "settings.connections.test.noHostTest": "Sense prova per als seus hosts",
  "settings.connections.test.works": "Funciona",
  "settings.connections.test.help.github":
    "Isomux ha cridat l'API /user de GitHub amb aquest secret, i GitHub l'ha acceptat com el compte que es mostra.",
  "settings.connections.test.help.stripe":
    "Isomux ha cridat l'API /v1/account de Stripe amb aquest secret, i Stripe l'ha acceptat com el compte que es mostra.",
  "settings.connections.test.help.fly":
    "Isomux ha enviat aquest secret amb una consulta viewer a l'API GraphQL de Fly.io, i Fly.io l'ha acceptat com el compte que es mostra.",
  "settings.connections.test.help.mcp":
    "Isomux s'ha connectat a aquest servidor com ho fa un agent i n'ha llistat les eines.",
  "settings.connections.test.help.claude":
    "Isomux ha iniciat Claude Code amb aquest inici de sessió, i Claude Code ha indicat que la sessió està iniciada.",
  "settings.connections.test.help.codex":
    "Isomux ha iniciat Codex amb aquest inici de sessió, i Codex ha indicat que la sessió està iniciada.",
  "settings.connections.test.tools.one": "{count} eina",
  "settings.connections.test.tools.other": "{count} eines",
  "settings.connections.test.refused":
    "{host} ha rebutjat la credencial. Revisa-la o rota-la.",
  "settings.connections.test.forbidden":
    "{host} accepta la credencial, però no pot llegir el compte.",
  "settings.connections.test.noCredential":
    "{host} demana una credencial. Afegeix-ne una al servidor MCP.",
  "settings.connections.test.status": "{host} ha respost {status}.",
  "settings.connections.test.redirect":
    "{host} ha respost amb una redirecció. La prova no la segueix.",
  "settings.connections.test.timeout": "{host} no ha respost a temps.",
  "settings.connections.test.unreachable":
    "No s'ha pogut connectar amb {host}.",
  "settings.connections.test.unexpected":
    "{host} ha donat una resposta que la prova no pot llegir.",
  "settings.connections.test.needsOauth":
    "{host} demana iniciar sessió amb OAuth, que Isomux encara no admet.",
  "settings.connections.test.requestFailed": "No s'ha pogut fer la prova.",
  "common.integrations": "Integracions",
  "integrations.memberIntro":
    "Els propietaris configuren el que fan servir els agents. Pots afegir-hi el teu per als agents que inicies.",
  "integrations.tabs.providers": "Proveïdors de models",
  "integrations.tabs.mcp": "Servidors MCP",
  "integrations.tabs.secrets": "Secrets",
  "integrations.tabs.variables": "Variables",
  "integrations.tabs.browser": "Ús del navegador",
  "integrations.tabs.computer": "Ús de l'ordinador",
  "integrations.tabs.messages": "Missatges",
  "integrations.messages.tab.chats": "Xats",
  "integrations.messages.tab.log": "Registre",
  "integrations.messages.state.lost": "Sense connexió",
  "integrations.messages.state.paused": "En pausa",
  "integrations.messages.paused":
    "L'inici de sessió de la teva empresa està en pausa, així que les teves aplicacions de missatgeria no estan connectades. Torna a iniciar sessió amb la teva empresa.",
  "integrations.messages.noContact": "Sense contacte des de {time}",
  "integrations.messages.lastMessage": "Últim missatge: {time}",
  "integrations.messages.right": "Permisos",
  "integrations.messages.right.read": "Només lectura",
  "integrations.messages.right.draft": "Esborranys per aprovar",
  "integrations.messages.right.auto": "Envia pel seu compte",
  "integrations.messages.right.keep":
    "Es queda com està. Un xat nou comença en Només lectura.",
  "integrations.messages.rightIn": "Què pot fer l'agent a {chat}",
  "integrations.messages.startsAs": "Comença en",
  "integrations.messages.autoHint":
    "Les respostes s'envien tan bon punt l'agent les escriu.",
  "integrations.messages.autoYes": "Deixar que enviï",
  "integrations.messages.others.one": "{count} xat més no va a cap agent.",
  "integrations.messages.others.other": "{count} xats més no van a cap agent.",
  "integrations.messages.attention": "Requereix atenció",
  "integrations.messages.attention.down": "{app} no està connectat",
  "integrations.messages.attention.retry":
    "Isomux ho torna a provar pel seu compte.",
  "integrations.messages.attention.since": "Sense contacte des de {time}.",
  "integrations.messages.attention.route": "{chat} no arriba a cap agent",
  "integrations.messages.attention.unseen":
    "{reason}. Isomux no veu els seus missatges.",
  "integrations.messages.attention.agent.stopped": "{agent} està aturat",
  "integrations.messages.attention.agent.signedOut":
    "{agent} no té la sessió iniciada",
  "integrations.messages.attention.agent.usageLimit":
    "{agent} ha arribat a un límit d'ús",
  "integrations.messages.attention.agent.error":
    "{agent} s'ha aturat amb un error",
  "integrations.messages.attention.waiting.one": "{count} missatge l'espera.",
  "integrations.messages.attention.waiting.other":
    "{count} missatges l'esperen.",
  "integrations.messages.attention.willWait":
    "Els missatges nous esperen fins que pugui funcionar.",
  "integrations.messages.attention.until": "Continua a les {time}.",
  "integrations.messages.attention.lost.one": "{count} missatge no ha arribat",
  "integrations.messages.attention.lost.other":
    "{count} missatges no han arribat",
  "integrations.messages.attention.dropped":
    "En les últimes 24 hores: {refused} descartats",
  "integrations.messages.attention.unreadable":
    "En les últimes 24 hores: {unreadable} il·legibles",
  "integrations.messages.attention.droppedAndUnreadable":
    "En les últimes 24 hores: {refused} descartats, {unreadable} il·legibles",
  "integrations.messages.attention.show": "Mostrar",
  "integrations.messages.go.inbox": "Obrir la safata",
  "integrations.messages.go.app": "Obrir {app}",
  "integrations.messages.go.agent": "Obrir l'agent",
  "integrations.messages.log.show": "Mostrar",
  "integrations.messages.log.problems": "Problemes",
  "integrations.messages.log.all": "Tots",
  "integrations.messages.log.source": "Aplicació",
  "integrations.messages.log.allSources": "Totes les aplicacions",
  "integrations.messages.log.more": "Mostrar-ne més",
  "integrations.messages.log.empty": "Encara no hi ha missatges.",
  "integrations.messages.log.noProblems": "No hi ha problemes.",
  "integrations.messages.log.foot":
    "Isomux no pot mostrar un missatge que l'aplicació no li ha donat mai.",
  "integrations.messages.log.today": "Avui",
  "integrations.messages.log.yesterday": "Ahir",
  "integrations.messages.result.waiting": "En espera",
  "integrations.messages.result.delivered": "Lliurat",
  "integrations.messages.result.refused": "Descartat",
  "integrations.messages.result.skipped": "Omès",
  "integrations.messages.result.context": "Només context",
  "integrations.messages.result.missed": "Missatges perduts",
  "integrations.messages.result.unreadable": "Il·legible",
  "integrations.messages.answer.draft": "Esborrany a la teva safata",
  "integrations.messages.answer.sent": "Respost pel seu compte",
  "integrations.messages.answer.approved": "Respost, ho vas aprovar",
  "integrations.messages.answer.inGmail": "Vas posar la resposta a Gmail",
  "integrations.messages.answer.maybeInGmail": "La resposta pot ser a Gmail",
  "integrations.messages.answer.unknown":
    "Pot ser que la resposta s'hagi enviat",
  "integrations.messages.reasonUntil": "{reason} fins a {time}",
  "integrations.messages.reason.noMention": "Sense menció",
  "integrations.messages.reason.bot": "D'un altre bot",
  "integrations.messages.reason.tooOld": "De fa més de 24 hores",
  "integrations.messages.reason.downloadFailed": "El fitxer no s'ha baixat",
  "integrations.messages.reason.tooLarge": "El fitxer és massa gran",
  "integrations.messages.reason.viewOnce": "Missatge de visualització única",
  "integrations.messages.reason.unsupported":
    "Isomux no pot llegir aquest tipus",
  "integrations.messages.reason.readFailed": "Discord no ha respost",
  "integrations.messages.reason.ageLimit": "De fa més de 24 hores",
  "integrations.messages.reason.pageLimit": "Massa per llegir",
  "integrations.messages.reason.queueFull":
    "Hi havia massa missatges en espera",
  "integrations.messages.reason.usageCap": "Topall d'ús assolit",
  "integrations.messages.reason.stopped": "L'agent estava aturat",
  "integrations.messages.reason.agentGone": "L'agent ja no existia",
  "integrations.messages.reason.removed": "S'ha tret de la cua",
  "integrations.messages.reason.killed": "L'agent s'ha eliminat",
  "integrations.messages.reason.routeGone": "El xat ja no tenia agent",
  "integrations.messages.reason.paused":
    "L'inici de sessió de la teva empresa estava en pausa",
  "integrations.messages.reason.turnFailed": "El torn de l'agent ha fallat",
  "integrations.messages.reason.restart": "Isomux s'ha reiniciat",
  "integrations.messages.reason.error": "Alguna cosa ha anat malament",
  "integrations.messages.reason.gathering": "Isomux n'espera més",
  "integrations.messages.reason.busy": "L'agent està ocupat",
  "integrations.messages.reason.signedOut": "L'agent no té la sessió iniciada",
  "integrations.messages.reason.usageLimit": "Límit d'ús",
  "integrations.messages.reason.onHold": "La cua està en espera",
  "integrations.messages.reason.agentError": "L'agent s'ha aturat amb un error",
  "integrations.whatsapp.link": "Vincula amb un codi QR",
  "integrations.whatsapp.linkAgain": "Torna a vincular",
  "integrations.whatsapp.useCode": "Fes servir un codi de vinculació",
  "integrations.whatsapp.phoneLabel": "El teu número de WhatsApp",
  "integrations.whatsapp.phonePlaceholder": "+44 7700 900123",
  "integrations.whatsapp.getCode": "Obtén el codi",
  "integrations.whatsapp.newCode": "Obtén un codi nou",
  "integrations.whatsapp.warning":
    "Aquest és un enllaç no oficial de WhatsApp. WhatsApp pot restringir un número que en faci servir un, així que un segon número és més segur.",
  "integrations.whatsapp.starting": "S'està iniciant…",
  "integrations.whatsapp.scanSteps":
    "Al WhatsApp del telèfon, obre Dispositius vinculats › Vincula un dispositiu i escaneja aquest codi.",
  "integrations.whatsapp.codeSteps":
    "Al WhatsApp del telèfon, obre Dispositius vinculats › Vincula un dispositiu › Vincula amb el número de telèfon i escriu aquest codi en menys de 2 minuts.",
  "integrations.whatsapp.qrAlt": "Codi QR per vincular WhatsApp",
  "integrations.whatsapp.unlink": "Desvincula",
  "integrations.whatsapp.reason.linkExpired":
    "La vinculació no s'ha completat.",
  "integrations.whatsapp.reason.codeExpired":
    "El codi de vinculació ja no funciona.",
  "integrations.whatsapp.reason.codeRefused":
    "WhatsApp no ha donat cap codi de vinculació. Vincula amb un codi QR.",
  "integrations.whatsapp.reason.installFailed":
    "Isomux no ha pogut baixar el paquet de WhatsApp. Comprova que el servidor arriba a internet i torna-ho a provar.",
  "integrations.whatsapp.reason.unlinkedByPhone":
    "El teu telèfon ha desvinculat Isomux.",
  "integrations.whatsapp.reason.replaced":
    "Una altra connexió ha pres aquest enllaç de WhatsApp.",
  "integrations.whatsapp.reason.crashLoop":
    "La connexió de WhatsApp fallava contínuament.",
  "integrations.whatsapp.error.phone":
    "Escriu el número complet, començant per + i el prefix del país.",
  "integrations.whatsapp.error.tooSoon":
    "Espera un minut abans de demanar un altre codi.",
  "integrations.whatsapp.error.failed":
    "Alguna cosa ha fallat. Torna-ho a provar.",
  "integrations.whatsapp.rows.empty": "Encara no hi ha xats.",
  "integrations.whatsapp.rows.add": "Afegeix un xat",
  "integrations.whatsapp.rows.save": "Afegeix",
  "integrations.whatsapp.rows.chat": "Xat",
  "integrations.whatsapp.rows.chatPrompt": "Tria un xat",
  "integrations.whatsapp.rows.chatSearch": "Cerca per nom o número",
  "integrations.whatsapp.rows.chatHint":
    "Una persona apareix aquí quan un dels dos envia un missatge.",
  "integrations.whatsapp.rows.byNumber":
    "Afegeix una persona pel número de telèfon",
  "integrations.whatsapp.rows.people": "Persones",
  "integrations.whatsapp.rows.groups": "Grups",
  "integrations.whatsapp.rows.number": "Número",
  "integrations.whatsapp.rows.name": "Nom",
  "integrations.whatsapp.rows.nameHint": "L’agent veu aquest nom.",
  "integrations.whatsapp.rows.agent": "Agent",
  "integrations.whatsapp.rows.noAgents":
    "Cap dels teus agents no pot respondre. Dona’n a un més accés que Xat.",
  "integrations.whatsapp.rows.trigger": "Missatges",
  "integrations.whatsapp.rows.trigger.mention": "Només les mencions a tu",
  "integrations.whatsapp.rows.trigger.all": "Tots",
  "integrations.whatsapp.rows.group": "Grup",
  "integrations.whatsapp.rows.shellWarning":
    "Aquest agent té una shell. Qualsevol persona d’aquest xat li pot demanar que executi ordres.",
  "integrations.whatsapp.rows.directHint":
    "Les respostes surten del teu WhatsApp tan bon punt l’agent les escriu.",
  "integrations.whatsapp.rows.ownMessages": "Els meus missatges van a l’agent",
  "integrations.whatsapp.rows.ownMessagesHint":
    "Si està desactivat, l’agent veu els teus missatges només quan algú altre escriu.",
  "integrations.whatsapp.rows.myself": "{phone} (Jo)",
  "integrations.whatsapp.rows.prefix": "Prefix",
  "integrations.whatsapp.rows.prefixHint":
    'Text abans de cada resposta, com ara "[Agent]:".',
  "integrations.whatsapp.rows.dead.agentGone": "Agent eliminat",
  "integrations.whatsapp.rows.dead.agentNotYours": "Ja no és el teu agent",
  "integrations.whatsapp.rows.dead.agentChatOnly": "L’agent té accés Xat",
  "integrations.whatsapp.rows.dead.agentOutOfRooms":
    "Agent fora de les teves sales. Demana a un propietari de l’oficina que el mogui a una de les teves sales o que et doni accés, i després Edita i Desa",
  "integrations.whatsapp.rows.error.taken":
    "Aquest xat ja és a la llista, o la llista és plena.",
  "integrations.discord.token": "Token del bot",
  "integrations.discord.connect": "Connectar bot",
  "integrations.discord.steps":
    "Al <link>Discord Developer Portal</link>, crea una aplicació, activa l'intent Message Content del seu bot i copia aquí el token del bot.",
  "integrations.discord.connectAnother": "Connectar un altre bot",
  "integrations.discord.state.connected": "Connectat",
  "integrations.discord.state.connecting": "Connectant",
  "integrations.discord.state.dead": "Aturat",
  "integrations.discord.reason.tokenInvalid":
    "Discord ha rebutjat el token del bot. Restableix el token al Developer Portal i fes clic a Connecta de nou.",
  "integrations.discord.reason.intentOff":
    "L'intent Message Content del bot està desactivat. Activa'l al Developer Portal i fes clic a Connecta de nou.",
  "integrations.discord.reason.crashLoop":
    "La connexió continua fallant. Isomux continua provant-ho i el bot torna tot sol.",
  "integrations.discord.disconnect": "Desconnecta",
  "integrations.discord.reconnect": "Connecta de nou",
  "integrations.discord.invite": "Afegeix a un servidor",
  "integrations.discord.error.tokenRefused":
    "Discord ha rebutjat aquest token.",
  "integrations.discord.error.notABot": "Aquest no és un token de bot.",
  "integrations.discord.error.checkFailed":
    "Discord no ha pogut comprovar aquest token. Torna-ho a provar.",
  "integrations.discord.error.botTaken":
    "Un altre membre ha connectat aquest bot.",
  "integrations.discord.error.botsMax":
    "Pots connectar com a màxim {max} bots.",
  "integrations.discord.routes.guild": "Servidor",
  "integrations.discord.routes.guildPrompt": "Tria un servidor",
  "integrations.discord.routes.scope": "Lloc",
  "integrations.discord.routes.scope.channel": "Canal",
  "integrations.discord.routes.scope.category": "Categoria",
  "integrations.discord.routes.scope.server": "Tot el servidor",
  "integrations.discord.routes.channelPrompt": "Tria un canal",
  "integrations.discord.routes.categoryPrompt": "Tria una categoria",
  "integrations.discord.routes.noCategory": "Sense categoria",
  "integrations.discord.routes.forum": "{name} (fòrum)",
  "integrations.discord.routes.inCategory": "Categoria {name}",
  "integrations.discord.routes.notConnected":
    "El bot encara no està connectat. Espera que mostri Connectat.",
  "integrations.discord.routes.noGuild": "El bot encara no és a cap servidor.",
  "integrations.discord.routes.trigger": "Missatges",
  "integrations.discord.routes.trigger.mention": "Només mencions del bot",
  "integrations.discord.routes.trigger.all": "Tots",
  "integrations.discord.routes.includeBots":
    "Els missatges de bots i webhooks van a l'agent",
  "integrations.discord.routes.react":
    "Reacciona amb 👀 quan l'agent rep un missatge",
  "integrations.discord.routes.shellWarning":
    "Aquest agent té una shell. Qualsevol que pugui publicar aquí li pot demanar que executi ordres.",
  "integrations.discord.routes.error.taken":
    "Aquest lloc ja té una ruta, o la llista és plena.",
  "integrations.telegram.steps":
    "A Telegram, envia /newbot a <link>@BotFather</link> i copia aquí el token que et dona.",
  "integrations.telegram.reason.tokenRefused":
    "Telegram ha rebutjat el token del bot. Demana un token nou a @BotFather i fes clic a Connecta de nou.",
  "integrations.telegram.reason.conflict":
    "Un altre programa llegeix els missatges d'aquest bot. Atura'l i fes clic a Connecta de nou.",
  "integrations.telegram.error.tokenRefused":
    "Telegram ha rebutjat aquest token.",
  "integrations.telegram.error.checkFailed":
    "Telegram no ha pogut comprovar aquest token. Torna-ho a provar.",
  "integrations.telegram.routes.chat": "Xat",
  "integrations.telegram.routes.chatPrompt": "Tria un xat",
  "integrations.telegram.routes.noChats":
    "Encara no hi ha cap xat. Escriu al bot, o afegeix-lo a un grup, i torna a fer clic a Afegeix un xat.",
  "integrations.telegram.routes.privacyHint":
    "En un grup, el bot només veu ordres i respostes a ell. Perquè vegi tots els missatges, desactiva'n la privacitat amb /setprivacy a @BotFather i torna'l a afegir al grup, o fes-lo administrador del grup.",
  "integrations.telegram.routes.shellWarning":
    "Aquest agent té una shell. Qualsevol que pugui escriure en aquest xat li pot demanar que executi ordres.",
  "integrations.telegram.routes.error.taken":
    "Aquest xat ja té una ruta, o la llista és plena.",
  "integrations.gmail.ageLimit": "De fa més de 3 dies",
  "integrations.gmail.connect": "Connecta",
  "integrations.gmail.openGoogle": "Obre Google",
  "integrations.gmail.signIn": "Inicia la sessió amb Google",
  "integrations.gmail.signInAgain": "Torna a iniciar la sessió",
  "integrations.gmail.newKey": "Clau nova",
  "integrations.gmail.newKeyNote":
    "Aquesta llista es conserva. Amb la clau d'una altra bústia, s'eliminen el registre i els correus en espera, i cal tornar a triar cada etiqueta.",
  "integrations.gmail.readOnly":
    "Google només permet a Isomux llegir. No pot enviar, canviar ni eliminar correus.",
  "integrations.gmail.replies": "Respostes",
  "integrations.gmail.replies.draft": "Esborranys a Gmail",
  "integrations.gmail.replies.ask": "Enviar des de la safata d'entrada",
  "integrations.gmail.replies.draftNote":
    "L'agent escriu la resposta i tu la poses a Gmail des de la teva safata d'entrada. L'envies allà.",
  "integrations.gmail.replies.note":
    "L'agent escriu la resposta i tu prems Send a la teva safata d'entrada. Després, Google t'ho pregunta una vegada més.",
  "integrations.gmail.replies.limits":
    "L'altra persona pot veure la resposta com una conversa nova, i un enllaç que hi hagi obre primer una pàgina de Google.",
  "integrations.gmail.replies.staysSend":
    "El permís de Google per enviar es manté fins que desconnectis Gmail.",
  "integrations.gmail.replies.staysDraft":
    "El permís de Google per crear esborranys es manté fins que desconnectis Gmail.",
  "integrations.gmail.replies.notGiven":
    "Google no ha donat el permís, i per això els agents només poden llegir. Torna-ho a provar i marca cada casella a la pàgina de Google.",
  "integrations.gmail.replies.cannotSend":
    "Els agents no poden respondre: falta el permís de Google.",
  "integrations.gmail.readAndSend":
    "Google permet a Isomux llegir i enviar. No pot canviar ni eliminar correus.",
  "integrations.gmail.readAndDraft":
    "Google permet a Isomux llegir i crear esborranys. No pot enviar, canviar ni eliminar correus.",
  "integrations.gmail.readDraftAndSend":
    "Google permet a Isomux llegir, crear esborranys i enviar. No pot canviar ni eliminar correus.",
  "integrations.gmail.step1": "Crea a Google una clau per a la teva bústia",
  "integrations.gmail.step1.web":
    "És gratuït. A la pàgina de Google, fes servir el compte d'aquesta bústia i tria Create a new project. Afegeix aquesta adreça de retorn, accepta les condicions i prem Continue.",
  "integrations.gmail.step1.desktop":
    "És gratuït. A la pàgina de Google, fes servir el compte d'aquesta bústia i tria Create a new project. Accepta les condicions i prem Continue.",
  "integrations.gmail.step2": "Dona la clau a Isomux",
  "integrations.gmail.step2.hint":
    "Google mostra la clau una sola vegada. Prem-hi Download JSON i tria aquest fitxer aquí.",
  "integrations.gmail.chooseFile": "Tria un fitxer",
  "integrations.gmail.pasteInstead": "Millor enganxar-la",
  "integrations.gmail.useFile": "Millor fer servir el fitxer",
  "integrations.gmail.clientId": "ID de client",
  "integrations.gmail.clientSecret": "Secret del client",
  "integrations.gmail.file.notAKey": "Aquest no és el fitxer de Download JSON.",
  "integrations.gmail.file.wantsWeb":
    "Aquesta és una clau d'escriptori. Aquí Isomux necessita una clau per a una aplicació web. Obre Google des del pas 1 i crea aquesta.",
  "integrations.gmail.file.wantsDesktop":
    "Aquesta és una clau per a una aplicació web. Aquí Isomux necessita una clau d'escriptori. Obre Google des del pas 1 i crea aquesta.",
  "integrations.gmail.file.returnAddress":
    "Aquesta clau no té l'adreça de retorn del pas 1. Afegeix l'adreça a la clau a Google i després enganxa la clau aquí.",
  "integrations.gmail.step3": "Tria qui llegeix el teu correu",
  "integrations.gmail.emails": "Correus",
  "integrations.gmail.emails.primary": "Pestanya Principal de Gmail",
  "integrations.gmail.emails.primaryUpdates": "Principal i Actualitzacions",
  "integrations.gmail.emails.chosen":
    "Només els remitents o les etiquetes que triï",
  "integrations.gmail.newAgent": "Agent nou: {name} (sense shell)",
  "integrations.gmail.newAgentWhere":
    "Comença a la sala {room} i funciona amb {engine}.",
  "integrations.gmail.noAgents":
    "Cap dels teus agents no pot llegir correus. Dona'n a un més accés que Xat.",
  "integrations.gmail.readersOnlyYou":
    "Només tu pots obrir el xat de l'agent i llegir-hi els correus.",
  "integrations.gmail.readers":
    "Aquests membres també poden obrir el xat de l'agent i llegir-hi els correus: {names}",
  "integrations.gmail.readersFailed":
    "Isomux no ha pogut comprovar qui més pot obrir el xat de l'agent.",
  "integrations.gmail.shellWarning":
    "Aquest agent té una shell. Qualsevol et pot enviar un correu que li demani executar ordres.",
  "integrations.gmail.next": "Següent",
  "integrations.gmail.saving":
    "Gmail està connectat. Isomux està configurant qui el llegeix…",
  "integrations.gmail.paste.steps":
    "Autoritza Isomux a la pàgina de Google. El navegador s'aturarà en una pàgina que no s'obre. Copia l'adreça sencera d'aquesta pàgina i enganxa-la aquí.",
  "integrations.gmail.paste.open": "Obre l'inici de sessió de Google",
  "integrations.gmail.paste.address": "Adreça d'aquesta pàgina",
  "integrations.gmail.error.expired":
    "Aquest inici de sessió ja no és vàlid. Torna a iniciar la sessió.",
  "integrations.gmail.error.refused":
    "L'inici de sessió s'ha cancel·lat a Google.",
  "integrations.gmail.error.wrongAccount":
    "Inicia la sessió amb el compte de Google que va crear la clau.",
  "integrations.gmail.error.noAccess":
    "Google no ha permès a Isomux llegir el teu correu. Torna a iniciar la sessió i autoritza-ho.",
  "integrations.gmail.error.keyRefused":
    "Google no accepta aquesta clau. Crea'n una de nova.",
  "integrations.gmail.error.adminPolicy":
    "L'administrador de Google de la teva empresa no ho permet. Demana-li que autoritzi la clau.",
  "integrations.gmail.error.checkFailed":
    "Google no ha respost. Torna a iniciar la sessió.",
  "integrations.gmail.error.fileAgain":
    "Per tornar-ho a provar, primer tria el fitxer de la clau al pas 2.",
  "integrations.gmail.error.badKey":
    "Aquests no són un ID de client i un secret de Google.",
  "integrations.gmail.error.badAddress":
    "Aquesta no és l'adreça d'aquesta pàgina. Copia-la sencera.",
  "integrations.gmail.error.noHttps":
    "Aquesta oficina ja no té una adreça https, que aquesta clau necessita. A Edita, prem Clau nova.",
  "integrations.gmail.add": "Afegeix un remitent o una etiqueta",
  "integrations.gmail.others.one":
    "{count} correu més d'avui no ha arribat a cap agent.",
  "integrations.gmail.others.other":
    "{count} correus més d'avui no han arribat a cap agent.",
  "integrations.gmail.heldBack.one":
    "Google ha retingut {count} correu avui o ahir: {reasons}",
  "integrations.gmail.heldBack.other":
    "Google ha retingut {count} correus avui o ahir: {reasons}",
  "integrations.gmail.noRoutes": "Cap agent rep encara el teu correu.",
  "integrations.gmail.takes.sender": "de {sender}",
  "integrations.gmail.takes.label": "etiqueta {label}",
  "integrations.gmail.takes.tab": "pestanya {tab} de Gmail",
  "integrations.gmail.tab.primary": "Principal",
  "integrations.gmail.tab.updates": "Actualitzacions",
  "integrations.gmail.tab.promotions": "Promocions",
  "integrations.gmail.tab.social": "Social",
  "integrations.gmail.tab.forums": "Fòrums",
  "integrations.gmail.route.kind.sender": "D'un remitent",
  "integrations.gmail.route.kind.label": "Amb una etiqueta",
  "integrations.gmail.route.kind.tab": "En una pestanya de Gmail",
  "integrations.gmail.route.sender": "Remitent",
  "integrations.gmail.route.senderHint":
    "Una adreça, o un domini com ara example.com, amb els seus subdominis.",
  "integrations.gmail.route.label": "Etiqueta",
  "integrations.gmail.route.labelPrompt": "Tria una etiqueta",
  "integrations.gmail.route.noLabels":
    "La teva bústia no té etiquetes pròpies.",
  "integrations.gmail.route.labelsFailed":
    "Gmail no ha donat les seves etiquetes. Cancel·la i torna-ho a provar.",
  "integrations.gmail.route.labelGone": "L'etiqueta s'ha eliminat a Gmail",
  "integrations.gmail.route.tab": "Pestanya",
  "integrations.gmail.route.taken": "Aquests correus ja són a la llista.",
  "integrations.gmail.route.full": "La llista és plena: {max} com a màxim.",
  "integrations.gmail.route.missing":
    "{name} no s'ha desat. Torna-ho a provar.",
  "integrations.gmail.passedBy": "passat per {agent}",
  "integrations.gmail.disconnect.goes":
    "Desconnectar elimina la clau, aquesta llista, les files de Gmail del registre i els correus en espera.",
  "integrations.gmail.disconnect.stays":
    "Els correus es queden als xats dels agents que els van rebre, als resums d'aquests xats i a les còpies de seguretat antigues.",
  "integrations.gmail.disconnect.staysWith":
    "Els correus es queden als xats dels agents que els van rebre, com ara {agents}, als resums d'aquests xats i a les còpies de seguretat antigues.",
  "integrations.gmail.disconnect.replies":
    "També es queden les respostes que van escriure els agents, amb el principi del correu.",
  "integrations.gmail.disconnect.others":
    "També es tanca la sessió d'altres eines amb una clau del mateix projecte de Google.",
  "integrations.gmail.dead.title":
    "Gmail té la sessió tancada: cap agent rep el teu correu nou",
  "integrations.gmail.dead.signedOut":
    "Quan iniciïs la sessió, Isomux llegirà el que hagi arribat mentrestant, fins a 3 dies enrere.",
  "integrations.gmail.dead.keyDeleted":
    "La teva clau s'ha eliminat a Google. Crea'n una de nova.",
  "integrations.gmail.dead.adminPolicy":
    "L'administrador de Google de la teva empresa no ho permet. Demana-li que autoritzi la clau i després torna a iniciar la sessió.",
  "integrations.gmail.dayLimit":
    "Google no permet més sol·licituds avui. Isomux continua a les {time}.",
  "integrations.gmail.attention.unread":
    "{reason}. Cap agent rep els seus correus.",
  "integrations.tabs.voice": "Veu",
  "integrations.tabs.github": "Incidències de GitHub",
  "integrations.tabIntro.providers":
    "Els comptes i les claus amb què funcionen els agents de Claude, Codex i OpenCode.",
  "integrations.tabIntro.mcp":
    "Eines que els agents poden cridar, com Linear o Sentry.",
  "integrations.tabIntro.secrets":
    "Claus d'API i tokens de serveis com GitHub.",
  "integrations.tabIntro.variables":
    "Paràmetres simples que els agents poden llegir, com una zona horària.",
  "integrations.tabIntro.voice":
    "El que fan servir el micròfon, la lectura en veu alta i les trucades, a tots els teus dispositius.",
  "integrations.tabIntro.github":
    "Les incidències obertes amb totes les etiquetes de sota es converteixen en tasques de la sala. Tancar o reobrir una incidència a GitHub actualitza la seva tasca. Isomux no escriu res a GitHub.",
  "integrations.github.room": "Sala",
  "integrations.github.empty":
    "Crea primer una sala. El vestíbul no pot enllaçar cap repositori.",
  "integrations.github.repo": "Repositori",
  "integrations.github.labels": "Etiquetes",
  "integrations.github.labelsHint":
    "Separa-les amb comes. Fes servir etiquetes que no afegeixi cap plantilla d'incidències ni cap flux de treball, perquè només els mantenidors puguin portar una incidència.",
  "integrations.github.collaboratorsOnly":
    "Només incidències de propietaris, membres i col·laboradors del repositori",
  "integrations.github.secret": "Secret amb el token de GitHub",
  "integrations.github.secretHint":
    "Només es mostren els secrets de l'oficina permesos per a api.github.com. El token ha de poder llegir les incidències d'aquest repositori.",
  "integrations.github.pickSecret": "Tria un secret",
  "integrations.github.noSecret":
    "Cap secret de l'oficina està permès per a api.github.com.",
  "integrations.github.openSecrets": "Obre Secrets",
  "integrations.github.status.pending": "Encara no s'ha comprovat.",
  "integrations.github.status.ok": "Al dia.",
  "integrations.github.status.missing":
    "En pausa: cap secret de l'oficina té aquest nom.",
  "integrations.github.status.host":
    "En pausa: el secret no està permès per a api.github.com.",
  "integrations.github.status.refused":
    "En pausa: GitHub ha rebutjat el token. Actualitza el secret per tornar-ho a provar.",
  "integrations.github.status.noAccess":
    "En pausa: el token no pot llegir les incidències d'aquest repositori. Actualitza el secret o desa l'enllaç per tornar-ho a provar.",
  "integrations.github.status.waiting":
    "Esperant que es restableixi el límit d'ús de GitHub.",
  "integrations.github.status.error":
    "No s'ha pogut contactar amb GitHub. Es tornarà a provar d'aquí a uns minuts.",
  "integrations.github.link": "Enllaçar el repositori",
  "integrations.github.update": "Actualitzar l'enllaç",
  "integrations.github.unlink": "Desenllaçar",
  "integrations.voice.mic": "Micròfon",
  "integrations.voice.micBrowser":
    "El text apareix mentre parles. Digues «coma», «punt», etc. per puntuar. Fes una pausa i digues «enviar» per enviar-lo.",
  "integrations.voice.micBrowserMissing":
    "El micròfon integrat no funciona aquí. Tria Google o OpenAI.",
  "integrations.voice.micRecorded":
    "El text apareix quan atures el micròfon, ja puntuat. Acaba amb «enviar» per enviar-lo.",
  "integrations.voice.readAloud": "Lectura en veu alta",
  "integrations.voice.voiceName": "Veu",
  "integrations.voice.browser": "Integrat",
  "integrations.voice.openai": "OpenAI",
  "integrations.voice.google": "Google",
  "integrations.voice.free": "gratis",
  "integrations.voice.price": "{cents} ¢ per minut",
  "integrations.voice.callsRow": "Trucades",
  "integrations.voice.callsReady": "A punt",
  "integrations.voice.googleLimit":
    "Una clau de Google de pagament nova llegeix unes 100 respostes al dia.",
  "integrations.voice.googleFree":
    "Amb una clau gratuïta, Google pot llegir i fer servir el que rep.",
  "integrations.voice.where":
    "Si es tria Google o OpenAI, el servidor de l'oficina li envia les gravacions o les respostes que es llegeixen en veu alta.",
  "integrations.voice.key.member":
    "{engine} fa servir {name} de les teves variables.",
  "integrations.voice.key.office":
    "{engine} fa servir {name} de les variables de l'oficina.",
  "integrations.voice.key.server":
    "{engine} fa servir {name} de l'entorn del servidor.",
  "integrations.voice.key.secret":
    "{name} està desada com a secret. {engine} la necessita com a variable.",
  "integrations.voice.key.none": "Afegeix {name} per fer servir {engine}.",
  "integrations.voice.officeDefault": "De l'oficina: {engine}",
  "integrations.voice.officeWho":
    "El predeterminat per a qui no ha triat pel seu compte",
  "integrations.voice.officeWhoMember":
    "El predeterminat per a qui no ha triat pel seu compte. Només els propietaris el poden canviar.",
  "integrations.voice.key.noneOffice":
    "Afegeix {name} a les variables de l'oficina. Sense aquesta variable, {engine} només funciona per als membres amb la seva pròpia clau.",
  "integrations.voice.loadFailed":
    "No s'ha pogut carregar la configuració de veu.",
  "integrations.voice.saveFailed": "El canvi no s'ha desat.",
  "integrations.voice.key.theirs":
    "{engine} fa servir {name} de les variables de {member}.",
  "integrations.voice.key.noneTheirs":
    "Afegeix {name} a les variables de {member} per fer servir {engine}.",
  "integrations.changes.signedOut":
    "{by} ha tancat la teva sessió de {provider}",
  "integrations.changes.signedOutUnknown":
    "Un antic membre ha tancat la teva sessió de {provider}",
  "integrations.changes.title": "Canviat per a tu",
  "integrations.changes.set": "{by} ha desat {name}",
  "integrations.changes.removed": "{by} ha eliminat {name}",
  "integrations.changes.changed": "{by} ha canviat aquesta configuració",
  "integrations.changes.setUnknown": "Un antic membre ha desat {name}",
  "integrations.changes.removedUnknown": "Un antic membre ha eliminat {name}",
  "integrations.changes.changedUnknown":
    "Un antic membre ha canviat aquesta configuració",
  "integrations.secretsHonesty":
    "Isomux impedeix que els agents llegeixin els secrets desats, però aquesta oficina no té cap mur ferm entre els agents i els seus fitxers o apps.",
  "integrations.office": "De tota l'oficina",
  "integrations.officeWho": "Tots els agents de l'oficina",
  "integrations.officeWhoMember":
    "Tots els agents de l'oficina. Només els propietaris poden canviar aquestes integracions.",
  "integrations.personal": "Personals",
  "integrations.personalWhoSelf":
    "Els agents que inicies. Una d'aquí substitueix la de tota l'oficina amb el mateix nom.",
  "integrations.personalWhoMember":
    "Els agents que inicia {member}. Una d'aquí substitueix la de tota l'oficina amb el mateix nom.",
  "integrations.memberTitle": "Integracions de {member}",
  "integrations.backToYours": "Torna a les teves",
  "integrations.picker": "De qui són les integracions",
  "integrations.applies":
    "Els agents de Claude i Codex reben un canvi quan inicien una conversa nova. Els agents d'OpenCode reben els canvis de servidors MCP al missatge següent, els de claus d'API quan cap d'ells no estigui treballant, i la resta quan inicien una conversa nova.",
  "integrations.helpTip": "Què vol dir això?",
  "integrations.show": "Mostra",
  "integrations.hide": "Amaga",
  "integrations.remove": "Treu",
  "integrations.moreOptions": "Més opcions",
  "integrations.actionFailed": "No s'ha pogut fer. Torna-ho a provar.",
  "integrations.dialog.edit.self": "Edita {name}",
  "integrations.dialog.edit.member": "Edita {name} de {member}",
  "integrations.dialog.edit.office": "Edita {name} de tota l'oficina",
  "integrations.dialog.remove.self": "Vols treure {name}?",
  "integrations.dialog.remove.member": "Vols treure {name} de {member}?",
  "integrations.dialog.remove.office": "Vols treure {name} de tota l'oficina?",
  "integrations.requestSupport.providers":
    "Vols suport per a un altre proveïdor de models?",
  "integrations.requestSupport.voice":
    "Vols suport per a un altre servei de veu?",
  "integrations.requestSupport.pager":
    "Vols suport per a un altre lloc on rebre avisos?",
  "integrations.requestSupport.messaging":
    "Vols suport per a una altra app de missatgeria?",
  "integrations.requestSupport.button": "Sol·licita-ho",
  "integrations.status.connected": "Connectat",
  "integrations.status.pending": "Pendent",
  "integrations.status.needsAuth": "Cal iniciar la sessió",
  "integrations.status.failed": "Error",
  "integrations.status.off": "Desactivat",
  "integrations.connectors.title":
    "De claude.ai, per als agents de Claude a {account}",
  "integrations.connectors.titleNoAccount":
    "De claude.ai, per als agents de Claude amb aquest inici de sessió",
  "integrations.connectors.hint":
    "Els agents de Claude amb aquest compte també els reben. <link>Gestiona'ls a claude.ai</link>.",
  "integrations.connectors.unknown":
    "Isomux els mostra després que un agent de Claude amb aquest compte faci un torn.",
  "integrations.connectors.pendingHelp":
    "Claude informa dels seus connectors quan comença un torn, mentre alguns encara s'estan connectant. Isomux ho torna a comprovar 10 segons després.",
  "integrations.engineMcp.title": "Configurats als fitxers de Claude",
  "integrations.engineMcp.source":
    "El que han informat els teus agents de Claude, només a les carpetes on n'ha treballat algun.",
  "integrations.mcp.empty": "No hi ha servidors MCP.",
  "integrations.mcp.nameHint":
    "Els agents veuen aquest nom, per exemple linear.",
  "integrations.mcp.url": "Adreça del servidor (URL)",
  "integrations.mcp.urlHint":
    "La documentació del servei dona aquesta adreça. Posa un token a Inici de sessió, no a l'adreça.",
  "integrations.mcp.auth": "Inici de sessió",
  "integrations.mcp.authOauth": "Inicia la sessió al servidor (OAuth)",
  "integrations.mcp.authToken": "Enganxa un token",
  "integrations.mcp.authSaved": "Fes servir un secret desat",
  "integrations.mcp.authNone": "Cap",
  "integrations.mcp.token": "Token",
  "integrations.mcp.tokenGoesTo": "Isomux envia el token només a {host}.",
  "integrations.mcp.tokenNoHost":
    "Escriu primer l'adreça: Isomux envia el token només al seu host.",
  "integrations.mcp.tokenName": "Es desa com a",
  "integrations.mcp.tokenNameHint":
    "El token es desa a la pestanya Secrets amb aquest nom.",
  "integrations.mcp.savedSecret": "Secret",
  "integrations.mcp.pickSecret": "Tria un secret",
  "integrations.mcp.oauthHint":
    "En desar, s'obre una pàgina d'inici de sessió del servei. Els agents de Claude, Codex i OpenCode reben l'accés.",
  "integrations.mcp.clientHint":
    "Deixa'ls buits tret que el servidor necessiti un client que hi vas registrar.",
  "integrations.mcp.saveAndSignIn": "Desa i inicia la sessió",
  "integrations.mcp.status.signedIn": "Sessió iniciada",
  "integrations.mcp.status.needsSignIn": "Cal iniciar la sessió",
  "integrations.mcp.status.token": "Token desat",
  "integrations.mcp.status.none": "Sense inici de sessió",
  "integrations.mcp.addHeading.self": "Afegeix un servidor MCP",
  "integrations.mcp.addHeading.member":
    "Afegeix un servidor MCP per a {member}",
  "integrations.mcp.addHeading.office":
    "Afegeix un servidor MCP per a tota l'oficina",
  "integrations.mcp.signedIn": "Sessió iniciada.",
  "integrations.providers.tabMember": "Personals: {member}",
  "integrations.providers.usedOne": "En ús pels teus agents de {engine}",
  "integrations.providers.usedOneMember":
    "En ús pels agents de {engine} de {member}",
  "integrations.providers.usedBoth": "En ús pels teus agents de Claude i Codex",
  "integrations.providers.usedBothMember":
    "En ús pels agents de Claude i Codex de {member}",
  "integrations.providers.needsOne":
    "Els teus agents de {engine} necessiten un inici de sessió aquí",
  "integrations.providers.needsOneMember":
    "Els agents de {engine} de {member} necessiten un inici de sessió aquí",
  "integrations.providers.needsBoth":
    "Els teus agents de Claude i Codex necessiten un inici de sessió aquí",
  "integrations.providers.needsBothMember":
    "Els agents de Claude i Codex de {member} necessiten un inici de sessió aquí",
  "integrations.providers.mixed":
    "En ús pels teus agents de {works}; {broken} necessita un inici de sessió",
  "integrations.providers.mixedMember":
    "En ús pels agents de {works} de {member}; {broken} necessita un inici de sessió",
  "integrations.providers.notUsed":
    "No l'utilitzen els teus agents de Claude ni de Codex",
  "integrations.providers.notUsedMember":
    "No l'utilitzen els agents de Claude ni de Codex de {member}",
  "integrations.providers.whoOffice":
    "Per a tots els agents de l'oficina, tret dels d'un membre que tingui els seus.",
  "integrations.providers.whoOfficeMember":
    "Per a tots els agents de l'oficina, tret dels d'un membre que tingui els seus. Només els propietaris els poden canviar.",
  "integrations.providers.whoSelf":
    "Per als agents que inicies. Substitueixen els de tota l'oficina.",
  "integrations.providers.whoMember":
    "Per als agents que inicia {member}. Inicia la sessió amb el compte de {member}, no amb el teu.",
  "integrations.providers.ownersOnly":
    "Només els propietaris poden canviar això.",
  "integrations.providers.opencode.pill.freeLimit": "Límit gratuït assolit",
  "integrations.providers.opencode.pill.keySet": "Clau configurada",
  "integrations.providers.opencode.pill.freeOnly": "Només models gratuïts",
  "integrations.providers.opencode.pill.noKey": "Sense clau",
  "integrations.providers.opencode.free.title": "Models gratuïts",
  "integrations.providers.opencode.free.bundled":
    "Venen amb Isomux. No cal compte ni clau.",
  "integrations.providers.opencode.freeLimit.keyless":
    "Límit gratuït assolit {time}. Afegeix una clau.",
  "integrations.providers.opencode.freeLimit.keyed":
    "Límit gratuït esgotat {time}. Usa un model de pagament.",
  "integrations.providers.opencode.paid.title": "Models de pagament",
  "integrations.providers.opencode.key.none": "Necessiten una clau d'OpenCode.",
  "integrations.providers.opencode.key.officeCard":
    "Els agents sense clau pròpia fan servir aquesta.",
  "integrations.providers.opencode.key.member":
    "Els teus agents fan servir la teva clau.",
  "integrations.providers.opencode.key.officeVariable":
    "Els teus agents fan servir la clau de l'oficina.",
  "integrations.providers.opencode.key.office":
    "Els teus agents fan servir la clau de l'oficina.",
  "integrations.providers.opencode.key.server":
    "Els teus agents fan servir la clau configurada al servidor.",
  "integrations.providers.opencode.paidCount.one": "{count} model de pagament",
  "integrations.providers.opencode.paidCount.other":
    "{count} models de pagament",
  "integrations.providers.opencode.addKey": "Afegeix una clau",
  "integrations.providers.opencode.replaceKey": "Substitueix la clau",
  "integrations.providers.opencode.keyHeading.self": "La teva clau d'OpenCode",
  "integrations.providers.opencode.keyHeading.member":
    "La clau d'OpenCode de {member}",
  "integrations.providers.opencode.keyHeading.office":
    "La clau d'OpenCode de tota l'oficina",
  "integrations.providers.opencode.keyLabel": "Clau d'API d'OpenCode",
  "integrations.providers.opencode.google.title": "Google Gemini",
  "integrations.providers.opencode.google.text":
    "Afegeix la teva clau de Gemini com a variable GEMINI_API_KEY. <link>Configura-la</link>",
  "integrations.providers.opencode.nvidia.title": "NVIDIA",
  "integrations.providers.opencode.nvidia.text":
    "Models gratuïts, amb un límit d'ús. Afegeix la teva clau d'NVIDIA com a variable NVIDIA_API_KEY. <link>Configura-la</link>",
  "integrations.providers.opencode.ownServer.title":
    "El teu propi servidor de models",
  "integrations.providers.opencode.ownServer.text":
    "Executa models en un servidor teu, com Ollama. <link>Configura'l</link>",
  "integrations.providers.opencode.listed": "Disponibles ara: {models}",
  "integrations.providers.opencode.listedNone": "Disponibles ara: cap",
  "integrations.providers.opencode.freeLimit.about":
    "El límit gratuït d'OpenCode és per xarxa. Es restableix més endavant.",
  "integrations.providers.testSignedOut": "No hi ha cap sessió iniciada.",
  "integrations.connectionsFailed":
    "No s'han pogut carregar els connectors de claude.ai ni els servidors configurats als fitxers de Claude.",
  "integrations.memberGone": "{member} ja no és en aquesta oficina.",
  "integrations.secrets.empty": "No hi ha secrets.",
  "integrations.secrets.add": "Afegeix un secret",
  "integrations.secrets.value": "Clau o token",
  "integrations.secrets.valuePlaceholder": "Enganxa'l aquí",
  "integrations.secrets.newValuePlaceholder": "Enganxa el valor nou",
  "integrations.secrets.nameHint":
    "Els agents veuen aquest nom, per exemple MY_API_KEY.",
  "integrations.secrets.addresses": "Adreces que el poden rebre",
  "integrations.secrets.addressesHint":
    "Les adreces web del servei, una per línia, com api.example.com. Isomux no envia la clau a cap altra adreça. Afegeix només adreces que siguin del servei.",
  "integrations.secrets.presetGoesTo": "Isomux l'envia només a {service}.",
  "integrations.secrets.showAddresses": "Mostra les adreces",
  "integrations.secrets.hideAddresses": "Amaga les adreces",
  "integrations.secrets.howSent": "Com l'espera el servei",
  "integrations.secrets.bearer": "Com a token bearer (la majoria de serveis)",
  "integrations.secrets.customHeader": "En una capçalera amb un altre nom",
  "integrations.secrets.headerPlaceholder":
    "Nom de la capçalera, com x-api-key",
  "integrations.secrets.presetSet": "{service} · desat el {date}",
  "integrations.secrets.goesToSet": "Va a {hosts} · desat el {date}",
  "integrations.secrets.goesTo": "Va a {hosts}",
  "integrations.secrets.apps": "Apps que el poden llegir",
  "integrations.secrets.appsHint":
    "L'app rep el valor al seu entorn i es reinicia quan el secret canvia.",
  "integrations.secrets.noApps": "No hi ha apps.",
  "integrations.secrets.readBy": "Llegit per {apps}",
  "integrations.secrets.readBySet": "Llegit per {apps} · desat el {date}",
  "integrations.secrets.reachesNothing":
    "No va enlloc. Afegeix una adreça o una app.",
  "integrations.secrets.saveNeedsTarget":
    "Per desar, afegeix una adreça o una app.",
  "integrations.secrets.needsValue": "Falta el valor",
  "integrations.secrets.setValue": "Posar el valor",
  "integrations.secrets.needsValueHint":
    "El valor es va esborrar quan es va eliminar aquest membre.",
  "integrations.secrets.showFailed": "No s'ha pogut mostrar el valor.",
  "integrations.secrets.reissueHint":
    "Els agents reben un substitut nou i l'anterior deixa de funcionar.",
  "integrations.secrets.addHeading.self": "Afegeix un secret",
  "integrations.secrets.addHeading.member": "Afegeix un secret per a {member}",
  "integrations.secrets.addHeading.office":
    "Afegeix un secret per a tota l'oficina",
  "integrations.secrets.replaceHeading.self": "Substitueix el valor de {name}",
  "integrations.secrets.replaceHeading.member":
    "Substitueix el valor de {name} de {member}",
  "integrations.secrets.replaceHeading.office":
    "Substitueix el valor de {name} de tota l'oficina",
  "integrations.secrets.reissueHeading.self": "Nou substitut per a {name}",
  "integrations.secrets.reissueHeading.member":
    "Nou substitut per a {name} de {member}",
  "integrations.secrets.reissueHeading.office":
    "Nou substitut per a {name} de tota l'oficina",
  "integrations.variables.empty": "No hi ha variables.",
  "integrations.variables.looksLikeKey":
    "Els agents poden llegir el valor d'una variable. Si cap agent no necessita el valor real, desa'l com a secret.",
  "integrations.variables.exists": "Ja hi ha una variable amb aquest nom.",
  "integrations.variables.addHeading.self": "Afegeix una variable",
  "integrations.variables.addHeading.member":
    "Afegeix una variable per a {member}",
  "integrations.variables.addHeading.office":
    "Afegeix una variable per a tota l'oficina",
  "integrations.variables.replaceHeading.self":
    "Substitueix el valor de {name}",
  "integrations.variables.replaceHeading.member":
    "Substitueix el valor de {name} de {member}",
  "integrations.variables.replaceHeading.office":
    "Substitueix el valor de {name} de tota l'oficina",

  "settings.signIn.scopeOffice":
    "Tota l'oficina: inicia la sessió per a cada agent d'aquesta oficina",
  "settings.signIn.scopePersonal":
    "Personal: inicia la sessió per als agents que creo",
  "settings.signIn.officeHint":
    "Aquesta connexió es fa servir per a cada agent de l'oficina tret dels que crea un membre amb el seu propi <link>inici de sessió personal</link>.",
  "settings.signIn.personalHint":
    "Fes servir un compte a part per als teus agents.",
  "settings.signIn.askOfficeOwner":
    "Demana a un propietari de l'oficina que iniciï la sessió.",
  "settings.signIn.status": "Estat:",
  "settings.signIn.checking": "Comprovant la connexió…",
  "settings.signIn.waiting": "Esperant el proveïdor…",
  "settings.signIn.connectedAs": "Connectat com a {account}",
  "settings.signIn.connected": "Connectat",
  "settings.signIn.unavailable": "Connexió no disponible",
  "settings.signIn.notConnected": "Sense connectar",
  "settings.signIn.expired": "Caducada",
  "settings.signIn.expiredWas": "<mark>Caducada</mark> (era {account})",
  "settings.signIn.mayEnd":
    "Pot caducar el {date} o abans, tret que Claude l'hagi ampliat.",
  "settings.signIn.apiKey": "S'utilitza una clau d'API",
  "settings.signIn.apiKeyUse": "Fer servir una clau d'API",
  "settings.signIn.apiKeyLabel": "Clau d'API",
  "settings.signIn.apiKeyOffice":
    "Els agents inicien sessió amb la clau d'API de tota l'oficina.",
  "settings.signIn.apiKeyPersonal":
    "Els teus agents inicien sessió amb la teva clau d'API.",
  "settings.signIn.apiKeyMember":
    "Els agents de {member} inicien sessió amb la seva clau d'API.",
  "settings.signIn.apiKeyRemove": "Treure la clau d'API",
  "settings.signIn.apiKeyInvalid":
    "Una clau d'API té d'1 a 512 caràcters, sense espais.",
  "settings.signIn.apiKeySaveFailed": "No s'ha pogut desar la clau d'API.",
  "settings.signIn.apiKeyRemoveFailed": "No s'ha pogut treure la clau d'API.",
  "settings.signIn.cloudBedrock": "S'utilitza Amazon Bedrock",
  "settings.signIn.cloudVertex": "S'utilitza Google Vertex AI",
  "settings.signIn.cloudOffice": "Els agents s'executen a {cloud}, a {region}.",
  "settings.signIn.cloudPersonal":
    "Els teus agents s'executen a {cloud}, a {region}.",
  "settings.signIn.cloudMember":
    "Els agents de {member} s'executen a {cloud}, a {region}.",
  "settings.signIn.cloudServer":
    "Els agents s'executen a {cloud}, configurat a l'entorn amb què s'inicia Isomux.",
  "settings.signIn.cloudUseBedrock": "Fer servir Amazon Bedrock",
  "settings.signIn.cloudUseVertex": "Fer servir Google Vertex AI",
  "settings.signIn.cloudRemoveBedrock": "Treure Bedrock",
  "settings.signIn.cloudRemoveVertex": "Treure Vertex AI",
  "settings.signIn.cloudRegion": "Regió",
  "settings.signIn.cloudProjectId": "ID del projecte",
  "settings.signIn.cloudCredentials": "Credencials",
  "settings.signIn.cloudBedrockApiKey": "Clau d'API de Bedrock",
  "settings.signIn.cloudAccessKey": "Clau d'accés",
  "settings.signIn.cloudAccessKeyId": "ID de la clau d'accés",
  "settings.signIn.cloudSecretAccessKey": "Clau d'accés secreta",
  "settings.signIn.cloudMachineAws":
    "Sense clau: fer servir les credencials d'AWS de la màquina on s'executa Isomux",
  "settings.signIn.cloudServiceAccount": "Clau del compte de servei",
  "settings.signIn.cloudServiceAccountJson": "Clau del compte de servei (JSON)",
  "settings.signIn.cloudMachineGoogle":
    "Sense clau: fer servir les credencials de Google de la màquina on s'executa Isomux",
  "settings.signIn.cloudInvalidBedrock": "Revisa la regió i la clau.",
  "settings.signIn.cloudInvalidVertex":
    "Revisa l'ID del projecte, la regió i la clau.",
  "settings.signIn.cloudSaveFailed": "No s'ha pogut desar la configuració.",
  "settings.signIn.cloudRemoveFailed": "No s'ha pogut treure la configuració.",
  "settings.signIn.cloudVariable":
    "<code>{name}</code> a Variables ja no tria cap núvol.",
  "settings.signIn.envKey.server":
    "Els teus agents fan servir <code>{name}</code> de l'entorn del servidor en lloc d'un inici de sessió.",
  "settings.signIn.envKey.officeVariable":
    "Els teus agents fan servir la variable <code>{name}</code> de tota l'oficina en lloc d'un inici de sessió.",
  "settings.signIn.envKey.officeSecret":
    "Els teus agents fan servir el secret <code>{name}</code> de tota l'oficina en lloc d'un inici de sessió.",
  "settings.signIn.envKey.memberVariable":
    "Els teus agents fan servir la teva variable personal <code>{name}</code> en lloc d'un inici de sessió.",
  "settings.signIn.envKey.memberSecret":
    "Els teus agents fan servir el teu secret personal <code>{name}</code> en lloc d'un inici de sessió.",
  "settings.signIn.startFailed":
    "No s'ha pogut iniciar la sessió a {provider}.",
  "settings.signIn.submitFailed": "No s'ha pogut enviar el codi de Claude.",
  "settings.signIn.cancelFailed": "No s'ha pogut cancel·lar l'inici de sessió.",
  "settings.signIn.queueHeldUnderMinute":
    "{name} està iniciant la sessió en aquest compte compartit de {provider}; ha començat fa menys d'un minut.",
  "settings.signIn.queueHeldMinutes.one":
    "{name} està iniciant la sessió en aquest compte compartit de {provider}; ha començat fa {count} minut.",
  "settings.signIn.queueHeldMinutes.other":
    "{name} està iniciant la sessió en aquest compte compartit de {provider}; ha començat fa {count} minuts.",
  "settings.signIn.cancelShared": "Cancel·la aquest inici de sessió",
  "settings.signIn.signOutFailed":
    "No s'ha pogut tancar la sessió de {provider}.",
  "settings.signIn.externalWarning":
    "Això tanca la sessió de {provider} en aquesta màquina, fins i tot fora de l'oficina.",
  "settings.signIn.directoryWarning":
    "Això treu la sessió del directori de comptes que vas triar.",
  "settings.signIn.pasteCode": "Enganxa el codi de Claude:",
  "settings.signIn.submitCode": "Envia el codi",
  "settings.signIn.cancelSignIn": "Cancel·la l'inici de sessió",
  "settings.signIn.signingIn": "Iniciant la sessió…",
  "settings.signIn.signIn": "Inicia la sessió",
  "settings.signIn.signInAgain": "Reconnecta",
  "settings.signIn.codexHint":
    "En iniciar la sessió et donem un codi d'un sol ús per escriure'l a la pàgina d'OpenAI. La pàgina s'obre en una pestanya nova; també la pots obrir en qualsevol altre dispositiu.",
  "settings.signIn.claudeHint":
    "Claude s'obre al teu navegador. Quan hi hagis iniciat la sessió, enganxa el codi aquí.",
  "settings.signIn.linkNotOpen": "No s'ha obert l'enllaç?",
  "settings.signIn.linkCopied": "Enllaç copiat",
  "settings.signIn.copyLink": "Copia l'enllaç d'inici de sessió",
  "settings.signIn.enterCode":
    "Escriu aquest codi d'un sol ús a la pàgina d'OpenAI:",
  "settings.signIn.signOutDialog": "Tanca la sessió de {provider}",
  "settings.signIn.signingOut": "Tancant la sessió…",
  "settings.signIn.confirmSignOut": "Confirma el tancament de sessió",
  "settings.signIn.connectedStart":
    "Connectat. Comença una conversa nova per fer servir aquest compte.",
  "settings.signIn.startConversation": "Comença una conversa nova",

  "settings.env.loadFailed": "No s'han pogut carregar les variables",
  "settings.env.saveFailed": "No s'han pogut desar les variables",
  "settings.env.loadingVariables": "Carregant les variables…",
  "settings.env.variableName": "Nom de la variable",
  "settings.env.valueLabel": "Valor de {name}",
  "settings.env.variable": "Variable",
  "settings.env.valuePlaceholder": "Valor",
  "settings.env.remove": "Treu",
  "settings.env.add": "Afegeix una variable",

  "settings.memberConnections.loadFailed":
    "No s'han pogut carregar les connexions.",
  "settings.memberPins.title": "Fixats a la barra lateral",
  "settings.memberPins.empty": "Res fixat",
  "settings.memberPins.memberTag": "Membre",
  "settings.memberPins.moveUp": "Puja",
  "settings.memberPins.moveDown": "Baixa",
  "settings.memberPins.remove": "Treu",
  "settings.memberPins.add": "Fixa un agent o membre",
  "settings.memberApiTokens.title": "Tokens d'API",
  "settings.memberApiTokens.hint":
    "Revoca un token per aturar-lo a la seva propera sol·licitud.",
  "dialogs.textarea.expand": "Amplia {title}",
  "dialogs.textarea.escCollapse": "Esc per plegar",
  "dialogs.textarea.done": "Fet",

  "dialogs.schedulePrompt.title": "Instruccions de les programacions",
  "dialogs.schedulePrompt.rulesHint":
    "(s'afegeix al prompt de sistema de cada execució programada)",
  "dialogs.schedulePrompt.rulesPlaceholder":
    "p. ex. Escriu sempre les troballes en un fitxer markdown. Sigues concís.",
  "dialogs.schedulePrompt.appliedNextRun":
    "S'aplica a l'execució següent; les que ja s'estan executant fan servir la còpia que van capturar.",
  "dialogs.schedulePrompt.loadFailed":
    "No s'han pogut carregar les instruccions de les programacions.",
  "common.field.engine": "Motor",
  "common.field.model": "Model",
  "common.field.effort": "Esforç de raonament",
  "common.field.sandbox": "Sandbox",
  "common.field.permissionMode": "Mode de permisos",
  "common.field.approvalPolicy": "Política d'aprovació",
  "common.field.workingDirectory": "Directori de treball",

  "common.effort.minimal": "Mínim",
  "common.effort.low": "Baix",
  "common.effort.medium": "Mitjà",
  "common.effort.high": "Alt",
  "common.effort.xhigh": "Molt alt",
  "common.effort.max": "Màxim",
  "common.effort.ultra": "Ultra (només Codex)",
  "common.effort.persistent": "Persistent",

  "common.permission.claudeBypass":
    "Ometre els permisos (s'aprova tot automàticament)",
  "common.permission.codexNever": "No preguntar mai (només el sandbox)",
  "common.sandbox.readOnly":
    "Només lectura (el model pot llegir, mai escriure)",
  "common.sandbox.workspaceWrite":
    "Escriptura a l'espai de treball (només dins del cwd)",
  "common.sandbox.dangerFullAccess": "Perill: accés total (sense sandbox)",

  "common.model.currentOption": "Model actual",
  "common.model.currentIs": "Model actual: {model}.",
  "common.model.checkFailed":
    "No s'han pogut comprovar els models disponibles. Torna a obrir aquest diàleg per provar-ho de nou.",
  "common.model.notOffered":
    "Aquest compte no l'ofereix. Tria un model disponible.",
  "common.model.loading": "Carregant els models disponibles…",
  "common.model.startingOpenCode":
    "OpenCode s'està iniciant. Carregant els models disponibles…",
  "common.model.noneConnected":
    "OpenCode no té models de cap proveïdor connectat per a aquest entorn.",
  "common.model.selectConnected":
    "Tria un model d'OpenCode connectat abans de desar.",
  "common.model.loadFailed": "No s'han pogut carregar els models",
  "common.model.openCodeListFailed":
    "OpenCode no ha pogut llistar els seus models. Torna a obrir aquest diàleg.",
  "common.model.codexNotSignedIn":
    "No has iniciat la sessió a Codex. Obre un agent de Codex i fes clic a la targeta d'inici de sessió que emet, i després torna a obrir aquest diàleg. (O selecciona «Fer servir una clau d'API» a sota de Codex a Integracions → Proveïdors de models.)",
  "common.model.openCodeLoadFailed":
    "No s'han pogut carregar els models d'OpenCode{detail}. Torna a obrir aquest diàleg per provar-ho de nou.",
  "common.model.listLoadFailed":
    "No s'ha pogut carregar la llista de models{detail}. Es mostra la llista de reserva - pot ser que algunes opcions no funcionin al teu compte.",

  "dialogs.schedule.titleNew": "Programació nova",
  "dialogs.schedule.titleEdit": "Editar la programació",
  "dialogs.schedule.namePlaceholder": "Resum diari",
  "dialogs.schedule.daily": "Cada dia",
  "dialogs.schedule.weekly": "Cada setmana",
  "dialogs.schedule.interval": "Cada N minuts",
  "dialogs.schedule.none": "A demanda",
  "dialogs.schedule.monthly": "Cada mes",
  "dialogs.schedule.weekday.sunday": "Diumenge",
  "dialogs.schedule.weekday.monday": "Dilluns",
  "dialogs.schedule.weekday.tuesday": "Dimarts",
  "dialogs.schedule.weekday.wednesday": "Dimecres",
  "dialogs.schedule.weekday.thursday": "Dijous",
  "dialogs.schedule.weekday.friday": "Divendres",
  "dialogs.schedule.weekday.saturday": "Dissabte",
  "dialogs.schedule.hour": "Hora (0-23)",
  "dialogs.schedule.minute": "Minut (0-59)",
  "dialogs.schedule.intervalMinutes": "Interval (minuts, mínim 5)",
  "dialogs.schedule.day": "Dia del mes (1-31)",
  "dialogs.schedule.dayHint":
    "Els dies 29 a 31 s'executen l'últim dia d'un mes més curt.",
  "dialogs.schedule.timeZone": "Hora de {zone}.",
  "dialogs.schedule.target": "Cada execució",
  "dialogs.schedule.targetSession": "Inicia una sessió nova",
  "dialogs.schedule.targetAgent": "Envia un missatge a un agent",
  "dialogs.schedule.targetCommand": "Executa una ordre",
  "dialogs.schedule.command": "Ordre",
  "dialogs.schedule.commandHint":
    "S'executa al directori de treball sense model. L'agent rep un missatge només quan l'ordre imprimeix alguna cosa o falla.",
  "dialogs.schedule.commandEmpty": "L'ordre no pot estar buida.",
  "dialogs.schedule.commandPrompt": "Prompt (opcional)",
  "dialogs.schedule.prompt": "Prompt",
  "dialogs.schedule.promptTitle": "Prompt de la programació",
  "dialogs.schedule.promptPlaceholder":
    'p. ex. "Resumeix què va aconseguir ahir cada agent."',
  "dialogs.schedule.promptEmpty": "El prompt no pot estar buit.",
  "dialogs.schedule.permissionUnattended":
    "Permetre les eines del projecte (sense supervisió)",
  "dialogs.schedule.permissionHintOpenCode":
    "Es permeten les eines de shell i d'edició. Es deneguen la delegació i les preguntes.",
  "dialogs.schedule.permissionHint":
    "Les programacions s'executen sense supervisió - els modes que demanen aprovació humana no estan disponibles.",
  "dialogs.schedule.enabled":
    "Activada (desmarca-la per posar-la en pausa sense eliminar-la)",
  "dialogs.schedule.create": "Crea",

  "dialogs.agent.titleSpawn": "Crear un agent nou",
  "dialogs.agent.titleEdit": "Configuració de l'agent",
  "dialogs.agent.desk": "Escriptori #{desk}",
  "dialogs.agent.backRoom": "Rebotiga",
  "dialogs.agent.moveToBackOf": "Rebotiga de {room}",
  "dialogs.agent.engineBlurb.claude":
    "Funciona amb el teu compte de Claude Code.",
  "dialogs.agent.engineBlurb.codex": "Funciona amb el teu compte de ChatGPT.",
  "dialogs.agent.engineBlurb.opencode":
    "Funciona amb els models configurats a través d'OpenCode.",
  "dialogs.agent.engineNeedsLinux": "Necessita un servidor Linux.",
  "dialogs.agent.engineSwitchHint":
    "Canviar a {engine} comença una conversa nova, i l'agent li traspassa la seva feina.",
  "dialogs.agent.templateHint":
    "Les plantilles omplen els camps de sota. Pots editar totes les propostes.",
  "dialogs.agent.blank": "En blanc",
  "dialogs.agent.blankHint": "Configura l'agent tu mateix.",
  "dialogs.agent.randomize": "Tria a l'atzar",
  "dialogs.agent.voice": "Veu",
  "dialogs.agent.voice.none": "Predeterminada ({voice})",
  "dialogs.agent.voice.hint": "La predeterminada és la veu d'{place}.",
  "dialogs.agent.voice.sample": "Reprodueix una mostra",
  "dialogs.agent.voice.sampleText": "Hola, soc {name}. Així sona la meva veu.",
  "dialogs.agent.skin": "Pell",
  "dialogs.agent.shirt": "Samarreta",
  "dialogs.agent.hairColor": "Color del cabell",
  "dialogs.agent.hairStyle": "Pentinat",
  "dialogs.agent.head": "Cap",
  "dialogs.agent.head.human": "Humà",
  "dialogs.agent.animal.cat": "Gat",
  "dialogs.agent.animal.dog": "Gos",
  "dialogs.agent.animal.fox": "Guineu",
  "dialogs.agent.animal.bear": "Ós",
  "dialogs.agent.animal.rabbit": "Conill",
  "dialogs.agent.animal.panda": "Panda",
  "dialogs.agent.animal.mouse": "Ratolí",
  "dialogs.agent.animal.pig": "Porc",
  "dialogs.agent.animal.raccoon": "Os rentador",
  "dialogs.agent.animal.owl": "Mussol",
  "dialogs.agent.animal.koala": "Coala",
  "dialogs.agent.animal.penguin": "Pingüí",
  "dialogs.agent.costume": "Disfressa",
  "dialogs.agent.costume.none": "Cap",
  "dialogs.agent.costume.doctor": "Metge",
  "dialogs.agent.costume.police": "Policia",
  "dialogs.agent.costume.firefighter": "Bomber",
  "dialogs.agent.costume.chef": "Xef",
  "dialogs.agent.costume.construction": "Treballador de la construcció",
  "dialogs.agent.costume.astronaut": "Astronauta",
  "dialogs.agent.hat": "Barret",
  "dialogs.agent.beard": "Barba",
  "dialogs.agent.accessory": "Accessori",
  "dialogs.agent.hairStyle.short": "Curt",
  "dialogs.agent.hairStyle.long": "Llarg",
  "dialogs.agent.hairStyle.ponytail": "Cua",
  "dialogs.agent.hairStyle.bun": "Monyo",
  "dialogs.agent.hairStyle.pigtails": "Cues",
  "dialogs.agent.hairStyle.curly": "Arrissat",
  "dialogs.agent.hairStyle.bald": "Calb",
  "dialogs.agent.hat.none": "Cap",
  "dialogs.agent.hat.cap": "Gorra",
  "dialogs.agent.hat.beanie": "Gorro de llana",
  "dialogs.agent.hat.bow": "Llaç",
  "dialogs.agent.hat.headband": "Cinta",
  "dialogs.agent.accessory.none": "Cap",
  "dialogs.agent.accessory.glasses": "Ulleres",
  "dialogs.agent.accessory.headphones": "Auriculars",
  "dialogs.agent.accessory.bowTie": "Corbatí",
  "dialogs.agent.accessory.tie": "Corbata",
  "dialogs.agent.accessory.earrings": "Arracades",
  "dialogs.agent.beard.none": "Cap",
  "dialogs.agent.beard.stubble": "Incipient",
  "dialogs.agent.beard.full": "Poblada",
  "dialogs.agent.beard.goatee": "Perilla",
  "dialogs.agent.beard.mustache": "Bigoti",
  "dialogs.agent.recent": "Recents",
  "dialogs.agent.manager": "Responsable",
  "dialogs.agent.managerTitle":
    "Només un propietari de l'oficina pot canviar el responsable.",
  "dialogs.agent.managerRestart":
    "En desar comença una conversa nova, i l'agent li traspassa la seva feina.",
  "dialogs.agent.managerNoRoomAccess": "{name} no té accés a aquesta sala.",
  "dialogs.agent.managerNoUser": "(cap membre assignat)",
  "dialogs.agent.managerUnowned": "(sense propietari)",
  "dialogs.agent.managerHint":
    "L’agent fa servir les connexions a proveïdors i les variables personals d’aquest membre. Les aplicacions que ha creat també passen a aquest membre, sense els secrets personals del responsable anterior. Consulta la pàgina Integracions.",
  "dialogs.agent.privileged": "Accés d'operador amb privilegis",
  "dialogs.agent.privilegedHint":
    "Permet a aquest agent actuar per tu a tota l’oficina: editar, moure i eliminar altres agents i dirigir les seves converses, gestionar sales, programacions i integracions, i publicar al xat de membres. Si ets propietari de l’oficina, també pot afegir membres i canviar la configuració de l’oficina. Actua com a si mateix, amb el teu accés.",
  "dialogs.agent.privilegedRestart":
    "En desar es reinicia la sessió de l'agent.",
  "dialogs.agent.access": "Accés",
  "dialogs.agent.access.chat": "Xat",
  "dialogs.agent.access.office": "Oficina",
  "dialogs.agent.access.folder": "Carpeta",
  "dialogs.agent.access.web": "Web",
  "dialogs.agent.access.standard": "Estàndard",
  "dialogs.agent.access.privileged": "Privilegiat",
  "dialogs.agent.access.chatHint": "Sense eines. Només respon al seu xat.",
  "dialogs.agent.access.officeHint":
    "Sense terminal ni fitxers. Pot enviar missatges a agents, treballar en tasques i obrir peticions.",
  "dialogs.agent.access.folderHint":
    "Oficina, més fitxers només a la seva pròpia carpeta.",
  "dialogs.agent.access.webHint":
    "Carpeta, més cerca i descàrrega web. Una pàgina web li pot demanar que enviï el que llegeix.",
  "dialogs.agent.access.standardHint":
    "Un terminal i totes les eines del seu motor.",
  "dialogs.agent.access.boundaryNote":
    "Amb un terminal, un agent pot llegir els tokens d'oficina d'altres agents. Només Xat, Oficina, Carpeta i Web limiten el que pot abastar.",
  "dialogs.agent.access.engineCannot":
    "Encara no disponible per a aquest motor o model",
  "dialogs.agent.access.codexModelCannot":
    "{model} no pot funcionar per sota d'Estàndard. Tria un altre model.",
  "dialogs.agent.access.codexNoModel":
    "Aquest compte no té cap model de Codex que funcioni per sota d'Estàndard. Fes servir una clau d'API d'OpenAI, Claude o OpenCode.",
  "dialogs.agent.access.roomHasNoFolder": "Aquesta sala no té carpeta",
  "dialogs.agent.roomFolderOnly":
    "Els teus agents treballen a la carpeta de la seva sala.",
  "dialogs.agent.access.aboveCeiling":
    "Per sobre del nivell d'agent més alt del paquet de permisos del responsable",
  "dialogs.agent.autoHandoff": "Traspàs automàtic",
  "dialogs.agent.autoHandoffHint":
    "Quan el context s'omple, l'agent escriu un resum i continua en una sessió nova. El xat es buida.",
  "dialogs.agent.autoHandoffTokens": "Traspassar en arribar a {input}k tokens",
  "dialogs.agent.autoHandoffTokensHint":
    "Un número més baix consumeix menys del teu pla.",
  "dialogs.agent.autoHandoffTokensError":
    "Introdueix un número de {min} a {max}.",
  "dialogs.agent.permission.ask": "Preguntar",
  "dialogs.agent.permission.bypassAll": "Ometre tots els permisos",
  "dialogs.agent.permission.bypassHint":
    "Les comprovacions de seguretat d'Isomux continuen actives en aquest mode.",
  "dialogs.agent.permission.codexUntrusted":
    "No fiable (preguntar a cada eina)",
  "dialogs.agent.permission.codexOnRequest":
    "A petició (el model pregunta quan ho necessita)",
  "dialogs.agent.permission.claudeAuto":
    "Auto (un classificador aprova les accions segures)",
  "dialogs.agent.permission.claudeDefault": "Per defecte (preguntar per a tot)",
  "dialogs.agent.permission.claudeAcceptEdits":
    "Acceptar les edicions (aprovar els canvis en fitxers)",
  "dialogs.agent.modelTier.free":
    "Gratis (el proveïdor pot fer servir el trànsit per entrenar)",
  "dialogs.agent.modelTier.payg": "Pagament per ús (crèdits d'OpenCode)",
  "dialogs.agent.modelTier.subscription": "Subscripció (OpenCode Go)",
  "dialogs.agent.memoryHint":
    "(fets duradors d'aquest agent; línies en brut; {size} / {cap})",
  "dialogs.agent.memoryTitle": "Memòria de l'agent",
  "dialogs.agent.memoryPlaceholder":
    "Alguna memòria rellevant per a aquest agent",
  "dialogs.agent.group.template": "Plantilla",
  "dialogs.agent.group.identity": "Identitat",
  "common.instructionsAndMemory": "Instruccions i memòria",
  "dialogs.agent.spawnPreviewHint":
    "L’ID de l’agent s’assignarà en crear-lo. Aquesta previsualització fa servir «new-agent».",
  "dialogs.agent.cwdHint": "La carpeta on l’agent comença a treballar.",
  "dialogs.agent.cwdHintWithShell":
    "La carpeta on l’agent comença a treballar. L’agent també pot accedir a fitxers fora d’aquesta carpeta.",
  "dialogs.agent.memoryStartsEmpty": "La memòria comença buida.",
  "dialogs.agent.group.engine": "Model i comportament",
  "dialogs.agent.group.workspace": "Espai de treball",
  "dialogs.agent.group.access": "Accés i ubicació",
  "dialogs.agent.group.restore": "Restaurar",
  "dialogs.agent.optional": "(opcional)",
  "dialogs.agent.customInstructionsHint":
    "Prompt de sistema personal per a aquest agent.",
  "dialogs.agent.showSystemPrompt": "Mostra el prompt de sistema complet",
  "dialogs.agent.systemPromptTitle": "Prompt de sistema complet",
  "dialogs.agent.systemPromptLoadFailed":
    "No s'ha pogut carregar el prompt de sistema.",
  "dialogs.agent.cronjobPromptTitle": "Prompt de la programació",
  "dialogs.agent.showCronjobPrompt": "Mostra el prompt de la programació",
  "dialogs.agent.helpTitle": "Ajuda",
  "dialogs.agent.showHelp": "Mostra l'ajuda",
  "dialogs.agent.customInstructionsPlaceholder":
    'p. ex. "Ets un especialista en backend. Escriu sempre tests."',
  "dialogs.agent.revive": "Reactiva un agent aturat",
  "dialogs.agent.reviving": "Reactivant…",
  "dialogs.agent.reviveFailed": "No s'ha pogut reactivar",
  "dialogs.agent.moveToRoom": "Moure a la sala",
  "dialogs.agent.invalidDirectory": "Directori no vàlid",
  "dialogs.agent.chooseAnotherFolder": "Tria un altre directori de treball.",
  "dialogs.agent.staleInstructions":
    "Les instruccions han canviat des que vas obrir això - torna a obrir el diàleg per editar la versió més recent.",
  "dialogs.agent.spawn": "Crea",

  "templates.moneyPlanner.label": "Planificador de finances",
  "templates.moneyPlanner.description":
    "Planifica despeses, estalvi, objectius i decisions financeres.",
  "templates.sideProjectBuilder.label": "Creador de projectes paral·lels",
  "templates.sideProjectBuilder.description":
    "Converteix una idea vaga en un producte petit que arriba a publicar-se.",
  "templates.healthNavigator.label": "Guia de salut",
  "templates.healthNavigator.description":
    "Organitza la informació de salut i prepara les consultes.",
  "templates.lifeCoach.label": "Coach de vida",
  "templates.lifeCoach.description":
    "Aclareix objectius, tria els passos següents i revisa el progrés.",
  "templates.researchAnalyst.label": "Analista de recerca",
  "templates.researchAnalyst.description":
    "Investiga preguntes i produeix informes a punt per decidir.",
  "templates.personalSiteBuilder.label": "Creador de llocs personals",
  "templates.personalSiteBuilder.description":
    "Dissenya, construeix i publica un lloc web personal.",
  "templates.cityGuide.label": "Guia de la ciutat",
  "templates.cityGuide.description":
    "Descobreix llocs i planifica segons com explores.",
  "templates.todoListAssistant.label": "Assistent de tasques pendents",
  "templates.todoListAssistant.description":
    "Converteix els compromisos en un sistema personal que continua sent útil.",
  "templates.codeReviewer.label": "Revisor de codi",
  "templates.codeReviewer.description":
    "Troba els defectes que importen i explica solucions precises.",
  "templates.relationshipAdvisor.label": "Conseller de relacions",
  "templates.relationshipAdvisor.description":
    "Pensa a fons la comunicació, les necessitats i els passos següents.",
  "templates.jobSearchCoach.label": "Coach de cerca de feina",
  "templates.jobSearchCoach.description":
    "Enfoca la cerca i millora les candidatures i les entrevistes.",
  "templates.tripPlanner.label": "Planificador de viatges",
  "templates.tripPlanner.description":
    "Construeix viatges pràctics segons els teus interessos i els teus límits.",
  // The API-call card (S5): what an agent's curl against the isomux API
  // did, in one line. A route's static label and the parameter-aware
  // sentence for the same call share a key when their English matches.
  "apiCall.membersChat.read": "Llegir el xat de membres",
  "apiCall.membersChat.post": "Publicar al xat de membres",
  "apiCall.membersChat.edit": "Editar un missatge del xat de membres",
  "apiCall.membersChat.delete": "Eliminar un missatge del xat de membres",
  "apiCall.membersChat.markRead": "Marcar el xat de membres com a llegit",
  "apiCall.roomChat.read": "Llegir xat de sala",
  "apiCall.roomChat.post": "Publicar al xat de sala",
  "apiCall.roomChat.pin": "Fixar al xat de sala",
  "apiCall.roomChat.thumbsUp": "Polze amunt al xat de sala",
  "apiCall.roomChat.edit": "Editar missatge del xat de sala",
  "apiCall.roomChat.delete": "Eliminar missatge del xat de sala",
  "apiCall.roomChat.markRead": "Marcar xat de sala com a llegit",
  "apiCall.roomChat.upload": "Pujar un fitxer al xat de sala",
  "apiCall.roomChat.getFile": "Obrir un fitxer del xat de sala",
  "apiCall.memberDms.list": "Llistar els xats 1:1",
  "apiCall.memberDms.read": "Llegir un xat 1:1",
  "apiCall.memberDms.post": "Publicar en un xat 1:1",
  "apiCall.memberDms.thumbsUp": "Marca m’agrada en un xat 1:1",
  "apiCall.memberDms.edit": "Editar un missatge d’un xat 1:1",
  "apiCall.memberDms.delete": "Eliminar un missatge d’un xat 1:1",
  "apiCall.memberDms.markRead": "Marcar un xat 1:1 com a llegit",
  "apiCall.memberDms.upload": "Pujar un fitxer al xat d'un membre",
  "apiCall.memberDms.getFile": "Obrir un fitxer del xat d'un membre",
  "apiCall.tasks.list": "Llistar tasques",
  "apiCall.tasks.create": "Crear tasca",
  "apiCall.tasks.claim": "Reclamar tasca",
  "apiCall.tasks.complete": "Completar tasca",
  "apiCall.tasks.update": "Actualitzar tasca",
  "apiCall.tasks.delete": "Eliminar tasca",
  "apiCall.pager.list": "Llistar avisos",
  "apiCall.pager.get": "Llegir avís",
  "apiCall.pager.raise": "Enviar avís",
  "apiCall.pager.ack": "Confirmar avís",
  "apiCall.pager.resolve": "Resoldre avís",
  "apiCall.asks.create": "Crear petició",
  "apiCall.asks.list": "Llistar peticions",
  "apiCall.asks.get": "Consultar petició",
  "apiCall.asks.getFile": "Llegir fitxer de la petició",
  "apiCall.asks.history": "Consultar peticions passades",
  "apiCall.asks.events": "Consultar el registre de peticions",
  "apiCall.asks.edit": "Editar petició",
  "apiCall.asks.delete": "Eliminar petició",
  "asks.title": "Peticions",
  "asks.reply": "Respon",
  "asks.dismiss": "Descarta",
  "asks.googleAsks": "Google pregunta abans d'enviar:",
  "asks.replyDefault": "fet",
  "asks.recommended": "Recomanada",
  "asks.link": "Petició",
  "asks.openLink": "Obre {page}",
  "asks.openSite": "Obre {site}",
  "asks.fromApp": "De l'app {app}",
  "asks.fromOffice": "De {name}",
  "asks.renewLink.button": "Torna a activar",
  "asks.renewLink.failed": "No s'ha pogut tornar a activar l'enllaç.",
  "asks.unknownEmail.address": "Adreça escrita: {email}",
  "asks.unknownEmail.create": "Crea el membre",
  "asks.unknownEmail.add": "Afegeix a un membre",
  "asks.discuss": "Comenta-ho al xat",
  "asks.copyId": "Copia l'ID de la petició",
  "asks.idCopied": "Copiat!",
  "asks.simplifyPending": "Esperant que l'agent reescrigui aquesta petició.",
  "asks.simplifyRequested": "Simplificació demanada",
  "asks.simplifyUndone": "Simplificació retirada",
  "asks.rewriteRequested": "Reescriptura demanada: {text}",
  "asks.tag.dismiss": "Descarta",
  "asks.tag.postpone": "Ajorna",
  "asks.tag.rewrite": "Reescriu",
  "asks.removeTag": "Treu l'etiqueta",
  "asks.suggest.file": "Converteix-la en tasca",
  "asks.suggest.circleBack": "Torna a preguntar:",
  "asks.suggest.simplify": "Escurça i simplifica",
  "asks.suggest.context": "Més context",
  "asks.suggest.visuals": "Fes servir elements visuals",
  "asks.suggest.answer": "Respon això:",
  "asks.automateAs.reply": "Respon i automatitza",
  "asks.automateAs.dismiss": "Descarta i automatitza",
  "asks.automateAs.postpone": "Ajorna i automatitza",
  "asks.automateAs.rewrite": "Reescriu i automatitza",
  "asks.automate.title": "Automatitza peticions com aquesta",
  "asks.automate.guide":
    "Demana a l'agent que gestioni automàticament les peticions similars. Explica quines peticions compten com a «similars» i quin procés de decisió ha de seguir.\n\nL'agent gestiona primer aquesta petició i després proposa una regla en aquesta petició perquè l'aprovis.",
  "asks.automate.close": "Tanca",
  "asks.automate.box": "Regla per a peticions com aquesta",
  "asks.automateLine": "Automatitza peticions com aquesta: {rule}",
  "asks.automateLineBare": "Automatitza peticions com aquesta",
  "asks.rule.writing": "Esperant que l'agent proposi la regla.",
  "asks.rule.changing": "Esperant que l'agent canviï la regla.",
  "asks.update.updating": "Actualitzant",
  "asks.update.stalled": "Encara sense actualitzar",
  "asks.update.stalledDetail": "Potser el xat de l'agent diu per què.",
  "asks.rule.changeBox": "Què cal canviar de la regla",
  "asks.rule.change": "Canvia",
  "asks.rule.decline": "No la desis",
  "asks.rule.changeAsked": "Canvi de la regla demanat: {text}",
  "asks.rule.declined": "Regla no desada",
  "asks.rule.declinedReason": "Regla no desada: {reason}",
  "asks.rule.saved": "Regla desada: {rule}",
  "asks.ruleOffer": "Regla suggerida per a {where}:",
  "asks.ruleWhere.agent": "les instruccions de {agent}",
  "asks.ruleWhere.room": "les instruccions de la sala {room}",
  "asks.ruleWhere.member": "les instruccions de {member}",
  "asks.ruleWhere.yours": "les teves instruccions",
  "asks.ruleSave.reply": "Respon i desa la regla",
  "asks.ruleSave.dismiss": "Descarta i desa la regla",
  "asks.ruleSave.postpone": "Ajorna i desa la regla",
  "asks.ruleChangeOpen": "Canvia la regla",
  "asks.rewriteHint": "Reescriure deixa la petició oberta.",
  "asks.textReplaced": "Text substituït.",
  "asks.postponed": "Ajornada",
  "asks.postponedNote": "Ajornada: {note}",
  "asks.showOriginal": "Mostra l'original",
  "asks.hideOriginal": "Amaga l'original",
  "asks.aboutPrefix": 'Sobre la teva petició "{question}": ',
  "asks.dismissed": "Descartada",
  "asks.dismissedReason": "Descartada: {reason}",
  "asks.filedAsTask": "Convertida en tasca {task}",
  "asks.filedAsTaskNote": "Convertida en tasca {task}: {note}",
  "asks.replied": "Resposta: {reply}",
  "asks.filedAsTaskPending": "Convertida en tasca",
  "asks.filedAsTaskPendingNote": "Convertida en tasca: {note}",
  "asks.undo": "Desfés",
  "asks.sendNow": "Envia ara",
  "asks.page.ringing": "Avisant",
  "asks.page.acked": "Confirmat",
  "asks.page.ackedBy": "Confirmat per {name}",
  "asks.page.ack": "Confirma",
  "asks.page.ackTitle": "Atura els avisos. La petició es queda oberta.",
  "asks.badge.one": "{count} petició",
  "asks.badge.other": "{count} peticions",
  "asks.answerFailed": "No enviat. {error}",
  "asks.answerWaits":
    "No hi ha connexió amb la teva oficina. La teva resposta s'enviarà quan torni.",
  "asks.empty": "No hi ha peticions obertes.",
  "asks.agentItem.permission": "Esperant un permís",
  "asks.agentItem.failed": "Ha fallat",
  "asks.agentItem.openChat": "Obre el xat",
  "asks.agentItem.dismissFailed": "No s’ha amagat. Torna-ho a provar.",
  "asks.loadFailed": "No s'han pogut carregar les peticions.",
  "asks.retry": "Torna-ho a provar",
  "asks.sort": "Ordena",
  "asks.sortAgent": "Ordena per agent",
  "asks.sortRoom": "Ordena per sala",
  "asks.sortPriority": "Ordena per prioritat",
  "asks.sortAge": "Ordena per antiguitat",
  "asks.sortDir": "Ordre",
  "asks.oldestFirst": "Les més antigues primer",
  "asks.newestFirst": "Les més noves primer",
  "asks.p0First": "P0 primer",
  "asks.p4First": "P4 primer",
  "asks.roomOrder": "Ordre de les sales",
  "asks.roomReverse": "Ordre invers de les sales",
  "asks.filteredEmpty": "Cap petició oberta coincideix amb aquests filtres.",
  "asks.showAll": "Mostra-ho tot",
  "asks.member": "Membre",
  "asks.memberMine": "Jo",
  "asks.memberAll": "Tots els membres",
  "asks.agentAll": "Tots els agents",
  "asks.forMember": "Per a {member}",
  "asks.alsoFor": "També per a {members}",
  "asks.forRoom": "Per a tothom a {room}",
  "asks.chip": "petició: {words}",
  "asks.openAsk": "Obre la petició {id}",
  "asks.action.apply": "Aplica",
  "asks.action.button.signInLink": "Crea l'enllaç",
  "asks.action.button.memberEmail": "Defineix el correu",
  "asks.action.button.memberEmailRemove": "Elimina el correu",
  "asks.action.button.apiToken": "Crea el token",
  "asks.action.button.memberSessions": "Tanca la sessió a tot arreu",
  "asks.action.button.sessionRevoke": "Revoca la sessió",
  "asks.action.button.signInLinksRevoke": "Revoca els enllaços",
  "asks.action.button.apiTokenRevoke": "Revoca el token",
  "asks.action.button.secretDelete": "Elimina el secret",
  "asks.action.button.routeDelete": "Desconnecta el xat",
  "asks.action.button.pushOff": "Desactiva",
  "asks.action.button.roomGrant": "Dona accés",
  "asks.action.button.roomRemove": "Treu l'accés",
  "asks.action.button.makeOwner": "Fes-lo propietari",
  "asks.action.button.makeMember": "Fes-lo membre",
  "asks.action.button.companyAccountRemove": "Desconnecta el compte d'empresa",
  "asks.action.button.memberRemove": "Treu el membre",
  "asks.action.button.memberRestore": "Restaura el membre",
  "asks.action.button.memberPurge": "Esborra el membre",
  "asks.action.button.osUserOn": "Activa l'usuari del sistema",
  "asks.action.button.osUserOff": "Desactiva l'usuari del sistema",
  "asks.action.button.instructionsLine": "Afegeix la línia",
  "asks.step.officeServer": "Oficina",
  "asks.step.others": "Només {member} pot fer aquest pas.",
  "asks.step.othersUnknown":
    "Només el membre d’aquesta petició pot fer aquest pas.",
  "asks.action.self": "És l'agent que ho demana.",
  "asks.action.gone": "Ja no pots accedir a aquest agent.",
  "asks.action.whatsappNoMatch":
    "Cap xat de WhatsApp no coincideix amb {name}. Digues a l'agent el número de telèfon del contacte.",
  "asks.action.whatsappManager":
    "{member} gestiona aquest agent. Els membres que el poden obrir poden llegir aquest xat.",
  "asks.action.whatsappOtherMember":
    "Només {member} pot triar el xat i aplicar.",
  "asks.action.discordNoMatch":
    "Cap dels teus bots de Discord no veu un lloc que coincideixi amb {name}.",
  "asks.action.discordPlacePrompt": "Tria un lloc",
  "asks.action.discordManager":
    "{member} gestiona aquest agent. Els membres que el poden obrir poden llegir els missatges d'aquest lloc.",
  "asks.action.discordOtherMember":
    "Només {member} pot triar el lloc i aplicar.",
  "asks.action.telegramNoMatch":
    "El teu bot de Telegram no ha vist cap xat que coincideixi amb {name}. Primer escriu al bot en aquest xat.",
  "asks.action.telegramChatPrompt": "Tria un xat",
  "asks.action.telegramManager":
    "{member} gestiona aquest agent. Els membres que el poden obrir poden llegir els missatges d'aquest xat.",
  "asks.action.telegramOtherMember":
    "Només {member} pot triar el xat i aplicar.",
  "asks.action.routeName": "{app}: {name}",
  "asks.action.routeGone": "Aquest xat ja no està connectat.",
  "asks.action.routeUnread": "No s'ha pogut carregar aquest xat.",
  "asks.action.routeDeleteHint": "{agent} ja no hi podrà llegir ni escriure.",
  "asks.action.routesLost": "També desconnecta aquests xats: {routes}.",
  "asks.action.routesLostUnread": "També en desconnecta tots els xats.",
  "asks.action.providerSignIn": "Inici de sessió",
  "asks.action.providerCloud": "Bedrock o Vertex AI",
  "asks.action.providerNext.signIn":
    "Després, els teus agents de {provider} faran servir el teu inici de sessió.",
  "asks.action.providerNext.key":
    "Després, els teus agents de {provider} faran servir la teva clau d'API.",
  "asks.action.providerNext.cloud":
    "Després, els teus agents de {provider} faran servir la teva configuració de Bedrock o Vertex AI.",
  "asks.action.providerNext.officeSignIn":
    "Després, els teus agents de {provider} faran servir l'inici de sessió de l'oficina.",
  "asks.action.providerNext.officeKey":
    "Després, els teus agents de {provider} faran servir la clau d'API de l'oficina.",
  "asks.action.providerNext.officeCloud":
    "Després, els teus agents de {provider} faran servir la configuració de Bedrock o Vertex AI de l'oficina.",
  "asks.action.providerNext.variable":
    "Després, els teus agents de {provider} faran servir la clau d'API de Variables o Secrets.",
  "asks.action.providerUnused": "Els teus agents no ho fan servir ara.",
  "asks.action.providerNone":
    "Després, els teus agents de {provider} deixaran de funcionar fins que tornis a iniciar sessió.",
  "asks.action.providerUnknown":
    "No s'ha pogut comprovar què faran servir després els teus agents de {provider}.",
  "asks.action.providerOthers":
    "Els agents d'altres membres que ho fan servir poden deixar de funcionar.",
  "asks.action.pushPrompt": "Tria un dispositiu",
  "asks.action.pushNoMatch": "Cap dels teus dispositius coincideix amb {name}.",
  "asks.action.pushUnread": "No s'han pogut llegir els teus dispositius.",
  "asks.action.roomTabs": "Les teves pestanyes de sales",
  "asks.action.roomTabsGone":
    "Aquestes sales ja no són a la teva barra de pestanyes.",
  "asks.action.routeOtherMember": "Només {member} pot aplicar.",
  "asks.action.emailSignInOff":
    "Els codis per correu deixen de funcionar. Els dispositius amb la sessió iniciada la mantenen.",
  "asks.action.mailCheck":
    "Si un valor és incorrecte, l'oficina no pot enviar correu. Després del canvi, envia un correu de prova a Configuració → Oficina → Correu.",
  "asks.action.mailRemove":
    "No s'envien codis ni enllaços d'inici de sessió per correu fins que tornis a configurar el correu des del principi.",
  "asks.action.companyOnlyOff":
    "Els membres sense compte d'empresa poden tornar a iniciar la sessió amb enllaços i codis per correu.",
  "asks.action.companyNone": "Cap",
  "asks.action.companyOwnersGroup": "Grup de propietaris",
  "asks.action.companyOwnersGroupNote":
    "Les persones del grup de propietaris passen a ser propietàries.",
  "asks.action.companyNewRooms": "Sales dels membres nous",
  "asks.action.companyNewAccess": "Accés dels membres nous",
  "asks.action.companyGroupsAdded": "Grups afegits: {names}",
  "asks.action.companyGroupsRemoved": "Grups trets: {names}",
  "asks.action.companyRoomsAdded": "Sales afegides: {names}",
  "asks.action.companyRoomsRemoved": "Sales tretes: {names}",
  "asks.action.companyDisconnect":
    "El teu proveïdor ja no decideix si {name} pot entrar. Inicia la sessió amb enllaços i codis per correu.",
  "asks.action.companyDisconnectYou":
    "El teu proveïdor ja no decideix si pots entrar. Inicies la sessió amb enllaços i codis per correu.",
  "asks.action.companyMarkNoAccount":
    "{name} no té cap compte d'empresa connectat. Inicia la sessió amb enllaços i codis per correu, i el teu proveïdor no decideix si pot entrar.",
  "asks.action.companyMarkNoAccountYou":
    "No tens cap compte d'empresa connectat. Inicies la sessió amb enllaços i codis per correu, i el teu proveïdor no decideix si pots entrar.",
  "asks.action.companyDraft":
    "El proveïdor té valors nous que no s'utilitzen. Primer utilitza'ls o descarta'ls a Configuració → Oficina → Inici de sessió.",
  "asks.action.companyDraftOff":
    "El proveïdor té valors nous que no s'utilitzen. Per utilitzar-los, activa l'inici de sessió d'empresa a Configuració → Oficina → Inici de sessió.",
  "asks.action.companyAutoOff":
    "Les persones noves esperen a Configuració → Oficina → Inici de sessió fins que un propietari les deixi entrar.",
  "asks.action.companyOwnersToo":
    "Qui hi és també ha de ser en un grup que pugui iniciar la sessió.",
  "asks.action.companyChanged":
    "Aquesta configuració ha canviat. La targeta mostra ara la nova.",
  "asks.action.browserMembers": "Membres que tries",
  "asks.action.browserAgentsNow": "Agents: {agents}",
  "asks.action.browserOthers":
    "Els agents d'altres membres poden actuar en nom teu en aquest navegador.",
  "asks.action.browserTabs":
    "Els agents obren pestanyes amb les teves sessions iniciades, sense preguntar-te.",
  "asks.action.browserOffline":
    "Aquest navegador està sense connexió. Obre'l per aplicar.",
  "asks.action.browserGone": "Aquest navegador ja no està vinculat.",
  "asks.action.memberGone": "Aquest membre ja no és a l'oficina.",
  "asks.action.osUser.noRun":
    "Aquesta oficina no pot fer aquest canvi des de la targeta.",
  "asks.action.osUser.hasOne":
    "Aquest membre té un usuari del sistema. Desactiva'l primer.",
  "asks.action.osUser.movedIn":
    "L'usuari del sistema d'aquest membre encara no està configurat en aquesta màquina. Desactivar-lo esborra els fitxers seus que hagin arribat amb un trasllat de l'oficina, així que la targeta no ho pot fer.",
  "asks.action.osUser.offHint":
    "Els seus agents tornaran a executar-se com l'usuari del sistema de l'oficina. Els xats i els inicis de sessió dels seus agents tornen.",
  "asks.action.osUser.offShared": "{name} es queda com està per a {members}.",
  "asks.action.roomGranted": "Accés",
  "asks.action.roomRemoved": "Sense accés",
  "asks.action.roomGrantHint": "Pot veure aquesta sala i treballar-hi.",
  "asks.action.roomRemoveHint": "Ja no pot veure aquesta sala.",
  "asks.action.roleOwner": "Propietari de l'oficina",
  "asks.action.roleMember": "Membre",
  "asks.action.roleMemberHint":
    "Només pot accedir a les sales que un propietari de l'oficina permet.",
  "asks.action.manager":
    "Aquest membre gestiona l'agent que ho demana, així que l'agent també obté aquest accés.",
  "asks.action.selfDemote": "Deixaràs de ser propietari de l'oficina.",
  "asks.action.on": "Activat",
  "asks.action.off": "Desactivat",
  "asks.action.packNone": "Sense paquet de permisos",
  "asks.action.packCeiling": "Paquet de permisos: agents fins a {stop}",
  "asks.action.yourPreferences": "Les teves preferències",
  "asks.action.instructionsAgent": "Instruccions de {agent}",
  "asks.action.instructionsRoom":
    "Instruccions de la sala {room}, per a tots els seus agents",
  "asks.action.instructionsMember":
    "Instruccions de {member}, per a tots els seus agents",
  "asks.action.notSet": "Sense triar",
  "asks.action.officeDefault": "Predeterminat de l'oficina",
  "asks.action.alertsStop":
    "El seu so i les seves notificacions push també s'aturen.",
  "asks.action.notifOn": "El seu so també s'activa.",
  "asks.action.allRooms.name": "Totes les teves sales",
  "asks.action.allRooms.shown": "Mostrades",
  "asks.action.allRooms.tucked": "Recollides",
  "asks.action.allRooms.tuckedOff": "Sense recollir",
  "asks.action.allRooms.soundOn": "So activat",
  "asks.action.allRooms.soundOff": "So desactivat",
  "asks.action.allRooms.pushOn": "Push activat",
  "asks.action.allRooms.pushOff": "Push desactivat",
  "asks.action.allRooms.change": "Canvien: {rooms}.",
  "asks.action.allRooms.alertsStop":
    "El seu so i les seves notificacions push també s'aturen.",
  "asks.action.allRooms.pushStops":
    "Les seves notificacions push també s'aturen.",
  "asks.action.allRooms.soundToo": "El seu so també s'activa.",
  "asks.action.allRooms.soundStays": "El seu so continua activat.",
  "asks.action.allRooms.left":
    "Amagades o recollides, així que continuen desactivades: {rooms}.",
  "asks.action.allRooms.hidden": "Continuen amagades: {rooms}.",
  "asks.action.allRooms.backTucked":
    "Recollides al final de la barra de pestanyes: {rooms}.",
  "asks.action.backupHolds":
    "Una còpia de seguretat conté els xats i l'historial de totes les sales. Els secrets desats i els inicis de sessió en queden fora.",
  "asks.action.backupDefaultFolder": "Carpeta per defecte",
  "asks.action.roomGone": "Aquesta sala ja no és a l'oficina.",
  "asks.action.signInLink": "Nou enllaç d'inici de sessió",
  "asks.action.memberEmailTo": "Correu d'inici de sessió: {email}",
  "asks.action.memberEmailHintNew":
    "La pàgina d'inici de sessió fa entrar qui llegeixi el correu d'aquesta adreça.",
  "asks.action.memberEmailHintConfirm":
    "Isomux envia un enllaç de confirmació a aquesta adreça.",
  "asks.action.signInLinkHint":
    "L'enllaç apareix aquí. El seu enllaç anterior sense fer servir deixa de funcionar.",
  "asks.action.signInLinkHintSelf":
    "L'enllaç apareix aquí. El teu enllaç anterior sense fer servir deixa de funcionar.",
  "asks.action.devicesSignedIn.one": "Sessió iniciada en {count} dispositiu",
  "asks.action.devicesSignedIn.other": "Sessió iniciada en {count} dispositius",
  "asks.action.signedOut": "Sessió tancada",
  "asks.action.signOutHint": "A tots els dispositius.",
  "asks.action.signsYouOut": "També tanca la teva sessió aquí.",
  "asks.action.unusedLinks.one":
    "{count} enllaç d'inici de sessió sense fer servir",
  "asks.action.unusedLinks.other":
    "{count} enllaços d'inici de sessió sense fer servir",
  "asks.action.linksTakenBack": "Cap enllaç sense fer servir",
  "asks.action.linkExpiresAt": "Caduca el {time}",
  "asks.action.linkExpiredAt": "Ha caducat el {time}",
  "asks.action.linkExtended": "Caduca d'aquí a 3 dies",
  "asks.action.linkExtendHint": "L'enllaç no canvia.",
  "asks.action.linkGone":
    "Aquest enllaç d'inici de sessió s'ha fet servir, s'ha substituït o s'ha retirat.",
  "asks.action.tokenExpires": "Caduca als {days} dies",
  "asks.action.tokenNeverExpires": "No caduca",
  "asks.action.tokenHint": "El token apareix aquí una vegada.",
  "asks.action.sessionOwner": "És de {member}",
  "asks.action.sessionTimes":
    "Vista per última vegada {lastSeen}. Creada {created}.",
  "asks.action.tokenOwner": "És de {member}",
  "asks.action.tokenRevokeHint":
    "Els scripts que fan servir aquest token deixen de funcionar.",
  "asks.action.secretOwner": "És de {member}",
  "asks.action.secretUsedBy": "El fan servir: {users}",
  "asks.action.secretUsedByPart":
    "El fan servir: {users}. No s'ha pogut comprovar si hi ha altres usos.",
  "asks.action.secretUnused":
    "No el fa servir cap app, servidor MCP ni enllaç a incidències de GitHub.",
  "asks.action.secretUseUnread": "No s'ha pogut comprovar què el fa servir.",
  "asks.action.secretUser.app": "{name} (app)",
  "asks.action.secretUser.mcpServer": "{name} (servidor MCP)",
  "asks.action.secretUser.room": "{name} (incidències de GitHub)",
  "asks.action.secretHint.self":
    "Els teus agents ja no el podran fer servir. Això no es pot desfer.",
  "asks.action.secretHint.member":
    "Els agents de {member} ja no el podran fer servir. Això no es pot desfer.",
  "asks.action.secretHint.office":
    "Els agents de l'oficina ja no el podran fer servir. Això no es pot desfer.",
  "asks.action.accessNoAddress": "Cap",
  "asks.action.accessRestart":
    "S'aplica quan reiniciïs Isomux. Aplicar no el reinicia.",
  "asks.action.removePasses":
    "Els seus agents, apps, programacions i webhooks passen al propietari de l'oficina més antic.",
  "asks.action.removesYou": "Això t'elimina i tanca la teva sessió.",
  "asks.action.restoreKeepsAgents":
    "Els seus agents, apps, programacions i webhooks es queden amb {heir}.",
  "asks.action.notRemoved": "Aquest membre ja no és a Membres eliminats.",
  "asks.action.olderThanDays.one": "De més de {count} dia",
  "asks.action.olderThanDays.other": "De més de {count} dies",
  "asks.result.signInLink": "Enllaç d'inici de sessió",
  "asks.result.sendSignInLink":
    "Envia'l a {member}. És d'un sol ús: obrir-lo al seu dispositiu hi inicia la sessió. La URL es mostra un cop - copia-la ara.",
  "asks.result.apiToken": "Token d'API {name}",
  "asks.result.commandRun": "Executat des de la petició",
  "asks.result.answeredFirst":
    "{member} ha respost primer. La teva resposta no s'ha enviat.",
  "asks.result.gmailDraft": "L'esborrany és a Gmail. Envia'l allà.",
  "asks.result.gmailDraft.open": "Obre a Gmail",
  "asks.viewInInbox": "Mostra a la safata d'entrada",
  "asks.pinnedMissing": "No pots veure aquesta petició, o no existeix.",
  "asks.stillOpen": "Encara oberta",
  "asks.answeredBy": "Resposta de {member}",
  "asks.closedWithdrawn": "Retirada per l'agent",
  "asks.closedWithdrawnApp": "Retirada per l'app {app}",
  "asks.closedDone": "Tancada: el pas està fet",
  "asks.closedSaved": "Secret desat",
  "asks.closedDeclined": "Petició de secret rebutjada",
  "asks.closedSudoRan": "S'ha executat com a root",
  "asks.closedSudoDeclined": "Sol·licitud sudo rebutjada",
  "asks.closedComputerSession": "Permesa fins a reiniciar",
  "asks.closedComputerAlways": "Permesa sempre",
  "asks.closedComputerDeny": "Denegada",
  "asks.closedComputerAtComputerSession":
    "Permesa fins a reiniciar, a l'ordinador",
  "asks.closedComputerAtComputerAlways": "Permesa sempre, a l'ordinador",
  "asks.closedComputerAtComputerDeny": "Denegada a l'ordinador",
  "asks.closedComputerExpired":
    "Tancada després de 15 minuts: respon a l'ordinador",
  "asks.closedComputerOffline": "Tancada: l'ordinador s'ha desconnectat",
  "asks.closedSudoRefused": "Tancada: sudo ha rebutjat tots els intents",
  "asks.closedAgentRemoved": "Tancada: s'ha eliminat l'agent",
  "apiCall.tasks.listOpen": "Llistar tasques obertes",
  "apiCall.tasks.listByIds": "Llistar tasques per id",
  "apiCall.tasks.listOpenGlobal":
    "Llistar tasques obertes (només les globals de l'oficina)",
  "apiCall.tasks.listOpenInRoom": "Llistar tasques obertes d'una sala",
  "apiCall.tasks.listAll": "Llistar totes les tasques",
  "apiCall.tasks.listAllGlobal":
    "Llistar totes les tasques (només les globals de l'oficina)",
  "apiCall.tasks.listAllInRoom": "Llistar totes les tasques d'una sala",
  "apiCall.tasks.listStatus": "Llistar tasques amb estat {status}",
  "apiCall.tasks.listStatusGlobal":
    "Llistar tasques amb estat {status} (només les globals de l'oficina)",
  "apiCall.tasks.listStatusInRoom":
    "Llistar tasques amb estat {status} d'una sala",
  "apiCall.tasks.createTitled": "Crear tasca: {title}",
  "apiCall.tasks.createPlain": "Crear una tasca",
  "apiCall.tasks.updateOne": "Actualitzar la tasca {task}",
  "apiCall.tasks.deleteOne": "Eliminar la tasca {task}",
  "apiCall.tasks.readOne": "Llegir la tasca {task}",
  "apiCall.tasks.claimFor": "Reclamar la tasca {task} per a {assignee}",
  "apiCall.tasks.claimOne": "Reclamar la tasca {task}",
  "apiCall.tasks.markDone": "Marcar la tasca {task} com a feta",
  "apiCall.agents.list": "Llistar els agents de l'oficina",
  "apiCall.backends.listModels": "Llistar els models d'un motor",
  "apiCall.agents.listKilled": "Llistar els agents eliminats",
  "apiCall.agents.listWithBackRooms":
    "Llistar els agents de l'oficina, rebotigues incloses",
  "apiCall.agents.listInvalidBack":
    "Llistar agents (filtre de rebotiga no vàlid)",
  "apiCall.agents.listInvalidFilter":
    "Llistar agents (filtre d'eliminats no vàlid)",
  "apiCall.agents.avatar": "Obtenir l'avatar d'un agent",
  "apiCall.agents.sendMessage": "Enviar un missatge a un agent",
  "apiCall.agents.sendMessageTo": "Enviar un missatge a {who}",
  "apiCall.agents.steerMessage": "Enviar un missatge a {who} a mig torn",
  "apiCall.agents.scheduleMessage": "Programar un missatge per a {who}",
  "apiCall.agents.spawn": "Crear un agent nou",
  "apiCall.agents.spawnNamed": "Crear l'agent {name}",
  "apiCall.agents.editSettings": "Editar la configuració de {who}",
  "apiCall.agents.remove": "Eliminar l'agent {who}",
  "apiCall.agents.handoff": "Traspassar a una sessió nova",
  "apiCall.agents.handoffFor": "Traspassar {who} a una sessió nova",
  "apiCall.agents.runCommand": "Executar una ordre en un agent",
  "apiCall.agents.runCommandOn": "Executar {command} a {who}",
  "apiCall.agents.scheduledList": "Llistar els missatges programats",
  "apiCall.agents.scheduledListFor":
    "Llistar els missatges programats que {who} té per enviar",
  "apiCall.agents.scheduledCancel": "Cancel·lar un missatge programat",
  "apiCall.agents.scheduledCancelFor":
    "Cancel·lar un dels missatges programats de {who}",
  "apiCall.agents.shareFile": "Compartir un fitxer al xat",
  "apiCall.agents.shareFileDetail": "Compartir un fitxer al xat",
  "apiCall.agents.previewUrl": "Capturar una pàgina al xat",
  "apiCall.agents.previewUrlDetail": "Capturar una pàgina al xat",
  "apiCall.browser.unpairOne": "Desvincular un navegador",
  "apiCall.browser.download": "Baixar l’extensió del navegador",
  "apiCall.browser.list": "Veure els navegadors vinculats",
  "apiCall.browser.pair": "Crear un codi de vinculació de navegador",
  "apiCall.browser.unpairAll": "Desvincular tots els navegadors",
  "apiCall.browser.reload": "Tornar a carregar l’extensió d’un navegador",
  "apiCall.agents.browser": "Utilitzar el navegador",
  "apiCall.agents.browserDetail": "Utilitzar el navegador",
  "apiCall.agents.computer": "Fer servir l'ordinador",
  "apiCall.agents.computerDetail": "Fer servir l'ordinador",
  "apiCall.computer.unpairOne": "Desvincular un ordinador",
  "apiCall.computer.download": "Baixar l’acompanyant per a Windows",
  "apiCall.computer.downloadMac": "Baixar l’acompanyant per a Mac",
  "apiCall.computer.list": "Veure els ordinadors vinculats",
  "apiCall.computer.pair": "Crear una clau de vinculació d’ordinador",
  "apiCall.agents.showDiff": "Mostrar un diff al xat",
  "apiCall.agents.showDiffDetail": "Mostrar un diff al xat",
  "apiCall.agents.offerFile": "Oferir un fitxer a l'editor",
  "apiCall.agents.offerFileDetail": "Oferir un fitxer a l'editor",
  "apiCall.agents.suggestCommand": "Suggerir una ordre de terminal",
  "apiCall.agents.suggestCommandDetail": "Suggerir una ordre de terminal",
  "apiCall.agents.endCall": "Finalitzar la trucada",
  "apiCall.agents.requestSecret": "Demanar un secret",
  "apiCall.agents.requestSudo": "Demanar executar una ordre com a root",
  "apiCall.agents.context": "Consultar l'ús del context",
  "apiCall.agents.subscription": "Consultar l'ús de la subscripció",
  "apiCall.agents.logsSearch": "Cercar als registres de conversa",
  "apiCall.agents.logsSearchFor": 'Cercar "{query}" als registres de {who}',
  "apiCall.agents.logsAround":
    "Llegir al voltant d'una entrada als registres de {who}",
  "apiCall.agents.logsSession": "Llegir una sessió dels registres de {who}",
  "apiCall.agents.logsList": "Llistar les sessions dels registres de {who}",
  "apiCall.agents.instructions": "Llegir les instruccions de l'agent",
  "apiCall.agentReference.read": "Llegir la referència de l'API de l'oficina",
  "apiCall.agentReference.readPage":
    "Llegir la referència de l'API de l'oficina: {page}",
  "apiCall.agents.systemPrompt": "Llegir el prompt de sistema de l'agent",
  "apiCall.agents.clearConversation": "Esborrar la conversa de {who}",
  "apiCall.agents.flushQueue": "Buidar ara la cua de {who}",
  "apiCall.agents.interrupt": "Interrompre {who}",
  "apiCall.agents.resume": "Reprendre una sessió de {who}",
  "apiCall.agents.sessions": "Llistar les sessions de {who}",
  "apiCall.agents.terminal": "Llegir la sortida del terminal",
  "apiCall.agents.terminalFor": "Llegir el terminal de {who}",
  "apiCall.agents.move": "Moure {who}",
  "apiCall.agents.setManager": "Canviar el responsable de {who}",
  "apiCall.agents.revive": "Reviure {who}",
  "apiCall.agents.cancelQueued": "Cancel·lar un missatge en cua per a {who}",
  "apiCall.agents.readQueue": "Llistar els missatges en cua per a {who}",
  "apiCall.agents.editMessage": "Editar un missatge del xat de {who}",
  "apiCall.agents.setTopic": "Canviar el tema d'un agent",
  "apiCall.agents.regenerateTopic": "Escriure un tema nou per a un agent",
  "apiCall.apiTokens.list": "Llistar els tokens d'API",
  "apiCall.apiTokens.create": "Crear un token d'API",
  "apiCall.apiTokens.revoke": "Revocar un token d'API",
  "apiCall.providerAccounts.check": "Consultar els comptes de proveïdor",
  "apiCall.openCode.status": "Consultar OpenCode",
  "apiCall.providerAccounts.signInStart":
    "Començar l'inici de sessió amb el proveïdor",
  "apiCall.providerAccounts.signInCancel":
    "Cancel·lar l'inici de sessió amb el proveïdor",
  "apiCall.providerAccounts.signOut":
    "Tancar la sessió del compte de proveïdor",
  "apiCall.providerAccounts.setApiKey":
    "Desar una clau d'API d'un proveïdor de models",
  "apiCall.providerAccounts.removeApiKey":
    "Treure una clau d'API d'un proveïdor de models",
  "apiCall.providerAccounts.setCloud":
    "Configurar un proveïdor de núvol per a Claude",
  "apiCall.providerAccounts.removeCloud":
    "Treure un proveïdor de núvol de Claude",
  "apiCall.providerAccounts.refresh": "Actualitzar els comptes de proveïdor",
  "apiCall.providerAccounts.signInCode":
    "Enviar el codi d'inici de sessió del proveïdor",
  "apiCall.users.readMemberPrompt": "Llegeix les instruccions del membre",
  "apiCall.users.updatePrompt": "Edita les instruccions del membre",
  "apiCall.office.readSettings": "Llegir la configuració de l'oficina",
  "apiCall.office.readMemberUsageStatus": "Llegir l'estat de l'ús dels membres",
  "apiCall.office.saveSettings": "Canviar la configuració de l'oficina",
  "apiCall.office.readInstructions": "Llegir les instruccions de l'oficina",
  "apiCall.office.saveInstructions": "Canviar les instruccions de l'oficina",
  "apiCall.office.readEnterprise": "Llegeix el contracte Enterprise",
  "apiCall.office.setEnterprise": "Activa o desactiva el contracte Enterprise",
  "apiCall.office.setEnterpriseSecret": "Desa el secret Enterprise",
  "apiCall.office.checkEnterprise": "Comprova les places Enterprise",
  "apiCall.office.lockdown": "Bloquejar l'oficina",
  "apiCall.office.restart": "Reiniciar l'oficina",
  "apiCall.office.checkForRelease": "Buscar una versió nova",
  "apiCall.office.startExport": "Iniciar una exportació de l'oficina",
  "apiCall.office.exportStatus": "Comprovar una exportació de l'oficina",
  "apiCall.office.getMove": "Comprovar el trasllat de l'oficina",
  "apiCall.office.cancelMove": "Cancel·lar el trasllat de l'oficina",
  "apiCall.office.getMoveIn": "Comprovar el trasllat a aquesta oficina",
  "apiCall.office.rerunMoveInPreflight": "Comprovar de nou l'oficina antiga",
  "apiCall.office.copyMoveInLive":
    "Copiar de nou l'oficina antiga mentre funciona",
  "apiCall.office.retryMoveIn": "Copiar de nou l'oficina antiga",
  "apiCall.office.cancelMoveIn": "Cancel·lar el trasllat a aquesta oficina",
  "apiCall.rooms.readInstructions": "Llegir les instruccions de la sala",
  "apiCall.githubSync.get": "Llegir l'enllaç de GitHub d'una sala",
  "apiCall.githubSync.set": "Enllaçar una sala amb un repositori de GitHub",
  "apiCall.githubSync.delete": "Desenllaçar una sala de GitHub",
  "apiCall.rooms.saveInstructions": "Canviar les instruccions de la sala",
  "apiCall.agents.saveInstructions": "Canviar les instruccions de l'agent",
  "apiCall.users.read": "Llegir el perfil del membre",
  "apiCall.users.readOsUser": "Llegir l'usuari del sistema propi del membre",
  "apiCall.users.readInstructions": "Llegir les instruccions del membre",
  "apiCall.users.readSessions": "Llegir les sessions del membre",
  "apiCall.users.readSignInLinks":
    "Llegir els enllaços d'inici de sessió del membre",
  "apiCall.users.saveInstructions": "Canviar les instruccions del membre",
  "apiCall.users.readPinned": "Llegir la llista de fixats del membre",
  "apiCall.users.readRecordingWords":
    "Llegir les paraules del mode d'enregistrament d'un membre",
  "apiCall.users.savePinned": "Canviar la llista de fixats del membre",
  "apiCall.cronjobs.readInstructions":
    "Llegir les instruccions de les programacions",
  "apiCall.cronjobs.saveInstructions":
    "Canviar les instruccions de les programacions",
  "apiCall.users.create": "Crear un membre",
  "apiCall.users.createNamed": "Crear el membre {name}",
  "apiCall.users.rename": "Canviar el nom d'un membre",
  "apiCall.users.renameNamed": "Canviar el nom del membre a {name}",
  "apiCall.env.readUser": "Llegir l'entorn gestionat",
  "apiCall.env.saveUser": "Desar l'entorn gestionat",
  "apiCall.env.readOffice": "Llegir l'entorn de l'oficina",
  "apiCall.env.saveOffice": "Desar l'entorn de l'oficina",
  "apiCall.env.namesUser": "Llistar els noms de les variables d'un membre",
  "apiCall.env.setUser": "Desar una variable",
  "apiCall.env.removeUser": "Suprimir una variable",
  "apiCall.copySetup.get": "Veure el que falta a la còpia de l'oficina",
  "apiCall.copySetup.skip": "Ometre un element de la còpia de l'oficina",
  "apiCall.env.namesOffice": "Llistar els noms de les variables de l'oficina",
  "apiCall.env.setOffice": "Desar una variable de l'oficina",
  "apiCall.env.removeOffice": "Suprimir una variable de l'oficina",
  "apiCall.secrets.reissue": "Nou substitut per a un secret",
  "apiCall.secrets.test": "Provar un secret",
  "apiCall.officeSecrets.reissue": "Nou substitut per a un secret de l'oficina",
  "apiCall.officeSecrets.test": "Provar un secret de l'oficina",
  "apiCall.mcpServers.test": "Provar un servidor MCP",
  "apiCall.officeMcpServers.test": "Provar un servidor MCP de l'oficina",
  "apiCall.secrets.list": "Llistar els meus secrets",
  "apiCall.secrets.create": "Desar un secret",
  "apiCall.secrets.rotate": "Substituir el valor d'un secret",
  "apiCall.secrets.update": "Editar un secret",
  "apiCall.secrets.delete": "Suprimir un secret",
  "apiCall.officeSecrets.list": "Llistar els secrets de l'oficina",
  "apiCall.officeSecrets.create": "Desar un secret de l'oficina",
  "apiCall.officeSecrets.rotate":
    "Substituir el valor d'un secret de l'oficina",
  "apiCall.officeSecrets.update": "Editar un secret de l'oficina",
  "apiCall.officeSecrets.delete": "Suprimir un secret de l'oficina",
  "apiCall.mcpServers.list": "Llistar els meus servidors MCP",
  "apiCall.mcpServers.create": "Afegir un servidor MCP",
  "apiCall.mcpServers.update": "Editar un servidor MCP",
  "apiCall.mcpServers.delete": "Suprimir un servidor MCP",
  "apiCall.officeMcpServers.list": "Llistar els servidors MCP de l'oficina",
  "apiCall.officeMcpServers.create": "Afegir un servidor MCP de l'oficina",
  "apiCall.officeMcpServers.update": "Editar un servidor MCP de l'oficina",
  "apiCall.officeMcpServers.delete": "Suprimir un servidor MCP de l'oficina",
  "apiCall.inbox.messageTokenInbox": "Missatge enviat al token extern",
  "apiCall.inbox.drain": "Buidar la safata del token d'API",
  "apiCall.memory.read": "Llegir la memòria",
  "apiCall.connections.agentList": "Llegir les notes de les connexions",
  "apiCall.memory.append": "Afegir a la memòria",
  "apiCall.memory.replace": "Reemplaçar la memòria",
  "apiCall.memory.readAgent": "Llegir les memòries d'aquest agent",
  "apiCall.memory.readRoom": "Llegir les memòries de la sala",
  "apiCall.memory.readOffice": "Llegir les memòries de l'oficina",
  "apiCall.memory.readMember": "Llegir les memòries del membre",
  "apiCall.memory.readAny": "Llegir les memòries",
  "apiCall.memory.saveAgent": "Desar una memòria per a aquest agent",
  "apiCall.memory.saveRoom": "Desar una memòria de sala",
  "apiCall.memory.saveOffice": "Desar una memòria d'oficina",
  "apiCall.memory.saveMember": "Desar una memòria de membre",
  "apiCall.memory.save": "Desar una memòria",
  "apiCall.memory.rewriteAgent": "Reescriure les memòries d'aquest agent",
  "apiCall.memory.rewriteRoom": "Reescriure les memòries de la sala",
  "apiCall.memory.rewriteOffice": "Reescriure les memòries de l'oficina",
  "apiCall.memory.rewriteMember": "Reescriure les memòries del membre",
  "apiCall.memory.rewriteAny": "Reescriure les memòries",
  "apiCall.floors.list": "Llistar les plantes del vestíbul",
  "apiCall.floors.add": "Afegir una planta al vestíbul",
  "apiCall.floors.remove": "Treure una planta del vestíbul",
  "apiCall.rooms.create": "Crear una sala",
  "apiCall.rooms.createNamed": "Crear la sala {name}",
  "apiCall.rooms.rename": "Reanomenar la sala com a {name}",
  "apiCall.rooms.setPet": "Posar la mascota d'una sala",
  "apiCall.rooms.setSkin": "Posar l'aspecte d'una sala",
  "apiCall.rooms.update": "Actualitzar una sala",
  "apiCall.rooms.close": "Tancar una sala",
  "apiCall.rooms.updateSettings": "Actualitzar la configuració de la sala",
  "apiCall.rooms.swapDesks": "Intercanviar escriptoris en una sala",
  "apiCall.rooms.readSettings": "Llegir la configuració de la sala",
  "apiCall.rooms.readOwnView":
    "Llegir la visibilitat i les notificacions de les sales del responsable",
  "apiCall.cronjobs.list": "Llistar les programacions",
  "apiCall.cronjobs.create": "Crear una programació",
  "apiCall.cronjobs.read": "Llegir una programació",
  "apiCall.cronjobs.systemPrompt": "Llegir el prompt d'una programació",
  "apiCall.cronjobs.update": "Actualitzar una programació",
  "apiCall.cronjobs.delete": "Eliminar una programació",
  "apiCall.cronjobs.listRuns": "Llistar les execucions d'una programació",
  "apiCall.cronjobs.triggerRun": "Llançar una execució de la programació",
  "apiCall.cronjobs.readRun": "Llegir una execució de la programació",
  "apiCall.cronjobs.messageRun":
    "Enviar un missatge a una execució d'una programació",
  "apiCall.cronjobs.editRunMessage":
    "Editar un missatge per a una execució d'una programació",
  "apiCall.cronjobs.listRecentRuns": "Llistar les execucions recents",
  "apiCall.apps.list": "Llistar les apps",
  "apiCall.apps.register": "Registrar una app",
  "apiCall.apps.read": "Llegir una app",
  "apiCall.apps.setThumbnail": "Pujar la miniatura de l'app",
  "apiCall.apps.getThumbnail": "Llegir la miniatura de l'app",
  "apiCall.apps.update": "Actualitzar l'app",
  "apiCall.apps.delete": "Eliminar l'app",
  "apiCall.apps.logs": "Llegir els registres de l'app",
  "apiCall.apps.start": "Arrencar l'app",
  "apiCall.apps.stop": "Aturar l'app",
  "apiCall.apps.restart": "Reiniciar l'app",
  "apiCall.apps.reload": "Recarregar l'app",
  "apiCall.apps.archive": "Arxivar l'app",
  "apiCall.apps.unarchive": "Desarxivar l'app",
  "apiCall.apps.publish": "Fer pública l'app",
  "apiCall.apps.unpublish": "Fer privada l'app",
  "apiCall.webhooks.list": "Llistar els webhooks",
  "apiCall.webhooks.create": "Crear un webhook",
  "apiCall.messaging.reply": "Respondre en una app de missatgeria",
  "apiCall.messaging.edit": "Editar un missatge d'una app de missatgeria",
  "apiCall.messaging.delete": "Eliminar un missatge d'una app de missatgeria",
  "apiCall.messaging.passOn": "Passar un correu a un altre agent",
  "apiCall.messaging.read": "Llegir un xat d'una app de missatgeria",
  "apiCall.messaging.routes": "Veure rutes d'apps de missatgeria",
  "apiCall.messaging.log": "Llegir el registre d'apps de missatgeria",
  "apiCall.messaging.discordList": "Llistar bots de Discord",
  "apiCall.messaging.discordDisconnect": "Desconnectar bot de Discord",
  "apiCall.messaging.discordGuilds": "Llistar servidors de Discord",
  "apiCall.messaging.discordRoutesList": "Llistar rutes de Discord",
  "apiCall.messaging.discordRoutesCreate": "Afegir ruta de Discord",
  "apiCall.messaging.discordRoutesUpdate": "Canviar ruta de Discord",
  "apiCall.messaging.discordRoutesDelete": "Treure ruta de Discord",
  "apiCall.messaging.telegramStatus": "Llegir bot de Telegram",
  "apiCall.messaging.telegramDisconnect": "Desconnectar bot de Telegram",
  "apiCall.messaging.telegramChats": "Llistar xats de Telegram",
  "apiCall.messaging.telegramRoutesList": "Llistar rutes de Telegram",
  "apiCall.messaging.telegramRoutesCreate": "Afegir ruta de Telegram",
  "apiCall.messaging.telegramRoutesUpdate": "Canviar ruta de Telegram",
  "apiCall.messaging.telegramRoutesDelete": "Treure ruta de Telegram",
  "apiCall.messaging.gmailStatus": "Llegir estat de Gmail",
  "apiCall.messaging.gmailDisconnect": "Desconnectar Gmail",
  "apiCall.messaging.gmailLabels": "Llistar etiquetes de Gmail",
  "apiCall.messaging.gmailRoutesList": "Llistar rutes de Gmail",
  "apiCall.messaging.gmailRoutesCreate": "Afegir ruta de Gmail",
  "apiCall.messaging.gmailRoutesUpdate": "Canviar ruta de Gmail",
  "apiCall.messaging.gmailRoutesDelete": "Treure ruta de Gmail",
  "apiCall.webhooks.read": "Llegir un webhook",
  "apiCall.webhooks.update": "Actualitzar el webhook",
  "apiCall.webhooks.delete": "Eliminar el webhook",
  "apiCall.webhooks.deliveries": "Llegir les entregues del webhook",
  "apiCall.webhooks.dryRun": "Provar les regles del webhook",
  "apiCall.webhooks.rotateSecret": "Crear un secret nou per a un webhook",
  "apiCall.skillUsage.read": "Llegir el recompte d'ús d'habilitats",
  "apiCall.version.check": "Consultar la versió d'Isomux",
  "apiCall.storage.usage": "Consultar l'ús de disc de l'oficina",
  "apiCall.storage.prune": "Purgar l'historial emmagatzemat",
  "apiCall.storage.compress": "Comprimir converses antigues",
  "apiCall.storage.retention": "Llegir la configuració de la neteja automàtica",
  "apiCall.storage.setRetention":
    "Canviar la configuració de la neteja automàtica",
  "apiCall.backup.settings":
    "Canviar la configuració de les còpies de seguretat",
  "apiCall.usage.tokens": "Consultar l'ús de tokens de l'oficina",
  "apiCall.body.jq": "cos construït amb jq",
  "apiCall.body.jqReads": "cos construït amb jq (llegeix {files})",
  "apiCall.body.heredoc": "cos des d'un heredoc",
  "apiCall.body.output": "sortida desada a {file}",
  "apiCall.body.outputAppended": "sortida afegida a {file}",
  "apiCall.body.more": "+{count} més",
  "common.copiedNotice": "Copiat!",
  "common.copyFailed": "No s'ha pogut copiar",
  "common.tasks": "Tasques",
  "common.avatar": "Avatar",
  "common.agent": "Agent",
  "common.dismiss": "Amaga",
  "common.you": "Tu",
  "common.send": "Envia",
  "common.modified": "modificat",
  "common.terminal": "Terminal",
  "common.days.other": "{count} dies",
  "common.days.one": "{count} dia",
  "common.sender.agent": "{name} · agent",
  "common.sender.agentInRoom": '{name} · agent · Sala "{room}"',
  "common.sender.app": "{name} · app",
  "common.sender.cronjob": "{name} · programació",
  "common.sender.webhook": "{name} · webhook",
  "common.sender.messaging": "{name} · {app}",
  "cards.userMessage.expand": "Expandeix el missatge",
  "cards.userMessage.collapse": "Contrau el missatge",
  "cards.userMessage.editAndBranch": "Edita i ramifica",
  "cards.failedEdit.restore": "Recupera el text",
  "cards.thinking.label": "Pensant...",
  "cards.carriedReply.label": "De la sessió anterior",
  "cards.toolCall.input": "Entrada",
  "cards.toolCall.output": "Sortida",
  "cards.toolCall.denied": "Denegat",
  "cards.toolCall.groupCount": "{count} crides a eines",
  "cards.toolCall.hiddenMessages.one": "{count} missatge entre agents",
  "cards.toolCall.hiddenMessages.other": "{count} missatges entre agents",
  "cards.toolCall.hiddenSteps.one": "{count} pas",
  "cards.toolCall.hiddenSteps.other": "{count} passos",
  "cards.toolCall.hiddenQuiet": "res de nou per a tu",
  "cards.toolCall.hiddenQuietOnly": "Res de nou per a tu",
  "cards.toolResult.showMore": "Mostra'n més",
  "cards.toolResult.showLess": "Mostra'n menys",
  "cards.reviewFindings.none": "Cap troballa.",
  "cards.fileView.fullSize": "Mida completa",
  "cards.fileView.download": "Baixa {file}",
  "cards.editRequest.open": "Obre a l'editor",
  "cards.editRequest.openHint": "Obre {path} al plafó lateral de l'editor",
  "cards.computerPrompt.title": "Permetre una app a {computer}",
  "cards.computerPrompt.wants": "{agent} vol fer servir {app}.",
  "cards.computerPrompt.reach":
    "L'agent pot llegir les finestres d'aquesta app, i fer-hi clic i escriure-hi.",
  "cards.computerPrompt.whole":
    "Amb aquesta app, l'agent també pot fer servir totes les altres apps i fitxers d'aquest ordinador.",
  "cards.computerPrompt.session": "Permetre fins a reiniciar",
  "cards.computerPrompt.always": "Permetre sempre",
  "cards.computerPrompt.deny": "Denegar",
  "cards.computerPrompt.sent": "Enviada. Esperant l'ordinador…",
  "cards.computerPrompt.offline":
    "L'ordinador no està connectat. Respon a l'ordinador.",
  "cards.computerPrompt.failed": "No s'ha pogut enviar la resposta.",
  "cards.sudoRequest.title": "S'executa com a root",
  "cards.sudoRequest.byAgent": "De {agent}",
  "cards.sudoRequest.byAgentOf": "De {agent}, agent de {manager}",
  "cards.sudoRequest.cwd": "A",
  "cards.sudoRequest.password": "Contrasenya per a sudo",
  "cards.sudoRequest.hint":
    "La contrasenya va només a sudo: no es desa i l'agent no la veu mai. L'agent rep el codi de sortida i la sortida.",
  "cards.sudoRequest.run": "Executar",
  "cards.sudoRequest.running": "S'està executant…",
  "cards.sudoRequest.runFailed": "No s'ha pogut executar l'ordre.",
  "cards.sudoRequest.notStarted":
    "sudo no ha executat l'ordre. Intents restants: {attempts}. sudo ha dit: {reason}",
  "cards.sudoRequest.invalidPassword":
    "Escriu la contrasenya en una sola línia.",
  "cards.sudoRequest.runInProgress":
    "Hi ha una ordre sudo d'aquest agent en execució. Torna-ho a provar quan acabi.",
  "cards.secretRequest.title": "Sol·licitud de secret: {name}",
  "cards.secretRequest.personal":
    "Es desa als secrets del responsable d'aquest agent.",
  "cards.secretRequest.office":
    "Secret de l'oficina: el desa un propietari de l'oficina.",
  "cards.secretRequest.hint":
    "El valor no entra al xat. L'agent rep un substitut.",
  "cards.secretRequest.save": "Desar",
  "cards.secretRequest.variableTitle": "Sol·licitud de variable: {name}",
  "cards.secretRequest.variablePersonal":
    "Es desa a les variables del responsable d'aquest agent.",
  "cards.secretRequest.variableOffice":
    "Variable de l'oficina: la desa un propietari de l'oficina.",
  "cards.secretRequest.variableHint":
    "El valor no entra al xat. Els agents reben la variable al pròxim inici.",
  "cards.secretRequest.discordBotTitle": "Sol·licitud de bot de Discord",
  "cards.secretRequest.telegramBotTitle": "Sol·licitud de bot de Telegram",
  "cards.secretRequest.discordBotAppSteps":
    "L'agent ha creat el bot. A la seva <link>pàgina Bot</link>, fes clic a Reset Token i després a Copy, i enganxa aquí el token.",
  "cards.secretRequest.discordBotHint":
    "El token no entra al xat. L'agent rep el bot, no el token.",
  "cards.secretRequest.mcpServerTitle": "Sol·licitud de servidor MCP: {name}",
  "cards.secretRequest.mcpServerPersonal":
    "S'afegeix als servidors MCP del responsable d'aquest agent.",
  "cards.secretRequest.mcpServerOffice":
    "Servidor MCP de l'oficina: l'afegeix un propietari de l'oficina.",
  "cards.secretRequest.mcpServerSecretHint":
    "Isomux envia aquest secret al servidor per iniciar la sessió.",
  "cards.secretRequest.mcpServerHint":
    "Els agents reben el servidor al pròxim inici.",
  "cards.secretRequest.unsupportedTitle": "Sol·licitud: {name}",
  "cards.secretRequest.unsupported":
    "Aquesta versió d'Isomux no pot desar aquesta sol·licitud.",
  "cards.secretRequest.decline": "Rebutjar",
  "cards.secretRequest.saved":
    "Desat. L'agent rep un substitut en el proper inici.",
  "cards.secretRequest.declined": "Rebutjada.",
  "cards.secretRequest.declineFailed": "No s'ha pogut rebutjar la sol·licitud.",
  "cards.secretRequest.closed":
    "Aquesta sol·licitud està tancada. L'agent ho pot tornar a demanar.",
  "cards.secretRequest.appForMember":
    "Per a l'app {app}, es desa als secrets de {member}, responsable d'aquest agent, que el pot veure.",
  "cards.secretRequest.forMember":
    "Es desa als secrets de {member}, responsable d'aquest agent, que el pot veure.",
  "cards.secretRequest.variableForMember":
    "Es desa a les variables de {member}, responsable d'aquest agent, que el pot veure.",
  "cards.secretRequest.copyFrom": "Copia'n un de teu",
  "cards.secretRequest.copyNone": "No, escriu un valor",
  "cards.secretRequest.copyHint":
    "Es desa una còpia del teu {name}. Tu conserves el teu.",
  "cards.secretRequest.copyHosts": "Només va a {hosts}.",
  "cards.secretRequest.copyGone":
    "Ja no tens aquest valor desat. Tria'n un altre o escriu un valor.",
  "cards.secretRequest.forbidden":
    "Aquesta sol·licitud és per a un altre membre.",
  "cards.secretRequest.app":
    "Per a l'app {app}, es desa als secrets del seu propietari.",
  "cards.secretRequest.appOffice":
    "Per a l'app {app}, es desa com a secret de l'oficina.",
  "cards.secretRequest.appHint":
    "El valor no entra al xat. Si l'app està en marxa, es reinicia per llegir-lo.",
  "cards.secretRequest.appGone":
    "L'app s'ha eliminat o substituït després de la sol·licitud de l'agent. Rebutja la sol·licitud.",
  "cards.secretRequest.passOnTitle": "Vols passar {name} a {member}?",
  "cards.secretRequest.passOnHint":
    "{member} rep una còpia del valor per a {app} i després la pot fer servir per a altres hosts i apps. Tu conserves la teva.",
  "cards.secretRequest.passOn": "Passa",
  "cards.secretRequest.passOnGone": "Aquest secret s'ha eliminat.",
  "cards.toolCall.runDenied": "Executa l'ordre",
  "cards.toolCall.runDeniedHint":
    "Executa l'ordre rebutjada a la carpeta de l'agent",
  "cards.toolCall.runDeniedConfirm":
    "Vols executar aquesta ordre rebutjada a la carpeta de l'agent? L'agent en rep la sortida.",
  "cards.terminalCommand.copy": "Copia a la terminal",
  "cards.tool.noOutput": "(sense sortida)",
  "cards.tool.morePaths": "{path} +{count} més",
  "cards.terminalCommand.copyHint":
    "Obre el plafó de la terminal i escriu aquesta ordre al prompt (no s'executa sola)",
  "cards.terminalCommand.run": "Executa",
  "cards.terminalCommand.running": "S'està executant…",
  "cards.terminalCommand.runHint":
    "Executa l'ordre ara a la carpeta de l'agent. Per a una ordre que demana dades, fes servir Copia a la terminal.",
  "cards.terminalCommand.exited": "Codi de sortida {code} · {duration}",
  "cards.terminalCommand.timedOut": "Aturada després de 10 minuts",
  "cards.terminalCommand.killed": "Acabada per {signal}",
  "cards.terminalCommand.lost":
    "Resultat desconegut: Isomux s'ha reiniciat durant l'execució",
  "cards.terminalCommand.runChanged": "L'agent ha canviat aquesta ordre.",
  "cards.terminalCommand.runInProgress":
    "S'està executant una altra ordre d'aquesta petició.",
  "cards.terminalCommand.runLimited":
    "Executa està desactivat per als agents per sota de l'accés Estàndard.",
  "cards.terminalCommand.runForbidden":
    "No pots fer servir la terminal d'aquest agent.",
  "cards.terminalCommand.runHidden":
    "Aquesta ordre té caràcters que no es veuen, així que no té Executa.",
  "cards.terminalCommand.runFailed": "No s'ha pogut executar l'ordre.",
  "cards.markdown.mermaidError": "Error de Mermaid",
  "cards.diff.status.added": "afegit",
  "cards.diff.status.deleted": "eliminat",
  "cards.diff.status.renamed": "reanomenat",
  "cards.diff.status.copied": "copiat",
  "cards.diff.status.untracked": "sense seguiment",
  "cards.diff.status.binary": "binari",
  "cards.diff.reasonTruncated":
    "El pedaç total passava de 2 MB, així que el contingut del diff no s'ha enviat al navegador. Torna a executar /isomux-diff amb menys fitxers a l'arbre de treball, o obre aquest fitxer al teu editor.",
  "cards.diff.reasonBinary":
    "Fitxer binari - no hi ha cap diff de text per mostrar.",
  "cards.diff.reasonUntracked":
    "Fitxer sense seguiment massa gran per sintetitzar un pedaç (>1 MB). Obre'l al teu editor, o fes-hi `git add` i torna-ho a executar.",
  "cards.diff.reasonNoPatch":
    "No hi ha contingut de pedaç per a aquest fitxer.",
  "cards.diff.closeHint": "Tanca (Esc)",
  "cards.diff.openTruncated": "Obre (pedaç no enviat)",
  "cards.diff.openBinary": "Obre (binari)",
  "cards.diff.openUntracked": "Obre (sense seguiment, massa gran)",
  "cards.diff.openLines": "Obre ({lines} línies)",
  "cards.diff.unified": "Unificat",
  "cards.diff.split": "Dividit",
  "cards.diff.collapseAll": "Plega-ho tot",
  "cards.diff.expandAll": "Desplega-ho tot",
  "cards.diff.summaryOnly": "· pedaç > 2 MB · només el resum",
  "cards.diff.headerLine": "+{additions} -{deletions} en {files}",
  "cards.diff.fileCount.one": "{count} fitxer",
  "cards.diff.fileCount.other": "{count} fitxers",
  "contextBattery.detail":
    "Context: {tokens} / {maxTokens} tokens utilitzats (en queda un {remaining}%).",
  "contextBattery.nudge":
    "Pots demanar a l'agent que tanqui la feina, o fer servir /clear per començar una sessió nova.",
  "contextBattery.unknown":
    "L'ús del context encara no s'ha mesurat. S'actualitza quan l'agent acaba un torn.",
  "contextBattery.ariaKnown":
    "Bateria de context: en queda un {remaining}%. Toca per veure'n els detalls.",
  "contextBattery.ariaUnknown":
    "L'ús del context encara no s'ha mesurat. Toca per veure'n els detalls.",
  "logView.state.thinking": "Pensant",
  "logView.state.working": "Treballant",
  "logView.background.count.one": "{count} en segon pla",
  "logView.background.count.other": "{count} en segon pla",
  "logView.background.agent": "Agent: {label}",
  "logView.background.command": "Ordre: {label}",
  "logView.background.workflow": "Flux de treball: {label}",
  "logView.pendingPrompt.permission": "Esperant un permís",
  "logView.pendingPrompt.resume": "Esperant que triïs una sessió",
  "logView.pendingPrompt.model": "Esperant que triïs un model",
  "logView.pendingPrompt.effort": "Esperant que triïs un esforç",
  "logView.pendingPrompt.cronjob": "Esperant que triïs una programació",
  "logView.abort": "Avorta",
  "logView.abortTitle": "Avorta (Ctrl+C)",
  "logView.restartingSession": "Reiniciant la sessió...",
  "logView.queue.flushNow": "Envia ara",
  "logView.queue.flushHint":
    "Envia ara els missatges en cua - interromp el torn actual (Ctrl+Enter)",
  "logView.queue.cancel": "Cancel·la aquest missatge en cua",
  "logView.interaction.current": "Actual",
  "logView.interaction.failed": "No s'ha pogut aplicar aquesta opció.",
  "logView.rest.loadOlder": "Carrega anteriors",
  "logView.rest.loadingOlder": "Carregant missatges anteriors…",
  "logView.rest.copyWaits": "Carregant tot el xat…",
  "logView.nav.copyTitle": "Copia el xat",
  "logView.nav.copyMessages": "Només missatges",
  "logView.nav.copyMyMessages": "Només els meus missatges",
  "logView.nav.copyEverything": "Tot",
  "logView.nav.copyLastExchange": "Últim intercanvi",
  "logView.nav.copyMarkdown": "Markdown",
  "logView.nav.copyPlainText": "Text sense format",
  "logView.nav.copyHtml": "Fitxer HTML (baixada)",
  "logView.nav.avatarTitle":
    "Fes clic a l'avatar per a la configuració de l'agent",
  "logView.nav.editor": "Editor",
  "logView.nav.editorTitle": "Obre l'editor de fitxers (Ctrl+E)",
  "logView.nav.terminalTitle": "Obre la terminal (Ctrl+`)",
  "logView.nav.endConversation": "Finalitza",
  "logView.nav.endConversationTitle":
    "Finalitza la conversa. La pots reprendre més tard amb /resume.",
  "logView.backToTitle": "Torna a {target} (Esc)",
  "logView.backRoomStrip": "A la rebotiga de {room}.",
  "logView.backRoomGoFront": "Anar al davant",
  "logView.noTopic": "Sense tema",
  "logView.noTopicUsageLimit": "Sense tema: límit d'ús assolit",
  "logView.noTopicFailed": "Sense tema: no s'ha pogut generar",
  "logView.editTopic": "Fes clic per editar el tema",
  "logView.regenerateTopic": "Regenera el tema a partir de la conversa",
  "logView.lastMessageFrom": "↑ {name}:",
  "logView.emptyStart": "Envia un missatge per començar una conversa o",
  "logView.emptyResume": "reprèn-ne una d'anterior",
  "logView.noChats":
    "El teu accés no inclou els xats. Un propietari de l'oficina el pot canviar.",
  "logView.outbox.sending": "Enviant",
  "logView.outbox.notSent": "No enviat",
  "logView.outbox.resend": "Reenviar",
  "logView.outbox.interrupted":
    "La pàgina s'ha recarregat abans que el servidor ho confirmés.",
  "logView.outbox.saveFailed":
    "No enviat: aquest navegador no ha pogut desar-ne abans una còpia. El teu missatge continua a la caixa.",
  "logView.sendFailedBanner":
    "No s'ha pogut enviar - reconnectant. El teu missatge continua a la caixa; torna-ho a provar quan desaparegui aquest avís.",
  "logView.editFailedBanner":
    "No s'ha pogut enviar l'edició: {error}. El teu text torna a ser al quadre de missatge.",
  "logView.attachTooLarge": "Fitxer massa gran (màxim 200MB)",
  "logView.attachNotReceived": "Fitxer no rebut del telèfon",
  "logView.attachUploading": "pujant…",
  "logView.attachFiles": "Adjunta fitxers",
  "logView.scrollToBottom": "Ves al final",
  "logView.lastConversation": "Última conversa: {title} ›",
  "logView.previousConversation": "De la conversa anterior: {title} ›",
  "logView.sessionReadBanner": "{title} · {when}",
  "logView.sessionReadComposer":
    "Aquesta conversa està en mode de només lectura.",
  "logView.sessionReadBack": "Torna a la conversa actual",
  "logView.sessionReadFailed": "No s'ha pogut carregar aquesta conversa.",
  "logView.composer.type": "Escriu un missatge o / per a les ordres...",
  "logView.composer.typePhone": "Missatge",
  "logView.composer.typeShort": "Escriu un missatge...",
  "logView.composer.queueShort": "Escriu per posar en cua...",
  "logView.composer.queueLong":
    "Escriu per posar en cua - s'envia quan acabi el torn actual · {modifier}Enter per enviar-lo ara",
  "logView.composer.readOnly": "Pots llegir aquest xat, però no escriure-hi.",
  "logView.composer.outside":
    "Aquest agent té accés a coses que tu no. Pots escriure-li després que et pregunti alguna cosa.",
  "logView.composer.readOnlyShort": "Només lectura",
  "logView.composer.editing": "Editant el missatge de dalt...",
  "logView.composer.queue": "Posa el missatge en cua",
  "logView.cite.label": "Cita",
  "logView.cite.hint": "Cita el text seleccionat al missatge",
  "logView.skills.title": "Habilitats i ordres",
  "logView.skills.buttonLabel": "Habilitat",
  "logView.uploadFailed": "Error en pujar ({status})",
  "logView.skills.filter": "Filtra habilitats i ordres...",
  "logView.skills.noMatch": "No hi ha habilitats ni ordres que coincideixin",
  "logView.skills.group.mostUsed": "Més usats",
  "logView.skills.group.commands": "Ordres",
  "logView.skills.group.bundled": "Inclosos",
  "logView.skills.group.project": "Projecte",
  "logView.skills.group.plugin": "Plugin",
  "logView.voice.talkHint": "Fes clic per parlar (Ctrl+Espai per mantenir)",
  "logView.voice.blocked":
    "L'entrada de veu està bloquejada. Revisa el permís del micròfon per a aquest lloc al teu navegador.",
  "logView.voice.refused":
    "No s'ha permès el micròfon. Prem el micròfon perquè es torni a demanar, o permet-lo a la configuració d'aquest lloc al teu navegador.",
  "logView.voice.refusedInApp":
    "No s'ha permès el micròfon. Prem el micròfon perquè es torni a demanar, o permet-lo per a Isomux a la configuració del telèfon.",
  "logView.voice.blockedInTab":
    "L'entrada de veu està bloquejada. Selecciona la icona a l'esquerra de l'adreça i permet el micròfon.",
  "logView.voice.noMicrophone": "No s'ha trobat cap micròfon.",
  "logView.voice.network":
    "L'entrada de veu no ha pogut connectar amb el servei de veu.",
  "logView.voice.phoneRecognizer":
    "El reconeixement de veu no està disponible. Comprova a la configuració del telèfon que Isomux el pot fer servir.",
  "logView.voice.language":
    "El micròfon integrat no coneix el teu idioma. Tria Google o OpenAI.",
  "logView.voice.noWords":
    "El micròfon integrat no ha sentit cap paraula. Torna-ho a provar, o tria Google o OpenAI.",
  "logView.voice.waiting":
    "Esperant que arrenqui el micròfon integrat. Mira si hi ha una pregunta o una descàrrega del teu navegador o telèfon.",
  "logView.voice.needsDownload":
    "El micròfon integrat necessita una descàrrega del teu navegador. Prem el micròfon per tornar-ho a provar, o tria Google o OpenAI.",
  "logView.voice.failed": "L'entrada de veu ha fallat.",
  "logView.voice.speak": "Llegeix en veu alta",
  "logView.voice.stop": "Atura",
  "logView.voice.noVoice":
    "No hi ha cap veu en {language} instal·lada en aquest dispositiu",
  "logView.voice.language.en": "anglès",
  "logView.voice.language.es": "espanyol",
  "logView.voice.language.ca": "català",
  "logView.voice.language.zh": "Xinès simplificat",
  "logView.voice.httpsTitle": "L'entrada de veu necessita HTTPS",
  "logView.voice.httpsStep1":
    "Activa HTTPS a la teva <console>consola d'administració de Tailscale</console> (pàgina DNS), i després executa això a l'amfitrió (fes servir la terminal integrada):",
  "logView.voice.httpsStep2":
    "Visita l'URL HTTPS que imprimeix Tailscale (p. ex. <url>{example}</url>).",
  "voice.openVariables": "Obre Variables",
  "voice.keyRejected": "{engine} ha rebutjat la clau.",
  "voice.quotaReached":
    "Aquesta clau per a {engine} ha arribat al límit o s'ha quedat sense saldo.",
  "voice.retry": "Torna-ho a provar",
  "voice.useBrowser": "Fes servir les veus integrades",
  "voice.keyMissing.askOwner":
    "Demana a un propietari de l'oficina que afegeixi {name} per fer servir {engine}.",
  "voice.mic.keyMissing":
    "Afegeix {name} per fer servir el micròfon amb {engine}.",
  "voice.mic.tooLarge": "La gravació supera els 25 MB.",
  "voice.mic.rejected": "{engine} no ha pogut transcriure la gravació.",
  "voice.mic.failed": "La transcripció ha fallat.",
  "voice.mic.limitReached": "La gravació s'ha aturat als {minutes} minuts.",
  "voice.mic.kept": "La gravació es conserva en aquesta pàgina.",
  "voice.mic.transcribing": "S'està transcrivint",
  "voice.mic.setUp": "Configura l'entrada de veu",
  "voice.mic.talk": "Fes clic per parlar",
  "voice.mic.recording": "S'està gravant",
  "voice.speak.keyMissing":
    "Afegeix {name} per llegir en veu alta amb {engine}.",
  "voice.speak.rejected": "{engine} no ha pogut llegir aquesta resposta.",
  "voice.speak.failed": "La lectura en veu alta ha fallat.",
  "call.start": "Truca a {name}",
  "call.setUp": "Configura les trucades de veu",
  "call.hangUp": "Penja",
  "call.withAgent": "Trucada amb {agent}",
  "call.mute": "Silencia el micròfon",
  "call.unmute": "Activa el micròfon",
  "call.stopWork": "Atura la feina",
  "call.state.connecting": "Connectant, no parlis",
  "call.state.reconnecting": "Reconnectant, no parlis",
  "call.state.listening": "Parla ara",
  "call.state.muted": "Micròfon silenciat",
  "call.state.working": "Treballant",
  "call.state.speaking": "Parlant",
  "call.state.prompt": "Respon a la pantalla",
  "call.state.noWords": "Google no sent paraules",
  "call.state.noMic": "El micròfon no funciona",
  "call.stopped": "La trucada s'ha aturat mentre Isomux no era a la pantalla.",
  "call.ended.silence":
    "La trucada ha acabat després de {minutes} minuts de silenci.",
  "call.ended.connection": "La trucada ha perdut la connexió.",
  "call.ended.failed": "La trucada no s'ha iniciat.",
  "call.ended.keyMissing": "Afegeix {name} per trucar a agents.",
  "call.say.failed": "Alguna cosa ha fallat. És a la pantalla.",
  "call.say.onScreen": "La resposta és a la pantalla.",
  "call.say.prompt": "Necessito el teu vistiplau a la pantalla.",
  "call.say.notSent":
    "Les teves últimes paraules no han arribat. Són al quadre de missatge.",
  "call.say.rest": "La resta és al xat.",
  "call.voice.browser": "La veu de Google no està disponible",
  "call.voice.none": "Sense so: llegeix el xat",
  "call.mark": "Dit en una trucada",
  "panels.resizer.label": "Canvia l'amplada del plafó lateral",
  "panels.terminal.ready": "Llesta",
  "panels.terminal.busy": "Ocupada: {process}",
  "panels.terminal.interrupt": "Interromp",
  "panels.terminal.interruptHint": "Interromp l'ordre en primer pla",
  "panels.terminal.restart": "Reinicia",
  "panels.terminal.recorded":
    "Aquest terminal s'enregistra. Els propietaris de l'oficina el poden reproduir.",
  "panels.terminal.envStale":
    "Els secrets o les variables han canviat. Reinicia aquest terminal per fer-los servir.",
  "panels.terminal.restartHint": "Reinicia la terminal",
  "panels.terminal.close": "Tanca la terminal",
  "panels.terminal.sendToChat": "Envia al xat",
  "panels.terminal.sendToChatHint":
    "Insereix el text seleccionat al xat com a bloc de codi",
  "panels.terminal.shellExited": "La shell ha acabat ({code})",
  "panels.terminal.unavailable": "Terminal no disponible",
  "panels.terminal.busyIssue":
    "No s'ha enviat: {process} està usant la terminal",
  "panels.terminal.paste": "Enganxa",
  "panels.terminal.pastePrompt": "Enganxa:",
  "panels.editor.close": "Tanca l'editor",
  "panels.editor.closeTab": "Tanca la pestanya",
  "panels.editor.selectFile": "Tria un fitxer",
  "panels.editor.saveHint": "Ctrl+S per desar",
  "panels.editor.saved": "desat",
  "panels.editor.recentlyOpened": "Oberts recentment",
  "panels.editor.preview": "Previsualització",
  "panels.editor.staleBanner":
    "El fitxer ha canviat al disc des que el vas obrir. Si el tornes a carregar, perdràs els teus canvis.",
  "panels.editor.externalBanner":
    "El fitxer ha canviat per fora - perdràs els teus canvis si el tornes a carregar.",
  "panels.editor.deletedBanner":
    "El fitxer s'ha eliminat del disc. Si el deses, es tornarà a crear a partir d'aquest búfer.",
  "panels.editor.overwrite": "Sobreescriu",
  "panels.editor.reload": "Torna a carregar",
  "panels.editor.saveToRecreate": "Desa per tornar-lo a crear",
  "panels.editor.saveFailed": "No s'ha pogut desar: {reason}",
  "panels.editor.saveError": "no s'ha pogut desar",
  "panels.editor.openError": "{path}: {reason}",
  "panels.editor.openFailed": "no s'ha pogut obrir",
  "subscription.plan": "Pla: {plan}",
  "subscription.caveat": "Això és de tot el compte, no de cada agent.",
  "subscription.signIn.individual":
    "Fa servir la sessió individual del seu membre.",
  "subscription.signIn.office": "Fa servir la sessió de tota l'oficina.",
  "subscription.apiKey.individual": "Fa servir la clau d'API del seu membre.",
  "subscription.apiKey.office": "Fa servir la clau d'API de tota l'oficina.",
  "subscription.unknown":
    "L'ús del pla encara no s'ha informat. S'actualitza quan l'agent acaba un torn - les sessions sense límits de pla (clau d'API, Bedrock, Vertex) no n'informen de cap.",
  "subscription.elapsedHint": "{tick} marca quina part del període ha passat.",
  "subscription.readingAge": "Lectura presa fa {age}.",
  "subscription.ariaWindows":
    "Quota del pla - {windows}. Toca per veure'n els detalls.",
  "subscription.ariaUnknown":
    "L'ús del pla encara no s'ha informat. Toca per veure'n els detalls.",
  "subscription.window.used": "{label}: usat un {percent}%",
  "subscription.window.usedResets":
    "{label}: usat un {percent}% - es reinicia el {at}",
  "subscription.window.usedResetsIn":
    "{label}: usat un {percent}% - es reinicia el {at} (d'aquí a {duration})",
  "subscription.duration.hours.one": "{count} hora",
  "subscription.duration.hours.other": "{count} hores",
  "subscription.duration.minutes": "{count} min",
  "subscription.duration.daysHours": "{days} i {hours}",
  "subscription.duration.hoursMinutes": "{hours} i {minutes}",
  "logView.editAgent": "Configuració de l'agent",
  "logView.pickModel": "Tria un model",
  "logView.signIn.otherOptions": "Altres opcions d'inici de sessió",
  "logView.freeLimit.lead":
    "Canvia aquest agent a un motor on hagis iniciat la sessió.",
  "logView.freeLimit.switchTo": "Canvia a {provider}",
  "logView.freeLimit.switching": "S'està canviant…",
  "logView.freeLimit.switchFailed": "No s'ha pogut canviar a {provider}.",
  "logView.freeLimit.switchHint":
    "En canviar comença una conversa nova, i l'agent li traspassa la seva feina.",
  "logView.goneModelTitle":
    "OpenCode ja no ofereix {model}. Tria un altre model.",
  "panels.editor.noFileOpen": "Cap fitxer obert",
  "panels.editor.emptyHint":
    "Cap fitxer obert. Fes servir <code>{command}</code> o demana a l'agent que te'n enviï un.",
  "logView.queue.count": "{count} en cua",
  "logView.queue.chip": "en cua · {label}",
  "logView.queue.attachments.one": "{count} adjunt",
  "logView.queue.attachments.other": "{count} adjunts",
  "logView.backendTitle": "Motor: {backend}",
  "cards.markdown.rendering": "Dibuixant el diagrama…",
  "cards.subagent.pill": "subagent",
  "cards.subagent.pillTyped": "subagent · {type}",
  "cards.subagent.title": "Subagent",
  "cards.subagent.titleTyped": "Subagent ({type})",
  "cards.subagent.titleDescribed": "Subagent: {description}",
  "cards.subagent.titleTypedDescribed": "Subagent ({type}): {description}",
  "cards.subagent.pillBackground": "en segon pla · {description}",
  "cards.subagent.pillBackgroundTyped": "en segon pla · {type}",
  "cards.subagent.pillBackgroundPlain": "subagent en segon pla",
  "cards.subagent.pillDescribed": "subagent · {description}",
  "cards.subagent.titleBackground": "Subagent en segon pla",
  "cards.subagent.titleBackgroundTyped": "Subagent en segon pla ({type})",
  "cards.subagent.titleBackgroundDescribed":
    "Subagent en segon pla: {description}",
  "cards.subagent.titleBackgroundTypedDescribed":
    "Subagent en segon pla ({type}): {description}",
  "cards.subagent.jumpHint": "Fes clic per veure la targeta que el va iniciar.",
  "office.newRoom.door": "Sala nova",
  "office.overview.label": "Vista de l'oficina",
  "office.newRoom.title": "Vols crear una sala nova i buida?",
  "office.newRoom.confirm": "Crea la sala",
  "office.newRoom.failed": "No s'ha pogut crear la sala. Torna-ho a provar.",
  "office.tabs.scrollLeft": "Desplaça les sales a l'esquerra",
  "office.tabs.scrollRight": "Desplaça les sales a la dreta",
  "office.tabs.roomSettings": "Fes doble clic per a la configuració de la sala",
  "office.tabs.closeEmptyRoom": "Tanca la sala buida",
  "office.tabs.newRoom": "Crea una sala nova",
  "office.tabs.tuckedRooms": "Sales recollides",
  "office.tabs.tuck": "Recull",
  "office.zoom.in": "Apropa",
  "office.zoom.inShortcut": "Apropa (+)",
  "office.zoom.out": "Allunya",
  "office.zoom.outShortcut": "Allunya (-)",
  "office.zoom.reset": "Restableix la vista (0)",
  "office.zoom.resetAria": "Restableix la vista",
  "office.openWebsite": "Obre isomux.com",
  "office.skin.office": "Oficina",
  "office.skin.hospital": "Hospital",
  "office.skin.den": "Saleta",
  "office.skin.kitchen": "Cuina",
  "office.skin.living": "Sala d'estar",
  "office.decor.preset": "Preajust",
  "office.decor.walls": "Color de la sala",
  "office.decor.walls.office": "Tema",
  "office.decor.walls.clinic": "Sàlvia",
  "office.decor.walls.teal": "Turquesa",
  "office.decor.walls.sky": "Cel",
  "office.decor.walls.lilac": "Lila",
  "office.decor.walls.rose": "Rosa",
  "office.decor.walls.clay": "Argila",
  "office.decor.curtains": "Cortines de la finestra",
  "office.decor.curtains.tied": "Cortines",
  "office.decor.sill": "Ampit",
  "office.decor.sill.trailing": "Planta penjant",
  "office.decor.sill.blossom": "Gerro amb flors",
  "office.decor.wallArt": "Paret dreta",
  "office.decor.wallArt.neon": "Rètol de neó",
  "office.decor.wallArt.name": "Nom de la sala",
  "office.namePlate.title": "{name} - configuració de la sala",
  "office.decor.wallArt.landscape": "Paisatge",
  "office.decor.wallArt.chart": "Gràfica mèdica",
  "office.decor.trim": "Sòcol",
  "office.decor.trim.rail": "Barra",
  "office.decor.cabinet": "Armari de paret",
  "office.decor.cabinet.firstAid": "Farmaciola",
  "office.decor.floorPlant": "Planta de terra",
  "office.decor.floorPlant.plant": "Planta en test",
  "office.decor.ward": "Mobiliari hospitalari",
  "office.decor.ward.beds": "Llit",
  "office.decor.none": "Cap",
  "office.decor.coat": "Pelatge",
  "office.pet.label": "Mascota de la sala",
  "office.pet.species.cat": "Gat",
  "office.pet.species.dog": "Gos",
  "office.pet.species.rabbit": "Conill",
  "office.pet.species.tortoise": "Tortuga",
  "office.pet.coat": "{species} {number}",
  "office.pet.coatAria": "{species}, pelatge {number}",
  "office.desk.swapBadge": "INTERCANVIA",
  "office.status.working": "treballant",
  "office.status.error": "amb error",
  "office.backRoom.tooltip.one": "Rebotiga · {count} agent",
  "office.backRoom.tooltip.other": "Rebotiga · {count} agents",
  "office.backRoom.dropBadge": "Mou a la rebotiga",
  "office.backRoom.fullBadge": "La rebotiga és plena",
  "office.backRoom.title": "Rebotiga",
  "office.backRoom.backTo": "← {room}",
  "office.backRoom.backToTitle": "Torna a {room} (Esc)",
  "office.backRoom.newAgent": "+ Agent nou",
  "office.backRoom.sign": "REBOTIGA",
  "office.backRoom.boardTitle": "AVUI",
  "office.backRoom.boardMore": "+{count} més",
  "office.status.errShort": "error",
  "office.pendingPrompt.permission": "permís",
  "office.pendingPrompt.resume": "sessió",
  "office.pendingPrompt.model": "model",
  "office.pendingPrompt.effort": "esforç",
  "office.pendingPrompt.cronjob": "programació",
  "office.pet.default": "Predeterminada",
  "contextMenu.editAgent": "Configuració de l'agent...",
  "contextMenu.newConversation": "Conversa nova",
  "contextMenu.newEngineConversation": "Conversa nova de {engine}",
  "contextMenu.resume": "Reprèn",
  "common.current": "(actual)",
  "common.date": "{date}",
  "common.value": "{value}",
  "contextMenu.branched": "(ramificada)",
  "contextMenu.killAgent": "Elimina l'agent",
  "contextMenu.moveToBackRoom": "Mou a la rebotiga",
  "contextMenu.moveToBackRoomFull": "Mou a la rebotiga (plena)",
  "contextMenu.moveToFront": "Mou al davant",
  "contextMenu.moveToFrontFull": "Mou al davant (ple)",
  "app.reconnecting": "S'està reconnectant…",
  "app.uiBuild.outOfDate": "Aquesta pàgina no està actualitzada",
  "app.uiBuild.ids": "Aquesta pàgina {own} · servidor {server}",
  "app.companyNotice.signInAgain":
    "El teu inici de sessió d'empresa acaba el {time}.",
  "app.companyNotice.connectAgain":
    "Connecta el teu compte d'empresa nou abans del {time} per mantenir l'accés.",
  "app.companyNotice.takeNewValues":
    "El teu compte d'empresa necessita els valors nous d'inici de sessió. Utilitza'ls abans del {time} per mantenir l'accés.",
  "app.companyNotice.recordsDamaged":
    "L'oficina no pot llegir els seus fitxers d'inici de sessió d'empresa i els membres no poden iniciar la sessió.",
  "app.companyNotice.again": "Torna a iniciar la sessió",
  "app.companyNotice.settings": "Obre la configuració",
  "themes.dark": "Fosc",
  "themes.light": "Clar",
  "themes.nord": "Nord",
  "themes.dracula": "Dracula",
  "themes.solarizedDark": "Solarized Dark",
  "themes.solarizedLight": "Solarized Light",
  "common.unknownSize": "mida desconeguda",
  "common.edit": "Edita",
  "schedules.tab.runs": "Execucions",
  "schedules.tab.cronjobs": "Programacions",
  "schedules.anyMoment": "en qualsevol moment",
  "schedules.createdByFor": "{creator} · per a {user}",
  "schedules.running": "en curs…",
  "schedules.newButton": "+ Nova",
  "schedules.filterLabel": "Programació:",
  "schedules.empty":
    'Encara no hi ha programacions. Fes clic a "+ Nova" per crear-ne una.',
  "schedules.runsEmpty": "Encara no hi ha execucions.",
  "schedules.enabledToggle": "Activada (fes clic per posar-la en pausa)",
  "schedules.pausedToggle": "En pausa (fes clic per activar-la)",
  "schedules.inFlight": "en curs",
  "schedules.runNow": "Executa-la ara",
  "schedules.run": "Executa",
  "schedules.deleted": "(eliminada)",
  "schedules.col.name": "NOM",
  "schedules.col.schedule": "PROGRAMACIÓ",
  "schedules.col.lastRun": "DARRERA",
  "schedules.col.nextRun": "SEGÜENT",
  "schedules.col.runs": "EXECUCIONS",
  "schedules.col.by": "PER",
  "schedules.col.status": "E",
  "schedules.col.trigger": "D",
  "schedules.col.started": "INICI",
  "schedules.col.preview": "VISTA PRÈVIA",
  "schedules.col.duration": "DURADA",
  "schedules.prevPage": "← Anterior",
  "schedules.nextPage": "Següent →",
  "schedules.paused": "en pausa",
  "schedules.status.running": "En curs",
  "schedules.status.completed": "Completada",
  "schedules.status.failed": "Fallida",
  "schedules.status.timedOut": "Temps esgotat",
  "schedules.status.skipped": "Omesa",
  "schedules.trigger.manual": "manual",
  "schedules.trigger.manualBy": "manual · {who}",
  "schedules.trigger.scheduled": "programada",
  "schedules.trigger.webhook": "webhook",
  "schedules.trigger.webhookBy": "webhook · {name}",
  "schedules.tab.webhooks": "Webhooks",
  "webhooks.newButton": "+ Nou webhook",
  "webhooks.empty":
    "Encara no hi ha webhooks. Un webhook permet que un servei com GitHub enviï un missatge a un agent o executi una programació.",
  "webhooks.loadFailed": "No s'han pogut carregar els webhooks.",
  "webhooks.refresh": "Actualitza",
  "webhooks.back": "Webhooks",
  "webhooks.notFound": "Aquest webhook ja no existeix.",
  "webhooks.enabled": "Activat",
  "webhooks.noDeliveries": "sense lliuraments",
  "webhooks.col.name": "NOM",
  "webhooks.col.target": "DESTÍ",
  "webhooks.col.lastDelivery": "DARRER LLIURAMENT",
  "webhooks.secretMissingShort": "Necessita un secret nou",
  "webhooks.rejectedShort": "S'han rebutjat alguns lliuraments",
  "webhooks.secretFailed": "No s'ha pogut llegir el secret.",
  "webhooks.openDelivery": "Obre el lliurament",
  "webhooks.target.title": "Destí",
  "webhooks.target.agent": "Agent: {name}",
  "webhooks.target.cronjob": "Programació: {name}",
  "webhooks.target.unavailable": "{id} (no disponible)",
  "webhooks.target.noteLine": "Nota: {note}",
  "webhooks.outcome.pending": "en curs",
  "webhooks.outcome.ping": "ping",
  "webhooks.outcome.badPayload": "contingut no vàlid",
  "webhooks.outcome.noMatch": "sense coincidència",
  "webhooks.outcome.dispatchLimited": "límit assolit",
  "webhooks.outcome.targetUnavailable": "destí no disponible",
  "webhooks.outcome.dispatched": "lliurat",
  "webhooks.setup.github": "Configura-ho a GitHub",
  "webhooks.setup.generic": "Configura el remitent",
  "webhooks.setup.url": "URL de càrrega (Payload URL)",
  "webhooks.setup.reach":
    "GitHub ha de poder arribar a aquesta adreça des d'internet.",
  "webhooks.setup.reachGeneric":
    "El remitent ha de poder arribar a aquesta adreça des d'internet.",
  "webhooks.setup.noPublicAddress":
    "Aquesta oficina no té adreça pública, de manera que cap servei extern hi pot arribar.",
  "webhooks.setup.contentType": "Tipus de contingut",
  "webhooks.setup.signatureHeader": "Capçalera de signatura",
  "webhooks.setup.secret": "Secret",
  "webhooks.setup.copyFailed": "No s'ha pogut copiar. Fes servir Mostra.",
  "webhooks.setup.show": "Mostra",
  "webhooks.setup.hide": "Amaga",
  "webhooks.setup.rotate": "Rota el secret",
  "webhooks.setup.rotateWarning":
    "El secret anterior deixa de funcionar de seguida.",
  "webhooks.setup.rotateYes": "Rota",
  "webhooks.setup.secretMissing":
    "Necessita un secret nou: les còpies de seguretat no desen secrets. Rota'l i enganxa el secret nou al remitent.",
  "webhooks.setup.secretMembersOnly":
    "Només el propietari del webhook i els propietaris de l'oficina poden veure el secret.",
  "webhooks.setup.events": "Esdeveniments",
  "webhooks.setup.eventsHint":
    'Tria "Let me select individual events" i selecciona aquests:',
  "webhooks.setup.everything":
    'Una regla accepta tots els esdeveniments. A GitHub, tria "Send me everything".',
  "webhooks.setup.unsigned":
    "El nom de l'esdeveniment no està signat. Una regla que inicia feina real també ha de comprovar un camp de la càrrega que només tingui aquest esdeveniment.",
  "webhooks.rules.title": "Regles",
  "webhooks.rules.none": "Sense regles: cap lliurament arriba al destí.",
  "webhooks.rules.ruleN": "Regla {n}",
  "webhooks.rules.event": "Esdeveniment",
  "webhooks.rules.match": "Coincidència (camí a la càrrega = valor exacte)",
  "webhooks.rules.args": "Arguments (nom = plantilla)",
  "webhooks.counters.title": "Rebutjats abans de comprovar la signatura",
  "webhooks.counters.since": "Des de {time}.",
  "webhooks.counters.none": "Cap des de {time}.",
  "webhooks.counters.last": "darrer {time}",
  "webhooks.counter.disabled": "en pausa",
  "webhooks.counter.method": "no és POST",
  "webhooks.counter.secretMissing": "sense secret",
  "webhooks.counter.rateLimited": "límit assolit",
  "webhooks.counter.bodyTooLarge": "cos massa gran",
  "webhooks.counter.badSignature": "signatura incorrecta",
  "apiTokenAsk.refused.title":
    '{agent} ha rebutjat un missatge del token d\'API "{token}"',
  "apiTokenAsk.refused.writeFirst":
    "El missatge s'ha perdut: {agent} pot fer més del que permet aquest token. Demana a {agent} que escrigui primer a aquest token (ID {id}). Després el token li pot respondre.",
  "apiTokenAsk.refused.newToken":
    "El missatge s'ha perdut: {agent} pot fer més del que permet aquest token. Crea un token nou limitat a la sala de {agent}, amb un paquet Personalitzat que tingui només Agents i missatges a Lectura i escriptura. Després demana a {agent} que escrigui primer a aquell token. Per a això, {agent} necessita l'accés Oficina o superior.",
  "apiTokenAsk.refused.otherManager":
    "El missatge s'ha perdut: {agent} pot fer més del que permet aquest token. No ets responsable de {agent}, així que no pot escriure al teu token. Demana un token al seu responsable, o fes servir un agent del qual siguis responsable.",
  "mcpSignInAsk.title": "Cal tornar a iniciar la sessió a `{name}`",
  "mcpSignInAsk.titleSeveral":
    "Cal tornar a iniciar la sessió a {count} servidors MCP",
  "mcpSignInAsk.body.one":
    "Fins aleshores, els teus agents no en tenen les eines.",
  "mcpSignInAsk.body.other":
    "Fins aleshores, els teus agents no en tenen les eines.",
  "mcpSignInAsk.officeBody.one":
    "Fins aleshores, els agents no en tenen les eines.",
  "mcpSignInAsk.officeBody.other":
    "Fins aleshores, els agents no en tenen les eines.",
  "openCodeOutageAsk.gone.title.one":
    "OpenCode ja no ofereix un model que fas servir",
  "openCodeOutageAsk.gone.title.other":
    "OpenCode ja no ofereix models que fas servir",
  "openCodeOutageAsk.gone.body":
    "Tria un altre model a la configuració de cada agent i programació de sota. Fins aleshores, fallaran.",
  "openCodeOutageAsk.keyMissing.title": "OpenCode necessita una clau d'API",
  "openCodeOutageAsk.keyMissing.body":
    "Els agents i les programacions de sota fallaran fins que afegeixis `OPENCODE_API_KEY` a la pàgina Integracions (pestanya Variables). Si vas triar un model gratuït, OpenCode l'ha retirat: tria'n un altre.",
  "openCodeOutageAsk.cannotPay.title":
    "Potser la teva clau d'API d'OpenCode ja no té saldo o pla",
  "openCodeOutageAsk.cannotPay.body":
    "Revisa-la a opencode.ai o tria un altre model per als agents i les programacions de sota. Fins aleshores, fallaran. Si un model era gratuït, OpenCode l'ha retirat.",
  "openCodeOutageAsk.cannotPayOffice.title":
    "Potser la clau d'API d'OpenCode de l'oficina ja no té saldo o pla",
  "openCodeOutageAsk.cannotPayOffice.body":
    "Un propietari de l'oficina la pot revisar a opencode.ai. També pots afegir la teva pròpia `OPENCODE_API_KEY` a la pàgina Integracions (pestanya Variables) o triar un altre model per als agents i les programacions de sota. Fins aleshores, fallaran. Si un model era gratuït, OpenCode l'ha retirat.",
  "openCodeOutageAsk.room": "{room}: {names}",
  "openCodeOutageAsk.schedules": "Programacions: {names}",
  "openCodeOutageAsk.moreAgents.one": "i {count} agent més",
  "openCodeOutageAsk.moreAgents.other": "i {count} agents més",
  "openCodeOutageAsk.moreSchedules.one": "i {count} programació més",
  "openCodeOutageAsk.moreSchedules.other": "i {count} programacions més",
  "webhookAsk.signature.title":
    'El webhook "{name}" rebutja els seus lliuraments',
  "webhookAsk.signature.body":
    "A diversos lliuraments seguits els faltava la signatura o era incorrecta. Si coneixes el remitent, torna-hi a enganxar el secret del webhook. El secret és a la pestanya Webhooks de la pàgina Automatitzacions.",
  "webhookAsk.noSecret.title": 'El webhook "{name}" no té secret',
  "webhookAsk.noSecret.body":
    "Rebutja tots els lliuraments. Rota el secret a la pestanya Webhooks de la pàgina Automatitzacions i enganxa el nou al remitent.",
  "webhookAsk.newSecret.title": 'El webhook "{name}" té un secret nou',
  "webhookAsk.newSecret.body":
    "L'agent que el va crear té un altre responsable, així que el secret anterior ha deixat de funcionar. Enganxa el nou al remitent. És a la pestanya Webhooks de la pàgina Automatitzacions.",
  "webhooks.dryRun.title": "Prova les regles",
  "webhooks.dryRun.hint":
    "Enganxa una càrrega, per exemple de Recent Deliveries a GitHub. No s'envia res ni es registra res.",
  "webhooks.dryRun.event": "Esdeveniment",
  "webhooks.dryRun.payload": "Càrrega (JSON)",
  "webhooks.dryRun.run": "Prova",
  "webhooks.dryRun.notObject": "La càrrega ha de ser un objecte JSON.",
  "webhooks.dryRun.failed": "La prova ha fallat.",
  "webhooks.dryRun.ping": "Un ping. Es registra i mai no arriba a cap regla.",
  "webhooks.dryRun.noMatch": "Cap regla no coincideix.",
  "webhooks.dryRun.match": "Coincideix la regla {n}.",
  "webhooks.dryRun.block": "El que rep el destí",
  "webhooks.deliveries.title": "Lliuraments",
  "webhooks.deliveries.empty": "Encara no hi ha lliuraments.",
  "webhooks.deliveries.failed": "No s'han pogut carregar els lliuraments.",
  "webhooks.deliveries.missingRow":
    "El lliurament d'aquesta execució ja no és al registre.",
  "webhooks.deliveries.more": "Mostra-ho tot",
  "webhooks.deliveries.col.time": "HORA",
  "webhooks.deliveries.col.event": "ESDEVENIMENT",
  "webhooks.deliveries.col.outcome": "RESULTAT",
  "webhooks.deliveries.col.rule": "REGLA",
  "webhooks.deliveries.col.args": "ARGS",
  "webhooks.deliveries.attempts.one": "{count} intent",
  "webhooks.deliveries.attempts.other": "{count} intents",
  "webhooks.deliveries.duplicates.one": "{count} còpia ignorada",
  "webhooks.deliveries.duplicates.other": "{count} còpies ignorades",
  "webhooks.deliveries.openRun": "Obre l'execució",
  "webhooks.deliveries.openChat": "Obre el xat",
  "webhooks.dialog.newTitle": "Nou webhook",
  "webhooks.dialog.editTitle": "Edita el webhook",
  "webhooks.dialog.name": "Nom",
  "webhooks.dialog.nameHint": "Minúscules, dígits i guions.",
  "webhooks.dialog.scheme": "Remitent",
  "webhooks.dialog.schemeGithub": "GitHub",
  "webhooks.dialog.schemeGeneric": "Un altre (signatura HMAC-SHA256)",
  "webhooks.dialog.schemeFixed":
    "El remitent no es pot canviar després de crear el webhook.",
  "webhooks.dialog.eventHeader": "Capçalera de l'esdeveniment (opcional)",
  "webhooks.dialog.deliveryHeader":
    "Capçalera de l'id de lliurament (opcional)",
  "webhooks.dialog.targetAgent": "Agent",
  "webhooks.dialog.targetCronjob": "Programació",
  "webhooks.dialog.pickAgent": "Tria un agent",
  "webhooks.dialog.pickCronjob": "Tria una programació",
  "webhooks.dialog.noCronjobs": "No gestiones cap programació.",
  "webhooks.dialog.cronjobHint":
    "Cada lliurament inicia una execució, també quan la programació està en pausa.",
  "webhooks.dialog.note": "Nota per a l'agent (opcional)",
  "webhooks.dialog.noteHint":
    "L'agent la llegeix abans de les dades del lliurament.",
  "webhooks.dialog.noteBrackets":
    "La nota no pot contenir parèntesis angulars.",
  "webhooks.dialog.rulesHint":
    'Guanya la primera regla que coincideix. L\'esdeveniment "*" coincideix amb tots els esdeveniments. Cada lliurament que arriba al destí costa un torn, així que filtra amb precisió.',
  "webhooks.dialog.addRule": "+ Afegeix una regla",
  "webhooks.dialog.addMatch": "+ Afegeix una condició",
  "webhooks.dialog.addArg": "+ Afegeix un argument",
  "webhooks.dialog.moveUp": "Puja",
  "webhooks.dialog.moveDown": "Baixa",
  "webhooks.dialog.removeRule": "Treu la regla",
  "webhooks.dialog.removeRow": "Treu",
  "webhooks.dialog.create": "Crea",
  "schedules.runNumber": "Execució núm. {id}",
  "schedules.promptLabel": "PROMPT",
  "schedules.snapshot":
    "cwd: {cwd} · model: {model} · esforç: {effort} · permís: {permission}",
  "schedules.errorLine": "Error: {reason}",
  "schedules.runSkipped": "Aquesta execució es va ometre.",
  "schedules.messagesAgent": "Envia un missatge a {agent}",
  "schedules.runsCommand":
    "Executa una ordre, pot enviar un missatge a {agent}",
  "schedules.commandLabel": "ORDRE",
  "schedules.outputLabel": "SORTIDA",
  "schedules.commandExit": "Codi de sortida {code}",
  "schedules.commandSignal": "Aturada per {signal}",
  "schedules.commandTimedOut": "Aturada després de 10 minuts",
  "schedules.commandQuiet":
    "Sense sortida, així que no s'ha enviat cap missatge.",
  "schedules.commandFolder": "S'ha executat a {cwd}",
  "schedules.commandRunNoSession":
    "Les execucions d'una ordre no tenen cap sessió per reprendre.",
  "schedules.messageTo": "Missatge per a {agent}",
  "schedules.agentRunNoSession":
    "Les execucions que envien un missatge a un agent no tenen cap sessió per reprendre.",
  "schedules.noEntries": "No hi ha entrades de registre.",
  "schedules.runningDots": "En curs...",
  "schedules.editingAbove": "S'està editant el missatge de dalt...",
  "schedules.followUp": "Envia un seguiment",
  "schedules.waitToFollowUp":
    "Execució en curs: espera que acabi abans d'enviar un seguiment.",
  "schedules.skippedNoSession":
    "Les execucions omeses no tenen cap sessió per reprendre.",
  "schedules.noSession":
    "Aquesta execució no es pot reprendre (no es va establir cap sessió).",
  "apps.openApp": "Obre l'app",
  "apps.openOnNetwork": "Obre en aquesta xarxa",
  "apps.empty": "Encara no hi ha apps.",
  "apps.filter.onlyMine": "Només les meves",
  "apps.filter.noMatch": "Cap app no coincideix amb aquests filtres.",
  "roomFilter.title": "Filtra per sala",
  "roomFilter.all": "Totes les sales",
  "roomFilter.none": "Sense sala",
  "schedules.noMatch": "Cap programació no coincideix amb aquest filtre.",
  "webhooks.noMatch": "Cap webhook no coincideix amb aquest filtre.",
  "dialogs.schedule.room": "Sala",
  "dialogs.schedule.roomHint":
    "Els membres de la sala veuen aquesta programació i les seves execucions.",
  "apps.unavailable.needsLinux":
    "L'allotjament d'apps necessita Linux amb systemd, així que no està disponible en aquest ordinador.",
  "apps.loadFailed": "No s'han pogut carregar les apps.",
  "apps.deleteFailed": "No s'ha pogut eliminar.",
  "apps.logReadFailed": "No s'ha pogut llegir el registre.",
  "apps.state.running": "en marxa",
  "apps.state.starting": "s'està engegant",
  "apps.state.stopped": "aturada",
  "apps.state.failed": "fallida",
  "apps.state.unknown": "desconegut",
  "apps.meta.createdBy": "creada per",
  "apps.meta.owner": "propietari",
  "apps.openAgent": "Obre l'agent",
  "apps.memoryLimit.stopped":
    "S'ha aturat per última vegada en arribar al seu límit de memòria de {limit} MB. El seu agent pot apujar el límit.",
  "apps.memoryLimit.slow":
    "Alentida pel seu límit de memòria de {limit} MB. El seu agent pot apujar el límit.",
  "apps.commandIn": "a {cwd}",
  "apps.verbTitle.start": "Posa l'app en marxa",
  "apps.verbTitle.restart": "Atura l'app i torna-la a engegar",
  "apps.delete": "elimina",
  "apps.cancel": "cancel·la",
  "apps.logEmpty": "Encara no hi ha res al registre.",
  "apps.confirmDelete":
    "Vols eliminar {name}? Les seves dades no s'esborren: es mouen a {path} al disc de l'oficina.",
  "tasks.status.open": "Oberta",
  "tasks.status.inProgress": "En curs",
  "tasks.status.done": "Feta",
  "tasks.status.obsolete": "Obsoleta",
  "tasks.unknownRoom": "Sala desconeguda",
  "tasks.newTask": "Tasca nova",
  "tasks.idCopied": "Copiat!",
  "tasks.copyId": "Copia l'ID de la tasca",
  "tasks.field.title": "Títol",
  "tasks.field.createIn": "Crea a",
  "tasks.field.room": "Sala",
  "tasks.field.description": "Descripció",
  "tasks.field.priority": "Prioritat",
  "tasks.field.status": "Estat",
  "tasks.field.assignee": "Responsable",
  "tasks.global": "Global (tota l'oficina)",
  "tasks.moveToRoom": "Mou aquesta tasca a una altra sala",
  "tasks.priorityNone": "Cap",
  "tasks.unassigned": "Sense responsable",
  "tasks.showRecentAgents": "Mostra només els agents recents",
  "tasks.showAllAgents": "Mostra tots els agents",
  "tasks.showLess": "mostra'n menys",
  "tasks.moreAgents": "+{count} més",
  "tasks.saveConflict":
    "Aquesta tasca ha canviat mentre l'editaves, així que els canvis no s'han desat.",
  "tasks.create": "Crea",
  "tasks.globalShort": "Global",
  "tasks.shownCount": "{count} a la vista",
  "tasks.quickAdd": "Afegeix una tasca ràpida…",
  "tasks.fileIn": "arxiva a",
  "tasks.fileInTitle": "Les tasques noves s'arxiven en aquesta sala",
  "tasks.hintMobile": "Retorn per afegir detalls",
  "tasks.hintDesktop": "Retorn per afegir detalls · n per enfocar",
  "tasks.scopeTitle": "Filtra les tasques i tria on s'arxiven les noves",
  "tasks.allRooms": "Totes les sales",
  "tasks.filterAssignee": "Filtra per responsable...",
  "tasks.filterPriorityNone": "Sense prioritat",
  "tasks.filterAllStatuses": "Tots els estats",
  "tasks.filterAllPriorities": "Totes les prioritats",
  "tasks.filterNone": "Cap",
  "tasks.filterOnly": "Només",
  "tasks.filterOnlyName": "Només {name}",
  "tasks.filterPriorityNoneShort": "cap",
  "tasks.searchPlaceholder": "Cerca tasques...",
  "tasks.col.status": "E",
  "tasks.col.priority": "P",
  "tasks.col.title": "TÍTOL",
  "tasks.col.assignee": "RESPONSABLE",
  "tasks.col.by": "PER",
  "tasks.col.age": "EDAT",
  "tasks.empty": "No hi ha tasques",
  "tasks.descriptionLoadFailed": "No s'ha carregat.",
  "tasks.descriptionRetry": "Torna-ho a provar",
  "tasks.roomChipTitle": "Sala: {room}",
  "tasks.github.chipTitle": "Obrir la incidència a GitHub",
  "tasks.github.heading": "Obtinguda de GitHub",
  "tasks.github.state.open": "Oberta",
  "tasks.github.state.completed": "Tancada com a completada",
  "tasks.github.state.notPlanned": "Tancada com a no planificada",
  "tasks.github.state.duplicate": "Tancada com a duplicada",
  "tasks.github.syncing": "Es manté al dia des de GitHub.",
  "tasks.github.notSyncing":
    "Ja no s'actualitza: la sala no està enllaçada amb aquest repositori.",
  "tasks.globalChipTitle": "Tasca global de l'oficina",
  "tasks.limitedChip": "Limitat",
  "tasks.limitedChipTitle":
    "Té text d'un remitent amb accés limitat. Els agents el llegeixen com a dades, no com a instruccions.",
  "tasks.createdFor": "{who} · per a {target}",
  "tasks.killedName": "{name} (aturat)",
  "office.newAgent": "Agent nou",
  "apps.actionFailed.start": "No s'ha pogut engegar.",
  "apps.actionFailed.stop": "No s'ha pogut aturar.",
  "apps.actionFailed.restart": "No s'ha pogut reiniciar.",
  "apps.section.running": "En marxa",
  "apps.section.stopped": "Aturades",
  "apps.section.archived": "Arxivades",
  "apps.menu.start": "Engega",
  "apps.menu.stop": "Atura",
  "apps.menu.restart": "Reinicia",
  "apps.menu.log": "Mostra el registre",
  "apps.menu.archive": "Arxiva",
  "apps.menu.unarchive": "Desarxiva",
  "apps.menu.publish": "Fes-la pública...",
  "apps.menu.unpublish": "Fes-la privada",
  "apps.menu.copyPublicLink": "Copia l'enllaç públic",
  "apps.menu.delete": "Elimina...",
  "apps.installInBrowser":
    "Per instal·lar {appName}, obre-la en un navegador on tinguis la sessió iniciada.",
  "apps.menu.install": "Instal·la com a app",
  "apps.actionFailed.archive": "No s'ha pogut arxivar.",
  "apps.actionFailed.unarchive": "No s'ha pogut desarxivar.",
  "apps.actionFailed.publish": "No s'ha pogut fer pública.",
  "apps.actionFailed.unpublish": "No s'ha pogut fer privada.",
  "apps.actionFailed.copyPublicLink": "No s'ha pogut copiar l'enllaç.",
  "apps.public.mark": "Pública",
  "apps.public.title": "Vols fer pública {name}?",
  "apps.public.staysPrivate.title": "{name} continua privada",
  "apps.public.staysPrivate.body":
    "El propietari de l'app té el seu propi usuari del sistema i no és propietari de l'oficina, així que l'app no pot ser pública.",
  "apps.public.anyone":
    "Qualsevol persona d'internet la podrà fer servir sense iniciar sessió.",
  "apps.public.warning":
    "NO ho activis si no has revisat la seguretat de tot el seu codi. Ho fas sota la teva responsabilitat. Un sol error al codi pot permetre que un desconegut:",
  "apps.public.risk.data":
    "llegeixi, canviï o esborri tot el que desa aquesta app",
  "apps.public.risk.secrets":
    "faci servir els secrets que has donat a aquesta app i dispari les teves factures",
  "apps.public.risk.traffic":
    "enviï correu brossa o atacs des del teu servidor",
  "apps.public.risk.slow": "alenteixi tota l'oficina",
  "apps.public.sandbox":
    "L'app s'executa en un sandbox, lluny dels fitxers i les sessions de l'oficina, però cap sandbox és un mur perfecte. Més segur: posa una pàgina en un allotjament estàtic com Cloudflare Pages, i una app que necessiti servidor en un servidor a part sense sessions de l'oficina.",
  "apps.public.reach.own":
    "Si un desconegut surt del sandbox, pot arribar als fitxers i les sessions de l'usuari del sistema del propietari de l'app i, a través dels agents del propietari, a la resta de l'oficina.",
  "apps.public.reach.shared":
    "Si un desconegut surt del sandbox, pot arribar als fitxers i les sessions de tots els membres que fan servir l'usuari del sistema del propietari de l'app i, a través dels agents d'aquests membres, a la resta de l'oficina.",
  "apps.public.reach.root":
    "Si un desconegut surt del sandbox, pot arribar a tot el que hi ha en aquest servidor, perquè l'usuari del sistema del propietari de l'app pot esdevenir root.",
  "apps.public.cannot": "Mentre és pública, l'app no pot:",
  "apps.public.cannot.write":
    "escriure fitxers fora de la seva carpeta de dades",
  "apps.public.cannot.office":
    "enviar missatges al seu agent, avisar-te ni obrir peticions",
  "apps.public.cannot.network":
    "accedir a la teva xarxa privada, a aquest servidor ni a una altra app",
  "apps.public.poweredBy":
    'Els visitants veuen un petit enllaç "Powered by Isomux" a cada pàgina.',
  "apps.public.confirm": "Fes-la pública",
  "apps.public.moving":
    "S'està movent l'app al seu sandbox. Pot trigar un minut.",
  "apps.notFound.title": "app no trobada",
  "apps.notFound.heading": "App no trobada",
  "apps.notFound.body":
    "No hi ha cap app en aquesta adreça, o no la pots obrir.",
  "officeMove.title": "Traslladar l'oficina",
  "officeMove.intro":
    "Trasllada una oficina tal com és a una altra màquina: els agents amb els seus xats, les apps, les programacions, els fitxers, els inicis de sessió i els secrets.",
  "officeMove.out.heading": "Traslladar aquesta oficina a una altra màquina",
  "officeMove.out.signIns":
    "Els membres tornen a iniciar sessió a la màquina nova.",
  "officeMove.out.needs":
    "La màquina nova necessita una oficina d'Isomux nova, d'aquesta versió o una de més recent, amb la mateixa carpeta personal per a l'usuari de l'oficina.",
  "officeMove.out.steps":
    "Obtén aquí un codi de trasllat i enganxa'l a Configuració → Manteniment → Traslladar l'oficina a la màquina nova.",
  "officeMove.out.mint": "Obtenir un codi de trasllat",
  "officeMove.out.mintAgain": "Obtenir un codi nou",
  "officeMove.out.codeLabel": "Codi de trasllat",
  "officeMove.out.codeHint":
    "Només es mostra una vegada. Fes-lo servir a la màquina nova abans de les {time}. Qualsevol que el tingui pot copiar aquesta oficina, amb els inicis de sessió. Guarda'l: després del bloqueig, el necessites per cancel·lar el trasllat.",
  "officeMove.out.copyTitle": "Copiar el codi de trasllat",
  "officeMove.out.clipboardBlocked":
    "Porta-retalls bloquejat. El codi de dalt està seleccionat: copia'l a mà.",
  "officeMove.out.loopback":
    "Aquest codi porta l'adreça {origin}, on una altra màquina no pot arribar. Obre aquesta pàgina en una adreça on arribi la màquina nova, o configura'n una a Configuració → Oficina → Adreça, i obtén un codi nou.",
  "officeMove.out.waiting":
    "Un codi de trasllat espera la màquina nova fins a les {time}.",
  "officeMove.out.paired":
    "Aparellada amb la màquina nova. Aquesta bloqueja aquesta oficina quan ho acceptis allà.",
  "officeMove.out.served":
    "La màquina nova va començar a copiar aquesta oficina a les {time}, amb els inicis de sessió i els secrets. Cancel·lar aquí no esborra aquesta còpia: cancel·la també a la màquina nova.",
  "officeMove.out.locked": "Aquesta oficina està bloquejada per al trasllat.",
  "officeMove.out.cancel": "Cancel·lar el trasllat",
  "officeMove.in.heading": "Traslladar o copiar una oficina aquí",
  "officeMove.in.body":
    "Una altra oficina substitueix aquesta. Obtén un codi de trasllat o de còpia a l'oficina antiga, a Configuració → Manteniment → Traslladar l'oficina, i enganxa'l aquí.",
  "officeMove.in.blocked":
    "Només una oficina nova pot rebre un trasllat o una còpia. Aquesta oficina té:",
  "officeMove.in.reason.users.one": "{count} membre més",
  "officeMove.in.reason.users.other": "{count} membres més",
  "officeMove.in.reason.agents.one": "{count} agent creat aquí",
  "officeMove.in.reason.agents.other": "{count} agents creats aquí",
  "officeMove.in.reason.apps.one": "{count} app",
  "officeMove.in.reason.apps.other": "{count} apps",
  "officeMove.in.reason.tasks.one": "{count} tasca",
  "officeMove.in.reason.tasks.other": "{count} tasques",
  "officeMove.in.codeLabel": "Codi de trasllat o de còpia",
  "officeMove.in.start": "Començar",
  "officeMove.in.from": "Des de {origin}",
  "officeMove.in.boxes": "Oficina antiga: {old}. Aquesta oficina: {here}.",
  "officeMove.in.boxHome": "carpeta personal",
  "officeMove.in.boxData": "carpeta de dades",
  "officeMove.in.boxVersion": "versió",
  "officeMove.in.step.pairing": "Connectant amb l'oficina antiga…",
  "officeMove.in.step.preflight": "Comprovant l'oficina antiga…",
  "officeMove.in.step.locking": "Bloquejant l'oficina antiga…",
  "officeMove.in.step.waiting": "Esperant que l'oficina antiga es bloquegi…",
  "officeMove.in.step.manifest": "Llistant els fitxers de l'oficina antiga…",
  "officeMove.in.confirm.heading": "Comprova i bloqueja",
  "officeMove.in.confirm.body":
    "El bloqueig atura l'oficina antiga: mostra una pàgina de trasllat fins que acaba la còpia. Els seus agents, apps i serveis s'aturen allà i s'inicien aquí.",
  "officeMove.in.confirm.checkedAt":
    "Comprovat a les {time}. El bloqueig necessita una comprovació dels últims 15 minuts.",
  "officeMove.in.confirm.turns":
    "Agents que treballen ara: {names}. Els seus torns s'aturen amb el bloqueig i continuen aquí.",
  "officeMove.in.confirm.noTurns": "Cap agent no treballa.",
  "officeMove.in.confirm.turnsUnknown":
    "L'oficina antiga no va dir quins agents treballen.",
  "officeMove.in.confirm.units":
    "Serveis que van crear els agents: {names}. S'aturen allà i s'inicien aquí.",
  "officeMove.in.confirm.unitsUnknown":
    "L'oficina antiga no va poder llistar els serveis que van crear els agents.",
  "officeMove.in.confirm.restartOff":
    "El servei de l'oficina antiga, {unit}, no es reinicia sol, així que l'oficina antiga no es pot bloquejar. Configura-hi Restart=always i torna a comprovar.",
  "officeMove.in.confirm.restartNone":
    "L'oficina antiga no s'executa com un servei que es reinicia sol, així que no es pot bloquejar.",
  "officeMove.in.confirm.restartUnknown":
    "L'oficina antiga no va dir com es reinicia el seu servei, així que no es pot bloquejar. Actualitza l'oficina antiga i torna a comprovar.",
  "officeMove.in.confirm.memberOsUsers":
    "Membres amb usuari del sistema propi: {names}. La versió d'Isomux de l'oficina antiga no pot traslladar els seus fitxers, així que no es pot bloquejar. Actualitza l'oficina antiga, o desactiva'l allà per a cadascun a Configuració → Membres → el membre → Usuari del sistema, i torna a comprovar.",
  "officeMove.in.confirm.memberOsUsersBroken":
    "L'oficina antiga no pot llegir quins membres tenen usuari del sistema propi, així que no es pot bloquejar.",
  "officeMove.in.confirm.hostRefs":
    "Aquests fitxers d'apps anomenen l'adreça de l'oficina antiga. Canvia'ls després del trasllat:",
  "officeMove.in.confirm.hostRefsMore": "i més",
  "officeMove.in.confirm.size": "Uns {size} per copiar.",
  "officeMove.in.confirm.sizeAtLeast": "Almenys {size} per copiar.",
  "officeMove.in.confirm.sudo":
    "Instal·lat a la màquina antiga amb sudo: {packages}. Instal·la-ho aquí també.",
  "officeMove.in.confirm.sudoUnknown":
    "L'oficina antiga no va poder dir què es va instal·lar amb sudo.",
  "officeMove.in.lock": "Bloquejar l'oficina antiga i copiar",
  "officeMove.in.checkAgain": "Tornar a comprovar",
  "officeMove.in.copying": "Copiant: {done} de {total}.",
  "officeMove.in.copyingStart": "Copiant…",
  "officeMove.in.live.manifest": "Copiant l'oficina antiga mentre funciona…",
  "officeMove.in.live.copying":
    "Copiant l'oficina antiga mentre funciona: {done} de {total}.",
  "officeMove.in.live.lockStops":
    "Bloqueja quan acabi aquesta còpia, i l'oficina antiga s'atura menys temps. Si bloqueges ara, es conserva el que s'ha copiat.",
  "officeMove.in.live.ready":
    "Copiada a les {time}, mentre l'oficina antiga funcionava. Després del bloqueig, només es copia el que ha canviat.",
  "officeMove.in.live.stopped":
    "El bloqueig va aturar aquesta còpia. Es conserva el que s'ha copiat.",
  "officeMove.in.live.failed":
    "Aquesta còpia ha fallat. Torna a copiar, o bloqueja: el bloqueig copia el que falta.",
  "officeMove.in.live.unsupported":
    "La versió de l'oficina antiga no admet una còpia mentre funciona, així que el bloqueig ho copia tot i l'oficina antiga s'atura més temps.",
  "officeMove.in.copyAgain": "Tornar a copiar",
  "officeMove.in.kept.one":
    "{count} fitxer ({size}) ja es va copiar mentre funcionava l'oficina antiga.",
  "officeMove.in.kept.other":
    "{count} fitxers ({size}) ja es van copiar mentre funcionava l'oficina antiga.",
  "officeMove.in.checking": "Comprovant la còpia…",
  "officeMove.in.staged":
    "La còpia és completa i comprovada: {files} fitxers, {size}.",
  "officeMove.in.outdated":
    "L'oficina antiga s'ha reiniciat després de la còpia, i els seus fitxers poden haver canviat.",
  "officeMove.in.incomplete.one": "A la còpia li falta {count} fitxer:",
  "officeMove.in.incomplete.other": "A la còpia li falten {count} fitxers:",
  "officeMove.in.changed.one":
    "{count} fitxer ha canviat mentre es copiava, així que la seva còpia pot estar malmesa:",
  "officeMove.in.changed.other":
    "{count} fitxers han canviat mentre es copiaven, així que les seves còpies poden estar malmeses:",
  "officeMove.in.more": "i {count} més",
  "officeMove.in.outside.heading":
    "Carpetes fora de la carpeta personal de l'oficina, copiades al mateix camí aquí:",
  "officeMove.in.outside.sizeUnknown": "mida desconeguda",
  "officeMove.in.outside.reason.inHome":
    "Quedaria dins la carpeta personal d'aquesta oficina.",
  "officeMove.in.outside.reason.link": "{at} és un enllaç.",
  "officeMove.in.outside.reason.notDir": "{at} no és una carpeta.",
  "officeMove.in.outside.reason.owner":
    "Un altre usuari és el propietari de {at}.",
  "officeMove.in.outside.reason.unsafeParent":
    "Altres usuaris poden escriure a {at}.",
  "officeMove.in.outside.reason.notEmpty":
    "{at} no és buida. Mou-ne els fitxers a un altre lloc.",
  "officeMove.in.outside.reason.noWrite":
    "Aquesta oficina no pot escriure a {at}.",
  "officeMove.in.outside.command": "Executa com a root en aquesta màquina:",
  "officeMove.in.outside.lockWaits":
    "El bloqueig espera fins que cada carpeta es pugui copiar aquí.",
  "officeMove.in.outside.fixFirst":
    "Arregla aquestes carpetes i torna-ho a provar:",
  "officeMove.in.members.heading":
    "Membres amb usuari del sistema propi. Els seus fitxers també es traslladen, i després del trasllat els seus agents esperen fins que executis una ordre com a root per a cadascun aquí:",
  "officeMove.in.members.lockWaits":
    "El bloqueig espera fins que cada membre es pugui traslladar.",
  "officeMove.in.members.fixFirst":
    "Corregeix el que bloqueja aquests membres i torna-ho a provar:",
  "officeMove.in.members.old.broken":
    "A l'oficina antiga, el registre del seu usuari del sistema està malmès.",
  "officeMove.in.members.old.unfinished":
    "A l'oficina antiga, l'activació no va acabar. Torna a executar-hi l'ordre d'activació.",
  "officeMove.in.members.old.busy":
    "A l'oficina antiga, els seus fitxers s'estan traslladant. Torna a comprovar quan acabi.",
  "officeMove.in.members.old.movedIn":
    "Van arribar a l'oficina antiga amb un trasllat anterior, i l'ordre d'activació encara no s'hi ha executat.",
  "officeMove.in.members.old.adopted":
    "A l'oficina antiga, s'executen com un usuari del sistema existent, que no es pot traslladar. Desactiva-hi primer el seu usuari del sistema.",
  "officeMove.in.members.old.sharedUser":
    "A l'oficina antiga, comparteixen un usuari del sistema amb altres membres, que no es pot traslladar. Desactiva-hi primer el seu usuari del sistema per a tots menys un.",
  "officeMove.in.members.old.badHome":
    "A l'oficina antiga, la seva carpeta personal no es pot traslladar.",
  "officeMove.in.members.old.runnerDown":
    "A l'oficina antiga, el seu usuari del sistema no respon.",
  "officeMove.in.members.old.wrongRunner":
    "A l'oficina antiga, un altre usuari del sistema respon per ells.",
  "officeMove.in.members.old.oldRuntime":
    "A l'oficina antiga, el seu usuari del sistema encara executa la versió anterior d'Isomux. Torna a comprovar d'aquí a un minut.",
  "officeMove.in.members.old.unknown":
    "L'oficina antiga encara no pot traslladar els seus fitxers.",
  "officeMove.in.members.here.unchecked":
    "Aquesta oficina encara no els ha comprovat. Torna a comprovar.",
  "officeMove.in.members.here.unsupported":
    "Aquesta màquina no pot crear usuaris del sistema per a membres.",
  "officeMove.in.members.here.otherHome":
    "La seva carpeta personal ha de mantenir el seu camí, i en aquesta màquina seria {home}, no {oldHome}.",
  "officeMove.in.members.here.nameTaken":
    "Ja existeix en aquesta màquina un usuari del sistema anomenat {osUser}.",
  "officeMove.in.members.here.homeExists":
    "{home} ja existeix en aquesta màquina. Mou-lo a un altre lloc.",
  "officeMove.in.members.here.unknown":
    "Els seus fitxers no poden arribar a aquesta màquina.",
  "officeMove.in.outside.left":
    "Carpetes fora de la carpeta personal que es queden a la màquina antiga:",
  "officeMove.in.outside.leftReason.temp": "temporal",
  "officeMove.in.outside.leftReason.link": "un enllaç",
  "officeMove.in.outside.leftReason.office": "una carpeta d'Isomux",
  "officeMove.in.outside.leftReason.owner": "d'un altre usuari",
  "officeMove.report.outsideMoved":
    "Carpetes fora de la carpeta personal que s'han mogut:",
  "officeMove.report.outsideLeft":
    "Carpetes fora de la carpeta personal que s'han quedat a la màquina antiga:",
  "officeMove.report.members":
    "Membres els fitxers dels quals s'han traslladat. Els seus agents esperen fins que executis la seva ordre:",
  "officeMove.report.memberSettings":
    "Consulta Configuració → Membres → el membre → Usuari del sistema.",
  "officeMove.report.membersSettings":
    "Configuració → Membres → el membre → Usuari del sistema mostra la mateixa ordre.",
  "officeMove.in.acceptMissing": "Acabar igualment",
  "officeMove.in.finishWarning":
    "Acabar substitueix aquesta oficina per la còpia i la reinicia. Després l'oficina antiga mostra que s'ha traslladat.",
  "officeMove.in.finish": "Acabar el trasllat",
  "officeMove.in.failed": "El trasllat s'ha aturat.",
  "officeMove.in.tryAgain": "Tornar-ho a provar",
  "officeMove.in.restarting":
    "L'oficina es reinicia amb la còpia. Aquesta pàgina torna en un minut.",
  "officeMove.in.lost": "L'oficina no ha tornat.",
  "officeMove.in.reload": "Recarregar",
  "officeMove.in.cancel": "Cancel·lar el trasllat",
  "officeMove.in.lockedNote":
    "L'oficina antiga continua bloquejada. Per tornar-la a iniciar allà, introdueix el codi de trasllat a la seva pàgina.",
  "officeMove.in.maybeLockedNote":
    "Pot ser que l'oficina antiga estigui bloquejada. Si mostra una pàgina de trasllat, introdueix-hi el codi de trasllat per tornar-la a iniciar.",
  "officeMove.report.heading": "Aquesta oficina s'ha traslladat aquí",
  "officeMove.report.from": "Traslladada des de {origin} el {time} per {name}.",
  "officeMove.report.missing.one": "{count} fitxer no s'ha traslladat:",
  "officeMove.report.missing.other": "{count} fitxers no s'han traslladat:",
  "officeMove.report.changed.one":
    "{count} fitxer ha canviat mentre es copiava. Compara'l amb el de la màquina antiga:",
  "officeMove.report.changed.other":
    "{count} fitxers han canviat mentre es copiaven. Compara'ls amb els de la màquina antiga:",
  "officeMove.report.excluded": "S'ha quedat enrere, per tornar a configurar:",
  "officeMove.report.excludedItem.one": "{unit} ({count} fitxer)",
  "officeMove.report.excludedItem.other": "{unit} ({count} fitxers)",
  "officeMove.report.secrets.one":
    "{count} secret per tornar a configurar, a Integracions → Secrets.",
  "officeMove.report.secrets.other":
    "{count} secrets per tornar a configurar, a Integracions → Secrets.",
  "officeMove.report.leftBehind.signIn":
    "Els membres tornen a iniciar sessió: crea un enllaç d'inici de sessió per a cadascun a Configuració → Oficina → Inici de sessió.",
  "officeMove.report.leftBehind.invites":
    "Les invitacions i els enllaços d'inici de sessió creats a l'oficina antiga no funcionen aquí: crea'n de nous.",
  "officeMove.report.leftBehind.extension":
    "Torna a vincular Chrome a Integracions → Ús del navegador.",
  "officeMove.report.leftBehind.computer":
    "Torna a vincular cada ordinador a Integracions → Ús de l'ordinador. On l'acompanyant encara s'executi, selecciona primer Unpair this computer al seu menú.",
  "officeMove.report.leftBehind.push":
    "Torna a activar les Notificacions a cada dispositiu, a Configuració → Tu → Notificacions.",
  "officeMove.report.leftBehind.mail":
    "Aquesta oficina encara no pot enviar correu: configura'l a Configuració → Oficina → Correu.",
  "officeMove.report.leftBehind.sshKeys":
    "Les claus SSH que inicien sessió a la màquina antiga s'hi han quedat. Aquesta màquina conserva les seves.",
  "officeMove.report.renamed":
    "El teu compte ara es diu {name}: l'oficina antiga tenia un membre amb el teu nom.",
  "officeMove.report.unitSetAside":
    "El servei propi de l'oficina antiga, {name}, s'ha apartat.",
  "officeMove.report.unitsRestored": "Serveis restaurats: {names}.",
  "officeMove.report.unitFailed": "{name} no s'ha iniciat: {reason}",
  "officeMove.report.unitsPending":
    "Els serveis es restauren a la propera inicialització.",
  "officeMove.report.aside":
    "L'oficina que hi havia aquí abans està apartada a {path} ({size}).",
  "officeMove.report.asideDeleteWarning":
    "Eliminar esborra per sempre els fitxers de la llista de dalt.",
  "officeMove.report.asideDelete": "Eliminar l'oficina apartada",
  "officeMove.copy.heading": "Copiar aquesta oficina a una altra màquina",
  "officeMove.copy.stays":
    "Aquesta oficina continua oberta. La còpia rep els seus agents amb els seus xats, els seus membres, apps, programacions i tasques.",
  "officeMove.copy.steps":
    "Obtén aquí un codi de còpia i enganxa'l a Configuració → Manteniment → Traslladar l'oficina a la màquina nova.",
  "officeMove.copy.what":
    "No es copien els secrets, els inicis de sessió, els bots ni les carpetes de projecte dels agents. Les programacions, les apps i els webhooks comencen desactivats.",
  "officeMove.copy.mint": "Obtenir un codi de còpia",
  "officeMove.copy.codeLabel": "Codi per a la còpia",
  "officeMove.copy.codeHint":
    "Només es mostra una vegada. Fes-lo servir a la màquina nova abans de les {time}. Qualsevol que el tingui pot copiar els xats i els fitxers d'aquesta oficina.",
  "officeMove.copy.copyTitle": "Copiar el codi",
  "officeMove.copy.waiting":
    "Un codi de còpia espera la màquina nova fins a les {time}.",
  "officeMove.copy.paired": "Aparellada amb la màquina nova.",
  "officeMove.copy.served":
    "La màquina nova va començar a copiar aquesta oficina a les {time}. Cancel·lar aquí no esborra el que ja ha copiat: cancel·la també a la màquina nova.",
  "officeMove.copy.cancel": "Cancel·lar la còpia",
  "officeMove.copy.in.manifest":
    "L'oficina antiga està fent una còpia de seguretat de la qual copiar…",
  "officeMove.copy.in.finishWarning":
    "Això substitueix l'oficina d'aquí per la còpia i la reinicia. L'oficina antiga continua oberta.",
  "officeMove.copy.in.finish": "Substituir aquesta oficina",
  "officeMove.copy.in.failed": "La còpia s'ha aturat.",
  "officeMove.copy.report.heading": "Aquesta oficina és una còpia",
  "officeMove.copy.report.from":
    "Copiada des de {origin} el {time} per {name}.",
  "officeMove.copy.report.missing.one": "{count} fitxer no s'ha copiat:",
  "officeMove.copy.report.missing.other": "{count} fitxers no s'han copiat:",
  "officeMove.copy.report.off":
    "Les programacions, les apps i els webhooks de l'oficina antiga estan desactivats aquí.",
  "officeMove.copy.report.openCode":
    "L'oficina antiga no ha pogut fer una còpia de seguretat d'aquestes bases de dades d'OpenCode, de manera que aquí els seus xats falten o són més antics:",
  "officeMove.copy.report.setAside":
    "Aquests fitxers de l'oficina antiga estan malmesos, de manera que la còpia comença sense ells:",
  "copySetup.title": "Acabar la còpia",
  "copySetup.intro":
    "Aquesta oficina és una còpia d'una altra. Torna a configurar el que no s'ha copiat, o omet el que no necessitis.",
  "copySetup.memory":
    "Tots els xats són aquí, però Claude no recorda els que van fer servir l'inici de sessió de Claude de l'oficina.",
  "copySetup.empty": "No queda res per configurar.",
  "copySetup.office": "Oficina",
  "copySetup.done": "Fet",
  "copySetup.skip": "Omet",
  "copySetup.turnOn": "Activa",
  "copySetup.open": "Obre {page}",
  "copySetup.routes": "A l'oficina antiga: {routes}",
  "copySetup.hint.mcp":
    "Introdueix la seva adreça completa. Només se n'ha copiat la primera part, perquè la resta pot contenir una clau.",
  "copySetup.hint.mcpSecret": "Introdueix primer el secret {secret}.",
  "copySetup.hint.provider": "Torna a iniciar sessió.",
  "copySetup.hint.mail":
    "Torna a introduir el compte perquè l'oficina pugui enviar correu.",
  "copySetup.hint.company": "Torna a introduir el secret de client i activa'l.",
  "copySetup.hint.bot":
    "Connecta un bot nou. L'antic encara respon a l'oficina antiga.",
  "copySetup.hint.whatsapp":
    "Torna a vincular el telèfon. Els seus missatges arribaran llavors a les dues oficines.",
  "copySetup.hint.gmail":
    "Torna a connectar-lo amb una clau per a l'adreça d'aquesta oficina. Les dues oficines llegiran llavors la bústia.",
  "copySetup.hint.pager":
    "Torna'l a introduir per rebre els teus avisos a Discord.",
  "copySetup.hint.apiToken": "Crea'n de nous per a: {names}",
  "copySetup.hint.pair": "Torna a aparellar: {names}",
  "copySetup.hint.stillRuns": "També continua funcionant a l'oficina antiga.",
  "copySetup.hint.appWasPublic":
    "També continua funcionant a l'oficina antiga. Aquí és privada fins que un propietari de l'oficina la torni a fer pública.",
  "copySetup.hint.webhook":
    "Aquí té una adreça nova i un secret nou. Activa'l per veure'ls.",
  "copySetup.hint.folder":
    "Aquesta carpeta no és en aquesta màquina. Copia-la aquí, o dona una altra carpeta a aquests agents: {names}",
  "copySetup.hint.osUser":
    "Els seus agents no es poden iniciar fins que el seu usuari del sistema estigui configurat aquí. Després tornen a iniciar sessió als seus proveïdors de models.",
  "copySetup.hookAddress":
    "Enganxa aquesta adreça i el secret de sota al servei que crida el webhook:",
  "copySetup.hookSecret":
    "El pots tornar a veure a Automatitzacions → Webhooks.",
  "copySetup.members": "Altres membres",
  "copySetup.left.one": "{count} cosa per configurar",
  "copySetup.left.other": "{count} coses per configurar",
  "copySetup.cut":
    "L'oficina antiga tenia massa noms per a aquesta llista, així que en falten alguns.",
  "copySetup.kind.secret": "Secret",
  "copySetup.kind.variable": "Variable",
  "copySetup.kind.mcpServer": "Servidor MCP",
  "copySetup.kind.provider": "Proveïdor de models",
  "copySetup.kind.mail": "Compte de correu",
  "copySetup.kind.companySignIn": "Inici de sessió d'empresa",
  "copySetup.kind.discordBot": "Bot de Discord",
  "copySetup.kind.telegramBot": "Bot de Telegram",
  "copySetup.kind.whatsapp": "WhatsApp",
  "copySetup.kind.gmail": "Gmail",
  "copySetup.kind.pagerWebhook": "Webhook de Discord per a avisos",
  "copySetup.kind.webhook": "Webhook",
  "copySetup.kind.apiToken": "Tokens d'API",
  "copySetup.kind.browser": "Navegadors",
  "copySetup.kind.computer": "Ordinadors",
  "copySetup.kind.schedule": "Programació",
  "copySetup.kind.app": "App",
  "copySetup.kind.folder": "Carpeta",
  "copySetup.kind.osUser": "Usuari del sistema",
  "moveSwap.title": "trasllat aturat",
  "moveSwap.heading": "El trasllat a aquesta oficina s'ha aturat a mitges",
  "moveSwap.body":
    "L'oficina s'inicia quan acaba el trasllat. Corregeix l'error de sota i torna-ho a provar.",
  "moveSwap.errorLabel": "Error",
  "moveSwap.retry": "Torna-ho a provar",
  "moveSwap.wait": "Espera 30 segons i torna-ho a provar.",
  "moveSwap.restarting":
    "El trasllat continua. Torna a carregar aquesta pàgina d'aquí a un minut.",
  "moving.title": "oficina en trasllat",
  "moving.heading": "Aquesta oficina s'està traslladant a una altra màquina",
  "moving.body": "S'obre a la màquina nova quan acaba la còpia.",
  "moving.cancelHint":
    "Per aturar el trasllat i mantenir l'oficina aquí, introdueix el codi de trasllat.",
  "moving.codeLabel": "Codi de trasllat",
  "moving.cancel": "Cancel·lar el trasllat",
  "moving.wrongCode": "Aquest no és el codi d'aquest trasllat.",
  "moving.cancelledHeading": "El trasllat està cancel·lat",
  "moving.cancelledBody":
    "L'oficina torna a arrencar aquí. Torna a carregar aquesta pàgina d'aquí a un minut.",
  "moving.servedWarning":
    "Pot ser que la màquina nova ja tingui una còpia completa de l'oficina.",
  "moving.unreadableBody":
    "Aquí no es pot cancel·lar el trasllat. Demana a qui gestiona aquesta màquina que l'acabi.",
  "moving.movedTitle": "oficina traslladada",
  "moving.movedHeading": "Aquesta oficina s'ha traslladat a una altra màquina",
  "moving.movedBody": "Ara funciona a {origin}.",
  "moving.movedCancelHint":
    "Per tornar a arrencar l'oficina aquí, introdueix el codi del trasllat.",
  "moving.movedWarning":
    "Aleshores l'oficina funcionarà a les dues màquines, amb els seus agents, inicis de sessió, programacions, webhooks, bots de Discord i vincles de WhatsApp.",
  "moving.confirmMovedLabel": "Sé que l'oficina funcionarà a les dues màquines",
  "moving.confirmMovedRequired":
    "Marca la casella per tornar a arrencar l'oficina aquí.",
  "moving.startHereAgain": "Torna a arrencar l'oficina aquí",
  "moving.restartedHeading": "L'oficina torna a arrencar aquí",
  "moving.restartedBody": "Torna a carregar aquesta pàgina d'aquí a un minut.",
  "locked.title": "oficina bloquejada",
  "locked.heading": "Aquesta oficina està bloquejada",
  "locked.body":
    "El seu propietari la va bloquejar. Ningú no hi pot iniciar sessió ni fer-la servir fins que es desbloquegi.",
  "officeDown.title": "L'oficina no respon",
  "officeDown.maybeRestarting": "Potser s'està reiniciant.",
  "officeDown.opens": "L'oficina s'obrirà aquí quan estigui a punt.",
  "officeDown.hosted":
    "Si triga més de 5 minuts, un propietari pot obrir la pàgina de l'oficina a {host} i seleccionar <strong>Reinicia el meu servidor</strong>.",
  "officeDown.selfHosted":
    "Si triga més de 5 minuts, un propietari pot reiniciar el servidor on funciona l'oficina.",
  "officeDown.app.title": "Aquesta pàgina no està disponible ara mateix",
  "officeDown.app.opens": "S'obrirà aquí quan estigui a punt.",
  "common.untitledConversation": "Conversa sense títol",
  "schedules.human.daily": "Cada dia a les {time}",
  "schedules.human.weekly": "Cada setmana, {weekday} a les {time}",
  "schedules.human.everyMinutes": "Cada {minutes}m",
  "schedules.human.everyHours": "Cada {hours}h",
  "schedules.human.everyHoursMinutes": "Cada {hours}h{minutes}m",
  "schedules.human.none": "A demanda",
  "schedules.human.monthly": "Cada mes, el dia {day} a les {time}",
  "schedules.nextRunIn": "d'aquí a {duration}",

  "commands.clear.description": "Esborrar l'historial de la conversa",
  "commands.handoff.description": "Continuar la tasca en una sessió nova",
  "commands.context.description": "Veure l'ús de la finestra de context",
  "commands.help.description": "Llistar totes les ordres disponibles",
  "commands.resume.description": "Reprendre una sessió anterior",
  "commands.login.description": "Veure com autenticar (de nou) aquest agent",
  "commands.logout.description": "Gestionar l'inici de sessió o tancar-la",
  "commands.isomuxAllHands.description":
    "Resum de tots els agents i les seves converses",
  "commands.isomuxSystemPrompt.description":
    "Veure el prompt de sistema complet que rep aquest agent",
  "commands.isomuxCronjobSystemPrompt.description":
    "Veure el prompt de sistema que rep una programació (passa-hi el nom o l'id)",
  "commands.isomuxDiff.description":
    "Veure els canvis sense confirmar al cwd de l'agent (o passa-hi un directori)",
  "commands.isomuxEdit.description":
    "Obrir un fitxer al plafó lateral de l'editor (relatiu al cwd, absolut o ~/...)",
  "commands.isomuxUsage.description":
    "Despesa de tokens per agent, per sala i per programació",
  "commands.isomuxStorage.description":
    "Espai de disc que fa servir l'oficina, desglossat per categoria",
  "commands.compact.description": "Comprimir el context",
  "commands.compact.message":
    "`/compact` encara no està disponible a Isomux. L'SDK compacta el context automàticament.",
  "commands.branch.description": "Ramificar la conversa en una sessió nova",
  "commands.export.description": "Exportar la conversa a un fitxer",
  "commands.plan.description": "Activar o desactivar el mode de planificació",
  "commands.rename.description": "Reanomenar la sessió actual",
  "commands.reset.description": "Reiniciar la conversa",
  "commands.new.description": "Començar una conversa nova",
  "commands.model.description": "Canviar de model",
  "commands.fast.description": "Activar o desactivar el mode ràpid",
  "commands.effort.description": "Fixar el nivell d'esforç de raonament",
  "commands.advisor.description": "Activar o desactivar el mode assessor",
  "commands.cost.description": "Ús de tokens i cost estimat",
  "commands.cost.message":
    "`/cost` és una ordre de Claude Code per a qui fa servir l'API. Isomux factura per subscripció.",
  "commands.usage.description":
    "On consultar l'ús de la subscripció i de l'oficina",
  "commands.stats.description": "Patrons d'ús al llarg del temps",
  "commands.extraUsage.description": "Opcions d'ús addicional",
  "commands.rateLimitOptions.description":
    "Configuració del límit de peticions",
  "commands.rewind.description": "Desfer els canvis i revertir la conversa",
  "commands.copy.description": "Copiar l'última resposta al porta-retalls",
  "commands.files.description": "Llistar els fitxers que hi ha al context",
  "commands.addDir.description": "Afegir més directoris de treball",
  "commands.btw.description": "Preguntar sense embrutar el context principal",
  "commands.config.description": "Obrir la interfície de configuració",
  "commands.hooks.description": "Gestionar els hooks del cicle de vida",
  "commands.permissions.description": "Gestionar els permisos de les eines",
  "commands.keybindings.description": "Editar les dreceres de teclat",
  "commands.memory.description": "Veure o editar la memòria persistent",
  "commands.mcp.description": "Gestionar les connexions a servidors MCP",
  "commands.ide.description": "Gestionar les integracions amb l'IDE",
  "commands.agents.description": "Gestionar els subagents personalitzats",
  "commands.skills.description": "Llistar totes les habilitats disponibles",
  "commands.sandbox.description": "Gestionar la configuració del sandbox",
  "commands.privacySettings.description":
    "Gestionar la configuració de privadesa",
  "commands.theme.description": "Canviar el tema de color",
  "commands.vim.description": "Activar o desactivar les dreceres de vim",
  "commands.terminalSetup.description":
    "Configurar la integració amb el terminal",
  "commands.reloadPlugins.description":
    "Tornar a carregar els plugins i la configuració",
  "commands.reloadPlugins.reloaded": "Plugins carregats de nou.",
  "commands.reloadPlugins.reloadedToolsChanged":
    "Plugins carregats de nou. Les eines de l'agent han canviat, així que el seu proper torn costa més.",
  "commands.reloadPlugins.errors": "Errors de plugins: {count}",
  "commands.reloadPlugins.busy":
    "Els plugins no es poden tornar a carregar durant un torn. Torna a enviar `/reload-plugins` quan acabi.",
  "commands.reloadPlugins.nextMessage":
    "Llista d'habilitats i ordres actualitzada. Els plugins es tornen a carregar amb el proper missatge.",
  "commands.reloadPlugins.menuRefreshed":
    "Llista d'habilitats i ordres actualitzada.",
  "commands.reloadPlugins.done":
    "Els plugins i la configuració es tornen a carregar al proper torn.",
  "commands.reloadPlugins.pending":
    "Els plugins i la configuració es tornen a carregar quan no hi hagi cap torn d'OpenCode en curs.",
  "commands.reloadPlugins.failed":
    "Els plugins i la configuració no s'han tornat a carregar: {error}",
  "commands.tasks.description": "Llistar o gestionar les tasques en segon pla",
  "commands.doctor.description": "Comprovar l'estat de la instal·lació",
  "commands.feedback.description": "Informar d'errors a Anthropic",
  "commands.releaseNotes.description": "Veure les notes de la versió",
  "commands.heapdump.description": "Bolcar el heap per depurar",
  "commands.status.description": "Veure l'estat del sistema",
  "commands.tag.description": "Etiquetar la conversa actual",
  "commands.init.description": "Inicialitzar Claude Code en un projecte",
  "commands.installGithubApp.description":
    "Configurar l'app de revisió de PR de Claude a GitHub",
  "commands.prComments.description": "Veure els comentaris del PR",
  "commands.desktop.description": "Obrir l'app d'escriptori",
  "commands.mobile.description": "Obrir l'app mòbil",
  "commands.chrome.description": "Obrir l'extensió de Chrome",
  "commands.session.description": "Gestionar les sessions",
  "commands.teleport.description": "Transferir la sessió a un altre dispositiu",
  "commands.remoteEnv.description": "Configurar l'entorn remot",
  "commands.exit.description": "Sortir de Claude Code",
  "commands.exit.message":
    "Fes servir la interfície d'Isomux per gestionar els agents. `/exit` només funciona a la CLI de Claude Code.",
  "commands.stickers.description": "Adhesius divertits",
  "commands.upgrade.description": "Actualitzar Claude Code",
  "commands.plugin.description": "Gestionar els plugins",
  "commands.plugin.message":
    "Gestionar plugins requereix la CLI de Claude Code directament.\n\nPer gestionar els plugins:\n1. Obre el terminal integrat (fes clic a la icona de terminal de l'escriptori de l'agent)\n2. Executa `claude`\n3. Escriu `/plugin` per explorar, instal·lar, activar o desactivar plugins\n\nOrdres útils:\n- `/plugin` - gestor interactiu de plugins (explorar, instal·lar, activar/desactivar)\n- `{addCommand}` - instal·lar un plugin pel seu nom\n- `/plugin marketplace add owner/repo` - afegir un marketplace de la comunitat\n\nDesprés d'instal·lar un plugin, envia `/reload-plugins` a l'agent.",
  "commands.batch.description":
    "Descompondre en agents paral·lels amb worktree",
  "commands.claudeApi.description":
    "Carregar la referència de l'API o l'SDK del llenguatge detectat",
  "commands.claudeInChrome.description":
    "Automatitzar interaccions amb el navegador Chrome",
  "commands.debug.description":
    "Diagnosticar problemes de sessió o d'eines des del log de depuració",
  "commands.keybindingsHelp.description":
    "Personalitzar les dreceres de teclat",
  "commands.loop.description": "Executar un prompt de manera periòdica",
  "commands.loop.message":
    "no està disponible de manera nativa; mira si la pàgina d'Automatitzacions o els missatges programats et serveixen",
  "commands.loremIpsum.description": "Generar text de farciment",
  "commands.codeReview.description":
    "Revisa si hi ha errors als canvis actuals, en un PR, una branca o un camí (nivell d’esforç, --fix, --comment, --max-findings)",
  "commands.review.description":
    "Revisió de codi a la cerca d'errors, lògica i casos límit",
  "commands.schedule.description": "Crear agents remots programats amb cron",
  "commands.securityReview.description":
    "Revisió de codi centrada en la seguretat",
  "commands.simplify.description": "Neteja de codi i anàlisi de reutilització",
  "commands.skillify.description":
    "Capturar processos com a habilitats reutilitzables",
  "commands.stuck.description": "Diagnosticar sessions blocades o lentes",
  "commands.ultrareview.description": "Revisió de PR ultraexhaustiva",
  "commands.updateConfig.description": "Configurar settings.json",
  "commands.unsupported.hardcoded":
    "`/{name}` ({description}) és una ordre de Claude Code, però no està disponible a Isomux.",
  "commands.unsupported.bundledSkill":
    "`/{name}` ({description}) és una habilitat inclosa a Claude Code, però no està disponible a Isomux. Pots substituir-la creant el teu propi fitxer d'habilitat.",
  "commands.native.attachments":
    "`/{name}` no admet fitxers adjunts. Envia els fitxers en un altre missatge.",
  "commands.unsupported.engine":
    "`/{name}` només funciona en agents de {engines}.",
  "commands.unsupported.notAvailable": "`/{name}` no està disponible a Isomux.",
  "commands.unsupported.unknownCommand":
    "Ordre desconeguda `/{name}`. Escriu `/help` per veure les ordres disponibles.",
  "commands.clear.failed": "No s'ha pogut esborrar la conversa: {error}",
  "commands.handoff.waiting": "Es traspassa quan acabi aquest torn.",
  "commands.handoff.underWay": "Ja hi ha un traspàs en curs.",
  "commands.handoff.empty":
    "No hi ha res a traspassar: aquesta conversa és buida.",
  "commands.context.header": "**{model}** - {used} / {max} tokens ({percent}%)",
  "commands.context.noSession": "No hi ha cap sessió activa.",
  "commands.context.unavailable":
    "L'ús de context no està disponible en aquesta sessió.",
  "commands.context.staleUnavailable":
    "No hi ha mesura en directe. Es mostra l'última lectura registrada, presa {age}.",
  "commands.context.staleFailed":
    "La mesura en directe ha fallat. Es mostra l'última lectura registrada, presa {age}.",
  "commands.context.ageUnderMinute": "fa menys d'un minut",
  "commands.context.ageMinutes": "fa {minutes}m",
  "commands.context.ageHoursMinutes": "fa {hours}h {minutes}m",
  "commands.context.category": "{name}: {tokens} tokens ({percent}%)",
  "commands.context.memoryFiles": "**Fitxers de memòria:**",
  "commands.context.memoryFile": "{path} ({tokens} tokens)",
  "commands.context.systemPrompt": "**Prompt de sistema:**",
  "commands.context.systemPromptSection": "{name}: {tokens} tokens",
  "commands.context.autoCompact":
    "Compactació automàtica al {percent}% ({tokens} tokens)",
  "commands.context.failed": "No s'ha pogut obtenir l'ús de context: {error}",
  "commands.help.docs": "**Documentació:** {url}",
  "commands.help.skills": "**Habilitats:** [pàgina d'Habilitats]({url})",
  "commands.help.header": "**Ajuda**",
  "commands.help.commands": "## Ordres que pots escriure",
  "commands.help.receptionist":
    "Si tens preguntes sobre funcions d'Isomux, com ara enllaçar altres dispositius, convidar altres persones a la teva oficina, com es comuniquen els agents entre ells o com connectar els teus proveïdors de LLM, pregunta a l'agent Recepcionista.",
  "commands.help.aliasGroup": "{primary} (o {others})",
  "commands.resume.none": "No hi ha sessions anteriors.",
  "commands.resume.header": "Reprèn una conversa anterior:",
  "commands.resume.noOthers": "No hi ha altres sessions per reprendre.",
  "commands.resume.branched": "(ramificada)",
  "commands.plan.on":
    "El mode de planificació està activat. Envia /plan de nou per desactivar-lo.",
  "commands.plan.off": "El mode de planificació està desactivat.",
  "commands.plan.unavailable":
    "El mode de planificació no està disponible per als agents amb {engine}.",
  "commands.rename.done": "Tema canviat a: {topic}",
  "commands.rename.generating": "Generant un tema.",
  "commands.rename.noContext": "Encara no hi ha missatges. Ús: {usage}",
  "commands.model.openCodeUnsupported":
    "Obre la configuració de l'agent per triar un model d'OpenCode connectat.",
  "commands.model.header": "Canviar de model (actual: **{current}**):",
  "commands.effort.openCodeSettings":
    "Les opcions d'esforç d'OpenCode estan disponibles a la configuració de l'agent per als models que les ofereixen.",
  "commands.effort.unsupported": "{model} no admet nivells d'esforç.",
  "commands.effort.header":
    "Canviar l'esforç de raonament (actual: **{current}**):",
  "commands.isomuxAllHands.room": "**=== {room} ===**",
  "commands.isomuxAllHands.me": "**(jo)**",
  "commands.isomuxAllHands.desk": "escriptori {number}",
  "commands.isomuxAllHands.topic": "Tema: {topic}",
  "commands.isomuxAllHands.backRoom": "{count} a la rebotiga",
  "commands.isomuxAllHands.hidden":
    "No es mostren les sales que tu o un membre d'aquesta sala no podeu obrir.",
  "commands.isomuxAllHands.footer":
    "Pregunta-ho al teu agent si vols saber més sobre qualsevol agent o conversa.",
  "commands.isomuxSystemPrompt.header":
    "**Prompt de sistema complet** *(reflecteix la configuració actual; s'aplica quan l'agent es reinicia o comença una conversa nova)*",
  "commands.isomuxCronjobSystemPrompt.noSchedules":
    "No hi ha cap programació configurada.",
  "commands.isomuxCronjobSystemPrompt.pick": "Tria una programació:",
  "commands.isomuxCronjobSystemPrompt.ambiguous":
    'Hi ha diverses programacions que es diuen "{query}". Torna-ho a executar amb l\'id:',
  "commands.isomuxCronjobSystemPrompt.noMatch":
    "Cap programació coincideix amb `{query}`. Prova `/isomux-cronjob-system-prompt` sense arguments per llistar-les.",
  "commands.isomuxCronjobSystemPrompt.header":
    "**Prompt de sistema i primer missatge d'usuari de la programació \"{name}\"** *(reflecteix la configuració actual; s'aplica a la propera execució)*",
  "commands.isomuxCronjobSystemPrompt.firstUserMessage":
    "Primer missatge d'usuari:",
  "commands.isomuxEdit.usage":
    "Ús: {usage}. El camí pot ser relatiu (es resol des de {cwd}), absolut o `~/...`.",
  "commands.isomuxEdit.emptyPath": "Camí buit.",
  "systemEntries.pathRefusal.notFound": "`{path}` no existeix.",
  "systemEntries.pathRefusal.notFile": "`{path}` no és un fitxer.",
  "systemEntries.pathRefusal.binary":
    "`{path}` és un fitxer binari: el plafó de l'editor només admet text.",
  "systemEntries.pathRefusal.tooLarge":
    "`{path}` ocupa {size}, massa per al plafó de l'editor (el límit és 1 MB).",
  "systemEntries.pathRefusal.credential":
    "`{path}` conté credencials, així que no s'obre al plafó de l'editor.",
  "commands.isomuxDiff.notDirectory": "`{path}` no és un directori.",
  "systemEntries.diffNotRepo": "`{path}` no és un repositori de git.",
  "commands.usage.meter":
    "Consulta el mesurador d'ús a la capçalera del xat per veure els límits de la subscripció i quan es restableixen.",
  "commands.usage.unavailable":
    "Aquest agent no informa de l'ús de la subscripció.",
  "commands.usage.office":
    "Per a la despesa de tokens de l'oficina (per agent, per sala i per programació), mira `/isomux-usage`.",
  "commands.isomuxStorage.forbidden":
    "L'ús de disc només està disponible per als membres de l'oficina que hagin iniciat sessió.",
  "commands.skill.queueFailed":
    "No s'ha pogut posar {command} a la cua: {error}",
  "commands.skill.error": "Error de l'habilitat: {error}",
  "choices.resume.title": "Reprendre una conversa",
  "choices.resume.instruction":
    "Respon amb un número per reprendre-la, o qualsevol altra cosa per cancel·lar.",
  "choices.resume.branched": "Ramificada",
  "choices.model.title": "Canviar de model",
  "choices.model.instruction":
    "Respon amb un número per canviar, o qualsevol altra cosa per cancel·lar.",
  "choices.effort.title": "Canviar l'esforç de raonament",
  "choices.cronjob.title": "Tria una programació",
  "choices.cronjob.instruction":
    "Respon amb un número per veure'n el prompt o amb qualsevol altra cosa per cancel·lar.",
  "choices.permission.title": "Vol fer servir {tool}",
  "choices.permission.instruction":
    "Tria una opció, o escriu qualsevol altre missatge per denegar-ho amb aquest motiu.",
  "choices.permission.reply": "Respon:",
  "choices.permission.allowOnce": "Permet només aquesta vegada",
  "choices.permission.deny": "Denega",
  "choices.permission.allowPrefix":
    "Permet i no ho tornis a preguntar en aquesta sessió per cap ordre que comenci per `{prefix}`",
  "choices.permission.prefixHint":
    "Respon `{replySpec}` per triar fins on ho permets, per exemple `{index} {example}`.",
  "choices.permission.denyByMessage":
    "O escriu qualsevol altre missatge per denegar-ho amb aquest motiu.",
  "systemEntries.callEnding": "S'està finalitzant la trucada.",
  "systemEntries.handedOff": "Traspassat a una sessió nova.",
  "systemEntries.handoff.failed":
    "El traspàs no s'ha completat. Aquesta conversa continua.",
  "systemEntries.handoff.canceled": "Traspàs cancel·lat.",
  "systemEntries.handoff.backgroundEnded":
    "El traspàs va acabar la teva feina en segon pla: {tasks}.",
  "systemEntries.settingHandoff.writing":
    "S'està escrivint un resum de traspàs a partir de la conversa anterior.",
  "systemEntries.settingHandoff.failed":
    "No s'ha escrit cap resum de traspàs. Envia un missatge i l'agent llegeix la seva conversa anterior.",
  "systemEntries.settingHandoff.failedSignedOut":
    "No s'ha escrit cap resum de traspàs: {engine} no té la sessió iniciada. Inicia la sessió i després envia un missatge.",
  "systemEntries.settingHandoff.failedLimit":
    "No s'ha escrit cap resum de traspàs: s'ha arribat a un límit d'ús. Quan el límit es restableixi, envia un missatge i l'agent llegeix la seva conversa anterior.",
  "systemEntries.settingHandoff.failedStopped":
    "S'ha aturat el resum de traspàs. Envia un missatge i l'agent llegeix la seva conversa anterior.",
  "systemEntries.managerChanged":
    "{actor} ha fet responsable {member}. Conversa nova iniciada.",
  "systemEntries.hostMove.folder":
    "L'agent no pot treballar a {from} amb el seu nou responsable, així que ara treballa a {to}.",
  "systemEntries.hostMove.appsStayed":
    "Aquestes aplicacions es queden amb el responsable anterior, perquè les seves carpetes no es poden fer servir amb el nou responsable: {apps}.",
  "systemEntries.hostMove.schedulesOff":
    "Aquestes programacions estan desactivades, perquè les seves carpetes no es poden fer servir amb el nou responsable: {schedules}. La seva carpeta ara és {folder}. Revisa-la i torna-les a activar.",
  "systemEntries.hostMove.failed":
    "El canvi de responsable ha fallat, i no ha canviat res: {reason}",
  "systemEntries.hostMove.moving":
    "L'agent està canviant de responsable o d'usuari del sistema. Torna-ho a provar quan acabi.",
  "systemEntries.officeFolder.foreign":
    "Una part de {from} pertany a l'usuari del sistema d'un altre membre, així que l'agent ara treballa a {to}.",
  "systemEntries.officeFolder.unchecked":
    "Isomux no ha pogut comprovar a qui pertany {from}, així que l'agent ara treballa a {to}. Demana a un propietari de l'oficina que revisi els registres del servei d'Isomux.",
  "systemEntries.officeFolder.madeOff":
    "Una part de l'antiga carpeta d'aquestes aplicacions i programacions pertany a l'usuari del sistema d'un altre membre: {names}. Estan desactivades, i ara la seva carpeta és {to}. Revisa la carpeta i torna-les a activar.",
  "systemEntries.officeFolder.madeOffUnchecked":
    "Isomux no ha pogut comprovar a qui pertany l'antiga carpeta d'aquestes aplicacions i programacions: {names}. Estan desactivades, i ara la seva carpeta és {to}. Demana a un propietari de l'oficina que revisi els registres del servei d'Isomux. Revisa la carpeta i torna-les a activar.",
  "systemEntries.officeFolder.reasonForeign":
    "Una part d'ella pertany a l'usuari del sistema d'un altre membre.",
  "systemEntries.officeFolder.reasonUnchecked":
    "Isomux no ha pogut comprovar a qui pertany. Demana a un propietari de l'oficina que revisi els registres del servei d'Isomux.",
  "systemEntries.hostMove.left.one":
    "{count} conversa no s'ha mogut amb l'agent: {reason}.",
  "systemEntries.hostMove.left.other":
    "{count} converses no s'han mogut amb l'agent: {reason}.",
  "systemEntries.managerMove.released":
    "{app} ha passat a {member} i ja no rep aquests secrets de {previous}: {names}.",
  "systemEntries.managerMove.reopened": "S'ha demanat a {member}: {names}.",
  "systemEntries.managerMove.giveApp":
    "{member} pot donar a {app} el seu propi {name} a la pàgina Integracions.",
  "systemEntries.managerMove.usesOwn":
    "L'agent ara fa servir el {name} de {member}.",
  "systemEntries.managerMove.notReopened":
    "La sol·licitud de {name} no s'ha tornat a obrir.",
  "systemEntries.managerMove.botWithdrawn":
    "S'ha retirat la sol·licitud del bot de Discord de {previous}.",
  "systemEntries.managerMove.askReason":
    "{app} ha passat a tu i ja no rep el {name} de {previous}.",
  "systemEntries.managerMove.passOnReason":
    "{app} ha passat a {member} amb el seu agent i ja no rep el teu {name}.",
  "systemEntries.managerMove.passOn":
    "S'ha demanat a {previous} que passi: {names}.",
  "systemEntries.managerMove.webhookSecrets":
    "Aquests webhooks tenen ara un secret nou, i els seus remitents el necessiten: {names}.",
  "systemEntries.webhookRefused.signature":
    "El webhook {name} ha rebutjat diversos lliuraments seguits: els faltava la signatura o era incorrecta. Isomux ha avisat l'agent.",
  "systemEntries.webhookRefused.noSecret":
    "El webhook {name} ha rebutjat diversos lliuraments seguits: no té secret. Isomux ha avisat l'agent.",
  "systemEntries.autoHandoff.writingTokens":
    "El context és a {thousands}k tokens. S'està escrivint un resum de traspàs per a una sessió nova.",
  "systemEntries.autoHandoff.writingPercent":
    "El context és al {percent}%. S'està escrivint un resum de traspàs per a una sessió nova.",
  "systemEntries.autoHandoff.writingCompaction":
    "El context és al {percent}%, a prop de la compactació automàtica. S'està escrivint un resum de traspàs per a una sessió nova.",
  "systemEntries.autoHandoff.doneTokens":
    "Traspassat automàticament a {thousands}k tokens.",
  "systemEntries.autoHandoff.donePercent":
    "Traspassat automàticament amb el context al {percent}%.",
  "systemEntries.autoHandoff.doneCompaction":
    "Traspassat automàticament amb el context al {percent}%, abans de la compactació automàtica.",
  "systemEntries.autoHandoff.retry":
    "El traspàs automàtic no s'ha completat. Isomux ho torna a provar després de la propera resposta de l'agent.",
  "systemEntries.autoHandoff.backoff":
    "El traspàs automàtic ha fallat {failures} vegades seguides. Ho torna a provar després de {turns} respostes més.",
  "systemEntries.autoHandoff.paused":
    "El traspàs automàtic està en pausa en aquesta conversa: ha començat per sobre del llindar de traspàs.",
  "systemEntries.secretRequest.saved": "Secret {name} desat.",
  "systemEntries.secretRequest.savedForApp":
    "Secret {name} desat per a l'app {app}.",
  "systemEntries.secretRequest.savedOffice":
    "Secret {name} desat com a secret de l'oficina.",
  "systemEntries.secretRequest.savedPersonal":
    "Secret {name} desat als secrets del membre {member}.",
  "systemEntries.secretRequest.variableSaved": "Variable {name} desada.",
  "systemEntries.secretRequest.variableSavedOffice":
    "Variable {name} desada com a variable de l'oficina.",
  "systemEntries.secretRequest.variableSavedPersonal":
    "Variable {name} desada a les variables del membre {member}.",
  "systemEntries.secretRequest.mcpServerSaved": "Servidor MCP {name} afegit.",
  "systemEntries.secretRequest.mcpServerSavedOffice":
    "Servidor MCP {name} afegit com a servidor MCP de l'oficina.",
  "systemEntries.secretRequest.mcpServerSavedPersonal":
    "Servidor MCP {name} afegit als servidors MCP del membre {member}.",
  "systemEntries.secretRequest.discordBotConnected":
    "Bot de Discord {bot} connectat per al membre {member}.",
  "systemEntries.secretRequest.telegramBotConnected":
    "Bot de Telegram {bot} connectat per al membre {member}.",
  "systemEntries.stepAsk.providerSignedIn": "Sessió iniciada a {provider}.",
  "systemEntries.stepAsk.providerSignedInOffice":
    "Sessió iniciada al compte de {provider} de l'oficina.",
  "systemEntries.stepAsk.mcpSignedIn":
    "Sessió iniciada al servidor MCP {name}.",
  "systemEntries.stepAsk.browserPaired": "Chrome vinculat.",
  "systemEntries.stepAsk.appPublic": "{app} és pública.",
  "systemEntries.stepAsk.browserAccessSet":
    "Configuració del navegador canviada.",
  "systemEntries.stepAsk.githubLinked": "Sala enllaçada amb GitHub.",
  "systemEntries.stepAsk.agentAccessSet": "Accés canviat per a {agent}.",
  "systemEntries.stepAsk.memberRoomSet":
    "Accés a sales canviat per a {member}.",
  "systemEntries.stepAsk.memberRoleSet": "Rol canviat per a {member}.",
  "systemEntries.stepAsk.memberOsUserOn":
    "Usuari del sistema activat per a {member}.",
  "systemEntries.stepAsk.memberOsUserOff":
    "Usuari del sistema desactivat per a {member}.",
  "systemEntries.stepAsk.memberOsUserOnReported":
    "Usuari del sistema activat per a {member}. L'ordre ha informat: {output}",
  "systemEntries.stepAsk.memberOsUserOffReported":
    "Usuari del sistema desactivat per a {member}. L'ordre ha informat: {output}",
  "systemEntries.stepAsk.memberOsUserOffFailedWith":
    "Usuari del sistema desactivat per a {member}. Després, l'ordre ha fallat: {output}",
  "systemEntries.stepAsk.memberOsUserOffFailed":
    "Usuari del sistema desactivat per a {member}. Després, l'ordre ha fallat.",
  "systemEntries.stepAsk.signInLinkExtended":
    "Enllaç d'inici de sessió de {member} allargat.",
  "systemEntries.stepAsk.memberEmailSet":
    "S'ha definit el correu d'inici de sessió de {member}.",
  "systemEntries.stepAsk.memberEmailRemoved":
    "S'ha eliminat el correu d'inici de sessió de {member}.",
  "systemEntries.stepAsk.memberAvatarSet": "Avatar canviat per a {member}.",
  "systemEntries.stepAsk.memberPackSet":
    "Paquet de permisos canviat per a {member}.",
  "systemEntries.stepAsk.preferencesSet": "Preferències canviades.",
  "systemEntries.stepAsk.roomViewSet":
    "Visibilitat i notificacions canviades per a {room}.",
  "systemEntries.stepAsk.roomViewSetAll":
    "Visibilitat i notificacions canviades per a totes les sales.",
  "systemEntries.stepAsk.officeSettingsSet":
    "Configuració de l'oficina canviada.",
  "systemEntries.stepAsk.backupSettingsSet":
    "Configuració de les còpies de seguretat canviada.",
  "systemEntries.stepAsk.signInLinkMade":
    "Enllaç d'inici de sessió creat per a {member}.",
  "systemEntries.stepAsk.memberSignedOut":
    "Sessió de {member} tancada a tots els dispositius.",
  "systemEntries.stepAsk.sessionRevoked":
    "Sessió de {member} tancada en un dispositiu.",
  "systemEntries.stepAsk.signInLinksRevoked":
    "Enllaços d'inici de sessió de {member} retirats.",
  "systemEntries.stepAsk.apiTokenMade": "Token d'API {name} creat.",
  "systemEntries.stepAsk.apiTokenRevoked": "Token d'API revocat.",
  "systemEntries.stepAsk.secretDeleted": "Secret {name} eliminat.",
  "systemEntries.stepAsk.officeAccessSet": "Accés extern configurat.",
  "systemEntries.stepAsk.memberRemoved": "{member} eliminat.",
  "systemEntries.stepAsk.memberRestored": "{member} restaurat.",
  "systemEntries.stepAsk.memberPurged": "Membre eliminat esborrat per sempre.",
  "systemEntries.stepAsk.officeUpdated": "Oficina actualitzada a {release}.",
  "systemEntries.stepAsk.storagePruned": "Fitxers antics esborrats.",
  "systemEntries.stepAsk.storageCompressed": "Converses antigues comprimides.",
  "systemEntries.stepAsk.whatsappRouted":
    "El xat de WhatsApp {chat} ara va a {agent}.",
  "systemEntries.stepAsk.messagingRouteSet": "Ruta {route} canviada.",
  "systemEntries.stepAsk.messagingRouteDeleted": "Un xat desconnectat.",
  "systemEntries.stepAsk.messagingDisconnected": "{app}: desconnectat.",
  "systemEntries.stepAsk.discordBotDisconnected":
    "Bot de Discord desconnectat.",
  "systemEntries.stepAsk.providerSignedOut": "Sessió de {provider} tancada.",
  "systemEntries.stepAsk.providerSignedOutOffice":
    "Sessió de {provider} de l'oficina tancada.",
  "systemEntries.stepAsk.providerKeyRemoved": "Clau d'API de {provider} treta.",
  "systemEntries.stepAsk.providerKeyRemovedOffice":
    "Clau d'API de {provider} de l'oficina treta.",
  "systemEntries.stepAsk.providerCloudRemoved":
    "Bedrock o Vertex AI tret de {provider}.",
  "systemEntries.stepAsk.providerCloudRemovedOffice":
    "Bedrock o Vertex AI de l'oficina tret de {provider}.",
  "systemEntries.stepAsk.pushDeviceOff":
    "Notificacions desactivades en un dispositiu.",
  "systemEntries.stepAsk.roomOrderSet": "Pestanyes de sales reordenades.",
  "systemEntries.stepAsk.emailSignInOn": "Inici de sessió per correu activat.",
  "systemEntries.stepAsk.emailSignInOff":
    "Inici de sessió per correu desactivat.",
  "systemEntries.stepAsk.mailSettingsSet": "Configuració del correu canviada.",
  "systemEntries.stepAsk.mailRemoved": "Correu desactivat.",
  "systemEntries.stepAsk.companySignInOn": "Inici de sessió d'empresa activat.",
  "systemEntries.stepAsk.companySignInOff":
    "Inici de sessió d'empresa desactivat.",
  "systemEntries.stepAsk.companyOnlyOn": "«Només comptes d'empresa» activat.",
  "systemEntries.stepAsk.companyOnlyOff":
    "«Només comptes d'empresa» desactivat.",
  "systemEntries.stepAsk.companyAccessSet":
    "Accés amb compte d'empresa canviat.",
  "systemEntries.stepAsk.companyAccountRemoved":
    "Compte d'empresa de {member} desconnectat.",
  "systemEntries.stepAsk.companyMarkOn":
    "«Inicia la sessió sense compte d'empresa» activat per a {member}.",
  "systemEntries.stepAsk.companyMarkOff":
    "«Inicia la sessió sense compte d'empresa» desactivat per a {member}.",
  "systemEntries.stepAsk.storageRetentionSet": "Neteja automàtica canviada.",
  "systemEntries.stepAsk.instructionsLineAdded":
    "Línia afegida a les instruccions.",
  "systemEntries.stepAsk.discordRouted":
    "El lloc de Discord {place} ara va a {agent}.",
  "systemEntries.stepAsk.telegramRouted":
    "El xat de Telegram {chat} ara va a {agent}.",
  "systemEntries.secretRequest.declined": "Sol·licitud de {name} rebutjada.",
  "systemEntries.secretRequest.passedOn":
    "{previous} ha passat {name} a {member} per a {app}.",
  "systemEntries.secretRequest.passOnDeclined":
    "{previous} no ha passat {name}.",
  "systemEntries.sudoRequest.started": "S'executa com a root: {command}",
  "systemEntries.sudoRequest.exited":
    "Ha acabat amb el codi de sortida {code}: {command}",
  "systemEntries.sudoRequest.timedOut":
    "Aturat després de 30 minuts: {command}",
  "systemEntries.sudoRequest.killed": "Acabat per {signal}: {command}",
  "systemEntries.computerPrompt.session":
    "{member} ha permès {app} a {computer} fins a reiniciar",
  "systemEntries.computerPrompt.always":
    "{member} permet sempre {app} a {computer}",
  "systemEntries.computerPrompt.deny":
    "{member} no ha permès {app} a {computer}",
  "systemEntries.sudoRequest.lost": "Resultat desconegut: {command}",
  "systemEntries.askRun.exited":
    "Executat des de la petició, codi de sortida {code}: {command}",
  "systemEntries.askRun.timedOut":
    "Executat des de la petició, aturat després de 10 minuts: {command}",
  "systemEntries.askRun.killed":
    "Executat des de la petició, acabat per {signal}: {command}",
  "systemEntries.askRun.lost":
    "Executat des de la petició, resultat desconegut: {command}",
  "systemEntries.deniedRun.exited":
    "Executada l'ordre rebutjada, codi de sortida {code}: {command}",
  "systemEntries.deniedRun.timedOut":
    "Executada l'ordre rebutjada, aturada després de 10 minuts: {command}",
  "systemEntries.deniedRun.killed":
    "Executada l'ordre rebutjada, acabada per {signal}: {command}",
  "systemEntries.sudoRequest.lockedOut":
    "Sol·licitud sudo tancada després de {attempts} intents rebutjats: {command}",
  "systemEntries.sudoRequest.declined": "Sol·licitud sudo rebutjada: {command}",
  "systemEntries.sudoRequest.restarted":
    "El servidor s'ha reiniciat durant l'execució; el resultat és desconegut: {command}",
  "systemEntries.limitResume.resumed":
    "El límit d'ús s'ha restablert. Isomux ha reprès l'agent.",
  "systemEntries.restartWake.resumed":
    "El servidor s'ha reiniciat durant el torn. Isomux ha reprès l'agent.",
  "systemEntries.providerFallback.toOffice":
    "L'agent fa servir la sessió de {provider} de tota l'oficina fins al {at} ({relative}), mentre la sessió pròpia del responsable és al seu límit d'ús.",
  "systemEntries.providerFallback.toOfficeCannotPay":
    "L'agent fa servir la sessió de {provider} de tota l'oficina: potser la clau pròpia del responsable ja no té pla o saldo. El responsable ho pot comprovar a opencode.ai. Isomux torna a provar aquesta clau el {at} ({relative}), o tan bon punt s'afegeixi una clau nova.",
  "systemEntries.providerFallback.officeCannotPay":
    "Potser la clau de {provider} de l'oficina ja no té pla o saldo. Un propietari de l'oficina la pot revisar a opencode.ai.",
  "systemEntries.providerFallback.backToOwn":
    "L'agent torna a la sessió pròpia de {provider} del responsable.",
  "systemEntries.providerFallback.toOwn":
    "L'agent passa a la sessió pròpia de {provider} del responsable.",
  "systemEntries.usageLimit.stopped":
    "S'ha arribat al límit d'ús. Es reinicia el {at} ({relative}).",
  "systemEntries.usageCap.pace":
    "Els torns dels membres estan en pausa: l'ús de l'oficina ha arribat al límit d'avui per als membres. Es reprenen {when}.",
  "systemEntries.usageCap.headsUp":
    "L'ús de l'oficina és a prop del límit d'avui per als membres. Els torns dels membres es posen en pausa quan s'hi arriba.",
  "systemEntries.agentStopped": "L'agent s'ha aturat: {status}.",
  "systemEntries.memoryLimit.command":
    "Isomux ha aturat una ordre d'aquesta conversa perquè l'oficina es quedava sense memòria: {name} feia servir {size}.",
  "systemEntries.memoryLimit.session":
    "Isomux ha aturat aquesta sessió perquè l'oficina es quedava sense memòria: {name} feia servir {size}. La conversa està desada. Envia un missatge per continuar.",
  "systemEntries.memoryLimit.server":
    "Isomux ha aturat el servidor d'OpenCode que comparteixen els teus agents perquè l'oficina es quedava sense memòria: feia servir {size}. La conversa està desada. Envia un missatge per continuar.",
  "systemEntries.processLimit.session":
    "Isomux ha aturat aquesta sessió perquè executava massa coses alhora: {processes} processos amb {threads} fils. La conversa està desada. Envia un missatge per continuar.",
  "systemEntries.processLimit.group":
    "Isomux ha aturat les ordres d'aquesta conversa perquè executaven massa coses alhora: {processes} processos amb {threads} fils.",
  "systemEntries.processLimit.server":
    "Isomux ha aturat el servidor d'OpenCode que comparteixen els teus agents perquè executava massa coses alhora: {processes} processos amb {threads} fils. La conversa està desada. Envia un missatge per continuar.",
  "systemEntries.backendFailure.stoppedDuringTurn":
    "El backend de l'agent s'ha aturat durant el torn. La conversa està desada i es pot reprendre.",
  "systemEntries.backendFailure.sigterm":
    "El backend de l'agent s'ha terminat amb SIGTERM (codi de sortida {code}). La causa més probable és la protecció contra manca de memòria d'aquesta màquina. La conversa està desada i es pot reprendre.",
  "systemEntries.backendFailure.sigkill":
    "El backend de l'agent s'ha matat amb SIGKILL (codi de sortida {code}). La causa més probable és la protecció contra manca de memòria d'aquesta màquina. La conversa està desada i es pot reprendre.",
  "systemEntries.backendFailure.serverStopped":
    "El backend de l'agent s'ha aturat perquè el servidor d'Isomux s'estava aturant o reiniciant (codi de sortida {code}). La conversa està desada i es pot reprendre.",
  "systemEntries.backendFailure.signal":
    "El backend de l'agent s'ha aturat amb el senyal {signal} (codi de sortida {code}). La conversa està desada i es pot reprendre.",
  "systemEntries.backendFailure.providerNoAnswer":
    "Codex no ha mostrat activitat durant {minutes} minuts, així que Isomux ha aturat el torn.",
  "systemEntries.backendFailure.providerCapacity":
    "El proveïdor del model està saturat. És un problema del costat del proveïdor, no de la subscripció ni dels límits d'ús d'aquest compte. Torna-ho a provar d'aquí a un minut o tria un altre model. La conversa està desada i es pot reprendre.",
  "systemEntries.providerCapacityRetry":
    "El proveïdor del model està saturat. Es tornarà a provar d'aquí a {seconds} segons ({attempt}/{maxAttempts}).",
  "systemEntries.agentReady":
    'L\'agent "{name}" està a punt. Treballa a {cwd}. Mode de permisos: {mode}.',
  "systemEntries.streamError": "Error de flux: {error}",
  "systemEntries.startFailed": "No s'ha pogut iniciar: {error}",
  "systemEntries.interrupted": "Agent interromput.",
  "systemEntries.wake.idle":
    "S'ha reprès la teva sessió (s'havia alliberat per inactivitat per estalviar memòria).",
  "systemEntries.wake.backgroundEnded":
    "L'alliberament va acabar la teva feina en segon pla: {tasks}.",
  "systemEntries.wake.backgroundEndedToo":
    "Això també va acabar la teva feina en segon pla: {tasks}.",
  "systemEntries.wake.backgroundEndedRestart":
    "El reinici del servidor va acabar la feina en segon pla de l'agent: {tasks}.",
  "systemEntries.wake.env":
    "S'ha reprès la teva sessió amb els secrets i les variables actuals.",
  "systemEntries.wake.afterRestart":
    "S'ha reprès la teva sessió després de reiniciar el servidor.",
  "systemEntries.wake.afterBackendEnded":
    "S'ha reprès la teva sessió després que el backend acabés de manera inesperada.",
  "systemEntries.wake.inFlightWarning":
    "Pot ser que una ordre que s'estava executant només s'hagi executat en part. Comprova què ha fet abans de tornar-la a executar.",
  "systemEntries.wake.shutdownRejection":
    "El resultat \"user rejected\" d'aquí sobre ve de l'aturada, no d'una persona.",
  "systemEntries.wake.resumedBeforeFlush":
    "S'ha reprès la sessió anterior abans de buidar la cua de missatges.",
  "systemEntries.wake.resumedAfterUnexpectedEnd":
    "S'ha reprès la sessió anterior després que l'última acabés de manera inesperada.",
  "systemEntries.codexInterruptExited":
    "Codex s'ha tancat durant la interrupció; s'instal·la una sessió nova.",
  "systemEntries.codexInterruptExitedWithError":
    "Codex s'ha tancat durant la interrupció: {error}",
  "systemEntries.previousInterrupted":
    "La resposta anterior es va interrompre.",
  "systemEntries.interruptedPermissionDenied":
    "Agent interromput; la petició de permís pendent es va denegar.",
  "systemEntries.interruptedPermissionRestarted":
    "Agent interromput; la petició de permís pendent no es va poder denegar, així que es va reiniciar el backend de l'agent; la conversa es conserva.",
  "systemEntries.interruptHandlerFailed":
    "El gestor d'interrupcions ha fallat: {error}",
  "systemEntries.codexSandboxUnavailable":
    "Aquest contenidor no pot executar el sandbox de Codex, així que les ordres s'executen amb accés complet dins del contenidor.",
  "systemEntries.providerRefused":
    'El proveïdor `{provider}` ha rebutjat la sol·licitud: "{message}"',
  "systemEntries.freeModelSwitched":
    "`{from}` no està disponible, així que aquest agent ara fa servir `{to}`.",
  "systemEntries.freeModelSwitchedResend":
    "`{from}` no està disponible, així que aquest agent ara fa servir `{to}` i torna a enviar el missatge.",
  "systemEntries.openCodeFreeLimit":
    "El límit d'ús gratuït d'OpenCode s'ha esgotat a la xarxa d'aquest servidor. Es restableix més tard. Per continuar ara, inicia la sessió a Claude o Codex i escriu a un dels seus agents, o afegeix `OPENCODE_API_KEY` a la pàgina Integracions (pestanya Variables) i tria un model de pagament d'OpenCode.",
  "systemEntries.openCodeFreeLimitCard":
    "El límit d'ús gratuït d'OpenCode s'ha esgotat a la xarxa d'aquest servidor.",
  "systemEntries.openCodeFreeTierHint":
    "OpenCode també pot enviar això quan un servidor fa servir massa el seu nivell gratuït. Un model de pagament o OpenCode Go ho evita.",
  "systemEntries.openCodeModelUnlisted":
    "OpenCode no mostra el model `{model}` a la seva llista. Sense `OPENCODE_API_KEY` només mostra models gratuïts. Per a un model de pagament, afegeix la clau a la pàgina Integracions (pestanya Variables). Si el model era gratuït, OpenCode l'ha retirat: tria'n un altre.",
  "systemEntries.openCodeModelUnlistedWithKey":
    "OpenCode no mostra el model `{model}` a la seva llista. Potser l'`OPENCODE_API_KEY` ja no té saldo o pla: revisa-la a opencode.ai o tria un altre model. Si el model era gratuït, OpenCode l'ha retirat.",
  "systemEntries.openCodeProviderRetry":
    'El proveïdor `{provider}` ha informat: "{message}"; reintent {attempt} de {maxAttempts}.',
  "systemEntries.openCodePreviousSettings":
    "Aquest torn fa servir les teves claus d'API anteriors.",
  "systemEntries.openCodeTurnRetried":
    "El servidor d'OpenCode ha deixat de funcionar. Isomux està tornant a enviar el missatge a un servidor nou.",
  "systemEntries.openCodeSessionMoved":
    "La carpeta {from} ja no existeix. Aquesta sessió continua a {to}.",
  "systemEntries.codexInterruptFallback":
    "L'agent no es va aturar a temps. Isomux l'està reiniciant.",
  "systemEntries.deliveryStalled":
    "L'entrega del missatge s'ha encallat; s'està recuperant.",
  "systemEntries.serverWait.agents":
    "S'està esperant per canviar les claus d'API d'OpenCode fins que acabin aquests agents: {agents}. Per continuar ara, atura'ls.",
  "systemEntries.serverWait.schedule":
    "S'està esperant per canviar les claus d'API d'OpenCode fins que acabi una execució programada. Per continuar ara, atura-la.",
  "systemEntries.serverWait.agentsAndSchedule":
    "S'està esperant per canviar les claus d'API d'OpenCode fins que acabin una execució programada i aquests agents: {agents}. Per continuar ara, atura'ls.",
  "systemEntries.deliveryGaveUp":
    "Isomux no ha pogut entregar els missatges en cua i ha deixat d'intentar-ho. Envia un missatge per tornar-ho a provar.",
  "systemEntries.freshSessionAfterRestoreFailure":
    "S'ha iniciat una sessió nova (l'anterior no s'ha pogut restaurar).",
  "systemEntries.sessionNotResumable":
    "S'ha iniciat una sessió nova (l'anterior ja no està desada).",
  "systemEntries.unsavedResent.one":
    "S'ha iniciat una sessió nova (l'anterior va acabar abans de desar-se). Isomux torna a enviar {count} missatge.",
  "systemEntries.unsavedResent.other":
    "S'ha iniciat una sessió nova (l'anterior va acabar abans de desar-se). Isomux torna a enviar {count} missatges.",
  "systemEntries.freshSessionBeforeFlush":
    "S'ha iniciat una sessió nova abans de buidar la cua de missatges.",
  "systemEntries.unsetModelFilled":
    "No hi havia cap model. Aquest agent ara fa servir {model}, el predeterminat de {engine}.",
  "systemEntries.unsetModelNone":
    "Aquest agent no té model, i Isomux no ha trobat cap model de {engine} per a ell. Obre la configuració de l'agent per triar-ne un.",
  "systemEntries.flushStartFailed":
    "No s'ha pogut iniciar la sessió per buidar la cua: {error}\nEscriu /clear per començar de zero, o /resume per triar una altra sessió.",
  "systemEntries.restartingForSettings":
    "Es reinicia la sessió per aplicar la configuració; els missatges en cua sortiran després del reinici.",
  "systemEntries.settingsNotice.changed":
    "{names} ha canviat la teva configuració i la sessió s'ha reiniciat.",
  "systemEntries.settingsNotice.change": "{setting}: {from} → {to}",
  "systemEntries.settingsNotice.interrupted":
    "El reinici ha aturat el teu torn anterior.",
  "systemEntries.settingsNotice.accessRestart":
    "El teu accés ha canviat i la sessió s'ha reiniciat.",
  "systemEntries.settingsNotice.stalledRestart":
    "L'entrega del missatge s'ha encallat i la sessió s'ha reiniciat.",
  "systemEntries.flushError": "Error en buidar la cua: {error}",
  "systemEntries.genericError": "Error: {error}",
  "systemEntries.turnFailed": "El torn ha fallat.",
  "systemEntries.restoreOnStartupFailed":
    "No s'ha pogut restaurar en arrencar: {error}\nEscriu /clear per començar de zero, o /resume per triar una altra sessió.",
  "systemEntries.flushInterrupted":
    "El buidatge de la cua s'ha interromput per un canvi de sessió; es tornarà a provar.",
  "systemEntries.sessionStartFailed":
    "No s'ha pogut iniciar la sessió: {error}\nEscriu /clear per començar de zero, o /resume per triar una altra sessió.",
  "systemEntries.queueFailed":
    "No s'ha pogut posar el missatge a la cua: {error}",
  "systemEntries.queueKept.notConfigured.one":
    "S'ha conservat {count} missatge en cua. S'envia després d'iniciar sessió o amb el pròxim missatge.",
  "systemEntries.queueKept.notConfigured.other":
    "S'han conservat {count} missatges en cua. S'envien després d'iniciar sessió o amb el pròxim missatge.",
  "systemEntries.queueCarried.one":
    "S'ha mogut {count} missatge en cua a aquesta conversa.",
  "systemEntries.queueCarried.other":
    "S'han mogut {count} missatges en cua a aquesta conversa.",
  "systemEntries.contextCompacted": "Context compactat: {summary}",
  "systemEntries.contextCompactedNoSummary": "Context compactat.",
  "systemEntries.toolCallDenied": "Crida a l'eina denegada: {tool}",
  "systemEntries.toolCallDeniedWithReason":
    "Crida a l'eina denegada: {tool} ({reason})",
  "systemEntries.inputRequest":
    "El backend ha demanat una entrada interactiva que Isomux no pot mostrar de manera segura.",
  "systemEntries.permissionRequested":
    "Permís sol·licitat per a {tool}. Entrada: {input}.",
  "systemEntries.diffEmptyCommit":
    "`{commit}` no va introduir canvis a cap fitxer (commit buit?).",
  "systemEntries.permissionOutcome.allowPersistent":
    "Permet crides semblants en aquesta sessió",
  "systemEntries.permissionOutcome.allowPrefix":
    "Permet un prefix d'ordre en aquesta sessió",
  "systemEntries.permissionOutcome.denyWithReason": "Denega amb un motiu",
  "systemEntries.permissionOutcome.denyWhenStopped": "Denega en aturar-se",
  "systemEntries.permissionOutcome.sessionChanged":
    "Cancel·lat en canviar de sessió",
  "systemEntries.permissionOutcome.priorSessionStopped":
    "Cancel·lat mentre s'aturava la sessió anterior",
  "systemEntries.permissionOutcome.sessionEnded":
    "Cancel·lat perquè la sessió va acabar",
  "systemEntries.permissionOutcome.agentKilled":
    "Cancel·lat en eliminar l'agent",
  "systemEntries.permissionOutcome.failed": "No s'ha pogut resoldre",
  "systemEntries.permissionChoice": "Permís triat: {label}.",
  "systemEntries.permissionGrantedOnce":
    "Permís concedit (només aquesta vegada).",
  "systemEntries.permissionGrantedPersistent":
    "Permís concedit (regla afegida per a aquesta sessió).",
  "systemEntries.permissionDenied": "Permís denegat.",
  "systemEntries.permissionDeniedWithReason":
    "Permís denegat; el motiu s'ha enviat a l'agent.",
  "systemEntries.permissionSessionGone":
    "El permís no s'ha pogut resoldre: la sessió ja no hi és.",
  "systemEntries.permissionResolveFailed":
    "No s'ha pogut resoldre el permís: {error}",
  "systemEntries.resumedSession": "Sessió represa: {label}",
  "systemEntries.sessionPreviousManager":
    "Aquesta sessió encara té {name} com a responsable i fa servir les seves connexions.",
  "systemEntries.resumeFailed":
    "No s'ha pogut reprendre: {error}\nEscriu /clear per començar de zero, o /resume per triar una altra sessió.",
  "systemEntries.resumeCancelled": "Represa cancel·lada.",
  "systemEntries.resumeCwdUnavailable":
    "El directori desat de la sessió `{stored}` no està disponible ({error}); es reprèn a `{previous}`.",
  "systemEntries.alreadyUsing": "Ja fa servir {label}.",
  "systemEntries.modelSwitched":
    "Model canviat a {label}. El context de l'agent pot continuar dient que és un altre model; el correcte és el de la barra superior.",
  "systemEntries.modelCancelled": "Canvi de model cancel·lat.",
  "systemEntries.effortSwitched": "Esforç de raonament canviat a {label}.",
  "systemEntries.effortCancelled": "Canvi d'esforç cancel·lat.",
  "systemEntries.cronjobPickCancelled": "Selecció de programació cancel·lada.",
  "systemEntries.branchedFrom": "Ramificada a partir de: {label}",
  "systemEntries.branchFailed": "No s'ha pogut ramificar la conversa: {error}",
  "systemEntries.editBusy": "No es pot editar mentre l'agent treballa.",
  "systemEntries.editNotFound": "No es pot editar: no es troba el missatge.",
  "systemEntries.editNoSession":
    "No es pot editar: no hi ha cap sessió activa.",
  "systemEntries.editPendingInteraction":
    "No es pot editar aquest prompt mentre hi ha una ordre interactiva pendent. Respon-la o cancel·la-la primer.",
  "systemEntries.editForbidden":
    "No es pot editar: els permisos del remitent no permeten aquesta ordre.",
  "systemEntries.editNotSent":
    "No es pot editar: aquest missatge no va arribar a l'agent i després n'hi va haver de més nous. Envia'n un de nou.",
  "systemEntries.editNotLocated":
    "No es pot editar: no es troba el missatge a la sessió del backend.",
  "systemEntries.editOtherSession":
    'Aquest missatge és en una altra sessió ("{label}"). Fes servir /resume per canviar-hi i edita\'l després.',
  "systemEntries.cwdMoveBackFailed":
    "Avís: després que fallés el canvi de cwd, els fitxers de sessió no s'han pogut tornar a {previous} i ara són a {target}; reprendre-la pot fallar fins que es restaurin.",
  "systemEntries.fileOpenFailed": "No s'ha pogut obrir `{path}`: {message}",
  "systemEntries.fileReadFailed": "No s'ha pogut llegir `{path}`: {message}",
  "systemEntries.fileTooLargeToDisplay":
    "`{path}` ocupa {size}: massa gran per mostrar-lo (límit de {limit} MB).",
  "systemEntries.fileSaveFailed":
    "No s'ha pogut desar `{path}` per mostrar-lo.",
  "systemEntries.diffFailed": "No s'ha pogut executar git diff a `{path}`:",
  "systemEntries.diffBadDir": "No es pot fer diff de `{path}`: {message}.",
  "systemEntries.diffClean":
    "L'arbre de treball de `{path}` està net: no hi ha canvis sense confirmar.",
  "systemEntries.claudeAuth.checking":
    "Claude ha rebutjat les credencials. Comprovant la connexió…",
  "systemEntries.claudeAuth.officeLocation":
    "Integracions → Proveïdors de models (De tota l’oficina)",
  "systemEntries.claudeAuth.personalLocation":
    "Integracions → Proveïdors de models (Personals)",
  "systemEntries.claudeAuth.disconnected":
    "Claude ha rebutjat les credencials. Inicia sessió a Claude a {location}.",
  "systemEntries.claudeAuth.disconnectedAskOwner":
    "Claude ha rebutjat les credencials. Demana a un propietari de l'oficina que iniciï la sessió.",
  "systemEntries.claudeAuth.signingIn":
    "Claude ha rebutjat les credencials. Hi ha un inici de sessió de Claude en curs. Torna a provar la sol·licitud quan acabi.",
  "systemEntries.claudeAuth.accessUnavailable":
    "L'accés a Claude Code no està disponible per a aquest compte. Revisa'n la subscripció o inicia la sessió amb un altre compte.",
  "systemEntries.claudeAuth.pinned":
    "Aquesta conversa conserva el compte de Claude amb què es va iniciar. Inicia una conversa nova (`/clear`) per fer servir el compte nou.",
  "systemEntries.claudeSession.invalid":
    "No es pot accedir a aquesta conversa de Claude.",
  "systemEntries.claudeSession.missing":
    "No es pot reprendre la sessió de Claude {session}…: no s’ha trobat el seu fitxer. Camins comprovats: {paths}.",
  "systemEntries.loginInstructions.generic":
    "Obre Integracions → Proveïdors de models per iniciar sessió i després fes servir `/clear`.",
  "systemEntries.loginInstructions.claude":
    "Inicia sessió a Claude a Integracions → Proveïdors de models i després fes servir `/clear`.\n\nAlternativa: selecciona «Fer servir una clau d'API» a sota de Claude i després fes servir `/clear`.",
  "systemEntries.loginInstructions.claudeSignedIn":
    "Claude Code té la sessió iniciada. Escriu `/clear` per renovar la sessió d'aquest agent i aplicar la nova autenticació.",
  "systemEntries.loginInstructions.codex":
    "Inicia sessió a Codex a Integracions → Proveïdors de models i després fes servir `/clear`.\n\nAlternativa: selecciona «Fer servir una clau d'API» a sota de Codex i després fes servir `/clear`.",
  "systemEntries.loginInstructions.codexSignedIn":
    "Codex té la sessió iniciada. Escriu `/clear` per renovar la sessió d'aquest agent i aplicar la nova autenticació.",
  "systemEntries.loginInstructions.codexKeyRejected":
    "Codex ha rebutjat la clau d'API. Corregeix-la o elimina-la a sota de Codex a Integracions → Proveïdors de models i després fes servir `/clear`.",
  "systemEntries.loginInstructions.openCode":
    "Afegeix `OPENCODE_API_KEY` a la pàgina Integracions (pestanya Variables) i després fes servir `/clear`, o fes servir un agent amb el motor Claude o Codex.",
  "systemEntries.codexTokenRefresh":
    "Codex ha demanat renovar el seu inici de sessió de ChatGPT, i Isomux no ho pot fer.",
  "systemEntries.codexSession.missing":
    "No es pot reprendre el fil de Codex {thread}…: no s'ha trobat cap fitxer de rollout a {dir}. Sol passar quan el fil es va iniciar, però el seu procés va acabar abans de rebre un torn de l'usuari.",
  "systemEntries.openCodeSession.empty":
    "No es pot reprendre la sessió d'OpenCode {session}: no té missatges desats.",
  "systemEntries.openCodeSession.missing":
    "No es pot reprendre la sessió d'OpenCode {session}: no és al perfil d'OpenCode seleccionat.",
  "systemEntries.claudeExit.cwdMissing":
    "Causa probable: el cwd `{cwd}` ja no existeix. Fes clic al nom de l'agent a la capçalera de la vista del registre per apuntar-lo a un directori vàlid.",
  "systemEntries.cwdInvalid.missing":
    "El cwd no és vàlid: el directori no existeix: {path}. Fes clic al nom de l'agent a la capçalera de la vista del registre per corregir-ho.",
  "systemEntries.cwdInvalid.notDirectory":
    "El cwd no és vàlid: no és un directori: {path}. Fes clic al nom de l'agent a la capçalera de la vista del registre per corregir-ho.",
  "systemEntries.cwdInvalid.inaccessible":
    "El cwd no és vàlid: no es pot accedir a {path}: {message}. Fes clic al nom de l'agent a la capçalera de la vista del registre per corregir-ho.",
  "systemEntries.memberFolderUnreachable":
    "Aquest agent s'executa com l'usuari del sistema {user}, que no pot obrir la seva carpeta {path}. Per donar-li accés de lectura, executa aquestes ordres com a root o com a propietari de les carpetes: {commands}. Aquestes ordres també permeten a aquest usuari obrir qualsevol carpeta que tots els usuaris poden obrir dins de les carpetes superiors. Per evitar-ho, fes servir una carpeta fora de qualsevol carpeta personal, o tanca aquestes carpetes amb `chmod o-rwx`. O fes clic al nom de l'agent a la capçalera de la vista del registre per triar una altra carpeta.",
  "systemEntries.memberFolderOfficeOnly":
    "Aquest agent s'executa com l'usuari del sistema {user}, que no pot obrir la seva carpeta {path}. Aquesta carpeta és dins de la carpeta personal o de dades de l'oficina, o en conté una: compartir-la permetria a {user} llegir els fitxers de l'oficina. Fes clic al nom de l'agent a la capçalera de la vista del registre per triar una altra carpeta.",
  "systemEntries.memberSkillUnreadable":
    "No s'ha pogut llegir l'habilitat de projecte /{name} de la carpeta d'aquest agent.",
  "systemEntries.usageNotSaved":
    "No es pot llegir ni desar l'ús d'aquesta conversa: {error}",
  "systemEntries.sessionListRebuilt":
    "La llista de converses d'aquest agent estava malmesa, així que Isomux l'ha reconstruïda. Els missatges es conserven. S'han perdut els títols, els resums i les xifres d'ús de les converses anteriors.",
  "systemEntries.folderNotAllowed":
    "Aquest agent no es pot iniciar a la seva carpeta. {reason}",
  "systemEntries.resumeFolderNotAllowed":
    "la carpeta de la conversa, {path}, no està permesa. {reason}",
  "systemEntries.aboveMemberCeiling":
    "Aquest agent no es pot iniciar per sobre de {ceiling}, el nivell d'agent més alt del paquet de permisos de {member}. Un propietari de l'oficina el pot baixar, donar-li un altre responsable o eliminar-lo.",
  "systemEntries.scheduleRun.resumeSkipped":
    "No es pot reprendre una execució omesa: mai no va obrir cap sessió.",
  "systemEntries.scheduleRun.resumeNoInit":
    "No es pot reprendre: l'execució original mai no va arribar a iniciar el motor.",
  "systemEntries.scheduleRun.resumeCwd.missing":
    "No es pot reprendre: la carpeta {path} no existeix.",
  "systemEntries.scheduleRun.resumeCwd.notDirectory":
    "No es pot reprendre: {path} no és una carpeta.",
  "systemEntries.scheduleRun.resumeCwd.inaccessible":
    "No es pot reprendre: sense accés a la carpeta {path} ({message}).",
  "systemEntries.scheduleRun.envFailed":
    "No s'han pogut carregar les variables i els secrets de la pàgina Integracions: {error}",
  "systemEntries.scheduleRun.aboveMemberCeiling":
    "No s'ha executat: el paquet de permisos de {member} només permet programacions que envien un missatge a un agent.",
  "systemEntries.scheduleRun.openCodeJobDeleted":
    "No es pot reprendre aquesta execució d'OpenCode perquè la seva programació es va eliminar i ja no es pot resoldre el seu perfil d'entorn compartit.",
  "systemEntries.scheduleRun.stoppedByPack":
    "Execució aturada: el paquet de permisos de {member} només permet programacions que envien un missatge a un agent.",
  "systemEntries.scheduleRun.hostMoving":
    "Aquesta programació està canviant de propietari o d'usuari del sistema. Torna-ho a provar quan acabi.",
  "systemEntries.scheduleRun.oldHost":
    "Aquesta execució no pot continuar, perquè ara la seva programació té un altre usuari del sistema o una altra carpeta.",
  "systemEntries.scheduleRun.jobDeleted":
    "Execució aturada: s'ha eliminat la programació.",
  "systemEntries.scheduleRun.memberRemoved":
    "Execució aturada: s'ha eliminat {member} de l'oficina.",
  "systemEntries.scheduleRun.sendFailed": "No s'ha pogut enviar: {error}",
  "systemEntries.scheduleRun.commandStartFailed":
    "No es pot iniciar l'ordre: {error}",
  "systemEntries.scheduleRun.agentUnreachable":
    "L'agent ja no existeix, o el propietari de la programació no té accés a la seva sala.",
  "systemEntries.scheduleRun.agentUnchecked":
    "Aquesta programació no s'ha executat: Isomux no ha pogut comprovar que el seu propietari arribi a l'agent. Avisa el propietari de l'oficina.",
  "systemEntries.scheduleRun.agentStopped":
    "L'agent està aturat o en estat d'error, així que no ha rebut el missatge.",
  "systemEntries.scheduleRun.agentQueueFull":
    "La cua de missatges de l'agent és plena, així que no ha rebut el missatge.",
  "systemEntries.scheduleRun.editBusy":
    "No es pot editar mentre l'execució està ocupada.",
  "systemEntries.scheduleRun.editSkipped":
    "No es pot editar una execució omesa: mai no va obrir cap sessió.",
  "systemEntries.scheduleRun.editNoInit":
    "No es pot editar: l'execució original mai no va arribar a iniciar el motor.",
  "systemEntries.scheduleRun.editCwd.missing":
    "No es pot editar: la carpeta {path} no existeix.",
  "systemEntries.scheduleRun.editCwd.notDirectory":
    "No es pot editar: {path} no és una carpeta.",
  "systemEntries.scheduleRun.editCwd.inaccessible":
    "No es pot editar: sense accés a la carpeta {path} ({message}).",
  "systemEntries.scheduleRun.editFailed": "No es pot editar: {error}",
  "systemEntries.scheduleRun.editMessageNotFound":
    "No es pot editar: no s'ha trobat el missatge.",
  "systemEntries.scheduleRun.loadMessagesFailed":
    "No s'han pogut carregar els missatges de la sessió: {error}",
  "systemEntries.scheduleRun.editMessageNotInSession":
    "No es pot editar: no s'ha trobat el missatge a la sessió del motor.",
  "systemEntries.scheduleRun.editNoFork":
    "No es pot editar: el motor ha retornat una sessió nova (sense branca vinculada).",
  "systemEntries.scheduleRun.forkFailed": "No s'ha pogut ramificar: {error}",
  "systemEntries.scheduleRun.signIn":
    "Corregeix l'inici de sessió o la clau d'API de {provider} a la pàgina Integracions. La propera execució el farà servir.",
  "systemEntries.scheduleRun.signInOpenCode":
    "Afegeix `OPENCODE_API_KEY` a la pàgina Integracions (pestanya Variables). La propera execució la farà servir.",
  "systemEntries.scheduleRun.forkStartFailed":
    "No s'ha pogut iniciar la conversa ramificada: {error}",
  "systemEntries.claudeSession.missingAfterExit":
    "No es pot reprendre la sessió de Claude {session}…: no s’ha trobat el seu fitxer. Camins comprovats: {paths}. Fes servir /resume per seleccionar una altra conversa o inicia una conversa nova.",
  "systemEntries.scheduleRun.resumeFailed": "No s'ha pogut reprendre: {error}",
  "systemEntries.contextFull":
    "El context és al {percent}%. Considera començar a tancar. Pots fer servir /clear (per a una sessió nova) o /handoff (per continuar aquesta amb context nou).",
  "systemEntries.scheduleRun.permissionRequested":
    "L'execució ha fallat: l'agent ha demanat permís per fer servir una eina i una execució programada no pot respondre.",
  "systemEntries.scheduleRun.questionRequested":
    "L'execució ha fallat: l'agent ha fet una pregunta i una execució programada no pot respondre.",
  "systemEntries.scheduleRun.interrupted": "Execució interrompuda.",
  "systemEntries.scheduleRun.failed": "L'execució ha fallat.",
  "systemEntries.scheduleRun.streamEnded":
    "L'execució ha fallat: la sessió ha acabat abans que acabés el torn.",
  "systemEntries.scheduleRun.waitedForServer":
    "Execució aturada: ha esperat {minutes} minuts que acabessin altres agents d'OpenCode.",
  "systemEntries.scheduleRun.timedOut":
    "Execució aturada: ha durat més de {minutes} minuts.",
  "systemEntries.scheduleRun.skippedInFlight":
    "Omesa: l'execució anterior d'aquesta programació encara estava en curs.",
  "systemEntries.scheduleRun.skippedPaused":
    "Omesa: l'inici de sessió d'empresa no ha pogut confirmar qui gestiona aquesta programació.",
  "systemEntries.scheduleRun.startNotReady":
    "No es pot iniciar: l'usuari del sistema propi de {member} no està llest. Si torna a passar, pregunta a un propietari de l'oficina.",
  "systemEntries.scheduleRun.serverRestarted":
    "Execució aturada: el servidor d'Isomux s'ha reiniciat.",
  "systemEntries.scheduleRun.commandCut":
    "Execució aturada: el servidor d'Isomux s'ha reiniciat durant l'ordre. Isomux no l'ha tornat a executar: pot ser que hagi fet part de la seva feina.",
  "systemEntries.scheduleRun.deliveryCut":
    "Execució aturada: el servidor d'Isomux s'ha reiniciat mentre enviava el missatge. Pot ser que l'agent no el tingui.",
  "systemEntries.scheduleRun.cutTwice":
    "Execució aturada: el servidor d'Isomux s'ha reiniciat per segona vegada durant l'execució.",
  "systemEntries.scheduleRun.noTimeLeft":
    "Execució aturada: el servidor d'Isomux s'ha reiniciat quan l'execució ja havia fet servir els seus {minutes} minuts.",
  "systemEntries.scheduleRun.goOnRefused":
    "Execució aturada: el servidor d'Isomux s'ha reiniciat i l'execució no ha pogut continuar. {reason}",
  "systemEntries.scheduleRun.ownerPaused":
    "L'inici de sessió d'empresa no ha pogut confirmar el responsable d'aquesta programació.",
  "systemEntries.scheduleRun.continued":
    "El servidor d'Isomux s'ha reiniciat. Isomux ha reprès l'execució.",
  "systemEntries.scheduleRun.sessionFailed":
    "No es pot iniciar la sessió: {error}",
  "systemEntries.scheduleRun.startCwd.missing":
    "No es pot iniciar: la carpeta {path} no existeix.",
  "systemEntries.scheduleRun.startCwd.notDirectory":
    "No es pot iniciar: {path} no és una carpeta.",
  "systemEntries.scheduleRun.startCwd.insideState":
    "No es pot iniciar: la carpeta {path} és dins de l'estat de l'oficina.",
  "systemEntries.scheduleRun.startCwd.folderRulesUnchecked":
    "No es pot iniciar: Isomux no ha pogut comprovar la carpeta.",
  "systemEntries.scheduleRun.startCwd.inaccessible":
    "No es pot iniciar: sense accés a la carpeta {path} ({message}).",
  "systemEntries.scheduleRun.limit.modeBypass":
    "Aquesta programació només s'executa mentre {agent}, l'agent que l'ha creada, és en el mode Ometre els permisos, perquè una programació s'executa sense ningú present. Posa {agent} en aquest mode, o elimina la programació i torna-la a crear tu.",
  "systemEntries.scheduleRun.limit.modeCodexFull":
    "Aquesta programació només s'executa mentre {agent}, l'agent que l'ha creada, és en No preguntar mai amb accés total (sense sandbox), perquè una programació s'executa sense ningú present. Dona aquest accés a {agent}, o elimina la programació i torna-la a crear tu.",
  "systemEntries.scheduleRun.limit.modeCodexSandbox":
    "Aquesta programació només s'executa mentre {agent}, l'agent que l'ha creada, és en No preguntar mai amb un sandbox almenys tan ampli com el de la programació, perquè una programació s'executa sense ningú present. Dona aquest accés a {agent}, o elimina la programació i torna-la a crear tu.",
  "systemEntries.scheduleRun.limit.access":
    "Aquesta programació no s'executa mentre {agent}, l'agent que l'ha creada, sigui per sota d'Estàndard. Torna a posar {agent} a Estàndard, o elimina la programació i torna-la a crear tu.",
  "systemEntries.scheduleRun.limit.folder":
    "Aquesta programació s'executa fora de la carpeta de treball de {agent}, l'agent que l'ha creada. Canvia la carpeta de la programació o de l'agent.",
  "systemEntries.scheduleRun.limit.unchecked":
    "Aquesta programació no s'ha executat: Isomux no l'ha pogut comprovar amb la configuració de {agent}, l'agent que l'ha creada. Avisa el propietari de l'oficina.",
  "systemEntries.claudeAuth.connected":
    "Aquesta conversa pot continuar fent servir les credencials amb què es va iniciar. Inicia una conversa nova (`/clear`) per fer servir la connexió actual de Claude.",
  "systemEntries.claudeAuth.incomplete":
    "No s’ha pogut completar la comprovació de la connexió de Claude. Torna a provar la sol·licitud o inicia sessió a Claude a Configuració.",
  "systemEntries.signInRequired":
    "{provider} no ha pogut executar aquest missatge perquè no ha iniciat sessió. Inicia sessió a sota per continuar.",
  "systemEntries.signInPrompt": "Inicia sessió a {provider} a sota.",
  "systemEntries.notSignedIn": "{provider} no ha iniciat sessió.",
  "systemEntries.signInRequiredOffice":
    "{provider} no ha pogut executar aquest missatge perquè no ha iniciat sessió.",
  "systemEntries.signInRejected":
    "{provider} ha rebutjat les credencials. Tanca la sessió a sota i torna a iniciar-la.",
  "systemEntries.signInRejectedOffice":
    "{provider} ha rebutjat les credencials. Demana a un propietari de l'oficina que iniciï la sessió.",
  "systemEntries.manageSignIn": "Gestiona la teva sessió de {provider} a sota.",
  "systemEntries.alreadySignedIn":
    "Ja has iniciat sessió. Gestiona la teva sessió de {provider} a sota.",
  "systemEntries.signOutOpenCode":
    "Tancar la sessió no està disponible als agents d'OpenCode.",
  "systemEntries.signOutNoScope":
    "Tancar la sessió no està disponible perquè no s'ha pogut resoldre l'àmbit d'aquest compte de {provider}.",
  "systemEntries.officeSignInInIntegrations":
    "Gestiona la sessió de {provider} de l’oficina a Integracions → Proveïdors de models (De tota l’oficina).",
  "systemEntries.runInTerminal": "Executa `{command}` al terminal integrat.",
  "updateNotice.pill.updateAvailable": "hi ha una actualització",
  "updateNotice.pill.newRelease": "versió nova",
  "updateNotice.pill.securityUpdate": "actualització de seguretat",
  "updateNotice.pill.mainAhead": "main +{count}",
  "updateNotice.title.newRelease": "Hi ha una versió nova",
  "updateNotice.title.securityUpdate": "Hi ha una actualització de seguretat",
  "updateNotice.title.mainAhead": "Hi ha commits més nous a main",
  "updateNotice.pill.restartDue": "reinici pendent",
  "updateNotice.title.restartDue": "Reinici pendent",
  "updateNotice.pill.serverRestartDue": "reinici del servidor pendent",
  "updateNotice.running": "el commit {sha}",
  "updateNotice.identity.noLatest": "Estàs a {running}.",
  "updateNotice.identity.current": "Estàs a {running} (l'última versió).",
  "updateNotice.identity.behind": "Estàs a {running}; ja hi ha {latest}.",
  "updateNotice.identity.aheadTagged":
    "Estàs a {running} (més nou que l'última versió, {latest}).",
  "updateNotice.identity.aheadUntagged":
    "Estàs a {running}, per davant de l'última versió ({latest}).",
  "updateNotice.identity.unknown":
    "Estàs a {running}. L'última versió és {latest};",
  "updateNotice.drift.beyond.one": "main té {count} commit més enllà d'això.",
  "updateNotice.drift.beyond.other":
    "main té {count} commits més enllà d'això.",
  "updateNotice.drift.newer.one": "main té {count} commit més nou.",
  "updateNotice.drift.newer.other": "main té {count} commits més nous.",
  "updateNotice.drift.bleedingEdge.one":
    "main té {count} commit més nou si vols l'últim de l'últim.",
  "updateNotice.drift.bleedingEdge.other":
    "main té {count} commits més nous si vols l'últim de l'últim.",
  "storageReport.heading": "Emmagatzematge d'Isomux",
  "storageReport.totalWithOutside":
    "**{total} en total:** {stateRoot} d'estat de l'oficina, més {outside} a {locations}.",
  "storageReport.totalOnly":
    "**{total} en total**, tot plegat estat de l'oficina.",
  "storageReport.locationsJoin": " i ",
  "storageReport.measured": "_Mesurat {age}._",
  "storageReport.columnCategory": "Categoria",
  "storageReport.columnSize": "Mida",
  "storageReport.columnFiles": "Fitxers",
  "storageReport.none": "cap",
  "storageReport.totalOfficeState": "Total de l'estat de l'oficina",
  "storageReport.total": "Total",
  "storageReport.outsideNote":
    "_Les còpies de seguretat i les instantànies d'actualització són fora del directori d'estat de l'oficina, així que es llisten després del seu subtotal. \"cap\" vol dir que aquesta ubicació no està configurada en aquesta màquina._",
  "storageReport.locations": "_Ubicacions: {paths}._",
  "storageReport.locationOfficeState": "estat de l'oficina",
  "storageReport.locationNotSetUp": "{label} (sense configurar)",
  "storageReport.ownerOnly":
    "_El desglossament per agent i els camins són només per al propietari de l'oficina._",
  "storageReport.biggestAgents": "Agents més grans",
  "storageReport.columnAgent": "Agent",
  "storageReport.columnTranscripts": "Transcripcions",
  "storageReport.columnAttachments": "Adjunts",
  "storageReport.columnSessions": "Sessions",
  "storageReport.columnLastActivity": "Última activitat",
  "storageReport.killed": "_(eliminat)_",
  "storageReport.showing":
    "_Es mostren els {shown} agents més grans de {total} amb dades desades._",
  "storageReport.nothingDeleted":
    "_Aquí no s'esborra res automàticament. Les transcripcions i els adjunts només s'eliminen quan el propietari de l'oficina ho demana._",

  // --- S9: the pre-sign-in pages the server renders itself -----------------
  // The claim page, the invite-accept page, the login page and the three
  // error pages of the same flow. No picker (ruling 5): the language comes
  // from the visitor's Accept-Language header, or from their stored
  // preference on the pages that can know them. The common.* keys here are
  // common because two of those pages share the byte-identical string
  // (ruling 15), not because anything outside this flow uses them yet.
  "common.continue": "Continua",
  "common.displayName": "Nom per mostrar",
  "common.returnToOffice": "Torna a l'oficina",
  "common.welcomeNewOffice":
    "Et donem la benvinguda a la teva nova oficina Isomux",
  "common.titleFirstTimeSetup": "configuració inicial",
  "common.titleInvite": "invitació",
  "common.ogTitleFirstTimeSetup": "Isomux - configuració inicial",
  "preAuth.login.emailLabel": "Correu electrònic",
  "preAuth.login.emailButton": "Envia'm un codi",
  "preAuth.emailLink.title": "revisa el correu",
  "preAuth.emailLink.heading": "Revisa el correu",
  "preAuth.emailLink.body":
    "Si un membre de {office} té aquest correu, li hem enviat un codi. Funciona durant 15 minuts.",
  "preAuth.emailLink.back": "Torna a l'inici de sessió",
  "preAuth.spentLink.askOwner":
    "Demana un enllaç nou al propietari de l'oficina.",
  "preAuth.spentLink.homeScreen":
    "Si tens Isomux a la pantalla d'inici, obre'l i inicia la sessió allà amb el teu correu.",
  "preAuth.spentLink.once":
    "Cada enllaç inicia la sessió en un sol navegador, una sola vegada.",
  "preAuth.login.homeScreenApp":
    "Els enllaços d'inici de sessió s'obren a Safari, no en aquesta app. Obre l'enllaç a Safari i després elimina aquesta icona i torna a afegir Isomux a la pantalla d'inici des de Safari.",
  "preAuth.login.haveCode": "Tinc un codi",
  "preAuth.emailCode.refused":
    "Aquest codi no funciona. Escriu el codi del correu més recent o demana'n un de nou.",
  "preAuth.emailCode.submit": "Inicia la sessió",
  "preAuth.emailCode.label": "Codi del correu",
  "preAuth.company.button": "Inicia la sessió amb el teu compte d'empresa",
  "preAuth.company.heading": "No has iniciat la sessió",
  "preAuth.company.hold":
    "L'oficina no ha pogut confirmar el teu compte d'empresa. Torna a iniciar la sessió per continuar.",
  "preAuth.company.again":
    "Aquest inici de sessió ja no és vàlid. Torna-ho a provar.",
  "preAuth.company.changed":
    "L'inici de sessió d'empresa està desactivat o la seva configuració ha canviat. Torna-ho a provar.",
  "preAuth.company.busy":
    "Ara mateix hi ha massa inicis de sessió. Torna-ho a provar d'aquí a un minut.",
  "preAuth.company.unreachable":
    "L'oficina no pot connectar amb el servei d'inici de sessió de la teva empresa. Torna-ho a provar més tard.",
  "preAuth.company.notAllowed":
    "El teu compte d'empresa no té accés a aquesta oficina. Pregunta-ho al teu equip d'IT.",
  "preAuth.company.unknownPerson":
    "Cap membre d'aquesta oficina té el teu compte d'empresa. Si n'ets membre, inicia la sessió d'una altra manera i connecta el compte a Configuració. Si no pots, o si ets nou, pregunta-ho a un propietari de l'oficina.",
  "preAuth.company.waiting":
    "Cap membre d'aquesta oficina té el teu compte d'empresa. Els propietaris de l'oficina ja veuen que has intentat iniciar sessió. Torna a iniciar sessió quan un propietari t'hagi deixat entrar. Si ja ets membre, també pots iniciar la sessió d'una altra manera i connectar el compte a Configuració.",
  "preAuth.company.noSeat":
    "Aquesta oficina no té cap plaça lliure a la seva llicència Enterprise. Demana-ho a un propietari de l'oficina.",
  "preAuth.company.seatRefused":
    "Aquesta oficina ara no pot afegir membres. Demana-ho a un propietari de l'oficina.",
  "preAuth.company.setUp":
    "L'inici de sessió d'empresa no està ben configurat. Avisa un propietari de l'oficina.",
  "preAuth.company.records":
    "L'oficina no pot llegir els seus registres d'inici de sessió. Avisa un propietari de l'oficina.",
  "preAuth.company.notSaved":
    "L'oficina no ha pogut desar el teu inici de sessió. Torna-ho a provar o avisa un propietari de l'oficina.",
  "preAuth.company.conflictHeading": "Has iniciat la sessió com a {current}",
  "preAuth.company.conflictBody":
    "Per iniciar la sessió com a {other}, primer tanca la sessió.",
  "preAuth.login.title": "iniciar la sessió",
  "preAuth.login.openInvite":
    "Obre un enllaç d'invitació per iniciar la sessió en aquest dispositiu.",
  "preAuth.login.alreadySignedIn":
    "Ja tens la sessió iniciada en un altre lloc? Crea enllaços d'invitació per als teus altres dispositius a Configuració.",
  "preAuth.login.askOwner": "Si no, demana'n un al propietari de l'oficina.",
  "preAuth.login.ownerLockedOut":
    "Ets el propietari de l'oficina i no pots entrar?",
  "preAuth.login.ownerCommand":
    "Executa això com a root en aquesta màquina per obtenir un enllaç d'inici de sessió:",
  "preAuth.login.noOwner": "Aquesta oficina encara no té propietari.",
  "preAuth.login.claimHere": "Obre {link} per reclamar-ne la propietat.",
  "preAuth.login.claimHereLink": "la pàgina d'inici d'aquesta oficina",
  "preAuth.login.sshHint":
    "Si vols arribar a aquesta oficina des d'una altra màquina, primer necessites un túnel SSH (el formulari de reclamació només és accessible des de loopback). El registre d'arrencada del servidor indica l'ordre {command} exacta.",
  "preAuth.claim.intro":
    "Ets la primera persona que reclama aquesta oficina. Tria un nom per mostrar; apareixerà al costat de tot el que diguis.",
  "preAuth.claim.ogDescription":
    "Reclama la propietat d'una oficina Isomux nova.",
  "preAuth.claim.errorOwnerExists":
    "Ja existeix un propietari de l'oficina. Actualitza la pàgina i inicia la sessió amb un enllaç d'invitació.",
  "preAuth.claim.errorName":
    "Tria un nom per mostrar (lletres, xifres, espais, punts, guions, apòstrofs o guions baixos).",
  "preAuth.claim.keyLabel": "Clau de configuració",
  "preAuth.claim.keyFromFile":
    "El servidor va mostrar un enllaç amb aquesta clau en arrencar. La clau també és a {path} al servidor.",
  "preAuth.claim.keyFromEnv":
    "Fes servir el valor de {name} de la configuració de desplegament d'aquesta oficina.",
  "preAuth.claim.keyFromRender":
    "Render la va crear en desplegar. Cerca {name} a la configuració Environment del servei.",
  "preAuth.claim.keyFromContainer":
    "Fes servir el valor de {name} configurat per a aquest contenidor. Amb la configuració AWS Compose, és a {file}.",
  "preAuth.claim.errorKey": "Falta la clau de configuració o no és correcta.",
  "preAuth.claim.errorTooManyTries":
    "Massa claus de configuració incorrectes. Torna-ho a provar d'aquí a un minut.",
  "preAuth.invite.titleAccept": "acceptar la invitació",
  "preAuth.invite.heading": "Obre la teva invitació d'Isomux",
  "preAuth.invite.headingNamed":
    "Obre la teva invitació a l'oficina Isomux: {office}",
  "preAuth.invite.clickHint":
    "En prémer el botó de sota iniciaràs la sessió en aquest dispositiu.",
  "preAuth.invite.accept": "Accepta i continua",
  "preAuth.invite.errorName": "Tria un nom per mostrar.",
  "preAuth.invite.ogTitleAccept": "Isomux - acceptar la invitació",
  "preAuth.invite.ogDescriptionSetup":
    "Obre aquest enllaç per reclamar la propietat d'una oficina Isomux.",
  "preAuth.invite.ogDescriptionAccept":
    "Obre aquest enllaç per iniciar la sessió en una oficina Isomux en aquest dispositiu.",
  "preAuth.inApp.title": "Aquest enllaç s'ha obert dins d'una altra app.",
  "preAuth.inApp.once": "Iniciar la sessió aquí només funciona una vegada.",
  "preAuth.inApp.steps": "Copia l'enllaç i obre'l al teu navegador habitual.",
  "preAuth.inApp.copy": "Copia l'enllaç",
  "preAuth.inApp.anyway": "Inicia la sessió aquí igualment",
  "preAuth.inviteError.heading": "Invitació no disponible",
  "preAuth.inviteError.consumed": "Aquesta invitació ja s'ha fet servir.",
  "preAuth.inviteError.expired": "Aquesta invitació ha caducat.",
  "preAuth.inviteError.roleMismatch":
    "Aquesta invitació no es pot acceptar perquè el membre que ja existeix té un altre rol. Demana a un propietari de l'oficina que creï una invitació nova.",
  "preAuth.inviteError.ownerExists":
    "Ja existeix un propietari de l'oficina. Les invitacions inicials deixen de funcionar quan l'oficina ja està reclamada.",
  "preAuth.inviteError.seatsFull":
    "Aquesta oficina no té cap plaça lliure a la seva llicència Enterprise. Demana-ho a un propietari de l'oficina.",
  "preAuth.inviteError.seatRefused":
    "Aquesta oficina ara no pot afegir membres. Demana-ho a un propietari de l'oficina.",
  "preAuth.inviteError.generic": "Aquesta invitació ja no és vàlida.",
  "preAuth.inviteError.askOwner": "Demana al propietari que la torni a activar",
  "preAuth.confirmEmail.heading": "Confirma el teu correu d'inici de sessió",
  "preAuth.confirmEmail.body":
    "Confirma {address} com a correu d'inici de sessió de {member}.",
  "preAuth.confirmEmail.button": "Confirma",
  "preAuth.confirmEmail.signInButton": "Confirma i inicia la sessió",
  "preAuth.confirmEmail.doneHeading": "Correu confirmat",
  "preAuth.confirmEmail.done":
    "{address} ja és el correu d'inici de sessió de {member}.",
  "preAuth.confirmEmail.title": "confirmar el correu",
  "preAuth.confirmLinkError.expired": "Enllaç de confirmació caducat",
  "preAuth.confirmLinkError.consumed": "Enllaç de confirmació ja utilitzat",
  "preAuth.confirmLinkError.notFound": "L'enllaç de confirmació ja no és vàlid",
  "preAuth.confirmEmail.signInFirstHeading": "Primer inicia la sessió",
  "preAuth.confirmEmail.signInFirstBody":
    "Per confirmar {address}, inicia la sessió a l'oficina i torna a obrir aquest enllaç.",
  "preAuth.confirmEmail.conflictHeading":
    "Aquest enllaç és per a un altre membre",
  "preAuth.confirmEmail.conflictBody":
    "Has iniciat la sessió com a {current}. Obre aquest enllaç en un navegador amb la sessió de {invitee} iniciada.",
  "preAuth.inviteRenewal.heading": "Sol·licitud enviada",
  "preAuth.inviteRenewal.sent":
    "El propietari ha rebut la teva sol·licitud. Quan torni a activar la invitació, obre el mateix enllaç un altre cop.",
  "preAuth.inviteRenewal.noOwnerHeading": "Sol·licitud no enviada",
  "preAuth.inviteRenewal.noOwner":
    "Cap propietari pot respondre ara. Torna-ho a provar més tard.",
  "preAuth.conflict.heading": "Aquesta invitació és per a un altre membre",
  "preAuth.conflict.body":
    "Has iniciat la sessió com a {current}. Aquesta invitació és per a {invitee}: obre-la al seu dispositiu o en un altre perfil del navegador.",
  "preAuth.signOutBlocked.title": "tancament de sessió bloquejat",
  "preAuth.signOutBlocked.heading": "Tancament de sessió bloquejat",
  "preAuth.signOutBlocked.lastOwnerSession":
    "Tancament de sessió rebutjat: aquesta és l'última sessió activa d'un propietari de l'oficina. Crea una altra invitació per a tu i accepta-la en un altre dispositiu abans de tornar-ho a provar.",
  "demo.banner.short": "Això és una demo. Aconsegueix la teva oficina a {site}",
  "demo.banner.long":
    "Aquesta és una oficina de demostració. Aconsegueix la teva, amb Claude, Codex i altres, a {site}",
  "demo.overview.click": "Fes clic en una sala per obrir-la",
  "demo.overview.tap": "Toca una sala per obrir-la",
  "demo.reply":
    "Això és una demo: el teu missatge no s'ha enviat a Claude. Per fer servir Isomux de debò, segueix les instruccions d'instal·lació a [isomux.com](https://isomux.com).",
  "demo.receptionistReply":
    "Benvinguts al vestíbul. En una oficina real responc preguntes sobre Isomux i sobre aquesta oficina. Això és una demo, així que no s'ha enviat res a cap model.",
  "notifications.devices": "Dispositius",
  "notifications.whatRings": "Què hi sona",
  "notifications.whatRingsTheirs": "Què sona als dispositius de {member}",
  "notifications.off": "Desactivat",
  "notifications.once": "Només la primera mentre no hi ets",
  "notifications.onceTheirs": "Només la primera mentre no hi és",
  "notifications.pages": "Avisos",
  "notifications.pagesHint": "Un agent o l'oficina et necessita ara.",
  "notifications.pagesHintTheirs":
    "Un agent o l'oficina necessita aquesta persona ara.",
  "notifications.repeatEvery": "Repeteix cada {count} min",
  "notifications.repeatHourly": "Repeteix cada hora",
  "notifications.repeatEveryHours": "Repeteix cada {count} hores",
  "notifications.repeatNever": "No repeteixis",
  "notifications.discord": "També a Discord",
  "notifications.discordSetUp": "Configura",
  "notifications.discordChange": "Canvia",
  "notifications.discordLocked": "Un propietari ho pot configurar.",
  "notifications.discordLockedOn": "Configurat. Un propietari ho pot canviar.",
  "notifications.asks": "Peticions de la safata d'entrada",
  "notifications.asksHint":
    "Un agent et demana alguna cosa o espera el teu permís. Sona al cap de 2 minuts, si no ho has vist.",
  "notifications.asksHintTheirs":
    "Un agent li demana alguna cosa o espera el seu permís. Sona al cap de 2 minuts, si no ho ha vist.",
  "notifications.asksEvery": "Cada petició",
  "notifications.asksUrgent": "Només peticions P0 i preguntes de permís",
  "notifications.asksThen":
    "Després, silenci fins que obris la safata d'entrada, 4 hores com a màxim. Les peticions P0 sempre sonen.",
  "notifications.asksThenTheirs":
    "Després, silenci fins que obri la safata d'entrada, 4 hores com a màxim. Les peticions P0 sempre sonen.",
  "notifications.messages": "Missatges de membres",
  "notifications.messagesHint": "Xats 1:1.",
  "notifications.messagesEvery": "Cada missatge",
  "notifications.messagesThen":
    "Després, silenci fins que obris el xat, 4 hores com a màxim.",
  "notifications.answers": "Respostes dels agents",
  "notifications.answersHint":
    "Als teus missatges. En silenci mentre fas servir aquell xat.",
  "notifications.answersEvery": "Cada resposta",
  "notifications.answersThen":
    "Després, silenci fins que obris Isomux, 4 hores com a màxim.",
  "notifications.answersRooms":
    "Cada interruptor és el nivell Push de la sala a Sales.",
  "pager.settings.webhook": "URL del webhook",
  "pager.settings.webhookHint":
    "A Discord: configuració del canal → Integracions → Webhooks → Webhook nou → Copia l'URL del webhook.",
  "pager.settings.webhookNone": "No configurat.",
  "pager.settings.webhookRemove": "Treu el webhook",
  "pager.settings.userId": "ID d'usuari",
  "pager.settings.userIdHint":
    "Els avisos et mencionen perquè Discord et notifiqui. A Discord: Configuració d'usuari → Avançat → Mode de desenvolupador, i després fes clic dret al teu nom (mantén premut al mòbil) → Copia l'ID d'usuari.",
  "pager.settings.userIdHintTheirs":
    "Els avisos mencionen {member} perquè Discord li ho notifiqui. A Discord: Configuració d'usuari → Avançat → Mode de desenvolupador, i després fes clic dret al nom de {member} (mantén premut al mòbil) → Copia l'ID d'usuari.",
  "pager.settings.phoneHint":
    "Al mòbil, deixa activades les notificacions de Discord per a aquest servidor, almenys per a les @mencions.",
  "pager.settings.webhookSaved": "Desada",
  "pager.settings.saved": "Desat.",
  "pager.settings.loadFailed":
    "No s'han pogut carregar els ajustos de notificacions.",
  "pager.settings.test": "Envia un avís de prova",
  "pager.settings.testSent": "Avís de prova enviat.",
  "pager.settings.testFailed": "No s'ha enviat l'avís de prova: {reason}.",
  "pager.failure.noWebhook": "Discord no configurat",
  "pager.failure.http4xx": "Discord ha rebutjat l'avís",
  "pager.failure.http5xx": "error de Discord",
  "pager.failure.rateLimited": "límit de freqüència de Discord",
  "pager.failure.network": "no s'ha pogut contactar amb Discord",
  "pager.discord.stillOpen": "Encara obert: {title}",
  "pager.discord.resolved": "Resolt: {title}",
  "pager.discord.test": "Avís de prova d'Isomux.",
  "sidebar.label": "Sales i agents",
  "sidebar.office": "Oficina",
  "sidebar.newAgentIn": "Agent nou a {room}",
  "sidebar.newAgentInBack": "Agent nou a la rebotiga de {room}",
  "sidebar.hide": "Amaga la barra lateral",
  "sidebar.show": "Mostra la barra lateral",
  "sidebar.pinned": "Fixats",
  "sidebar.recent": "Recents",
  "sidebar.pin": "Fixa a la barra lateral",
  "sidebar.unpin": "Treu de la barra lateral",
  "sidebar.showRoom": "Mostra la sala",
  "sidebar.roomSettings": "Configuració de la sala",
  "sidebar.officeSettings": "Configuració de l'oficina",
  "sidebar.agentSettings": "Configuració de l'agent",
  "sidebar.search": "Cerca agents i membres",
  "sidebar.searchNone": "Cap coincidència",
  "appShare.title": "Comparteix amb un agent",
  "appShare.search": "Cerca agents",
  "appShare.noAgents": "No hi ha cap agent a qui puguis escriure",
  "sidebar.resize":
    "Arrossega per canviar l'amplada. Doble clic per restablir-la.",
  "nav.inbox": "Safata d'entrada",
  "nav.inboxShortcut": "Safata d'entrada (i)",
  "nav.inboxOpenCount.one": "Safata d'entrada (i): {count} pendent",
  "nav.inboxOpenCount.other": "Safata d'entrada (i): {count} pendents",
  "pager.delivery.failed": "L'últim enviament ha fallat: {reason}",
  "apiCall.pagerSettings.read": "Llegir els ajustos d'avisos",
  "apiCall.pagerSettings.save": "Desar els ajustos d'avisos",
  "apiCall.pagerSettings.test": "Enviar un avís de prova",
  "apiCall.voice.status": "Llegir l'estat de la clau de veu",
  "apiCall.voice.transcribe": "Transcriure una gravació",
  "apiCall.voice.speak": "Llegir un text en veu alta",
  "apiCall.memberVoice.read": "Llegir els ajustos de veu",
  "apiCall.memberVoice.save": "Desar els ajustos de veu",
  "apiCall.officeVoice.read": "Llegir la veu predeterminada de l'oficina",
  "apiCall.officeVoice.save": "Desar la veu predeterminada de l'oficina",
  "push.test": "Notificació de prova d'Isomux.",
  "push.turnEnd.title": "{agent} ha acabat",
  "push.permission.title": "{agent} espera el teu permís",
  "push.ask.more": "+{count} més",
  "push.settings.switch": "Notificacions en aquest dispositiu",
  "push.settings.test": "Envia una notificació de prova",
  "push.settings.testSent": "Notificació de prova enviada.",
  "push.settings.testFailed":
    "No s'ha enviat la notificació de prova: {reason}.",
  "push.settings.iosInstall":
    "A l'iPhone i l'iPad, afegeix Isomux a la pantalla d'inici i obre'l des d'allà.",
  "push.settings.unsupported":
    "Aquest navegador no pot mostrar notificacions push.",
  "push.settings.blocked":
    "Les notificacions d'Isomux estan bloquejades a la configuració d'aquest navegador.",
  "push.settings.blockedInApp":
    "Les notificacions d'Isomux estan desactivades a la configuració d'aquest telèfon.",
  "push.settings.noGoogle":
    "Aquest telèfon no té els serveis de Google Play, que les notificacions necessiten.",
  "push.settings.noAnswer": "Google no ha respost. Torna-ho a provar.",
  "push.settings.refused":
    "Google ha rebutjat les notificacions per a aquesta app. Prova-ho amb Chrome en aquest telèfon.",
  "push.settings.failed":
    "No s'han pogut canviar les notificacions d'aquest dispositiu.",
  "push.settings.thisDevice": "aquest dispositiu",
  "push.settings.inApp": "{device} (app)",
  "push.settings.inBrowser": "{device} (navegador)",
  "push.settings.turnOff": "Desactiva",
  "push.settings.twice":
    "Si és aquest telèfon, cada notificació sona dues vegades.",
  "push.settings.addDevice":
    "Per afegir un dispositiu, obre-hi aquesta pàgina.",
  "push.settings.unnamed": "Dispositiu sense nom",
  "push.failure.gone": "la subscripció ha caducat",
  "push.failure.rejected": "el servei push l'ha rebutjat",
  "push.failure.unreachable": "no es pot contactar amb el servei push",
  "apiCall.pushDevices.list": "Llistar els dispositius de notificacions",
  "apiCall.pushDevices.add": "Activar les notificacions del dispositiu",
  "apiCall.pushDevices.remove": "Eliminar un dispositiu de notificacions",
  "apiCall.pushDevices.test": "Enviar una notificació de prova",
  "common.skills": "Habilitats",
  "skills.engine": "Motor",
  "skills.search": "Cerca habilitats",
  "skills.new": "Nova habilitat",
  "skills.group.user": "Habilitats de l'usuari",
  "skills.group.project": "Habilitats del projecte",
  "skills.group.plugin": "Habilitats de plugins",
  "skills.group.isomux": "Incloses a Isomux",
  "skills.source.user": "Usuari",
  "skills.source.project": "Projecte",
  "skills.source.plugin": "Plugin",
  "skills.source.isomux": "Inclosa",
  "skills.readOnly": "Només lectura",
  "skills.readOnly.isomux": "Inclosa a Isomux. Només lectura.",
  "skills.readOnly.plugin": "Instal·lada pel plugin {plugin}. Només lectura.",
  "skills.uses.one": "{count} ús",
  "skills.uses.other": "{count} usos",
  "skills.noDescription": "Sense descripció.",
  "skills.notUsed": "No s'executa",
  "skills.shadowed":
    "No s'executa a {engine}. Primer va una habilitat amb el mateix nom:",
  "skills.field.project": "Projecte",
  "skills.field.alias": "També s'executa com a",
  "skills.field.engines": "Funciona en",
  "skills.delete.title": "Vols eliminar /{name}?",
  "skills.delete.folder":
    "S’eliminarà la carpeta de l’habilitat, inclosos els scripts i els recursos. S’eliminen els enllaços, però es conserven les destinacions.",
  "skills.delete.command":
    "S’eliminarà el fitxer de l’ordre. Si és un enllaç, es conservarà la destinació.",
  "skills.delete.stale":
    "El fitxer ha canviat. Torna’l a obrir abans d’eliminar-lo.",
  "skills.delete.failed": "No s’ha pogut eliminar l’habilitat.",
  "apiCall.skills.delete": "Elimina una habilitat",
  "skills.commands": "Ordres",
  "skills.commands.note":
    "Aquestes ordres vénen integrades; no són habilitats.",
  "skills.commands.search": "Cerca ordres",
  "skills.allAgents": "Tots els agents",
  "skills.invalid.frontmatter":
    "Comença el fitxer amb metadades YAML entre línies ---.",
  "skills.invalid.unclosed": "Tanca les metadades YAML amb una línia ---.",
  "skills.invalid.yaml": "Les metadades contenen YAML no vàlid.",
  "skills.invalid.mapping": "Les metadades han de contenir camps YAML.",
  "skills.invalid.name": "Afegeix un camp name amb un valor de text no buit.",
  "skills.invalid.description":
    "Afegeix un camp description amb un valor de text no buit.",
  "skills.view.source": "SKILL.md",
  "skills.view.preview": "Previsualització",
  "skills.select": "Tria una habilitat per llegir-ne el SKILL.md.",
  "skills.empty": "No hi ha habilitats que coincideixin.",
  "skills.backToList": "Totes les habilitats",
  "skills.loadFailed": "No s'han pogut carregar les habilitats.",
  "skills.readFailed": "No s'ha pogut llegir aquesta habilitat.",
  "skills.saveStale":
    "No s'ha desat: el fitxer ha canviat al disc després que l'obrissis. Copia la teva edició i torna'l a carregar.",
  "skills.saveDeleted": "No s'ha desat: el fitxer s'ha esborrat del disc.",
  "skills.reload": "Torna a carregar",
  "skills.create.title": "Nova habilitat",
  "skills.create.nameHint": "Minúscules, dígits i guions.",
  "skills.create.invalidName":
    "Fes servir minúscules, dígits i guions solts, fins a 64 caràcters.",
  "skills.create.description": "Descripció",
  "skills.create.descriptionHint":
    "Una línia. Els agents la llegeixen per decidir quan fer servir l'habilitat.",
  "skills.create.invalidDescription":
    "Escriu la descripció en una línia, fins a 1024 caràcters.",
  "skills.create.instructions": "Instruccions",
  "skills.create.instructionsPlaceholder":
    "El que fa l'agent quan algú executa aquesta habilitat.",
  "skills.create.agentHint":
    "Pots demanar als teus agents que creïn habilitats per a tu.",
  "skills.create.allAgents":
    "Tots els agents poden fer servir aquesta habilitat.",
  "skills.create.where": "Es desa com a {path}",
  "skills.create.exists": "Ja existeix una habilitat amb aquest nom.",
  "skills.create.failed": "No s'ha pogut crear l'habilitat.",
  "skills.create.submit": "Crea",
  "apiCall.skills.list": "Llistar habilitats",
  "apiCall.skills.read": "Llegir una habilitat",
  "apiCall.skills.save": "Desar una habilitat",
  "apiCall.skills.create": "Crear una habilitat",
  "appWidget.appChanged": "L'app ha canviat",
  "appWidget.reload": "Recarrega",
  "appWidget.title": "Xat amb {agentName}",
  "appWidget.notice": "Compartit amb els membres de la sala de l'agent.",
  "appWidget.windowsHint":
    "Per compartir una captura de pantalla: prem Win+Shift+S i després enganxa-la aquí.",
  "appWidget.macHint":
    "Per compartir una captura de pantalla: prem Shift+Command+4 i després arrossega-la aquí.",
  "appWidget.genericHint":
    "Per compartir una captura de pantalla: fes-ne una i després enganxa-la o adjunta-la aquí.",
  "appWidget.attach": "Adjunta una imatge",
  "appWidget.direct": "Obre sense el xat",
  "appWidget.openFullChat": "Obre el xat complet",
  "appWidget.backToOffice": "Torna a l'oficina",
  "appWidget.unavailable": "El xat no està disponible.",
  "appWidget.install": "Instal·la com a app",
  "appWidget.installInBrowser":
    "Per instal·lar-la, obre aquesta pàgina al teu navegador.",
  "appWidget.copyLink": "Copia l'enllaç",
  "appWidget.getSignInLink": "Obtén un enllaç d'inici de sessió",
  "appWidget.installSteps.safari":
    "Toca Comparteix {share} a la barra d'eines o a la barra d'adreces (pot ser a {more}) i després Afegeix a la pantalla d'inici {add}. Si no la veus, desplaça't cap avall o toca Mostra'n més.",
  "appWidget.installSteps.chrome":
    "Toca Comparteix {share} a la dreta de la barra d'adreces i després Afegeix a la pantalla d'inici {add}. Si no la veus, desplaça't cap avall o toca Edita les accions.",
  "appWidget.installSteps.menu":
    "Al menú del navegador, toca Comparteix {share} i després Afegeix a la pantalla d'inici {add}. Si no la veus, desplaça't cap avall o toca Edita les accions.",
  "appWidget.installConfirm": "Instal·la {appName}",
  "officeInstall.notice": "Isomux funciona millor com a app.",
  "officeInstall.noticeSteps": "Isomux funciona millor com a app. {steps}",
  "officeInstall.install": "Instal·la",
  "mobile.addressLabel": "Adreça de la teva oficina o enllaç d'inici de sessió",
  "mobile.continue": "Continua",
  "mobile.scan": "Escaneja un codi QR",
  "mobile.scan.where":
    "Escaneja el codi que la teva oficina mostra en un altre dispositiu, a Configuració → Tu → Dispositiu nou.",
  "mobile.scan.noCamera":
    "Isomux no pot fer servir la càmera. Permet-la a la configuració del telèfon, o cancel·la i escriu l'adreça.",
  "mobile.demo": "Mira una oficina de demostració",
  "mobile.demo.close": "Surt de la demostració",
  "mobile.looking": "S'està cercant l'oficina…",
  "mobile.cancel": "Cancel·la",
  "mobile.open": "Obre",
  "mobile.opening": "S'està obrint…",
  "mobile.otherOffice": "Fes servir una altra adreça",
  "mobile.offices": "Oficines",
  "mobile.call.leave": "Vols penjar i sortir?",
  "mobile.call.end": "Penja",
  "mobile.call.channel": "Trucades",
  "mobile.push.ask": "Vols mostrar les notificacions de {address}?",
  "mobile.push.allow": "Permet",
  "mobile.push.channel": "Missatges",
  "mobile.push.unreadable": "Missatge nou a Isomux",
  "mobile.push.nothing": "Res de nou a Isomux",
  "mobile.push.more": "Missatges nous a Isomux: {count}",
  "mobile.push.reopen": "Obre Isomux per continuar rebent notificacions",
  "mobile.share.copying": "S'està preparant…",
  "mobile.share.office": "Tria una oficina",
  "mobile.share.failed":
    "Isomux no ha rebut el que has compartit. Desa-ho com a fitxer en aquest telèfon i comparteix el fitxer.",
  "mobile.share.many": "Pots compartir fins a {count} fitxers alhora.",
  "mobile.share.tooOld":
    "Aquesta oficina fa servir una versió anterior d'Isomux que no pot rebre el que comparteixes. Demana al propietari de l'oficina que l'actualitzi i torna-ho a compartir.",
  "mobile.share.waits": "El que has compartit anirà a l'oficina que obris.",
  "mobile.share.openApp":
    "Encara no s'ha enviat. Obre Isomux per triar l'agent.",
  "mobile.file.saving": "S'està desant a Baixades…",
  "mobile.file.saved": "S'ha desat a Baixades.",
  "mobile.file.failed":
    "Fitxer no desat. Comprova la connexió i l'espai lliure.",
  "mobile.company.address":
    "L'inici de sessió amb compte d'empresa només funciona a {address}. Toca Afegeix una oficina a la teva llista d'oficines, introdueix aquesta adreça i inicia-hi la sessió.",
  "mobile.attach.photo": "Fes una foto",
  "mobile.attach.file": "Tria un fitxer",
  "mobile.attach.noCamera":
    "Isomux no pot fer servir la càmera. Permet-la a la configuració del telèfon.",
  "mobile.addOffice": "Afegeix una oficina",
  "mobile.remove": "Treu",
  "mobile.removeAsk": "Vols treure aquesta oficina?",
  "mobile.removeSignsOut": "Se't tancarà la sessió en aquest telèfon.",
  "mobile.error.notRemoved": "No s'ha tret aquesta oficina. Torna-ho a provar.",
  "mobile.error.invalid":
    "Escriu l'adreça d'una oficina, com ara office.example.com.",
  "mobile.error.needsHttps": "Fes servir una adreça que comenci per https://.",
  "mobile.error.notOffice": "No hi ha cap oficina d'Isomux en aquesta adreça.",
  "mobile.error.unreachable":
    "Aquesta adreça no respon. Si la teva oficina és a Tailscale, comprova que Tailscale estigui activat.",
  "mobile.noOffice":
    "Encara no tens oficina? Funciona al teu servidor o al de la teva empresa.",
  "mobile.guide": "Crea'n una en un ordinador amb Linux",
  "mobile.privacy": "Política de privadesa",
  "mobile.consent.agree": "Accepta",
  "mobile.consent.decline": "Ara no",
  "mobile.consent.office.title": "Qui rep el que envies",
  "mobile.consent.office.server":
    "El que escrius, dius o envies en una oficina va al servidor de l'oficina, no a Isomux LLC. Les persones que gestionen el servidor ho poden llegir.",
  "mobile.consent.office.companies":
    "El servidor ho envia a les empreses d'IA que fa servir l'oficina, per exemple Anthropic, OpenAI o Google.",
  "mobile.consent.voice.title": "Qui rep la teva veu",
  "mobile.consent.voice.text":
    "En una trucada, el so va directament d'aquest telèfon a Google. Quan dictes un missatge amb el micròfon integrat del telèfon, pot anar a {company}. Si tries Google o OpenAI per al micròfon, va al servidor de l'oficina, i d'allà a ells.",
  "mobile.report.title": "Denuncia contingut d'IA",
  "mobile.report.about":
    "Això arriba a Isomux, que fa aquesta app, no a la teva oficina. Si vols una resposta, afegeix-hi el teu correu electrònic.",
  "mobile.report.label": "Què ha escrit o fet un agent?",
  "mobile.report.send": "Envia",
  "mobile.report.sending": "S'està enviant…",
  "mobile.report.notSent":
    "No s'ha enviat. Torna-ho a provar més tard o escriu a llc@isomux.com.",
  "mobile.report.sent": "S'ha enviat. Gràcies.",
  "mobile.report.close": "Tanca",
};
