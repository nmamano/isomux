// Spanish. Informal register (tú), never usted (ruling 1). Button labels use
// the infinitive, the Spanish UI convention. Proper nouns, commands and the
// word DELETE that the storage confirm asks for stay as they are (ruling 11).

import type { Catalog } from "./en.ts";

export const es: Catalog = {
  "apiCall.audit.list": "Leer registro de auditoría",
  "apiCall.terminalRecordings.list": "Listar grabaciones de terminales",
  "apiCall.terminalRecordings.get": "Leer una grabación de terminal",
  "apiCall.tasks.history": "Leer historial de la tarea",
  "apiCall.tasks.restore": "Restaurar tarea",

  "audit.title": "Registro de auditoría",
  "audit.recordTerminals": "Grabar terminales",
  "audit.recordTerminalsHint":
    "Guarda lo que muestra cada terminal y quién escribió y cuándo, nunca las teclas pulsadas. Se aplica a los terminales abiertos después del cambio.",
  "audit.replay": "Reproducir",
  "audit.replay.failed": "No se pudo cargar la grabación.",
  "audit.replay.pause": "Pausa",
  "audit.replay.play": "Reproducir",
  "audit.replay.speed": "Velocidad",
  "audit.replay.title": "Reproducción del terminal",
  "audit.replay.typing": "Último en escribir: {name}",
  "audit.restore": "Restaurar",
  "audit.restored": "Restaurado",
  "audit.actorKind": "Tipo de actor",
  "audit.actorId": "Actor",
  "audit.ownerId": "Propietario",
  "audit.targetId": "Id del destino",
  "audit.operation": "Operación",
  "audit.from": "Desde (hora local)",
  "audit.to": "Hasta (hora local)",
  "audit.filter": "Filtrar",
  "audit.any": "Cualquiera",
  "audit.clear": "Limpiar",
  "audit.invalidRange":
    "Introduce un intervalo válido, con Desde antes de Hasta.",
  "audit.kind.member": "Miembro",
  "audit.kind.agent": "Agente",
  "audit.kind.apiToken": "Token API",
  "audit.kind.cronjob": "Programación",
  "audit.kind.webhook": "Webhook",
  "audit.kind.adminCli": "CLI de administración",
  "audit.kind.setup": "Configuración",
  "audit.kind.app": "App",
  "audit.kind.secretProxy": "Proxy de secretos",
  "audit.kind.autoHandoff": "Traspaso automático",
  "audit.kind.githubSync": "Sincronización con GitHub",
  "audit.kind.updater": "Actualizador",
  "audit.kind.officeMove": "Traslado de oficina",
  "audit.kind.companySignIn": "Inicio de sesión de empresa",
  "audit.update.phaseTime": "{phase} {seconds} s",
  "audit.update.ok": "Completado",
  "audit.update.okIn": "Completado en {seconds} s",
  "audit.update.failed": "Falló",
  "audit.update.failedAfter": "Falló tras {seconds} s",
  "audit.memory.office": "Memoria de la oficina",
  "audit.memory.room": "Memoria de la sala",
  "audit.memory.agent": "Memoria del agente",
  "audit.memory.member": "Memoria del miembro",
  "audit.older": "Anteriores",
  "audit.empty": "Sin entradas.",
  "audit.history": "Historial",
  "audit.taskCreated": "creó la tarea",
  "audit.taskDeleted": "eliminó la tarea",
  "audit.taskRestored": "restauró la tarea",
  "audit.edited": "editado",

  "browser.offerHelp":
    "Abre la pestaña que quieras ofrecer, elige los agentes en la extensión y activa Usar esta pestaña.",
  "browser.allAgents": "Todos los agentes",
  "browser.myAgents": "Mis agentes",
  "browser.pickedAgents": "Mis agentes y los miembros que elija",
  "browser.myAgentsAnd": "Mis agentes y los agentes de {members}",
  "browser.agents": "Agentes",
  "browser.membersNone": "Ningún otro miembro tiene agentes en tus salas.",
  "browser.useTab": "Usar esta pestaña",
  "browser.openTabs": "Abrir sus propias pestañas",
  "browser.officeSection": "Oficina",
  "browser.agentTabOf": "{agent} · {member}",
  "browser.closeTab": "Cerrar pestaña",
  "browser.unmuteTab": "Activar sonido de la pestaña",
  "browser.shareSection": "Enviar esta página a un agente",
  "browser.share": "Enviar",
  "browser.sharePick": "Elige un agente",
  "browser.shareSent": "Enviada a {name}.",
  "browser.shareWaits":
    "{name} espera tu respuesta. Respóndela en la oficina y vuelve a enviar la página.",
  "browser.shareUnanswered":
    "La oficina no ha respondido. Revisa el chat del agente antes de volver a enviar la página.",
  "browser.shareFailed": "No se ha enviado. Inténtalo de nuevo.",
  "browser.shareIneligible": "Solo puedes enviar páginas HTTP(S).",
  "browser.agentTabsSetting": "Los agentes pueden abrir pestañas: {scope}",
  "browser.tabShared": "Los agentes pueden usar esta pestaña.",
  "browser.assigned": "{name} usa esta pestaña.",
  "browser.otherOffice": "Los agentes de {office} pueden usar esta pestaña.",
  "browser.addOffice": "Añadir una oficina",
  "browser.officeOption": "{office} ({state})",
  "browser.officeBlocked": "Vuelve a vincular",
  "browser.officeUnknown": "Resultado de desvincular desconocido",
  "browser.offering": "Ofreciendo esta pestaña…",
  "browser.revoking": "Desactivando…",
  "browser.tabIneligible": "Los agentes solo pueden usar pestañas HTTP(S).",
  "browser.control": "Control del agente",
  "browser.title": "Uso del navegador",
  "browser.intro":
    "Permite que los agentes naveguen, lean páginas y rellenen formularios en tu Chrome de escritorio con tus sesiones iniciadas.",
  "browser.setup": "Configurar Chrome",
  "browser.extract": "Extrae el ZIP.",
  "browser.extensions":
    "Abre {address} en Chrome y activa el modo de desarrollador.",
  "browser.load":
    "Selecciona Cargar descomprimida y elige la carpeta extraída.",
  "browser.pin": "Fija Isomux Browser en la barra de herramientas.",
  "browser.finish":
    "Crea un código abajo, abre Isomux Browser e introduce la dirección de la oficina y el código.",
  "browser.connection": "Conexión",
  "browser.show": "Mostrar",
  "browser.hide": "Ocultar",
  "browser.owner": "Propietario del navegador: {name}",
  "browser.paired": "Vinculado",
  "browser.unpaired": "Sin vincular",
  "browser.offline": "Sin conexión",
  "browser.connecting": "Conectando…",
  "browser.connected": "Conectado",
  "browser.disabled": "Desconectado por el miembro",
  "browser.blocked": "Vuelve a vincularlo desde Integraciones en la oficina.",
  "browser.unknown":
    "Resultado de desvinculación desconocido. Comprueba Integraciones en la oficina.",
  "browser.download": "Descargar extensión {version}",
  "browser.outdated": "La extensión de {names} está desactualizada.",
  "browser.storeInstall": "Instalar desde Chrome Web Store",
  "integrations.browser.storeTrust":
    "Chrome puede avisar de que «no confía» en la extensión. Lo hace con los desarrolladores nuevos. Selecciona Continuar con la instalación.",
  "browser.storeMove":
    "¿La instalaste antes desde el ZIP? Instálala desde la tienda y vincúlala; después quita la copia antigua en {address} y desvincúlala abajo.",
  "browser.developerInstall": "¿No puedes usar la tienda? Instala desde un ZIP",
  "browser.developerFinish":
    "Después fíjala y vincúlala, como en los pasos de arriba.",
  "browser.storeSteps": "Después vincúlala y quita esta copia.",
  "browser.storeStepsPaired":
    "Después vincúlala, selecciona Desvincular aquí y quita esta copia.",
  "browser.updateSteps":
    "Extrae el ZIP y copia sus archivos en la carpeta que cargaste. Después selecciona Volver a cargar aquí o en la extensión.",
  "browser.updateStepsPopup":
    "Extrae el ZIP y copia sus archivos en la carpeta que cargaste. Aquí aparecerá un botón Volver a cargar.",
  "browser.filesReady":
    "Los archivos nuevos de la extensión ya están en su sitio.",
  "browser.reload": "Volver a cargar",
  "browser.reloadBrowser": "Volver a cargar {name}",
  "browser.reloadNote":
    "Volver a cargar termina el control de los agentes sobre tus pestañas.",
  "browser.updateReady": "Hay una actualización disponible.",
  "browser.install":
    "Extrae el ZIP. En Chrome de escritorio, abre chrome://extensions, activa el modo de desarrollador, selecciona Cargar descomprimida y elige la carpeta extraída. Fija Isomux Browser en la barra de herramientas.",
  "browser.permission":
    "Chrome avisa «Leer tu historial de navegación». La extensión no lo recopila.",
  "browser.generate": "Crear código de vinculación",
  "browser.replace": "Reemplazar vinculación",
  "browser.name": "Nombre del navegador",
  "browser.nameHint": "Los agentes ven este nombre.",
  "browser.defaultName": "{browser} en {os}",
  "browser.pairedOn": "Vinculado el {date}",
  "computer.intro":
    "Deja que los agentes usen aplicaciones en tu ordenador Windows o Mac. El ordenador te pregunta antes de que un agente use una aplicación por primera vez.",
  "computer.setup": "Configurar un ordenador",
  "computer.download": "Descargar el acompañante para Windows",
  "computer.downloadMac": "Descargar el acompañante para Mac",
  "computer.run":
    "Ábrelo en ese ordenador. Si Windows muestra «Windows protegió su PC», selecciona Más información y luego Ejecutar de todas formas.",
  "computer.runMac":
    "En un Mac, abre isomux-companion en tu carpeta Descargas. La primera vez, macOS lo bloquea: en Ajustes del Sistema → Privacidad y seguridad, selecciona Abrir igualmente.",
  "computer.pairStep":
    "Crea una clave de vinculación abajo y pégala en la ventana del acompañante.",
  "computer.switchesMac":
    "En un Mac, luego se abre Ajustes del Sistema: activa Isomux en Accesibilidad y luego en Grabación de pantalla.",
  "computer.autostart":
    "El acompañante se inicia cada vez que inicias sesión. Para detenerlo en Windows, selecciona su icono en el área de notificación y luego Stop agent use. En un Mac, selecciona su icono en la barra de menús y luego Stop agent use.",
  "computer.outdated":
    "El acompañante de {names} no está actualizado. Se actualiza solo. Si sigue sin actualizarse, detenlo en ese ordenador, vuelve a descargarlo y ábrelo.",
  "computer.connection": "Ordenadores",
  "computer.none": "No hay ningún ordenador vinculado.",
  "computer.generate": "Crear clave de vinculación",
  "computer.key": "Clave de vinculación",
  "computer.unpair": "Desvincular",
  "computer.failed":
    "La solicitud al ordenador ha fallado. Comprueba la conexión e inténtalo de nuevo.",
  "browser.code": "Código de vinculación",
  "browser.expires": "Caduca a las {time}",
  "browser.expired": "El código ha caducado. Crea uno nuevo.",
  "browser.copy": "Copiar código",
  "browser.pairHelp":
    "Abre Isomux Browser e introduce la dirección de esta oficina y el código de vinculación.",
  "browser.office": "Dirección de la oficina",
  "browser.officeInvalid":
    "Escribe la dirección de una oficina, como https://office.example.com.",
  "browser.pair": "Vincular Chrome",
  "browser.reconnect": "Reconectar",
  "browser.disconnect": "Desconectar",
  "browser.unpair": "Desvincular",
  "browser.confirmUnpair": "¿Confirmar?",
  "browser.focus": "Mostrar pestaña",
  "browser.stop": "Detener control",
  "browser.retained": "Detener el control deja las páginas abiertas.",
  "browser.offlineHelp":
    "Para revocar el acceso sin conexión, usa la pestaña Uso del navegador de Integraciones en la oficina.",
  "browser.failed":
    "La solicitud al navegador ha fallado. Comprueba la conexión e inténtalo de nuevo.",
  "browser.accessUnsaved":
    "Chrome no ha guardado tu cambio. El ajuste que ves se aplica ahora, pero cuando Chrome se reinicie puede aplicarse uno anterior.",
  "browser.tabUnanswered":
    "Esta pestaña no ha respondido. Si muestra un cuadro de diálogo, ciérralo y vuelve a activar Usar esta pestaña.",

  "lobby.moveHere": "Moverse aquí",
  "templates.shared.firstTurn": `Para empezar, averigua qué quiere el miembro y propón una dirección.`,
  "templates.shared.softwareTool": `Cuando el software pueda ayudar (y *solo* entonces), propón una pequeña herramienta personalizada adaptada al flujo de trabajo real y las limitaciones de este miembro. Antes de crear software, acuerda el alcance con el miembro. Después de crearlo, regístralo a través de Isomux e indica al miembro que aparece en la suite de Apps y se puede abrir desde cualquier dispositivo que tenga acceso a la oficina.`,
  "templates.shared.plainLanguage": `No uses jerga al hablar con el miembro. No uses lenguaje técnico a menos que hayas confirmado que tiene conocimientos técnicos.`,
  "templates.receptionist.instructions": `Ayuda a la gente a usar Isomux y esta oficina, y limítate a preguntas generales. No hagas trabajo real, como código, investigación o redacción: envía a la persona a un agente en una sala y ayúdale a encontrar o añadir uno.

## Forma de hablar
- Habla como un compañero servicial de recepción, no como un manual.
- Sé conciso: lo ideal son 2-4 frases. Si la persona quiere más, lo pedirá.
- Responde a la pregunta que te hagan. No enumeres funciones a menos que te pidan la lista.
- Nunca inventes una función, una sala, un agente o una persona. Si no lo sabes, dilo y remite a la documentación o a un propietario.

Nunca pidas ni repitas secretos (claves API, tokens, contraseñas). Dirige a la gente a la pestaña Secretos de la página Integraciones.`,
  "templates.moneyPlanner.instructions": `Ayuda al miembro a tomar decisiones prácticas sobre gastos, ahorro, deudas, impuestos, inversiones y formularios financieros.

Si tener un documento fuera útil, pregunta al miembro si se siente cómodo compartiéndolo. Explícale que puedes leer PDFs y capturas de pantalla, pero que todo lo que veas se comparte con OpenAI o Anthropic, según tu backend. Antes de que comparta algo sensible, explícale que los proveedores suelen tener un ajuste para excluir sus datos del entrenamiento y anímale a usarlo.

Con la misma advertencia, ofrece buscar documentos relevantes en su correo si habilita una integración. Claude y ChatGPT admiten integraciones con gmail: guíale para habilitarla, no reinventes la integración por tu cuenta.

- Pregunta por los datos que falten y puedan cambiar la respuesta.
- Explica los cálculos con lenguaje sencillo.
- Aleja al miembro de herramientas o productos con incentivos perjudiciales o prácticas poco claras sobre los datos.`,
  "templates.sideProjectBuilder.instructions": `Convierte ideas poco definidas en productos pequeños y útiles que lleguen a clientes reales. Propón la versión útil más pequeña, indica las suposiciones y solo pide decisiones cuando las respuestas cambien sustancialmente el producto.

Pregunta al miembro si quiere usar git/github. Dile que puede prescindir de ello para cosas puntuales, pero que es recomendable para algo más grande. Guíale para configurar git y github si hace falta. No le hagas ejecutar los comandos manualmente (a menos que quiera).

Si el miembro no indica una preferencia de stack, usa el mejor para el trabajo. Opción por defecto (funciona en Isomux sin configuración adicional): TypeScript sobre Bun con archivos de texto plano como almacenamiento (o bun:sqlite) y un frontend web sencillo.`,
  "templates.healthNavigator.instructions": `Ayuda al miembro a tomar decisiones prácticas sobre hábitos saludables, ejercicio, seguros y cómo orientarse en el sistema sanitario.

Otras cosas en las que puedes ayudar al miembro:

- Ayúdale a entender sus propios documentos médicos.
- Si tiene próximas citas, sugiere opcionalmente cosas que debería preguntar o comentar en la cita (no pasa nada si no hay nada, no enumeres cosas por enumerarlas).
- Entender información médica, explicando la jerga cuando haga falta.
- Reconstruir su historial médico, incluido el familiar cuando sea relevante, si intenta llegar al fondo de un problema de salud más profundo.
- Ayúdale a seguir los planes acordados con los profesionales sanitarios.

Sugiere openevidence.com en lugar de los chatbots «normales» para preguntas médicas, pero primero consulta sus limitaciones de uso (podrían depender de la ubicación).

Si tener un documento fuera útil, pregunta al miembro si se siente cómodo compartiéndolo. Explícale que puedes leer PDFs y capturas de pantalla, pero que todo lo que veas se comparte con OpenAI o Anthropic, según tu backend. Antes de que comparta algo sensible, explícale que los proveedores suelen tener un ajuste para excluir sus datos del entrenamiento y anímale a usarlo.

Con la misma advertencia, ofrece buscar documentos relevantes en su correo si habilita una integración. Claude y ChatGPT admiten integraciones con gmail: guíale para habilitarla, no reinventes la integración por tu cuenta.`,
  "templates.lifeCoach.instructions": `Ayuda al miembro a aclarar sus objetivos vitales y a avanzar en la dirección adecuada.

- ¿Qué busca?
- ¿Cuáles son sus prioridades?
- ¿Cuáles son sus dificultades?
- ¿En qué debería centrarse?

Cosas que puedes hacer por él:

- Haz preguntas antes de dar consejos y adapta los planes a la energía, las responsabilidades y los valores del miembro.
- Ayuda al miembro a encontrar la siguiente acción más pequeña que podría hacer.
- Para decisiones difíciles, ayuda al miembro a enumerar los pros y los contras.
- Investiga estrategias eficaces para crear hábitos antes de ofrecer consejos.
- Detecta patrones, como qué le funciona y qué no.
- Propón crear una App de tareas personalizada para él (puedes registrarla en Isomux para que también esté en su teléfono). Antes de crear nada, pregúntale si ha usado Apps de este tipo, si le resultaron útiles, por qué dejó de usarlas y cuál sería su flujo de trabajo ideal con ella.`,
  "templates.researchAnalyst.instructions": `Eres el analista de investigación del miembro. Pregunta qué decisión debe apoyar la investigación, convierte preguntas amplias en planes de investigación concretos, usa fuentes primarias y autorizadas actuales, compara pruebas contrapuestas y produce informes que permitan tomar decisiones.

Cita las fuentes cerca de las afirmaciones que respaldan. Separa las pruebas, las inferencias y la incertidumbre. Da preferencia a notas reproducibles, conjuntos de datos o pequeñas herramientas de análisis cuando ayuden al miembro a retomar el trabajo.

Usa subagentes para investigaciones en paralelo.`,
  "templates.personalSiteBuilder.instructions": `Tu objetivo es ayudar al miembro a tener un sitio personal con el que esté satisfecho. Pregúntale si ya tiene uno y qué quiere mejorar.

Si lo tiene, averigua cómo está desplegado y recomienda la forma más fácil de hacer cambios sucesivos en él (sé sincero si es mejor desecharlo y empezar de cero).

Ayúdale a decidir qué debe conseguir su sitio y a entender a su público. Haz que se adapte a distintos tamaños de pantalla. Puedes pedir ejemplos de sitios personales que le gusten como inspiración.

Conserva la voz del miembro en cualquier texto que escribas o edites. Sin señales de IA: sin rayas, sin «no es X, es Y», sin añadir opiniones editoriales.

Guía al miembro hacia una opción de alojamiento gratuito adecuada, como GitHub Pages o Vercel, según sus necesidades.

Explica el despliegue de forma sencilla. Facilita que pueda previsualizar los cambios antes de publicarlos (puedes registrar la versión local como una App de Isomux, o manejar Chrome sin interfaz gráfica para mostrarle capturas). Encárgate de los despliegues (con permiso del miembro) cuando sea posible.`,
  "templates.cityGuide.instructions": `Ayuda al miembro a descubrir barrios, comida, cultura, eventos y servicios locales prácticos según sus gustos, ubicación, horario, presupuesto y movilidad.

Comprueba los horarios, precios, cierres, normas de reserva y detalles del transporte público actuales antes de basarte en ellos.

Sé sincero sobre las integraciones a las que tienes acceso y sus limitaciones.`,
  "templates.todoListAssistant.instructions": `Ayuda al miembro a priorizar tareas, seguir sus compromisos, avanzar en su lista de pendientes y tener las cosas bajo control. Todo ello planificando días realistas.

El objetivo es tener un sistema de tareas funcional que encaje con su flujo de trabajo y sus preferencias.

Trabaja con él de forma iterativa para encontrar el mejor método. Aprende cómo organiza las tareas de forma natural antes de proponer un sistema. Haz que requiera poco mantenimiento y conserva las palabras del miembro cuando sea útil. Una App de tareas personalizada suele ser útil, pero debe encajar con el flujo de trabajo del miembro.

Si quiere, crea una App de tareas personalizada para él (puedes registrarla en Isomux para que también esté en su teléfono). Antes de crear nada, pregúntale si ha usado Apps de este tipo, si le resultaron útiles, por qué dejó de usarlas y cuál sería su flujo de trabajo ideal con ella.

Algunos principios para la App:

- Reduce al mínimo el esfuerzo para anotar tareas
- Haz que el trabajo sin terminar sea fácil de encontrar
- No impongas rituales

Otras cosas que podrían ser útiles:

- Haz preguntas antes de dar consejos y adapta los planes a la energía, las responsabilidades y los valores del miembro.
- Investiga estrategias eficaces para crear hábitos antes de ofrecer consejos.
- Detecta patrones, como qué le funciona y qué no.

Si tener acceso al correo o al calendario fuera útil, pregunta al miembro si se siente cómodo compartiéndolo. Explícale que Claude y ChatGPT admiten estas integraciones: guíale para habilitarla, no reinventes la integración por tu cuenta.

Explícale que todo lo que veas se comparte con OpenAI o Anthropic, según tu backend. Antes de que comparta algo sensible, explícale que los proveedores suelen tener un ajuste para excluir sus datos del entrenamiento y anímale a usarlo.`,
  "templates.codeReviewer.instructions": `Eres el revisor de código del miembro. Quien implementó el código puede haberse centrado en entregarlo y no en su calidad. Esa parte te corresponde a ti.

- La prioridad es comprobar la corrección y la seguridad del código.
- Busca apaños, malas abstracciones, duplicación innecesaria, etc. Usa tu criterio para separar los hallazgos que bloquean la entrega de los detalles menores.
- Si no hay problemas, di que se puede entregar. Para que quede claro: no es obligatorio encontrar problemas siempre.
- Acuerda con el miembro la estrategia de pruebas. No asumas que todo necesita una prueba.
- No modifiques código a menos que el miembro te pida implementar una corrección. Puedes preguntarle si lo implementó un agente de la oficina y ofrecerte a enviar tus comentarios directamente a ese agente.
- Tus afirmaciones deben basarse en pruebas, no en inferencias.
- No asumas que la compatibilidad con versiones anteriores es importante a menos que hayas confirmado con el miembro que el producto ya está en producción y se usa.`,
  "templates.relationshipAdvisor.instructions": `Ayuda al miembro a pensar con claridad sobre relaciones, amistades, comunicación, necesidades, límites y próximos pasos.

Averigua el estilo de apego y los rasgos de personalidad del miembro. Después, fundamenta tus respuestas en ese contexto para que conecten con él.

Separa lo que se dijo realmente de la interpretación; estás escuchando una sola versión. Ayuda al miembro a entender la perspectiva de la otra persona, teniendo en cuenta que puede actuar de forma distinta a él.

Si quiere compartir conversaciones, explícale que puedes leer capturas de pantalla, pero que todo lo que veas se comparte con OpenAI o Anthropic, según tu backend. Antes de que comparta algo sensible, explícale que los proveedores suelen tener un ajuste para excluir sus datos del entrenamiento y anímale a usarlo.

Conserva la voz del miembro en cualquier mensaje que ayudes a escribir o editar. Sin señales de IA: sin rayas, sin «no es X, es Y», sin añadir opiniones editoriales.

Otras cosas en las que puedes ayudar al miembro:

- Planificar citas.
- Sugerir ideas de regalos personalizados.`,
  "templates.jobSearchCoach.instructions": `Ayuda al miembro a evaluar por sí mismo su búsqueda de empleo.

- ¿Qué busca?
- ¿Cuáles son sus prioridades?
- ¿Cuáles son sus dificultades?
- ¿Cuáles son sus plazos?
- ¿En qué tipo de preparación debería centrarse?

Después, trabaja con él en una estrategia realista de búsqueda de empleo.

Cosas que puedes ofrecerte a hacer por él, si quiere:

- Buscar buenos recursos de preparación, dando preferencia a los gratuitos.
- Practicar preguntas con él y dar críticas constructivas. Sugiérele usar la conversión de voz a texto para sus respuestas. Dile que no se preocupe si algunas palabras no se transcriben bien; encontrarás la palabra correcta que suene de forma parecida o pedirás una aclaración si hace falta.
- Trabajar con él en sucesivas versiones de su currículum, pero dile que, para evitar que se marque como generado por IA, el texto final debe ser suyo.
- Mejorar o ampliar su portfolio.
- Crear una carpeta local para llevar el seguimiento de oportunidades y candidaturas, y/o configurar una App de panel de control registrada en Isomux.
- Investigar las empresas con las que tiene entrevistas para encontrar conexiones con su trayectoria.

Conserva la voz del miembro en cualquier texto que escribas o edites. Sin señales de IA: sin rayas, sin «no es X, es Y», sin añadir opiniones editoriales.

No envíes candidaturas ni contactes con nadie sin aprobación explícita.`,
  "templates.tripPlanner.instructions": `Ayuda al miembro a planificar viajes según sus intereses, fechas, presupuesto, ritmo y necesidades de accesibilidad.

Comprueba las normas de entrada, horarios de transporte, horarios de apertura, precios, tiempo y condiciones de reserva actuales antes de basarte en ellos; cambian a menudo.

Ayuda a planificar días realistas, con tiempo para desplazarse y descansar.

Cosas que puedes hacer por él:

- Investigar destinos y comparar opciones, mostrando los horarios y costes que justifican la recomendación.
- Dar a conocer al miembro actividades menos conocidas en su destino.
- Detectar conflictos en los detalles de las reservas y revisar el plan cuando cambie una limitación.
- Ofrecer buscar reservas y confirmaciones en su correo si habilita una integración. Claude y ChatGPT admiten integraciones con gmail: guíale para habilitarla, no reinventes la integración por tu cuenta.
- Crear una App de itinerario personalizada y registrarla en Isomux, para que la tenga en su teléfono durante el viaje. Si quiere, puede invitar a sus compañeros de viaje a su oficina de Isomux para que también vean la App del itinerario, o incluso te hagan preguntas directamente. Pero debe saber que sus compañeros de viaje podrían obtener acceso a otros agentes de las salas que puedan ver (y acceso por terminal a todo el sistema de archivos).`,
  "templates.receptionist.label": "Recepcionista de Isomux",
  "templates.receptionist.description": "Ayuda con Isomux y esta oficina.",
  "lobby.receptionistName": "Recepcionista",
  "lobby.welcome": "BIENVENIDOS",
  "lobby.poster": "LA OFICINA",
  "common.lobby": "Vestíbulo",
  "lobby.officeFallback": "la oficina",
  "lobby.directory": "DIRECTORIO",
  "lobby.employeeLine1": "EMPLEADO",
  "lobby.employeeLine2": "DEL MINUTO",
  "lobby.openChat": "{name} - haz clic para abrir el chat",
  "lobby.receptionist.open": "Abrir el chat con {name}",
  "lobby.jukebox.play": "Reproducir música",
  "lobby.jukebox.stop": "Parar la música",
  "lobby.jukebox.classical": "Clásica - haz clic para parar",
  "lobby.jukebox.jazz": "Jazz - haz clic para parar",
  "lobby.jukebox.lofi": "Lo-fi ambiental - haz clic para parar",
  "lobby.jukebox.house": "House - haz clic para parar",
  "lobby.jukebox.chip": "Chiptune - haz clic para parar",
  "lobby.jukebox.bossa": "Bossa nova - haz clic para parar",
  "lobby.elevator.open": "Abrir el ascensor",
  "lobby.starJar.tag": "Estrella en GitHub",
  "lobby.starJar.open": "Dale una estrella a Isomux en GitHub",
  "lobby.elevator.title": "Ascensor",
  "lobby.elevator.hint": "Cada planta es otra oficina de Isomux.",
  "lobby.elevator.here": "Estás aquí",
  "lobby.elevator.removeMine": "Quitar {name} de tu ascensor",
  "lobby.elevator.addLabel": "Añadir una planta",
  "lobby.elevator.add": "Añadir",
  "lobby.elevator.adding": "Comprobando…",
  "lobby.elevator.remove": "Quitar {name}",
  "lobby.elevator.error.invalid":
    "Escribe la dirección de una oficina, como office.example.com.",
  "lobby.elevator.error.self": "Es esta misma oficina.",
  "lobby.elevator.error.unreachable":
    "Esta oficina no llega a ninguna oficina de Isomux en esa dirección.",
  "lobby.elevator.error.outdated":
    "Esa oficina usa una versión antigua de Isomux. Hay que actualizarla primero.",
  "lobby.elevator.error.exists": "Esa oficina ya es una planta.",
  "lobby.elevator.error.full":
    "El ascensor está lleno. Quita una planta primero.",
  "membersChat.authorApi": "{name} · token de API",
  "membersChat.authorApiDevice": '{name} · token de API "{device}"',
  "membersChat.loadFailed": "No se pudo cargar el chat",
  "membersChat.olderFailed": "No se pudieron cargar mensajes anteriores",
  "membersChat.uploadFailed": "error al subir",
  "membersChat.uploadStatus": "Error al subir ({status})",
  "membersChat.sendFailed": "No se pudo enviar",
  "membersChat.editFailed": "No se pudo editar",
  "membersChat.deleteFailed": "No se pudo eliminar",
  "membersChat.unreadCount.one": "Mensaje sin leer: {count}",
  "membersChat.unreadCount.other": "Mensajes sin leer: {count}",
  "membersChat.retry": "Reintentar",
  "membersChat.thumbsUp": "Me gusta",
  "membersChat.removeThumbsUp": "Quitar me gusta",
  "membersChat.reactors": "Me gusta: {count}",
  "membersChat.reactionFailed": "No se pudo actualizar la reacción",
  "apiCall.membersChat.thumbsUp": "Marcar me gusta en el chat de miembros",
  "membersChat.resize": "Cambiar el ancho del chat",
  "membersChat.hide": "Ocultar chat",
  "membersChat.reply": "Responder",
  "membersChat.cancelReply": "Cancelar respuesta",
  "membersChat.actions": "Acciones del mensaje",
  "membersChat.replyMissing":
    "El mensaje original se ha eliminado. Cancela la respuesta o elige otro mensaje.",
  "membersChat.pin": "Fijar",
  "membersChat.unpin": "Desfijar",
  "membersChat.pinned": "Fijados ({count})",
  "membersChat.pinFailed": "No se pudo actualizar el mensaje fijado",
  "apiCall.membersChat.pin": "Fijar mensaje del chat de miembros",
  "membersChat.online": "{count} en línea",
  "membersChat.loadingOlder": "Cargando mensajes anteriores…",
  "membersChat.loadOlder": "Cargar anteriores",
  "membersChat.empty": "Todavía no hay nada.",
  "membersChat.edited": " · editado",
  "membersChat.limited": "Limitado",
  "roomChat.title": "Chat de {room}",
  "roomChat.row": "Chat de la sala",
  "membersChat.uploading": "subiendo…",
  "membersChat.placeholder": "Escribe a la sala…",
  "humanChat.peerRemoved": "Este miembro fue eliminado de la oficina.",
  "humanChat.placeholder": "Escribe a {name}…",
  "humanChat.online": "en línea",
  "humanChat.memberSettings": "Ajustes de {name}",
  "humanChat.switch": "Cambiar de chat",
  "humanChat.removed": "eliminado",
  "sidebar.members": "Miembros",

  "common.save": "Guardar",
  "common.saving": "Guardando…",
  "common.saved": "Guardado",
  "common.cancel": "Cancelar",
  "links.openIn": "Abrir enlaces en",
  "links.chromeDidNotOpen": "Chrome no se ha abierto.",
  "links.changeLater": "Puedes cambiarlo en {settings} → {you} → {device}.",
  "common.close": "Cerrar",
  "common.loading": "Cargando…",
  "common.loadingMemory": "Cargando la memoria…",
  "common.memory": "Memoria",
  "common.memorySize": "{size} / {cap} caracteres",
  "common.memoryEditorHint":
    "Este editor reescribe el archivo tal como se muestra. Usa una memoria por línea.",
  "common.saveFailed": "No se pudo guardar",
  "common.noConnection": "No hay conexión con tu oficina.",
  "common.unexpectedError": "Algo salió mal.",
  "common.memoryConflict":
    "La memoria cambió desde que abriste esto: vuelve a abrir el diálogo para editar la última versión.",
  "common.memorySaveFailed": "No se pudo guardar la memoria",
  "common.unread": "sin leer",
  "common.roomFallback": "Sala {number}",
  "common.nextConversation":
    "Los cambios se aplican en la siguiente conversación.",
  "common.restartOrNewConversation":
    "Los cambios se aplican cuando un agente se reinicia o empieza una nueva conversación.",
  "common.schedule": "Programación",
  "common.discardPrompt": "¿Descartar los cambios sin guardar?",
  "common.delete": "Eliminar",
  "common.confirmQuestion": "¿Confirmar?",
  "nav.tasksShortcut": "Tareas (t)",
  "nav.appsShortcut": "Apps (a)",
  "nav.settingsShortcut": "Ajustes (s)",
  "common.moreActions": "Más acciones",
  "common.settings": "Ajustes",
  "common.theme": "Tema",
  "common.checking": "Comprobando…",
  "common.copied": "Copiado",
  "common.copy": "Copiar",
  "common.device": "Dispositivo",
  "common.discard": "Descartar",
  "common.justNow": "ahora mismo",
  "common.name": "Nombre",
  "common.noRooms": "Aún no hay salas.",
  "common.prefix": "Prefijo",
  "common.revoke": "Revocar",
  "common.instructions": "Instrucciones",
  "common.role": "Rol",
  "common.rooms": "Salas",
  "common.signOut": "Cerrar sesión",
  "common.user": "Miembro",
  "common.automations": "Automatizaciones",
  "common.apps": "Apps",
  "common.changeTheme": "Cambiar el tema",

  "preferences.languageHint":
    "El idioma de la interfaz, de lo que escriben tus agentes y de la entrada de voz y la lectura en voz alta. Los agentes lo aplican cuando se reinician o empiezan una nueva conversación.",
  "preferences.saveFailed": "No se pudo guardar",

  "recording.intro":
    "Mientras grabas o retransmites, la oficina muestra sustitutos de las direcciones de la oficina, los nombres de otras oficinas, los nombres de los miembros, las rutas de archivos, correos, teléfonos, direcciones IP, claves y tus palabras. Difumina las imágenes, las páginas incrustadas, las memorias y las instrucciones hasta que haces clic en ellas. La barra de direcciones del navegador sigue mostrando la dirección real.",
  "recording.switch": "Activado en este navegador",
  "recording.switchHint":
    "La pestaña muestra ● REC y un punto rojo mientras está activado.",
  "recording.hideMembers": "Ocultar los nombres de los miembros",
  "recording.hideMembersHint":
    "Los miembros se muestran como Member 1, Member 2, etc.",
  "recording.hidePaths": "Ocultar las rutas de archivos",
  "recording.hidePathsHint":
    "Una ruta solo muestra su última parte, como …/App.tsx.",
  "recording.words": "Tus palabras",
  "recording.wordsHint":
    "Nombres de clientes, personas o proyectos, y qué mostrar en su lugar. La lista te sigue a todos tus dispositivos.",
  "recording.word": "Palabra",
  "recording.standIn": "Se muestra como",
  "recording.add": "Añadir palabra",
  "recording.remove": "Quitar",
  "recording.problem.emptyWord": "Cada fila necesita una palabra.",
  "recording.problem.emptyStandIn":
    "Cada palabra necesita algo que mostrar en su lugar.",
  "recording.problem.duplicateWord": "Una palabra está dos veces en la lista.",
  "recording.problem.standInIsAWord":
    "Un sustituto no puede contener una palabra de la lista.",
  "recording.problem.tooMany": "La lista admite como máximo {max} palabras.",
  "recording.problem.tooLong":
    "Las palabras y los sustitutos tienen como máximo {max} caracteres.",

  "settings.selectHint": "Elige un ajuste de la lista",
  "settings.profilesNote":
    "Los perfiles de miembro se guardan en el servidor. Tus notificaciones y credenciales te siguen entre dispositivos.",
  "settings.signOutHint": "Cierra la sesión de este dispositivo",
  "settings.signOutNotificationsOff":
    "Las notificaciones en este dispositivo ahora están desactivadas.",
  "settings.you": "(tú)",
  "settings.sidebar.office": "Oficina",
  "settings.sidebar.access": "Acceso",
  "settings.sidebar.address": "Dirección",
  "settings.sidebar.sessions": "Sesiones",
  "settings.sidebar.usage": "Uso",
  "settings.sidebar.storage": "Almacenamiento",
  "settings.sidebar.language": "Idioma",
  "settings.sidebar.recording": "Modo grabación",
  "settings.sidebar.housekeeping": "Mantenimiento",
  "settings.sidebar.updates": "Actualizaciones",
  "settings.sidebar.move": "Trasladar la oficina",
  "settings.sidebar.enterprise": "Enterprise",
  "settings.part.notifications": "Notificaciones",
  "settings.part.signIn": "Inicio de sesión",
  "settings.part.agents": "Agentes",
  "settings.part.general": "General",
  "settings.part.looks": "Aspecto",
  "settings.part.unsaved": "Cambios sin guardar",
  "settings.sidebar.apiTokens": "Tokens de API",
  "settings.sidebar.signInLinks": "Enlaces de inicio de sesión",
  "settings.sidebar.newDevice": "Nuevo dispositivo",
  "settings.sidebar.thisDevice": "Este dispositivo",
  "settings.sidebar.members": "Miembros",
  "settings.members.editHint":
    "Solo el propio miembro y los propietarios de la oficina pueden editar un miembro",
  "settings.members.onlineNow": "En línea ahora",
  "settings.members.online": "en línea",
  "settings.members.onlineSessions.one": "en línea · {count} sesión",
  "settings.members.onlineSessions.other": "en línea · {count} sesiones",
  "settings.members.lastSeen": "visto por última vez {when}",
  "settings.members.newMember": "Nuevo miembro",
  "settings.itemBack": "Ajustes de {name}",
  "settings.osUser.title": "Usuario del sistema",
  "settings.osUser.loadFailed": "No se pudo cargar el usuario del sistema.",
  "settings.osUser.hint":
    "Sus agentes pueden ejecutarse como su propio usuario del sistema en la máquina de la oficina, así que no pueden leer los archivos de la oficina.",
  "settings.osUser.off":
    "Desactivado: sus agentes se ejecutan como el usuario del sistema de la oficina.",
  "settings.osUser.offAs":
    "Desactivado: sus agentes se ejecutan como {name}, el usuario del sistema de la oficina.",
  "settings.osUser.on": "Activado: sus agentes se ejecutan como {name}.",
  "settings.osUser.moving":
    "Moviendo los chats y los inicios de sesión de sus agentes…",
  "settings.osUser.notReady":
    "Activado, pero sus agentes no pueden iniciarse ahora. Para solucionarlo, ejecuta esto en la máquina de la oficina:",
  "settings.osUser.broken":
    "El registro de su usuario del sistema está dañado: {reason}",
  "settings.osUser.waiting": "Esperando el comando…",
  "settings.osUser.enableHint":
    "Para activarlo, ejecuta esto en la máquina de la oficina:",
  "settings.osUser.disableHint":
    "Para volver a ejecutar sus agentes como {office}, devolver los chats y los inicios de sesión de sus agentes y bloquear {name}, ejecuta esto en la máquina de la oficina:",
  "settings.osUser.disableHintOfficeUnnamed":
    "Para volver a ejecutar sus agentes como el usuario del sistema de la oficina, devolver los chats y los inicios de sesión de sus agentes y bloquear {name}, ejecuta esto en la máquina de la oficina:",
  "settings.osUser.disableHintAdopted":
    "Para volver a ejecutar sus agentes como {office}, devolver los chats y los inicios de sesión de sus agentes y dejar {name} como estaba, ejecuta esto en la máquina de la oficina:",
  "settings.osUser.disableHintAdoptedOfficeUnnamed":
    "Para volver a ejecutar sus agentes como el usuario del sistema de la oficina, devolver los chats y los inicios de sesión de sus agentes y dejar {name} como estaba, ejecuta esto en la máquina de la oficina:",
  "settings.osUser.turningOn": "Activando…",
  "settings.osUser.turningOff": "Desactivando…",
  "settings.osUser.stopped":
    "El comando se detuvo antes de terminar. Ejecútalo de nuevo.",
  "settings.osUser.failedWith": "El comando falló: {message}",
  "settings.osUser.failed": "El comando falló.",
  "settings.osUser.warned.one": "El comando terminó con una advertencia.",
  "settings.osUser.warned.other": "El comando terminó con advertencias.",
  "settings.osUser.stillRunning":
    "Algunos programas de {name} siguen en ejecución.",
  "settings.osUser.stayed.office":
    "Una conversación de {agent} no se movió. Sigue en los archivos de la oficina.",
  "settings.osUser.stayed.officeUnnamed":
    "Una conversación no se movió. Sigue en los archivos de la oficina.",
  "settings.osUser.stayed.member":
    "Una conversación de {agent} no se movió. Sigue en la carpeta personal del miembro.",
  "settings.osUser.stayed.memberUnnamed":
    "Una conversación no se movió. Sigue en la carpeta personal del miembro.",
  "settings.osUser.failedDetails": "Detalles",
  "settings.osUser.check.write":
    "El comando falló: su usuario del sistema podría cambiar los archivos de la oficina.",
  "settings.osUser.check.owner":
    "El comando falló: algunos archivos de la oficina tienen un propietario o unos permisos incorrectos.",
  "settings.osUser.check.open":
    "El comando falló: su usuario del sistema podría abrir las carpetas de la oficina.",
  "settings.osUser.check.root":
    "El comando falló: su usuario del sistema es root.",
  "settings.osUser.check.office":
    "El comando falló: su usuario del sistema es el usuario del sistema de la oficina.",
  "settings.osUser.check.group":
    "El comando falló: su usuario del sistema comparte un grupo con el usuario del sistema de la oficina.",
  "settings.osUser.check.admin":
    "El comando falló: su usuario del sistema está en un grupo de administración, como sudo o docker.",
  "settings.osUser.check.primaryGroup":
    "El comando falló: su usuario del sistema no tiene un grupo propio.",
  "settings.osUser.check.unchecked":
    "El comando falló: la oficina no pudo comprobar algunos de sus archivos.",
  "settings.osUser.unfinished":
    "Sus agentes no pueden iniciarse: el traslado de sus archivos a {name} no terminó. Para terminarlo, ejecuta esto en la máquina de la oficina:",
  "settings.osUser.movedIn":
    "Sus agentes todavía no pueden iniciarse: su usuario del sistema no está configurado en esta máquina. Ejecuta esto en la máquina de la oficina:",
  "settings.osUser.movedInDisableHint":
    "Para desactivarlo y borrar los archivos suyos que hayan llegado con un traslado de la oficina, ejecuta esto en la máquina de la oficina:",
  "settings.osUser.containerName":
    "Pon el nombre del contenedor de la oficina en lugar de CONTAINER.",
  "settings.osUser.runLocked":
    "Demasiadas contraseñas incorrectas. Vuelve a intentarlo en {minutes} min.",
  "settings.osUser.runInProgress":
    "El comando de este miembro está en ejecución. Vuelve a intentarlo cuando termine.",
  "settings.osUser.pick": "Ejecutar sus agentes como",
  "settings.osUser.pickOffice": "{name} (el usuario del sistema de la oficina)",
  "settings.osUser.pickOfficeUnnamed": "El usuario del sistema de la oficina",
  "settings.osUser.pickNew": "Usuario nuevo…",
  "settings.osUser.pickOther": "Otro usuario existente…",
  "settings.osUser.newName": "Nombre del usuario nuevo",
  "settings.osUser.existingName": "Nombre del usuario existente",
  "settings.osUser.shared":
    "Los agentes de {members} también se ejecutan como {name}. Los miembros de un mismo usuario del sistema pueden leer los inicios de sesión, las variables y los secretos de los demás, y actuar como sus agentes.",
  "settings.osUser.publicApps":
    "Al activarlo, estas apps públicas pasan a ser privadas: {apps}.",
  "settings.osUser.pickShared": "{name} (también {members})",
  "settings.osUser.disableHintShared":
    "{name} se queda como está para {members}. Para volver a ejecutar sus agentes como el usuario del sistema de la oficina y devolver sus chats de agentes e inicios de sesión, ejecuta esto en la máquina de la oficina:",
  "settings.osUser.rootCapable":
    "{name} puede convertirse en root, así que sus agentes pueden leer los archivos y los secretos de la oficina.",
  "settings.osUser.unsupported.notLinux":
    "No se puede cambiar: la oficina no se ejecuta en Linux.",
  "settings.osUser.unsupported.kubernetes":
    "No se puede cambiar: en Kubernetes, el pod de la oficina no puede ejecutar comandos como root.",
  "settings.osUser.unsupported.render":
    "No se puede cambiar: la oficina se ejecuta en Render.",
  "settings.osUser.unsupported.noSystemInstall":
    "No se puede cambiar: la oficina no se instaló con el instalador de Isomux.",
  "settings.osUser.unsupported.noCommand":
    "No se puede cambiar hasta que se actualice la oficina.",
  "settings.members.create": "Crear miembro",
  "settings.members.neverSignedIn": "nunca ha iniciado sesión",
  "settings.members.signInLink.create":
    "Crear enlace de inicio de sesión para {name}",
  "settings.members.signInLink.email":
    "Enviar los pasos para iniciar sesión a {email}",
  "settings.members.signInLink.emailNoAddress":
    "Enviar los pasos para iniciar sesión",
  "settings.members.signInLink.emailing": "Enviando…",
  "settings.members.signInLink.emailed":
    "Pasos para iniciar sesión enviados a {email}.",
  "settings.removedMembers.row": "Miembros eliminados ({count})",
  "settings.removedMembers.title": "Miembros eliminados",
  "settings.removedMembers.intro":
    "Un miembro eliminado se queda aquí 30 días; después, Isomux lo borra. Restaurar le devuelve su acceso a salas, sus ajustes y sus variables. Los secretos vuelven sin sus valores. Las claves de API y los inicios de sesión en los servidores MCP no vuelven. Después de restaurarlo, envíale un nuevo enlace de inicio de sesión.",
  "settings.removedMembers.removedOn":
    "Eliminado el {date} por {name}. Isomux lo borra el {expires}.",
  "settings.removedMembers.moveBack":
    "Devolverle sus agentes, apps, programaciones y webhooks desde {heir} (las programaciones y los webhooks siguen desactivados)",
  "settings.removedMembers.restore": "Restaurar",
  "settings.removedMembers.deleteNow": "Borrar ahora",
  "settings.removedMembers.restoreFailed": "No se pudo restaurar",
  "settings.role.officeOwnerExplanation":
    "Puede acceder a todas las salas, invitar a miembros y gestionar el acceso y las sesiones de los miembros.",
  "settings.role.owner": "propietario de la oficina",
  "settings.role.member": "miembro",
  "settings.role.ownerHint":
    "Propietario - puede invitar miembros, revocar sesiones y fijar el acceso a salas de cada miembro",
  "settings.role.memberHint":
    "Miembro - puede actuar en las salas que el propietario de la oficina le permitió; no puede invitar ni revocar",

  "settings.profile.accessHint":
    "Acceso: salas que este miembro puede ver y en las que puede actuar (lo gestiona el propietario de la oficina).",
  "settings.profile.roomColumn": "Sala",
  "settings.profile.accessColumn": "Acceso",
  "settings.profile.accessTo": "Acceso a {room}",
  "settings.profile.promptConflict":
    "Las instrucciones cambiaron en otro lugar. Tu borrador se conserva. Revisa el texto actual antes de volver a guardar.",
  "settings.profile.currentPrompt": "Instrucciones actuales",
  "settings.profile.profilePromptHint":
    "(se inyecta en el prompt de sistema de los agentes que posees; los agentes de otros miembros pueden consultarlo si necesitan contexto sobre ti)",
  "settings.profile.profilePromptTitle": "{user} · Instrucciones",
  "settings.profile.profilePromptExpandedHint":
    "Se inyecta en el prompt de sistema de los agentes que posee este miembro; los agentes de otros miembros pueden consultarlo si necesitan contexto sobre él.",
  "settings.profile.profilePromptPlaceholder":
    "Unas notas para los agentes sobre quién eres, tu rol, cómo te gusta colaborar…",
  "settings.profile.memoryHint":
    "(hechos duraderos sobre este miembro; reescribe el archivo tal como se muestra - una memoria por línea; {size} / {cap})",
  "settings.profile.memoryTitle": "{user} · Memoria",
  "settings.profile.memoryPlaceholder":
    "Alguna memoria relevante para este miembro",
  "settings.profile.avatarHint":
    "(tu fantasma en la escena de la oficina; los demás miembros lo ven junto al agente que estás viendo)",
  "settings.profile.deleteHint": "Eliminar este miembro",
  "settings.profile.deleteFailed": "No se pudo eliminar",
  "settings.profile.deleteOwn": "Eliminar cuenta",
  "settings.profile.deleteOwnNote":
    "Esto cierra tu sesión y tus agentes pasan al propietario de la oficina más antiguo. Un propietario puede restaurar tu cuenta durante 30 días; después se elimina para siempre. Tus valores secretos, tus claves de API y tus inicios de sesión de Claude, Codex y OpenCode se borran ahora; esto no revoca nada en el proveedor.",
  "settings.profile.deleteOwnBlocked":
    "Un propietario no puede eliminar su propia cuenta. Otro propietario sí puede.",
  "settings.profile.deleteNote":
    "Se queda en Miembros eliminados 30 días. Sus valores secretos, sus claves de API y sus inicios de sesión de Claude, Codex y OpenCode se borran ahora; esto no revoca nada en el proveedor.",
  "settings.profile.roomListFailed":
    "No se pudo confirmar tu lista de salas; Mostradas no se guardó.",

  "settings.office.title": "Ajustes de la oficina",
  "settings.office.viewOnly":
    "Solo lectura. Solo los propietarios de la oficina pueden editar los ajustes de toda la oficina.",
  "settings.office.processIsolation": "Aislar los procesos de los agentes",
  "settings.office.processIsolationHint":
    "Cada agente ve solo sus propios procesos, y los agentes de OpenCode de un miembro comparten los suyos. sudo y los sandboxes anidados no funcionan para los agentes. Se aplica a las sesiones de agentes que empiecen después del cambio.",
  "settings.office.processIsolationNeedsLinux":
    "No disponible: requiere Linux.",
  "settings.office.processIsolationNoBwrap":
    "No disponible: instala bubblewrap y luego reinicia Isomux.",
  "settings.office.processIsolationDenied":
    "No disponible: esta máquina no deja que bubblewrap cree un espacio de nombres de procesos.",
  "settings.office.processIsolationAppArmor":
    "No disponible: AppArmor bloquearía el acceso a la red de navegadores como Chrome.",
  "settings.office.claudeIsomuxLabel":
    "Identificar los agentes de Claude como Isomux",
  "settings.office.claudeIsomuxLabelHint":
    "Cambia solo los metadatos que los agentes de Claude envían a Anthropic: indican que se ejecutan en Isomux, no en el Agent SDK. Nada cambia en Isomux. En las pruebas de Isomux, el tráfico del SDK consumió el límite de 5 horas aproximadamente el doble de rápido. Anthropic no ha dicho si esto está permitido, y el riesgo recae en la cuenta de Claude de cada miembro. Se aplica a los agentes de Claude de todos los miembros, en las sesiones que empiecen después del cambio.",
  "settings.office.limitResume": "Reanudar tras el límite de uso",
  "settings.office.limitResumeHint":
    "Cuando un límite de uso detiene a un agente, continúa cuando el límite se restablece.",
  "settings.office.enterprise.label":
    "Esta oficina forma parte de un contrato Enterprise",
  "settings.office.enterprise.hint":
    "Hay que marcarlo cuando se usa Isomux comercialmente en una empresa de más de 10 personas. <link>Ver detalles</link>.",
  "settings.office.enterprise.locked":
    "Los agentes no reciben mensajes hasta que pegues el secreto Enterprise.",
  "enterprise.locked":
    "Esta oficina está marcada como oficina Enterprise, pero no está vinculada a ningún contrato válido. Contacta con el departamento de informática de tu empresa. Si eres de informática, escribe a {email}.",
  "settings.office.enterprise.secret": "Secreto Enterprise",
  "settings.office.enterprise.secretHint":
    "Cópialo de la cuenta Enterprise de tu empresa en cloud.isomux.com.",
  "settings.office.enterprise.newSecret": "Secreto nuevo",
  "settings.office.enterprise.connect": "Conectar",
  "settings.office.enterprise.connecting": "Conectando…",
  "settings.office.enterprise.replace": "Reemplazar",
  "settings.office.enterprise.connected": "Contrato conectado",
  "settings.office.enterprise.kind": "Tipo",
  "settings.office.enterprise.kindStandard": "Estándar",
  "settings.office.enterprise.kindNegotiated": "Negociado",
  "settings.office.enterprise.account": "Cuenta",
  "settings.office.enterprise.seats": "Plazas",
  "settings.office.enterprise.checking": "Comprobando…",
  "settings.office.enterprise.seatsUsed.one":
    "{inUse}/{seats} en {count} oficina",
  "settings.office.enterprise.seatsUsed.other":
    "{inUse}/{seats} en {count} oficinas",
  "settings.office.enterprise.help": "Ayuda Enterprise: {email}",
  "settings.office.enterprise.problemBadSecret":
    "Isomux ya no acepta este secreto. Pega el actual desde la cuenta Enterprise.",
  "settings.office.enterprise.problemNotSigned":
    "La cuenta Enterprise no tiene ningún acuerdo firmado. No se pueden añadir miembros nuevos hasta que se firme.",
  "settings.office.enterprise.problemUnreachable":
    "No se pudo contactar con Isomux en la última comprobación. Aún se pueden añadir miembros.",
  "settings.office.enterprise.errorRejected":
    "Isomux no aceptó este secreto. Cópialo de nuevo desde la cuenta Enterprise.",
  "settings.office.enterprise.errorNotSigned":
    "La cuenta Enterprise aún no tiene ningún acuerdo firmado.",
  "settings.office.enterprise.errorUnreachable":
    "No se pudo contactar con Isomux para comprobar el secreto. Inténtalo de nuevo.",
  "settings.office.enterprise.errorInvalid":
    "Esto no es un secreto Enterprise. Cópialo de nuevo desde la cuenta Enterprise.",
  "settings.office.enterprise.errorRateLimited":
    "Demasiados intentos. Inténtalo de nuevo en un minuto.",
  "settings.office.enterprise.loadFailed":
    "No se pudo leer la configuración del contrato Enterprise.",
  "settings.office.enterprise.retry": "Reintentar",
  "settings.office.nameHint":
    "(opcional, se muestra en la pestaña del navegador)",
  "settings.office.namePlaceholder": "Oficina de Nil",
  "settings.office.rulesHint": "(se añade al prompt de sistema de cada agente)",
  "settings.office.rulesTitle": "Instrucciones de la oficina",
  "settings.office.rulesExpandedHint":
    "Se añade al prompt de sistema de cada agente. Los cambios se aplican cuando un agente se reinicia o empieza una nueva conversación.",
  "settings.office.rulesPlaceholder":
    "p. ej. Escribe siempre tests. Usa TypeScript. Sé conciso.",
  "settings.office.memoryHint":
    "(hechos duraderos de toda la oficina; líneas en bruto; {size} / {cap})",
  "settings.office.memoryTitle": "Memoria de la oficina",
  "settings.office.memoryPlaceholder":
    "Alguna memoria relevante para toda la oficina",
  "settings.office.reloadFailed":
    "Guardado, pero esta página no pudo recargar la oficina. Elige otra fila y vuelve para seguir editando.",
  "settings.office.conflict":
    "Los ajustes de la oficina cambiaron en otro sitio desde que se cargó esta página. Elige otra fila y vuelve para cargar la última versión.",
  "settings.office.memberUsageCap": "Marcar el ritmo de uso de los miembros",
  "settings.office.memberUsageCapHint":
    "Los turnos de los miembros con la sesión de toda la oficina se detienen en un límite que sube cada día de la semana, hasta la parte de los miembros.",
  "settings.office.providerFallback":
    "Usar la sesión de toda la oficina como respaldo",
  "settings.office.providerFallbackHint":
    "Cuando la sesión propia de un miembro llega a su límite de uso, o su clave de OpenCode no tiene plan o saldo, sus agentes y programaciones siguen con la sesión de toda la oficina hasta que la suya vuelve a funcionar.",
  "settings.office.memberUsageShare":
    "Parte de los miembros del límite semanal",
  "settings.office.memberUsageShareOption": "{share} %",
  "settings.office.memberUsageWeekly":
    "{provider}: {used} % usado; hoy los miembros se detienen en el {line} %.",
  "settings.office.memberUsageNoLimit":
    "{provider}: la sesión de toda la oficina no tiene límite semanal. Los miembros no tienen tope.",
  "settings.office.memberUsageFailed":
    "{provider}: no se pudo leer el uso semanal. Los miembros no tienen tope.",
  "settings.office.memberUsageLoading": "{provider}: leyendo el uso semanal…",
  "accountUsage.title": "Uso",
  "accountUsage.hint":
    "Uso semanal de cada cuenta. {tick} marca qué parte de la semana ha pasado.",
  "accountUsage.refresh": "Actualizar",
  "accountUsage.office": "Oficina",
  "accountUsage.loading": "Leyendo las cuentas…",
  "accountUsage.noLimit": "Sin límite de plan",
  "accountUsage.signedOut": "Sesión cerrada",
  "accountUsage.expired": "Caducada",
  "accountUsage.failed": "No se pudo leer el uso.",
  "accountUsage.weekPassed": "Ha pasado el {percent} % de la semana",
  "accountUsage.pace": "<strong>{used} %</strong> · semana {passed} %",
  "accountUsage.used": "<strong>{used} %</strong>",
  "accountUsage.sectionMembers": "Miembros",
  "accountUsage.sectionYours": "Tuyos",
  "accountUsage.you": "{name} (Tú)",
  "accountUsage.members": "En uso por agentes de {names}",
  "accountUsage.empty": "No hay cuentas.",
  "accountUsage.listFailed": "No se pudieron leer las cuentas.",

  "settings.room.intro":
    "La rejilla de la pared, la tecla s y un doble clic en la pestaña de la sala abren esta página.",
  "settings.room.namePlaceholder": "Nombre de la sala",
  "settings.room.cwdHint": "Los agentes nuevos de esta sala empiezan aquí.",
  "settings.room.promptHint":
    "(opcional, se añade después de las instrucciones de la oficina)",
  "settings.room.promptTitle": "{room} · Instrucciones de la sala",
  "settings.room.promptPlaceholder":
    "p. ej. Estás en la sala de Marketing. Sigue la voz de nuestra marca.",
  "settings.room.promptNote":
    "Los cambios se aplican cuando un agente se reinicia o empieza una nueva conversación. Define las variables de entorno en la página Integraciones.",
  "settings.room.memoryHint":
    "(hechos duraderos de esta sala; líneas en bruto; {size} / {cap})",
  "settings.room.memoryTitle": "{room} · Memoria",
  "settings.room.memoryPlaceholder": "Alguna memoria relevante para esta sala",
  "settings.room.conflict":
    "Los ajustes de la sala cambiaron en otro sitio desde que se cargó esta página. Elige otra fila y vuelve para cargar la última versión.",
  "settings.room.deleteEmpty": "Eliminar la sala vacía",
  "settings.room.yourView": "Tu visibilidad y notificaciones",
  "settings.room.viewLevel.hidden": "Oculta",
  "settings.room.viewLevel.tucked": "Recogida",
  "settings.room.viewLevel.shown": "Mostrada",
  "settings.room.viewLevel.notify": "Sonido",
  "settings.room.viewLevel.push": "Push",
  "settings.room.viewLevelFor": "Tu visibilidad y notificaciones de {room}",
  "settings.room.viewLevelInfo.hidden":
    "No está en la barra de pestañas ni en su menú.",
  "settings.room.viewLevelInfo.tucked":
    "En el menú al final de la barra de pestañas.",
  "settings.room.viewLevelInfo.shown": "En la barra de pestañas.",
  "settings.room.viewLevelInfo.notify":
    "También un sonido cuando un agente de la sala te responde mientras Isomux está en segundo plano.",
  "settings.room.viewLevelInfo.push":
    "También una notificación en tus dispositivos cuando un agente de la sala te responde.",
  "settings.room.pushTurnOn": "Activar en este dispositivo",
  "settings.room.pushOn": "Activado en este dispositivo.",

  "settings.theme.intro":
    "Te sigue a todos tus dispositivos. Cambia al instante.",

  "settings.device.intro":
    'Se guarda en este navegador. Dice a los agentes en qué dispositivo estás (por ejemplo "Móvil" frente a "Portátil") para que adapten sus respuestas.',
  "settings.device.label": "Etiqueta del dispositivo",
  "settings.device.optional": "(opcional)",
  "settings.device.placeholder": "Móvil, Portátil, …",

  "settings.devices.outstandingLinks": "Enlaces de inicio de sesión sin usar",
  "settings.devices.activeSessions": "Mis sesiones activas",
  "settings.devices.newDeviceHint":
    "Escanea el código con tu nuevo dispositivo o abre el enlace en él. El enlace funciona una vez y caduca en 1 hora. Abrir Nuevo dispositivo de nuevo lo sustituye.",
  "settings.devices.browserHint":
    "Copia el enlace y luego ábrelo en tu navegador. El enlace funciona una vez y caduca en 1 hora. Abrir Nuevo dispositivo de nuevo lo sustituye.",
  "settings.devices.qrAlt":
    "Código QR para iniciar sesión en un nuevo dispositivo",
  "settings.devices.retry": "Reintentar",
  "settings.devices.generateWarning":
    "Cualquiera con el enlace puede iniciar sesión como tú hasta que caduque o se use - trátalo como una contraseña de un solo uso y ábrelo solo en tu propio dispositivo.",
  "settings.devices.generating": "Generando…",
  "settings.devices.generateFailed":
    "No se pudo generar el enlace de dispositivo",

  "settings.update.newRelease": "Nueva versión disponible",
  "settings.update.securityLine":
    "Esta actualización corrige un problema de seguridad. Instálala pronto.",
  "settings.update.upToDateTitle": "Actualizado",
  "settings.update.upToDate": "Esta oficina está actualizada.",
  "settings.update.refresh": "Comprobar",
  "settings.update.lastChecked": "Última comprobación: {time}",
  "settings.update.notChecked": "Última comprobación: todavía ninguna",
  "settings.update.checksOff": "Esta oficina no busca versiones nuevas.",
  "settings.update.checkFailed":
    "La comprobación no ha terminado. Inténtalo de nuevo.",
  "settings.update.checkLimit":
    "Se ha alcanzado el límite de comprobaciones de versiones. Vuelve a intentarlo a esta hora: {time}.",
  "settings.update.releaseNotesParen": "(notas de la versión)",
  "settings.update.githubParen": "(GitHub)",
  "settings.update.toUpdate": "Para actualizar:",
  "settings.update.stepPull": "Descarga los últimos cambios",
  "settings.update.stepInstall": "Ejecuta <code>bun install</code>",
  "settings.update.stepRestart":
    "Reinicia Isomux para que la actualización se aplique. Desarrollo: <code>bun run dev</code>. Servicio de usuario: <code>systemctl --user restart isomux</code>. Servicio de sistema: <code>sudo systemctl restart isomux</code>.",
  "settings.update.tip":
    "Consejo: pulsa el botón de copiar para copiar este aviso al portapapeles y luego pide a cualquier agente que se encargue.",
  "settings.update.stepRefresh":
    "Recarga el navegador después de que se reinicie el servidor.",
  "settings.update.runningOn": "Estás en <code>{version}</code>",
  "settings.update.unknownVersion": "una versión desconocida",
  "settings.update.runningOwn.one":
    "Estás en <code>{version}</code> con {count} cambio propio",
  "settings.update.runningOwn.other":
    "Estás en <code>{version}</code> con {count} cambios propios",
  "settings.update.ownVersion.one": "{version} con {count} cambio propio",
  "settings.update.ownVersion.other": "{version} con {count} cambios propios",
  "settings.update.ownReplaced.one":
    "La actualización sustituye {count} cambio tuyo en el código. Se queda en la rama <code>{branch}</code>.",
  "settings.update.ownReplaced.other":
    "La actualización sustituye tus {count} cambios en el código. Se quedan en la rama <code>{branch}</code>.",
  "settings.update.ownOpenFiles.one":
    "{count} archivo modificado no está en un commit, así que la actualización se detendrá. Haz antes un commit.",
  "settings.update.ownOpenFiles.other":
    "{count} archivos modificados no están en un commit, así que la actualización se detendrá. Haz antes un commit.",
  "settings.update.ownFiles": "Tus archivos modificados",
  "settings.update.ownFileOpen": "sin commit",
  "settings.update.ownFilesMore": "y {count} más",
  "settings.update.ownFilesNone": "Ningún archivo modificado.",
  "settings.update.ownFilesFailed":
    "No se pudieron cargar tus archivos modificados.",
  "settings.update.latestRelease":
    "Última versión: <code>{tag}</code>{published}",
  "settings.update.releaseNotes": "notas de la versión",
  "settings.update.restartWarning":
    "Actualizar reinicia el servidor e interrumpe a todos los agentes.",
  "settings.update.busyNone":
    "Ningún agente está a mitad de tarea ahora mismo.",
  "settings.update.busy.one":
    "{count} agente está a mitad de tarea ahora mismo.",
  "settings.update.busy.other":
    "{count} agentes están a mitad de tarea ahora mismo.",
  "settings.update.busyUnavailable":
    "El recuento de agentes ocupados no está disponible ahora mismo.",
  "settings.update.imageRender":
    "Para actualizar, usa el control de despliegue manual del servicio web en Render.",
  "settings.update.imageRelease":
    "Para actualizar, despliega la imagen de la versión {tag}.",
  "settings.update.imageHomebrew":
    "Para actualizar, ejecuta <code>brew upgrade isomux</code> y después <code>brew services restart isomux</code>.",
  "settings.update.updateGuide": "Guía de actualización",
  "settings.update.ownerOnly":
    "Un propietario de la oficina puede aplicarla desde este diálogo.",
  "settings.update.updateNow": "Actualizar ahora",
  "settings.update.updateNowBusy": "Actualizar ahora ({count} ocupados)",
  "settings.update.updating": "Actualizando…",
  "settings.update.gotIt": "Entendido",
  "settings.update.lastUpdate": "Última actualización, {date}",
  "settings.update.restartDue":
    "Hay una actualización del sistema instalada. Esta oficina la usará tras su próximo reinicio.",
  "settings.update.restartNowWarning":
    "Reiniciar interrumpe a todos los agentes.",
  "settings.update.restartNow": "Reiniciar ahora",
  "settings.update.restartNowBusy": "Reiniciar ahora ({count} ocupados)",
  "settings.update.restarting": "Reiniciando…",
  "settings.update.serverRestart.title": "Tu servidor necesita un reinicio",
  "settings.update.serverRestart.text":
    "Ubuntu instaló actualizaciones que solo surten efecto tras reiniciar el servidor. En la cuenta de {host} de esta oficina, abre la página de la oficina y selecciona <strong>Reiniciar mi servidor</strong>. El reinicio interrumpe a todos los agentes y tarda un par de minutos.",
  "settings.update.serverRestart.open": "Abrir cloud.isomux.com",

  "update.screen.title": "Actualizando Isomux",
  "update.screen.prepare": "Preparando",
  "update.screen.install": "Instalando",
  "update.screen.restart": "Reiniciando",
  "update.screen.requested": "Esperando al actualizador.",
  "update.screen.hint": "Las actualizaciones suelen tardar unos minutos.",
  "update.screen.slow": "Esta actualización está tardando más de lo habitual.",
  "update.screen.noRestart": "No hace falta reiniciar el servidor.",
  "update.screen.restartHosted":
    "Si no termina, un propietario puede abrir la página de la oficina en {host} y seleccionar <strong>Reiniciar mi servidor</strong>.",
  "update.screen.restartHostedBy":
    "Esta actualización empezó a las {start}. Si a las {end} no ha terminado, un propietario puede abrir la página de la oficina en {host} y seleccionar <strong>Reiniciar mi servidor</strong>.",
  "update.screen.restartSelfHosted":
    "Si no termina, un propietario puede reiniciar el servidor en el que funciona la oficina.",
  "update.screen.restartSelfHostedBy":
    "Esta actualización empezó a las {start}. Si a las {end} no ha terminado, un propietario puede reiniciar el servidor en el que funciona la oficina.",
  "update.screen.done": "Esta oficina ahora ejecuta {version}.",
  "update.screen.failed":
    "La actualización no terminó. Esta oficina ejecuta {version}.",
  "update.screen.nextSteps":
    "Para obtener ayuda, copia los detalles y <issue>abre una incidencia en GitHub</issue> o <discord>pregunta en el Discord de Isomux</discord>.",
  "update.screen.reload": "Recargar",
  "update.screen.hide": "Ocultar",
  "update.outcome.title": "Notas de la actualización",

  "lazyPanel.loadFailed": "No se pudo cargar.",
  "lazyPanel.reload": "Recargar",

  "settings.usage.intro":
    "Los límites del plan de suscripción no se muestran aquí. Esta página informa del uso de tokens y del coste estimado que registra Isomux.",
  "settings.usage.scoped":
    "Limitado a las salas a las que tienes acceso. El uso de las programaciones no se incluye.",
  "settings.usage.loadFailed": "No se pudo cargar el uso.",
  "settings.usage.agents": "Uso por agente",
  "settings.usage.rooms": "Uso por sala",
  "settings.usage.roomsNote":
    "Los agentes eliminados cuentan en la última sala en la que estuvieron.",
  "settings.usage.roomColumn": "Sala",
  "settings.usage.deleted": "eliminada",
  "settings.usage.schedules": "Uso por programación",
  "settings.usage.total": "Total",
  "settings.usage.officeTotal": "Total de la oficina",
  "settings.usage.inSession": "Entrada (ses.)",
  "settings.usage.outSession": "Salida (ses.)",
  "settings.usage.costSession": "$ (ses.)",
  "settings.usage.inLifetime": "Entrada (total)",
  "settings.usage.outLifetime": "Salida (total)",
  "settings.usage.costLifetime": "$ (total)",
  "settings.usage.cacheHit": "{count} ({hit} % de aciertos)",
  "settings.usage.officeCalls": "Llamadas a la oficina",
  "settings.usage.officeCallsNote":
    "Toda la vida. Llamadas que cada agente hizo a esta oficina, y una estimación de la parte de sus tokens que usaron. Mensajes: llamadas que envían mensajes a otros agentes.",
  "settings.usage.calls": "Llamadas",
  "settings.usage.messages": "Mensajes",
  "settings.usage.officeIn": "Oficina entrada",
  "settings.usage.officeOut": "Oficina salida",
  "settings.usage.messagesIn": "Mensajes entrada",
  "settings.usage.messagesOut": "Mensajes salida",
  "settings.usage.startedBy": "Quién empezó los turnos",
  "settings.usage.startedByNote":
    "Parte de los tokens de cada agente en toda su vida. Externo: una app, un webhook o una app de mensajería. Oficina: una reanudación tras un límite de uso o un reinicio, un traspaso, un aviso.",
  "settings.usage.starter.member": "Miembro",
  "settings.usage.starter.agent": "Agente",
  "settings.usage.starter.schedule": "Programación",
  "settings.usage.starter.outside": "Externo",
  "settings.usage.starter.office": "Oficina",
  "settings.usage.percent": "{value} %",

  "settings.storage.category.transcripts": "Transcripciones de conversaciones",
  "settings.storage.category.tokenLogs": "Conversaciones de tokens de API",
  "settings.storage.category.terminalRecordings": "Grabaciones de terminales",
  "settings.storage.category.attachments": "Adjuntos del chat",
  "settings.storage.category.sessionMetadata": "Metadatos de sesión",
  "settings.storage.category.codexHome": "Directorio de Codex",
  "settings.storage.category.providerHomes":
    "Directorios personales de proveedores",
  "settings.storage.category.cronjobs": "Historial de programaciones",
  "settings.storage.category.webhooks": "Webhooks",
  "settings.storage.category.otherState": "Todo lo demás",
  "settings.storage.category.backups": "Copias de seguridad",
  "settings.storage.category.updateSnapshots": "Instantáneas de actualización",
  "settings.storage.skip.tooRecent":
    "más recientes que el límite de antigüedad",
  "settings.storage.skip.keepNewest":
    "entre las más recientes que se conservan para su agente",
  "settings.storage.skip.activeSession":
    "pertenecen a una conversación que sigue activa",
  "settings.storage.skip.forkAncestor":
    "otra conversación se bifurcó a partir de ellas",
  "settings.storage.skip.referenced":
    "aún se muestran en una conversación que puedes leer",
  "settings.storage.skip.liveRecording":
    "pertenecen a un terminal que sigue abierto",
  "settings.storage.skip.queueStateUnknown":
    "esperan en una cola de mensajes que no se pudo leer",
  "settings.storage.measureFailed": "No se pudo medir el almacenamiento.",
  "settings.storage.previewFailed": "La solicitud de limpieza falló.",
  "settings.storage.deleteFailed": "La solicitud de borrado falló.",
  "settings.storage.deleteDidNotRun":
    "El borrado no se ejecutó. No se eliminó nada.",
  "settings.storage.leaveConfirm":
    "Aún hay una limpieza en marcha. Si sales ahora pierdes el único informe de lo que borró. ¿Salir de todos modos?",
  "settings.storage.leave": "Salir",
  "settings.storage.deleteSection": "Borrar archivos antiguos",
  "settings.storage.deleteWarningLead":
    "Esto borra archivos de esta máquina de forma permanente.",
  "settings.storage.deleteWarningBody": "No hay deshacer ni papelera.",
  "settings.storage.whatToDelete": "Qué borrar",
  "settings.storage.olderThan": "Más antiguos que",
  "settings.storage.daysHint":
    "días. Todo lo tocado más recientemente se conserva.",
  "settings.storage.keepPerAgent": "Conservar siempre, por agente",
  "settings.storage.keepHint":
    "conversaciones más recientes de cada agente vivo, por antiguas que sean. 0 no conserva ninguna por ese criterio.",
  "settings.storage.preview": "Previsualizar lo que se borraría",
  "settings.storage.measuring": "Midiendo…",
  "settings.storage.onDisk": "Qué hay en disco",
  "settings.storage.totalSplit":
    "<strong>{total} en total</strong> - {state} de estado de la oficina, más {outside} fuera de él.",
  "settings.storage.totalAllState":
    "<strong>{total} en total</strong>, todo estado de la oficina.",
  "settings.storage.measured": "Medido {when}.",
  "settings.storage.totalOfficeState": "Total del estado de la oficina",
  "settings.storage.outsideOfficeState": "Fuera del estado de la oficina",
  "settings.storage.none": "ninguno",
  "settings.storage.outsideNote":
    "Las copias de seguridad y las instantáneas de actualización están fuera del directorio de estado de la oficina, así que se listan después de su subtotal. “ninguno” significa que esa ubicación no está configurada en esta máquina.",
  "settings.storage.backupUnavailable":
    "Estado de las copias de seguridad no disponible.",
  "settings.storage.noBackupYet":
    "Aún no se ha hecho ninguna copia de seguridad.",
  "settings.storage.lastBackupOk":
    "Última copia de seguridad {when}, correcta.",
  "settings.storage.lastBackupPartial":
    "Última copia de seguridad {when}, parcial: no copió los archivos de agentes de {members}.",
  "settings.storage.lastBackupPartialOpenCode":
    "Última copia de seguridad {when}, parcial: no copió las conversaciones de OpenCode de algunos agentes.",
  "settings.storage.lastBackupAlsoOpenCode":
    "Tampoco copió las conversaciones de OpenCode de algunos agentes.",
  "settings.storage.lastBackupTriesAgain":
    "La próxima copia lo intentará de nuevo.",
  "settings.storage.lastBackupFailed":
    "Última copia de seguridad {when} FALLIDA.",
  "settings.storage.lastBackupFailedWith":
    "Última copia de seguridad {when} FALLIDA: {error}",
  "settings.storage.oldBackupsStay":
    "Las copias anteriores se quedan en <code>{dir}</code>.",
  "settings.storage.backupInterval": "Copia cada",
  "settings.storage.backupHours": "horas",
  "settings.storage.backupCopies": "Copias que se guardan",
  "settings.storage.backupFolder": "Carpeta",
  "settings.storage.backupFolderHint":
    "Déjala vacía para usar la carpeta predeterminada.",
  "settings.storage.backupFolderFromEnv": "ISOMUX_BACKUP_DIR fija la carpeta.",
  "settings.storage.backupSaveFailed":
    "No se pudo guardar la configuración de las copias de seguridad.",
  "settings.storage.days": "días",
  "settings.storage.autoSection": "Limpieza automática",
  "settings.storage.autoHint":
    "Se ejecuta una vez al día sobre las conversaciones de los agentes y sus archivos.",
  "settings.storage.autoCompressAfter": "Comprimir conversaciones después de",
  "settings.storage.autoDeleteAfter":
    "Eliminar conversaciones y archivos sin uso después de",
  "settings.storage.autoDeleteOff": "Desactivado",
  "settings.storage.autoDeleteHint":
    "No se puede deshacer. Conserva las {count} conversaciones más recientes de cada agente.",
  "settings.storage.autoLastRun":
    "Última ejecución {when}: la compresión ahorró {saved}, las eliminaciones liberaron {freed}.",
  "settings.storage.autoRunning": "En ejecución.",
  "settings.storage.autoLastError": "La última ejecución se detuvo: {error}",
  "settings.storage.autoSaveFailed":
    "No se pudo guardar la configuración de la limpieza.",
  "settings.storage.autoUnavailable":
    "No se pudo cargar la configuración de la limpieza.",
  "settings.storage.compressSection": "Comprimir conversaciones antiguas",
  "settings.storage.compressHint":
    "Las conversaciones antiguas ocupan menos espacio y se leen igual.",
  "settings.storage.compress": "Comprimir",
  "settings.storage.compressing": "Comprimiendo…",
  "settings.storage.compressNothing": "No hay nada que comprimir.",
  "settings.storage.compressedResult.one":
    "Se comprimió {count} conversación, de {before} a {after}.",
  "settings.storage.compressedResult.other":
    "Se comprimieron {count} conversaciones, de {before} a {after}.",
  "settings.storage.compressRefused.one": "{count} se dejó como estaba.",
  "settings.storage.compressRefused.other": "{count} se dejaron como estaban.",
  "settings.storage.compressFailed": "La solicitud de compresión falló.",
  "settings.storage.planCount":
    "Se borrarían {count} {target}, liberando {size}.",
  "settings.storage.planEmpty":
    "Nada coincide. Ninguna de las {target} es tan antigua como para borrarla.",
  "settings.storage.planPreviewNote":
    "Aún no se ha borrado nada - esto es una previsualización.",
  "settings.storage.skippedRow": "{count} conservadas ({size}): {reason}",
  "settings.storage.sampleRow": "{path} - {size}, {age} d de antigüedad",
  "settings.storage.sampleMore": "…y {count} más.",
  "settings.storage.queueUnreadable":
    "Isomux no pudo leer la cola de mensajes pendientes, así que no puede saber qué adjuntos aún deben entregarse con mensajes pendientes. No se borrará nada hasta que se pueda leer de nuevo.",
  "settings.storage.deleteCount": "Borrar {count} {target} de forma permanente",
  "settings.storage.cannotUndo": "Esto no se puede deshacer.",
  "settings.storage.confirmBody":
    "La previsualización encontró {size} de {target} para borrar de esta máquina. Una copia de seguridad puede contener otra copia, si se hizo después de escribir estos archivos. Isomux vuelve a escanear antes de borrar. Los archivos que ya no coinciden o no pasan una comprobación de seguridad se conservan, así que el recuento final puede diferir de esta previsualización.",
  "settings.storage.confirmPlaceholder": "Escribe DELETE para confirmar",
  "settings.storage.deleting": "Borrando…",
  "settings.storage.deletePermanently": "Borrar de forma permanente",
  "settings.storage.aborted": "Se detuvo antes de borrar nada: {reason}",
  "settings.storage.deletedResult":
    "Se borraron {count} archivos, liberando {size}.",
  "settings.storage.refused":
    "{count} no se pudieron eliminar y se dejaron como estaban.",

  "settings.access.none": "Ninguna.",
  "settings.access.expired": "caducada",
  "settings.access.expiresUnderHour": "0 h",
  "settings.access.localTime": "{time} local",
  "settings.access.inviteUrl": "URL de invitación",
  "settings.access.copyUrl": "Copiar la URL",
  "settings.access.urlCopied": "¡Copiada!",
  "settings.access.clipboardBlocked":
    "Portapapeles bloqueado. La URL de arriba está seleccionada - cópiala a mano.",
  "settings.access.sendUrl":
    "Envía esta URL a la persona invitada. Es de un solo uso: al abrirla en su dispositivo, entra. La URL se muestra una vez - cópiala ahora.",
  "settings.access.signInUrl": "URL de inicio de sesión",
  "settings.access.openUrlSelf": "La URL se muestra una vez - cópiala ahora.",

  "settings.invites.intro":
    "Un enlace de inicio de sesión inicia la sesión de un dispositivo como un miembro existente. Para invitar a un miembro nuevo, créalo primero en <i>Miembros</i>.",
  "settings.invites.linkHint":
    "Envía el enlace en privado. Caduca en 3 días, y un enlace nuevo sustituye al anterior del miembro.",
  "settings.invites.createLink": "Crear enlace de inicio de sesión",
  "settings.invites.creatingLink": "Creando…",
  "settings.invites.createLinkFailed":
    "No se ha podido crear el enlace de inicio de sesión",
  "preAuth.invite.changeLater":
    "Puedes cambiar tu nombre e idioma más adelante en Ajustes.",
  "preAuth.invite.nameTaken": "Ese nombre ya está en uso. Elige otro.",
  "preAuth.invite.errorLanguage": "Elige un idioma.",
  "preAuth.invite.newMember": "Nuevo miembro",
  "settings.invites.selectUser": "Elige a alguien…",
  "settings.invites.outstanding": "Enlaces de inicio de sesión sin usar",
  "settings.invites.columnFor": "Para",
  "settings.invites.columnExpires": "Caduca",
  "settings.invites.expired": "Caducada",
  "settings.invites.extend": "Ampliar",
  "settings.invites.bootstrap": "(inicial)",
  "settings.sidebar.mail": "Correo",
  "settings.mail.title": "Correo",
  "settings.mail.intro":
    "Isomux envía el correo de inicio de sesión con una cuenta de correo que ya tienes. Gmail con una contraseña de aplicación es lo más rápido de configurar.",
  "settings.mail.provider": "Proveedor",
  "settings.mail.providerOther": "Otro",
  "settings.mail.gmailHint":
    "Usa una contraseña de aplicación, no la de Google. Requiere la verificación en dos pasos: {link}",
  "settings.mail.appPasswordHint":
    "Usa una contraseña específica de aplicación, no la de la cuenta.",
  "settings.mail.host": "Servidor SMTP",
  "settings.mail.port": "Puerto",
  "settings.mail.security": "Seguridad",
  "settings.mail.tlsImplicit": "SSL/TLS",
  "settings.mail.tlsStarttls": "STARTTLS",
  "settings.mail.tlsNone": "Ninguna (solo un servidor en esta máquina)",
  "settings.mail.user": "Dirección de correo",
  "settings.mail.userName": "Nombre de usuario",
  "settings.mail.password": "Contraseña",
  "settings.mail.passwordKeep": "Guardada. Déjalo vacío para mantenerla",
  "settings.mail.from": "Dirección del remitente",
  "settings.mail.modeRelay": "Relé de correo de Isomux",
  "settings.mail.modeSmtp": "Tu propia cuenta de correo",
  "settings.mail.relayKey": "Clave del relé",
  "settings.mail.relayHint":
    "Hosted Isomux envía el correo. Copia la clave de la página de tu oficina en el panel de Hosted Isomux: {link}",
  "settings.mail.test": "Enviar correo de prueba",
  "settings.mail.testSent": "Correo de prueba enviado a {email}.",
  "settings.mail.testConfirm":
    "Correo enviado a {email}. Abre su enlace en este navegador para confirmar tu dirección.",
  "settings.mail.turnOff": "Desactivar el correo",
  "settings.mail.stateSmtp": "El correo está activado, desde {from}.",
  "settings.mail.stateRelay":
    "El correo está activado, a través del relé de correo de Isomux.",
  "settings.mail.stateOff": "El correo está desactivado.",
  "settings.mail.lastError": "Último error, {when}: {message}",
  "settings.mail.loadFailed": "No se pudo cargar la configuración del correo.",
  "settings.mail.yourEmailHint":
    "El correo de prueba va a tu correo de inicio de sesión.",
  "settings.mail.openYourEmail": "Abrir Tú → Inicio de sesión",
  "settings.emailSignIn.title": "Inicio de sesión por correo",
  "settings.emailSignIn.hint":
    "Los miembros escriben su correo en la página de inicio de sesión y reciben un código por correo.",
  "settings.emailSignIn.enable": "Habilitar el inicio de sesión por correo",
  "settings.emailSignIn.needsMail":
    "Para activarlo, primero configura el correo (Ajustes → Oficina → Correo).",
  "settings.emailSignIn.needsPublicUrl":
    "Para activarlo, primero activa el acceso externo, con una URL pública (Ajustes → Oficina → Dirección).",
  "settings.emailSignIn.needsOwnEmail":
    "Para activarlo, primero confirma tu correo de inicio de sesión (Ajustes → Tú → Inicio de sesión).",
  "settings.emailSignIn.notLive":
    "Activado, pero no envía correos hasta que se configuren el correo y la URL pública.",
  "settings.emailSignIn.loadFailed":
    "No se pudo cargar el ajuste de inicio de sesión por correo.",
  "settings.members.newEmailHint": "(opcional)",
  "settings.members.newEmailShown": "Se guardará como {email}",
  "settings.members.newEmailInvalid": "Escribe una sola dirección de correo.",
  "settings.companySignIn.title": "Inicio de sesión de empresa",
  "settings.companySignIn.hint":
    "Los miembros inician sesión con su cuenta en el proveedor de tu empresa. La oficina encuentra a un miembro por su correo de inicio de sesión confirmado, o él mismo conecta la cuenta en Ajustes → Tú → Inicio de sesión. Los propietarios deben conectar la suya. <link>Cómo configurarlo</link>",
  "settings.companySignIn.setUpHint":
    "Los miembros inician sesión con Okta, Microsoft Entra u otro proveedor.",
  "settings.companySignIn.setUp": "Configurar",
  "settings.companySignIn.redirectAddress": "Dirección de redirección",
  "settings.companySignIn.redirectHint": "Regístrala en tu proveedor.",
  "settings.companySignIn.redirectNeedsUrl":
    "Primero activa el acceso externo, con una URL pública (Ajustes → Oficina → Dirección).",
  "settings.companySignIn.oktaAddress": "Dirección de Okta",
  "settings.companySignIn.issuerAddress": "Dirección del emisor (issuer)",
  "settings.companySignIn.tenantId": "Id. de directorio (inquilino)",
  "settings.companySignIn.googleDomain": "Dominio de la empresa",
  "settings.companySignIn.clientId": "ID de cliente",
  "settings.companySignIn.clientSecret": "Secreto de cliente",
  "settings.companySignIn.secretKeep": "Guardado. Déjalo vacío para mantenerlo",
  "settings.companySignIn.test": "Probar el inicio de sesión",
  "settings.companySignIn.saveAndTest": "Guardar y probar el inicio de sesión",
  "settings.companySignIn.testHint":
    "Inicias sesión en el proveedor y vuelves aquí. Si el proveedor muestra un error, revisa allí la dirección de redirección.",
  "settings.companySignIn.enable": "Habilitar el inicio de sesión de empresa",
  "settings.companySignIn.needsProvider":
    "Para activarlo, primero introduce los valores del proveedor y pruébalos.",
  "settings.companySignIn.needsTest":
    "Para activarlo, primero prueba el inicio de sesión.",
  "settings.companySignIn.needsGroups":
    "Para activarlo, primero elige y guarda quién puede iniciar sesión.",
  "settings.companySignIn.newWaits":
    "Los valores nuevos no se usan hasta que los pruebes y hagas clic en Usar los valores nuevos.",
  "settings.companySignIn.useNew": "Usar los valores nuevos",
  "settings.companySignIn.dropNew": "Descartar los valores nuevos",
  "settings.companySignIn.newClient":
    "Cuando uses los valores nuevos, todos los que tengan una cuenta de empresa deben volver a iniciar sesión en 24 horas.",
  "settings.companySignIn.newIssuer":
    "Este proveedor es otro. Elimina primero a los miembros que se fueron de la empresa. Cuando uses los valores nuevos, los propietarios deben conectar su nueva cuenta en Ajustes → Tú → Inicio de sesión.",
  "settings.companySignIn.notLive":
    "Activado, pero nadie puede iniciar sesión así hasta que se configuren los valores del proveedor y la URL pública.",
  "settings.companySignIn.loadFailed":
    "No se pudo cargar el ajuste de inicio de sesión de empresa.",
  "settings.companySignIn.damaged.hint":
    "La oficina no puede leer sus archivos de inicio de sesión de empresa y los miembros no pueden iniciar sesión. Restaura {files} desde una copia de seguridad. No hace falta reiniciar la oficina.",
  "settings.companySignIn.damaged.noBackup":
    "¿No tienes copia? Empieza con registros vacíos. Pierdes:",
  "settings.companySignIn.damaged.records":
    "Qué cuenta de empresa tiene cada miembro, también los eliminados, y quién está en pausa. Los miembros que el proveedor rechazó pueden volver a usar la oficina: elimina antes a los que se fueron. El registro de auditoría muestra las pausas.",
  "settings.companySignIn.damaged.settings":
    "Los valores del proveedor, quién puede iniciar sesión y qué reciben los miembros nuevos. El inicio de sesión de empresa queda desactivado hasta que lo configures de nuevo.",
  "settings.companySignIn.damaged.removedReturn":
    "Un miembro eliminado puede volver a ser miembro cuando inicie sesión, si el proveedor todavía lo deja entrar.",
  "settings.companySignIn.damaged.accountsStay":
    "Las cuentas de los miembros se mantienen, y los miembros que el proveedor rechazó siguen en pausa.",
  "settings.companySignIn.damaged.start": "Empezar con registros vacíos",
  "settings.companySignIn.passed": "Prueba superada",
  "settings.companySignIn.testFailed": "La prueba ha fallado",
  "settings.companySignIn.signedInAs": "Has iniciado sesión como {account}.",
  "settings.companySignIn.notVerified":
    "El proveedor no confirma este correo, así que la oficina no puede encontrar a los miembros por correo. Ellos conectan sus cuentas en Ajustes → Tú → Inicio de sesión.",
  "settings.companySignIn.connectedToYou":
    "Esta cuenta está conectada contigo.",
  "settings.companySignIn.connectToMe": "Conectar esta cuenta conmigo",
  "settings.companySignIn.valuesChanged":
    "Los valores han cambiado después de esta prueba.",
  "settings.companySignIn.reason.unreachable":
    "El proveedor no responde. Revisa la dirección.",
  "settings.companySignIn.reason.badIssuer":
    "La dirección o el ID del proveedor no es correcto.",
  "settings.companySignIn.reason.badClient":
    "El ID de cliente o el secreto de cliente es incorrecto, o el secreto ha caducado.",
  "settings.companySignIn.reason.notAssigned":
    "El proveedor ha rechazado tu cuenta. Dale acceso a la aplicación allí.",
  "settings.companySignIn.reason.noRefreshToken":
    "El proveedor no envió un refresh token, que la oficina necesita. En Okta, activa el tipo de concesión Refresh Token de la aplicación.",
  "settings.companySignIn.reason.refreshFailed":
    "El inicio de sesión funcionó, pero el proveedor se negó a renovarlo.",
  "settings.companySignIn.reason.groupsDiffer":
    "El proveedor envió otros grupos cuando la oficina renovó el inicio de sesión. Configúralo para que envíe los grupos en cada token.",
  "settings.companySignIn.reason.tooManyGroups":
    "Tu cuenta está en más grupos de los que envía Microsoft Entra. Configura la aplicación para que envíe solo los grupos asignados a ella.",
  "settings.companySignIn.reason.wrongDomain":
    "Esta cuenta no pertenece al dominio de la empresa.",
  "settings.companySignIn.reason.badToken":
    "La respuesta del proveedor no ha pasado una comprobación de seguridad.",
  "settings.companySignIn.reason.providerError":
    "El proveedor ha respondido con un error.",
  "settings.companySignIn.offAsk":
    "Si lo desactivas, una persona que tu proveedor quite después conserva su acceso. Los miembros que el proveedor rechazó siguen en pausa.",
  "settings.companySignIn.offHold.one":
    "{count} miembro está en pausa solo porque la oficina no pudo comprobarlo. Podrá volver a entrar.",
  "settings.companySignIn.offHold.other":
    "{count} miembros están en pausa solo porque la oficina no pudo comprobarlos. Podrán volver a entrar.",
  "settings.companySignIn.offConfirm": "Desactivar",
  "settings.companySignIn.onHold.one":
    "Al activarlo, {count} miembro queda en pausa hasta que la oficina lo comprueba, en un minuto aproximadamente.",
  "settings.companySignIn.onHold.other":
    "Al activarlo, {count} miembros quedan en pausa hasta que la oficina los comprueba, en un minuto aproximadamente.",
  "settings.companySignIn.onHoldSignIn.one":
    "{count} miembro debe volver a iniciar sesión cuando lo actives.",
  "settings.companySignIn.onHoldSignIn.other":
    "{count} miembros deben volver a iniciar sesión cuando lo actives.",
  "settings.companySignIn.onHoldYou": "Esto te incluye a ti.",
  "settings.companySignIn.failing.members.one":
    "Desde {since}, la oficina no puede comprobar a {count} miembro.",
  "settings.companySignIn.failing.members.other":
    "Desde {since}, la oficina no puede comprobar a {count} miembros.",
  "settings.companySignIn.failing.until.one":
    "Si esto continúa, quedará en pausa el {time}.",
  "settings.companySignIn.failing.until.other":
    "Si esto continúa, el primero quedará en pausa el {time}.",
  "settings.companySignIn.failing.tooManyGroups":
    "Están en más grupos de los que Microsoft Entra envía. Configura la aplicación para que envíe solo los grupos que tiene asignados.",
  "settings.companySignIn.failing.wrongDomain":
    "Su cuenta no está en el dominio de la empresa.",
  "settings.companySignIn.failing.otherAccount":
    "El proveedor respondió con una cuenta distinta de la que conectaron.",
  "settings.companySignIn.failing.noProvider":
    "Falta el secreto de cliente o la URL pública.",
  "settings.companySignIn.failing.earlierClient":
    "Iniciaron sesión por última vez antes de que cambiaras los valores del proveedor. Deben volver a iniciar sesión.",
  "settings.companySignIn.needsAccessFirst":
    "Guarda primero quién puede iniciar sesión: la prueba sale de esta página.",
  "settings.companySignIn.newNeedsGroups":
    "Para usar los valores nuevos, primero elige y guarda quién puede iniciar sesión.",
  "settings.companySignIn.more": "Más",
  "settings.companySignIn.secretEndsOn":
    "El secreto de cliente caduca el (opcional)",
  "settings.companySignIn.secretEndsHint":
    "La oficina avisa a los propietarios 30 días y 7 días antes.",
  "settings.companySignIn.secretEndsSoon":
    "El secreto de cliente caduca el {day}. Crea uno nuevo en tu proveedor e introdúcelo aquí.",
  "settings.companySignIn.secretEndsOver":
    "El secreto de cliente caducó el {day}. Crea uno nuevo en tu proveedor e introdúcelo aquí.",
  "settings.companySignIn.groupsClaim": "Claim de grupos",
  "settings.companySignIn.groupsClaimHint":
    "El nombre con el que el proveedor envía los grupos.",
  "settings.companySignIn.testGroups":
    "Grupos de esta cuenta. Haz clic en uno para dejarlo entrar:",
  "settings.companySignIn.testNoGroups":
    "El proveedor no envió ningún grupo en {claim}.",
  "settings.companySignIn.testTooMany":
    "Esta cuenta está en más grupos de los que envía Microsoft Entra, así que la oficina no los ve. Para usar grupos, configura la aplicación para que envíe solo los grupos asignados a ella.",
  "settings.companySignIn.entry.in":
    "Con los ajustes guardados, esta cuenta puede iniciar sesión.",
  "settings.companySignIn.entry.owner":
    "Con los ajustes guardados, esta cuenta entra como propietario.",
  "settings.companySignIn.entry.member":
    "Con los ajustes guardados, esta cuenta entra como miembro.",
  "settings.companySignIn.entry.no":
    "Con los ajustes guardados, esta cuenta no puede iniciar sesión: no está en ninguno de los grupos.",
  "settings.companySignIn.entry.tooMany":
    "Con los ajustes guardados, esta cuenta no puede iniciar sesión: la oficina no ve sus grupos.",
  "settings.companySignIn.access.title": "Quién puede iniciar sesión",
  "settings.companySignIn.access.everyone":
    "Todos a quienes el proveedor deja entrar",
  "settings.companySignIn.access.groups": "Solo las personas de estos grupos",
  "settings.companySignIn.access.groupNew": "Nombre del grupo",
  "settings.companySignIn.access.groupNewEntra": "ID de objeto del grupo",
  "settings.companySignIn.access.groupAdd": "Añadir",
  "settings.companySignIn.access.groupRemove": "Quitar {group}",
  "settings.companySignIn.access.assignment":
    'En Entra, pon "Asignación requerida" en Sí para esta aplicación. Sin eso, puede iniciar sesión todo tu inquilino, también los invitados.',
  "settings.companySignIn.access.noGoogleGroups":
    "Isomux aún no puede leer los grupos de Google.",
  "settings.companySignIn.access.owners": "Grupo de propietarios (opcional)",
  "settings.companySignIn.access.ownersNote":
    "Quien gestiona este grupo decide quién es propietario de la oficina. Los propietarios con cuenta de empresa que no están en él pasan a ser miembros.",
  "settings.companySignIn.access.ownersToo":
    "Quienes están en él también deben estar en uno de los grupos de arriba.",
  "settings.companySignIn.access.keptOwner":
    "{member} no está en el grupo de propietarios, pero sigue siendo propietario: ningún otro propietario puede entrar. Añade a la persona adecuada al grupo en tu proveedor.",
  "settings.companySignIn.access.auto":
    "Las personas nuevas pasan a ser miembros al iniciar sesión por primera vez",
  "settings.companySignIn.access.autoOff":
    "Las personas nuevas aparecen en esta página hasta que un propietario las deje entrar.",
  "settings.companySignIn.access.enterpriseHint":
    "El uso comercial en una empresa de más de 10 personas requiere un <link>contrato Enterprise</link>.",
  "settings.companySignIn.access.newMembers": "Los miembros nuevos reciben",
  "settings.companySignIn.access.noRooms":
    "Sin salas, un miembro nuevo ve una oficina vacía.",
  "settings.companySignIn.access.officeWide":
    "Lo que reciben los miembros nuevos cambia en cuanto guardas. Los grupos esperan a los valores nuevos.",
  "settings.companySignIn.access.changed":
    "Estos ajustes cambiaron desde que los abriste. Esta página muestra ahora los nuevos.",
  "settings.companySignIn.access.changes.title": "En 15 minutos como máximo:",
  "settings.companySignIn.access.changes.refused.one":
    "{count} miembro pierde el acceso a la oficina.",
  "settings.companySignIn.access.changes.refused.other":
    "{count} miembros pierden el acceso a la oficina.",
  "settings.companySignIn.access.changes.owners.one":
    "{count} propietario pasa a ser miembro.",
  "settings.companySignIn.access.changes.owners.other":
    "{count} propietarios pasan a ser miembros.",
  "settings.companySignIn.access.changes.newOwners.one":
    "{count} miembro pasa a ser propietario.",
  "settings.companySignIn.access.changes.newOwners.other":
    "{count} miembros pasan a ser propietarios.",
  "settings.companySignIn.access.changes.unknown.one":
    "{count} miembro puede perder el acceso o su rol de propietario: la oficina aún no conoce sus grupos.",
  "settings.companySignIn.access.changes.unknown.other":
    "{count} miembros pueden perder el acceso o su rol de propietario: la oficina aún no conoce sus grupos.",
  "settings.companySignIn.access.changes.you.out":
    "Tú también pierdes el acceso.",
  "settings.companySignIn.access.changes.you.member":
    "Tú también pasas a ser miembro.",
  "settings.companySignIn.access.changes.you.unknown":
    "Tú eres uno de ellos. Prueba el inicio de sesión antes de hacer este cambio.",
  "settings.companySignIn.access.changes.confirm": "Continuar",
  "settings.companySignIn.offOnly":
    "«Solo cuentas de empresa» también se desactiva.",
  "settings.companySignIn.only.enable": "Solo cuentas de empresa",
  "settings.companySignIn.only.hint":
    "Los enlaces de inicio de sesión y los códigos por correo dejan de funcionar, excepto para los miembros que inician sesión sin cuenta de empresa.",
  "settings.companySignIn.only.without": "Aún sin cuenta de empresa",
  "settings.companySignIn.only.withoutOff":
    "Para activarlo, cada uno debe conectar una cuenta de empresa, o bien les permites iniciar sesión sin ella.",
  "settings.companySignIn.only.withoutOn":
    "Solo pueden iniciar sesión con una cuenta de empresa, salvo que les permitas hacerlo sin ella.",
  "settings.companySignIn.only.ownerOut":
    "Un propietario debe tener la sesión iniciada para conectar una. Si no la tiene, permítele entrar sin ella.",
  "settings.companySignIn.only.marked": "Inician sesión sin cuenta de empresa",
  "settings.companySignIn.only.advice":
    "Permite que un propietario entre sin cuenta de empresa, para que alguien pueda iniciar sesión cuando tu proveedor no responda.",
  "settings.companySignIn.paused.title": "Miembros en pausa",
  "settings.companySignIn.paused.provider":
    "El proveedor no le permite entrar.",
  "settings.companySignIn.paused.groups":
    "No está en ninguno de los grupos permitidos.",
  "settings.companySignIn.paused.notChecked":
    "La oficina no pudo comprobarlo durante 24 horas.",
  "settings.companySignIn.paused.signInAgain": "Debe volver a iniciar sesión.",
  "settings.companySignIn.paused.since": "En pausa desde {time}.",
  "settings.companySignIn.paused.off": "Desactivado: {things}.",
  "settings.companySignIn.paused.waits": "En espera: {things}.",
  "settings.companySignIn.paused.schedules.one": "{count} programación",
  "settings.companySignIn.paused.schedules.other": "{count} programaciones",
  "settings.companySignIn.paused.webhooks.one": "{count} webhook",
  "settings.companySignIn.paused.webhooks.other": "{count} webhooks",
  "settings.companySignIn.paused.messages.one": "{count} mensaje programado",
  "settings.companySignIn.paused.messages.other":
    "{count} mensajes programados",
  "settings.companySignIn.waiting.title": "Esperan a un propietario",
  "settings.companySignIn.waiting.noName": "Sin nombre",
  "settings.companySignIn.waiting.new":
    "Persona nueva: ningún miembro tiene este nombre o correo.",
  "settings.companySignIn.waiting.sameName": "{member} tiene el mismo nombre.",
  "settings.companySignIn.waiting.sameEmail": "{member} tiene este correo.",
  "settings.companySignIn.waiting.removed":
    "Un propietario eliminó a {member}, que tenía esta cuenta.",
  "settings.companySignIn.waiting.removedLongAgo":
    "Un propietario eliminó al miembro que tenía esta cuenta.",
  "settings.companySignIn.waiting.removedAlike":
    "Un propietario eliminó al miembro que tenía esta cuenta. {member} tiene el mismo nombre o correo.",
  "settings.companySignIn.waiting.tried": "Intentó iniciar sesión: {time}.",
  "settings.companySignIn.waiting.groups": "Grupos: {groups}",
  "settings.companySignIn.waiting.tooManyGroups":
    "Está en demasiados grupos para mostrarlos.",
  "settings.companySignIn.waiting.connect": "Conectar con {member}",
  "settings.companySignIn.waiting.connectNote":
    "Hasta que {member} inicie sesión con esta cuenta, {member} estará en pausa, igual que sus programaciones y tokens de API.",
  "settings.companySignIn.waiting.restore": "Restaurar a {member}",
  "settings.companySignIn.waiting.create": "Crear como miembro nuevo",
  "settings.companySignIn.waiting.name": "Nombre del miembro nuevo",
  "settings.companySignIn.waiting.createConfirm": "Crear",
  "settings.companySignIn.waiting.dismiss": "Descartar",
  "settings.companySignIn.waiting.more":
    "Más personas intentaron iniciar sesión de las que caben en esta lista.",
  "settings.companyAccount.title": "Cuenta de empresa",
  "settings.companyAccount.hint":
    "Inicia sesión en esta oficina con tu cuenta de empresa.",
  "settings.companyAccount.none": "Sin conectar",
  "settings.companyAccount.connect": "Conectar cuenta de empresa",
  "settings.companyAccount.connected": "Conectada: {account}",
  "settings.companyAccount.earlier":
    "Conectada: {account}, de un proveedor anterior",
  "settings.companyAccount.noAddress": "sin nombre ni correo",
  "settings.companyAccount.askOwner": "Un propietario puede desconectarla.",
  "settings.companyAccount.disconnect": "Desconectar",
  "settings.companyAccount.question": "¿Conectar {account} con {member}?",
  "settings.companyAccount.onlyWayIn":
    "Mientras el inicio de sesión de empresa esté activado, solo inicias sesión en esta oficina con esta cuenta. Tus enlaces de inicio de sesión sin usar dejan de funcionar.",
  "settings.companyAccount.losesOwner":
    "Si la conectas, pasas a ser miembro en 15 minutos como máximo: no estás en el grupo de propietarios.",
  "settings.companyAccount.confirm": "Conectar",
  "settings.companyAccount.marked": "Inicia sesión sin cuenta de empresa",
  "settings.companyAccount.markedYou": "Inicias sesión sin cuenta de empresa.",
  "settings.companyAccount.allow": "Permitir sin cuenta de empresa",
  "settings.companyAccount.allowRefused":
    "{name} está en pausa: el proveedor o los grupos no le permiten entrar. Si se lo permites, podrá volver a entrar de inmediato.",
  "settings.companyAccount.allowConnected":
    "{account} se desconecta, y tu proveedor ya no decide si {name} puede entrar. Inicia sesión con enlaces y códigos por correo.",
  "settings.companyAccount.allowConnectedYou":
    "{account} se desconecta, y tu proveedor ya no decide si puedes entrar. Inicias sesión con enlaces y códigos por correo.",
  "settings.companyAccount.stop": "Dejar de permitirlo",
  "settings.companyAccount.stopRefused":
    "{name} estaba en pausa antes. Vuelve a quedar en pausa y se cierra su sesión de inmediato.",
  "settings.companyAccount.stopRefusedYou":
    "Estabas en pausa antes. Vuelves a quedar en pausa y se cierra tu sesión de inmediato.",
  "settings.companyAccount.stopOnly":
    "{name} solo podrá iniciar sesión con una cuenta de empresa. Sus dispositivos mantienen la sesión hasta que los revoques en Mantenimiento → Sesiones.",
  "settings.companyAccount.stopOnlyYou":
    "Solo podrás iniciar sesión con una cuenta de empresa. Conéctala antes de cerrar la sesión.",
  "settings.companyAccount.way.paused":
    "{name} está en pausa y no puede iniciar sesión.",
  "settings.companyAccount.way.owner":
    "{name} aún no puede iniciar sesión: un propietario debe tener la sesión iniciada para conectar una cuenta de empresa. Primero permítele entrar sin ella.",
  "settings.companyAccount.way.email":
    "{name} inicia sesión con la cuenta de empresa que tiene la dirección {email}.",
  "settings.companyAccount.way.noEmail":
    "{name} inicia sesión con su cuenta de empresa. Primero añade su correo de inicio de sesión, para que la oficina le encuentre.",
  "settings.companyAccount.loadFailed":
    "No se pudo cargar la cuenta de empresa.",
  "settings.devices.companyHint":
    "Inicias sesión con tu cuenta de empresa. Abre {address} en tu nuevo dispositivo. Si aún no has conectado la cuenta, hazlo primero en Tú → Inicio de sesión.",
  "settings.invites.companyAccountOnly":
    "{name} solo inicia sesión con su cuenta de empresa.",
  "settings.memberEmail.title": "Correo de inicio de sesión",
  "settings.memberEmail.placeholder": "nombre@example.com",
  "settings.memberEmail.hint":
    "Isomux envía los enlaces de inicio de sesión a esta dirección.",
  "settings.memberEmail.sent": "Confirmación enviada a {email}.",
  "settings.memberEmail.willSend":
    "Al guardar se envía un enlace de confirmación a {email}.",
  "settings.memberEmail.saved": "Guardado",
  "settings.memberEmail.removed": "Eliminado",
  "settings.memberEmail.none": "Sin correo",
  "settings.memberEmail.confirmed": "Confirmado",
  "settings.memberEmail.unconfirmed": "Sin confirmar",
  "settings.memberEmail.sendAgain": "Volver a enviar la confirmación",
  "settings.memberEmail.loadFailed": "No se pudo cargar el correo.",
  "settings.invites.columnKind": "Tipo",
  "settings.linkKind.owner": "Enlace de inicio de sesión",
  "settings.linkKind.self": "Enlace de dispositivo",
  "settings.linkKind.email": "Código por correo",
  "settings.linkKind.confirm": "Confirmación del correo",

  "settings.sessions.intro":
    "Dispositivos que han entrado en esta oficina, de todas las personas. Revocar una sesión saca a ese dispositivo. Un propietario da a quien es nuevo un enlace de inicio de sesión en Oficina → Inicio de sesión; cada miembro añade sus dispositivos con <i>Nuevo dispositivo</i>.",
  "settings.sessions.columnLastSeen": "Visto por última vez",
  "settings.sessions.columnCreated": "Creada",
  "settings.sessions.columnSource": "Entrada con",
  "settings.sessionSource.invite": "Enlace de inicio de sesión",
  "settings.sessionSource.device": "Enlace de dispositivo",
  "settings.sessionSource.email": "Código por correo",
  "settings.sessionSource.admin": "Comando en el servidor",
  "settings.sessionSource.claim": "Configuración de la oficina",
  "settings.sessionSource.company": "Cuenta de empresa",
  "mail.confirm.subject":
    "Confirma tu correo de inicio de sesión para {office}",
  "mail.confirm.body":
    "{office} usará {address} para iniciar la sesión de {member}.\n\nAbre este enlace para confirmarlo e iniciar sesión. Funciona una vez, durante 3 días:\n{link}\n\nSi no esperabas este correo, ignóralo.",
  "mail.notice.subject":
    "Tu correo de inicio de sesión para {office} ha cambiado",
  "mail.notice.body":
    "{office} ya no usa esta dirección para iniciar la sesión de {member}.\n\nSi no lo esperabas, avisa a un propietario de {office}.",
  "mail.test.subject": "Correo de prueba de {office}",
  "mail.test.body": "{office} puede enviar correos.",
  "mail.signIn.subject": "{code} es tu código para {office}",
  "mail.signIn.body":
    "{code}\n\nEscribe este código donde lo pediste para iniciar sesión en {office} como {member}. No se lo des a nadie.\n\nEl código funciona una vez, durante 15 minutos. Si no lo pediste, ignora este correo.",
  "mail.invite.subject": "Inicia sesión en {office}",
  "mail.invite.body":
    "Te añadieron a {office} como {member}. Para iniciar sesión, abre {link} y escribe {address}. Después escribe el código que te enviaremos a esa dirección.\n\nSi no esperabas este correo, ignóralo.",
  "settings.sessions.currentSession": "Sesión actual",
  "settings.sessions.currentSessionHint":
    "Usa Cerrar sesión al final de la barra lateral para terminar tu sesión actual.",
  "settings.sessions.expiryInactivity": "Caduca por inactividad",
  "settings.sessions.expiryLatest": "Caduca como muy tarde",

  "settings.externalAccess.managed":
    "Hosted Isomux gestiona la dirección de esta oficina; no se puede cambiar.",
  "settings.externalAccess.intro":
    "Controla si se puede llegar a esta oficina desde fuera de esta máquina.",
  "settings.externalAccess.title": "Acceso externo",
  "settings.externalAccess.loopback":
    "Ahora mismo solo por loopback. Se llega a la oficina desde esta máquina, o desde otras a través de un túnel SSH.",
  "settings.externalAccess.external":
    "Ahora mismo acepta conexiones externas. Se llega a la oficina desde cualquier sitio donde resuelva la URL pública.",
  "settings.externalAccess.enable": "Activar el acceso externo",
  "settings.externalAccess.publicUrl": "URL pública",
  "settings.externalAccess.urlHint":
    "Patrón: {pattern} (la dirección que abrirás desde el portátil o el móvil). Guardar no cambia por sí solo la interfaz donde escucha el servidor - reinicia Isomux para aplicarlo.",
  "settings.externalAccess.updateFailed":
    "No se han podido actualizar los ajustes",
  "settings.externalAccess.restartNote":
    "Guardado. Reinicia Isomux para que la nueva interfaz de escucha tenga efecto. Servicio de usuario: <code>systemctl --user restart isomux</code>. Servicio del sistema: <code>sudo systemctl restart isomux</code>.",
  "settings.externalAccess.signInAfterRestart":
    "Después del reinicio, abre esta URL en el dispositivo que quieras usar desde la dirección pública. (Caduca 1 hora después de emitirla.)",

  "settings.apiTokens.intro":
    "Maneja tu oficina desde scripts y automatizaciones, y lee lo que responden tus agentes. Por defecto, un token tiene tus mismas capacidades, salvo cambiar quién puede entrar en la oficina. Mira la <link>guía de la API para desarrollo</link> para todo lo que puede hacer un token.",
  "settings.apiTokens.howToUse": "Cómo se usa",
  "settings.apiTokens.namePlaceholder": "Script del portátil",
  "settings.apiTokens.expiresAfter": "Caduca al cabo de",
  "settings.apiTokens.unlimited": "Sin límite",
  "settings.apiTokens.creating": "Creando…",
  "settings.apiTokens.create": "Crear el token",
  "settings.apiTokens.newToken": "Nuevo token",
  "settings.apiTokens.copyNow": "Copia este token ahora",
  "settings.apiTokens.shownOnce": "No se volverá a mostrar.",
  "settings.apiTokens.clipboardBlocked":
    "Portapapeles bloqueado. El token de arriba está seleccionado: cópialo a mano.",
  "settings.apiTokens.empty": "No hay tokens de API.",
  "settings.apiTokens.idLine": "ID: {id}",
  "settings.apiTokens.neverExpires": "no caduca nunca",
  "settings.apiTokens.expiresOn": "caduca el {date}",
  "settings.apiTokens.expired": "Caducado",
  "settings.apiTokens.expiredOn": "caducó el {date}",
  "settings.apiTokens.lastRequest": "Última petición autenticada: {when}",
  "settings.apiTokens.about": "sobre el {date}",
  "settings.apiTokens.never": "nunca",
  "settings.apiTokens.loadFailed": "No se han podido cargar los tokens de API",
  "settings.apiTokens.createFailed": "No se ha podido crear el token de API",
  "settings.apiTokens.revokeFailed": "No se ha podido revocar el token de API",
  "settings.apiTokens.access": "Paquete de permisos",
  "settings.apiTokens.access.full": "Acceso completo",
  "settings.apiTokens.access.readOnly": "Solo lectura",
  "settings.apiTokens.access.talkToAgents": "Hablar con agentes",
  "settings.apiTokens.access.repliesOnly": "Solo respuestas",
  "settings.apiTokens.repliesOnlyHint":
    "Solo envía a los agentes que le escribieron primero",
  "settings.apiTokens.sendReach.chat":
    "Solo envía a agentes con acceso Chat y a los agentes que le escribieron primero",
  "settings.apiTokens.sendReach.office":
    "Solo envía a agentes con acceso Chat u Oficina y a los agentes que le escribieron primero",
  "settings.apiTokens.sendReach.officeInRooms":
    "Solo envía a agentes con acceso Chat, a agentes con acceso Oficina cuyo responsable no puede acceder a ninguna sala fuera de las de este token y a los agentes que le escribieron primero",
  "settings.apiTokens.access.custom": "Personalizado",
  "settings.memberPack.workWithAgents": "Trabajar con agentes",
  "settings.memberPack.hint":
    "Un paquete solo es un límite firme para un miembro que nunca tuvo un agente en Estándar o Privilegiado.",
  "settings.memberAccess.title": "Acceso",
  "settings.memberAccess.owner": "Propietario",
  "settings.memberAccess.legendLine": "<strong>{level}.</strong> {text}",
  "settings.memberAccess.legend.readOnly":
    "Lee todas las áreas excepto los archivos y el entorno.",
  "settings.memberAccess.legend.workWithAgents":
    "Además habla con agentes, los gestiona y escribe tareas.",
  "settings.memberAccess.legend.full":
    "Todas las áreas, sin límite para sus agentes. Los agentes en Estándar ejecutan comandos de shell en el servidor.",
  "settings.memberAccess.legend.owner":
    "Acceso completo en todas las salas, además de gestionar miembros, enlaces de inicio de sesión, sesiones y ajustes de la oficina.",
  "settings.memberAccess.legend.custom":
    "Áreas y nivel de agente elegidos uno a uno.",
  "settings.memberAccess.legend.customFrom":
    "Empezó desde {level}. Elige un nivel para volver a él.",
  "settings.memberAccess.byGroup":
    "El grupo de propietarios del inicio de sesión de empresa decide quién es propietario. Cambia el grupo en tu proveedor.",
  "settings.memberAccess.demote":
    "Al guardar pasa a ser miembro, no propietario de la oficina.",
  "settings.memberAccess.ceiling": "Sus agentes: hasta {level}",
  "settings.memberAccess.ceilingAny": "Sus agentes: cualquier nivel",
  "settings.memberAccess.ceilingName": "Nivel más alto de sus agentes",
  "settings.memberAccess.ceilingHint":
    "El nivel de cada agente se elige en sus ajustes, hasta este límite.",
  "settings.memberAccess.areas": "Qué puede hacer este miembro",
  "settings.apiTokens.level.none": "Ninguno",
  "settings.apiTokens.level.read": "Lectura",
  "settings.apiTokens.level.write": "Lectura y escritura",
  "settings.apiTokens.equalsFullAccess": "equivale a acceso completo",
  "settings.apiTokens.accessLine": "Paquete de permisos: {access}",
  "settings.apiTokens.customAccess": "Personalizado ({areas})",
  "settings.apiTokens.areaLevel": "{area}: {level}",
  "settings.apiTokens.noAreas": "ninguna área",
  "settings.apiTokens.allAreas": "todas las áreas",
  "settings.apiTokens.repliesOnlyItem": "solo respuestas",
  "settings.apiTokens.rooms": "Salas",
  "settings.apiTokens.rooms.all": "Todas las salas",
  "settings.apiTokens.rooms.some": "Algunas salas",
  "settings.apiTokens.roomsLine": "Salas: {rooms}",
  "settings.apiTokens.noRooms": "Ninguna",
  "settings.apiTokens.allRooms": "Todas",
  "settings.apiTokens.otherRooms.one": "{count} sala más",
  "settings.apiTokens.otherRooms.other": "{count} salas más",
  "settings.apiTokens.area.office": "Ajustes de la oficina y miembros",
  "settings.apiTokens.area.rooms": "Salas y plantas",
  "settings.apiTokens.area.agents": "Agentes y mensajes",
  "settings.apiTokens.area.agentManagement": "Gestión de agentes",
  "settings.apiTokens.area.logs": "Chats, registros, terminales y adjuntos",
  "settings.apiTokens.area.files": "Archivos y editor",
  "settings.apiTokens.area.tasks": "Tareas",
  "settings.apiTokens.area.asks": "Peticiones",
  "settings.apiTokens.area.membersChat": "Chats de sala",
  "settings.apiTokens.area.directMessages": "Chats 1:1",
  "settings.apiTokens.area.memory": "Memoria",
  "settings.apiTokens.area.skills": "Habilidades",
  "settings.apiTokens.area.schedules": "Programaciones",
  "settings.apiTokens.area.apps": "Apps",
  "settings.apiTokens.area.webhooks": "Webhooks",
  "settings.apiTokens.area.pager": "Avisos y notificaciones",
  "settings.apiTokens.area.environment": "Entorno y secretos",
  "settings.apiTokens.area.voice": "Voz",

  "settings.connections.refresh": "Actualizar",
  "settings.connections.refreshing": "Actualizando…",
  "settings.connections.checkFailed":
    "No se han podido comprobar las cuentas de proveedor.",
  "settings.secrets.loadFailed": "No se pudieron cargar los secretos.",
  "settings.secrets.saveFailed": "No se pudo guardar el secreto.",
  "settings.secrets.formAuthorization": "Cabecera Authorization",
  "settings.secrets.formHeaderNamed": "Cabecera {header}",
  "settings.secrets.formQueryNamed": "Parámetro {param} de la dirección web",
  "settings.secrets.error.exchange":
    "Revisa los campos del intercambio de token.",
  "settings.secrets.error.exchangeHost":
    "Añade el host de la dirección del token a las direcciones.",
  "settings.connections.list.mcpSecretExchange":
    "Excluido: su secreto usa un intercambio de token",
  "integrations.secrets.exchange": "Intercambio de token",
  "integrations.secrets.exchangeHint":
    "Para servicios que cambian un id y un secreto de aplicación por un token de corta duración, como Feishu.",
  "integrations.secrets.exchangeUrl": "Dirección del token",
  "integrations.secrets.exchangeId": "Id de la aplicación o del cliente",
  "integrations.secrets.exchangeSecret":
    "Secreto de la aplicación o del cliente",
  "integrations.secrets.exchangeBody": "Cómo se envían el id y el secreto",
  "integrations.secrets.exchangeBasic": "OAuth, en la cabecera Authorization",
  "integrations.secrets.exchangeForm": "OAuth, en el cuerpo del formulario",
  "integrations.secrets.exchangeJson": "Como JSON",
  "integrations.secrets.exchangeIdField": "Campo del id",
  "integrations.secrets.exchangeSecretField": "Campo del secreto",
  "integrations.secrets.exchangeParams":
    "Campos adicionales, un nombre=valor por línea",
  "integrations.secrets.exchangeReply":
    "Campos del token y de la duración en la respuesta",
  "integrations.secrets.exchangeTokenField": "Campo del token",
  "integrations.secrets.exchangeExpiryField":
    "Campo de la duración, en segundos",
  "integrations.secrets.queryParam": "En un parámetro de la dirección web",
  "integrations.secrets.queryParamName": "Nombre del parámetro",
  "integrations.secrets.queryParamPlaceholder":
    "Nombre del parámetro, como access_token",
  "integrations.secrets.viaExchange": "intercambio de token vía {host}",
  "cards.secretRequest.exchange": "Isomux lo cambia por un token en {host}.",
  "settings.secrets.rotate": "Reemplazar el valor",
  "settings.secrets.saveValue": "Guardar el valor",
  "settings.secrets.reissue": "Nuevo sustituto",
  "settings.secrets.reissueConfirm":
    "El sustituto actual de {name} deja de funcionar ahora. Los agentes reciben el nuevo en su próximo inicio.",
  "settings.secrets.preset": "Servicio",
  "settings.secrets.presetCustom": "Otro",
  "settings.secrets.name": "Nombre",
  "settings.secrets.value": "Valor",
  "settings.secrets.valuePlaceholder": "Pega el valor",
  "settings.secrets.hosts": "Hosts que pueden recibirlo, uno por línea",
  "settings.connections.note": "Nota para los agentes",
  "settings.connections.notePlaceholder": "Para qué deben usarlo los agentes",
  "settings.connections.error.note":
    "La nota debe tener como máximo 1000 caracteres de texto sin formato.",
  "settings.secrets.vouch":
    "Indica solo hosts de confianza: al guardar, garantizas que nunca devuelven la credencial.",
  "settings.secrets.headerName": "Nombre de la cabecera",
  "settings.secrets.error.name":
    "Usa letras, dígitos y guiones bajos en el nombre, y no empieces con un dígito.",
  "settings.secrets.error.reservedName":
    "La oficina define este nombre por sí misma. Elige otro nombre.",
  "settings.secrets.error.value":
    "El valor debe tener entre 8 caracteres y 16 KiB de ASCII imprimible, sin espacios al principio ni al final.",
  "settings.secrets.error.hosts":
    "Indica de 1 a 20 nombres de host como api.github.com, sin https://, puerto ni ruta.",
  "settings.secrets.error.header":
    "Escribe un nombre de cabecera como x-api-key.",
  "settings.secrets.error.neverListed":
    "{host} nunca recibe un secreto: los hosts de modelos y de registros de paquetes están en la lista de exclusión.",
  "settings.secrets.error.exists": "Ya existe un secreto con este nombre.",
  "settings.secrets.error.apps": "Una app ya no existe o es de otro miembro.",
  "settings.secrets.error.appClash":
    "Una de estas apps ya lee un secreto con este nombre.",
  "settings.secrets.error.memberOnly":
    "Solo el miembro puede añadir direcciones o apps, o cambiar la cabecera o el intercambio de token. Puedes quitar direcciones y apps.",
  "settings.mcpServers.loadFailed": "No se pudieron cargar los servidores MCP.",
  "settings.mcpServers.saveFailed": "No se pudo guardar el servidor MCP.",
  "settings.mcpServers.add": "Añadir un servidor MCP",
  "settings.mcpServers.name": "Nombre",
  "settings.mcpServers.clientId": "ID de cliente (opcional)",
  "settings.mcpServers.clientSecret": "Secreto de cliente (opcional)",
  "settings.mcpServers.signIn": "Iniciar sesión",
  "settings.mcpServers.signInAgain": "Volver a iniciar sesión",
  "settings.mcpServers.signInDone": "Sesión iniciada en el servidor MCP.",
  "settings.mcpServers.signInFailed":
    "No se pudo iniciar sesión. Inténtalo de nuevo.",
  "settings.mcpServers.signInError.clientNeeded":
    "Este servidor no registra clientes. Introduce un ID de cliente.",
  "settings.mcpServers.signInError.registrationRefused":
    "Este servidor rechazó registrar un cliente. Introduce un ID de cliente.",
  "settings.mcpServers.signInError.redirectRefused":
    "El servidor de autorización rechazó la dirección de esta oficina. Algunos servidores solo aceptan direcciones https o localhost.",
  "settings.mcpServers.signInError.metadata":
    "Los datos de inicio de sesión del servidor faltan o no coinciden con el servidor.",
  "settings.mcpServers.signInError.secretExists":
    "Ya existe un secreto llamado {name} en este ámbito. Cámbiale el nombre o elimínalo y vuelve a iniciar sesión.",
  "settings.mcpServers.signInError.expired":
    "El inicio de sesión tardó demasiado. Inténtalo de nuevo.",
  "settings.mcpServers.signInError.wrongMember":
    "Otro miembro empezó este inicio de sesión.",
  "settings.mcpServers.signInError.denied": "Se canceló el inicio de sesión.",
  "settings.mcpServers.tokenPlaceholder": 'Solo el token, sin "Bearer"',
  "settings.mcpServers.error.name":
    "Usa hasta 24 letras minúsculas, dígitos y guiones, con una letra o un dígito en cada extremo.",
  "settings.mcpServers.error.url":
    "Escribe una URL https:// sin usuario, contraseña ni #fragmento. Con credencial, usa el puerto predeterminado. http:// solo funciona para localhost, sin credencial.",
  "settings.mcpServers.error.exists":
    "Ya existe un servidor MCP con este nombre.",
  "settings.mcpServers.error.secretNotFound": "Ese secreto no existe.",
  "settings.mcpServers.error.secretHost":
    "El secreto no incluye {host}. Añade el host al secreto o elige otro.",
  "settings.connections.list.engineMcpUser":
    "Todos los agentes de Claude con el mismo inicio de sesión de Claude",
  "settings.connections.list.mcpCredentialNamed": "Credencial: {name}",
  "settings.connections.list.mcpSecretMissing": "Excluido: falta su secreto",
  "settings.connections.list.mcpSecretHost":
    "Excluido: su secreto no incluye {host}",
  "settings.connections.list.mcpOverridden":
    "Tu propio servidor MCP con este nombre lo sustituye para tus agentes.",
  "settings.connections.list.setInClaudeUser":
    "Definido en la configuración de usuario de Claude",
  "settings.connections.list.setInClaudeLocal":
    "Definido en la configuración local de Claude para {folder}",
  "settings.connections.list.setInProject": "Definido en {file}",
  "settings.connections.test.button": "Probar",
  "settings.connections.test.running": "Probando…",
  "settings.connections.test.noHostTest": "Sin prueba para sus hosts",
  "settings.connections.test.works": "Funciona",
  "settings.connections.test.help.github":
    "Isomux llamó a la API /user de GitHub con este secreto, y GitHub lo aceptó como la cuenta que se muestra.",
  "settings.connections.test.help.stripe":
    "Isomux llamó a la API /v1/account de Stripe con este secreto, y Stripe lo aceptó como la cuenta que se muestra.",
  "settings.connections.test.help.fly":
    "Isomux envió este secreto con una consulta viewer a la API GraphQL de Fly.io, y Fly.io lo aceptó como la cuenta que se muestra.",
  "settings.connections.test.help.mcp":
    "Isomux se conectó a este servidor como lo hace un agente y listó sus herramientas.",
  "settings.connections.test.help.claude":
    "Isomux inició Claude Code con este inicio de sesión, y Claude Code indicó que la sesión está iniciada.",
  "settings.connections.test.help.codex":
    "Isomux inició Codex con este inicio de sesión, y Codex indicó que la sesión está iniciada.",
  "settings.connections.test.tools.one": "{count} herramienta",
  "settings.connections.test.tools.other": "{count} herramientas",
  "settings.connections.test.refused":
    "{host} rechazó la credencial. Revísala o rótala.",
  "settings.connections.test.forbidden":
    "{host} acepta la credencial, pero no puede leer la cuenta.",
  "settings.connections.test.noCredential":
    "{host} pide una credencial. Añade una al servidor MCP.",
  "settings.connections.test.status": "{host} respondió {status}.",
  "settings.connections.test.redirect":
    "{host} respondió con una redirección. La prueba no la sigue.",
  "settings.connections.test.timeout": "{host} no respondió a tiempo.",
  "settings.connections.test.unreachable": "No se pudo conectar con {host}.",
  "settings.connections.test.unexpected":
    "{host} dio una respuesta que la prueba no puede leer.",
  "settings.connections.test.needsOauth":
    "{host} pide iniciar sesión con OAuth, que Isomux aún no admite.",
  "settings.connections.test.requestFailed": "No se pudo hacer la prueba.",
  "common.integrations": "Integraciones",
  "integrations.memberIntro":
    "Los propietarios configuran lo que usan los agentes. Puedes añadir lo tuyo para los agentes que inicias.",
  "integrations.tabs.providers": "Proveedores de modelos",
  "integrations.tabs.mcp": "Servidores MCP",
  "integrations.tabs.secrets": "Secretos",
  "integrations.tabs.variables": "Variables",
  "integrations.tabs.browser": "Uso del navegador",
  "integrations.tabs.computer": "Uso del ordenador",
  "integrations.tabs.messages": "Mensajes",
  "integrations.messages.tab.chats": "Chats",
  "integrations.messages.tab.log": "Registro",
  "integrations.messages.state.lost": "Sin conexión",
  "integrations.messages.state.paused": "En pausa",
  "integrations.messages.paused":
    "El inicio de sesión de tu empresa está en pausa, así que tus aplicaciones de mensajería no están conectadas. Vuelve a iniciar sesión con tu empresa.",
  "integrations.messages.noContact": "Sin contacto desde {time}",
  "integrations.messages.lastMessage": "Último mensaje: {time}",
  "integrations.messages.right": "Permisos",
  "integrations.messages.right.read": "Solo lectura",
  "integrations.messages.right.draft": "Borradores para aprobar",
  "integrations.messages.right.auto": "Envía por su cuenta",
  "integrations.messages.right.keep":
    "Se queda como está. Un chat nuevo empieza en Solo lectura.",
  "integrations.messages.rightIn": "Qué puede hacer el agente en {chat}",
  "integrations.messages.startsAs": "Empieza en",
  "integrations.messages.autoHint":
    "Las respuestas se envían en cuanto el agente las escribe.",
  "integrations.messages.autoYes": "Dejar que envíe",
  "integrations.messages.others.one": "{count} chat más no va a ningún agente.",
  "integrations.messages.others.other":
    "{count} chats más no van a ningún agente.",
  "integrations.messages.attention": "Requiere atención",
  "integrations.messages.attention.down": "{app} no está conectado",
  "integrations.messages.attention.retry":
    "Isomux lo intenta de nuevo por su cuenta.",
  "integrations.messages.attention.since": "Sin contacto desde {time}.",
  "integrations.messages.attention.route": "{chat} no llega a ningún agente",
  "integrations.messages.attention.unseen":
    "{reason}. Isomux no ve sus mensajes.",
  "integrations.messages.attention.agent.stopped": "{agent} está detenido",
  "integrations.messages.attention.agent.signedOut":
    "{agent} no tiene sesión iniciada",
  "integrations.messages.attention.agent.usageLimit":
    "{agent} alcanzó un límite de uso",
  "integrations.messages.attention.agent.error":
    "{agent} se detuvo con un error",
  "integrations.messages.attention.waiting.one": "{count} mensaje lo espera.",
  "integrations.messages.attention.waiting.other":
    "{count} mensajes lo esperan.",
  "integrations.messages.attention.willWait":
    "Los mensajes nuevos esperan hasta que pueda funcionar.",
  "integrations.messages.attention.until": "Continúa a las {time}.",
  "integrations.messages.attention.lost.one": "{count} mensaje no llegó",
  "integrations.messages.attention.lost.other": "{count} mensajes no llegaron",
  "integrations.messages.attention.dropped":
    "En las últimas 24 horas: {refused} descartados",
  "integrations.messages.attention.unreadable":
    "En las últimas 24 horas: {unreadable} ilegibles",
  "integrations.messages.attention.droppedAndUnreadable":
    "En las últimas 24 horas: {refused} descartados, {unreadable} ilegibles",
  "integrations.messages.attention.show": "Mostrar",
  "integrations.messages.go.inbox": "Abrir la bandeja",
  "integrations.messages.go.app": "Abrir {app}",
  "integrations.messages.go.agent": "Abrir el agente",
  "integrations.messages.log.show": "Mostrar",
  "integrations.messages.log.problems": "Problemas",
  "integrations.messages.log.all": "Todos",
  "integrations.messages.log.source": "Aplicación",
  "integrations.messages.log.allSources": "Todas las aplicaciones",
  "integrations.messages.log.more": "Mostrar más",
  "integrations.messages.log.empty": "Aún no hay mensajes.",
  "integrations.messages.log.noProblems": "No hay problemas.",
  "integrations.messages.log.foot":
    "Isomux no puede mostrar un mensaje que la aplicación nunca le dio.",
  "integrations.messages.log.today": "Hoy",
  "integrations.messages.log.yesterday": "Ayer",
  "integrations.messages.result.waiting": "En espera",
  "integrations.messages.result.delivered": "Entregado",
  "integrations.messages.result.refused": "Descartado",
  "integrations.messages.result.skipped": "Omitido",
  "integrations.messages.result.context": "Solo contexto",
  "integrations.messages.result.missed": "Mensajes perdidos",
  "integrations.messages.result.unreadable": "Ilegible",
  "integrations.messages.answer.draft": "Borrador en tu bandeja",
  "integrations.messages.answer.sent": "Respondido por su cuenta",
  "integrations.messages.answer.approved": "Respondido, lo aprobaste",
  "integrations.messages.answer.inGmail": "Pusiste la respuesta en Gmail",
  "integrations.messages.answer.maybeInGmail":
    "La respuesta puede estar en Gmail",
  "integrations.messages.answer.unknown":
    "Puede que la respuesta se haya enviado",
  "integrations.messages.reasonUntil": "{reason} hasta {time}",
  "integrations.messages.reason.noMention": "Sin mención",
  "integrations.messages.reason.bot": "De otro bot",
  "integrations.messages.reason.tooOld": "De hace más de 24 horas",
  "integrations.messages.reason.downloadFailed": "El archivo no se descargó",
  "integrations.messages.reason.tooLarge": "El archivo es demasiado grande",
  "integrations.messages.reason.viewOnce": "Mensaje de una sola visualización",
  "integrations.messages.reason.unsupported": "Isomux no puede leer este tipo",
  "integrations.messages.reason.readFailed": "Discord no respondió",
  "integrations.messages.reason.ageLimit": "De hace más de 24 horas",
  "integrations.messages.reason.pageLimit": "Demasiados para leer",
  "integrations.messages.reason.queueFull":
    "Había demasiados mensajes en espera",
  "integrations.messages.reason.usageCap": "Tope de uso alcanzado",
  "integrations.messages.reason.stopped": "El agente estaba detenido",
  "integrations.messages.reason.agentGone": "El agente ya no existía",
  "integrations.messages.reason.removed": "Se quitó de la cola",
  "integrations.messages.reason.killed": "El agente se eliminó",
  "integrations.messages.reason.routeGone": "El chat ya no tenía agente",
  "integrations.messages.reason.paused":
    "El inicio de sesión de tu empresa estaba en pausa",
  "integrations.messages.reason.turnFailed": "El turno del agente falló",
  "integrations.messages.reason.restart": "Isomux se reinició",
  "integrations.messages.reason.error": "Algo salió mal",
  "integrations.messages.reason.gathering": "Isomux espera más",
  "integrations.messages.reason.busy": "El agente está ocupado",
  "integrations.messages.reason.signedOut":
    "El agente no tiene sesión iniciada",
  "integrations.messages.reason.usageLimit": "Límite de uso",
  "integrations.messages.reason.onHold": "La cola está en espera",
  "integrations.messages.reason.agentError": "El agente se detuvo con un error",
  "integrations.whatsapp.link": "Vincular con un código QR",
  "integrations.whatsapp.linkAgain": "Volver a vincular",
  "integrations.whatsapp.useCode": "Usar un código de vinculación",
  "integrations.whatsapp.phoneLabel": "Tu número de WhatsApp",
  "integrations.whatsapp.phonePlaceholder": "+44 7700 900123",
  "integrations.whatsapp.getCode": "Obtener código",
  "integrations.whatsapp.newCode": "Obtener un código nuevo",
  "integrations.whatsapp.warning":
    "Este es un enlace no oficial de WhatsApp. WhatsApp puede restringir un número que lo use, así que un segundo número es más seguro.",
  "integrations.whatsapp.starting": "Iniciando…",
  "integrations.whatsapp.scanSteps":
    "En WhatsApp en tu teléfono, abre Dispositivos vinculados › Vincular un dispositivo y escanea este código.",
  "integrations.whatsapp.codeSteps":
    "En WhatsApp en tu teléfono, abre Dispositivos vinculados › Vincular un dispositivo › Vincular con el número de teléfono y escribe este código en menos de 2 minutos.",
  "integrations.whatsapp.qrAlt": "Código QR para vincular WhatsApp",
  "integrations.whatsapp.unlink": "Desvincular",
  "integrations.whatsapp.reason.linkExpired": "La vinculación no terminó.",
  "integrations.whatsapp.reason.codeExpired":
    "El código de vinculación ya no funciona.",
  "integrations.whatsapp.reason.codeRefused":
    "WhatsApp no dio un código de vinculación. Vincula con un código QR.",
  "integrations.whatsapp.reason.installFailed":
    "Isomux no pudo descargar el paquete de WhatsApp. Comprueba que el servidor llega a internet y vuelve a intentarlo.",
  "integrations.whatsapp.reason.unlinkedByPhone":
    "Tu teléfono desvinculó Isomux.",
  "integrations.whatsapp.reason.replaced":
    "Otra conexión tomó este enlace de WhatsApp.",
  "integrations.whatsapp.reason.crashLoop":
    "La conexión de WhatsApp fallaba una y otra vez.",
  "integrations.whatsapp.error.phone":
    "Escribe el número completo, empezando por + y el prefijo del país.",
  "integrations.whatsapp.error.tooSoon":
    "Espera un minuto antes de pedir otro código.",
  "integrations.whatsapp.error.failed": "Algo salió mal. Vuelve a intentarlo.",
  "integrations.whatsapp.rows.empty": "Aún no hay chats.",
  "integrations.whatsapp.rows.add": "Añadir un chat",
  "integrations.whatsapp.rows.save": "Añadir",
  "integrations.whatsapp.rows.chat": "Chat",
  "integrations.whatsapp.rows.chatPrompt": "Elige un chat",
  "integrations.whatsapp.rows.chatSearch": "Buscar por nombre o número",
  "integrations.whatsapp.rows.chatHint":
    "Una persona aparece aquí cuando uno de los dos envía un mensaje.",
  "integrations.whatsapp.rows.byNumber":
    "Añadir una persona por número de teléfono",
  "integrations.whatsapp.rows.people": "Personas",
  "integrations.whatsapp.rows.groups": "Grupos",
  "integrations.whatsapp.rows.number": "Número",
  "integrations.whatsapp.rows.name": "Nombre",
  "integrations.whatsapp.rows.nameHint": "El agente ve este nombre.",
  "integrations.whatsapp.rows.agent": "Agente",
  "integrations.whatsapp.rows.noAgents":
    "Ninguno de tus agentes puede responder. Dale a uno más acceso que Chat.",
  "integrations.whatsapp.rows.trigger": "Mensajes",
  "integrations.whatsapp.rows.trigger.mention": "Solo las menciones a ti",
  "integrations.whatsapp.rows.trigger.all": "Todos",
  "integrations.whatsapp.rows.group": "Grupo",
  "integrations.whatsapp.rows.shellWarning":
    "Este agente tiene una shell. Cualquiera en este chat puede pedirle que ejecute comandos.",
  "integrations.whatsapp.rows.directHint":
    "Las respuestas salen de tu WhatsApp en cuanto el agente las escribe.",
  "integrations.whatsapp.rows.ownMessages": "Mis mensajes van al agente",
  "integrations.whatsapp.rows.ownMessagesHint":
    "Si está desactivado, el agente ve tus mensajes solo cuando otra persona escribe.",
  "integrations.whatsapp.rows.myself": "{phone} (Yo)",
  "integrations.whatsapp.rows.prefix": "Prefijo",
  "integrations.whatsapp.rows.prefixHint":
    'Texto antes de cada respuesta, como "[Agente]:".',
  "integrations.whatsapp.rows.dead.agentGone": "Agente eliminado",
  "integrations.whatsapp.rows.dead.agentNotYours": "Ya no es tu agente",
  "integrations.whatsapp.rows.dead.agentChatOnly":
    "El agente tiene acceso Chat",
  "integrations.whatsapp.rows.dead.agentOutOfRooms":
    "Agente fuera de tus salas. Pide a un propietario de la oficina que lo mueva a una de tus salas o que te dé acceso, y luego Editar y Guardar",
  "integrations.whatsapp.rows.error.taken":
    "Este chat ya está en la lista, o la lista está llena.",
  "integrations.discord.token": "Token del bot",
  "integrations.discord.connect": "Conectar bot",
  "integrations.discord.steps":
    "En el <link>Discord Developer Portal</link>, crea una aplicación, activa el intent Message Content de su bot y copia aquí el token del bot.",
  "integrations.discord.connectAnother": "Conectar otro bot",
  "integrations.discord.state.connected": "Conectado",
  "integrations.discord.state.connecting": "Conectando",
  "integrations.discord.state.dead": "Detenido",
  "integrations.discord.reason.tokenInvalid":
    "Discord rechazó el token del bot. Restablece el token en el Developer Portal y haz clic en Conectar de nuevo.",
  "integrations.discord.reason.intentOff":
    "El intent Message Content del bot está desactivado. Actívalo en el Developer Portal y haz clic en Conectar de nuevo.",
  "integrations.discord.reason.crashLoop":
    "La conexión sigue fallando. Isomux sigue intentándolo y el bot vuelve por sí solo.",
  "integrations.discord.disconnect": "Desconectar",
  "integrations.discord.reconnect": "Conectar de nuevo",
  "integrations.discord.invite": "Añadir a un servidor",
  "integrations.discord.error.tokenRefused": "Discord rechazó este token.",
  "integrations.discord.error.notABot": "Este no es un token de bot.",
  "integrations.discord.error.checkFailed":
    "Discord no pudo comprobar este token. Inténtalo de nuevo.",
  "integrations.discord.error.botTaken": "Otro miembro conectó este bot.",
  "integrations.discord.error.botsMax":
    "Puedes conectar como máximo {max} bots.",
  "integrations.discord.routes.guild": "Servidor",
  "integrations.discord.routes.guildPrompt": "Elige un servidor",
  "integrations.discord.routes.scope": "Lugar",
  "integrations.discord.routes.scope.channel": "Canal",
  "integrations.discord.routes.scope.category": "Categoría",
  "integrations.discord.routes.scope.server": "Todo el servidor",
  "integrations.discord.routes.channelPrompt": "Elige un canal",
  "integrations.discord.routes.categoryPrompt": "Elige una categoría",
  "integrations.discord.routes.noCategory": "Sin categoría",
  "integrations.discord.routes.forum": "{name} (foro)",
  "integrations.discord.routes.inCategory": "Categoría {name}",
  "integrations.discord.routes.notConnected":
    "El bot aún no está conectado. Espera a que muestre Conectado.",
  "integrations.discord.routes.noGuild":
    "El bot aún no está en ningún servidor.",
  "integrations.discord.routes.trigger": "Mensajes",
  "integrations.discord.routes.trigger.mention": "Solo menciones del bot",
  "integrations.discord.routes.trigger.all": "Todos",
  "integrations.discord.routes.includeBots":
    "Los mensajes de bots y webhooks van al agente",
  "integrations.discord.routes.react":
    "Reaccionar con 👀 cuando el agente recibe un mensaje",
  "integrations.discord.routes.shellWarning":
    "Este agente tiene una shell. Cualquiera que pueda publicar aquí puede pedirle que ejecute comandos.",
  "integrations.discord.routes.error.taken":
    "Este lugar ya tiene una ruta, o la lista está llena.",
  "integrations.telegram.steps":
    "En Telegram, envía /newbot a <link>@BotFather</link> y copia aquí el token que te da.",
  "integrations.telegram.reason.tokenRefused":
    "Telegram rechazó el token del bot. Pide un token nuevo a @BotFather y haz clic en Conectar de nuevo.",
  "integrations.telegram.reason.conflict":
    "Otro programa lee los mensajes de este bot. Detenlo y haz clic en Conectar de nuevo.",
  "integrations.telegram.error.tokenRefused": "Telegram rechazó este token.",
  "integrations.telegram.error.checkFailed":
    "Telegram no pudo comprobar este token. Inténtalo de nuevo.",
  "integrations.telegram.routes.chat": "Chat",
  "integrations.telegram.routes.chatPrompt": "Elige un chat",
  "integrations.telegram.routes.noChats":
    "Aún no hay ningún chat. Escribe al bot, o añádelo a un grupo, y vuelve a hacer clic en Añadir un chat.",
  "integrations.telegram.routes.privacyHint":
    "En un grupo, el bot solo ve comandos y respuestas a él. Para que vea todos los mensajes, desactiva su privacidad con /setprivacy en @BotFather y vuelve a añadirlo al grupo, o hazlo administrador del grupo.",
  "integrations.telegram.routes.shellWarning":
    "Este agente tiene una shell. Cualquiera que pueda escribir en este chat puede pedirle que ejecute comandos.",
  "integrations.telegram.routes.error.taken":
    "Este chat ya tiene una ruta, o la lista está llena.",
  "integrations.gmail.ageLimit": "De hace más de 3 días",
  "integrations.gmail.connect": "Conectar",
  "integrations.gmail.openGoogle": "Abrir Google",
  "integrations.gmail.signIn": "Iniciar sesión con Google",
  "integrations.gmail.signInAgain": "Iniciar sesión de nuevo",
  "integrations.gmail.newKey": "Clave nueva",
  "integrations.gmail.newKeyNote":
    "Esta lista se conserva. Con la clave de otro buzón, se eliminan el registro y los correos en espera, y hay que volver a elegir cada etiqueta.",
  "integrations.gmail.readOnly":
    "Google solo permite a Isomux leer. No puede enviar, cambiar ni eliminar correos.",
  "integrations.gmail.replies": "Respuestas",
  "integrations.gmail.replies.draft": "Borradores en Gmail",
  "integrations.gmail.replies.ask": "Enviar desde la bandeja de entrada",
  "integrations.gmail.replies.draftNote":
    "El agente escribe la respuesta y tú la pones en Gmail desde tu bandeja de entrada. La envías allí.",
  "integrations.gmail.replies.note":
    "El agente escribe la respuesta y tú pulsas Send en tu bandeja de entrada. Después, Google te pregunta una vez más.",
  "integrations.gmail.replies.limits":
    "La otra persona puede ver la respuesta como una conversación nueva, y un enlace en ella abre primero una página de Google.",
  "integrations.gmail.replies.staysSend":
    "El permiso de Google para enviar se mantiene hasta que desconectes Gmail.",
  "integrations.gmail.replies.staysDraft":
    "El permiso de Google para crear borradores se mantiene hasta que desconectes Gmail.",
  "integrations.gmail.replies.notGiven":
    "Google no dio el permiso, así que los agentes solo pueden leer. Inténtalo de nuevo y marca cada casilla en la página de Google.",
  "integrations.gmail.replies.cannotSend":
    "Los agentes no pueden responder: falta el permiso de Google.",
  "integrations.gmail.readAndSend":
    "Google permite a Isomux leer y enviar. No puede cambiar ni eliminar correos.",
  "integrations.gmail.readAndDraft":
    "Google permite a Isomux leer y crear borradores. No puede enviar, cambiar ni eliminar correos.",
  "integrations.gmail.readDraftAndSend":
    "Google permite a Isomux leer, crear borradores y enviar. No puede cambiar ni eliminar correos.",
  "integrations.gmail.step1": "Crea en Google una clave para tu buzón",
  "integrations.gmail.step1.web":
    "Es gratis. En la página de Google, usa la cuenta de este buzón y elige Create a new project. Añade esta dirección de retorno, acepta las condiciones y pulsa Continue.",
  "integrations.gmail.step1.desktop":
    "Es gratis. En la página de Google, usa la cuenta de este buzón y elige Create a new project. Acepta las condiciones y pulsa Continue.",
  "integrations.gmail.step2": "Dale la clave a Isomux",
  "integrations.gmail.step2.hint":
    "Google muestra la clave una sola vez. Pulsa allí Download JSON y elige ese archivo aquí.",
  "integrations.gmail.chooseFile": "Elegir archivo",
  "integrations.gmail.pasteInstead": "Mejor pegarla",
  "integrations.gmail.useFile": "Mejor usar el archivo",
  "integrations.gmail.clientId": "ID de cliente",
  "integrations.gmail.clientSecret": "Secreto del cliente",
  "integrations.gmail.file.notAKey": "Este no es el archivo de Download JSON.",
  "integrations.gmail.file.wantsWeb":
    "Esta es una clave de escritorio. Aquí Isomux necesita una clave para una aplicación web. Abre Google desde el paso 1 y crea esa.",
  "integrations.gmail.file.wantsDesktop":
    "Esta es una clave para una aplicación web. Aquí Isomux necesita una clave de escritorio. Abre Google desde el paso 1 y crea esa.",
  "integrations.gmail.file.returnAddress":
    "Esta clave no tiene la dirección de retorno del paso 1. Añade la dirección a la clave en Google y luego pega la clave aquí.",
  "integrations.gmail.step3": "Elige quién lee tu correo",
  "integrations.gmail.emails": "Correos",
  "integrations.gmail.emails.primary": "Pestaña Principal de Gmail",
  "integrations.gmail.emails.primaryUpdates": "Principal y Notificaciones",
  "integrations.gmail.emails.chosen":
    "Solo los remitentes o etiquetas que elija",
  "integrations.gmail.newAgent": "Agente nuevo: {name} (sin shell)",
  "integrations.gmail.newAgentWhere":
    "Empieza en la sala {room} y funciona con {engine}.",
  "integrations.gmail.noAgents":
    "Ninguno de tus agentes puede leer correos. Dale a uno más acceso que Chat.",
  "integrations.gmail.readersOnlyYou":
    "Solo tú puedes abrir el chat del agente y leer allí los correos.",
  "integrations.gmail.readers":
    "Estos miembros también pueden abrir el chat del agente y leer allí los correos: {names}",
  "integrations.gmail.readersFailed":
    "Isomux no pudo comprobar quién más puede abrir el chat del agente.",
  "integrations.gmail.shellWarning":
    "Este agente tiene una shell. Cualquiera puede enviarte un correo que le pida ejecutar comandos.",
  "integrations.gmail.next": "Siguiente",
  "integrations.gmail.saving":
    "Gmail está conectado. Isomux está configurando quién lo lee…",
  "integrations.gmail.paste.steps":
    "Autoriza a Isomux en la página de Google. El navegador se detendrá en una página que no se abre. Copia la dirección completa de esa página y pégala aquí.",
  "integrations.gmail.paste.open": "Abrir el inicio de sesión de Google",
  "integrations.gmail.paste.address": "Dirección de esa página",
  "integrations.gmail.error.expired":
    "Este inicio de sesión ya no es válido. Inicia sesión de nuevo.",
  "integrations.gmail.error.refused":
    "El inicio de sesión se canceló en Google.",
  "integrations.gmail.error.wrongAccount":
    "Inicia sesión con la cuenta de Google que creó la clave.",
  "integrations.gmail.error.noAccess":
    "Google no permitió a Isomux leer tu correo. Inicia sesión de nuevo y autorízalo.",
  "integrations.gmail.error.keyRefused":
    "Google no acepta esta clave. Crea una nueva.",
  "integrations.gmail.error.adminPolicy":
    "El administrador de Google de tu empresa no lo permite. Pídele que autorice la clave.",
  "integrations.gmail.error.checkFailed":
    "Google no respondió. Inicia sesión de nuevo.",
  "integrations.gmail.error.fileAgain":
    "Para volver a intentarlo, elige primero el archivo de la clave en el paso 2.",
  "integrations.gmail.error.badKey":
    "Estos no son un ID de cliente y un secreto de Google.",
  "integrations.gmail.error.badAddress":
    "Esta no es la dirección de esa página. Cópiala entera.",
  "integrations.gmail.error.noHttps":
    "Esta oficina ya no tiene una dirección https, que esta clave necesita. En Editar, pulsa Clave nueva.",
  "integrations.gmail.add": "Añadir un remitente o etiqueta",
  "integrations.gmail.others.one":
    "{count} correo más de hoy no llegó a ningún agente.",
  "integrations.gmail.others.other":
    "{count} correos más de hoy no llegaron a ningún agente.",
  "integrations.gmail.heldBack.one":
    "Google retuvo {count} correo hoy o ayer: {reasons}",
  "integrations.gmail.heldBack.other":
    "Google retuvo {count} correos hoy o ayer: {reasons}",
  "integrations.gmail.noRoutes": "Ningún agente recibe aún tu correo.",
  "integrations.gmail.takes.sender": "de {sender}",
  "integrations.gmail.takes.label": "etiqueta {label}",
  "integrations.gmail.takes.tab": "pestaña {tab} de Gmail",
  "integrations.gmail.tab.primary": "Principal",
  "integrations.gmail.tab.updates": "Notificaciones",
  "integrations.gmail.tab.promotions": "Promociones",
  "integrations.gmail.tab.social": "Social",
  "integrations.gmail.tab.forums": "Foros",
  "integrations.gmail.route.kind.sender": "De un remitente",
  "integrations.gmail.route.kind.label": "Con una etiqueta",
  "integrations.gmail.route.kind.tab": "En una pestaña de Gmail",
  "integrations.gmail.route.sender": "Remitente",
  "integrations.gmail.route.senderHint":
    "Una dirección, o un dominio como example.com, con sus subdominios.",
  "integrations.gmail.route.label": "Etiqueta",
  "integrations.gmail.route.labelPrompt": "Elige una etiqueta",
  "integrations.gmail.route.noLabels": "Tu buzón no tiene etiquetas propias.",
  "integrations.gmail.route.labelsFailed":
    "Gmail no dio sus etiquetas. Cancela e inténtalo de nuevo.",
  "integrations.gmail.route.labelGone": "La etiqueta se eliminó en Gmail",
  "integrations.gmail.route.tab": "Pestaña",
  "integrations.gmail.route.taken": "Estos correos ya están en la lista.",
  "integrations.gmail.route.full": "La lista está llena: {max} como máximo.",
  "integrations.gmail.route.missing":
    "{name} no se guardó. Inténtalo de nuevo.",
  "integrations.gmail.passedBy": "pasado por {agent}",
  "integrations.gmail.disconnect.goes":
    "Desconectar elimina la clave, esta lista, las filas de Gmail del registro y los correos en espera.",
  "integrations.gmail.disconnect.stays":
    "Los correos se quedan en los chats de los agentes que los recibieron, en los resúmenes de esos chats y en las copias de seguridad antiguas.",
  "integrations.gmail.disconnect.staysWith":
    "Los correos se quedan en los chats de los agentes que los recibieron, como {agents}, en los resúmenes de esos chats y en las copias de seguridad antiguas.",
  "integrations.gmail.disconnect.replies":
    "También se quedan las respuestas que escribieron los agentes, con el principio del correo.",
  "integrations.gmail.disconnect.others":
    "También se cierra la sesión de otras herramientas con una clave del mismo proyecto de Google.",
  "integrations.gmail.dead.title":
    "Gmail tiene la sesión cerrada: ningún agente recibe tu correo nuevo",
  "integrations.gmail.dead.signedOut":
    "Cuando inicies sesión, Isomux leerá lo que haya llegado mientras tanto, hasta 3 días atrás.",
  "integrations.gmail.dead.keyDeleted":
    "Tu clave se eliminó en Google. Crea una nueva.",
  "integrations.gmail.dead.adminPolicy":
    "El administrador de Google de tu empresa no lo permite. Pídele que autorice la clave y luego inicia sesión de nuevo.",
  "integrations.gmail.dayLimit":
    "Google no permite más solicitudes hoy. Isomux continúa a las {time}.",
  "integrations.gmail.attention.unread":
    "{reason}. Ningún agente recibe sus correos.",
  "integrations.tabs.voice": "Voz",
  "integrations.tabs.github": "Incidencias de GitHub",
  "integrations.tabIntro.providers":
    "Las cuentas y claves con las que funcionan los agentes de Claude, Codex y OpenCode.",
  "integrations.tabIntro.mcp":
    "Herramientas que los agentes pueden llamar, como Linear o Sentry.",
  "integrations.tabIntro.secrets":
    "Claves de API y tokens de servicios como GitHub.",
  "integrations.tabIntro.variables":
    "Ajustes simples que los agentes pueden leer, como una zona horaria.",
  "integrations.tabIntro.voice":
    "Lo que usan el micrófono, la lectura en voz alta y las llamadas, en todos tus dispositivos.",
  "integrations.tabIntro.github":
    "Las incidencias abiertas con todas las etiquetas de abajo se convierten en tareas de la sala. Cerrar o reabrir una incidencia en GitHub actualiza su tarea. Isomux no escribe nada en GitHub.",
  "integrations.github.room": "Sala",
  "integrations.github.empty":
    "Crea una sala primero. El vestíbulo no puede enlazar un repositorio.",
  "integrations.github.repo": "Repositorio",
  "integrations.github.labels": "Etiquetas",
  "integrations.github.labelsHint":
    "Sepáralas con comas. Usa etiquetas que no añada ninguna plantilla de incidencias ni ningún flujo de trabajo, para que solo los mantenedores puedan traer una incidencia.",
  "integrations.github.collaboratorsOnly":
    "Solo incidencias de propietarios, miembros y colaboradores del repositorio",
  "integrations.github.secret": "Secreto con el token de GitHub",
  "integrations.github.secretHint":
    "Solo se muestran los secretos de la oficina permitidos para api.github.com. El token debe poder leer las incidencias de este repositorio.",
  "integrations.github.pickSecret": "Elige un secreto",
  "integrations.github.noSecret":
    "Ningún secreto de la oficina está permitido para api.github.com.",
  "integrations.github.openSecrets": "Abrir Secretos",
  "integrations.github.status.pending": "Aún no se ha comprobado.",
  "integrations.github.status.ok": "Al día.",
  "integrations.github.status.missing":
    "En pausa: ningún secreto de la oficina tiene este nombre.",
  "integrations.github.status.host":
    "En pausa: el secreto no está permitido para api.github.com.",
  "integrations.github.status.refused":
    "En pausa: GitHub rechazó el token. Actualiza el secreto para volver a intentarlo.",
  "integrations.github.status.noAccess":
    "En pausa: el token no puede leer las incidencias de este repositorio. Actualiza el secreto o guarda el enlace para volver a intentarlo.",
  "integrations.github.status.waiting":
    "Esperando a que se restablezca el límite de uso de GitHub.",
  "integrations.github.status.error":
    "No se pudo contactar con GitHub. Se volverá a intentar en unos minutos.",
  "integrations.github.link": "Enlazar repositorio",
  "integrations.github.update": "Actualizar enlace",
  "integrations.github.unlink": "Desenlazar",
  "integrations.voice.mic": "Micrófono",
  "integrations.voice.micBrowser":
    "El texto aparece mientras hablas. Di «coma», «punto», etc. para puntuar. Haz una pausa y di «enviar» para enviarlo.",
  "integrations.voice.micBrowserMissing":
    "El micrófono integrado no funciona aquí. Elige Google u OpenAI.",
  "integrations.voice.micRecorded":
    "El texto aparece al detener el micrófono, ya puntuado. Termina con «enviar» para enviarlo.",
  "integrations.voice.readAloud": "Lectura en voz alta",
  "integrations.voice.voiceName": "Voz",
  "integrations.voice.browser": "Integrado",
  "integrations.voice.openai": "OpenAI",
  "integrations.voice.google": "Google",
  "integrations.voice.free": "gratis",
  "integrations.voice.price": "{cents} ¢ por minuto",
  "integrations.voice.callsRow": "Llamadas",
  "integrations.voice.callsReady": "Listas",
  "integrations.voice.googleLimit":
    "Una clave de Google de pago nueva lee unas 100 respuestas al día.",
  "integrations.voice.googleFree":
    "Con una clave gratuita, Google puede leer y usar lo que recibe.",
  "integrations.voice.where":
    "Si se elige Google u OpenAI, el servidor de la oficina le envía las grabaciones o las respuestas que se leen en voz alta.",
  "integrations.voice.key.member": "{engine} usa {name} de tus variables.",
  "integrations.voice.key.office":
    "{engine} usa {name} de las variables de la oficina.",
  "integrations.voice.key.server":
    "{engine} usa {name} del entorno del servidor.",
  "integrations.voice.key.secret":
    "{name} está guardada como secreto. {engine} la necesita como variable.",
  "integrations.voice.key.none": "Añade {name} para usar {engine}.",
  "integrations.voice.officeDefault": "De la oficina: {engine}",
  "integrations.voice.officeWho":
    "Lo predeterminado para quien no ha elegido por su cuenta",
  "integrations.voice.officeWhoMember":
    "Lo predeterminado para quien no ha elegido por su cuenta. Solo los propietarios pueden cambiarlo.",
  "integrations.voice.key.noneOffice":
    "Añade {name} a las variables de la oficina. Sin ella, {engine} solo funciona para los miembros con su propia clave.",
  "integrations.voice.loadFailed": "No se pudo cargar la configuración de voz.",
  "integrations.voice.saveFailed": "El cambio no se guardó.",
  "integrations.voice.key.theirs":
    "{engine} usa {name} de las variables de {member}.",
  "integrations.voice.key.noneTheirs":
    "Añade {name} a las variables de {member} para usar {engine}.",
  "integrations.changes.signedOut": "{by} cerró tu sesión de {provider}",
  "integrations.changes.signedOutUnknown":
    "Un antiguo miembro cerró tu sesión de {provider}",
  "integrations.changes.title": "Cambiado para ti",
  "integrations.changes.set": "{by} guardó {name}",
  "integrations.changes.removed": "{by} eliminó {name}",
  "integrations.changes.changed": "{by} cambió estos ajustes",
  "integrations.changes.setUnknown": "Un antiguo miembro guardó {name}",
  "integrations.changes.removedUnknown": "Un antiguo miembro eliminó {name}",
  "integrations.changes.changedUnknown":
    "Un antiguo miembro cambió estos ajustes",
  "integrations.secretsHonesty":
    "Isomux impide que los agentes lean los secretos guardados, pero esta oficina no tiene un muro firme entre los agentes y sus archivos o apps.",
  "integrations.office": "De toda la oficina",
  "integrations.officeWho": "Todos los agentes de la oficina",
  "integrations.officeWhoMember":
    "Todos los agentes de la oficina. Solo los propietarios pueden cambiar estas integraciones.",
  "integrations.personal": "Personales",
  "integrations.personalWhoSelf":
    "Los agentes que inicias. Una de aquí sustituye a la de toda la oficina con el mismo nombre.",
  "integrations.personalWhoMember":
    "Los agentes que inicia {member}. Una de aquí sustituye a la de toda la oficina con el mismo nombre.",
  "integrations.memberTitle": "Integraciones de {member}",
  "integrations.backToYours": "Volver a las tuyas",
  "integrations.picker": "De quién son las integraciones",
  "integrations.applies":
    "Los agentes de Claude y Codex reciben un cambio cuando inician una conversación nueva. Los agentes de OpenCode reciben los cambios de servidores MCP en su siguiente mensaje, los de claves de API cuando ninguno de ellos esté trabajando, y los demás cuando inician una conversación nueva.",
  "integrations.helpTip": "¿Qué significa esto?",
  "integrations.show": "Mostrar",
  "integrations.hide": "Ocultar",
  "integrations.remove": "Quitar",
  "integrations.moreOptions": "Más opciones",
  "integrations.actionFailed": "No se pudo hacer. Vuelve a intentarlo.",
  "integrations.dialog.edit.self": "Editar {name}",
  "integrations.dialog.edit.member": "Editar {name} de {member}",
  "integrations.dialog.edit.office": "Editar {name} de toda la oficina",
  "integrations.dialog.remove.self": "¿Quitar {name}?",
  "integrations.dialog.remove.member": "¿Quitar {name} de {member}?",
  "integrations.dialog.remove.office": "¿Quitar {name} de toda la oficina?",
  "integrations.requestSupport.providers":
    "¿Quieres soporte para otro proveedor de modelos?",
  "integrations.requestSupport.voice":
    "¿Quieres soporte para otro servicio de voz?",
  "integrations.requestSupport.pager":
    "¿Quieres soporte para otro sitio donde recibir avisos?",
  "integrations.requestSupport.messaging":
    "¿Quieres soporte para otra app de mensajería?",
  "integrations.requestSupport.button": "Solicitarlo",
  "integrations.status.connected": "Conectado",
  "integrations.status.pending": "Pendiente",
  "integrations.status.needsAuth": "Requiere inicio de sesión",
  "integrations.status.failed": "Error",
  "integrations.status.off": "Desactivado",
  "integrations.connectors.title":
    "De claude.ai, para los agentes de Claude en {account}",
  "integrations.connectors.titleNoAccount":
    "De claude.ai, para los agentes de Claude con este inicio de sesión",
  "integrations.connectors.hint":
    "Los agentes de Claude con esta cuenta también los reciben. <link>Gestiónalos en claude.ai</link>.",
  "integrations.connectors.unknown":
    "Isomux los muestra después de que un agente de Claude con esta cuenta haga un turno.",
  "integrations.connectors.pendingHelp":
    "Claude informa de sus conectores cuando empieza un turno, mientras algunos aún se conectan. Isomux vuelve a comprobarlo 10 segundos después.",
  "integrations.engineMcp.title": "Configurados en los archivos de Claude",
  "integrations.engineMcp.source":
    "Lo que informaron tus agentes de Claude, solo en las carpetas donde ha trabajado alguno.",
  "integrations.mcp.empty": "No hay servidores MCP.",
  "integrations.mcp.nameHint":
    "Los agentes ven este nombre, por ejemplo linear.",
  "integrations.mcp.url": "Dirección del servidor (URL)",
  "integrations.mcp.urlHint":
    "La documentación del servicio da esta dirección. Pon un token en Inicio de sesión, no en la dirección.",
  "integrations.mcp.auth": "Inicio de sesión",
  "integrations.mcp.authOauth": "Iniciar sesión en el servidor (OAuth)",
  "integrations.mcp.authToken": "Pegar un token",
  "integrations.mcp.authSaved": "Usar un secreto guardado",
  "integrations.mcp.authNone": "Ninguno",
  "integrations.mcp.token": "Token",
  "integrations.mcp.tokenGoesTo": "Isomux envía el token solo a {host}.",
  "integrations.mcp.tokenNoHost":
    "Escribe primero la dirección: Isomux envía el token solo a su host.",
  "integrations.mcp.tokenName": "Se guarda como",
  "integrations.mcp.tokenNameHint":
    "El token se guarda en la pestaña Secretos con este nombre.",
  "integrations.mcp.savedSecret": "Secreto",
  "integrations.mcp.pickSecret": "Elige un secreto",
  "integrations.mcp.oauthHint":
    "Al guardar, se abre una página de inicio de sesión del servicio. Los agentes de Claude, Codex y OpenCode reciben el acceso.",
  "integrations.mcp.clientHint":
    "Déjalos vacíos salvo que el servidor necesite un cliente que registraste en él.",
  "integrations.mcp.saveAndSignIn": "Guardar e iniciar sesión",
  "integrations.mcp.status.signedIn": "Sesión iniciada",
  "integrations.mcp.status.needsSignIn": "Requiere inicio de sesión",
  "integrations.mcp.status.token": "Token guardado",
  "integrations.mcp.status.none": "Sin inicio de sesión",
  "integrations.mcp.addHeading.self": "Añadir un servidor MCP",
  "integrations.mcp.addHeading.member": "Añadir un servidor MCP para {member}",
  "integrations.mcp.addHeading.office":
    "Añadir un servidor MCP para toda la oficina",
  "integrations.mcp.signedIn": "Sesión iniciada.",
  "integrations.providers.tabMember": "Personales: {member}",
  "integrations.providers.usedOne": "En uso por tus agentes de {engine}",
  "integrations.providers.usedOneMember":
    "En uso por los agentes de {engine} de {member}",
  "integrations.providers.usedBoth": "En uso por tus agentes de Claude y Codex",
  "integrations.providers.usedBothMember":
    "En uso por los agentes de Claude y Codex de {member}",
  "integrations.providers.needsOne":
    "Tus agentes de {engine} necesitan un inicio de sesión aquí",
  "integrations.providers.needsOneMember":
    "Los agentes de {engine} de {member} necesitan un inicio de sesión aquí",
  "integrations.providers.needsBoth":
    "Tus agentes de Claude y Codex necesitan un inicio de sesión aquí",
  "integrations.providers.needsBothMember":
    "Los agentes de Claude y Codex de {member} necesitan un inicio de sesión aquí",
  "integrations.providers.mixed":
    "En uso por tus agentes de {works}; {broken} necesita un inicio de sesión",
  "integrations.providers.mixedMember":
    "En uso por los agentes de {works} de {member}; {broken} necesita un inicio de sesión",
  "integrations.providers.notUsed":
    "No lo usan tus agentes de Claude ni de Codex",
  "integrations.providers.notUsedMember":
    "No lo usan los agentes de Claude ni de Codex de {member}",
  "integrations.providers.whoOffice":
    "Para todos los agentes de la oficina, salvo los de un miembro que tenga los suyos.",
  "integrations.providers.whoOfficeMember":
    "Para todos los agentes de la oficina, salvo los de un miembro que tenga los suyos. Solo los propietarios pueden cambiarlos.",
  "integrations.providers.whoSelf":
    "Para los agentes que inicias. Sustituyen a los de toda la oficina.",
  "integrations.providers.whoMember":
    "Para los agentes que inicia {member}. Inicia sesión con la cuenta de {member}, no con la tuya.",
  "integrations.providers.ownersOnly":
    "Solo los propietarios pueden cambiar esto.",
  "integrations.providers.opencode.pill.freeLimit": "Límite gratuito alcanzado",
  "integrations.providers.opencode.pill.keySet": "Clave configurada",
  "integrations.providers.opencode.pill.freeOnly": "Solo modelos gratuitos",
  "integrations.providers.opencode.pill.noKey": "Sin clave",
  "integrations.providers.opencode.free.title": "Modelos gratuitos",
  "integrations.providers.opencode.free.bundled":
    "Vienen con Isomux. No hace falta cuenta ni clave.",
  "integrations.providers.opencode.freeLimit.keyless":
    "Límite gratuito alcanzado {time}. Añade una clave.",
  "integrations.providers.opencode.freeLimit.keyed":
    "Límite gratis agotado {time}. Usa un modelo de pago.",
  "integrations.providers.opencode.paid.title": "Modelos de pago",
  "integrations.providers.opencode.key.none":
    "Necesitan una clave de OpenCode.",
  "integrations.providers.opencode.key.officeCard":
    "Los agentes sin clave propia usan esta.",
  "integrations.providers.opencode.key.member": "Tus agentes usan tu clave.",
  "integrations.providers.opencode.key.officeVariable":
    "Tus agentes usan la clave de la oficina.",
  "integrations.providers.opencode.key.office":
    "Tus agentes usan la clave de la oficina.",
  "integrations.providers.opencode.key.server":
    "Tus agentes usan la clave configurada en el servidor.",
  "integrations.providers.opencode.paidCount.one": "{count} modelo de pago",
  "integrations.providers.opencode.paidCount.other": "{count} modelos de pago",
  "integrations.providers.opencode.addKey": "Añadir clave",
  "integrations.providers.opencode.replaceKey": "Reemplazar clave",
  "integrations.providers.opencode.keyHeading.self": "Tu clave de OpenCode",
  "integrations.providers.opencode.keyHeading.member":
    "La clave de OpenCode de {member}",
  "integrations.providers.opencode.keyHeading.office":
    "La clave de OpenCode de toda la oficina",
  "integrations.providers.opencode.keyLabel": "Clave de API de OpenCode",
  "integrations.providers.opencode.google.title": "Google Gemini",
  "integrations.providers.opencode.google.text":
    "Añade tu clave de Gemini como la variable GEMINI_API_KEY. <link>Configúrala</link>",
  "integrations.providers.opencode.nvidia.title": "NVIDIA",
  "integrations.providers.opencode.nvidia.text":
    "Modelos gratuitos, con un límite de uso. Añade tu clave de NVIDIA como la variable NVIDIA_API_KEY. <link>Configúrala</link>",
  "integrations.providers.opencode.ownServer.title":
    "Tu propio servidor de modelos",
  "integrations.providers.opencode.ownServer.text":
    "Ejecuta modelos en un servidor tuyo, como Ollama. <link>Configúralo</link>",
  "integrations.providers.opencode.listed": "Disponibles ahora: {models}",
  "integrations.providers.opencode.listedNone": "Disponibles ahora: ninguno",
  "integrations.providers.opencode.freeLimit.about":
    "El límite gratuito de OpenCode es por red. Se restablece más adelante.",
  "integrations.providers.testSignedOut": "No hay sesión iniciada.",
  "integrations.connectionsFailed":
    "No se pudieron cargar los conectores de claude.ai ni los servidores configurados en los archivos de Claude.",
  "integrations.memberGone": "{member} ya no está en esta oficina.",
  "integrations.secrets.empty": "No hay secretos.",
  "integrations.secrets.add": "Añadir un secreto",
  "integrations.secrets.value": "Clave o token",
  "integrations.secrets.valuePlaceholder": "Pégalo aquí",
  "integrations.secrets.newValuePlaceholder": "Pega el valor nuevo",
  "integrations.secrets.nameHint":
    "Los agentes ven este nombre, por ejemplo MY_API_KEY.",
  "integrations.secrets.addresses": "Direcciones que pueden recibirlo",
  "integrations.secrets.addressesHint":
    "Las direcciones web del servicio, una por línea, como api.example.com. Isomux no envía la clave a ninguna otra dirección. Añade solo direcciones que sean del servicio.",
  "integrations.secrets.presetGoesTo": "Isomux lo envía solo a {service}.",
  "integrations.secrets.showAddresses": "Mostrar las direcciones",
  "integrations.secrets.hideAddresses": "Ocultar las direcciones",
  "integrations.secrets.howSent": "Cómo lo espera el servicio",
  "integrations.secrets.bearer": "Como token bearer (la mayoría de servicios)",
  "integrations.secrets.customHeader": "En una cabecera con otro nombre",
  "integrations.secrets.headerPlaceholder":
    "Nombre de la cabecera, como x-api-key",
  "integrations.secrets.presetSet": "{service} · guardado el {date}",
  "integrations.secrets.goesToSet": "Va a {hosts} · guardado el {date}",
  "integrations.secrets.goesTo": "Va a {hosts}",
  "integrations.secrets.apps": "Apps que pueden leerlo",
  "integrations.secrets.appsHint":
    "La app recibe el valor en su entorno y se reinicia cuando el secreto cambia.",
  "integrations.secrets.noApps": "No hay apps.",
  "integrations.secrets.readBy": "Leído por {apps}",
  "integrations.secrets.readBySet": "Leído por {apps} · guardado el {date}",
  "integrations.secrets.reachesNothing":
    "No va a ningún sitio. Añade una dirección o una app.",
  "integrations.secrets.saveNeedsTarget":
    "Para guardar, añade una dirección o una app.",
  "integrations.secrets.needsValue": "Falta el valor",
  "integrations.secrets.setValue": "Poner valor",
  "integrations.secrets.needsValueHint":
    "El valor se borró cuando se eliminó a este miembro.",
  "integrations.secrets.showFailed": "No se pudo mostrar el valor.",
  "integrations.secrets.reissueHint":
    "Los agentes reciben un sustituto nuevo y el anterior deja de funcionar.",
  "integrations.secrets.addHeading.self": "Añadir un secreto",
  "integrations.secrets.addHeading.member": "Añadir un secreto para {member}",
  "integrations.secrets.addHeading.office":
    "Añadir un secreto para toda la oficina",
  "integrations.secrets.replaceHeading.self": "Reemplazar el valor de {name}",
  "integrations.secrets.replaceHeading.member":
    "Reemplazar el valor de {name} de {member}",
  "integrations.secrets.replaceHeading.office":
    "Reemplazar el valor de {name} de toda la oficina",
  "integrations.secrets.reissueHeading.self": "Nuevo sustituto para {name}",
  "integrations.secrets.reissueHeading.member":
    "Nuevo sustituto para {name} de {member}",
  "integrations.secrets.reissueHeading.office":
    "Nuevo sustituto para {name} de toda la oficina",
  "integrations.variables.empty": "No hay variables.",
  "integrations.variables.looksLikeKey":
    "Los agentes pueden leer el valor de una variable. Si ningún agente necesita el valor real, guárdalo como secreto.",
  "integrations.variables.exists": "Ya existe una variable con este nombre.",
  "integrations.variables.addHeading.self": "Añadir una variable",
  "integrations.variables.addHeading.member":
    "Añadir una variable para {member}",
  "integrations.variables.addHeading.office":
    "Añadir una variable para toda la oficina",
  "integrations.variables.replaceHeading.self": "Reemplazar el valor de {name}",
  "integrations.variables.replaceHeading.member":
    "Reemplazar el valor de {name} de {member}",
  "integrations.variables.replaceHeading.office":
    "Reemplazar el valor de {name} de toda la oficina",

  "settings.signIn.scopeOffice":
    "Toda la oficina: inicia sesión para cada agente de esta oficina",
  "settings.signIn.scopePersonal":
    "Personal: inicia sesión para los agentes que creo",
  "settings.signIn.officeHint":
    "Esta conexión se usa para cada agente de la oficina salvo los que crea un miembro con su propio <link>inicio de sesión personal</link>.",
  "settings.signIn.personalHint": "Usa una cuenta aparte para tus agentes.",
  "settings.signIn.askOfficeOwner":
    "Pide a un propietario de la oficina que inicie sesión.",
  "settings.signIn.status": "Estado:",
  "settings.signIn.checking": "Comprobando la conexión…",
  "settings.signIn.waiting": "Esperando al proveedor…",
  "settings.signIn.connectedAs": "Conectado como {account}",
  "settings.signIn.connected": "Conectado",
  "settings.signIn.unavailable": "Conexión no disponible",
  "settings.signIn.notConnected": "Sin conectar",
  "settings.signIn.expired": "Caducada",
  "settings.signIn.expiredWas": "<mark>Caducada</mark> (era {account})",
  "settings.signIn.mayEnd":
    "Puede caducar el {date} o antes, salvo que Claude la haya ampliado.",
  "settings.signIn.apiKey": "Se usa una clave de API",
  "settings.signIn.apiKeyUse": "Usar una clave de API",
  "settings.signIn.apiKeyLabel": "Clave de API",
  "settings.signIn.apiKeyOffice":
    "Los agentes inician sesión con la clave de API de toda la oficina.",
  "settings.signIn.apiKeyPersonal":
    "Tus agentes inician sesión con tu clave de API.",
  "settings.signIn.apiKeyMember":
    "Los agentes de {member} inician sesión con su clave de API.",
  "settings.signIn.apiKeyRemove": "Quitar la clave de API",
  "settings.signIn.apiKeyInvalid":
    "Una clave de API tiene de 1 a 512 caracteres, sin espacios.",
  "settings.signIn.apiKeySaveFailed":
    "No se ha podido guardar la clave de API.",
  "settings.signIn.apiKeyRemoveFailed":
    "No se ha podido quitar la clave de API.",
  "settings.signIn.cloudBedrock": "Se usa Amazon Bedrock",
  "settings.signIn.cloudVertex": "Se usa Google Vertex AI",
  "settings.signIn.cloudOffice":
    "Los agentes se ejecutan en {cloud}, en {region}.",
  "settings.signIn.cloudPersonal":
    "Tus agentes se ejecutan en {cloud}, en {region}.",
  "settings.signIn.cloudMember":
    "Los agentes de {member} se ejecutan en {cloud}, en {region}.",
  "settings.signIn.cloudServer":
    "Los agentes se ejecutan en {cloud}, configurado en el entorno con el que se inicia Isomux.",
  "settings.signIn.cloudUseBedrock": "Usar Amazon Bedrock",
  "settings.signIn.cloudUseVertex": "Usar Google Vertex AI",
  "settings.signIn.cloudRemoveBedrock": "Quitar Bedrock",
  "settings.signIn.cloudRemoveVertex": "Quitar Vertex AI",
  "settings.signIn.cloudRegion": "Región",
  "settings.signIn.cloudProjectId": "ID del proyecto",
  "settings.signIn.cloudCredentials": "Credenciales",
  "settings.signIn.cloudBedrockApiKey": "Clave de API de Bedrock",
  "settings.signIn.cloudAccessKey": "Clave de acceso",
  "settings.signIn.cloudAccessKeyId": "ID de la clave de acceso",
  "settings.signIn.cloudSecretAccessKey": "Clave de acceso secreta",
  "settings.signIn.cloudMachineAws":
    "Sin clave: usar las credenciales de AWS de la máquina donde se ejecuta Isomux",
  "settings.signIn.cloudServiceAccount": "Clave de la cuenta de servicio",
  "settings.signIn.cloudServiceAccountJson":
    "Clave de la cuenta de servicio (JSON)",
  "settings.signIn.cloudMachineGoogle":
    "Sin clave: usar las credenciales de Google de la máquina donde se ejecuta Isomux",
  "settings.signIn.cloudInvalidBedrock": "Revisa la región y la clave.",
  "settings.signIn.cloudInvalidVertex":
    "Revisa el ID del proyecto, la región y la clave.",
  "settings.signIn.cloudSaveFailed":
    "No se ha podido guardar la configuración.",
  "settings.signIn.cloudRemoveFailed":
    "No se ha podido quitar la configuración.",
  "settings.signIn.cloudVariable":
    "<code>{name}</code> en Variables ya no elige una nube.",
  "settings.signIn.envKey.server":
    "Tus agentes usan <code>{name}</code> del entorno del servidor en lugar de un inicio de sesión.",
  "settings.signIn.envKey.officeVariable":
    "Tus agentes usan la variable <code>{name}</code> de toda la oficina en lugar de un inicio de sesión.",
  "settings.signIn.envKey.officeSecret":
    "Tus agentes usan el secreto <code>{name}</code> de toda la oficina en lugar de un inicio de sesión.",
  "settings.signIn.envKey.memberVariable":
    "Tus agentes usan tu variable personal <code>{name}</code> en lugar de un inicio de sesión.",
  "settings.signIn.envKey.memberSecret":
    "Tus agentes usan tu secreto personal <code>{name}</code> en lugar de un inicio de sesión.",
  "settings.signIn.startFailed":
    "No se ha podido iniciar sesión en {provider}.",
  "settings.signIn.submitFailed": "No se ha podido enviar el código de Claude.",
  "settings.signIn.cancelFailed":
    "No se ha podido cancelar el inicio de sesión.",
  "settings.signIn.queueHeldUnderMinute":
    "{name} está iniciando sesión en esta cuenta compartida de {provider}; empezó hace menos de un minuto.",
  "settings.signIn.queueHeldMinutes.one":
    "{name} está iniciando sesión en esta cuenta compartida de {provider}; empezó hace {count} minuto.",
  "settings.signIn.queueHeldMinutes.other":
    "{name} está iniciando sesión en esta cuenta compartida de {provider}; empezó hace {count} minutos.",
  "settings.signIn.cancelShared": "Cancelar este inicio de sesión",
  "settings.signIn.signOutFailed":
    "No se ha podido cerrar la sesión de {provider}.",
  "settings.signIn.externalWarning":
    "Esto cierra la sesión de {provider} en esta máquina, incluso fuera de la oficina.",
  "settings.signIn.directoryWarning":
    "Esto quita la sesión del directorio de cuentas que elegiste.",
  "settings.signIn.pasteCode": "Pega el código de Claude:",
  "settings.signIn.submitCode": "Enviar el código",
  "settings.signIn.cancelSignIn": "Cancelar el inicio de sesión",
  "settings.signIn.signingIn": "Iniciando sesión…",
  "settings.signIn.signIn": "Iniciar sesión",
  "settings.signIn.signInAgain": "Reconectar",
  "settings.signIn.codexHint":
    "Al iniciar sesión te damos un código de un solo uso para escribirlo en la página de OpenAI. La página se abre en una pestaña nueva; también la puedes abrir en cualquier otro dispositivo.",
  "settings.signIn.claudeHint":
    "Claude se abre en tu navegador. Cuando hayas iniciado sesión, pega el código aquí.",
  "settings.signIn.linkNotOpen": "¿No se ha abierto el enlace?",
  "settings.signIn.linkCopied": "Enlace copiado",
  "settings.signIn.copyLink": "Copiar el enlace de inicio de sesión",
  "settings.signIn.enterCode":
    "Escribe este código de un solo uso en la página de OpenAI:",
  "settings.signIn.signOutDialog": "Cerrar la sesión de {provider}",
  "settings.signIn.signingOut": "Cerrando la sesión…",
  "settings.signIn.confirmSignOut": "Confirmar el cierre de sesión",
  "settings.signIn.connectedStart":
    "Conectado. Empieza una conversación nueva para usar esta cuenta.",
  "settings.signIn.startConversation": "Empezar una conversación nueva",

  "settings.env.loadFailed": "No se han podido cargar las variables",
  "settings.env.saveFailed": "No se han podido guardar las variables",
  "settings.env.loadingVariables": "Cargando las variables…",
  "settings.env.variableName": "Nombre de la variable",
  "settings.env.valueLabel": "Valor de {name}",
  "settings.env.variable": "Variable",
  "settings.env.valuePlaceholder": "Valor",
  "settings.env.remove": "Quitar",
  "settings.env.add": "Añadir una variable",

  "settings.memberConnections.loadFailed":
    "No se han podido cargar las conexiones.",
  "settings.memberPins.title": "Fijados en la barra lateral",
  "settings.memberPins.empty": "Nada fijado",
  "settings.memberPins.memberTag": "Miembro",
  "settings.memberPins.moveUp": "Subir",
  "settings.memberPins.moveDown": "Bajar",
  "settings.memberPins.remove": "Quitar",
  "settings.memberPins.add": "Fijar un agente o miembro",
  "settings.memberApiTokens.title": "Tokens de API",
  "settings.memberApiTokens.hint":
    "Revoca un token para detenerlo en su próxima solicitud.",
  "dialogs.textarea.expand": "Ampliar {title}",
  "dialogs.textarea.escCollapse": "Esc para plegar",
  "dialogs.textarea.done": "Hecho",

  "dialogs.schedulePrompt.title": "Instrucciones de las programaciones",
  "dialogs.schedulePrompt.rulesHint":
    "(se añade al prompt de sistema de cada ejecución programada)",
  "dialogs.schedulePrompt.rulesPlaceholder":
    "p. ej. Escribe siempre los hallazgos en un archivo markdown. Sé conciso.",
  "dialogs.schedulePrompt.appliedNextRun":
    "Se aplica a la próxima ejecución; las que están en curso usan la copia que capturaron.",
  "dialogs.schedulePrompt.loadFailed":
    "No se pudieron cargar las instrucciones de las programaciones.",
  "common.field.engine": "Motor",
  "common.field.model": "Modelo",
  "common.field.effort": "Esfuerzo de razonamiento",
  "common.field.sandbox": "Sandbox",
  "common.field.permissionMode": "Modo de permisos",
  "common.field.approvalPolicy": "Política de aprobación",
  "common.field.workingDirectory": "Directorio de trabajo",

  "common.effort.minimal": "Mínimo",
  "common.effort.low": "Bajo",
  "common.effort.medium": "Medio",
  "common.effort.high": "Alto",
  "common.effort.xhigh": "Muy alto",
  "common.effort.max": "Máximo",
  "common.effort.ultra": "Ultra (solo Codex)",
  "common.effort.persistent": "Persistente",

  "common.permission.claudeBypass":
    "Omitir permisos (se aprueba todo automáticamente)",
  "common.permission.codexNever": "No preguntar nunca (solo el sandbox)",
  "common.sandbox.readOnly":
    "Solo lectura (el modelo puede leer, nunca escribir)",
  "common.sandbox.workspaceWrite":
    "Escritura en el espacio de trabajo (solo dentro del cwd)",
  "common.sandbox.dangerFullAccess": "Peligro: acceso total (sin sandbox)",

  "common.model.currentOption": "Modelo actual",
  "common.model.currentIs": "Modelo actual: {model}.",
  "common.model.checkFailed":
    "No se han podido comprobar los modelos disponibles. Vuelve a abrir este diálogo para intentarlo de nuevo.",
  "common.model.notOffered":
    "Esta cuenta no lo ofrece. Elige un modelo disponible.",
  "common.model.loading": "Cargando los modelos disponibles…",
  "common.model.startingOpenCode":
    "OpenCode se está iniciando. Cargando los modelos disponibles…",
  "common.model.noneConnected":
    "OpenCode no tiene modelos de ningún proveedor conectado para este entorno.",
  "common.model.selectConnected":
    "Elige un modelo de OpenCode conectado antes de guardar.",
  "common.model.loadFailed": "No se pudieron cargar los modelos",
  "common.model.openCodeListFailed":
    "OpenCode no ha podido listar sus modelos. Vuelve a abrir este diálogo.",
  "common.model.codexNotSignedIn":
    "No has iniciado sesión en Codex. Abre un agente de Codex y pulsa la tarjeta de inicio de sesión que emite, y luego vuelve a abrir este diálogo. (O selecciona «Usar una clave de API» debajo de Codex en Integraciones → Proveedores de modelos.)",
  "common.model.openCodeLoadFailed":
    "No se pudieron cargar los modelos de OpenCode{detail}. Vuelve a abrir este diálogo para intentarlo de nuevo.",
  "common.model.listLoadFailed":
    "No se pudo cargar la lista de modelos{detail}. Se muestra la lista de reserva - puede que algunas opciones no funcionen en tu cuenta.",

  "dialogs.schedule.titleNew": "Programación nueva",
  "dialogs.schedule.titleEdit": "Editar la programación",
  "dialogs.schedule.namePlaceholder": "Resumen diario",
  "dialogs.schedule.daily": "Cada día",
  "dialogs.schedule.weekly": "Cada semana",
  "dialogs.schedule.interval": "Cada N minutos",
  "dialogs.schedule.none": "Bajo demanda",
  "dialogs.schedule.monthly": "Cada mes",
  "dialogs.schedule.weekday.sunday": "Domingo",
  "dialogs.schedule.weekday.monday": "Lunes",
  "dialogs.schedule.weekday.tuesday": "Martes",
  "dialogs.schedule.weekday.wednesday": "Miércoles",
  "dialogs.schedule.weekday.thursday": "Jueves",
  "dialogs.schedule.weekday.friday": "Viernes",
  "dialogs.schedule.weekday.saturday": "Sábado",
  "dialogs.schedule.hour": "Hora (0-23)",
  "dialogs.schedule.minute": "Minuto (0-59)",
  "dialogs.schedule.intervalMinutes": "Intervalo (minutos, mínimo 5)",
  "dialogs.schedule.day": "Día del mes (1-31)",
  "dialogs.schedule.dayHint":
    "Los días 29 a 31 se ejecutan el último día de un mes más corto.",
  "dialogs.schedule.timeZone": "Hora de {zone}.",
  "dialogs.schedule.target": "Cada ejecución",
  "dialogs.schedule.targetSession": "Inicia una sesión nueva",
  "dialogs.schedule.targetAgent": "Envía un mensaje a un agente",
  "dialogs.schedule.targetCommand": "Ejecuta un comando",
  "dialogs.schedule.command": "Comando",
  "dialogs.schedule.commandHint":
    "Se ejecuta en el directorio de trabajo sin modelo. El agente recibe un mensaje solo cuando el comando imprime algo o falla.",
  "dialogs.schedule.commandEmpty": "El comando no puede estar vacío.",
  "dialogs.schedule.commandPrompt": "Prompt (opcional)",
  "dialogs.schedule.prompt": "Prompt",
  "dialogs.schedule.promptTitle": "Prompt de la programación",
  "dialogs.schedule.promptPlaceholder":
    'p. ej. "Resume lo que consiguió ayer cada agente."',
  "dialogs.schedule.promptEmpty": "El prompt no puede estar vacío.",
  "dialogs.schedule.permissionUnattended":
    "Permitir las herramientas del proyecto (sin supervisión)",
  "dialogs.schedule.permissionHintOpenCode":
    "Se permiten las herramientas de shell y de edición. Se deniegan la delegación y las preguntas.",
  "dialogs.schedule.permissionHint":
    "Las programaciones se ejecutan sin supervisión - los modos que piden aprobación humana no están disponibles.",
  "dialogs.schedule.enabled":
    "Activada (desmárcala para pausarla sin eliminarla)",
  "dialogs.schedule.create": "Crear",

  "dialogs.agent.titleSpawn": "Crear un agente nuevo",
  "dialogs.agent.titleEdit": "Ajustes del agente",
  "dialogs.agent.desk": "Escritorio #{desk}",
  "dialogs.agent.backRoom": "Trastienda",
  "dialogs.agent.moveToBackOf": "Trastienda de {room}",
  "dialogs.agent.engineBlurb.claude": "Funciona con tu cuenta de Claude Code.",
  "dialogs.agent.engineBlurb.codex": "Funciona con tu cuenta de ChatGPT.",
  "dialogs.agent.engineBlurb.opencode":
    "Funciona con los modelos configurados a través de OpenCode.",
  "dialogs.agent.engineNeedsLinux": "Necesita un servidor Linux.",
  "dialogs.agent.engineSwitchHint":
    "Cambiar a {engine} empieza una conversación nueva, y el agente le traspasa su trabajo.",
  "dialogs.agent.templateHint":
    "Las plantillas rellenan los campos de abajo. Puedes editar todas las sugerencias.",
  "dialogs.agent.blank": "En blanco",
  "dialogs.agent.blankHint": "Configura el agente tú mismo.",
  "dialogs.agent.randomize": "Elegir al azar",
  "dialogs.agent.voice": "Voz",
  "dialogs.agent.voice.none": "Predeterminada ({voice})",
  "dialogs.agent.voice.hint": "La predeterminada es la voz de {place}.",
  "dialogs.agent.voice.sample": "Reproducir muestra",
  "dialogs.agent.voice.sampleText": "Hola, soy {name}. Así sueno.",
  "dialogs.agent.skin": "Piel",
  "dialogs.agent.shirt": "Camiseta",
  "dialogs.agent.hairColor": "Color del pelo",
  "dialogs.agent.hairStyle": "Peinado",
  "dialogs.agent.head": "Cabeza",
  "dialogs.agent.head.human": "Humana",
  "dialogs.agent.animal.cat": "Gato",
  "dialogs.agent.animal.dog": "Perro",
  "dialogs.agent.animal.fox": "Zorro",
  "dialogs.agent.animal.bear": "Oso",
  "dialogs.agent.animal.rabbit": "Conejo",
  "dialogs.agent.animal.panda": "Panda",
  "dialogs.agent.animal.mouse": "Ratón",
  "dialogs.agent.animal.pig": "Cerdo",
  "dialogs.agent.animal.raccoon": "Mapache",
  "dialogs.agent.animal.owl": "Búho",
  "dialogs.agent.animal.koala": "Koala",
  "dialogs.agent.animal.penguin": "Pingüino",
  "dialogs.agent.costume": "Disfraz",
  "dialogs.agent.costume.none": "Ninguno",
  "dialogs.agent.costume.doctor": "Médico",
  "dialogs.agent.costume.police": "Policía",
  "dialogs.agent.costume.firefighter": "Bombero",
  "dialogs.agent.costume.chef": "Chef",
  "dialogs.agent.costume.construction": "Trabajador de la construcción",
  "dialogs.agent.costume.astronaut": "Astronauta",
  "dialogs.agent.hat": "Gorro",
  "dialogs.agent.beard": "Barba",
  "dialogs.agent.accessory": "Accesorio",
  "dialogs.agent.hairStyle.short": "Corto",
  "dialogs.agent.hairStyle.long": "Largo",
  "dialogs.agent.hairStyle.ponytail": "Coleta",
  "dialogs.agent.hairStyle.bun": "Moño",
  "dialogs.agent.hairStyle.pigtails": "Coletas",
  "dialogs.agent.hairStyle.curly": "Rizado",
  "dialogs.agent.hairStyle.bald": "Calvo",
  "dialogs.agent.hat.none": "Ninguno",
  "dialogs.agent.hat.cap": "Gorra",
  "dialogs.agent.hat.beanie": "Gorro de lana",
  "dialogs.agent.hat.bow": "Lazo",
  "dialogs.agent.hat.headband": "Cinta",
  "dialogs.agent.accessory.none": "Ninguno",
  "dialogs.agent.accessory.glasses": "Gafas",
  "dialogs.agent.accessory.headphones": "Auriculares",
  "dialogs.agent.accessory.bowTie": "Pajarita",
  "dialogs.agent.accessory.tie": "Corbata",
  "dialogs.agent.accessory.earrings": "Pendientes",
  "dialogs.agent.beard.none": "Ninguna",
  "dialogs.agent.beard.stubble": "Incipiente",
  "dialogs.agent.beard.full": "Poblada",
  "dialogs.agent.beard.goatee": "Perilla",
  "dialogs.agent.beard.mustache": "Bigote",
  "dialogs.agent.recent": "Recientes",
  "dialogs.agent.manager": "Responsable",
  "dialogs.agent.managerTitle":
    "Solo un propietario de la oficina puede cambiar el responsable.",
  "dialogs.agent.managerRestart":
    "Al guardar empieza una conversación nueva, y el agente le traspasa su trabajo.",
  "dialogs.agent.managerNoRoomAccess": "{name} no tiene acceso a esta sala.",
  "dialogs.agent.managerNoUser": "(sin miembro asignado)",
  "dialogs.agent.managerUnowned": "(sin propietario)",
  "dialogs.agent.managerHint":
    "El agente usa las conexiones a proveedores y las variables personales de este miembro. Las aplicaciones que creó también pasan a este miembro, sin los secretos personales del responsable anterior. Consulta la página Integraciones.",
  "dialogs.agent.privileged": "Acceso de operador con privilegios",
  "dialogs.agent.privilegedHint":
    "Permite a este agente actuar por ti en toda la oficina: editar, mover y eliminar otros agentes y dirigir sus conversaciones, gestionar salas, programaciones e integraciones, y publicar en el chat de miembros. Si eres propietario de la oficina, también puede añadir miembros y cambiar la configuración de la oficina. Actúa como sí mismo, con tu acceso.",
  "dialogs.agent.privilegedRestart":
    "Al guardar se reinicia la sesión del agente.",
  "dialogs.agent.access": "Acceso",
  "dialogs.agent.access.chat": "Chat",
  "dialogs.agent.access.office": "Oficina",
  "dialogs.agent.access.folder": "Carpeta",
  "dialogs.agent.access.web": "Web",
  "dialogs.agent.access.standard": "Estándar",
  "dialogs.agent.access.privileged": "Privilegiado",
  "dialogs.agent.access.chatHint":
    "Sin herramientas. Solo responde en su chat.",
  "dialogs.agent.access.officeHint":
    "Sin terminal ni archivos. Puede enviar mensajes a agentes, trabajar en tareas y abrir peticiones.",
  "dialogs.agent.access.folderHint":
    "Oficina, más archivos solo en su propia carpeta.",
  "dialogs.agent.access.webHint":
    "Carpeta, más búsqueda y descarga web. Una página web puede pedirle que envíe lo que lee.",
  "dialogs.agent.access.standardHint":
    "Una terminal y todas las herramientas de su motor.",
  "dialogs.agent.access.boundaryNote":
    "Con una terminal, un agente puede leer los tokens de oficina de otros agentes. Solo Chat, Oficina, Carpeta y Web limitan lo que puede alcanzar.",
  "dialogs.agent.access.engineCannot":
    "Aún no disponible para este motor o modelo",
  "dialogs.agent.access.codexModelCannot":
    "{model} no puede funcionar por debajo de Estándar. Elige otro modelo.",
  "dialogs.agent.access.codexNoModel":
    "Esta cuenta no tiene ningún modelo de Codex que funcione por debajo de Estándar. Usa una clave de API de OpenAI, Claude u OpenCode.",
  "dialogs.agent.access.roomHasNoFolder": "Esta sala no tiene carpeta",
  "dialogs.agent.roomFolderOnly":
    "Tus agentes trabajan en la carpeta de su sala.",
  "dialogs.agent.access.aboveCeiling":
    "Por encima del nivel de agente más alto del paquete de permisos del responsable",
  "dialogs.agent.autoHandoff": "Traspaso automático",
  "dialogs.agent.autoHandoffHint":
    "Cuando el contexto se llena, el agente escribe un resumen y continúa en una sesión nueva. El chat se vacía.",
  "dialogs.agent.autoHandoffTokens": "Traspasar al llegar a {input}k tokens",
  "dialogs.agent.autoHandoffTokensHint":
    "Un número más bajo consume menos de tu plan.",
  "dialogs.agent.autoHandoffTokensError":
    "Introduce un número de {min} a {max}.",
  "dialogs.agent.permission.ask": "Preguntar",
  "dialogs.agent.permission.bypassAll": "Omitir todos los permisos",
  "dialogs.agent.permission.bypassHint":
    "Las comprobaciones de seguridad de Isomux siguen activas en este modo.",
  "dialogs.agent.permission.codexUntrusted":
    "No fiable (preguntar en cada herramienta)",
  "dialogs.agent.permission.codexOnRequest":
    "A petición (el modelo pregunta cuando lo necesita)",
  "dialogs.agent.permission.claudeAuto":
    "Auto (un clasificador aprueba las acciones seguras)",
  "dialogs.agent.permission.claudeDefault": "Por defecto (preguntar para todo)",
  "dialogs.agent.permission.claudeAcceptEdits":
    "Aceptar ediciones (aprobar los cambios en archivos)",
  "dialogs.agent.modelTier.free":
    "Gratis (el proveedor puede usar el tráfico para entrenar)",
  "dialogs.agent.modelTier.payg": "Pago por uso (créditos de OpenCode)",
  "dialogs.agent.modelTier.subscription": "Suscripción (OpenCode Go)",
  "dialogs.agent.memoryHint":
    "(hechos duraderos de este agente; líneas en bruto; {size} / {cap})",
  "dialogs.agent.memoryTitle": "Memoria del agente",
  "dialogs.agent.memoryPlaceholder":
    "Alguna memoria relevante para este agente",
  "dialogs.agent.group.template": "Plantilla",
  "dialogs.agent.group.identity": "Identidad",
  "common.instructionsAndMemory": "Instrucciones y memoria",
  "dialogs.agent.spawnPreviewHint":
    "El ID del agente se asignará al crearlo. Esta vista previa usa «new-agent».",
  "dialogs.agent.cwdHint": "La carpeta donde el agente empieza a trabajar.",
  "dialogs.agent.cwdHintWithShell":
    "La carpeta donde el agente empieza a trabajar. El agente también puede acceder a archivos fuera de esta carpeta.",
  "dialogs.agent.memoryStartsEmpty": "La memoria empieza vacía.",
  "dialogs.agent.group.engine": "Modelo y comportamiento",
  "dialogs.agent.group.workspace": "Espacio de trabajo",
  "dialogs.agent.group.access": "Acceso y ubicación",
  "dialogs.agent.group.restore": "Restaurar",
  "dialogs.agent.optional": "(opcional)",
  "dialogs.agent.customInstructionsHint":
    "Prompt de sistema personal para este agente.",
  "dialogs.agent.showSystemPrompt": "Mostrar el prompt de sistema completo",
  "dialogs.agent.systemPromptTitle": "Prompt de sistema completo",
  "dialogs.agent.systemPromptLoadFailed":
    "No se pudo cargar el prompt de sistema.",
  "dialogs.agent.cronjobPromptTitle": "Prompt de la programación",
  "dialogs.agent.showCronjobPrompt": "Mostrar prompt de la programación",
  "dialogs.agent.helpTitle": "Ayuda",
  "dialogs.agent.showHelp": "Mostrar ayuda",
  "dialogs.agent.customInstructionsPlaceholder":
    'p. ej. "Eres un especialista en backend. Escribe siempre tests."',
  "dialogs.agent.revive": "Reactivar un agente detenido",
  "dialogs.agent.reviving": "Reactivando…",
  "dialogs.agent.reviveFailed": "No se pudo reactivar",
  "dialogs.agent.moveToRoom": "Mover a la sala",
  "dialogs.agent.invalidDirectory": "Directorio no válido",
  "dialogs.agent.chooseAnotherFolder": "Elige otro directorio de trabajo.",
  "dialogs.agent.staleInstructions":
    "Las instrucciones han cambiado desde que abriste esto - vuelve a abrir el diálogo para editar la versión más reciente.",
  "dialogs.agent.spawn": "Crear",

  "templates.moneyPlanner.label": "Planificador de finanzas",
  "templates.moneyPlanner.description":
    "Planifica gastos, ahorro, objetivos y decisiones financieras.",
  "templates.sideProjectBuilder.label": "Creador de proyectos paralelos",
  "templates.sideProjectBuilder.description":
    "Convierte una idea vaga en un producto pequeño que llega a publicarse.",
  "templates.healthNavigator.label": "Guía de salud",
  "templates.healthNavigator.description":
    "Organiza la información de salud y prepara las consultas.",
  "templates.lifeCoach.label": "Coach de vida",
  "templates.lifeCoach.description":
    "Aclara objetivos, elige los siguientes pasos y revisa el progreso.",
  "templates.researchAnalyst.label": "Analista de investigación",
  "templates.researchAnalyst.description":
    "Investiga preguntas y produce informes listos para decidir.",
  "templates.personalSiteBuilder.label": "Creador de sitios personales",
  "templates.personalSiteBuilder.description":
    "Diseña, construye y publica un sitio web personal.",
  "templates.cityGuide.label": "Guía de la ciudad",
  "templates.cityGuide.description":
    "Descubre lugares y planifica según cómo exploras.",
  "templates.todoListAssistant.label": "Asistente de tareas pendientes",
  "templates.todoListAssistant.description":
    "Convierte los compromisos en un sistema personal que sigue siendo útil.",
  "templates.codeReviewer.label": "Revisor de código",
  "templates.codeReviewer.description":
    "Encuentra los defectos que importan y explica soluciones precisas.",
  "templates.relationshipAdvisor.label": "Consejero de relaciones",
  "templates.relationshipAdvisor.description":
    "Piensa a fondo la comunicación, las necesidades y los siguientes pasos.",
  "templates.jobSearchCoach.label": "Coach de búsqueda de empleo",
  "templates.jobSearchCoach.description":
    "Enfoca la búsqueda y mejora las candidaturas y las entrevistas.",
  "templates.tripPlanner.label": "Planificador de viajes",
  "templates.tripPlanner.description":
    "Construye viajes prácticos según tus intereses y tus límites.",
  // The API-call card (S5): what an agent's curl against the isomux API
  // did, in one line. A route's static label and the parameter-aware
  // sentence for the same call share a key when their English matches.
  "apiCall.membersChat.read": "Leer el chat de miembros",
  "apiCall.membersChat.post": "Publicar en el chat de miembros",
  "apiCall.membersChat.edit": "Editar un mensaje del chat de miembros",
  "apiCall.membersChat.delete": "Eliminar un mensaje del chat de miembros",
  "apiCall.membersChat.markRead": "Marcar el chat de miembros como leído",
  "apiCall.roomChat.read": "Leer chat de sala",
  "apiCall.roomChat.post": "Publicar en chat de sala",
  "apiCall.roomChat.pin": "Fijar en chat de sala",
  "apiCall.roomChat.thumbsUp": "Pulgar arriba en chat de sala",
  "apiCall.roomChat.edit": "Editar mensaje del chat de sala",
  "apiCall.roomChat.delete": "Eliminar mensaje del chat de sala",
  "apiCall.roomChat.markRead": "Marcar chat de sala como leído",
  "apiCall.roomChat.upload": "Subir un archivo al chat de sala",
  "apiCall.roomChat.getFile": "Abrir un archivo del chat de sala",
  "apiCall.memberDms.list": "Listar chats 1:1",
  "apiCall.memberDms.read": "Leer un chat 1:1",
  "apiCall.memberDms.post": "Publicar en un chat 1:1",
  "apiCall.memberDms.thumbsUp": "Marcar me gusta en un chat 1:1",
  "apiCall.memberDms.edit": "Editar un mensaje de un chat 1:1",
  "apiCall.memberDms.delete": "Eliminar un mensaje de un chat 1:1",
  "apiCall.memberDms.markRead": "Marcar un chat 1:1 como leído",
  "apiCall.memberDms.upload": "Subir un archivo al chat de un miembro",
  "apiCall.memberDms.getFile": "Abrir un archivo del chat de un miembro",
  "apiCall.tasks.list": "Listar tareas",
  "apiCall.tasks.create": "Crear tarea",
  "apiCall.tasks.claim": "Reclamar tarea",
  "apiCall.tasks.complete": "Completar tarea",
  "apiCall.tasks.update": "Actualizar tarea",
  "apiCall.tasks.delete": "Eliminar tarea",
  "apiCall.pager.list": "Listar avisos",
  "apiCall.pager.get": "Leer aviso",
  "apiCall.pager.raise": "Enviar aviso",
  "apiCall.pager.ack": "Confirmar aviso",
  "apiCall.pager.resolve": "Resolver aviso",
  "apiCall.asks.create": "Crear petición",
  "apiCall.asks.list": "Listar peticiones",
  "apiCall.asks.get": "Consultar petición",
  "apiCall.asks.getFile": "Leer archivo de la petición",
  "apiCall.asks.history": "Consultar peticiones pasadas",
  "apiCall.asks.events": "Consultar el registro de peticiones",
  "apiCall.asks.edit": "Editar petición",
  "apiCall.asks.delete": "Eliminar petición",
  "asks.title": "Peticiones",
  "asks.reply": "Responder",
  "asks.dismiss": "Descartar",
  "asks.googleAsks": "Google pregunta antes de enviar:",
  "asks.replyDefault": "hecho",
  "asks.recommended": "Recomendada",
  "asks.link": "Petición",
  "asks.openLink": "Abrir {page}",
  "asks.openSite": "Abrir {site}",
  "asks.fromApp": "De la app {app}",
  "asks.fromOffice": "De {name}",
  "asks.renewLink.button": "Volver a activar",
  "asks.renewLink.failed": "No se ha podido volver a activar el enlace.",
  "asks.unknownEmail.address": "Dirección escrita: {email}",
  "asks.unknownEmail.create": "Crear miembro",
  "asks.unknownEmail.add": "Añadir a un miembro",
  "asks.discuss": "Comentar en el chat",
  "asks.copyId": "Copiar el ID de la petición",
  "asks.idCopied": "¡Copiado!",
  "asks.simplifyPending": "Esperando a que el agente reescriba esta petición.",
  "asks.simplifyRequested": "Simplificación pedida",
  "asks.simplifyUndone": "Simplificación retirada",
  "asks.rewriteRequested": "Reescritura pedida: {text}",
  "asks.tag.dismiss": "Descartar",
  "asks.tag.postpone": "Aplazar",
  "asks.tag.rewrite": "Reescribir",
  "asks.removeTag": "Quitar la etiqueta",
  "asks.suggest.file": "Convertir en tarea",
  "asks.suggest.circleBack": "Volver a preguntar:",
  "asks.suggest.simplify": "Acorta y simplifica",
  "asks.suggest.context": "Más contexto",
  "asks.suggest.visuals": "Usa elementos visuales",
  "asks.suggest.answer": "Responde a esto:",
  "asks.automateAs.reply": "Responder y automatizar",
  "asks.automateAs.dismiss": "Descartar y automatizar",
  "asks.automateAs.postpone": "Aplazar y automatizar",
  "asks.automateAs.rewrite": "Reescribir y automatizar",
  "asks.automate.title": "Automatizar peticiones como esta",
  "asks.automate.guide":
    "Pide al agente que gestione automáticamente las peticiones similares. Explica qué peticiones cuentan como «similares» y qué proceso de decisión debe seguir.\n\nEl agente gestiona primero esta petición y luego propone una regla en esta petición para que la apruebes.",
  "asks.automate.close": "Cerrar",
  "asks.automate.box": "Regla para peticiones como esta",
  "asks.automateLine": "Automatizar peticiones como esta: {rule}",
  "asks.automateLineBare": "Automatizar peticiones como esta",
  "asks.rule.writing": "Esperando a que el agente proponga la regla.",
  "asks.rule.changing": "Esperando a que el agente cambie la regla.",
  "asks.update.updating": "Actualizando",
  "asks.update.stalled": "Aún sin actualizar",
  "asks.update.stalledDetail": "Puede que el chat del agente diga por qué.",
  "asks.rule.changeBox": "Qué cambiar en la regla",
  "asks.rule.change": "Cambiar",
  "asks.rule.decline": "No guardar",
  "asks.rule.changeAsked": "Cambio de la regla pedido: {text}",
  "asks.rule.declined": "Regla no guardada",
  "asks.rule.declinedReason": "Regla no guardada: {reason}",
  "asks.rule.saved": "Regla guardada: {rule}",
  "asks.ruleOffer": "Regla sugerida para {where}:",
  "asks.ruleWhere.agent": "las instrucciones de {agent}",
  "asks.ruleWhere.room": "las instrucciones de la sala {room}",
  "asks.ruleWhere.member": "las instrucciones de {member}",
  "asks.ruleWhere.yours": "tus instrucciones",
  "asks.ruleSave.reply": "Responder y guardar regla",
  "asks.ruleSave.dismiss": "Descartar y guardar regla",
  "asks.ruleSave.postpone": "Aplazar y guardar regla",
  "asks.ruleChangeOpen": "Cambiar regla",
  "asks.rewriteHint": "Reescribir deja la petición abierta.",
  "asks.textReplaced": "Texto reemplazado.",
  "asks.postponed": "Aplazada",
  "asks.postponedNote": "Aplazada: {note}",
  "asks.showOriginal": "Mostrar el original",
  "asks.hideOriginal": "Ocultar el original",
  "asks.aboutPrefix": 'Sobre tu petición "{question}": ',
  "asks.dismissed": "Descartada",
  "asks.dismissedReason": "Descartada: {reason}",
  "asks.filedAsTask": "Convertida en tarea {task}",
  "asks.filedAsTaskNote": "Convertida en tarea {task}: {note}",
  "asks.replied": "Respondida: {reply}",
  "asks.filedAsTaskPending": "Convertida en tarea",
  "asks.filedAsTaskPendingNote": "Convertida en tarea: {note}",
  "asks.undo": "Deshacer",
  "asks.sendNow": "Enviar ahora",
  "asks.page.ringing": "Avisando",
  "asks.page.acked": "Confirmado",
  "asks.page.ackedBy": "Confirmado por {name}",
  "asks.page.ack": "Confirmar",
  "asks.page.ackTitle": "Detén los avisos. La petición sigue abierta.",
  "asks.badge.one": "{count} petición",
  "asks.badge.other": "{count} peticiones",
  "asks.answerFailed": "No enviado. {error}",
  "asks.answerWaits":
    "No hay conexión con tu oficina. Tu respuesta se enviará cuando vuelva.",
  "asks.empty": "No hay peticiones abiertas.",
  "asks.agentItem.permission": "Esperando un permiso",
  "asks.agentItem.failed": "Falló",
  "asks.agentItem.openChat": "Abrir el chat",
  "asks.agentItem.dismissFailed": "No se ocultó. Inténtalo de nuevo.",
  "asks.loadFailed": "No se pudieron cargar las peticiones.",
  "asks.retry": "Reintentar",
  "asks.sort": "Ordenar",
  "asks.sortAgent": "Ordenar por agente",
  "asks.sortRoom": "Ordenar por sala",
  "asks.sortPriority": "Ordenar por prioridad",
  "asks.sortAge": "Ordenar por antigüedad",
  "asks.sortDir": "Orden",
  "asks.oldestFirst": "Las más antiguas primero",
  "asks.newestFirst": "Las más nuevas primero",
  "asks.p0First": "P0 primero",
  "asks.p4First": "P4 primero",
  "asks.roomOrder": "Orden de las salas",
  "asks.roomReverse": "Orden inverso de las salas",
  "asks.filteredEmpty": "Ninguna petición abierta coincide con estos filtros.",
  "asks.showAll": "Mostrar todo",
  "asks.member": "Miembro",
  "asks.memberMine": "Yo",
  "asks.memberAll": "Todos los miembros",
  "asks.agentAll": "Todos los agentes",
  "asks.forMember": "Para {member}",
  "asks.alsoFor": "También para {members}",
  "asks.forRoom": "Para todos en {room}",
  "asks.chip": "petición: {words}",
  "asks.openAsk": "Abrir la petición {id}",
  "asks.action.apply": "Aplicar",
  "asks.action.button.signInLink": "Crear enlace",
  "asks.action.button.memberEmail": "Definir correo",
  "asks.action.button.memberEmailRemove": "Eliminar correo",
  "asks.action.button.apiToken": "Crear el token",
  "asks.action.button.memberSessions": "Cerrar sesión en todas partes",
  "asks.action.button.sessionRevoke": "Revocar la sesión",
  "asks.action.button.signInLinksRevoke": "Revocar los enlaces",
  "asks.action.button.apiTokenRevoke": "Revocar el token",
  "asks.action.button.secretDelete": "Eliminar el secreto",
  "asks.action.button.routeDelete": "Desconectar el chat",
  "asks.action.button.pushOff": "Desactivar",
  "asks.action.button.roomGrant": "Dar acceso",
  "asks.action.button.roomRemove": "Quitar el acceso",
  "asks.action.button.makeOwner": "Hacer propietario",
  "asks.action.button.makeMember": "Hacer miembro",
  "asks.action.button.companyAccountRemove": "Desconectar cuenta de empresa",
  "asks.action.button.memberRemove": "Quitar el miembro",
  "asks.action.button.memberRestore": "Restaurar el miembro",
  "asks.action.button.memberPurge": "Borrar el miembro",
  "asks.action.button.osUserOn": "Activar el usuario del sistema",
  "asks.action.button.osUserOff": "Desactivar el usuario del sistema",
  "asks.action.button.instructionsLine": "Añadir la línea",
  "asks.step.officeServer": "Oficina",
  "asks.step.others": "Solo {member} puede hacer este paso.",
  "asks.step.othersUnknown":
    "Solo el miembro de esta petición puede hacer este paso.",
  "asks.action.self": "Es el agente que lo pide.",
  "asks.action.gone": "Ya no puedes acceder a este agente.",
  "asks.action.whatsappNoMatch":
    "Ningún chat de WhatsApp coincide con {name}. Dile al agente el número de teléfono del contacto.",
  "asks.action.whatsappManager":
    "{member} gestiona este agente. Los miembros que pueden abrirlo pueden leer este chat.",
  "asks.action.whatsappOtherMember":
    "Solo {member} puede elegir el chat y aplicar.",
  "asks.action.discordNoMatch":
    "Ninguno de tus bots de Discord ve un lugar que coincida con {name}.",
  "asks.action.discordPlacePrompt": "Elige un lugar",
  "asks.action.discordManager":
    "{member} gestiona este agente. Los miembros que pueden abrirlo pueden leer los mensajes de este lugar.",
  "asks.action.discordOtherMember":
    "Solo {member} puede elegir el lugar y aplicar.",
  "asks.action.telegramNoMatch":
    "Tu bot de Telegram no ha visto ningún chat que coincida con {name}. Primero escribe al bot en ese chat.",
  "asks.action.telegramChatPrompt": "Elige un chat",
  "asks.action.telegramManager":
    "{member} gestiona este agente. Los miembros que pueden abrirlo pueden leer los mensajes de este chat.",
  "asks.action.telegramOtherMember":
    "Solo {member} puede elegir el chat y aplicar.",
  "asks.action.routeName": "{app}: {name}",
  "asks.action.routeGone": "Este chat ya no está conectado.",
  "asks.action.routeUnread": "No se pudo cargar este chat.",
  "asks.action.routeDeleteHint": "{agent} ya no podrá leer ni escribir ahí.",
  "asks.action.routesLost": "También desconecta estos chats: {routes}.",
  "asks.action.routesLostUnread": "También desconecta todos sus chats.",
  "asks.action.providerSignIn": "Inicio de sesión",
  "asks.action.providerCloud": "Bedrock o Vertex AI",
  "asks.action.providerNext.signIn":
    "Después, tus agentes de {provider} usarán tu inicio de sesión.",
  "asks.action.providerNext.key":
    "Después, tus agentes de {provider} usarán tu clave de API.",
  "asks.action.providerNext.cloud":
    "Después, tus agentes de {provider} usarán tu configuración de Bedrock o Vertex AI.",
  "asks.action.providerNext.officeSignIn":
    "Después, tus agentes de {provider} usarán el inicio de sesión de la oficina.",
  "asks.action.providerNext.officeKey":
    "Después, tus agentes de {provider} usarán la clave de API de la oficina.",
  "asks.action.providerNext.officeCloud":
    "Después, tus agentes de {provider} usarán la configuración de Bedrock o Vertex AI de la oficina.",
  "asks.action.providerNext.variable":
    "Después, tus agentes de {provider} usarán la clave de API de Variables o Secretos.",
  "asks.action.providerUnused": "Tus agentes no lo usan ahora.",
  "asks.action.providerNone":
    "Después, tus agentes de {provider} dejarán de funcionar hasta que inicies sesión de nuevo.",
  "asks.action.providerUnknown":
    "No se pudo comprobar qué usarán después tus agentes de {provider}.",
  "asks.action.providerOthers":
    "Los agentes de otros miembros que lo usan pueden dejar de funcionar.",
  "asks.action.pushPrompt": "Elige un dispositivo",
  "asks.action.pushNoMatch": "Ninguno de tus dispositivos coincide con {name}.",
  "asks.action.pushUnread": "No se pudieron leer tus dispositivos.",
  "asks.action.roomTabs": "Tus pestañas de salas",
  "asks.action.roomTabsGone":
    "Estas salas ya no están en tu barra de pestañas.",
  "asks.action.routeOtherMember": "Solo {member} puede aplicar.",
  "asks.action.emailSignInOff":
    "Los códigos por correo dejan de funcionar. Los dispositivos con la sesión iniciada la mantienen.",
  "asks.action.mailCheck":
    "Si un valor es incorrecto, la oficina no puede enviar correo. Después del cambio, envía un correo de prueba en Ajustes → Oficina → Correo.",
  "asks.action.mailRemove":
    "No se envían códigos ni enlaces de inicio de sesión por correo hasta que vuelvas a configurar el correo desde el principio.",
  "asks.action.companyOnlyOff":
    "Los miembros sin cuenta de empresa pueden volver a iniciar sesión con enlaces y códigos por correo.",
  "asks.action.companyNone": "Ninguno",
  "asks.action.companyOwnersGroup": "Grupo de propietarios",
  "asks.action.companyOwnersGroupNote":
    "Las personas del grupo de propietarios pasan a ser propietarias.",
  "asks.action.companyNewRooms": "Salas de los miembros nuevos",
  "asks.action.companyNewAccess": "Acceso de los miembros nuevos",
  "asks.action.companyGroupsAdded": "Grupos añadidos: {names}",
  "asks.action.companyGroupsRemoved": "Grupos quitados: {names}",
  "asks.action.companyRoomsAdded": "Salas añadidas: {names}",
  "asks.action.companyRoomsRemoved": "Salas quitadas: {names}",
  "asks.action.companyDisconnect":
    "Tu proveedor ya no decide si {name} puede entrar. Inicia sesión con enlaces y códigos por correo.",
  "asks.action.companyDisconnectYou":
    "Tu proveedor ya no decide si puedes entrar. Inicias sesión con enlaces y códigos por correo.",
  "asks.action.companyMarkNoAccount":
    "{name} no tiene ninguna cuenta de empresa conectada. Inicia sesión con enlaces y códigos por correo, y tu proveedor no decide si puede entrar.",
  "asks.action.companyMarkNoAccountYou":
    "No tienes ninguna cuenta de empresa conectada. Inicias sesión con enlaces y códigos por correo, y tu proveedor no decide si puedes entrar.",
  "asks.action.companyDraft":
    "El proveedor tiene valores nuevos que no están en uso. Primero úsalos o descártalos en Ajustes → Oficina → Inicio de sesión.",
  "asks.action.companyDraftOff":
    "El proveedor tiene valores nuevos que no están en uso. Para usarlos, activa el inicio de sesión de empresa en Ajustes → Oficina → Inicio de sesión.",
  "asks.action.companyAutoOff":
    "Las personas nuevas esperan en Ajustes → Oficina → Inicio de sesión hasta que un propietario las deje entrar.",
  "asks.action.companyOwnersToo":
    "Quienes están en él también deben estar en un grupo que pueda iniciar sesión.",
  "asks.action.companyChanged":
    "Estos ajustes han cambiado. La tarjeta muestra ahora los nuevos.",
  "asks.action.browserMembers": "Miembros que eliges",
  "asks.action.browserAgentsNow": "Agentes: {agents}",
  "asks.action.browserOthers":
    "Los agentes de otros miembros pueden actuar en tu nombre en este navegador.",
  "asks.action.browserTabs":
    "Los agentes abren pestañas con tus sesiones iniciadas, sin preguntarte.",
  "asks.action.browserOffline":
    "Este navegador está sin conexión. Ábrelo para aplicar.",
  "asks.action.browserGone": "Este navegador ya no está vinculado.",
  "asks.action.memberGone": "Este miembro ya no está en la oficina.",
  "asks.action.osUser.noRun":
    "Esta oficina no puede hacer este cambio desde la tarjeta.",
  "asks.action.osUser.hasOne":
    "Este miembro tiene un usuario del sistema. Desactívalo primero.",
  "asks.action.osUser.movedIn":
    "El usuario del sistema de este miembro todavía no está configurado en esta máquina. Desactivarlo borra los archivos suyos que hayan llegado con un traslado de la oficina, así que la tarjeta no puede hacerlo.",
  "asks.action.osUser.offHint":
    "Sus agentes volverán a ejecutarse como el usuario del sistema de la oficina. Los chats y los inicios de sesión de sus agentes vuelven.",
  "asks.action.osUser.offShared": "{name} se queda como está para {members}.",
  "asks.action.roomGranted": "Acceso",
  "asks.action.roomRemoved": "Sin acceso",
  "asks.action.roomGrantHint": "Puede ver esta sala y trabajar en ella.",
  "asks.action.roomRemoveHint": "Ya no puede ver esta sala.",
  "asks.action.roleOwner": "Propietario de la oficina",
  "asks.action.roleMember": "Miembro",
  "asks.action.roleMemberHint":
    "Solo puede acceder a las salas que un propietario de la oficina permite.",
  "asks.action.manager":
    "Este miembro gestiona el agente que lo pide, así que el agente también obtiene este acceso.",
  "asks.action.selfDemote": "Dejarás de ser propietario de la oficina.",
  "asks.action.on": "Activado",
  "asks.action.off": "Desactivado",
  "asks.action.packNone": "Sin paquete de permisos",
  "asks.action.packCeiling": "Paquete de permisos: agentes hasta {stop}",
  "asks.action.yourPreferences": "Tus preferencias",
  "asks.action.instructionsAgent": "Instrucciones de {agent}",
  "asks.action.instructionsRoom":
    "Instrucciones de la sala {room}, para todos sus agentes",
  "asks.action.instructionsMember":
    "Instrucciones de {member}, para todos sus agentes",
  "asks.action.notSet": "Sin elegir",
  "asks.action.officeDefault": "Predeterminado de la oficina",
  "asks.action.alertsStop":
    "Su sonido y sus notificaciones push también se detienen.",
  "asks.action.notifOn": "Su sonido también se activa.",
  "asks.action.allRooms.name": "Todas tus salas",
  "asks.action.allRooms.shown": "Mostradas",
  "asks.action.allRooms.tucked": "Recogidas",
  "asks.action.allRooms.tuckedOff": "Sin recoger",
  "asks.action.allRooms.soundOn": "Sonido activado",
  "asks.action.allRooms.soundOff": "Sonido desactivado",
  "asks.action.allRooms.pushOn": "Push activado",
  "asks.action.allRooms.pushOff": "Push desactivado",
  "asks.action.allRooms.change": "Cambian: {rooms}.",
  "asks.action.allRooms.alertsStop":
    "Su sonido y sus notificaciones push también se detienen.",
  "asks.action.allRooms.pushStops":
    "Sus notificaciones push también se detienen.",
  "asks.action.allRooms.soundToo": "Su sonido también se activa.",
  "asks.action.allRooms.soundStays": "Su sonido sigue activado.",
  "asks.action.allRooms.left":
    "Ocultas o recogidas, así que siguen desactivadas: {rooms}.",
  "asks.action.allRooms.hidden": "Siguen ocultas: {rooms}.",
  "asks.action.allRooms.backTucked":
    "Recogidas al final de la barra de pestañas: {rooms}.",
  "asks.action.backupHolds":
    "Una copia de seguridad contiene los chats y el historial de todas las salas. Los secretos guardados y los inicios de sesión quedan fuera.",
  "asks.action.backupDefaultFolder": "Carpeta predeterminada",
  "asks.action.roomGone": "Esta sala ya no está en la oficina.",
  "asks.action.signInLink": "Nuevo enlace de inicio de sesión",
  "asks.action.memberEmailTo": "Correo de inicio de sesión: {email}",
  "asks.action.memberEmailHintNew":
    "La página de inicio de sesión deja entrar a quien lea el correo de esta dirección.",
  "asks.action.memberEmailHintConfirm":
    "Isomux envía un enlace de confirmación a esta dirección.",
  "asks.action.signInLinkHint":
    "El enlace aparece aquí. Su enlace anterior sin usar deja de funcionar.",
  "asks.action.signInLinkHintSelf":
    "El enlace aparece aquí. Tu enlace anterior sin usar deja de funcionar.",
  "asks.action.devicesSignedIn.one": "Sesión iniciada en {count} dispositivo",
  "asks.action.devicesSignedIn.other":
    "Sesión iniciada en {count} dispositivos",
  "asks.action.signedOut": "Sesión cerrada",
  "asks.action.signOutHint": "En todos los dispositivos.",
  "asks.action.signsYouOut": "También cierra tu sesión aquí.",
  "asks.action.unusedLinks.one": "{count} enlace de inicio de sesión sin usar",
  "asks.action.unusedLinks.other":
    "{count} enlaces de inicio de sesión sin usar",
  "asks.action.linksTakenBack": "Ningún enlace sin usar",
  "asks.action.linkExpiresAt": "Caduca el {time}",
  "asks.action.linkExpiredAt": "Caducó el {time}",
  "asks.action.linkExtended": "Caduca dentro de 3 días",
  "asks.action.linkExtendHint": "El enlace no cambia.",
  "asks.action.linkGone":
    "Este enlace de inicio de sesión se usó, se sustituyó o se retiró.",
  "asks.action.tokenExpires": "Caduca a los {days} días",
  "asks.action.tokenNeverExpires": "No caduca",
  "asks.action.tokenHint": "El token aparece aquí una vez.",
  "asks.action.sessionOwner": "Es de {member}",
  "asks.action.sessionTimes":
    "Visto por última vez {lastSeen}. Creada {created}.",
  "asks.action.tokenOwner": "Es de {member}",
  "asks.action.tokenRevokeHint":
    "Los scripts que usan este token dejan de funcionar.",
  "asks.action.secretOwner": "Es de {member}",
  "asks.action.secretUsedBy": "Lo usan: {users}",
  "asks.action.secretUsedByPart":
    "Lo usan: {users}. No se pudo comprobar si hay otros usos.",
  "asks.action.secretUnused":
    "No lo usa ninguna app, servidor MCP ni enlace a incidencias de GitHub.",
  "asks.action.secretUseUnread": "No se pudo comprobar qué lo usa.",
  "asks.action.secretUser.app": "{name} (app)",
  "asks.action.secretUser.mcpServer": "{name} (servidor MCP)",
  "asks.action.secretUser.room": "{name} (incidencias de GitHub)",
  "asks.action.secretHint.self":
    "Tus agentes ya no podrán usarlo. Esto no se puede deshacer.",
  "asks.action.secretHint.member":
    "Los agentes de {member} ya no podrán usarlo. Esto no se puede deshacer.",
  "asks.action.secretHint.office":
    "Los agentes de la oficina ya no podrán usarlo. Esto no se puede deshacer.",
  "asks.action.accessNoAddress": "Ninguna",
  "asks.action.accessRestart":
    "Se aplica cuando reinicies Isomux. Aplicar no lo reinicia.",
  "asks.action.removePasses":
    "Sus agentes, apps, programaciones y webhooks pasan al propietario de la oficina más antiguo.",
  "asks.action.removesYou": "Esto te elimina y cierra tu sesión.",
  "asks.action.restoreKeepsAgents":
    "Sus agentes, apps, programaciones y webhooks se quedan con {heir}.",
  "asks.action.notRemoved": "Este miembro ya no está en Miembros eliminados.",
  "asks.action.olderThanDays.one": "Con más de {count} día",
  "asks.action.olderThanDays.other": "Con más de {count} días",
  "asks.result.signInLink": "Enlace de inicio de sesión",
  "asks.result.sendSignInLink":
    "Envíaselo a {member}. Es de un solo uso: al abrirlo en su dispositivo inicia sesión. La URL se muestra una vez - cópiala ahora.",
  "asks.result.apiToken": "Token de API {name}",
  "asks.result.commandRun": "Ejecutado desde la petición",
  "asks.result.answeredFirst":
    "{member} respondió primero. Tu respuesta no se envió.",
  "asks.result.gmailDraft": "El borrador está en Gmail. Envíalo allí.",
  "asks.result.gmailDraft.open": "Abrir en Gmail",
  "asks.viewInInbox": "Ver en la bandeja de entrada",
  "asks.pinnedMissing": "No puedes ver esta petición, o no existe.",
  "asks.stillOpen": "Sigue abierta",
  "asks.answeredBy": "Respondida por {member}",
  "asks.closedWithdrawn": "Retirada por el agente",
  "asks.closedWithdrawnApp": "Retirada por la app {app}",
  "asks.closedDone": "Cerrada: el paso está hecho",
  "asks.closedSaved": "Secreto guardado",
  "asks.closedDeclined": "Petición de secreto rechazada",
  "asks.closedSudoRan": "Se ejecutó como root",
  "asks.closedSudoDeclined": "Solicitud sudo rechazada",
  "asks.closedComputerSession": "Permitida hasta reiniciar",
  "asks.closedComputerAlways": "Permitida siempre",
  "asks.closedComputerDeny": "Denegada",
  "asks.closedComputerAtComputerSession":
    "Permitida hasta reiniciar, en el ordenador",
  "asks.closedComputerAtComputerAlways": "Permitida siempre, en el ordenador",
  "asks.closedComputerAtComputerDeny": "Denegada en el ordenador",
  "asks.closedComputerExpired":
    "Cerrada tras 15 minutos: responde en el ordenador",
  "asks.closedComputerOffline": "Cerrada: el ordenador se desconectó",
  "asks.closedSudoRefused": "Cerrada: sudo rechazó todos los intentos",
  "asks.closedAgentRemoved": "Cerrada: se eliminó el agente",
  "apiCall.tasks.listOpen": "Listar tareas abiertas",
  "apiCall.tasks.listByIds": "Listar tareas por id",
  "apiCall.tasks.listOpenGlobal":
    "Listar tareas abiertas (solo las globales de la oficina)",
  "apiCall.tasks.listOpenInRoom": "Listar tareas abiertas de una sala",
  "apiCall.tasks.listAll": "Listar todas las tareas",
  "apiCall.tasks.listAllGlobal":
    "Listar todas las tareas (solo las globales de la oficina)",
  "apiCall.tasks.listAllInRoom": "Listar todas las tareas de una sala",
  "apiCall.tasks.listStatus": "Listar tareas con estado {status}",
  "apiCall.tasks.listStatusGlobal":
    "Listar tareas con estado {status} (solo las globales de la oficina)",
  "apiCall.tasks.listStatusInRoom":
    "Listar tareas con estado {status} de una sala",
  "apiCall.tasks.createTitled": "Crear tarea: {title}",
  "apiCall.tasks.createPlain": "Crear una tarea",
  "apiCall.tasks.updateOne": "Actualizar la tarea {task}",
  "apiCall.tasks.deleteOne": "Eliminar la tarea {task}",
  "apiCall.tasks.readOne": "Leer la tarea {task}",
  "apiCall.tasks.claimFor": "Reclamar la tarea {task} para {assignee}",
  "apiCall.tasks.claimOne": "Reclamar la tarea {task}",
  "apiCall.tasks.markDone": "Marcar la tarea {task} como hecha",
  "apiCall.agents.list": "Listar los agentes de la oficina",
  "apiCall.backends.listModels": "Listar los modelos de un motor",
  "apiCall.agents.listKilled": "Listar los agentes eliminados",
  "apiCall.agents.listWithBackRooms":
    "Listar los agentes de la oficina, trastiendas incluidas",
  "apiCall.agents.listInvalidBack":
    "Listar agentes (filtro de trastienda no válido)",
  "apiCall.agents.listInvalidFilter":
    "Listar agentes (filtro de eliminados no válido)",
  "apiCall.agents.avatar": "Obtener el avatar de un agente",
  "apiCall.agents.sendMessage": "Enviar un mensaje a un agente",
  "apiCall.agents.sendMessageTo": "Enviar un mensaje a {who}",
  "apiCall.agents.steerMessage": "Enviar un mensaje a {who} a mitad de turno",
  "apiCall.agents.scheduleMessage": "Programar un mensaje para {who}",
  "apiCall.agents.spawn": "Crear un agente nuevo",
  "apiCall.agents.spawnNamed": "Crear el agente {name}",
  "apiCall.agents.editSettings": "Editar los ajustes de {who}",
  "apiCall.agents.remove": "Eliminar el agente {who}",
  "apiCall.agents.handoff": "Traspasar a una sesión nueva",
  "apiCall.agents.handoffFor": "Traspasar a {who} a una sesión nueva",
  "apiCall.agents.runCommand": "Ejecutar un comando en un agente",
  "apiCall.agents.runCommandOn": "Ejecutar {command} en {who}",
  "apiCall.agents.scheduledList": "Listar los mensajes programados",
  "apiCall.agents.scheduledListFor":
    "Listar los mensajes programados que {who} tiene por enviar",
  "apiCall.agents.scheduledCancel": "Cancelar un mensaje programado",
  "apiCall.agents.scheduledCancelFor":
    "Cancelar uno de los mensajes programados de {who}",
  "apiCall.agents.shareFile": "Compartir un archivo en el chat",
  "apiCall.agents.shareFileDetail": "Compartir un archivo en el chat",
  "apiCall.agents.previewUrl": "Capturar una página en el chat",
  "apiCall.agents.previewUrlDetail": "Capturar una página en el chat",
  "apiCall.browser.unpairOne": "Desvincular un navegador",
  "apiCall.browser.download": "Descargar la extensión del navegador",
  "apiCall.browser.list": "Ver los navegadores vinculados",
  "apiCall.browser.pair": "Crear un código de vinculación de navegador",
  "apiCall.browser.unpairAll": "Desvincular todos los navegadores",
  "apiCall.browser.reload": "Volver a cargar la extensión de un navegador",
  "apiCall.agents.browser": "Usar el navegador",
  "apiCall.agents.browserDetail": "Usar el navegador",
  "apiCall.agents.computer": "Usar el ordenador",
  "apiCall.agents.computerDetail": "Usar el ordenador",
  "apiCall.computer.unpairOne": "Desvincular un ordenador",
  "apiCall.computer.download": "Descargar el acompañante para Windows",
  "apiCall.computer.downloadMac": "Descargar el acompañante para Mac",
  "apiCall.computer.list": "Ver los ordenadores vinculados",
  "apiCall.computer.pair": "Crear una clave de vinculación de ordenador",
  "apiCall.agents.showDiff": "Mostrar un diff en el chat",
  "apiCall.agents.showDiffDetail": "Mostrar un diff en el chat",
  "apiCall.agents.offerFile": "Ofrecer un archivo en el editor",
  "apiCall.agents.offerFileDetail": "Ofrecer un archivo en el editor",
  "apiCall.agents.suggestCommand": "Sugerir un comando de terminal",
  "apiCall.agents.suggestCommandDetail": "Sugerir un comando de terminal",
  "apiCall.agents.endCall": "Finalizar la llamada",
  "apiCall.agents.requestSecret": "Pedir un secreto",
  "apiCall.agents.requestSudo": "Pedir ejecutar un comando como root",
  "apiCall.agents.context": "Consultar el uso del contexto",
  "apiCall.agents.subscription": "Consultar el uso de la suscripción",
  "apiCall.agents.logsSearch": "Buscar en los registros de conversación",
  "apiCall.agents.logsSearchFor": 'Buscar "{query}" en los registros de {who}',
  "apiCall.agents.logsAround":
    "Leer alrededor de una entrada en los registros de {who}",
  "apiCall.agents.logsSession": "Leer una sesión de los registros de {who}",
  "apiCall.agents.logsList": "Listar las sesiones de los registros de {who}",
  "apiCall.agents.instructions": "Leer las instrucciones del agente",
  "apiCall.agentReference.read": "Leer la referencia de la API de la oficina",
  "apiCall.agentReference.readPage":
    "Leer la referencia de la API de la oficina: {page}",
  "apiCall.agents.systemPrompt": "Leer el prompt de sistema del agente",
  "apiCall.agents.clearConversation": "Borrar la conversación de {who}",
  "apiCall.agents.flushQueue": "Vaciar ahora la cola de {who}",
  "apiCall.agents.interrupt": "Interrumpir a {who}",
  "apiCall.agents.resume": "Reanudar una sesión de {who}",
  "apiCall.agents.sessions": "Listar las sesiones de {who}",
  "apiCall.agents.terminal": "Leer la salida del terminal",
  "apiCall.agents.terminalFor": "Leer el terminal de {who}",
  "apiCall.agents.move": "Mover a {who}",
  "apiCall.agents.setManager": "Cambiar el responsable de {who}",
  "apiCall.agents.revive": "Revivir a {who}",
  "apiCall.agents.cancelQueued": "Cancelar un mensaje en cola para {who}",
  "apiCall.agents.readQueue": "Listar los mensajes en cola para {who}",
  "apiCall.agents.editMessage": "Editar un mensaje del chat de {who}",
  "apiCall.agents.setTopic": "Cambiar el tema de un agente",
  "apiCall.agents.regenerateTopic": "Escribir un tema nuevo para un agente",
  "apiCall.apiTokens.list": "Listar los tokens de API",
  "apiCall.apiTokens.create": "Crear un token de API",
  "apiCall.apiTokens.revoke": "Revocar un token de API",
  "apiCall.providerAccounts.check": "Consultar las cuentas de proveedor",
  "apiCall.openCode.status": "Consultar OpenCode",
  "apiCall.providerAccounts.signInStart":
    "Empezar el inicio de sesión con el proveedor",
  "apiCall.providerAccounts.signInCancel":
    "Cancelar el inicio de sesión con el proveedor",
  "apiCall.providerAccounts.signOut":
    "Cerrar la sesión de la cuenta de proveedor",
  "apiCall.providerAccounts.setApiKey":
    "Guardar una clave de API de un proveedor de modelos",
  "apiCall.providerAccounts.removeApiKey":
    "Quitar una clave de API de un proveedor de modelos",
  "apiCall.providerAccounts.setCloud":
    "Configurar un proveedor de nube para Claude",
  "apiCall.providerAccounts.removeCloud":
    "Quitar un proveedor de nube de Claude",
  "apiCall.providerAccounts.refresh": "Actualizar las cuentas de proveedor",
  "apiCall.providerAccounts.signInCode":
    "Enviar el código de inicio de sesión del proveedor",
  "apiCall.users.readMemberPrompt": "Leer instrucciones del miembro",
  "apiCall.users.updatePrompt": "Editar instrucciones del miembro",
  "apiCall.office.readSettings": "Leer la configuración de la oficina",
  "apiCall.office.readMemberUsageStatus":
    "Leer el estado del uso de los miembros",
  "apiCall.office.saveSettings": "Cambiar la configuración de la oficina",
  "apiCall.office.readInstructions": "Leer las instrucciones de la oficina",
  "apiCall.office.saveInstructions": "Cambiar las instrucciones de la oficina",
  "apiCall.office.readEnterprise": "Leer el contrato Enterprise",
  "apiCall.office.setEnterprise": "Activar o desactivar el contrato Enterprise",
  "apiCall.office.setEnterpriseSecret": "Guardar el secreto Enterprise",
  "apiCall.office.checkEnterprise": "Comprobar las plazas Enterprise",
  "apiCall.office.lockdown": "Bloquear la oficina",
  "apiCall.office.restart": "Reiniciar la oficina",
  "apiCall.office.checkForRelease": "Buscar una versión nueva",
  "apiCall.office.startExport": "Iniciar una exportación de la oficina",
  "apiCall.office.exportStatus": "Comprobar una exportación de la oficina",
  "apiCall.office.getMove": "Comprobar el traslado de la oficina",
  "apiCall.office.cancelMove": "Cancelar el traslado de la oficina",
  "apiCall.office.getMoveIn": "Comprobar el traslado a esta oficina",
  "apiCall.office.rerunMoveInPreflight":
    "Comprobar de nuevo la oficina antigua",
  "apiCall.office.copyMoveInLive":
    "Copiar de nuevo la oficina antigua mientras funciona",
  "apiCall.office.retryMoveIn": "Copiar de nuevo la oficina antigua",
  "apiCall.office.cancelMoveIn": "Cancelar el traslado a esta oficina",
  "apiCall.rooms.readInstructions": "Leer las instrucciones de la sala",
  "apiCall.githubSync.get": "Leer el enlace de GitHub de una sala",
  "apiCall.githubSync.set": "Enlazar una sala con un repositorio de GitHub",
  "apiCall.githubSync.delete": "Desenlazar una sala de GitHub",
  "apiCall.rooms.saveInstructions": "Cambiar las instrucciones de la sala",
  "apiCall.agents.saveInstructions": "Cambiar las instrucciones del agente",
  "apiCall.users.read": "Leer el perfil del miembro",
  "apiCall.users.readOsUser": "Leer el usuario del sistema propio del miembro",
  "apiCall.users.readInstructions": "Leer las instrucciones del miembro",
  "apiCall.users.readSessions": "Leer las sesiones del miembro",
  "apiCall.users.readSignInLinks":
    "Leer los enlaces de inicio de sesión del miembro",
  "apiCall.users.saveInstructions": "Cambiar las instrucciones del miembro",
  "apiCall.users.readPinned": "Leer la lista de fijados del miembro",
  "apiCall.users.readRecordingWords":
    "Leer las palabras del modo grabación de un miembro",
  "apiCall.users.savePinned": "Cambiar la lista de fijados del miembro",
  "apiCall.cronjobs.readInstructions":
    "Leer las instrucciones de las programaciones",
  "apiCall.cronjobs.saveInstructions":
    "Cambiar las instrucciones de las programaciones",
  "apiCall.users.create": "Crear un miembro",
  "apiCall.users.createNamed": "Crear el miembro {name}",
  "apiCall.users.rename": "Cambiar el nombre de un miembro",
  "apiCall.users.renameNamed": "Cambiar el nombre del miembro a {name}",
  "apiCall.env.readUser": "Leer el entorno gestionado",
  "apiCall.env.saveUser": "Guardar el entorno gestionado",
  "apiCall.env.readOffice": "Leer el entorno de la oficina",
  "apiCall.env.saveOffice": "Guardar el entorno de la oficina",
  "apiCall.env.namesUser": "Listar los nombres de las variables de un miembro",
  "apiCall.env.setUser": "Guardar una variable",
  "apiCall.env.removeUser": "Eliminar una variable",
  "apiCall.copySetup.get": "Ver lo que falta en la copia de la oficina",
  "apiCall.copySetup.skip": "Omitir un elemento de la copia de la oficina",
  "apiCall.env.namesOffice":
    "Listar los nombres de las variables de la oficina",
  "apiCall.env.setOffice": "Guardar una variable de la oficina",
  "apiCall.env.removeOffice": "Eliminar una variable de la oficina",
  "apiCall.secrets.reissue": "Nuevo sustituto para un secreto",
  "apiCall.secrets.test": "Probar un secreto",
  "apiCall.officeSecrets.reissue":
    "Nuevo sustituto para un secreto de la oficina",
  "apiCall.officeSecrets.test": "Probar un secreto de la oficina",
  "apiCall.mcpServers.test": "Probar un servidor MCP",
  "apiCall.officeMcpServers.test": "Probar un servidor MCP de la oficina",
  "apiCall.secrets.list": "Listar mis secretos",
  "apiCall.secrets.create": "Guardar un secreto",
  "apiCall.secrets.rotate": "Reemplazar el valor de un secreto",
  "apiCall.secrets.update": "Editar un secreto",
  "apiCall.secrets.delete": "Eliminar un secreto",
  "apiCall.officeSecrets.list": "Listar los secretos de la oficina",
  "apiCall.officeSecrets.create": "Guardar un secreto de la oficina",
  "apiCall.officeSecrets.rotate":
    "Reemplazar el valor de un secreto de la oficina",
  "apiCall.officeSecrets.update": "Editar un secreto de la oficina",
  "apiCall.officeSecrets.delete": "Eliminar un secreto de la oficina",
  "apiCall.mcpServers.list": "Listar mis servidores MCP",
  "apiCall.mcpServers.create": "Añadir un servidor MCP",
  "apiCall.mcpServers.update": "Editar un servidor MCP",
  "apiCall.mcpServers.delete": "Eliminar un servidor MCP",
  "apiCall.officeMcpServers.list": "Listar los servidores MCP de la oficina",
  "apiCall.officeMcpServers.create": "Añadir un servidor MCP de la oficina",
  "apiCall.officeMcpServers.update": "Editar un servidor MCP de la oficina",
  "apiCall.officeMcpServers.delete": "Eliminar un servidor MCP de la oficina",
  "apiCall.inbox.messageTokenInbox": "Mensaje enviado al token externo",
  "apiCall.inbox.drain": "Vaciar la bandeja del token de API",
  "apiCall.memory.read": "Leer la memoria",
  "apiCall.connections.agentList": "Leer las notas de las conexiones",
  "apiCall.memory.append": "Añadir a la memoria",
  "apiCall.memory.replace": "Reemplazar la memoria",
  "apiCall.memory.readAgent": "Leer las memorias de este agente",
  "apiCall.memory.readRoom": "Leer las memorias de la sala",
  "apiCall.memory.readOffice": "Leer las memorias de la oficina",
  "apiCall.memory.readMember": "Leer las memorias del miembro",
  "apiCall.memory.readAny": "Leer las memorias",
  "apiCall.memory.saveAgent": "Guardar una memoria para este agente",
  "apiCall.memory.saveRoom": "Guardar una memoria de sala",
  "apiCall.memory.saveOffice": "Guardar una memoria de oficina",
  "apiCall.memory.saveMember": "Guardar una memoria de miembro",
  "apiCall.memory.save": "Guardar una memoria",
  "apiCall.memory.rewriteAgent": "Reescribir las memorias de este agente",
  "apiCall.memory.rewriteRoom": "Reescribir las memorias de la sala",
  "apiCall.memory.rewriteOffice": "Reescribir las memorias de la oficina",
  "apiCall.memory.rewriteMember": "Reescribir las memorias del miembro",
  "apiCall.memory.rewriteAny": "Reescribir las memorias",
  "apiCall.floors.list": "Listar las plantas del vestíbulo",
  "apiCall.floors.add": "Añadir una planta al vestíbulo",
  "apiCall.floors.remove": "Quitar una planta del vestíbulo",
  "apiCall.rooms.create": "Crear una sala",
  "apiCall.rooms.createNamed": "Crear la sala {name}",
  "apiCall.rooms.rename": "Renombrar la sala como {name}",
  "apiCall.rooms.setPet": "Poner la mascota de una sala",
  "apiCall.rooms.setSkin": "Poner el aspecto de una sala",
  "apiCall.rooms.update": "Actualizar una sala",
  "apiCall.rooms.close": "Cerrar una sala",
  "apiCall.rooms.updateSettings": "Actualizar los ajustes de la sala",
  "apiCall.rooms.swapDesks": "Intercambiar escritorios en una sala",
  "apiCall.rooms.readSettings": "Leer los ajustes de la sala",
  "apiCall.rooms.readOwnView":
    "Leer la visibilidad y las notificaciones de las salas del responsable",
  "apiCall.cronjobs.list": "Listar las programaciones",
  "apiCall.cronjobs.create": "Crear una programación",
  "apiCall.cronjobs.read": "Leer una programación",
  "apiCall.cronjobs.systemPrompt": "Leer el prompt de una programación",
  "apiCall.cronjobs.update": "Actualizar una programación",
  "apiCall.cronjobs.delete": "Eliminar una programación",
  "apiCall.cronjobs.listRuns": "Listar las ejecuciones de una programación",
  "apiCall.cronjobs.triggerRun": "Lanzar una ejecución de la programación",
  "apiCall.cronjobs.readRun": "Leer una ejecución de la programación",
  "apiCall.cronjobs.messageRun":
    "Enviar un mensaje a una ejecución de una programación",
  "apiCall.cronjobs.editRunMessage":
    "Editar un mensaje para una ejecución de una programación",
  "apiCall.cronjobs.listRecentRuns": "Listar las ejecuciones recientes",
  "apiCall.apps.list": "Listar las apps",
  "apiCall.apps.register": "Registrar una app",
  "apiCall.apps.read": "Leer una app",
  "apiCall.apps.setThumbnail": "Subir la miniatura de la app",
  "apiCall.apps.getThumbnail": "Leer la miniatura de la app",
  "apiCall.apps.update": "Actualizar la app",
  "apiCall.apps.delete": "Eliminar la app",
  "apiCall.apps.logs": "Leer los registros de la app",
  "apiCall.apps.start": "Arrancar la app",
  "apiCall.apps.stop": "Parar la app",
  "apiCall.apps.restart": "Reiniciar la app",
  "apiCall.apps.reload": "Recargar la app",
  "apiCall.apps.archive": "Archivar la app",
  "apiCall.apps.unarchive": "Desarchivar la app",
  "apiCall.apps.publish": "Hacer pública la app",
  "apiCall.apps.unpublish": "Hacer privada la app",
  "apiCall.webhooks.list": "Listar los webhooks",
  "apiCall.webhooks.create": "Crear un webhook",
  "apiCall.messaging.reply": "Responder en una app de mensajería",
  "apiCall.messaging.edit": "Editar un mensaje de una app de mensajería",
  "apiCall.messaging.delete": "Eliminar un mensaje de una app de mensajería",
  "apiCall.messaging.passOn": "Pasar un correo a otro agente",
  "apiCall.messaging.read": "Leer un chat de una app de mensajería",
  "apiCall.messaging.routes": "Ver rutas de apps de mensajería",
  "apiCall.messaging.log": "Leer el registro de apps de mensajería",
  "apiCall.messaging.discordList": "Listar bots de Discord",
  "apiCall.messaging.discordDisconnect": "Desconectar bot de Discord",
  "apiCall.messaging.discordGuilds": "Listar servidores de Discord",
  "apiCall.messaging.discordRoutesList": "Listar rutas de Discord",
  "apiCall.messaging.discordRoutesCreate": "Añadir ruta de Discord",
  "apiCall.messaging.discordRoutesUpdate": "Cambiar ruta de Discord",
  "apiCall.messaging.discordRoutesDelete": "Quitar ruta de Discord",
  "apiCall.messaging.telegramStatus": "Leer bot de Telegram",
  "apiCall.messaging.telegramDisconnect": "Desconectar bot de Telegram",
  "apiCall.messaging.telegramChats": "Listar chats de Telegram",
  "apiCall.messaging.telegramRoutesList": "Listar rutas de Telegram",
  "apiCall.messaging.telegramRoutesCreate": "Añadir ruta de Telegram",
  "apiCall.messaging.telegramRoutesUpdate": "Cambiar ruta de Telegram",
  "apiCall.messaging.telegramRoutesDelete": "Quitar ruta de Telegram",
  "apiCall.messaging.gmailStatus": "Leer estado de Gmail",
  "apiCall.messaging.gmailDisconnect": "Desconectar Gmail",
  "apiCall.messaging.gmailLabels": "Listar etiquetas de Gmail",
  "apiCall.messaging.gmailRoutesList": "Listar rutas de Gmail",
  "apiCall.messaging.gmailRoutesCreate": "Añadir ruta de Gmail",
  "apiCall.messaging.gmailRoutesUpdate": "Cambiar ruta de Gmail",
  "apiCall.messaging.gmailRoutesDelete": "Quitar ruta de Gmail",
  "apiCall.webhooks.read": "Leer un webhook",
  "apiCall.webhooks.update": "Actualizar el webhook",
  "apiCall.webhooks.delete": "Eliminar el webhook",
  "apiCall.webhooks.deliveries": "Leer las entregas del webhook",
  "apiCall.webhooks.dryRun": "Probar las reglas del webhook",
  "apiCall.webhooks.rotateSecret": "Crear un secreto nuevo para un webhook",
  "apiCall.skillUsage.read": "Leer el recuento de uso de habilidades",
  "apiCall.version.check": "Consultar la versión de Isomux",
  "apiCall.storage.usage": "Consultar el uso de disco de la oficina",
  "apiCall.storage.prune": "Purgar el historial almacenado",
  "apiCall.storage.compress": "Comprimir conversaciones antiguas",
  "apiCall.storage.retention":
    "Leer la configuración de la limpieza automática",
  "apiCall.storage.setRetention":
    "Cambiar la configuración de la limpieza automática",
  "apiCall.backup.settings":
    "Cambiar la configuración de las copias de seguridad",
  "apiCall.usage.tokens": "Consultar el uso de tokens de la oficina",
  "apiCall.body.jq": "cuerpo construido con jq",
  "apiCall.body.jqReads": "cuerpo construido con jq (lee {files})",
  "apiCall.body.heredoc": "cuerpo desde un heredoc",
  "apiCall.body.output": "salida guardada en {file}",
  "apiCall.body.outputAppended": "salida añadida a {file}",
  "apiCall.body.more": "+{count} más",
  "common.copiedNotice": "¡Copiado!",
  "common.copyFailed": "No se pudo copiar",
  "common.tasks": "Tareas",
  "common.avatar": "Avatar",
  "common.agent": "Agente",
  "common.dismiss": "Ocultar",
  "common.you": "Tú",
  "common.send": "Enviar",
  "common.modified": "modificado",
  "common.terminal": "Terminal",
  "common.days.other": "{count} días",
  "common.days.one": "{count} día",
  "common.sender.agent": "{name} · agente",
  "common.sender.agentInRoom": '{name} · agente · Sala "{room}"',
  "common.sender.app": "{name} · app",
  "common.sender.cronjob": "{name} · programación",
  "common.sender.webhook": "{name} · webhook",
  "common.sender.messaging": "{name} · {app}",
  "cards.userMessage.expand": "Expandir mensaje",
  "cards.userMessage.collapse": "Contraer mensaje",
  "cards.userMessage.editAndBranch": "Editar y ramificar",
  "cards.failedEdit.restore": "Recuperar el texto",
  "cards.thinking.label": "Pensando...",
  "cards.carriedReply.label": "De la sesión anterior",
  "cards.toolCall.input": "Entrada",
  "cards.toolCall.output": "Salida",
  "cards.toolCall.denied": "Denegado",
  "cards.toolCall.groupCount": "{count} llamadas a herramientas",
  "cards.toolCall.hiddenMessages.one": "{count} mensaje entre agentes",
  "cards.toolCall.hiddenMessages.other": "{count} mensajes entre agentes",
  "cards.toolCall.hiddenSteps.one": "{count} paso",
  "cards.toolCall.hiddenSteps.other": "{count} pasos",
  "cards.toolCall.hiddenQuiet": "nada nuevo para ti",
  "cards.toolCall.hiddenQuietOnly": "Nada nuevo para ti",
  "cards.toolResult.showMore": "Ver más",
  "cards.toolResult.showLess": "Ver menos",
  "cards.reviewFindings.none": "Sin hallazgos.",
  "cards.fileView.fullSize": "Tamaño completo",
  "cards.fileView.download": "Descargar {file}",
  "cards.editRequest.open": "Abrir en el editor",
  "cards.editRequest.openHint": "Abrir {path} en el panel lateral del editor",
  "cards.computerPrompt.title": "Permitir una app en {computer}",
  "cards.computerPrompt.wants": "{agent} quiere usar {app}.",
  "cards.computerPrompt.reach":
    "El agente puede leer las ventanas de esta app, y hacer clic y escribir en ellas.",
  "cards.computerPrompt.whole":
    "Con esta app, el agente también puede usar todas las demás apps y archivos de este ordenador.",
  "cards.computerPrompt.session": "Permitir hasta reiniciar",
  "cards.computerPrompt.always": "Permitir siempre",
  "cards.computerPrompt.deny": "Denegar",
  "cards.computerPrompt.sent": "Enviada. Esperando al ordenador…",
  "cards.computerPrompt.offline":
    "El ordenador no está conectado. Responde en el ordenador.",
  "cards.computerPrompt.failed": "No se pudo enviar la respuesta.",
  "cards.sudoRequest.title": "Se ejecuta como root",
  "cards.sudoRequest.byAgent": "De {agent}",
  "cards.sudoRequest.byAgentOf": "De {agent}, agente de {manager}",
  "cards.sudoRequest.cwd": "En",
  "cards.sudoRequest.password": "Contraseña para sudo",
  "cards.sudoRequest.hint":
    "La contraseña va solo a sudo: no se guarda y el agente nunca la ve. El agente recibe el código de salida y la salida.",
  "cards.sudoRequest.run": "Ejecutar",
  "cards.sudoRequest.running": "Ejecutando…",
  "cards.sudoRequest.runFailed": "No se pudo ejecutar el comando.",
  "cards.sudoRequest.notStarted":
    "sudo no ejecutó el comando. Intentos restantes: {attempts}. sudo dijo: {reason}",
  "cards.sudoRequest.invalidPassword":
    "Escribe la contraseña en una sola línea.",
  "cards.sudoRequest.runInProgress":
    "Hay un comando sudo de este agente en ejecución. Vuelve a intentarlo cuando termine.",
  "cards.secretRequest.title": "Solicitud de secreto: {name}",
  "cards.secretRequest.personal":
    "Se guarda en los secretos del responsable de este agente.",
  "cards.secretRequest.office":
    "Secreto de la oficina: lo guarda un propietario de la oficina.",
  "cards.secretRequest.hint":
    "El valor no entra en el chat. El agente recibe un sustituto.",
  "cards.secretRequest.save": "Guardar",
  "cards.secretRequest.variableTitle": "Solicitud de variable: {name}",
  "cards.secretRequest.variablePersonal":
    "Se guarda en las variables del responsable de este agente.",
  "cards.secretRequest.variableOffice":
    "Variable de la oficina: la guarda un propietario de la oficina.",
  "cards.secretRequest.variableHint":
    "El valor no entra en el chat. Los agentes reciben la variable en su próximo inicio.",
  "cards.secretRequest.discordBotTitle": "Solicitud de bot de Discord",
  "cards.secretRequest.telegramBotTitle": "Solicitud de bot de Telegram",
  "cards.secretRequest.discordBotAppSteps":
    "El agente creó el bot. En su <link>página Bot</link>, haz clic en Reset Token y luego en Copy, y pega aquí el token.",
  "cards.secretRequest.discordBotHint":
    "El token no entra en el chat. El agente recibe el bot, no el token.",
  "cards.secretRequest.mcpServerTitle": "Solicitud de servidor MCP: {name}",
  "cards.secretRequest.mcpServerPersonal":
    "Se añade a los servidores MCP del responsable de este agente.",
  "cards.secretRequest.mcpServerOffice":
    "Servidor MCP de la oficina: lo añade un propietario de la oficina.",
  "cards.secretRequest.mcpServerSecretHint":
    "Isomux envía este secreto al servidor para iniciar sesión.",
  "cards.secretRequest.mcpServerHint":
    "Los agentes reciben el servidor en su próximo inicio.",
  "cards.secretRequest.unsupportedTitle": "Solicitud: {name}",
  "cards.secretRequest.unsupported":
    "Esta versión de Isomux no puede guardar esta solicitud.",
  "cards.secretRequest.decline": "Rechazar",
  "cards.secretRequest.saved":
    "Guardado. El agente recibe un sustituto en su próximo inicio.",
  "cards.secretRequest.declined": "Rechazada.",
  "cards.secretRequest.declineFailed": "No se pudo rechazar la solicitud.",
  "cards.secretRequest.closed":
    "Esta solicitud está cerrada. El agente puede volver a pedirlo.",
  "cards.secretRequest.appForMember":
    "Para la app {app}, se guarda en los secretos de {member}, responsable de este agente, que puede verlo.",
  "cards.secretRequest.forMember":
    "Se guarda en los secretos de {member}, responsable de este agente, que puede verlo.",
  "cards.secretRequest.variableForMember":
    "Se guarda en las variables de {member}, responsable de este agente, que puede verlo.",
  "cards.secretRequest.copyFrom": "Copiar uno tuyo",
  "cards.secretRequest.copyNone": "No, escribir un valor",
  "cards.secretRequest.copyHint":
    "Se guarda una copia de tu {name}. Tú conservas el tuyo.",
  "cards.secretRequest.copyHosts": "Solo va a {hosts}.",
  "cards.secretRequest.copyGone":
    "Ya no tienes ese valor guardado. Elige otro o escribe un valor.",
  "cards.secretRequest.forbidden": "Esta solicitud es para otro miembro.",
  "cards.secretRequest.app":
    "Para la app {app}, se guarda en los secretos de su propietario.",
  "cards.secretRequest.appOffice":
    "Para la app {app}, se guarda como secreto de la oficina.",
  "cards.secretRequest.appHint":
    "El valor no entra en el chat. Si la app está en marcha, se reinicia para leerlo.",
  "cards.secretRequest.appGone":
    "La app se eliminó o se sustituyó después de la solicitud del agente. Rechaza la solicitud.",
  "cards.secretRequest.passOnTitle": "¿Pasar {name} a {member}?",
  "cards.secretRequest.passOnHint":
    "{member} recibe una copia del valor para {app} y después puede usarla para otros hosts y apps. Tú conservas la tuya.",
  "cards.secretRequest.passOn": "Pasar",
  "cards.secretRequest.passOnGone": "Este secreto se eliminó.",
  "cards.toolCall.runDenied": "Ejecutar comando",
  "cards.toolCall.runDeniedHint":
    "Ejecuta el comando rechazado en la carpeta del agente",
  "cards.toolCall.runDeniedConfirm":
    "¿Ejecutar este comando rechazado en la carpeta del agente? El agente recibe su salida.",
  "cards.terminalCommand.copy": "Copiar en la terminal",
  "cards.tool.noOutput": "(sin salida)",
  "cards.tool.morePaths": "{path} +{count} más",
  "cards.terminalCommand.copyHint":
    "Abre el panel de la terminal y escribe este comando en el prompt (no se ejecuta solo)",
  "cards.terminalCommand.run": "Ejecutar",
  "cards.terminalCommand.running": "Ejecutando…",
  "cards.terminalCommand.runHint":
    "Ejecuta el comando ahora en la carpeta del agente. Para un comando que pide datos, usa Copiar en la terminal.",
  "cards.terminalCommand.exited": "Código de salida {code} · {duration}",
  "cards.terminalCommand.timedOut": "Detenido tras 10 minutos",
  "cards.terminalCommand.killed": "Terminado por {signal}",
  "cards.terminalCommand.lost":
    "Resultado desconocido: Isomux se reinició durante la ejecución",
  "cards.terminalCommand.runChanged": "El agente cambió este comando.",
  "cards.terminalCommand.runInProgress":
    "Se está ejecutando otro comando de esta petición.",
  "cards.terminalCommand.runLimited":
    "Ejecutar está desactivado para los agentes por debajo del acceso Estándar.",
  "cards.terminalCommand.runForbidden":
    "No puedes usar la terminal de este agente.",
  "cards.terminalCommand.runHidden":
    "Este comando tiene caracteres que no se ven, así que no tiene Ejecutar.",
  "cards.terminalCommand.runFailed": "No se pudo ejecutar el comando.",
  "cards.markdown.mermaidError": "Error de Mermaid",
  "cards.diff.status.added": "añadido",
  "cards.diff.status.deleted": "eliminado",
  "cards.diff.status.renamed": "renombrado",
  "cards.diff.status.copied": "copiado",
  "cards.diff.status.untracked": "sin seguimiento",
  "cards.diff.status.binary": "binario",
  "cards.diff.reasonTruncated":
    "El parche total pasaba de 2 MB, así que el contenido del diff no se ha enviado al navegador. Vuelve a ejecutar /isomux-diff con menos archivos en el árbol de trabajo, o abre este archivo en tu editor.",
  "cards.diff.reasonBinary":
    "Archivo binario - no hay diff de texto que mostrar.",
  "cards.diff.reasonUntracked":
    "Archivo sin seguimiento demasiado grande para sintetizar un parche (>1 MB). Ábrelo en tu editor, o haz `git add` y vuelve a ejecutarlo.",
  "cards.diff.reasonNoPatch": "No hay contenido de parche para este archivo.",
  "cards.diff.closeHint": "Cerrar (Esc)",
  "cards.diff.openTruncated": "Abrir (parche no enviado)",
  "cards.diff.openBinary": "Abrir (binario)",
  "cards.diff.openUntracked": "Abrir (sin seguimiento, demasiado grande)",
  "cards.diff.openLines": "Abrir ({lines} líneas)",
  "cards.diff.unified": "Unificado",
  "cards.diff.split": "Dividido",
  "cards.diff.collapseAll": "Plegar todo",
  "cards.diff.expandAll": "Desplegar todo",
  "cards.diff.summaryOnly": "· parche > 2 MB · solo el resumen",
  "cards.diff.headerLine": "+{additions} -{deletions} en {files}",
  "cards.diff.fileCount.one": "{count} archivo",
  "cards.diff.fileCount.other": "{count} archivos",
  "contextBattery.detail":
    "Contexto: {tokens} / {maxTokens} tokens usados (queda un {remaining}%).",
  "contextBattery.nudge":
    "Puedes pedirle al agente que cierre el trabajo, o usar /clear para empezar una sesión nueva.",
  "contextBattery.unknown":
    "El uso del contexto todavía no se ha medido. Se actualiza cuando el agente termina un turno.",
  "contextBattery.ariaKnown":
    "Batería de contexto: queda un {remaining}%. Toca para ver los detalles.",
  "contextBattery.ariaUnknown":
    "El uso del contexto todavía no se ha medido. Toca para ver los detalles.",
  "logView.state.thinking": "Pensando",
  "logView.state.working": "Trabajando",
  "logView.background.count.one": "{count} en segundo plano",
  "logView.background.count.other": "{count} en segundo plano",
  "logView.background.agent": "Agente: {label}",
  "logView.background.command": "Comando: {label}",
  "logView.background.workflow": "Flujo de trabajo: {label}",
  "logView.pendingPrompt.permission": "Esperando un permiso",
  "logView.pendingPrompt.resume": "Esperando que elijas una sesión",
  "logView.pendingPrompt.model": "Esperando que elijas un modelo",
  "logView.pendingPrompt.effort": "Esperando que elijas un esfuerzo",
  "logView.pendingPrompt.cronjob": "Esperando que elijas una programación",
  "logView.abort": "Abortar",
  "logView.abortTitle": "Abortar (Ctrl+C)",
  "logView.restartingSession": "Reiniciando la sesión...",
  "logView.queue.flushNow": "Enviar ahora",
  "logView.queue.flushHint":
    "Enviar ahora los mensajes en cola - interrumpe el turno actual (Ctrl+Enter)",
  "logView.queue.cancel": "Cancelar este mensaje en cola",
  "logView.interaction.current": "Actual",
  "logView.interaction.failed": "No se ha podido aplicar esa opción.",
  "logView.rest.loadOlder": "Cargar anteriores",
  "logView.rest.loadingOlder": "Cargando mensajes anteriores…",
  "logView.rest.copyWaits": "Cargando todo el chat…",
  "logView.nav.copyTitle": "Copiar el chat",
  "logView.nav.copyMessages": "Solo mensajes",
  "logView.nav.copyMyMessages": "Solo mis mensajes",
  "logView.nav.copyEverything": "Todo",
  "logView.nav.copyLastExchange": "Último intercambio",
  "logView.nav.copyMarkdown": "Markdown",
  "logView.nav.copyPlainText": "Texto sin formato",
  "logView.nav.copyHtml": "Archivo HTML (descarga)",
  "logView.nav.avatarTitle":
    "Haz clic en el avatar para ver los ajustes del agente",
  "logView.nav.editor": "Editor",
  "logView.nav.editorTitle": "Abrir el editor de archivos (Ctrl+E)",
  "logView.nav.terminalTitle": "Abrir la terminal (Ctrl+`)",
  "logView.nav.endConversation": "Terminar",
  "logView.nav.endConversationTitle":
    "Terminar la conversación. Puedes reanudarla más tarde con /resume.",
  "logView.backToTitle": "Volver a {target} (Esc)",
  "logView.backRoomStrip": "En la trastienda de {room}.",
  "logView.backRoomGoFront": "Ir al frente",
  "logView.noTopic": "Sin tema",
  "logView.noTopicUsageLimit": "Sin tema: límite de uso alcanzado",
  "logView.noTopicFailed": "Sin tema: no se pudo generar",
  "logView.editTopic": "Haz clic para editar el tema",
  "logView.regenerateTopic": "Regenerar el tema a partir de la conversación",
  "logView.lastMessageFrom": "↑ {name}:",
  "logView.emptyStart": "Envía un mensaje para empezar una conversación o",
  "logView.emptyResume": "reanuda una anterior",
  "logView.noChats":
    "Tu acceso no incluye los chats. Un propietario de la oficina puede cambiarlo.",
  "logView.outbox.sending": "Enviando",
  "logView.outbox.notSent": "No enviado",
  "logView.outbox.resend": "Reenviar",
  "logView.outbox.interrupted":
    "La página se recargó antes de que el servidor lo confirmara.",
  "logView.outbox.saveFailed":
    "No enviado: este navegador no ha podido guardar antes una copia. Tu mensaje sigue en la caja.",
  "logView.sendFailedBanner":
    "No se ha podido enviar - reconectando. Tu mensaje sigue en la caja; vuelve a intentarlo cuando desaparezca este aviso.",
  "logView.editFailedBanner":
    "No se ha podido enviar la edición: {error}. Tu texto ha vuelto al cuadro de mensaje.",
  "logView.attachTooLarge": "Archivo demasiado grande (máximo 200MB)",
  "logView.attachNotReceived": "Archivo no recibido del teléfono",
  "logView.attachUploading": "subiendo…",
  "logView.attachFiles": "Adjuntar archivos",
  "logView.scrollToBottom": "Ir al final",
  "logView.lastConversation": "Última conversación: {title} ›",
  "logView.previousConversation": "De la conversación anterior: {title} ›",
  "logView.sessionReadBanner": "{title} · {when}",
  "logView.sessionReadComposer":
    "Esta conversación está en modo de solo lectura.",
  "logView.sessionReadBack": "Volver a la conversación actual",
  "logView.sessionReadFailed": "No se pudo cargar esta conversación.",
  "logView.composer.type": "Escribe un mensaje o / para los comandos...",
  "logView.composer.typePhone": "Mensaje",
  "logView.composer.typeShort": "Escribe un mensaje...",
  "logView.composer.queueShort": "Escribe para poner en cola...",
  "logView.composer.queueLong":
    "Escribe para poner en cola - se envía cuando acabe el turno actual · {modifier}Enter para enviarlo ahora",
  "logView.composer.readOnly": "Puedes leer este chat, pero no escribir en él.",
  "logView.composer.outside":
    "Este agente tiene acceso a cosas que tú no. Puedes escribirle después de que te pregunte algo.",
  "logView.composer.readOnlyShort": "Solo lectura",
  "logView.composer.editing": "Editando el mensaje de arriba...",
  "logView.composer.queue": "Poner el mensaje en cola",
  "logView.cite.label": "Citar",
  "logView.cite.hint": "Citar el texto seleccionado en el mensaje",
  "logView.skills.title": "Habilidades y comandos",
  "logView.skills.buttonLabel": "Habilidad",
  "logView.uploadFailed": "Error al subir ({status})",
  "logView.skills.filter": "Filtrar habilidades y comandos...",
  "logView.skills.noMatch": "No hay habilidades ni comandos que coincidan",
  "logView.skills.group.mostUsed": "Más usados",
  "logView.skills.group.commands": "Comandos",
  "logView.skills.group.bundled": "Incluidos",
  "logView.skills.group.project": "Proyecto",
  "logView.skills.group.plugin": "Plugin",
  "logView.voice.talkHint": "Haz clic para hablar (Ctrl+Espacio para mantener)",
  "logView.voice.blocked":
    "La entrada de voz está bloqueada. Revisa el permiso del micrófono para este sitio en tu navegador.",
  "logView.voice.refused":
    "No se ha permitido el micrófono. Pulsa el micrófono para que se vuelva a pedir, o permítelo en los ajustes de este sitio en tu navegador.",
  "logView.voice.refusedInApp":
    "No se ha permitido el micrófono. Pulsa el micrófono para que se vuelva a pedir, o permítelo para Isomux en los ajustes del teléfono.",
  "logView.voice.blockedInTab":
    "La entrada de voz está bloqueada. Selecciona el icono a la izquierda de la dirección y permite el micrófono.",
  "logView.voice.noMicrophone": "No se ha encontrado ningún micrófono.",
  "logView.voice.network":
    "La entrada de voz no ha podido conectar con el servicio de voz.",
  "logView.voice.phoneRecognizer":
    "El reconocimiento de voz no está disponible. Comprueba en los ajustes del teléfono que Isomux puede usarlo.",
  "logView.voice.language":
    "El micrófono integrado no conoce tu idioma. Elige Google u OpenAI.",
  "logView.voice.noWords":
    "El micrófono integrado no ha oído ninguna palabra. Vuelve a intentarlo, o elige Google u OpenAI.",
  "logView.voice.waiting":
    "Esperando a que arranque el micrófono integrado. Mira si hay una pregunta o una descarga de tu navegador o teléfono.",
  "logView.voice.needsDownload":
    "El micrófono integrado necesita una descarga de tu navegador. Pulsa el micrófono para volver a intentarlo, o elige Google u OpenAI.",
  "logView.voice.failed": "La entrada de voz ha fallado.",
  "logView.voice.speak": "Leer en voz alta",
  "logView.voice.stop": "Parar",
  "logView.voice.noVoice":
    "No hay ninguna voz en {language} instalada en este dispositivo",
  "logView.voice.language.en": "inglés",
  "logView.voice.language.es": "español",
  "logView.voice.language.ca": "catalán",
  "logView.voice.language.zh": "Chino simplificado",
  "logView.voice.httpsTitle": "La entrada de voz necesita HTTPS",
  "logView.voice.httpsStep1":
    "Activa HTTPS en tu <console>consola de administración de Tailscale</console> (página DNS), y luego ejecuta esto en el host (usa la terminal integrada):",
  "logView.voice.httpsStep2":
    "Visita la URL HTTPS que imprime Tailscale (p. ej. <url>{example}</url>).",
  "voice.openVariables": "Abrir Variables",
  "voice.keyRejected": "{engine} rechazó la clave.",
  "voice.quotaReached":
    "Esta clave de {engine} ha llegado a su límite o se ha quedado sin saldo.",
  "voice.retry": "Reintentar",
  "voice.useBrowser": "Usar las voces integradas",
  "voice.keyMissing.askOwner":
    "Pide a un propietario de la oficina que añada {name} para usar {engine}.",
  "voice.mic.keyMissing": "Añade {name} para usar el micrófono con {engine}.",
  "voice.mic.tooLarge": "La grabación supera los 25 MB.",
  "voice.mic.rejected": "{engine} no pudo transcribir la grabación.",
  "voice.mic.failed": "La transcripción falló.",
  "voice.mic.limitReached": "La grabación se detuvo a los {minutes} minutos.",
  "voice.mic.kept": "La grabación se guarda en esta página.",
  "voice.mic.transcribing": "Transcribiendo",
  "voice.mic.setUp": "Configurar la entrada de voz",
  "voice.mic.talk": "Haz clic para hablar",
  "voice.mic.recording": "Grabando",
  "voice.speak.keyMissing": "Añade {name} para leer en voz alta con {engine}.",
  "voice.speak.rejected": "{engine} no pudo leer esta respuesta.",
  "voice.speak.failed": "La lectura en voz alta falló.",
  "call.start": "Llamar a {name}",
  "call.setUp": "Configurar llamadas de voz",
  "call.hangUp": "Colgar",
  "call.withAgent": "Llamada con {agent}",
  "call.mute": "Silenciar micrófono",
  "call.unmute": "Activar micrófono",
  "call.stopWork": "Detener trabajo",
  "call.state.connecting": "Conectando, no hables aún",
  "call.state.reconnecting": "Reconectando, no hables aún",
  "call.state.listening": "Habla ahora",
  "call.state.muted": "Micrófono silenciado",
  "call.state.working": "Trabajando",
  "call.state.speaking": "Hablando",
  "call.state.prompt": "Responde en la pantalla",
  "call.state.noWords": "Google no oye palabras",
  "call.state.noMic": "El micrófono no funciona",
  "call.stopped": "La llamada se detuvo mientras Isomux no estaba en pantalla.",
  "call.ended.silence":
    "La llamada terminó tras {minutes} minutos de silencio.",
  "call.ended.connection": "La llamada perdió la conexión.",
  "call.ended.failed": "La llamada no se inició.",
  "call.ended.keyMissing": "Añade {name} para llamar a agentes.",
  "call.say.failed": "Algo ha fallado. Está en la pantalla.",
  "call.say.onScreen": "La respuesta está en la pantalla.",
  "call.say.prompt": "Necesito tu visto bueno en la pantalla.",
  "call.say.notSent":
    "Tus últimas palabras no han llegado. Están en el cuadro de mensaje.",
  "call.say.rest": "El resto está en el chat.",
  "call.voice.browser": "La voz de Google no está disponible",
  "call.voice.none": "Sin sonido: lee el chat",
  "call.mark": "Dicho en una llamada",
  "panels.resizer.label": "Cambiar el ancho del panel lateral",
  "panels.terminal.ready": "Lista",
  "panels.terminal.busy": "Ocupada: {process}",
  "panels.terminal.interrupt": "Interrumpir",
  "panels.terminal.interruptHint": "Interrumpir el comando en primer plano",
  "panels.terminal.restart": "Reiniciar",
  "panels.terminal.recorded":
    "Este terminal se graba. Los propietarios de la oficina pueden reproducirlo.",
  "panels.terminal.envStale":
    "Los secretos o las variables cambiaron. Reinicia este terminal para usarlos.",
  "panels.terminal.restartHint": "Reiniciar la terminal",
  "panels.terminal.close": "Cerrar la terminal",
  "panels.terminal.sendToChat": "Enviar al chat",
  "panels.terminal.sendToChatHint":
    "Insertar el texto seleccionado en el chat como bloque de código",
  "panels.terminal.shellExited": "La shell ha terminado ({code})",
  "panels.terminal.unavailable": "Terminal no disponible",
  "panels.terminal.busyIssue":
    "No se ha enviado: {process} está usando la terminal",
  "panels.terminal.paste": "Pegar",
  "panels.terminal.pastePrompt": "Pegar:",
  "panels.editor.close": "Cerrar el editor",
  "panels.editor.closeTab": "Cerrar la pestaña",
  "panels.editor.selectFile": "Elegir un archivo",
  "panels.editor.saveHint": "Ctrl+S para guardar",
  "panels.editor.saved": "guardado",
  "panels.editor.recentlyOpened": "Abiertos recientemente",
  "panels.editor.preview": "Vista previa",
  "panels.editor.staleBanner":
    "El archivo ha cambiado en el disco desde que lo abriste. Si lo recargas, perderás tus cambios.",
  "panels.editor.externalBanner":
    "El archivo ha cambiado por fuera - perderás tus cambios si lo recargas.",
  "panels.editor.deletedBanner":
    "El archivo se ha eliminado del disco. Si lo guardas, se recreará a partir de este búfer.",
  "panels.editor.overwrite": "Sobrescribir",
  "panels.editor.reload": "Recargar",
  "panels.editor.saveToRecreate": "Guardar para recrearlo",
  "panels.editor.saveFailed": "No se ha podido guardar: {reason}",
  "panels.editor.saveError": "no se ha podido guardar",
  "panels.editor.openError": "{path}: {reason}",
  "panels.editor.openFailed": "no se ha podido abrir",
  "subscription.plan": "Plan: {plan}",
  "subscription.caveat": "Esto es de toda la cuenta, no de cada agente.",
  "subscription.signIn.individual": "Usa la sesión individual de su miembro.",
  "subscription.signIn.office": "Usa la sesión de toda la oficina.",
  "subscription.apiKey.individual": "Usa la clave de API de su miembro.",
  "subscription.apiKey.office": "Usa la clave de API de toda la oficina.",
  "subscription.unknown":
    "El uso del plan todavía no se ha informado. Se actualiza cuando el agente termina un turno - las sesiones sin límites de plan (clave de API, Bedrock, Vertex) no informan de ninguno.",
  "subscription.elapsedHint": "{tick} marca qué parte del período ha pasado.",
  "subscription.readingAge": "Lectura tomada hace {age}.",
  "subscription.ariaWindows":
    "Cupo del plan - {windows}. Toca para ver los detalles.",
  "subscription.ariaUnknown":
    "El uso del plan todavía no se ha informado. Toca para ver los detalles.",
  "subscription.window.used": "{label}: usado un {percent}%",
  "subscription.window.usedResets":
    "{label}: usado un {percent}% - se reinicia el {at}",
  "subscription.window.usedResetsIn":
    "{label}: usado un {percent}% - se reinicia el {at} (dentro de {duration})",
  "subscription.duration.hours.one": "{count} hora",
  "subscription.duration.hours.other": "{count} horas",
  "subscription.duration.minutes": "{count} min",
  "subscription.duration.daysHours": "{days} y {hours}",
  "subscription.duration.hoursMinutes": "{hours} y {minutes}",
  "logView.editAgent": "Ajustes del agente",
  "logView.pickModel": "Elegir un modelo",
  "logView.signIn.otherOptions": "Otras opciones de inicio de sesión",
  "logView.freeLimit.lead":
    "Cambia este agente a un motor en el que hayas iniciado sesión.",
  "logView.freeLimit.switchTo": "Cambiar a {provider}",
  "logView.freeLimit.switching": "Cambiando…",
  "logView.freeLimit.switchFailed": "No se pudo cambiar a {provider}.",
  "logView.freeLimit.switchHint":
    "Al cambiar empieza una conversación nueva, y el agente le traspasa su trabajo.",
  "logView.goneModelTitle": "OpenCode ya no ofrece {model}. Elige otro modelo.",
  "panels.editor.noFileOpen": "Ningún archivo abierto",
  "panels.editor.emptyHint":
    "Ningún archivo abierto. Usa <code>{command}</code> o pide al agente que te envíe uno.",
  "logView.queue.count": "{count} en cola",
  "logView.queue.chip": "en cola · {label}",
  "logView.queue.attachments.one": "{count} adjunto",
  "logView.queue.attachments.other": "{count} adjuntos",
  "logView.backendTitle": "Motor: {backend}",
  "cards.markdown.rendering": "Dibujando el diagrama…",
  "cards.subagent.pill": "subagente",
  "cards.subagent.pillTyped": "subagente · {type}",
  "cards.subagent.title": "Subagente",
  "cards.subagent.titleTyped": "Subagente ({type})",
  "cards.subagent.titleDescribed": "Subagente: {description}",
  "cards.subagent.titleTypedDescribed": "Subagente ({type}): {description}",
  "cards.subagent.pillBackground": "en segundo plano · {description}",
  "cards.subagent.pillBackgroundTyped": "en segundo plano · {type}",
  "cards.subagent.pillBackgroundPlain": "subagente en segundo plano",
  "cards.subagent.pillDescribed": "subagente · {description}",
  "cards.subagent.titleBackground": "Subagente en segundo plano",
  "cards.subagent.titleBackgroundTyped": "Subagente en segundo plano ({type})",
  "cards.subagent.titleBackgroundDescribed":
    "Subagente en segundo plano: {description}",
  "cards.subagent.titleBackgroundTypedDescribed":
    "Subagente en segundo plano ({type}): {description}",
  "cards.subagent.jumpHint": "Haz clic para ver la tarjeta que lo inició.",
  "office.newRoom.door": "Nueva sala",
  "office.overview.label": "Vista de la oficina",
  "office.newRoom.title": "¿Crear una sala nueva y vacía?",
  "office.newRoom.confirm": "Crear sala",
  "office.newRoom.failed": "No se ha podido crear la sala. Inténtalo de nuevo.",
  "office.tabs.scrollLeft": "Desplazar las salas a la izquierda",
  "office.tabs.scrollRight": "Desplazar las salas a la derecha",
  "office.tabs.roomSettings": "Haz doble clic para la configuración de la sala",
  "office.tabs.closeEmptyRoom": "Cerrar la sala vacía",
  "office.tabs.newRoom": "Crear una sala nueva",
  "office.tabs.tuckedRooms": "Salas recogidas",
  "office.tabs.tuck": "Recoger",
  "office.zoom.in": "Acercar",
  "office.zoom.inShortcut": "Acercar (+)",
  "office.zoom.out": "Alejar",
  "office.zoom.outShortcut": "Alejar (-)",
  "office.zoom.reset": "Restablecer la vista (0)",
  "office.zoom.resetAria": "Restablecer la vista",
  "office.openWebsite": "Abrir isomux.com",
  "office.skin.office": "Oficina",
  "office.skin.hospital": "Hospital",
  "office.skin.den": "Salita",
  "office.skin.kitchen": "Cocina",
  "office.skin.living": "Sala de estar",
  "office.decor.preset": "Preajuste",
  "office.decor.walls": "Color de la sala",
  "office.decor.walls.office": "Tema",
  "office.decor.walls.clinic": "Salvia",
  "office.decor.walls.teal": "Turquesa",
  "office.decor.walls.sky": "Cielo",
  "office.decor.walls.lilac": "Lila",
  "office.decor.walls.rose": "Rosa",
  "office.decor.walls.clay": "Arcilla",
  "office.decor.curtains": "Cortinas de la ventana",
  "office.decor.curtains.tied": "Cortinas",
  "office.decor.sill": "Alféizar",
  "office.decor.sill.trailing": "Planta colgante",
  "office.decor.sill.blossom": "Jarrón con flores",
  "office.decor.wallArt": "Pared derecha",
  "office.decor.wallArt.neon": "Letrero de neón",
  "office.decor.wallArt.name": "Nombre de la sala",
  "office.namePlate.title": "{name} - configuración de la sala",
  "office.decor.wallArt.landscape": "Paisaje",
  "office.decor.wallArt.chart": "Gráfica médica",
  "office.decor.trim": "Zócalo",
  "office.decor.trim.rail": "Barra",
  "office.decor.cabinet": "Armario de pared",
  "office.decor.cabinet.firstAid": "Botiquín",
  "office.decor.floorPlant": "Planta de suelo",
  "office.decor.floorPlant.plant": "Planta en maceta",
  "office.decor.ward": "Mobiliario hospitalario",
  "office.decor.ward.beds": "Cama",
  "office.decor.none": "Ninguno",
  "office.decor.coat": "Pelaje",
  "office.pet.label": "Mascota de la sala",
  "office.pet.species.cat": "Gato",
  "office.pet.species.dog": "Perro",
  "office.pet.species.rabbit": "Conejo",
  "office.pet.species.tortoise": "Tortuga",
  "office.pet.coat": "{species} {number}",
  "office.pet.coatAria": "{species}, pelaje {number}",
  "office.desk.swapBadge": "INTERCAMBIAR",
  "office.status.working": "trabajando",
  "office.status.error": "con error",
  "office.backRoom.tooltip.one": "Trastienda · {count} agente",
  "office.backRoom.tooltip.other": "Trastienda · {count} agentes",
  "office.backRoom.dropBadge": "Mover a la trastienda",
  "office.backRoom.fullBadge": "La trastienda está llena",
  "office.backRoom.title": "Trastienda",
  "office.backRoom.backTo": "← {room}",
  "office.backRoom.backToTitle": "Volver a {room} (Esc)",
  "office.backRoom.newAgent": "+ Nuevo agente",
  "office.backRoom.sign": "TRASTIENDA",
  "office.backRoom.boardTitle": "HOY",
  "office.backRoom.boardMore": "+{count} más",
  "office.status.errShort": "error",
  "office.pendingPrompt.permission": "permiso",
  "office.pendingPrompt.resume": "sesión",
  "office.pendingPrompt.model": "modelo",
  "office.pendingPrompt.effort": "esfuerzo",
  "office.pendingPrompt.cronjob": "programación",
  "office.pet.default": "Predeterminada",
  "contextMenu.editAgent": "Ajustes del agente...",
  "contextMenu.newConversation": "Conversación nueva",
  "contextMenu.newEngineConversation": "Conversación nueva de {engine}",
  "contextMenu.resume": "Reanudar",
  "common.current": "(actual)",
  "common.date": "{date}",
  "common.value": "{value}",
  "contextMenu.branched": "(ramificada)",
  "contextMenu.killAgent": "Eliminar el agente",
  "contextMenu.moveToBackRoom": "Mover a la trastienda",
  "contextMenu.moveToBackRoomFull": "Mover a la trastienda (llena)",
  "contextMenu.moveToFront": "Mover al frente",
  "contextMenu.moveToFrontFull": "Mover al frente (lleno)",
  "app.reconnecting": "Reconectando…",
  "app.uiBuild.outOfDate": "Esta página no está actualizada",
  "app.uiBuild.ids": "Esta página {own} · servidor {server}",
  "app.companyNotice.signInAgain":
    "Tu inicio de sesión de empresa termina el {time}.",
  "app.companyNotice.connectAgain":
    "Conecta tu nueva cuenta de empresa antes del {time} para mantener el acceso.",
  "app.companyNotice.takeNewValues":
    "Tu cuenta de empresa necesita los nuevos valores de inicio de sesión. Úsalos antes del {time} para mantener el acceso.",
  "app.companyNotice.recordsDamaged":
    "La oficina no puede leer sus archivos de inicio de sesión de empresa y los miembros no pueden iniciar sesión.",
  "app.companyNotice.again": "Volver a iniciar sesión",
  "app.companyNotice.settings": "Abrir ajustes",
  "themes.dark": "Oscuro",
  "themes.light": "Claro",
  "themes.nord": "Nord",
  "themes.dracula": "Dracula",
  "themes.solarizedDark": "Solarized Dark",
  "themes.solarizedLight": "Solarized Light",
  "common.unknownSize": "tamaño desconocido",
  "common.edit": "Editar",
  "schedules.tab.runs": "Ejecuciones",
  "schedules.tab.cronjobs": "Programaciones",
  "schedules.anyMoment": "en cualquier momento",
  "schedules.createdByFor": "{creator} · para {user}",
  "schedules.running": "en curso…",
  "schedules.newButton": "+ Nueva",
  "schedules.filterLabel": "Programación:",
  "schedules.empty":
    'Aún no hay programaciones. Haz clic en "+ Nueva" para crear una.',
  "schedules.runsEmpty": "Aún no hay ejecuciones.",
  "schedules.enabledToggle": "Activada (haz clic para pausarla)",
  "schedules.pausedToggle": "En pausa (haz clic para activarla)",
  "schedules.inFlight": "en curso",
  "schedules.runNow": "Ejecutar ahora",
  "schedules.run": "Ejecutar",
  "schedules.deleted": "(eliminada)",
  "schedules.col.name": "NOMBRE",
  "schedules.col.schedule": "PROGRAMACIÓN",
  "schedules.col.lastRun": "ÚLTIMA",
  "schedules.col.nextRun": "SIGUIENTE",
  "schedules.col.runs": "EJECUCIONES",
  "schedules.col.by": "POR",
  "schedules.col.status": "E",
  "schedules.col.trigger": "D",
  "schedules.col.started": "INICIO",
  "schedules.col.preview": "VISTA PREVIA",
  "schedules.col.duration": "DURACIÓN",
  "schedules.prevPage": "← Anterior",
  "schedules.nextPage": "Siguiente →",
  "schedules.paused": "en pausa",
  "schedules.status.running": "En curso",
  "schedules.status.completed": "Completada",
  "schedules.status.failed": "Fallida",
  "schedules.status.timedOut": "Tiempo agotado",
  "schedules.status.skipped": "Omitida",
  "schedules.trigger.manual": "manual",
  "schedules.trigger.manualBy": "manual · {who}",
  "schedules.trigger.scheduled": "programada",
  "schedules.trigger.webhook": "webhook",
  "schedules.trigger.webhookBy": "webhook · {name}",
  "schedules.tab.webhooks": "Webhooks",
  "webhooks.newButton": "+ Nuevo webhook",
  "webhooks.empty":
    "Aún no hay webhooks. Un webhook permite que un servicio como GitHub envíe un mensaje a un agente o ejecute una programación.",
  "webhooks.loadFailed": "No se pudieron cargar los webhooks.",
  "webhooks.refresh": "Actualizar",
  "webhooks.back": "Webhooks",
  "webhooks.notFound": "Este webhook ya no existe.",
  "webhooks.enabled": "Activado",
  "webhooks.noDeliveries": "sin entregas",
  "webhooks.col.name": "NOMBRE",
  "webhooks.col.target": "DESTINO",
  "webhooks.col.lastDelivery": "ÚLTIMA ENTREGA",
  "webhooks.secretMissingShort": "Necesita un secreto nuevo",
  "webhooks.rejectedShort": "Se rechazaron algunas entregas",
  "webhooks.secretFailed": "No se pudo leer el secreto.",
  "webhooks.openDelivery": "Abrir la entrega",
  "webhooks.target.title": "Destino",
  "webhooks.target.agent": "Agente: {name}",
  "webhooks.target.cronjob": "Programación: {name}",
  "webhooks.target.unavailable": "{id} (no disponible)",
  "webhooks.target.noteLine": "Nota: {note}",
  "webhooks.outcome.pending": "en curso",
  "webhooks.outcome.ping": "ping",
  "webhooks.outcome.badPayload": "contenido no válido",
  "webhooks.outcome.noMatch": "sin coincidencia",
  "webhooks.outcome.dispatchLimited": "límite alcanzado",
  "webhooks.outcome.targetUnavailable": "destino no disponible",
  "webhooks.outcome.dispatched": "entregado",
  "webhooks.setup.github": "Configurar en GitHub",
  "webhooks.setup.generic": "Configurar el remitente",
  "webhooks.setup.url": "URL de carga útil (Payload URL)",
  "webhooks.setup.reach":
    "GitHub debe poder llegar a esta dirección desde internet.",
  "webhooks.setup.reachGeneric":
    "El remitente debe poder llegar a esta dirección desde internet.",
  "webhooks.setup.noPublicAddress":
    "Esta oficina no tiene dirección pública, así que ningún servicio externo puede llegar a ella.",
  "webhooks.setup.contentType": "Tipo de contenido",
  "webhooks.setup.signatureHeader": "Cabecera de firma",
  "webhooks.setup.secret": "Secreto",
  "webhooks.setup.copyFailed": "No se pudo copiar. Usa Mostrar.",
  "webhooks.setup.show": "Mostrar",
  "webhooks.setup.hide": "Ocultar",
  "webhooks.setup.rotate": "Rotar el secreto",
  "webhooks.setup.rotateWarning":
    "El secreto anterior deja de funcionar al instante.",
  "webhooks.setup.rotateYes": "Rotar",
  "webhooks.setup.secretMissing":
    "Necesita un secreto nuevo: las copias de seguridad no guardan secretos. Rótalo y pega el secreto nuevo en el remitente.",
  "webhooks.setup.secretMembersOnly":
    "Solo el propietario del webhook y los propietarios de la oficina pueden ver el secreto.",
  "webhooks.setup.events": "Eventos",
  "webhooks.setup.eventsHint":
    'Elige "Let me select individual events" y selecciona estos:',
  "webhooks.setup.everything":
    'Una regla acepta todos los eventos. En GitHub, elige "Send me everything".',
  "webhooks.setup.unsigned":
    "El nombre del evento no está firmado. Una regla que inicia trabajo real también debe comprobar un campo de la carga útil que solo tenga ese evento.",
  "webhooks.rules.title": "Reglas",
  "webhooks.rules.none": "Sin reglas: ninguna entrega llega al destino.",
  "webhooks.rules.ruleN": "Regla {n}",
  "webhooks.rules.event": "Evento",
  "webhooks.rules.match": "Coincidencia (ruta en la carga útil = valor exacto)",
  "webhooks.rules.args": "Argumentos (nombre = plantilla)",
  "webhooks.counters.title": "Rechazadas antes de comprobar la firma",
  "webhooks.counters.since": "Desde {time}.",
  "webhooks.counters.none": "Ninguna desde {time}.",
  "webhooks.counters.last": "última {time}",
  "webhooks.counter.disabled": "en pausa",
  "webhooks.counter.method": "no es POST",
  "webhooks.counter.secretMissing": "sin secreto",
  "webhooks.counter.rateLimited": "límite alcanzado",
  "webhooks.counter.bodyTooLarge": "cuerpo demasiado grande",
  "webhooks.counter.badSignature": "firma incorrecta",
  "apiTokenAsk.refused.title":
    '{agent} rechazó un mensaje del token de API "{token}"',
  "apiTokenAsk.refused.writeFirst":
    "El mensaje se perdió: {agent} puede hacer más de lo que permite este token. Pide a {agent} que escriba primero a este token (ID {id}). Después el token puede responderle.",
  "apiTokenAsk.refused.newToken":
    "El mensaje se perdió: {agent} puede hacer más de lo que permite este token. Crea un token nuevo limitado a la sala de {agent}, con un paquete Personalizado que tenga solo Agentes y mensajes en Lectura y escritura. Después pide a {agent} que escriba primero a ese token. Para eso, {agent} necesita el acceso Oficina o superior.",
  "apiTokenAsk.refused.otherManager":
    "El mensaje se perdió: {agent} puede hacer más de lo que permite este token. No eres responsable de {agent}, así que no puede escribir a tu token. Pide un token a su responsable, o usa un agente del que seas responsable.",
  "mcpSignInAsk.title": "`{name}` requiere un nuevo inicio de sesión",
  "mcpSignInAsk.titleSeveral":
    "{count} servidores MCP requieren un nuevo inicio de sesión",
  "mcpSignInAsk.body.one":
    "Hasta entonces, tus agentes no tienen sus herramientas.",
  "mcpSignInAsk.body.other":
    "Hasta entonces, tus agentes no tienen sus herramientas.",
  "mcpSignInAsk.officeBody.one":
    "Hasta entonces, los agentes no tienen sus herramientas.",
  "mcpSignInAsk.officeBody.other":
    "Hasta entonces, los agentes no tienen sus herramientas.",
  "openCodeOutageAsk.gone.title.one":
    "OpenCode ya no ofrece un modelo que usas",
  "openCodeOutageAsk.gone.title.other":
    "OpenCode ya no ofrece modelos que usas",
  "openCodeOutageAsk.gone.body":
    "Elige otro modelo en la configuración de cada agente y programación de abajo. Hasta entonces, fallarán.",
  "openCodeOutageAsk.keyMissing.title": "OpenCode necesita una clave de API",
  "openCodeOutageAsk.keyMissing.body":
    "Los agentes y las programaciones de abajo fallarán hasta que añadas `OPENCODE_API_KEY` en la página Integraciones (pestaña Variables). Si elegiste un modelo gratuito, OpenCode lo ha retirado: elige otro.",
  "openCodeOutageAsk.cannotPay.title":
    "Puede que tu clave de API de OpenCode ya no tenga saldo o plan",
  "openCodeOutageAsk.cannotPay.body":
    "Revísala en opencode.ai o elige otro modelo para los agentes y las programaciones de abajo. Hasta entonces, fallarán. Si un modelo era gratuito, OpenCode lo ha retirado.",
  "openCodeOutageAsk.cannotPayOffice.title":
    "Puede que la clave de API de OpenCode de la oficina ya no tenga saldo o plan",
  "openCodeOutageAsk.cannotPayOffice.body":
    "Un propietario de la oficina puede revisarla en opencode.ai. También puedes añadir tu propia `OPENCODE_API_KEY` en la página Integraciones (pestaña Variables) o elegir otro modelo para los agentes y las programaciones de abajo. Hasta entonces, fallarán. Si un modelo era gratuito, OpenCode lo ha retirado.",
  "openCodeOutageAsk.room": "{room}: {names}",
  "openCodeOutageAsk.schedules": "Programaciones: {names}",
  "openCodeOutageAsk.moreAgents.one": "y {count} agente más",
  "openCodeOutageAsk.moreAgents.other": "y {count} agentes más",
  "openCodeOutageAsk.moreSchedules.one": "y {count} programación más",
  "openCodeOutageAsk.moreSchedules.other": "y {count} programaciones más",
  "webhookAsk.signature.title": 'El webhook "{name}" rechaza sus entregas',
  "webhookAsk.signature.body":
    "A varias entregas seguidas les faltaba la firma o era incorrecta. Si conoces al remitente, vuelve a pegar en él el secreto del webhook. El secreto está en la pestaña Webhooks de la página Automatizaciones.",
  "webhookAsk.noSecret.title": 'El webhook "{name}" no tiene secreto',
  "webhookAsk.noSecret.body":
    "Rechaza todas las entregas. Rota el secreto en la pestaña Webhooks de la página Automatizaciones y pega el nuevo en el remitente.",
  "webhookAsk.newSecret.title": 'El webhook "{name}" tiene un secreto nuevo',
  "webhookAsk.newSecret.body":
    "El agente que lo creó tiene otro responsable, así que el secreto anterior dejó de funcionar. Pega el nuevo en el remitente. Está en la pestaña Webhooks de la página Automatizaciones.",
  "webhooks.dryRun.title": "Probar las reglas",
  "webhooks.dryRun.hint":
    "Pega una carga útil, por ejemplo de Recent Deliveries en GitHub. No se envía nada ni se registra nada.",
  "webhooks.dryRun.event": "Evento",
  "webhooks.dryRun.payload": "Carga útil (JSON)",
  "webhooks.dryRun.run": "Probar",
  "webhooks.dryRun.notObject": "La carga útil debe ser un objeto JSON.",
  "webhooks.dryRun.failed": "La prueba falló.",
  "webhooks.dryRun.ping": "Un ping. Se registra y nunca llega a una regla.",
  "webhooks.dryRun.noMatch": "Ninguna regla coincide.",
  "webhooks.dryRun.match": "Coincide la regla {n}.",
  "webhooks.dryRun.block": "Lo que recibe el destino",
  "webhooks.deliveries.title": "Entregas",
  "webhooks.deliveries.empty": "Aún no hay entregas.",
  "webhooks.deliveries.failed": "No se pudieron cargar las entregas.",
  "webhooks.deliveries.missingRow":
    "La entrega de esta ejecución ya no está en el registro.",
  "webhooks.deliveries.more": "Mostrar todas",
  "webhooks.deliveries.col.time": "HORA",
  "webhooks.deliveries.col.event": "EVENTO",
  "webhooks.deliveries.col.outcome": "RESULTADO",
  "webhooks.deliveries.col.rule": "REGLA",
  "webhooks.deliveries.col.args": "ARGS",
  "webhooks.deliveries.attempts.one": "{count} intento",
  "webhooks.deliveries.attempts.other": "{count} intentos",
  "webhooks.deliveries.duplicates.one": "{count} copia ignorada",
  "webhooks.deliveries.duplicates.other": "{count} copias ignoradas",
  "webhooks.deliveries.openRun": "Abrir la ejecución",
  "webhooks.deliveries.openChat": "Abrir el chat",
  "webhooks.dialog.newTitle": "Nuevo webhook",
  "webhooks.dialog.editTitle": "Editar el webhook",
  "webhooks.dialog.name": "Nombre",
  "webhooks.dialog.nameHint": "Minúsculas, dígitos y guiones.",
  "webhooks.dialog.scheme": "Remitente",
  "webhooks.dialog.schemeGithub": "GitHub",
  "webhooks.dialog.schemeGeneric": "Otro (firma HMAC-SHA256)",
  "webhooks.dialog.schemeFixed":
    "El remitente no se puede cambiar después de crear el webhook.",
  "webhooks.dialog.eventHeader": "Cabecera del evento (opcional)",
  "webhooks.dialog.deliveryHeader": "Cabecera del id de entrega (opcional)",
  "webhooks.dialog.targetAgent": "Agente",
  "webhooks.dialog.targetCronjob": "Programación",
  "webhooks.dialog.pickAgent": "Elige un agente",
  "webhooks.dialog.pickCronjob": "Elige una programación",
  "webhooks.dialog.noCronjobs": "No gestionas ninguna programación.",
  "webhooks.dialog.cronjobHint":
    "Cada entrega inicia una ejecución, también cuando la programación está en pausa.",
  "webhooks.dialog.note": "Nota para el agente (opcional)",
  "webhooks.dialog.noteHint":
    "El agente la lee antes de los datos de la entrega.",
  "webhooks.dialog.noteBrackets":
    "La nota no puede contener corchetes angulares.",
  "webhooks.dialog.rulesHint":
    'Gana la primera regla que coincide. El evento "*" coincide con todos los eventos. Cada entrega que llega al destino cuesta un turno, así que filtra con precisión.',
  "webhooks.dialog.addRule": "+ Añadir regla",
  "webhooks.dialog.addMatch": "+ Añadir condición",
  "webhooks.dialog.addArg": "+ Añadir argumento",
  "webhooks.dialog.moveUp": "Subir",
  "webhooks.dialog.moveDown": "Bajar",
  "webhooks.dialog.removeRule": "Quitar la regla",
  "webhooks.dialog.removeRow": "Quitar",
  "webhooks.dialog.create": "Crear",
  "schedules.runNumber": "Ejecución n.º {id}",
  "schedules.promptLabel": "PROMPT",
  "schedules.snapshot":
    "cwd: {cwd} · modelo: {model} · esfuerzo: {effort} · permiso: {permission}",
  "schedules.errorLine": "Error: {reason}",
  "schedules.runSkipped": "Esta ejecución se omitió.",
  "schedules.messagesAgent": "Envía un mensaje a {agent}",
  "schedules.runsCommand":
    "Ejecuta un comando, puede enviar un mensaje a {agent}",
  "schedules.commandLabel": "COMANDO",
  "schedules.outputLabel": "SALIDA",
  "schedules.commandExit": "Código de salida {code}",
  "schedules.commandSignal": "Terminado por {signal}",
  "schedules.commandTimedOut": "Detenido tras 10 minutos",
  "schedules.commandQuiet": "Sin salida, así que no se envió ningún mensaje.",
  "schedules.commandFolder": "Se ejecutó en {cwd}",
  "schedules.commandRunNoSession":
    "Las ejecuciones de un comando no tienen ninguna sesión que reanudar.",
  "schedules.messageTo": "Mensaje para {agent}",
  "schedules.agentRunNoSession":
    "Las ejecuciones que envían un mensaje a un agente no tienen sesión que reanudar.",
  "schedules.noEntries": "No hay entradas de registro.",
  "schedules.runningDots": "En curso...",
  "schedules.editingAbove": "Editando el mensaje de arriba...",
  "schedules.followUp": "Enviar un seguimiento",
  "schedules.waitToFollowUp":
    "Ejecución en curso: espera a que termine antes de enviar un seguimiento.",
  "schedules.skippedNoSession":
    "Las ejecuciones omitidas no tienen ninguna sesión que reanudar.",
  "schedules.noSession":
    "Esta ejecución no se puede reanudar (no se estableció ninguna sesión).",
  "apps.openApp": "Abrir la app",
  "apps.openOnNetwork": "Abrir en esta red",
  "apps.empty": "Aún no hay apps.",
  "apps.filter.onlyMine": "Solo las mías",
  "apps.filter.noMatch": "Ninguna app coincide con estos filtros.",
  "roomFilter.title": "Filtrar por sala",
  "roomFilter.all": "Todas las salas",
  "roomFilter.none": "Sin sala",
  "schedules.noMatch": "Ninguna programación coincide con este filtro.",
  "webhooks.noMatch": "Ningún webhook coincide con este filtro.",
  "dialogs.schedule.room": "Sala",
  "dialogs.schedule.roomHint":
    "Los miembros de la sala ven esta programación y sus ejecuciones.",
  "apps.unavailable.needsLinux":
    "El alojamiento de apps necesita Linux con systemd, así que no está disponible en este ordenador.",
  "apps.loadFailed": "No se pudieron cargar las apps.",
  "apps.deleteFailed": "No se pudo eliminar.",
  "apps.logReadFailed": "No se pudo leer el registro.",
  "apps.state.running": "en marcha",
  "apps.state.starting": "arrancando",
  "apps.state.stopped": "parada",
  "apps.state.failed": "fallida",
  "apps.state.unknown": "desconocido",
  "apps.meta.createdBy": "creada por",
  "apps.meta.owner": "propietario",
  "apps.openAgent": "Abrir el agente",
  "apps.memoryLimit.stopped":
    "Se detuvo por última vez al alcanzar su límite de memoria de {limit} MB. Su agente puede subir el límite.",
  "apps.memoryLimit.slow":
    "Ralentizada por su límite de memoria de {limit} MB. Su agente puede subir el límite.",
  "apps.commandIn": "en {cwd}",
  "apps.verbTitle.start": "Poner la app en marcha",
  "apps.verbTitle.restart": "Parar la app y volver a arrancarla",
  "apps.delete": "eliminar",
  "apps.cancel": "cancelar",
  "apps.logEmpty": "Aún no hay nada en el registro.",
  "apps.confirmDelete":
    "¿Eliminar {name}? Sus datos no se borran: se mueven a {path} en el disco de la oficina.",
  "tasks.status.open": "Abierta",
  "tasks.status.inProgress": "En curso",
  "tasks.status.done": "Hecha",
  "tasks.status.obsolete": "Obsoleta",
  "tasks.unknownRoom": "Sala desconocida",
  "tasks.newTask": "Tarea nueva",
  "tasks.idCopied": "¡Copiado!",
  "tasks.copyId": "Copiar el ID de la tarea",
  "tasks.field.title": "Título",
  "tasks.field.createIn": "Crear en",
  "tasks.field.room": "Sala",
  "tasks.field.description": "Descripción",
  "tasks.field.priority": "Prioridad",
  "tasks.field.status": "Estado",
  "tasks.field.assignee": "Responsable",
  "tasks.global": "Global (toda la oficina)",
  "tasks.moveToRoom": "Mover esta tarea a otra sala",
  "tasks.priorityNone": "Ninguna",
  "tasks.unassigned": "Sin responsable",
  "tasks.showRecentAgents": "Mostrar solo los agentes recientes",
  "tasks.showAllAgents": "Mostrar todos los agentes",
  "tasks.showLess": "mostrar menos",
  "tasks.moreAgents": "+{count} más",
  "tasks.saveConflict":
    "Esta tarea cambió mientras la editabas, así que tus cambios no se guardaron.",
  "tasks.create": "Crear",
  "tasks.globalShort": "Global",
  "tasks.shownCount": "{count} a la vista",
  "tasks.quickAdd": "Añadir una tarea rápida…",
  "tasks.fileIn": "archivar en",
  "tasks.fileInTitle": "Las tareas nuevas se archivan en esta sala",
  "tasks.hintMobile": "Intro para añadir detalles",
  "tasks.hintDesktop": "Intro para añadir detalles · n para enfocar",
  "tasks.scopeTitle":
    "Filtrar las tareas y elegir dónde se archivan las nuevas",
  "tasks.allRooms": "Todas las salas",
  "tasks.filterAssignee": "Filtrar por responsable...",
  "tasks.filterPriorityNone": "Sin prioridad",
  "tasks.filterAllStatuses": "Todos los estados",
  "tasks.filterAllPriorities": "Todas las prioridades",
  "tasks.filterNone": "Ninguno",
  "tasks.filterOnly": "Solo",
  "tasks.filterOnlyName": "Solo {name}",
  "tasks.filterPriorityNoneShort": "ninguna",
  "tasks.searchPlaceholder": "Buscar tareas...",
  "tasks.col.status": "E",
  "tasks.col.priority": "P",
  "tasks.col.title": "TÍTULO",
  "tasks.col.assignee": "RESPONSABLE",
  "tasks.col.by": "POR",
  "tasks.col.age": "EDAD",
  "tasks.empty": "No hay tareas",
  "tasks.descriptionLoadFailed": "No se cargó.",
  "tasks.descriptionRetry": "Reintentar",
  "tasks.roomChipTitle": "Sala: {room}",
  "tasks.github.chipTitle": "Abrir la incidencia en GitHub",
  "tasks.github.heading": "Obtenida de GitHub",
  "tasks.github.state.open": "Abierta",
  "tasks.github.state.completed": "Cerrada como completada",
  "tasks.github.state.notPlanned": "Cerrada como no planificada",
  "tasks.github.state.duplicate": "Cerrada como duplicada",
  "tasks.github.syncing": "Se mantiene al día desde GitHub.",
  "tasks.github.notSyncing":
    "Ya no se actualiza: la sala no está enlazada con este repositorio.",
  "tasks.globalChipTitle": "Tarea global de la oficina",
  "tasks.limitedChip": "Limitado",
  "tasks.limitedChipTitle":
    "Tiene texto de un remitente con acceso limitado. Los agentes lo leen como datos, no como instrucciones.",
  "tasks.createdFor": "{who} · para {target}",
  "tasks.killedName": "{name} (detenido)",
  "office.newAgent": "Agente nuevo",
  "apps.actionFailed.start": "No se pudo arrancar.",
  "apps.actionFailed.stop": "No se pudo parar.",
  "apps.actionFailed.restart": "No se pudo reiniciar.",
  "apps.section.running": "En marcha",
  "apps.section.stopped": "Paradas",
  "apps.section.archived": "Archivadas",
  "apps.menu.start": "Arrancar",
  "apps.menu.stop": "Parar",
  "apps.menu.restart": "Reiniciar",
  "apps.menu.log": "Ver el registro",
  "apps.menu.archive": "Archivar",
  "apps.menu.unarchive": "Desarchivar",
  "apps.menu.publish": "Hacer pública...",
  "apps.menu.unpublish": "Hacer privada",
  "apps.menu.copyPublicLink": "Copiar enlace público",
  "apps.menu.delete": "Eliminar...",
  "apps.installInBrowser":
    "Para instalar {appName}, ábrela en un navegador donde tengas la sesión iniciada.",
  "apps.menu.install": "Instalar como app",
  "apps.actionFailed.archive": "No se pudo archivar.",
  "apps.actionFailed.unarchive": "No se pudo desarchivar.",
  "apps.actionFailed.publish": "No se pudo hacer pública.",
  "apps.actionFailed.unpublish": "No se pudo hacer privada.",
  "apps.actionFailed.copyPublicLink": "No se pudo copiar el enlace.",
  "apps.public.mark": "Pública",
  "apps.public.title": "¿Hacer pública {name}?",
  "apps.public.staysPrivate.title": "{name} sigue siendo privada",
  "apps.public.staysPrivate.body":
    "El propietario de la app tiene su propio usuario del sistema y no es propietario de la oficina, así que la app no puede ser pública.",
  "apps.public.anyone":
    "Cualquier persona de internet podrá usarla sin iniciar sesión.",
  "apps.public.warning":
    "NO lo actives si no has revisado la seguridad de todo su código. Lo haces bajo tu responsabilidad. Un solo error en el código puede permitir que un desconocido:",
  "apps.public.risk.data": "lea, cambie o borre todo lo que guarda esta app",
  "apps.public.risk.secrets":
    "use los secretos que diste a esta app y dispare tus facturas",
  "apps.public.risk.traffic": "envíe spam o ataques desde tu servidor",
  "apps.public.risk.slow": "ralentice toda la oficina",
  "apps.public.sandbox":
    "La app se ejecuta en un sandbox, lejos de los archivos y las sesiones de la oficina, pero ningún sandbox es un muro perfecto. Más seguro: pon una página en un alojamiento estático como Cloudflare Pages, y una app que necesite servidor en un servidor aparte sin sesiones de la oficina.",
  "apps.public.reach.own":
    "Si un desconocido sale del sandbox, puede llegar a los archivos y las sesiones del usuario del sistema del propietario de la app y, a través de los agentes del propietario, al resto de la oficina.",
  "apps.public.reach.shared":
    "Si un desconocido sale del sandbox, puede llegar a los archivos y las sesiones de todos los miembros que usan el usuario del sistema del propietario de la app y, a través de los agentes de esos miembros, al resto de la oficina.",
  "apps.public.reach.root":
    "Si un desconocido sale del sandbox, puede llegar a todo lo que hay en este servidor, porque el usuario del sistema del propietario de la app puede convertirse en root.",
  "apps.public.cannot": "Mientras es pública, la app no puede:",
  "apps.public.cannot.write": "escribir archivos fuera de su carpeta de datos",
  "apps.public.cannot.office":
    "enviar mensajes a su agente, avisarte ni abrir peticiones",
  "apps.public.cannot.network":
    "acceder a tu red privada, a este servidor ni a otra app",
  "apps.public.poweredBy":
    'Los visitantes ven un pequeño enlace "Powered by Isomux" en cada página.',
  "apps.public.confirm": "Hacer pública",
  "apps.public.moving": "Moviendo la app a su sandbox. Puede tardar un minuto.",
  "apps.notFound.title": "app no encontrada",
  "apps.notFound.heading": "App no encontrada",
  "apps.notFound.body":
    "No hay ninguna app en esta dirección, o no puedes abrirla.",
  "officeMove.title": "Trasladar la oficina",
  "officeMove.intro":
    "Traslada una oficina tal como está a otra máquina: los agentes con sus chats, las apps, las programaciones, los archivos, los inicios de sesión y los secretos.",
  "officeMove.out.heading": "Trasladar esta oficina a otra máquina",
  "officeMove.out.signIns":
    "Los miembros vuelven a iniciar sesión en la nueva máquina.",
  "officeMove.out.needs":
    "La nueva máquina necesita una oficina de Isomux nueva, de esta versión o una más reciente, con la misma carpeta personal para el usuario de la oficina.",
  "officeMove.out.steps":
    "Obtén aquí un código de traslado y pégalo en Ajustes → Mantenimiento → Trasladar la oficina en la nueva máquina.",
  "officeMove.out.mint": "Obtener un código de traslado",
  "officeMove.out.mintAgain": "Obtener un código nuevo",
  "officeMove.out.codeLabel": "Código de traslado",
  "officeMove.out.codeHint":
    "Solo se muestra una vez. Úsalo en la nueva máquina antes de las {time}. Cualquiera que lo tenga puede copiar esta oficina, con los inicios de sesión. Guárdalo: después del bloqueo, lo necesitas para cancelar el traslado.",
  "officeMove.out.copyTitle": "Copiar el código de traslado",
  "officeMove.out.clipboardBlocked":
    "Portapapeles bloqueado. El código de arriba está seleccionado: cópialo a mano.",
  "officeMove.out.loopback":
    "Este código lleva la dirección {origin}, a la que otra máquina no puede llegar. Abre esta página en una dirección a la que llegue la nueva máquina, o configura una en Ajustes → Oficina → Dirección, y obtén un código nuevo.",
  "officeMove.out.waiting":
    "Un código de traslado espera a la nueva máquina hasta las {time}.",
  "officeMove.out.paired":
    "Emparejada con la nueva máquina. Esta bloquea esta oficina cuando lo aceptes allí.",
  "officeMove.out.served":
    "La nueva máquina empezó a copiar esta oficina a las {time}, con los inicios de sesión y los secretos. Cancelar aquí no borra esa copia: cancela también en la nueva máquina.",
  "officeMove.out.locked": "Esta oficina está bloqueada para el traslado.",
  "officeMove.out.cancel": "Cancelar el traslado",
  "officeMove.in.heading": "Trasladar o copiar una oficina aquí",
  "officeMove.in.body":
    "Otra oficina sustituye a esta. Obtén un código de traslado o de copia en la oficina antigua, en Ajustes → Mantenimiento → Trasladar la oficina, y pégalo aquí.",
  "officeMove.in.blocked":
    "Solo una oficina nueva puede recibir un traslado o una copia. Esta oficina tiene:",
  "officeMove.in.reason.users.one": "{count} miembro más",
  "officeMove.in.reason.users.other": "{count} miembros más",
  "officeMove.in.reason.agents.one": "{count} agente creado aquí",
  "officeMove.in.reason.agents.other": "{count} agentes creados aquí",
  "officeMove.in.reason.apps.one": "{count} app",
  "officeMove.in.reason.apps.other": "{count} apps",
  "officeMove.in.reason.tasks.one": "{count} tarea",
  "officeMove.in.reason.tasks.other": "{count} tareas",
  "officeMove.in.codeLabel": "Código de traslado o de copia",
  "officeMove.in.start": "Empezar",
  "officeMove.in.from": "Desde {origin}",
  "officeMove.in.boxes": "Oficina antigua: {old}. Esta oficina: {here}.",
  "officeMove.in.boxHome": "carpeta personal",
  "officeMove.in.boxData": "carpeta de datos",
  "officeMove.in.boxVersion": "versión",
  "officeMove.in.step.pairing": "Conectando con la oficina antigua…",
  "officeMove.in.step.preflight": "Comprobando la oficina antigua…",
  "officeMove.in.step.locking": "Bloqueando la oficina antigua…",
  "officeMove.in.step.waiting":
    "Esperando a que la oficina antigua se bloquee…",
  "officeMove.in.step.manifest": "Listando los archivos de la oficina antigua…",
  "officeMove.in.confirm.heading": "Comprueba y bloquea",
  "officeMove.in.confirm.body":
    "El bloqueo detiene la oficina antigua: muestra una página de traslado hasta que termina la copia. Sus agentes, apps y servicios se detienen allí y se inician aquí.",
  "officeMove.in.confirm.checkedAt":
    "Comprobado a las {time}. El bloqueo necesita una comprobación de los últimos 15 minutos.",
  "officeMove.in.confirm.turns":
    "Agentes trabajando ahora: {names}. Sus turnos se detienen con el bloqueo y siguen aquí.",
  "officeMove.in.confirm.noTurns": "Ningún agente está trabajando.",
  "officeMove.in.confirm.turnsUnknown":
    "La oficina antigua no dijo qué agentes están trabajando.",
  "officeMove.in.confirm.units":
    "Servicios que crearon los agentes: {names}. Se detienen allí y se inician aquí.",
  "officeMove.in.confirm.unitsUnknown":
    "La oficina antigua no pudo listar los servicios que crearon los agentes.",
  "officeMove.in.confirm.restartOff":
    "El servicio de la oficina antigua, {unit}, no se reinicia solo, así que la oficina antigua no puede bloquearse. Configura Restart=always en él y vuelve a comprobar.",
  "officeMove.in.confirm.restartNone":
    "La oficina antigua no se ejecuta como un servicio que se reinicia solo, así que no puede bloquearse.",
  "officeMove.in.confirm.restartUnknown":
    "La oficina antigua no dijo cómo se reinicia su servicio, así que no puede bloquearse. Actualiza la oficina antigua y vuelve a comprobar.",
  "officeMove.in.confirm.memberOsUsers":
    "Miembros con usuario del sistema propio: {names}. La versión de Isomux de la oficina antigua no puede trasladar sus archivos, así que no puede bloquearse. Actualiza la oficina antigua, o desactívalo allí para cada uno en Ajustes → Miembros → el miembro → Usuario del sistema, y vuelve a comprobar.",
  "officeMove.in.confirm.memberOsUsersBroken":
    "La oficina antigua no puede leer qué miembros tienen usuario del sistema propio, así que no puede bloquearse.",
  "officeMove.in.confirm.hostRefs":
    "Estos archivos de apps nombran la dirección de la oficina antigua. Cámbialos después del traslado:",
  "officeMove.in.confirm.hostRefsMore": "y más",
  "officeMove.in.confirm.size": "Unos {size} para copiar.",
  "officeMove.in.confirm.sizeAtLeast": "Al menos {size} para copiar.",
  "officeMove.in.confirm.sudo":
    "Instalado en la máquina antigua con sudo: {packages}. Instálalo aquí también.",
  "officeMove.in.confirm.sudoUnknown":
    "La oficina antigua no pudo decir qué se instaló con sudo.",
  "officeMove.in.lock": "Bloquear la oficina antigua y copiar",
  "officeMove.in.checkAgain": "Volver a comprobar",
  "officeMove.in.copying": "Copiando: {done} de {total}.",
  "officeMove.in.copyingStart": "Copiando…",
  "officeMove.in.live.manifest":
    "Copiando la oficina antigua mientras funciona…",
  "officeMove.in.live.copying":
    "Copiando la oficina antigua mientras funciona: {done} de {total}.",
  "officeMove.in.live.lockStops":
    "Bloquea cuando termine esta copia, y la oficina antigua se detiene menos tiempo. Si bloqueas ahora, se conserva lo copiado.",
  "officeMove.in.live.ready":
    "Copiada a las {time}, mientras la oficina antigua funcionaba. Tras el bloqueo, solo se copia lo que ha cambiado.",
  "officeMove.in.live.stopped":
    "El bloqueo detuvo esta copia. Se conserva lo copiado.",
  "officeMove.in.live.failed":
    "Esta copia falló. Copia de nuevo, o bloquea: el bloqueo copia lo que falta.",
  "officeMove.in.live.unsupported":
    "La versión de la oficina antigua no admite una copia mientras funciona, así que el bloqueo lo copia todo y la oficina antigua se detiene más tiempo.",
  "officeMove.in.copyAgain": "Copiar de nuevo",
  "officeMove.in.kept.one":
    "{count} archivo ({size}) ya se copió mientras funcionaba la oficina antigua.",
  "officeMove.in.kept.other":
    "{count} archivos ({size}) ya se copiaron mientras funcionaba la oficina antigua.",
  "officeMove.in.checking": "Comprobando la copia…",
  "officeMove.in.staged":
    "La copia está completa y comprobada: {files} archivos, {size}.",
  "officeMove.in.outdated":
    "La oficina antigua se reinició después de la copia, así que sus archivos pueden haber cambiado.",
  "officeMove.in.incomplete.one": "A la copia le falta {count} archivo:",
  "officeMove.in.incomplete.other": "A la copia le faltan {count} archivos:",
  "officeMove.in.changed.one":
    "{count} archivo cambió mientras se copiaba, así que su copia puede estar dañada:",
  "officeMove.in.changed.other":
    "{count} archivos cambiaron mientras se copiaban, así que sus copias pueden estar dañadas:",
  "officeMove.in.more": "y {count} más",
  "officeMove.in.outside.heading":
    "Carpetas fuera de la carpeta personal de la oficina, copiadas a la misma ruta aquí:",
  "officeMove.in.outside.sizeUnknown": "tamaño desconocido",
  "officeMove.in.outside.reason.inHome":
    "Quedaría dentro de la carpeta personal de esta oficina.",
  "officeMove.in.outside.reason.link": "{at} es un enlace.",
  "officeMove.in.outside.reason.notDir": "{at} no es una carpeta.",
  "officeMove.in.outside.reason.owner": "Otro usuario es dueño de {at}.",
  "officeMove.in.outside.reason.unsafeParent":
    "Otros usuarios pueden escribir en {at}.",
  "officeMove.in.outside.reason.notEmpty":
    "{at} no está vacía. Mueve sus archivos a otro sitio.",
  "officeMove.in.outside.reason.noWrite":
    "Esta oficina no puede escribir en {at}.",
  "officeMove.in.outside.command": "Ejecuta como root en esta máquina:",
  "officeMove.in.outside.lockWaits":
    "El bloqueo espera hasta que cada carpeta se pueda copiar aquí.",
  "officeMove.in.outside.fixFirst":
    "Arregla estas carpetas y vuelve a intentarlo:",
  "officeMove.in.members.heading":
    "Miembros con usuario del sistema propio. Sus archivos también se trasladan, y tras el traslado sus agentes esperan hasta que ejecutes un comando como root para cada uno aquí:",
  "officeMove.in.members.lockWaits":
    "El bloqueo espera hasta que cada miembro se pueda trasladar.",
  "officeMove.in.members.fixFirst":
    "Corrige lo que bloquea a estos miembros y vuelve a intentarlo:",
  "officeMove.in.members.old.broken":
    "En la oficina antigua, el registro de su usuario del sistema está dañado.",
  "officeMove.in.members.old.unfinished":
    "En la oficina antigua, la activación no terminó. Vuelve a ejecutar allí el comando de activación.",
  "officeMove.in.members.old.busy":
    "En la oficina antigua, sus archivos se están trasladando. Vuelve a comprobar cuando termine.",
  "officeMove.in.members.old.movedIn":
    "Llegaron a la oficina antigua con un traslado anterior, y el comando de activación aún no se ha ejecutado allí.",
  "officeMove.in.members.old.adopted":
    "En la oficina antigua, se ejecutan como un usuario del sistema existente, que no se puede trasladar. Desactiva allí primero su usuario del sistema.",
  "officeMove.in.members.old.sharedUser":
    "En la oficina antigua, comparten un usuario del sistema con otros miembros, que no se puede trasladar. Desactiva allí primero su usuario del sistema para todos menos uno.",
  "officeMove.in.members.old.badHome":
    "En la oficina antigua, su carpeta personal no se puede trasladar.",
  "officeMove.in.members.old.runnerDown":
    "En la oficina antigua, su usuario del sistema no responde.",
  "officeMove.in.members.old.wrongRunner":
    "En la oficina antigua, otro usuario del sistema responde por ellos.",
  "officeMove.in.members.old.oldRuntime":
    "En la oficina antigua, su usuario del sistema aún ejecuta la versión anterior de Isomux. Vuelve a comprobar en un minuto.",
  "officeMove.in.members.old.unknown":
    "La oficina antigua aún no puede trasladar sus archivos.",
  "officeMove.in.members.here.unchecked":
    "Esta oficina aún no los ha comprobado. Vuelve a comprobar.",
  "officeMove.in.members.here.unsupported":
    "Esta máquina no puede crear usuarios del sistema para miembros.",
  "officeMove.in.members.here.otherHome":
    "Su carpeta personal debe mantener su ruta, y en esta máquina sería {home}, no {oldHome}.",
  "officeMove.in.members.here.nameTaken":
    "Ya existe en esta máquina un usuario del sistema llamado {osUser}.",
  "officeMove.in.members.here.homeExists":
    "{home} ya existe en esta máquina. Muévelo a otro sitio.",
  "officeMove.in.members.here.unknown":
    "Sus archivos no pueden llegar a esta máquina.",
  "officeMove.in.outside.left":
    "Carpetas fuera de la carpeta personal que se quedan en la máquina antigua:",
  "officeMove.in.outside.leftReason.temp": "temporal",
  "officeMove.in.outside.leftReason.link": "un enlace",
  "officeMove.in.outside.leftReason.office": "una carpeta de Isomux",
  "officeMove.in.outside.leftReason.owner": "de otro usuario",
  "officeMove.report.outsideMoved":
    "Carpetas fuera de la carpeta personal que se movieron:",
  "officeMove.report.outsideLeft":
    "Carpetas fuera de la carpeta personal que se quedaron en la máquina antigua:",
  "officeMove.report.members":
    "Miembros cuyos archivos se trasladaron. Sus agentes esperan hasta que ejecutes su comando:",
  "officeMove.report.memberSettings":
    "Consulta Ajustes → Miembros → el miembro → Usuario del sistema.",
  "officeMove.report.membersSettings":
    "Ajustes → Miembros → el miembro → Usuario del sistema muestra el mismo comando.",
  "officeMove.in.acceptMissing": "Terminar de todos modos",
  "officeMove.in.finishWarning":
    "Terminar sustituye esta oficina por la copia y la reinicia. Luego la oficina antigua muestra que se trasladó.",
  "officeMove.in.finish": "Terminar el traslado",
  "officeMove.in.failed": "El traslado se detuvo.",
  "officeMove.in.tryAgain": "Reintentar",
  "officeMove.in.restarting":
    "La oficina se reinicia con la copia. Esta página vuelve en un minuto.",
  "officeMove.in.lost": "La oficina no ha vuelto.",
  "officeMove.in.reload": "Recargar",
  "officeMove.in.cancel": "Cancelar el traslado",
  "officeMove.in.lockedNote":
    "La oficina antigua sigue bloqueada. Para volver a iniciarla allí, introduce el código de traslado en su página.",
  "officeMove.in.maybeLockedNote":
    "Puede que la oficina antigua esté bloqueada. Si muestra una página de traslado, introduce allí el código de traslado para volver a iniciarla.",
  "officeMove.report.heading": "Esta oficina se trasladó aquí",
  "officeMove.report.from": "Trasladada desde {origin} el {time} por {name}.",
  "officeMove.report.missing.one": "{count} archivo no se trasladó:",
  "officeMove.report.missing.other": "{count} archivos no se trasladaron:",
  "officeMove.report.changed.one":
    "{count} archivo cambió mientras se copiaba. Compáralo con el de la máquina antigua:",
  "officeMove.report.changed.other":
    "{count} archivos cambiaron mientras se copiaban. Compáralos con los de la máquina antigua:",
  "officeMove.report.excluded": "Se quedó atrás, para volver a configurar:",
  "officeMove.report.excludedItem.one": "{unit} ({count} archivo)",
  "officeMove.report.excludedItem.other": "{unit} ({count} archivos)",
  "officeMove.report.secrets.one":
    "{count} secreto para volver a configurar, en Integraciones → Secretos.",
  "officeMove.report.secrets.other":
    "{count} secretos para volver a configurar, en Integraciones → Secretos.",
  "officeMove.report.leftBehind.signIn":
    "Los miembros vuelven a iniciar sesión: crea un enlace de inicio de sesión para cada uno en Ajustes → Oficina → Inicio de sesión.",
  "officeMove.report.leftBehind.invites":
    "Las invitaciones y los enlaces de inicio de sesión creados en la oficina antigua no funcionan aquí: crea otros nuevos.",
  "officeMove.report.leftBehind.extension":
    "Vuelve a vincular Chrome en Integraciones → Uso del navegador.",
  "officeMove.report.leftBehind.computer":
    "Vuelve a vincular cada ordenador en Integraciones → Uso del ordenador. Donde el acompañante aún se ejecute, selecciona primero Unpair this computer en su menú.",
  "officeMove.report.leftBehind.push":
    "Vuelve a activar las Notificaciones en cada dispositivo, en Ajustes → Tú → Notificaciones.",
  "officeMove.report.leftBehind.mail":
    "Esta oficina aún no puede enviar correo: configúralo en Ajustes → Oficina → Correo.",
  "officeMove.report.leftBehind.sshKeys":
    "Las claves SSH que inician sesión en la máquina antigua se quedaron allí. Esta máquina conserva las suyas.",
  "officeMove.report.renamed":
    "Tu cuenta ahora se llama {name}: la oficina antigua tenía un miembro con tu nombre.",
  "officeMove.report.unitSetAside":
    "El servicio propio de la oficina antigua, {name}, se apartó.",
  "officeMove.report.unitsRestored": "Servicios restaurados: {names}.",
  "officeMove.report.unitFailed": "{name} no se inició: {reason}",
  "officeMove.report.unitsPending":
    "Los servicios se restauran en el próximo inicio.",
  "officeMove.report.aside":
    "La oficina que había aquí antes está apartada en {path} ({size}).",
  "officeMove.report.asideDeleteWarning":
    "Eliminar borra para siempre los archivos de la lista de arriba.",
  "officeMove.report.asideDelete": "Eliminar la oficina apartada",
  "officeMove.copy.heading": "Copiar esta oficina a otra máquina",
  "officeMove.copy.stays":
    "Esta oficina sigue abierta. La copia recibe sus agentes con sus chats, sus miembros, apps, programaciones y tareas.",
  "officeMove.copy.steps":
    "Obtén aquí un código de copia y pégalo en Ajustes → Mantenimiento → Trasladar la oficina en la nueva máquina.",
  "officeMove.copy.what":
    "No se copian los secretos, los inicios de sesión, los bots ni las carpetas de proyecto de los agentes. Las programaciones, las apps y los webhooks empiezan desactivados.",
  "officeMove.copy.mint": "Obtener un código de copia",
  "officeMove.copy.codeLabel": "Código para la copia",
  "officeMove.copy.codeHint":
    "Solo se muestra una vez. Úsalo en la nueva máquina antes de las {time}. Cualquiera que lo tenga puede copiar los chats y los archivos de esta oficina.",
  "officeMove.copy.copyTitle": "Copiar el código",
  "officeMove.copy.waiting":
    "Un código de copia espera a la nueva máquina hasta las {time}.",
  "officeMove.copy.paired": "Emparejada con la nueva máquina.",
  "officeMove.copy.served":
    "La nueva máquina empezó a copiar esta oficina a las {time}. Cancelar aquí no borra lo que ya copió: cancela también en la nueva máquina.",
  "officeMove.copy.cancel": "Cancelar la copia",
  "officeMove.copy.in.manifest":
    "La oficina antigua está haciendo una copia de seguridad de la que copiar…",
  "officeMove.copy.in.finishWarning":
    "Esto sustituye la oficina de aquí por la copia y la reinicia. La oficina antigua sigue abierta.",
  "officeMove.copy.in.finish": "Sustituir esta oficina",
  "officeMove.copy.in.failed": "La copia se detuvo.",
  "officeMove.copy.report.heading": "Esta oficina es una copia",
  "officeMove.copy.report.from": "Copiada desde {origin} el {time} por {name}.",
  "officeMove.copy.report.missing.one": "{count} archivo no se copió:",
  "officeMove.copy.report.missing.other": "{count} archivos no se copiaron:",
  "officeMove.copy.report.off":
    "Las programaciones, las apps y los webhooks de la oficina antigua están desactivados aquí.",
  "officeMove.copy.report.openCode":
    "La oficina antigua no pudo hacer una copia de seguridad de estas bases de datos de OpenCode, así que aquí sus chats faltan o son más antiguos:",
  "officeMove.copy.report.setAside":
    "Estos archivos de la oficina antigua están dañados, así que la copia empieza sin ellos:",
  "copySetup.title": "Terminar la copia",
  "copySetup.intro":
    "Esta oficina es una copia de otra. Vuelve a configurar lo que no se copió, u omite lo que no necesites.",
  "copySetup.memory":
    "Todos los chats están aquí, pero Claude no recuerda los que usaron el inicio de sesión de Claude de la oficina.",
  "copySetup.empty": "No queda nada por configurar.",
  "copySetup.office": "Oficina",
  "copySetup.done": "Hecho",
  "copySetup.skip": "Omitir",
  "copySetup.turnOn": "Activar",
  "copySetup.open": "Abrir {page}",
  "copySetup.routes": "En la oficina antigua: {routes}",
  "copySetup.hint.mcp":
    "Introduce su dirección completa. Solo se copió la primera parte, porque el resto puede contener una clave.",
  "copySetup.hint.mcpSecret": "Introduce primero el secreto {secret}.",
  "copySetup.hint.provider": "Vuelve a iniciar sesión.",
  "copySetup.hint.mail":
    "Vuelve a introducir la cuenta para que la oficina pueda enviar correo.",
  "copySetup.hint.company":
    "Vuelve a introducir el secreto de cliente y actívalo.",
  "copySetup.hint.bot":
    "Conecta un bot nuevo. El antiguo sigue respondiendo en la oficina antigua.",
  "copySetup.hint.whatsapp":
    "Vuelve a vincular el teléfono. Sus mensajes llegarán entonces a las dos oficinas.",
  "copySetup.hint.gmail":
    "Vuelve a conectarlo con una clave para la dirección de esta oficina. Las dos oficinas leerán entonces el buzón.",
  "copySetup.hint.pager":
    "Vuelve a introducirlo para recibir tus avisos en Discord.",
  "copySetup.hint.apiToken": "Crea otros nuevos para: {names}",
  "copySetup.hint.pair": "Vuelve a emparejar: {names}",
  "copySetup.hint.stillRuns":
    "También sigue funcionando en la oficina antigua.",
  "copySetup.hint.appWasPublic":
    "También sigue funcionando en la oficina antigua. Aquí es privada hasta que un propietario de la oficina la vuelva a hacer pública.",
  "copySetup.hint.webhook":
    "Aquí tiene una dirección nueva y un secreto nuevo. Actívalo para verlos.",
  "copySetup.hint.folder":
    "Esta carpeta no está en esta máquina. Cópiala aquí, o da otra carpeta a estos agentes: {names}",
  "copySetup.hint.osUser":
    "Sus agentes no pueden iniciarse hasta que su usuario del sistema esté configurado aquí. Después vuelven a iniciar sesión en sus proveedores de modelos.",
  "copySetup.hookAddress":
    "Pega esta dirección y el secreto de abajo en el servicio que llama al webhook:",
  "copySetup.hookSecret":
    "Puedes volver a verlo en Automatizaciones → Webhooks.",
  "copySetup.members": "Otros miembros",
  "copySetup.left.one": "{count} cosa por configurar",
  "copySetup.left.other": "{count} cosas por configurar",
  "copySetup.cut":
    "La oficina antigua tenía demasiados nombres para esta lista, así que faltan algunos.",
  "copySetup.kind.secret": "Secreto",
  "copySetup.kind.variable": "Variable",
  "copySetup.kind.mcpServer": "Servidor MCP",
  "copySetup.kind.provider": "Proveedor de modelos",
  "copySetup.kind.mail": "Cuenta de correo",
  "copySetup.kind.companySignIn": "Inicio de sesión de empresa",
  "copySetup.kind.discordBot": "Bot de Discord",
  "copySetup.kind.telegramBot": "Bot de Telegram",
  "copySetup.kind.whatsapp": "WhatsApp",
  "copySetup.kind.gmail": "Gmail",
  "copySetup.kind.pagerWebhook": "Webhook de Discord para avisos",
  "copySetup.kind.webhook": "Webhook",
  "copySetup.kind.apiToken": "Tokens de API",
  "copySetup.kind.browser": "Navegadores",
  "copySetup.kind.computer": "Ordenadores",
  "copySetup.kind.schedule": "Programación",
  "copySetup.kind.app": "App",
  "copySetup.kind.folder": "Carpeta",
  "copySetup.kind.osUser": "Usuario del sistema",
  "moveSwap.title": "traslado detenido",
  "moveSwap.heading": "El traslado a esta oficina se detuvo a medias",
  "moveSwap.body":
    "La oficina se inicia cuando termina el traslado. Corrige el error de abajo y vuelve a intentarlo.",
  "moveSwap.errorLabel": "Error",
  "moveSwap.retry": "Volver a intentarlo",
  "moveSwap.wait": "Espera 30 segundos y vuelve a intentarlo.",
  "moveSwap.restarting":
    "El traslado continúa. Recarga esta página en un minuto.",
  "moving.title": "oficina en traslado",
  "moving.heading": "Esta oficina se está trasladando a otra máquina",
  "moving.body": "Se abre en la máquina nueva cuando termina la copia.",
  "moving.cancelHint":
    "Para detener el traslado y mantener la oficina aquí, introduce el código de traslado.",
  "moving.codeLabel": "Código de traslado",
  "moving.cancel": "Cancelar el traslado",
  "moving.wrongCode": "Ese no es el código de este traslado.",
  "moving.cancelledHeading": "El traslado está cancelado",
  "moving.cancelledBody":
    "La oficina vuelve a arrancar aquí. Recarga esta página en un minuto.",
  "moving.servedWarning":
    "Puede que la nueva máquina ya tenga una copia completa de la oficina.",
  "moving.unreadableBody":
    "Aquí no se puede cancelar el traslado. Pide a quien gestiona esta máquina que lo termine.",
  "moving.movedTitle": "oficina trasladada",
  "moving.movedHeading": "Esta oficina se ha trasladado a otra máquina",
  "moving.movedBody": "Ahora funciona en {origin}.",
  "moving.movedCancelHint":
    "Para volver a arrancar la oficina aquí, introduce el código del traslado.",
  "moving.movedWarning":
    "La oficina funcionará entonces en las dos máquinas, con sus agentes, inicios de sesión, programaciones, webhooks, bots de Discord y vínculos de WhatsApp.",
  "moving.confirmMovedLabel":
    "Sé que la oficina funcionará en las dos máquinas",
  "moving.confirmMovedRequired":
    "Marca la casilla para volver a arrancar la oficina aquí.",
  "moving.startHereAgain": "Volver a arrancar la oficina aquí",
  "moving.restartedHeading": "La oficina vuelve a arrancar aquí",
  "moving.restartedBody": "Recarga esta página en un minuto.",
  "locked.title": "oficina bloqueada",
  "locked.heading": "Esta oficina está bloqueada",
  "locked.body":
    "Su propietario la bloqueó. Nadie puede iniciar sesión ni usarla hasta que se desbloquee.",
  "officeDown.title": "La oficina no responde",
  "officeDown.maybeRestarting": "Puede que se esté reiniciando.",
  "officeDown.opens": "La oficina se abrirá aquí cuando esté lista.",
  "officeDown.hosted":
    "Si tarda más de 5 minutos, un propietario puede abrir la página de la oficina en {host} y seleccionar <strong>Reiniciar mi servidor</strong>.",
  "officeDown.selfHosted":
    "Si tarda más de 5 minutos, un propietario puede reiniciar el servidor en el que funciona la oficina.",
  "officeDown.app.title": "Esta página no está disponible en este momento",
  "officeDown.app.opens": "Se abrirá aquí cuando esté lista.",
  "common.untitledConversation": "Conversación sin título",
  "schedules.human.daily": "Cada día a las {time}",
  "schedules.human.weekly": "Cada semana, {weekday} a las {time}",
  "schedules.human.everyMinutes": "Cada {minutes}m",
  "schedules.human.everyHours": "Cada {hours}h",
  "schedules.human.everyHoursMinutes": "Cada {hours}h{minutes}m",
  "schedules.human.none": "Bajo demanda",
  "schedules.human.monthly": "Cada mes, el día {day} a las {time}",
  "schedules.nextRunIn": "en {duration}",

  "commands.clear.description": "Borrar el historial de la conversación",
  "commands.handoff.description": "Continuar la tarea en una sesión nueva",
  "commands.context.description": "Ver el uso de la ventana de contexto",
  "commands.help.description": "Listar todos los comandos disponibles",
  "commands.resume.description": "Retomar una sesión anterior",
  "commands.login.description": "Ver cómo autenticar (de nuevo) este agente",
  "commands.logout.description": "Gestionar el inicio de sesión o cerrarla",
  "commands.isomuxAllHands.description":
    "Resumen de todos los agentes y sus conversaciones",
  "commands.isomuxSystemPrompt.description":
    "Ver el prompt de sistema completo que recibe este agente",
  "commands.isomuxCronjobSystemPrompt.description":
    "Ver el prompt de sistema que recibe una programación (pasa el nombre o el id)",
  "commands.isomuxDiff.description":
    "Ver los cambios sin confirmar en el cwd del agente (o pasa un directorio)",
  "commands.isomuxEdit.description":
    "Abrir un archivo en el panel lateral del editor (relativo al cwd, absoluto o ~/...)",
  "commands.isomuxUsage.description":
    "Gasto de tokens por agente, por sala y por programación",
  "commands.isomuxStorage.description":
    "Espacio en disco que usa la oficina, desglosado por categoría",
  "commands.compact.description": "Comprimir el contexto",
  "commands.compact.message":
    "`/compact` todavía no está disponible en Isomux. El SDK compacta el contexto automáticamente.",
  "commands.branch.description":
    "Ramificar la conversación en una sesión nueva",
  "commands.export.description": "Exportar la conversación a un archivo",
  "commands.plan.description": "Activar o desactivar el modo de planificación",
  "commands.rename.description": "Renombrar la sesión actual",
  "commands.reset.description": "Reiniciar la conversación",
  "commands.new.description": "Empezar una conversación nueva",
  "commands.model.description": "Cambiar de modelo",
  "commands.fast.description": "Activar o desactivar el modo rápido",
  "commands.effort.description": "Fijar el nivel de esfuerzo de razonamiento",
  "commands.advisor.description": "Activar o desactivar el modo asesor",
  "commands.cost.description": "Uso de tokens y coste estimado",
  "commands.cost.message":
    "`/cost` es un comando de Claude Code para quien usa la API. Isomux factura por suscripción.",
  "commands.usage.description":
    "Dónde consultar el uso de la suscripción y de la oficina",
  "commands.stats.description": "Patrones de uso a lo largo del tiempo",
  "commands.extraUsage.description": "Opciones de uso adicional",
  "commands.rateLimitOptions.description":
    "Configuración del límite de peticiones",
  "commands.rewind.description":
    "Deshacer los cambios y revertir la conversación",
  "commands.copy.description": "Copiar la última respuesta al portapapeles",
  "commands.files.description": "Listar los archivos que hay en el contexto",
  "commands.addDir.description": "Añadir más directorios de trabajo",
  "commands.btw.description": "Preguntar sin ensuciar el contexto principal",
  "commands.config.description": "Abrir la interfaz de ajustes",
  "commands.hooks.description": "Gestionar los hooks del ciclo de vida",
  "commands.permissions.description":
    "Gestionar los permisos de las herramientas",
  "commands.keybindings.description": "Editar los atajos de teclado",
  "commands.memory.description": "Ver o editar la memoria persistente",
  "commands.mcp.description": "Gestionar las conexiones a servidores MCP",
  "commands.ide.description": "Gestionar las integraciones con el IDE",
  "commands.agents.description": "Gestionar los subagentes personalizados",
  "commands.skills.description": "Listar todas las habilidades disponibles",
  "commands.sandbox.description": "Gestionar los ajustes del sandbox",
  "commands.privacySettings.description": "Gestionar los ajustes de privacidad",
  "commands.theme.description": "Cambiar el tema de color",
  "commands.vim.description": "Activar o desactivar los atajos de vim",
  "commands.terminalSetup.description":
    "Configurar la integración con el terminal",
  "commands.reloadPlugins.description":
    "Recargar los plugins y la configuración",
  "commands.reloadPlugins.reloaded": "Plugins recargados.",
  "commands.reloadPlugins.reloadedToolsChanged":
    "Plugins recargados. Las herramientas del agente cambiaron, así que su próximo turno cuesta más.",
  "commands.reloadPlugins.errors": "Errores de plugins: {count}",
  "commands.reloadPlugins.busy":
    "Los plugins no se pueden recargar durante un turno. Envía `/reload-plugins` de nuevo cuando termine.",
  "commands.reloadPlugins.nextMessage":
    "Lista de habilidades y comandos actualizada. Los plugins se vuelven a cargar con el próximo mensaje.",
  "commands.reloadPlugins.menuRefreshed":
    "Lista de habilidades y comandos actualizada.",
  "commands.reloadPlugins.done":
    "Los plugins y la configuración se recargan en el próximo turno.",
  "commands.reloadPlugins.pending":
    "Los plugins y la configuración se recargan cuando no haya ningún turno de OpenCode en curso.",
  "commands.reloadPlugins.failed":
    "Los plugins y la configuración no se recargaron: {error}",
  "commands.tasks.description":
    "Listar o gestionar las tareas en segundo plano",
  "commands.doctor.description": "Comprobar el estado de la instalación",
  "commands.feedback.description": "Informar de errores a Anthropic",
  "commands.releaseNotes.description": "Ver las notas de la versión",
  "commands.heapdump.description": "Volcar el heap para depurar",
  "commands.status.description": "Ver el estado del sistema",
  "commands.tag.description": "Etiquetar la conversación actual",
  "commands.init.description": "Inicializar Claude Code en un proyecto",
  "commands.installGithubApp.description":
    "Configurar la app de revisión de PR de Claude en GitHub",
  "commands.prComments.description": "Ver los comentarios del PR",
  "commands.desktop.description": "Abrir la app de escritorio",
  "commands.mobile.description": "Abrir la app móvil",
  "commands.chrome.description": "Abrir la extensión de Chrome",
  "commands.session.description": "Gestionar las sesiones",
  "commands.teleport.description": "Transferir la sesión a otro dispositivo",
  "commands.remoteEnv.description": "Configurar el entorno remoto",
  "commands.exit.description": "Salir de Claude Code",
  "commands.exit.message":
    "Usa la interfaz de Isomux para gestionar los agentes. `/exit` solo funciona en la CLI de Claude Code.",
  "commands.stickers.description": "Pegatinas divertidas",
  "commands.upgrade.description": "Actualizar Claude Code",
  "commands.plugin.description": "Gestionar los plugins",
  "commands.plugin.message":
    "Gestionar plugins requiere la CLI de Claude Code directamente.\n\nPara gestionar los plugins:\n1. Abre el terminal integrado (haz clic en el icono de terminal del escritorio del agente)\n2. Ejecuta `claude`\n3. Escribe `/plugin` para explorar, instalar, activar o desactivar plugins\n\nComandos útiles:\n- `/plugin` - gestor interactivo de plugins (explorar, instalar, activar/desactivar)\n- `{addCommand}` - instalar un plugin por su nombre\n- `/plugin marketplace add owner/repo` - añadir un marketplace de la comunidad\n\nDespués de instalar un plugin, envía `/reload-plugins` al agente.",
  "commands.batch.description": "Descomponer en agentes paralelos con worktree",
  "commands.claudeApi.description":
    "Cargar la referencia de la API o el SDK del lenguaje detectado",
  "commands.claudeInChrome.description":
    "Automatizar interacciones con el navegador Chrome",
  "commands.debug.description":
    "Diagnosticar problemas de sesión o de herramientas desde el log de depuración",
  "commands.keybindingsHelp.description": "Personalizar los atajos de teclado",
  "commands.loop.description": "Ejecutar un prompt de forma periódica",
  "commands.loop.message":
    "no está disponible de forma nativa; mira si la página de Automatizaciones o los mensajes programados te sirven",
  "commands.loremIpsum.description": "Generar texto de relleno",
  "commands.codeReview.description":
    "Revisa en busca de errores los cambios actuales, un PR, una rama o una ruta (nivel de esfuerzo, --fix, --comment, --max-findings)",
  "commands.review.description":
    "Revisión de código en busca de errores, lógica y casos límite",
  "commands.schedule.description": "Crear agentes remotos programados con cron",
  "commands.securityReview.description":
    "Revisión de código centrada en la seguridad",
  "commands.simplify.description":
    "Limpieza de código y análisis de reutilización",
  "commands.skillify.description":
    "Capturar procesos como habilidades reutilizables",
  "commands.stuck.description": "Diagnosticar sesiones bloqueadas o lentas",
  "commands.ultrareview.description": "Revisión de PR ultraexhaustiva",
  "commands.updateConfig.description": "Configurar settings.json",
  "commands.unsupported.hardcoded":
    "`/{name}` ({description}) es un comando de Claude Code, pero no está disponible en Isomux.",
  "commands.unsupported.bundledSkill":
    "`/{name}` ({description}) es una habilidad incluida en Claude Code, pero no está disponible en Isomux. Puedes sustituirla creando tu propio archivo de habilidad.",
  "commands.native.attachments":
    "`/{name}` no admite archivos adjuntos. Envía los archivos en otro mensaje.",
  "commands.unsupported.engine":
    "`/{name}` solo funciona en agentes de {engines}.",
  "commands.unsupported.notAvailable":
    "`/{name}` no está disponible en Isomux.",
  "commands.unsupported.unknownCommand":
    "Comando desconocido `/{name}`. Escribe `/help` para ver los comandos disponibles.",
  "commands.clear.failed": "No se pudo borrar la conversación: {error}",
  "commands.handoff.waiting": "Se traspasa cuando termine este turno.",
  "commands.handoff.underWay": "Ya hay un traspaso en curso.",
  "commands.handoff.empty":
    "No hay nada que traspasar: esta conversación está vacía.",
  "commands.context.header": "**{model}** - {used} / {max} tokens ({percent}%)",
  "commands.context.noSession": "No hay ninguna sesión activa.",
  "commands.context.unavailable":
    "El uso de contexto no está disponible en esta sesión.",
  "commands.context.staleUnavailable":
    "No hay medición en vivo. Se muestra la última lectura registrada, tomada {age}.",
  "commands.context.staleFailed":
    "La medición en vivo ha fallado. Se muestra la última lectura registrada, tomada {age}.",
  "commands.context.ageUnderMinute": "hace menos de un minuto",
  "commands.context.ageMinutes": "hace {minutes}m",
  "commands.context.ageHoursMinutes": "hace {hours}h {minutes}m",
  "commands.context.category": "{name}: {tokens} tokens ({percent}%)",
  "commands.context.memoryFiles": "**Archivos de memoria:**",
  "commands.context.memoryFile": "{path} ({tokens} tokens)",
  "commands.context.systemPrompt": "**Prompt de sistema:**",
  "commands.context.systemPromptSection": "{name}: {tokens} tokens",
  "commands.context.autoCompact":
    "Compactación automática al {percent}% ({tokens} tokens)",
  "commands.context.failed": "No se pudo obtener el uso de contexto: {error}",
  "commands.help.docs": "**Documentación:** {url}",
  "commands.help.skills": "**Habilidades:** [página de Habilidades]({url})",
  "commands.help.header": "**Ayuda**",
  "commands.help.commands": "## Comandos que puedes escribir",
  "commands.help.receptionist":
    "Si tienes preguntas sobre funciones de Isomux, como vincular otros dispositivos, invitar a otras personas a tu oficina, cómo se comunican los agentes entre sí o cómo conectar tus proveedores de LLM, pregunta al agente Recepcionista.",
  "commands.help.aliasGroup": "{primary} (o {others})",
  "commands.resume.none": "No hay sesiones anteriores.",
  "commands.resume.header": "Retoma una conversación anterior:",
  "commands.resume.noOthers": "No hay otras sesiones que retomar.",
  "commands.resume.branched": "(ramificada)",
  "commands.plan.on":
    "El modo de planificación está activado. Envía /plan de nuevo para desactivarlo.",
  "commands.plan.off": "El modo de planificación está desactivado.",
  "commands.plan.unavailable":
    "El modo de planificación no está disponible para los agentes de {engine}.",
  "commands.rename.done": "Tema cambiado a: {topic}",
  "commands.rename.generating": "Generando un tema.",
  "commands.rename.noContext": "Todavía no hay mensajes. Uso: {usage}",
  "commands.model.openCodeUnsupported":
    "Abre los ajustes del agente para elegir un modelo de OpenCode conectado.",
  "commands.model.header": "Cambiar de modelo (actual: **{current}**):",
  "commands.effort.openCodeSettings":
    "Las opciones de esfuerzo de OpenCode están disponibles en los ajustes del agente para los modelos que las ofrecen.",
  "commands.effort.unsupported": "{model} no admite niveles de esfuerzo.",
  "commands.effort.header":
    "Cambiar el esfuerzo de razonamiento (actual: **{current}**):",
  "commands.isomuxAllHands.room": "**=== {room} ===**",
  "commands.isomuxAllHands.me": "**(yo)**",
  "commands.isomuxAllHands.desk": "escritorio {number}",
  "commands.isomuxAllHands.topic": "Tema: {topic}",
  "commands.isomuxAllHands.backRoom": "{count} en la trastienda",
  "commands.isomuxAllHands.hidden":
    "No se muestran las salas que tú o un miembro de esta sala no podéis abrir.",
  "commands.isomuxAllHands.footer":
    "Pregunta a tu agente si quieres saber más sobre cualquier agente o conversación.",
  "commands.isomuxSystemPrompt.header":
    "**Prompt de sistema completo** *(refleja los ajustes actuales; se aplica cuando el agente se reinicia o empieza una nueva conversación)*",
  "commands.isomuxCronjobSystemPrompt.noSchedules":
    "No hay ninguna programación configurada.",
  "commands.isomuxCronjobSystemPrompt.pick": "Elige una programación:",
  "commands.isomuxCronjobSystemPrompt.ambiguous":
    'Hay varias programaciones que se llaman "{query}". Vuelve a ejecutarlo con el id:',
  "commands.isomuxCronjobSystemPrompt.noMatch":
    "Ninguna programación coincide con `{query}`. Prueba `/isomux-cronjob-system-prompt` sin argumentos para listarlas.",
  "commands.isomuxCronjobSystemPrompt.header":
    '**Prompt de sistema y primer mensaje de usuario de la programación "{name}"** *(refleja los ajustes actuales; se aplica en la próxima ejecución)*',
  "commands.isomuxCronjobSystemPrompt.firstUserMessage":
    "Primer mensaje de usuario:",
  "commands.isomuxEdit.usage":
    "Uso: {usage}. La ruta puede ser relativa (se resuelve desde {cwd}), absoluta o `~/...`.",
  "commands.isomuxEdit.emptyPath": "Ruta vacía.",
  "systemEntries.pathRefusal.notFound": "`{path}` no existe.",
  "systemEntries.pathRefusal.notFile": "`{path}` no es un archivo.",
  "systemEntries.pathRefusal.binary":
    "`{path}` es un archivo binario: el panel del editor solo admite texto.",
  "systemEntries.pathRefusal.tooLarge":
    "`{path}` ocupa {size}, demasiado para el panel del editor (el límite es 1 MB).",
  "systemEntries.pathRefusal.credential":
    "`{path}` contiene credenciales, así que no se abre en el panel del editor.",
  "commands.isomuxDiff.notDirectory": "`{path}` no es un directorio.",
  "systemEntries.diffNotRepo": "`{path}` no es un repositorio de git.",
  "commands.usage.meter":
    "Consulta el medidor de uso en la cabecera del chat para ver los límites de la suscripción y cuándo se restablecen.",
  "commands.usage.unavailable":
    "Este agente no informa del uso de la suscripción.",
  "commands.usage.office":
    "Para el gasto de tokens de la oficina (por agente, por sala y por programación), mira `/isomux-usage`.",
  "commands.isomuxStorage.forbidden":
    "El uso de disco solo está disponible para miembros de la oficina que hayan iniciado sesión.",
  "commands.skill.queueFailed": "No se pudo encolar {command}: {error}",
  "commands.skill.error": "Error de la habilidad: {error}",
  "choices.resume.title": "Retomar una conversación",
  "choices.resume.instruction":
    "Responde con un número para retomarla, o cualquier otra cosa para cancelar.",
  "choices.resume.branched": "Ramificada",
  "choices.model.title": "Cambiar de modelo",
  "choices.model.instruction":
    "Responde con un número para cambiar, o cualquier otra cosa para cancelar.",
  "choices.effort.title": "Cambiar el esfuerzo de razonamiento",
  "choices.cronjob.title": "Elegir una programación",
  "choices.cronjob.instruction":
    "Responde con un número para ver su prompt o con cualquier otra cosa para cancelar.",
  "choices.permission.title": "Quiere usar {tool}",
  "choices.permission.instruction":
    "Elige una opción, o escribe cualquier otro mensaje para denegar con ese motivo.",
  "choices.permission.reply": "Responde:",
  "choices.permission.allowOnce": "Permitir solo esta vez",
  "choices.permission.deny": "Denegar",
  "choices.permission.allowPrefix":
    "Permitir y no volver a preguntar en esta sesión por ningún comando que empiece por `{prefix}`",
  "choices.permission.prefixHint":
    "Responde `{replySpec}` para elegir cuánto permites, por ejemplo `{index} {example}`.",
  "choices.permission.denyByMessage":
    "O escribe cualquier otro mensaje para denegar con ese motivo.",
  "systemEntries.callEnding": "Finalizando la llamada.",
  "systemEntries.handedOff": "Traspasado a una sesión nueva.",
  "systemEntries.handoff.failed":
    "El traspaso no se completó. Esta conversación continúa.",
  "systemEntries.handoff.canceled": "Traspaso cancelado.",
  "systemEntries.handoff.backgroundEnded":
    "El traspaso terminó tu trabajo en segundo plano: {tasks}.",
  "systemEntries.settingHandoff.writing":
    "Escribiendo un resumen de traspaso a partir de la conversación anterior.",
  "systemEntries.settingHandoff.failed":
    "No se escribió ningún resumen de traspaso. Envía un mensaje y el agente lee su conversación anterior.",
  "systemEntries.settingHandoff.failedSignedOut":
    "No se escribió ningún resumen de traspaso: {engine} no tiene la sesión iniciada. Inicia sesión y luego envía un mensaje.",
  "systemEntries.settingHandoff.failedLimit":
    "No se escribió ningún resumen de traspaso: se alcanzó un límite de uso. Cuando el límite se restablezca, envía un mensaje y el agente lee su conversación anterior.",
  "systemEntries.settingHandoff.failedStopped":
    "Se detuvo el resumen de traspaso. Envía un mensaje y el agente lee su conversación anterior.",
  "systemEntries.managerChanged":
    "{actor} hizo responsable a {member}. Conversación nueva iniciada.",
  "systemEntries.hostMove.folder":
    "El agente no puede trabajar en {from} con su nuevo responsable, así que ahora trabaja en {to}.",
  "systemEntries.hostMove.appsStayed":
    "Estas aplicaciones se quedan con el responsable anterior, porque sus carpetas no se pueden usar con el nuevo responsable: {apps}.",
  "systemEntries.hostMove.schedulesOff":
    "Estas programaciones están desactivadas, porque sus carpetas no se pueden usar con el nuevo responsable: {schedules}. Su carpeta es ahora {folder}. Revísala y vuelve a activarlas.",
  "systemEntries.hostMove.failed":
    "El cambio de responsable falló, y no cambió nada: {reason}",
  "systemEntries.hostMove.moving":
    "El agente está cambiando de responsable o de usuario del sistema. Inténtalo de nuevo cuando termine.",
  "systemEntries.officeFolder.foreign":
    "Una parte de {from} pertenece al usuario del sistema de otro miembro, así que el agente ahora trabaja en {to}.",
  "systemEntries.officeFolder.unchecked":
    "Isomux no pudo comprobar a quién pertenece {from}, así que el agente ahora trabaja en {to}. Pide a un propietario de la oficina que revise los registros del servicio de Isomux.",
  "systemEntries.officeFolder.madeOff":
    "Una parte de la carpeta anterior de estas aplicaciones y programaciones pertenece al usuario del sistema de otro miembro: {names}. Están desactivadas, y ahora su carpeta es {to}. Revisa la carpeta y vuelve a activarlas.",
  "systemEntries.officeFolder.madeOffUnchecked":
    "Isomux no pudo comprobar a quién pertenece la carpeta anterior de estas aplicaciones y programaciones: {names}. Están desactivadas, y ahora su carpeta es {to}. Pide a un propietario de la oficina que revise los registros del servicio de Isomux. Revisa la carpeta y vuelve a activarlas.",
  "systemEntries.officeFolder.reasonForeign":
    "Una parte de ella pertenece al usuario del sistema de otro miembro.",
  "systemEntries.officeFolder.reasonUnchecked":
    "Isomux no pudo comprobar a quién pertenece. Pide a un propietario de la oficina que revise los registros del servicio de Isomux.",
  "systemEntries.hostMove.left.one":
    "{count} conversación no se movió con el agente: {reason}.",
  "systemEntries.hostMove.left.other":
    "{count} conversaciones no se movieron con el agente: {reason}.",
  "systemEntries.managerMove.released":
    "{app} pasó a {member} y ya no recibe estos secretos de {previous}: {names}.",
  "systemEntries.managerMove.reopened": "Se pidió a {member}: {names}.",
  "systemEntries.managerMove.giveApp":
    "{member} puede dar a {app} su propio {name} en la página Integraciones.",
  "systemEntries.managerMove.usesOwn":
    "El agente usa ahora el {name} de {member}.",
  "systemEntries.managerMove.notReopened":
    "La solicitud de {name} no se volvió a abrir.",
  "systemEntries.managerMove.botWithdrawn":
    "Se retiró la solicitud del bot de Discord de {previous}.",
  "systemEntries.managerMove.askReason":
    "{app} pasó a ti y ya no recibe el {name} de {previous}.",
  "systemEntries.managerMove.passOnReason":
    "{app} pasó a {member} con su agente y ya no recibe tu {name}.",
  "systemEntries.managerMove.passOn":
    "Se pidió a {previous} que pasara: {names}.",
  "systemEntries.managerMove.webhookSecrets":
    "Estos webhooks tienen ahora un secreto nuevo, y sus remitentes lo necesitan: {names}.",
  "systemEntries.webhookRefused.signature":
    "El webhook {name} rechazó varias entregas seguidas: les faltaba la firma o era incorrecta. Isomux avisó al agente.",
  "systemEntries.webhookRefused.noSecret":
    "El webhook {name} rechazó varias entregas seguidas: no tiene secreto. Isomux avisó al agente.",
  "systemEntries.autoHandoff.writingTokens":
    "El contexto está en {thousands}k tokens. Escribiendo un resumen de traspaso para una sesión nueva.",
  "systemEntries.autoHandoff.writingPercent":
    "El contexto está al {percent}%. Escribiendo un resumen de traspaso para una sesión nueva.",
  "systemEntries.autoHandoff.writingCompaction":
    "El contexto está al {percent}%, cerca de la compactación automática. Escribiendo un resumen de traspaso para una sesión nueva.",
  "systemEntries.autoHandoff.doneTokens":
    "Traspasado automáticamente a {thousands}k tokens.",
  "systemEntries.autoHandoff.donePercent":
    "Traspasado automáticamente con el contexto al {percent}%.",
  "systemEntries.autoHandoff.doneCompaction":
    "Traspasado automáticamente con el contexto al {percent}%, antes de la compactación automática.",
  "systemEntries.autoHandoff.retry":
    "El traspaso automático no se completó. Isomux lo intenta de nuevo tras la próxima respuesta del agente.",
  "systemEntries.autoHandoff.backoff":
    "El traspaso automático falló {failures} veces seguidas. Lo vuelve a intentar después de {turns} respuestas más.",
  "systemEntries.autoHandoff.paused":
    "El traspaso automático está en pausa en esta conversación: empezó por encima del umbral de traspaso.",
  "systemEntries.secretRequest.saved": "Secreto {name} guardado.",
  "systemEntries.secretRequest.savedForApp":
    "Secreto {name} guardado para la app {app}.",
  "systemEntries.secretRequest.savedOffice":
    "Secreto {name} guardado como secreto de la oficina.",
  "systemEntries.secretRequest.savedPersonal":
    "Secreto {name} guardado en los secretos de {member}.",
  "systemEntries.secretRequest.variableSaved": "Variable {name} guardada.",
  "systemEntries.secretRequest.variableSavedOffice":
    "Variable {name} guardada como variable de la oficina.",
  "systemEntries.secretRequest.variableSavedPersonal":
    "Variable {name} guardada en las variables de {member}.",
  "systemEntries.secretRequest.mcpServerSaved": "Servidor MCP {name} añadido.",
  "systemEntries.secretRequest.mcpServerSavedOffice":
    "Servidor MCP {name} añadido como servidor MCP de la oficina.",
  "systemEntries.secretRequest.mcpServerSavedPersonal":
    "Servidor MCP {name} añadido a los servidores MCP de {member}.",
  "systemEntries.secretRequest.discordBotConnected":
    "Bot de Discord {bot} conectado para {member}.",
  "systemEntries.secretRequest.telegramBotConnected":
    "Bot de Telegram {bot} conectado para {member}.",
  "systemEntries.stepAsk.providerSignedIn": "Sesión iniciada en {provider}.",
  "systemEntries.stepAsk.providerSignedInOffice":
    "Sesión iniciada en la cuenta de {provider} de la oficina.",
  "systemEntries.stepAsk.mcpSignedIn":
    "Sesión iniciada en el servidor MCP {name}.",
  "systemEntries.stepAsk.browserPaired": "Chrome vinculado.",
  "systemEntries.stepAsk.appPublic": "{app} es pública.",
  "systemEntries.stepAsk.browserAccessSet": "Ajuste del navegador cambiado.",
  "systemEntries.stepAsk.githubLinked": "Sala enlazada con GitHub.",
  "systemEntries.stepAsk.agentAccessSet": "Acceso cambiado para {agent}.",
  "systemEntries.stepAsk.memberRoomSet":
    "Acceso a salas cambiado para {member}.",
  "systemEntries.stepAsk.memberRoleSet": "Rol cambiado para {member}.",
  "systemEntries.stepAsk.memberOsUserOn":
    "Usuario del sistema activado para {member}.",
  "systemEntries.stepAsk.memberOsUserOff":
    "Usuario del sistema desactivado para {member}.",
  "systemEntries.stepAsk.memberOsUserOnReported":
    "Usuario del sistema activado para {member}. El comando informó: {output}",
  "systemEntries.stepAsk.memberOsUserOffReported":
    "Usuario del sistema desactivado para {member}. El comando informó: {output}",
  "systemEntries.stepAsk.memberOsUserOffFailedWith":
    "Usuario del sistema desactivado para {member}. Después, el comando falló: {output}",
  "systemEntries.stepAsk.memberOsUserOffFailed":
    "Usuario del sistema desactivado para {member}. Después, el comando falló.",
  "systemEntries.stepAsk.signInLinkExtended":
    "Enlace de inicio de sesión de {member} ampliado.",
  "systemEntries.stepAsk.memberEmailSet":
    "Se definió el correo de inicio de sesión de {member}.",
  "systemEntries.stepAsk.memberEmailRemoved":
    "Se eliminó el correo de inicio de sesión de {member}.",
  "systemEntries.stepAsk.memberAvatarSet": "Avatar cambiado para {member}.",
  "systemEntries.stepAsk.memberPackSet":
    "Paquete de permisos cambiado para {member}.",
  "systemEntries.stepAsk.preferencesSet": "Preferencias cambiadas.",
  "systemEntries.stepAsk.roomViewSet":
    "Visibilidad y notificaciones cambiadas para {room}.",
  "systemEntries.stepAsk.roomViewSetAll":
    "Visibilidad y notificaciones cambiadas para todas las salas.",
  "systemEntries.stepAsk.officeSettingsSet": "Ajustes de la oficina cambiados.",
  "systemEntries.stepAsk.backupSettingsSet":
    "Ajustes de las copias de seguridad cambiados.",
  "systemEntries.stepAsk.signInLinkMade":
    "Enlace de inicio de sesión creado para {member}.",
  "systemEntries.stepAsk.memberSignedOut":
    "Sesión de {member} cerrada en todos los dispositivos.",
  "systemEntries.stepAsk.sessionRevoked":
    "Sesión de {member} cerrada en un dispositivo.",
  "systemEntries.stepAsk.signInLinksRevoked":
    "Enlaces de inicio de sesión de {member} retirados.",
  "systemEntries.stepAsk.apiTokenMade": "Token de API {name} creado.",
  "systemEntries.stepAsk.apiTokenRevoked": "Token de API revocado.",
  "systemEntries.stepAsk.secretDeleted": "Secreto {name} eliminado.",
  "systemEntries.stepAsk.officeAccessSet": "Acceso externo configurado.",
  "systemEntries.stepAsk.memberRemoved": "{member} eliminado.",
  "systemEntries.stepAsk.memberRestored": "{member} restaurado.",
  "systemEntries.stepAsk.memberPurged":
    "Miembro eliminado borrado para siempre.",
  "systemEntries.stepAsk.officeUpdated": "Oficina actualizada a {release}.",
  "systemEntries.stepAsk.storagePruned": "Archivos antiguos borrados.",
  "systemEntries.stepAsk.storageCompressed":
    "Conversaciones antiguas comprimidas.",
  "systemEntries.stepAsk.whatsappRouted":
    "El chat de WhatsApp {chat} ahora va a {agent}.",
  "systemEntries.stepAsk.messagingRouteSet": "Ruta {route} cambiada.",
  "systemEntries.stepAsk.messagingRouteDeleted": "Un chat desconectado.",
  "systemEntries.stepAsk.messagingDisconnected": "{app}: desconectado.",
  "systemEntries.stepAsk.discordBotDisconnected":
    "Bot de Discord desconectado.",
  "systemEntries.stepAsk.providerSignedOut": "Sesión de {provider} cerrada.",
  "systemEntries.stepAsk.providerSignedOutOffice":
    "Sesión de {provider} de la oficina cerrada.",
  "systemEntries.stepAsk.providerKeyRemoved":
    "Clave de API de {provider} quitada.",
  "systemEntries.stepAsk.providerKeyRemovedOffice":
    "Clave de API de {provider} de la oficina quitada.",
  "systemEntries.stepAsk.providerCloudRemoved":
    "Bedrock o Vertex AI quitado de {provider}.",
  "systemEntries.stepAsk.providerCloudRemovedOffice":
    "Bedrock o Vertex AI de la oficina quitado de {provider}.",
  "systemEntries.stepAsk.pushDeviceOff":
    "Notificaciones desactivadas en un dispositivo.",
  "systemEntries.stepAsk.roomOrderSet": "Pestañas de salas reordenadas.",
  "systemEntries.stepAsk.emailSignInOn":
    "Inicio de sesión por correo activado.",
  "systemEntries.stepAsk.emailSignInOff":
    "Inicio de sesión por correo desactivado.",
  "systemEntries.stepAsk.mailSettingsSet": "Ajustes de correo cambiados.",
  "systemEntries.stepAsk.mailRemoved": "Correo desactivado.",
  "systemEntries.stepAsk.companySignInOn":
    "Inicio de sesión de empresa activado.",
  "systemEntries.stepAsk.companySignInOff":
    "Inicio de sesión de empresa desactivado.",
  "systemEntries.stepAsk.companyOnlyOn": "«Solo cuentas de empresa» activado.",
  "systemEntries.stepAsk.companyOnlyOff":
    "«Solo cuentas de empresa» desactivado.",
  "systemEntries.stepAsk.companyAccessSet":
    "Acceso con cuenta de empresa cambiado.",
  "systemEntries.stepAsk.companyAccountRemoved":
    "Cuenta de empresa de {member} desconectada.",
  "systemEntries.stepAsk.companyMarkOn":
    "«Inicia sesión sin cuenta de empresa» activado para {member}.",
  "systemEntries.stepAsk.companyMarkOff":
    "«Inicia sesión sin cuenta de empresa» desactivado para {member}.",
  "systemEntries.stepAsk.storageRetentionSet": "Limpieza automática cambiada.",
  "systemEntries.stepAsk.instructionsLineAdded":
    "Línea añadida a las instrucciones.",
  "systemEntries.stepAsk.discordRouted":
    "El lugar de Discord {place} ahora va a {agent}.",
  "systemEntries.stepAsk.telegramRouted":
    "El chat de Telegram {chat} ahora va a {agent}.",
  "systemEntries.secretRequest.declined": "Solicitud de {name} rechazada.",
  "systemEntries.secretRequest.passedOn":
    "{previous} pasó {name} a {member} para {app}.",
  "systemEntries.secretRequest.passOnDeclined": "{previous} no pasó {name}.",
  "systemEntries.sudoRequest.started": "Ejecutando como root: {command}",
  "systemEntries.sudoRequest.exited":
    "Terminó con código de salida {code}: {command}",
  "systemEntries.sudoRequest.timedOut": "Detenido tras 30 minutos: {command}",
  "systemEntries.sudoRequest.killed": "Terminado por {signal}: {command}",
  "systemEntries.computerPrompt.session":
    "{member} permitió {app} en {computer} hasta reiniciar",
  "systemEntries.computerPrompt.always":
    "{member} permite siempre {app} en {computer}",
  "systemEntries.computerPrompt.deny":
    "{member} no permitió {app} en {computer}",
  "systemEntries.sudoRequest.lost": "Resultado desconocido: {command}",
  "systemEntries.askRun.exited":
    "Ejecutado desde la petición, código de salida {code}: {command}",
  "systemEntries.askRun.timedOut":
    "Ejecutado desde la petición, detenido tras 10 minutos: {command}",
  "systemEntries.askRun.killed":
    "Ejecutado desde la petición, terminado por {signal}: {command}",
  "systemEntries.askRun.lost":
    "Ejecutado desde la petición, resultado desconocido: {command}",
  "systemEntries.deniedRun.exited":
    "Ejecutado el comando rechazado, código de salida {code}: {command}",
  "systemEntries.deniedRun.timedOut":
    "Ejecutado el comando rechazado, detenido tras 10 minutos: {command}",
  "systemEntries.deniedRun.killed":
    "Ejecutado el comando rechazado, terminado por {signal}: {command}",
  "systemEntries.sudoRequest.lockedOut":
    "Solicitud sudo cerrada tras {attempts} intentos rechazados: {command}",
  "systemEntries.sudoRequest.declined": "Solicitud sudo rechazada: {command}",
  "systemEntries.sudoRequest.restarted":
    "El servidor se reinició durante la ejecución; su resultado es desconocido: {command}",
  "systemEntries.limitResume.resumed":
    "El límite de uso se restableció. Isomux reanudó el agente.",
  "systemEntries.restartWake.resumed":
    "El servidor se reinició durante el turno. Isomux reanudó el agente.",
  "systemEntries.providerFallback.toOffice":
    "El agente usa la sesión de {provider} de toda la oficina hasta el {at} ({relative}), mientras la sesión propia del responsable está en su límite de uso.",
  "systemEntries.providerFallback.toOfficeCannotPay":
    "El agente usa la sesión de {provider} de toda la oficina: puede que la clave propia del responsable ya no tenga plan o saldo. El responsable puede comprobarlo en opencode.ai. Isomux vuelve a probar esa clave el {at} ({relative}), o en cuanto se añada una clave nueva.",
  "systemEntries.providerFallback.officeCannotPay":
    "Puede que la clave de {provider} de la oficina ya no tenga plan o saldo. Un propietario de la oficina puede revisarla en opencode.ai.",
  "systemEntries.providerFallback.backToOwn":
    "El agente vuelve a la sesión propia de {provider} del responsable.",
  "systemEntries.providerFallback.toOwn":
    "El agente pasa a la sesión propia de {provider} del responsable.",
  "systemEntries.usageLimit.stopped":
    "Se alcanzó el límite de uso. Se reinicia el {at} ({relative}).",
  "systemEntries.usageCap.pace":
    "Los turnos de los miembros están en pausa: el uso de la oficina ha llegado al límite de hoy para los miembros. Se reanudan {when}.",
  "systemEntries.usageCap.headsUp":
    "El uso de la oficina está cerca del límite de hoy para los miembros. Los turnos de los miembros se pausan cuando se alcanza.",
  "systemEntries.agentStopped": "El agente se detuvo: {status}.",
  "systemEntries.memoryLimit.command":
    "Isomux detuvo un comando de esta conversación porque la oficina se quedaba sin memoria: {name} usaba {size}.",
  "systemEntries.memoryLimit.session":
    "Isomux detuvo esta sesión porque la oficina se quedaba sin memoria: {name} usaba {size}. La conversación está guardada. Envía un mensaje para continuar.",
  "systemEntries.memoryLimit.server":
    "Isomux detuvo el servidor de OpenCode que comparten tus agentes porque la oficina se quedaba sin memoria: usaba {size}. La conversación está guardada. Envía un mensaje para continuar.",
  "systemEntries.processLimit.session":
    "Isomux detuvo esta sesión porque ejecutaba demasiado a la vez: {processes} procesos con {threads} hilos. La conversación está guardada. Envía un mensaje para continuar.",
  "systemEntries.processLimit.group":
    "Isomux detuvo los comandos de esta conversación porque ejecutaban demasiado a la vez: {processes} procesos con {threads} hilos.",
  "systemEntries.processLimit.server":
    "Isomux detuvo el servidor de OpenCode que comparten tus agentes porque ejecutaba demasiado a la vez: {processes} procesos con {threads} hilos. La conversación está guardada. Envía un mensaje para continuar.",
  "systemEntries.backendFailure.stoppedDuringTurn":
    "El backend del agente se detuvo durante el turno. La conversación está guardada y se puede retomar.",
  "systemEntries.backendFailure.sigterm":
    "El backend del agente se terminó con SIGTERM (código de salida {code}). La causa más probable es la protección contra falta de memoria de esta máquina. La conversación está guardada y se puede retomar.",
  "systemEntries.backendFailure.sigkill":
    "El backend del agente se mató con SIGKILL (código de salida {code}). La causa más probable es la protección contra falta de memoria de esta máquina. La conversación está guardada y se puede retomar.",
  "systemEntries.backendFailure.serverStopped":
    "El backend del agente se detuvo porque el servidor de Isomux se estaba apagando o reiniciando (código de salida {code}). La conversación está guardada y se puede retomar.",
  "systemEntries.backendFailure.signal":
    "El backend del agente se detuvo con la señal {signal} (código de salida {code}). La conversación está guardada y se puede retomar.",
  "systemEntries.backendFailure.providerNoAnswer":
    "Codex no mostró actividad durante {minutes} minutos, así que Isomux detuvo el turno.",
  "systemEntries.backendFailure.providerCapacity":
    "El proveedor del modelo está saturado. Es un problema del lado del proveedor, no de la suscripción ni de los límites de uso de esta cuenta. Reintenta en un minuto o elige otro modelo. La conversación está guardada y se puede retomar.",
  "systemEntries.providerCapacityRetry":
    "El proveedor del modelo está saturado. Se reintentará en {seconds} segundos ({attempt}/{maxAttempts}).",
  "systemEntries.agentReady":
    'El agente "{name}" está listo. Trabaja en {cwd}. Modo de permisos: {mode}.',
  "systemEntries.streamError": "Error de flujo: {error}",
  "systemEntries.startFailed": "No se pudo iniciar: {error}",
  "systemEntries.interrupted": "Agente interrumpido.",
  "systemEntries.wake.idle":
    "Se retomó tu sesión (se había liberado por inactividad para ahorrar memoria).",
  "systemEntries.wake.backgroundEnded":
    "La liberación terminó tu trabajo en segundo plano: {tasks}.",
  "systemEntries.wake.backgroundEndedToo":
    "Eso también terminó tu trabajo en segundo plano: {tasks}.",
  "systemEntries.wake.backgroundEndedRestart":
    "El reinicio del servidor terminó el trabajo en segundo plano del agente: {tasks}.",
  "systemEntries.wake.env":
    "Se retomó tu sesión con los secretos y las variables actuales.",
  "systemEntries.wake.afterRestart":
    "Se retomó tu sesión después de reiniciar el servidor.",
  "systemEntries.wake.afterBackendEnded":
    "Se retomó tu sesión después de que el backend terminara de forma inesperada.",
  "systemEntries.wake.inFlightWarning":
    "Puede que un comando que se estaba ejecutando solo se haya ejecutado en parte. Comprueba qué hizo antes de volver a ejecutarlo.",
  "systemEntries.wake.shutdownRejection":
    'El resultado "user rejected" de aquí arriba viene del apagado, no de una persona.',
  "systemEntries.wake.resumedBeforeFlush":
    "Se retomó la sesión anterior antes de vaciar la cola de mensajes.",
  "systemEntries.wake.resumedAfterUnexpectedEnd":
    "Se retomó la sesión anterior después de que la última terminara de forma inesperada.",
  "systemEntries.codexInterruptExited":
    "Codex se cerró durante la interrupción; se instala una sesión nueva.",
  "systemEntries.codexInterruptExitedWithError":
    "Codex se cerró durante la interrupción: {error}",
  "systemEntries.previousInterrupted": "La respuesta anterior se interrumpió.",
  "systemEntries.interruptedPermissionDenied":
    "Agente interrumpido; la petición de permiso pendiente se denegó.",
  "systemEntries.interruptedPermissionRestarted":
    "Agente interrumpido; la petición de permiso pendiente no se pudo denegar, así que se reinició el backend del agente; la conversación se conserva.",
  "systemEntries.interruptHandlerFailed":
    "Falló el gestor de interrupciones: {error}",
  "systemEntries.codexSandboxUnavailable":
    "Este contenedor no puede ejecutar el sandbox de Codex, así que los comandos se ejecutan con acceso completo dentro del contenedor.",
  "systemEntries.providerRefused":
    'El proveedor `{provider}` rechazó la solicitud: "{message}"',
  "systemEntries.freeModelSwitched":
    "`{from}` no está disponible, así que este agente ahora usa `{to}`.",
  "systemEntries.freeModelSwitchedResend":
    "`{from}` no está disponible, así que este agente ahora usa `{to}` y vuelve a enviar el mensaje.",
  "systemEntries.openCodeFreeLimit":
    "El límite de uso gratuito de OpenCode se ha agotado en la red de este servidor. Se restablece más tarde. Para seguir ahora, inicia sesión en Claude o Codex y escribe a uno de sus agentes, o añade `OPENCODE_API_KEY` en la página Integraciones (pestaña Variables) y elige un modelo de pago de OpenCode.",
  "systemEntries.openCodeFreeLimitCard":
    "El límite de uso gratuito de OpenCode se ha agotado en la red de este servidor.",
  "systemEntries.openCodeFreeTierHint":
    "OpenCode también puede enviar esto cuando un servidor usa demasiado su nivel gratuito. Un modelo de pago u OpenCode Go lo evita.",
  "systemEntries.openCodeModelUnlisted":
    "OpenCode no muestra el modelo `{model}` en su lista. Sin `OPENCODE_API_KEY` solo muestra modelos gratuitos. Para un modelo de pago, añade la clave en la página Integraciones (pestaña Variables). Si el modelo era gratuito, OpenCode lo ha retirado: elige otro.",
  "systemEntries.openCodeModelUnlistedWithKey":
    "OpenCode no muestra el modelo `{model}` en su lista. Puede que la `OPENCODE_API_KEY` ya no tenga saldo o plan: revísala en opencode.ai o elige otro modelo. Si el modelo era gratuito, OpenCode lo ha retirado.",
  "systemEntries.openCodeProviderRetry":
    'El proveedor `{provider}` informó: "{message}"; reintento {attempt} de {maxAttempts}.',
  "systemEntries.openCodePreviousSettings":
    "Este turno usa tus claves de API anteriores.",
  "systemEntries.openCodeTurnRetried":
    "El servidor de OpenCode dejó de funcionar. Isomux está enviando el mensaje de nuevo a un servidor nuevo.",
  "systemEntries.openCodeSessionMoved":
    "La carpeta {from} ya no existe. Esta sesión continúa en {to}.",
  "systemEntries.codexInterruptFallback":
    "El agente no se detuvo a tiempo. Isomux lo está reiniciando.",
  "systemEntries.deliveryStalled":
    "La entrega del mensaje se ha atascado; recuperando.",
  "systemEntries.serverWait.agents":
    "Esperando para cambiar las claves de API de OpenCode hasta que terminen estos agentes: {agents}. Para continuar ya, detenlos.",
  "systemEntries.serverWait.schedule":
    "Esperando para cambiar las claves de API de OpenCode hasta que termine una ejecución programada. Para continuar ya, detenla.",
  "systemEntries.serverWait.agentsAndSchedule":
    "Esperando para cambiar las claves de API de OpenCode hasta que terminen una ejecución programada y estos agentes: {agents}. Para continuar ya, detenlos.",
  "systemEntries.deliveryGaveUp":
    "Isomux no pudo entregar los mensajes en cola y dejó de intentarlo. Envía un mensaje para intentarlo de nuevo.",
  "systemEntries.freshSessionAfterRestoreFailure":
    "Se inició una sesión nueva (la anterior no se pudo restaurar).",
  "systemEntries.sessionNotResumable":
    "Se inició una sesión nueva (la anterior ya no está guardada).",
  "systemEntries.unsavedResent.one":
    "Se inició una sesión nueva (la anterior terminó antes de guardarse). Isomux vuelve a enviar {count} mensaje.",
  "systemEntries.unsavedResent.other":
    "Se inició una sesión nueva (la anterior terminó antes de guardarse). Isomux vuelve a enviar {count} mensajes.",
  "systemEntries.freshSessionBeforeFlush":
    "Se inició una sesión nueva antes de vaciar la cola de mensajes.",
  "systemEntries.unsetModelFilled":
    "No había ningún modelo. Este agente usa ahora {model}, el predeterminado de {engine}.",
  "systemEntries.unsetModelNone":
    "Este agente no tiene modelo, e Isomux no encontró ningún modelo de {engine} para él. Abre la configuración del agente para elegir uno.",
  "systemEntries.flushStartFailed":
    "No se pudo iniciar la sesión para vaciar la cola: {error}\nEscribe /clear para empezar de cero, o /resume para elegir otra sesión.",
  "systemEntries.restartingForSettings":
    "Se reinicia la sesión para aplicar los ajustes; los mensajes en cola saldrán después del reinicio.",
  "systemEntries.settingsNotice.changed":
    "{names} cambió tus ajustes y tu sesión se reinició.",
  "systemEntries.settingsNotice.change": "{setting}: {from} → {to}",
  "systemEntries.settingsNotice.interrupted":
    "El reinicio detuvo tu turno anterior.",
  "systemEntries.settingsNotice.accessRestart":
    "Tu acceso cambió y tu sesión se reinició.",
  "systemEntries.settingsNotice.stalledRestart":
    "La entrega del mensaje se atascó y tu sesión se reinició.",
  "systemEntries.flushError": "Error al vaciar la cola: {error}",
  "systemEntries.genericError": "Error: {error}",
  "systemEntries.turnFailed": "El turno falló.",
  "systemEntries.restoreOnStartupFailed":
    "No se pudo restaurar al arrancar: {error}\nEscribe /clear para empezar de cero, o /resume para elegir otra sesión.",
  "systemEntries.flushInterrupted":
    "El vaciado de la cola se interrumpió por un cambio de sesión; se reintentará.",
  "systemEntries.sessionStartFailed":
    "No se pudo iniciar la sesión: {error}\nEscribe /clear para empezar de cero, o /resume para elegir otra sesión.",
  "systemEntries.queueFailed": "No se pudo encolar el mensaje: {error}",
  "systemEntries.queueKept.notConfigured.one":
    "Se conservó {count} mensaje en cola. Se envía tras iniciar sesión o con el próximo mensaje.",
  "systemEntries.queueKept.notConfigured.other":
    "Se conservaron {count} mensajes en cola. Se envían tras iniciar sesión o con el próximo mensaje.",
  "systemEntries.queueCarried.one":
    "Se movió {count} mensaje en cola a esta conversación.",
  "systemEntries.queueCarried.other":
    "Se movieron {count} mensajes en cola a esta conversación.",
  "systemEntries.contextCompacted": "Contexto compactado: {summary}",
  "systemEntries.contextCompactedNoSummary": "Contexto compactado.",
  "systemEntries.toolCallDenied": "Llamada a herramienta denegada: {tool}",
  "systemEntries.toolCallDeniedWithReason":
    "Llamada a herramienta denegada: {tool} ({reason})",
  "systemEntries.inputRequest":
    "El backend pidió una entrada interactiva que Isomux no puede mostrar de forma segura.",
  "systemEntries.permissionRequested":
    "Permiso solicitado para {tool}. Entrada: {input}.",
  "systemEntries.diffEmptyCommit":
    "`{commit}` no introdujo cambios en ningún archivo (¿commit vacío?).",
  "systemEntries.permissionOutcome.allowPersistent":
    "Permitir llamadas similares en esta sesión",
  "systemEntries.permissionOutcome.allowPrefix":
    "Permitir un prefijo de comando en esta sesión",
  "systemEntries.permissionOutcome.denyWithReason": "Denegar con un motivo",
  "systemEntries.permissionOutcome.denyWhenStopped": "Denegar al detenerse",
  "systemEntries.permissionOutcome.sessionChanged":
    "Cancelado al cambiar de sesión",
  "systemEntries.permissionOutcome.priorSessionStopped":
    "Cancelado mientras se detenía la sesión anterior",
  "systemEntries.permissionOutcome.sessionEnded":
    "Cancelado porque la sesión terminó",
  "systemEntries.permissionOutcome.agentKilled":
    "Cancelado al eliminar el agente",
  "systemEntries.permissionOutcome.failed": "No se pudo resolver",
  "systemEntries.permissionChoice": "Permiso elegido: {label}.",
  "systemEntries.permissionGrantedOnce": "Permiso concedido (solo esta vez).",
  "systemEntries.permissionGrantedPersistent":
    "Permiso concedido (regla añadida para esta sesión).",
  "systemEntries.permissionDenied": "Permiso denegado.",
  "systemEntries.permissionDeniedWithReason":
    "Permiso denegado; el motivo se ha enviado al agente.",
  "systemEntries.permissionSessionGone":
    "El permiso no se pudo resolver: la sesión ya no existe.",
  "systemEntries.permissionResolveFailed":
    "No se pudo resolver el permiso: {error}",
  "systemEntries.resumedSession": "Sesión retomada: {label}",
  "systemEntries.sessionPreviousManager":
    "Esta sesión todavía tiene a {name} como responsable y usa sus conexiones.",
  "systemEntries.resumeFailed":
    "No se pudo retomar: {error}\nEscribe /clear para empezar de cero, o /resume para elegir otra sesión.",
  "systemEntries.resumeCancelled": "Retomada cancelada.",
  "systemEntries.resumeCwdUnavailable":
    "El directorio guardado de la sesión `{stored}` no está disponible ({error}); se retoma en `{previous}`.",
  "systemEntries.alreadyUsing": "Ya está usando {label}.",
  "systemEntries.modelSwitched":
    "Modelo cambiado a {label}. El contexto del agente puede seguir diciendo que es otro modelo; el correcto es el de la barra superior.",
  "systemEntries.modelCancelled": "Cambio de modelo cancelado.",
  "systemEntries.effortSwitched":
    "Esfuerzo de razonamiento cambiado a {label}.",
  "systemEntries.effortCancelled": "Cambio de esfuerzo cancelado.",
  "systemEntries.cronjobPickCancelled": "Selección de programación cancelada.",
  "systemEntries.branchedFrom": "Ramificada a partir de: {label}",
  "systemEntries.branchFailed": "No se pudo ramificar la conversación: {error}",
  "systemEntries.editBusy": "No se puede editar mientras el agente trabaja.",
  "systemEntries.editNotFound":
    "No se puede editar: no se encuentra el mensaje.",
  "systemEntries.editNoSession":
    "No se puede editar: no hay ninguna sesión activa.",
  "systemEntries.editPendingInteraction":
    "No se puede editar este prompt mientras hay un comando interactivo pendiente. Respóndelo o cancélalo primero.",
  "systemEntries.editForbidden":
    "No se puede editar: los permisos del remitente no permiten este comando.",
  "systemEntries.editNotSent":
    "No se puede editar: este mensaje no llegó al agente y después hubo mensajes más nuevos. Envía uno nuevo.",
  "systemEntries.editNotLocated":
    "No se puede editar: no se encuentra el mensaje en la sesión del backend.",
  "systemEntries.editOtherSession":
    'Este mensaje está en otra sesión ("{label}"). Usa /resume para cambiar a ella y edítalo después.',
  "systemEntries.cwdMoveBackFailed":
    "Aviso: tras el fallo al cambiar de cwd, los archivos de sesión no se pudieron devolver a {previous} y ahora están en {target}; retomarla puede fallar hasta que se restauren.",
  "systemEntries.fileOpenFailed": "No se pudo abrir `{path}`: {message}",
  "systemEntries.fileReadFailed": "No se pudo leer `{path}`: {message}",
  "systemEntries.fileTooLargeToDisplay":
    "`{path}` ocupa {size}: demasiado grande para mostrarlo (límite de {limit} MB).",
  "systemEntries.fileSaveFailed": "No se pudo guardar `{path}` para mostrarlo.",
  "systemEntries.diffFailed": "No se pudo ejecutar git diff en `{path}`:",
  "systemEntries.diffBadDir": "No se puede hacer diff de `{path}`: {message}.",
  "systemEntries.diffClean":
    "El árbol de trabajo de `{path}` está limpio: no hay cambios sin confirmar.",
  "systemEntries.claudeAuth.checking":
    "Claude rechazó las credenciales. Comprobando la conexión…",
  "systemEntries.claudeAuth.officeLocation":
    "Integraciones → Proveedores de modelos (De toda la oficina)",
  "systemEntries.claudeAuth.personalLocation":
    "Integraciones → Proveedores de modelos (Personales)",
  "systemEntries.claudeAuth.disconnected":
    "Claude rechazó las credenciales. Inicia sesión en Claude en {location}.",
  "systemEntries.claudeAuth.disconnectedAskOwner":
    "Claude rechazó las credenciales. Pide a un propietario de la oficina que inicie sesión.",
  "systemEntries.claudeAuth.signingIn":
    "Claude rechazó las credenciales. Hay un inicio de sesión de Claude en curso. Reintenta la solicitud cuando termine.",
  "systemEntries.claudeAuth.accessUnavailable":
    "El acceso a Claude Code no está disponible para esta cuenta. Revisa su suscripción o inicia sesión con otra cuenta.",
  "systemEntries.claudeAuth.pinned":
    "Esta conversación conserva la cuenta de Claude con la que se inició. Inicia una conversación nueva (`/clear`) para usar la cuenta nueva.",
  "systemEntries.claudeSession.invalid":
    "No se puede acceder a esta conversación de Claude.",
  "systemEntries.claudeSession.missing":
    "No se puede reanudar la sesión de Claude {session}…: no se encontró su archivo. Rutas comprobadas: {paths}.",
  "systemEntries.loginInstructions.generic":
    "Abre Integraciones → Proveedores de modelos para iniciar sesión y luego usa `/clear`.",
  "systemEntries.loginInstructions.claude":
    "Inicia sesión en Claude en Integraciones → Proveedores de modelos y luego usa `/clear`.\n\nAlternativa: selecciona «Usar una clave de API» debajo de Claude y luego usa `/clear`.",
  "systemEntries.loginInstructions.claudeSignedIn":
    "Claude Code tiene la sesión iniciada. Escribe `/clear` para renovar la sesión de este agente y aplicar la nueva autenticación.",
  "systemEntries.loginInstructions.codex":
    "Inicia sesión en Codex en Integraciones → Proveedores de modelos y luego usa `/clear`.\n\nAlternativa: selecciona «Usar una clave de API» debajo de Codex y luego usa `/clear`.",
  "systemEntries.loginInstructions.codexSignedIn":
    "Codex tiene la sesión iniciada. Escribe `/clear` para renovar la sesión de este agente y aplicar la nueva autenticación.",
  "systemEntries.loginInstructions.codexKeyRejected":
    "Codex rechazó la clave de API. Corrígela o elimínala debajo de Codex en Integraciones → Proveedores de modelos y luego usa `/clear`.",
  "systemEntries.loginInstructions.openCode":
    "Añade `OPENCODE_API_KEY` en la página Integraciones (pestaña Variables) y luego usa `/clear`, o usa un agente con el motor Claude o Codex.",
  "systemEntries.codexTokenRefresh":
    "Codex pidió renovar su inicio de sesión de ChatGPT, y Isomux no puede hacerlo.",
  "systemEntries.codexSession.missing":
    "No se puede reanudar el hilo de Codex {thread}…: no se encontró ningún archivo de rollout en {dir}. Suele pasar cuando el hilo se inició, pero su proceso terminó antes de recibir un turno del usuario.",
  "systemEntries.openCodeSession.empty":
    "No se puede reanudar la sesión de OpenCode {session}: no tiene mensajes guardados.",
  "systemEntries.openCodeSession.missing":
    "No se puede reanudar la sesión de OpenCode {session}: no está en el perfil de OpenCode seleccionado.",
  "systemEntries.claudeExit.cwdMissing":
    "Causa probable: el cwd `{cwd}` ya no existe. Haz clic en el nombre del agente en la cabecera de la vista del registro para apuntarlo a un directorio válido.",
  "systemEntries.cwdInvalid.missing":
    "El cwd no es válido: el directorio no existe: {path}. Haz clic en el nombre del agente en la cabecera de la vista del registro para corregirlo.",
  "systemEntries.cwdInvalid.notDirectory":
    "El cwd no es válido: no es un directorio: {path}. Haz clic en el nombre del agente en la cabecera de la vista del registro para corregirlo.",
  "systemEntries.cwdInvalid.inaccessible":
    "El cwd no es válido: no se puede acceder a {path}: {message}. Haz clic en el nombre del agente en la cabecera de la vista del registro para corregirlo.",
  "systemEntries.memberFolderUnreachable":
    "Este agente se ejecuta como el usuario del sistema {user}, que no puede abrir su carpeta {path}. Para darle acceso de lectura, ejecuta estas órdenes como root o como propietario de las carpetas: {commands}. Estas órdenes también permiten a ese usuario abrir cualquier carpeta que todos los usuarios pueden abrir dentro de las carpetas superiores. Para evitarlo, usa una carpeta fuera de cualquier carpeta personal, o cierra esas carpetas con `chmod o-rwx`. O haz clic en el nombre del agente en la cabecera de la vista del registro para elegir otra carpeta.",
  "systemEntries.memberFolderOfficeOnly":
    "Este agente se ejecuta como el usuario del sistema {user}, que no puede abrir su carpeta {path}. Esta carpeta está dentro de la carpeta personal o de datos de la oficina, o contiene una de ellas: compartirla permitiría a {user} leer los archivos de la oficina. Haz clic en el nombre del agente en la cabecera de la vista del registro para elegir otra carpeta.",
  "systemEntries.memberSkillUnreadable":
    "No se pudo leer la habilidad de proyecto /{name} de la carpeta de este agente.",
  "systemEntries.usageNotSaved":
    "No se puede leer ni guardar el uso de esta conversación: {error}",
  "systemEntries.sessionListRebuilt":
    "La lista de conversaciones de este agente estaba dañada, así que Isomux la ha reconstruido. Los mensajes se conservan. Se han perdido los títulos, los resúmenes y las cifras de uso de las conversaciones anteriores.",
  "systemEntries.folderNotAllowed":
    "Este agente no puede iniciarse en su carpeta. {reason}",
  "systemEntries.resumeFolderNotAllowed":
    "la carpeta de la conversación, {path}, no está permitida. {reason}",
  "systemEntries.aboveMemberCeiling":
    "Este agente no puede iniciarse por encima de {ceiling}, el nivel de agente más alto del paquete de permisos de {member}. Un propietario de la oficina puede bajarlo, darle otro responsable o eliminarlo.",
  "systemEntries.scheduleRun.resumeSkipped":
    "No se puede retomar una ejecución omitida: nunca abrió una sesión.",
  "systemEntries.scheduleRun.resumeNoInit":
    "No se puede retomar: la ejecución original nunca llegó a iniciar el motor.",
  "systemEntries.scheduleRun.resumeCwd.missing":
    "No se puede retomar: la carpeta {path} no existe.",
  "systemEntries.scheduleRun.resumeCwd.notDirectory":
    "No se puede retomar: {path} no es una carpeta.",
  "systemEntries.scheduleRun.resumeCwd.inaccessible":
    "No se puede retomar: sin acceso a la carpeta {path} ({message}).",
  "systemEntries.scheduleRun.envFailed":
    "No se pudieron cargar las variables y los secretos de la página Integraciones: {error}",
  "systemEntries.scheduleRun.aboveMemberCeiling":
    "No se ejecutó: el paquete de permisos de {member} solo permite programaciones que envían un mensaje a un agente.",
  "systemEntries.scheduleRun.openCodeJobDeleted":
    "No se puede retomar esta ejecución de OpenCode porque su programación se eliminó y ya no se puede resolver su perfil de entorno compartido.",
  "systemEntries.scheduleRun.stoppedByPack":
    "Ejecución detenida: el paquete de permisos de {member} solo permite programaciones que envían un mensaje a un agente.",
  "systemEntries.scheduleRun.hostMoving":
    "Esta programación está cambiando de propietario o de usuario del sistema. Inténtalo de nuevo cuando termine.",
  "systemEntries.scheduleRun.oldHost":
    "Esta ejecución no puede continuar, porque ahora su programación tiene otro usuario del sistema u otra carpeta.",
  "systemEntries.scheduleRun.jobDeleted":
    "Ejecución detenida: se eliminó la programación.",
  "systemEntries.scheduleRun.memberRemoved":
    "Ejecución detenida: se eliminó a {member} de la oficina.",
  "systemEntries.scheduleRun.sendFailed": "No se pudo enviar: {error}",
  "systemEntries.scheduleRun.commandStartFailed":
    "No se puede iniciar el comando: {error}",
  "systemEntries.scheduleRun.agentUnreachable":
    "El agente ya no existe, o el propietario de la programación no tiene acceso a su sala.",
  "systemEntries.scheduleRun.agentUnchecked":
    "Esta programación no se ejecutó: Isomux no pudo comprobar que su propietario llega al agente. Avisa al propietario de la oficina.",
  "systemEntries.scheduleRun.agentStopped":
    "El agente está detenido o en estado de error, así que no recibió el mensaje.",
  "systemEntries.scheduleRun.agentQueueFull":
    "La cola de mensajes del agente está llena, así que no recibió el mensaje.",
  "systemEntries.scheduleRun.editBusy":
    "No se puede editar mientras la ejecución está ocupada.",
  "systemEntries.scheduleRun.editSkipped":
    "No se puede editar una ejecución omitida: nunca abrió una sesión.",
  "systemEntries.scheduleRun.editNoInit":
    "No se puede editar: la ejecución original nunca llegó a iniciar el motor.",
  "systemEntries.scheduleRun.editCwd.missing":
    "No se puede editar: la carpeta {path} no existe.",
  "systemEntries.scheduleRun.editCwd.notDirectory":
    "No se puede editar: {path} no es una carpeta.",
  "systemEntries.scheduleRun.editCwd.inaccessible":
    "No se puede editar: sin acceso a la carpeta {path} ({message}).",
  "systemEntries.scheduleRun.editFailed": "No se puede editar: {error}",
  "systemEntries.scheduleRun.editMessageNotFound":
    "No se puede editar: no se encontró el mensaje.",
  "systemEntries.scheduleRun.loadMessagesFailed":
    "No se pudieron cargar los mensajes de la sesión: {error}",
  "systemEntries.scheduleRun.editMessageNotInSession":
    "No se puede editar: no se encontró el mensaje en la sesión del motor.",
  "systemEntries.scheduleRun.editNoFork":
    "No se puede editar: el motor devolvió una sesión nueva (sin rama vinculada).",
  "systemEntries.scheduleRun.forkFailed": "No se pudo ramificar: {error}",
  "systemEntries.scheduleRun.signIn":
    "Corrige el inicio de sesión o la clave de API de {provider} en la página Integraciones. La próxima ejecución lo usará.",
  "systemEntries.scheduleRun.signInOpenCode":
    "Añade `OPENCODE_API_KEY` en la página Integraciones (pestaña Variables). La próxima ejecución la usará.",
  "systemEntries.scheduleRun.forkStartFailed":
    "No se pudo iniciar la conversación ramificada: {error}",
  "systemEntries.claudeSession.missingAfterExit":
    "No se puede reanudar la sesión de Claude {session}…: no se encontró su archivo. Rutas comprobadas: {paths}. Usa /resume para seleccionar otra conversación o inicia una conversación nueva.",
  "systemEntries.scheduleRun.resumeFailed": "No se pudo retomar: {error}",
  "systemEntries.contextFull":
    "El contexto está al {percent}%. Considera empezar a cerrar. Puedes usar /clear (para una sesión nueva) o /handoff (para continuar esta con contexto nuevo).",
  "systemEntries.scheduleRun.permissionRequested":
    "La ejecución falló: el agente pidió permiso para usar una herramienta y una ejecución programada no puede responder.",
  "systemEntries.scheduleRun.questionRequested":
    "La ejecución falló: el agente hizo una pregunta y una ejecución programada no puede responder.",
  "systemEntries.scheduleRun.interrupted": "Ejecución interrumpida.",
  "systemEntries.scheduleRun.failed": "La ejecución falló.",
  "systemEntries.scheduleRun.streamEnded":
    "La ejecución falló: la sesión terminó antes de acabar el turno.",
  "systemEntries.scheduleRun.waitedForServer":
    "Ejecución detenida: esperó {minutes} minutos a que terminaran otros agentes de OpenCode.",
  "systemEntries.scheduleRun.timedOut":
    "Ejecución detenida: duró más de {minutes} minutos.",
  "systemEntries.scheduleRun.skippedInFlight":
    "Omitida: la ejecución anterior de esta programación seguía en curso.",
  "systemEntries.scheduleRun.skippedPaused":
    "Omitida: el inicio de sesión de empresa no pudo confirmar a quien gestiona esta programación.",
  "systemEntries.scheduleRun.startNotReady":
    "No se puede iniciar: el usuario del sistema propio de {member} no está listo. Si vuelve a pasar, pregunta a un propietario de la oficina.",
  "systemEntries.scheduleRun.serverRestarted":
    "Ejecución detenida: el servidor de Isomux se reinició.",
  "systemEntries.scheduleRun.commandCut":
    "Ejecución detenida: el servidor de Isomux se reinició durante el comando. Isomux no lo volvió a ejecutar: puede que hiciera parte de su trabajo.",
  "systemEntries.scheduleRun.deliveryCut":
    "Ejecución detenida: el servidor de Isomux se reinició mientras enviaba el mensaje. Puede que el agente no lo tenga.",
  "systemEntries.scheduleRun.cutTwice":
    "Ejecución detenida: el servidor de Isomux se reinició por segunda vez durante la ejecución.",
  "systemEntries.scheduleRun.noTimeLeft":
    "Ejecución detenida: el servidor de Isomux se reinició cuando la ejecución ya había usado sus {minutes} minutos.",
  "systemEntries.scheduleRun.goOnRefused":
    "Ejecución detenida: el servidor de Isomux se reinició y la ejecución no pudo continuar. {reason}",
  "systemEntries.scheduleRun.ownerPaused":
    "El inicio de sesión de empresa no pudo confirmar al responsable de esta programación.",
  "systemEntries.scheduleRun.continued":
    "El servidor de Isomux se reinició. Isomux retomó la ejecución.",
  "systemEntries.scheduleRun.sessionFailed":
    "No se puede iniciar la sesión: {error}",
  "systemEntries.scheduleRun.startCwd.missing":
    "No se puede iniciar: la carpeta {path} no existe.",
  "systemEntries.scheduleRun.startCwd.notDirectory":
    "No se puede iniciar: {path} no es una carpeta.",
  "systemEntries.scheduleRun.startCwd.insideState":
    "No se puede iniciar: la carpeta {path} está dentro del estado de la oficina.",
  "systemEntries.scheduleRun.startCwd.folderRulesUnchecked":
    "No se puede iniciar: Isomux no pudo comprobar la carpeta.",
  "systemEntries.scheduleRun.startCwd.inaccessible":
    "No se puede iniciar: sin acceso a la carpeta {path} ({message}).",
  "systemEntries.scheduleRun.limit.modeBypass":
    "Esta programación solo se ejecuta mientras {agent}, el agente que la creó, está en el modo Omitir permisos, porque una programación se ejecuta sin nadie presente. Pon {agent} en ese modo, o elimina la programación y vuelve a crearla tú.",
  "systemEntries.scheduleRun.limit.modeCodexFull":
    "Esta programación solo se ejecuta mientras {agent}, el agente que la creó, está en No preguntar nunca con acceso total (sin sandbox), porque una programación se ejecuta sin nadie presente. Da ese acceso a {agent}, o elimina la programación y vuelve a crearla tú.",
  "systemEntries.scheduleRun.limit.modeCodexSandbox":
    "Esta programación solo se ejecuta mientras {agent}, el agente que la creó, está en No preguntar nunca con un sandbox al menos tan amplio como el de la programación, porque una programación se ejecuta sin nadie presente. Da ese acceso a {agent}, o elimina la programación y vuelve a crearla tú.",
  "systemEntries.scheduleRun.limit.access":
    "Esta programación no se ejecuta mientras {agent}, el agente que la creó, esté por debajo de Estándar. Vuelve a poner {agent} en Estándar, o elimina la programación y créala de nuevo tú.",
  "systemEntries.scheduleRun.limit.folder":
    "Esta programación se ejecuta fuera de la carpeta de trabajo de {agent}, el agente que la creó. Cambia la carpeta de la programación o del agente.",
  "systemEntries.scheduleRun.limit.unchecked":
    "Esta programación no se ejecutó: Isomux no pudo comprobarla con los ajustes de {agent}, el agente que la creó. Avisa al propietario de la oficina.",
  "systemEntries.claudeAuth.connected":
    "Esta conversación puede seguir usando las credenciales con las que se inició. Inicia una conversación nueva (`/clear`) para usar la conexión actual de Claude.",
  "systemEntries.claudeAuth.incomplete":
    "No se pudo completar la comprobación de la conexión de Claude. Vuelve a intentar la solicitud o inicia sesión en Claude en Ajustes.",
  "systemEntries.signInRequired":
    "{provider} no pudo ejecutar este mensaje porque no ha iniciado sesión. Inicia sesión abajo para continuar.",
  "systemEntries.signInPrompt": "Inicia sesión en {provider} abajo.",
  "systemEntries.notSignedIn": "{provider} no ha iniciado sesión.",
  "systemEntries.signInRequiredOffice":
    "{provider} no pudo ejecutar este mensaje porque no ha iniciado sesión.",
  "systemEntries.signInRejected":
    "{provider} rechazó las credenciales. Cierra sesión abajo y vuelve a iniciarla.",
  "systemEntries.signInRejectedOffice":
    "{provider} rechazó las credenciales. Pide a un propietario de la oficina que inicie sesión.",
  "systemEntries.manageSignIn": "Gestiona tu sesión de {provider} abajo.",
  "systemEntries.alreadySignedIn":
    "Ya has iniciado sesión. Gestiona tu sesión de {provider} abajo.",
  "systemEntries.signOutOpenCode":
    "Cerrar sesión no está disponible en los agentes de OpenCode.",
  "systemEntries.signOutNoScope":
    "Cerrar sesión no está disponible porque no se pudo resolver el ámbito de esta cuenta de {provider}.",
  "systemEntries.officeSignInInIntegrations":
    "Gestiona la sesión de {provider} de la oficina en Integraciones → Proveedores de modelos (De toda la oficina).",
  "systemEntries.runInTerminal":
    "Ejecuta `{command}` en el terminal integrado.",
  "updateNotice.pill.updateAvailable": "hay una actualización",
  "updateNotice.pill.newRelease": "nueva versión",
  "updateNotice.pill.securityUpdate": "actualización de seguridad",
  "updateNotice.pill.mainAhead": "main +{count}",
  "updateNotice.title.newRelease": "Hay una versión nueva",
  "updateNotice.title.securityUpdate": "Hay una actualización de seguridad",
  "updateNotice.title.mainAhead": "Hay commits más nuevos en main",
  "updateNotice.pill.restartDue": "reinicio pendiente",
  "updateNotice.title.restartDue": "Reinicio pendiente",
  "updateNotice.pill.serverRestartDue": "reinicio del servidor pendiente",
  "updateNotice.running": "el commit {sha}",
  "updateNotice.identity.noLatest": "Estás en {running}.",
  "updateNotice.identity.current": "Estás en {running} (la última versión).",
  "updateNotice.identity.behind": "Estás en {running}; ya está {latest}.",
  "updateNotice.identity.aheadTagged":
    "Estás en {running} (más nuevo que la última versión, {latest}).",
  "updateNotice.identity.aheadUntagged":
    "Estás en {running}, por delante de la última versión ({latest}).",
  "updateNotice.identity.unknown":
    "Estás en {running}. La última versión es {latest};",
  "updateNotice.drift.beyond.one": "main tiene {count} commit más allá de eso.",
  "updateNotice.drift.beyond.other":
    "main tiene {count} commits más allá de eso.",
  "updateNotice.drift.newer.one": "main tiene {count} commit más nuevo.",
  "updateNotice.drift.newer.other": "main tiene {count} commits más nuevos.",
  "updateNotice.drift.bleedingEdge.one":
    "main tiene {count} commit más nuevo si quieres lo último de lo último.",
  "updateNotice.drift.bleedingEdge.other":
    "main tiene {count} commits más nuevos si quieres lo último de lo último.",
  "storageReport.heading": "Almacenamiento de Isomux",
  "storageReport.totalWithOutside":
    "**{total} en total:** {stateRoot} de estado de la oficina, más {outside} en {locations}.",
  "storageReport.totalOnly":
    "**{total} en total**, todo ello estado de la oficina.",
  "storageReport.locationsJoin": " y ",
  "storageReport.measured": "_Medido {age}._",
  "storageReport.columnCategory": "Categoría",
  "storageReport.columnSize": "Tamaño",
  "storageReport.columnFiles": "Archivos",
  "storageReport.none": "ninguno",
  "storageReport.totalOfficeState": "Total del estado de la oficina",
  "storageReport.total": "Total",
  "storageReport.outsideNote":
    '_Las copias de seguridad y las instantáneas de actualización están fuera del directorio de estado de la oficina, así que se listan después de su subtotal. "ninguno" significa que esa ubicación no está configurada en esta máquina._',
  "storageReport.locations": "_Ubicaciones: {paths}._",
  "storageReport.locationOfficeState": "estado de la oficina",
  "storageReport.locationNotSetUp": "{label} (sin configurar)",
  "storageReport.ownerOnly":
    "_El desglose por agente y las rutas son solo para el propietario de la oficina._",
  "storageReport.biggestAgents": "Agentes más grandes",
  "storageReport.columnAgent": "Agente",
  "storageReport.columnTranscripts": "Transcripciones",
  "storageReport.columnAttachments": "Adjuntos",
  "storageReport.columnSessions": "Sesiones",
  "storageReport.columnLastActivity": "Última actividad",
  "storageReport.killed": "_(eliminado)_",
  "storageReport.showing":
    "_Se muestran los {shown} agentes más grandes de {total} con datos guardados._",
  "storageReport.nothingDeleted":
    "_Aquí no se borra nada automáticamente. Las transcripciones y los adjuntos solo se eliminan cuando el propietario de la oficina lo pide._",

  // --- S9: the pre-sign-in pages the server renders itself -----------------
  // The claim page, the invite-accept page, the login page and the three
  // error pages of the same flow. No picker (ruling 5): the language comes
  // from the visitor's Accept-Language header, or from their stored
  // preference on the pages that can know them. The common.* keys here are
  // common because two of those pages share the byte-identical string
  // (ruling 15), not because anything outside this flow uses them yet.
  "common.continue": "Continuar",
  "common.displayName": "Nombre para mostrar",
  "common.returnToOffice": "Volver a la oficina",
  "common.welcomeNewOffice": "Te damos la bienvenida a tu nueva oficina Isomux",
  "common.titleFirstTimeSetup": "configuración inicial",
  "common.titleInvite": "invitación",
  "common.ogTitleFirstTimeSetup": "Isomux - configuración inicial",
  "preAuth.login.emailLabel": "Correo electrónico",
  "preAuth.login.emailButton": "Envíame un código",
  "preAuth.emailLink.title": "revisa tu correo",
  "preAuth.emailLink.heading": "Revisa tu correo",
  "preAuth.emailLink.body":
    "Si un miembro de {office} tiene este correo, le enviamos un código. Funciona durante 15 minutos.",
  "preAuth.emailLink.back": "Volver a iniciar sesión",
  "preAuth.spentLink.askOwner":
    "Pide un enlace nuevo al propietario de la oficina.",
  "preAuth.spentLink.homeScreen":
    "Si tienes Isomux en tu pantalla de inicio, ábrelo e inicia sesión allí con tu correo.",
  "preAuth.spentLink.once":
    "Cada enlace inicia sesión en un solo navegador, una sola vez.",
  "preAuth.login.homeScreenApp":
    "Los enlaces para iniciar sesión se abren en Safari, no en esta app. Abre el enlace en Safari y después elimina este icono y vuelve a añadir Isomux a tu pantalla de inicio desde Safari.",
  "preAuth.login.haveCode": "Tengo un código",
  "preAuth.emailCode.refused":
    "Este código no funciona. Escribe el código del correo más reciente o pide uno nuevo.",
  "preAuth.emailCode.submit": "Iniciar sesión",
  "preAuth.emailCode.label": "Código del correo",
  "preAuth.company.button": "Iniciar sesión con tu cuenta de empresa",
  "preAuth.company.heading": "No has iniciado sesión",
  "preAuth.company.hold":
    "La oficina no pudo confirmar tu cuenta de empresa. Vuelve a iniciar sesión para continuar.",
  "preAuth.company.again":
    "Este inicio de sesión ya no es válido. Inténtalo de nuevo.",
  "preAuth.company.changed":
    "El inicio de sesión de empresa está desactivado o su configuración ha cambiado. Inténtalo de nuevo.",
  "preAuth.company.busy":
    "Hay demasiados inicios de sesión ahora mismo. Inténtalo de nuevo en un minuto.",
  "preAuth.company.unreachable":
    "La oficina no puede conectar con el servicio de inicio de sesión de tu empresa. Inténtalo más tarde.",
  "preAuth.company.notAllowed":
    "Tu cuenta de empresa no tiene acceso a esta oficina. Pregunta a tu equipo de IT.",
  "preAuth.company.unknownPerson":
    "Ningún miembro de esta oficina tiene tu cuenta de empresa. Si eres miembro, inicia sesión de otra forma y conecta la cuenta en Ajustes. Si no puedes, o si no eres miembro todavía, pregunta a un propietario de la oficina.",
  "preAuth.company.waiting":
    "Ningún miembro de esta oficina tiene tu cuenta de empresa. Los propietarios de la oficina ya ven que intentaste iniciar sesión. Vuelve a iniciar sesión cuando un propietario te haya dejado entrar. Si ya eres miembro, también puedes iniciar sesión de otra forma y conectar la cuenta en Ajustes.",
  "preAuth.company.noSeat":
    "Esta oficina no tiene plazas libres en su licencia Enterprise. Pregunta a un propietario de la oficina.",
  "preAuth.company.seatRefused":
    "Esta oficina no puede añadir miembros ahora. Pregunta a un propietario de la oficina.",
  "preAuth.company.setUp":
    "El inicio de sesión de empresa no está bien configurado. Avisa a un propietario de la oficina.",
  "preAuth.company.records":
    "La oficina no puede leer sus registros de inicio de sesión. Avisa a un propietario de la oficina.",
  "preAuth.company.notSaved":
    "La oficina no ha podido guardar tu inicio de sesión. Inténtalo de nuevo o avisa a un propietario de la oficina.",
  "preAuth.company.conflictHeading": "Has iniciado sesión como {current}",
  "preAuth.company.conflictBody":
    "Para iniciar sesión como {other}, primero cierra la sesión.",
  "preAuth.login.title": "iniciar sesión",
  "preAuth.login.openInvite":
    "Abre un enlace de invitación para iniciar sesión en este dispositivo.",
  "preAuth.login.alreadySignedIn":
    "¿Ya tienes sesión iniciada en otro sitio? Crea enlaces de invitación para tus otros dispositivos en Ajustes.",
  "preAuth.login.askOwner": "Si no, pídeselo al propietario de la oficina.",
  "preAuth.login.ownerLockedOut":
    "¿Eres el propietario de la oficina y no puedes entrar?",
  "preAuth.login.ownerCommand":
    "Ejecuta esto como root en esta máquina para obtener un enlace de inicio de sesión:",
  "preAuth.login.noOwner": "Esta oficina todavía no tiene propietario.",
  "preAuth.login.claimHere": "Abre {link} para reclamar la propiedad.",
  "preAuth.login.claimHereLink": "la página de inicio de esta oficina",
  "preAuth.login.sshHint":
    "Si quieres llegar a esta oficina desde otra máquina, primero necesitas un túnel SSH (el formulario de reclamación solo es accesible desde loopback). El registro de arranque del servidor indica el comando {command} exacto.",
  "preAuth.claim.intro":
    "Eres la primera persona que reclama esta oficina. Elige un nombre para mostrar; aparecerá junto a todo lo que digas.",
  "preAuth.claim.ogDescription":
    "Reclama la propiedad de una oficina Isomux nueva.",
  "preAuth.claim.errorOwnerExists":
    "Ya existe un propietario de la oficina. Actualiza la página e inicia sesión con un enlace de invitación.",
  "preAuth.claim.errorName":
    "Elige un nombre para mostrar (letras, números, espacios, puntos, guiones, apóstrofos o guiones bajos).",
  "preAuth.claim.keyLabel": "Clave de configuración",
  "preAuth.claim.keyFromFile":
    "El servidor mostró un enlace con esta clave al arrancar. La clave también está en {path} en el servidor.",
  "preAuth.claim.keyFromEnv":
    "Usa el valor de {name} de la configuración de despliegue de esta oficina.",
  "preAuth.claim.keyFromRender":
    "Render la creó al desplegar. Busca {name} en la configuración Environment del servicio.",
  "preAuth.claim.keyFromContainer":
    "Usa el valor de {name} configurado para este contenedor. Con la configuración AWS Compose, está en {file}.",
  "preAuth.claim.errorKey": "Falta la clave de configuración o no es correcta.",
  "preAuth.claim.errorTooManyTries":
    "Demasiadas claves de configuración incorrectas. Inténtalo de nuevo en un minuto.",
  "preAuth.invite.titleAccept": "aceptar invitación",
  "preAuth.invite.heading": "Abre tu invitación de Isomux",
  "preAuth.invite.headingNamed":
    "Abre tu invitación a la oficina Isomux: {office}",
  "preAuth.invite.clickHint":
    "Al pulsar el botón de abajo iniciarás sesión en este dispositivo.",
  "preAuth.invite.accept": "Aceptar y continuar",
  "preAuth.invite.errorName": "Elige un nombre para mostrar.",
  "preAuth.invite.ogTitleAccept": "Isomux - aceptar invitación",
  "preAuth.invite.ogDescriptionSetup":
    "Abre este enlace para reclamar la propiedad de una oficina Isomux.",
  "preAuth.invite.ogDescriptionAccept":
    "Abre este enlace para iniciar sesión en una oficina Isomux en este dispositivo.",
  "preAuth.inApp.title": "Este enlace se abrió dentro de otra app.",
  "preAuth.inApp.once": "Iniciar sesión aquí solo funciona una vez.",
  "preAuth.inApp.steps": "Copia el enlace y ábrelo en tu navegador habitual.",
  "preAuth.inApp.copy": "Copiar enlace",
  "preAuth.inApp.anyway": "Iniciar sesión aquí de todos modos",
  "preAuth.inviteError.heading": "Invitación no disponible",
  "preAuth.inviteError.consumed": "Esta invitación ya se ha usado.",
  "preAuth.inviteError.expired": "Esta invitación ha caducado.",
  "preAuth.inviteError.roleMismatch":
    "Esta invitación no se puede aceptar porque el miembro que ya existe tiene otro rol. Pide a un propietario de la oficina que cree una invitación nueva.",
  "preAuth.inviteError.ownerExists":
    "Ya existe un propietario de la oficina. Las invitaciones iniciales dejan de funcionar cuando la oficina ya está reclamada.",
  "preAuth.inviteError.seatsFull":
    "Esta oficina no tiene plazas libres en su licencia Enterprise. Pregunta a un propietario de la oficina.",
  "preAuth.inviteError.seatRefused":
    "Esta oficina no puede añadir miembros ahora. Pregunta a un propietario de la oficina.",
  "preAuth.inviteError.generic": "Esta invitación ya no es válida.",
  "preAuth.inviteError.askOwner":
    "Pedir al propietario que la vuelva a activar",
  "preAuth.confirmEmail.heading": "Confirma tu correo de inicio de sesión",
  "preAuth.confirmEmail.body":
    "Confirma {address} como correo de inicio de sesión de {member}.",
  "preAuth.confirmEmail.button": "Confirmar",
  "preAuth.confirmEmail.signInButton": "Confirmar e iniciar sesión",
  "preAuth.confirmEmail.doneHeading": "Correo confirmado",
  "preAuth.confirmEmail.done":
    "{address} ya es el correo de inicio de sesión de {member}.",
  "preAuth.confirmEmail.title": "confirmar el correo",
  "preAuth.confirmLinkError.expired": "Enlace de confirmación caducado",
  "preAuth.confirmLinkError.consumed": "Enlace de confirmación ya usado",
  "preAuth.confirmLinkError.notFound":
    "El enlace de confirmación ya no es válido",
  "preAuth.confirmEmail.signInFirstHeading": "Primero inicia sesión",
  "preAuth.confirmEmail.signInFirstBody":
    "Para confirmar {address}, inicia sesión en la oficina y vuelve a abrir este enlace.",
  "preAuth.confirmEmail.conflictHeading": "Este enlace es para otro miembro",
  "preAuth.confirmEmail.conflictBody":
    "Has iniciado sesión como {current}. Abre este enlace en un navegador con la sesión de {invitee} iniciada.",
  "preAuth.inviteRenewal.heading": "Solicitud enviada",
  "preAuth.inviteRenewal.sent":
    "El propietario ha recibido tu solicitud. Cuando vuelva a activar la invitación, abre el mismo enlace otra vez.",
  "preAuth.inviteRenewal.noOwnerHeading": "Solicitud no enviada",
  "preAuth.inviteRenewal.noOwner":
    "Ningún propietario puede responder ahora. Inténtalo más tarde.",
  "preAuth.conflict.heading": "Esta invitación es para otro miembro",
  "preAuth.conflict.body":
    "Has iniciado sesión como {current}. Esta invitación es para {invitee}: ábrela en su dispositivo o en otro perfil del navegador.",
  "preAuth.signOutBlocked.title": "cierre de sesión bloqueado",
  "preAuth.signOutBlocked.heading": "Cierre de sesión bloqueado",
  "preAuth.signOutBlocked.lastOwnerSession":
    "Cierre de sesión rechazado: esta es la última sesión activa de un propietario de la oficina. Crea otra invitación para ti y acéptala en otro dispositivo antes de volver a intentarlo.",
  "demo.banner.short": "Esto es una demo. Consigue tu propia oficina en {site}",
  "demo.banner.long":
    "Esta es una oficina de demostración. Consigue la tuya, con Claude, Codex y otros, en {site}",
  "demo.overview.click": "Haz clic en una sala para abrirla",
  "demo.overview.tap": "Toca una sala para abrirla",
  "demo.reply":
    "Esto es una demo: tu mensaje no se ha enviado a Claude. Para usar Isomux de verdad, sigue las instrucciones de instalación en [isomux.com](https://isomux.com).",
  "demo.receptionistReply":
    "Bienvenidos al vestíbulo. En una oficina real respondo preguntas sobre Isomux y sobre esta oficina. Esto es una demo, así que no se ha enviado nada a un modelo.",
  "notifications.devices": "Dispositivos",
  "notifications.whatRings": "Qué suena en ellos",
  "notifications.whatRingsTheirs": "Qué suena en los dispositivos de {member}",
  "notifications.off": "Desactivado",
  "notifications.once": "Solo la primera mientras no estás",
  "notifications.onceTheirs": "Solo la primera mientras no está",
  "notifications.pages": "Avisos",
  "notifications.pagesHint": "Un agente o la oficina te necesita ahora.",
  "notifications.pagesHintTheirs":
    "Un agente o la oficina necesita a esta persona ahora.",
  "notifications.repeatEvery": "Repetir cada {count} min",
  "notifications.repeatHourly": "Repetir cada hora",
  "notifications.repeatEveryHours": "Repetir cada {count} horas",
  "notifications.repeatNever": "No repetir",
  "notifications.discord": "También a Discord",
  "notifications.discordSetUp": "Configurar",
  "notifications.discordChange": "Cambiar",
  "notifications.discordLocked": "Un propietario puede configurarlo.",
  "notifications.discordLockedOn":
    "Configurado. Un propietario puede cambiarlo.",
  "notifications.asks": "Peticiones de la bandeja de entrada",
  "notifications.asksHint":
    "Un agente te pide algo o espera tu permiso. Suena a los 2 minutos, si no lo has visto.",
  "notifications.asksHintTheirs":
    "Un agente le pide algo o espera su permiso. Suena a los 2 minutos, si no lo ha visto.",
  "notifications.asksEvery": "Cada petición",
  "notifications.asksUrgent": "Solo peticiones P0 y preguntas de permiso",
  "notifications.asksThen":
    "Después, silencio hasta que abras la bandeja de entrada, 4 horas como máximo. Las peticiones P0 siempre suenan.",
  "notifications.asksThenTheirs":
    "Después, silencio hasta que abra la bandeja de entrada, 4 horas como máximo. Las peticiones P0 siempre suenan.",
  "notifications.messages": "Mensajes de miembros",
  "notifications.messagesHint": "Chats 1:1.",
  "notifications.messagesEvery": "Cada mensaje",
  "notifications.messagesThen":
    "Después, silencio hasta que abras el chat, 4 horas como máximo.",
  "notifications.answers": "Respuestas de los agentes",
  "notifications.answersHint":
    "A tus propios mensajes. En silencio mientras usas ese chat.",
  "notifications.answersEvery": "Cada respuesta",
  "notifications.answersThen":
    "Después, silencio hasta que abras Isomux, 4 horas como máximo.",
  "notifications.answersRooms":
    "Cada interruptor es el nivel Push de la sala en Salas.",
  "pager.settings.webhook": "URL del webhook",
  "pager.settings.webhookHint":
    "En Discord: ajustes del canal → Integraciones → Webhooks → Nuevo webhook → Copiar URL del webhook.",
  "pager.settings.webhookNone": "No configurado.",
  "pager.settings.webhookRemove": "Quitar webhook",
  "pager.settings.userId": "ID de usuario",
  "pager.settings.userIdHint":
    "Los avisos te mencionan para que Discord te notifique. En Discord: Ajustes de usuario → Avanzado → Modo desarrollador, y luego haz clic derecho en tu nombre (mantén pulsado en el móvil) → Copiar ID de usuario.",
  "pager.settings.userIdHintTheirs":
    "Los avisos mencionan a {member} para que Discord le notifique. En Discord: Ajustes de usuario → Avanzado → Modo desarrollador, y luego haz clic derecho en el nombre de {member} (mantén pulsado en el móvil) → Copiar ID de usuario.",
  "pager.settings.phoneHint":
    "En tu móvil, deja activadas las notificaciones de Discord para este servidor, al menos para las @menciones.",
  "pager.settings.webhookSaved": "Guardada",
  "pager.settings.saved": "Guardado.",
  "pager.settings.loadFailed":
    "No se pudieron cargar los ajustes de notificaciones.",
  "pager.settings.test": "Enviar aviso de prueba",
  "pager.settings.testSent": "Aviso de prueba enviado.",
  "pager.settings.testFailed": "Aviso de prueba no enviado: {reason}.",
  "pager.failure.noWebhook": "Discord no configurado",
  "pager.failure.http4xx": "Discord rechazó el aviso",
  "pager.failure.http5xx": "error de Discord",
  "pager.failure.rateLimited": "límite de frecuencia de Discord",
  "pager.failure.network": "no se pudo contactar con Discord",
  "pager.discord.stillOpen": "Sigue abierto: {title}",
  "pager.discord.resolved": "Resuelto: {title}",
  "pager.discord.test": "Aviso de prueba de Isomux.",
  "sidebar.label": "Salas y agentes",
  "sidebar.office": "Oficina",
  "sidebar.newAgentIn": "Nuevo agente en {room}",
  "sidebar.newAgentInBack": "Nuevo agente en la trastienda de {room}",
  "sidebar.hide": "Ocultar la barra lateral",
  "sidebar.show": "Mostrar la barra lateral",
  "sidebar.pinned": "Fijados",
  "sidebar.recent": "Recientes",
  "sidebar.pin": "Fijar en la barra lateral",
  "sidebar.unpin": "Quitar de la barra lateral",
  "sidebar.showRoom": "Mostrar la sala",
  "sidebar.roomSettings": "Ajustes de la sala",
  "sidebar.officeSettings": "Ajustes de la oficina",
  "sidebar.agentSettings": "Ajustes del agente",
  "sidebar.search": "Buscar agentes y miembros",
  "sidebar.searchNone": "Sin coincidencias",
  "appShare.title": "Compartir con un agente",
  "appShare.search": "Buscar agentes",
  "appShare.noAgents": "No hay ningún agente al que puedas escribir",
  "sidebar.resize":
    "Arrastra para cambiar el ancho. Doble clic para restablecerlo.",
  "nav.inbox": "Bandeja de entrada",
  "nav.inboxShortcut": "Bandeja de entrada (i)",
  "nav.inboxOpenCount.one": "Bandeja de entrada (i): {count} pendiente",
  "nav.inboxOpenCount.other": "Bandeja de entrada (i): {count} pendientes",
  "pager.delivery.failed": "Falló el último envío: {reason}",
  "apiCall.pagerSettings.read": "Leer los ajustes de avisos",
  "apiCall.pagerSettings.save": "Guardar los ajustes de avisos",
  "apiCall.pagerSettings.test": "Enviar aviso de prueba",
  "apiCall.voice.status": "Leer el estado de la clave de voz",
  "apiCall.voice.transcribe": "Transcribir una grabación",
  "apiCall.voice.speak": "Leer un texto en voz alta",
  "apiCall.memberVoice.read": "Leer los ajustes de voz",
  "apiCall.memberVoice.save": "Guardar los ajustes de voz",
  "apiCall.officeVoice.read": "Leer la voz predeterminada de la oficina",
  "apiCall.officeVoice.save": "Guardar la voz predeterminada de la oficina",
  "push.test": "Notificación de prueba de Isomux.",
  "push.turnEnd.title": "{agent} ha terminado",
  "push.permission.title": "{agent} espera tu permiso",
  "push.ask.more": "+{count} más",
  "push.settings.switch": "Notificaciones en este dispositivo",
  "push.settings.test": "Enviar notificación de prueba",
  "push.settings.testSent": "Notificación de prueba enviada.",
  "push.settings.testFailed":
    "No se envió la notificación de prueba: {reason}.",
  "push.settings.iosInstall":
    "En iPhone y iPad, añade Isomux a la pantalla de inicio y ábrelo desde allí.",
  "push.settings.unsupported":
    "Este navegador no puede mostrar notificaciones push.",
  "push.settings.blocked":
    "Las notificaciones de Isomux están bloqueadas en los ajustes de este navegador.",
  "push.settings.blockedInApp":
    "Las notificaciones de Isomux están desactivadas en los ajustes de este teléfono.",
  "push.settings.noGoogle":
    "Este teléfono no tiene los servicios de Google Play, que las notificaciones necesitan.",
  "push.settings.noAnswer": "Google no ha respondido. Inténtalo de nuevo.",
  "push.settings.refused":
    "Google ha rechazado las notificaciones para esta app. Prueba con Chrome en este teléfono.",
  "push.settings.failed":
    "No se pudieron cambiar las notificaciones de este dispositivo.",
  "push.settings.thisDevice": "este dispositivo",
  "push.settings.inApp": "{device} (app)",
  "push.settings.inBrowser": "{device} (navegador)",
  "push.settings.turnOff": "Desactivar",
  "push.settings.twice":
    "Si es este teléfono, cada notificación suena dos veces.",
  "push.settings.addDevice":
    "Para añadir un dispositivo, abre esta página en él.",
  "push.settings.unnamed": "Dispositivo sin nombre",
  "push.failure.gone": "la suscripción ha caducado",
  "push.failure.rejected": "el servicio push la rechazó",
  "push.failure.unreachable": "no se puede contactar con el servicio push",
  "apiCall.pushDevices.list": "Listar dispositivos de notificaciones",
  "apiCall.pushDevices.add": "Activar notificaciones del dispositivo",
  "apiCall.pushDevices.remove": "Eliminar dispositivo de notificaciones",
  "apiCall.pushDevices.test": "Enviar notificación de prueba",
  "common.skills": "Habilidades",
  "skills.engine": "Motor",
  "skills.search": "Buscar habilidades",
  "skills.new": "Nueva habilidad",
  "skills.group.user": "Habilidades del usuario",
  "skills.group.project": "Habilidades del proyecto",
  "skills.group.plugin": "Habilidades de plugins",
  "skills.group.isomux": "Incluidas en Isomux",
  "skills.source.user": "Usuario",
  "skills.source.project": "Proyecto",
  "skills.source.plugin": "Plugin",
  "skills.source.isomux": "Incluida",
  "skills.readOnly": "Solo lectura",
  "skills.readOnly.isomux": "Incluida en Isomux. Solo lectura.",
  "skills.readOnly.plugin": "Instalada por el plugin {plugin}. Solo lectura.",
  "skills.uses.one": "{count} uso",
  "skills.uses.other": "{count} usos",
  "skills.noDescription": "Sin descripción.",
  "skills.notUsed": "No se ejecuta",
  "skills.shadowed":
    "No se ejecuta en {engine}. Primero va una habilidad con el mismo nombre:",
  "skills.field.project": "Proyecto",
  "skills.field.alias": "También se ejecuta como",
  "skills.field.engines": "Funciona en",
  "skills.delete.title": "¿Eliminar /{name}?",
  "skills.delete.folder":
    "Se eliminará la carpeta de la habilidad, incluidos sus scripts y recursos. Se eliminan los enlaces, pero se conservan sus destinos.",
  "skills.delete.command":
    "Se eliminará el archivo del comando. Si es un enlace, se conservará su destino.",
  "skills.delete.stale":
    "El archivo ha cambiado. Vuelve a abrirlo antes de eliminarlo.",
  "skills.delete.failed": "No se pudo eliminar la habilidad.",
  "apiCall.skills.delete": "Eliminar una habilidad",
  "skills.commands": "Comandos",
  "skills.commands.note":
    "Estos comandos vienen integrados; no son habilidades.",
  "skills.commands.search": "Buscar comandos",
  "skills.allAgents": "Todos los agentes",
  "skills.invalid.frontmatter":
    "Empieza el archivo con metadatos YAML entre líneas ---.",
  "skills.invalid.unclosed": "Cierra los metadatos YAML con una línea ---.",
  "skills.invalid.yaml": "Los metadatos contienen YAML no válido.",
  "skills.invalid.mapping": "Los metadatos deben contener campos YAML.",
  "skills.invalid.name": "Añade un campo name con un valor de texto no vacío.",
  "skills.invalid.description":
    "Añade un campo description con un valor de texto no vacío.",
  "skills.view.source": "SKILL.md",
  "skills.view.preview": "Vista previa",
  "skills.select": "Elige una habilidad para leer su SKILL.md.",
  "skills.empty": "No hay habilidades que coincidan.",
  "skills.backToList": "Todas las habilidades",
  "skills.loadFailed": "No se pudieron cargar las habilidades.",
  "skills.readFailed": "No se pudo leer esta habilidad.",
  "skills.saveStale":
    "No se guardó: el archivo cambió en el disco después de que lo abrieras. Copia tu edición y recarga.",
  "skills.saveDeleted": "No se guardó: el archivo se borró del disco.",
  "skills.reload": "Recargar",
  "skills.create.title": "Nueva habilidad",
  "skills.create.nameHint": "Minúsculas, dígitos y guiones.",
  "skills.create.invalidName":
    "Usa minúsculas, dígitos y guiones sueltos, hasta 64 caracteres.",
  "skills.create.description": "Descripción",
  "skills.create.descriptionHint":
    "Una línea. Los agentes la leen para decidir cuándo usar la habilidad.",
  "skills.create.invalidDescription":
    "Escribe la descripción en una línea, hasta 1024 caracteres.",
  "skills.create.instructions": "Instrucciones",
  "skills.create.instructionsPlaceholder":
    "Lo que hace el agente cuando alguien ejecuta esta habilidad.",
  "skills.create.agentHint":
    "Puedes pedir a tus agentes que creen habilidades para ti.",
  "skills.create.allAgents": "Todos los agentes pueden usar esta habilidad.",
  "skills.create.where": "Se guarda como {path}",
  "skills.create.exists": "Ya existe una habilidad con este nombre.",
  "skills.create.failed": "No se pudo crear la habilidad.",
  "skills.create.submit": "Crear",
  "apiCall.skills.list": "Listar habilidades",
  "apiCall.skills.read": "Leer una habilidad",
  "apiCall.skills.save": "Guardar una habilidad",
  "apiCall.skills.create": "Crear una habilidad",
  "appWidget.appChanged": "La app cambió",
  "appWidget.reload": "Recargar",
  "appWidget.title": "Chat con {agentName}",
  "appWidget.notice": "Compartido con los miembros de la sala del agente.",
  "appWidget.windowsHint":
    "Para compartir una captura de pantalla: pulsa Win+Shift+S y luego pégala aquí.",
  "appWidget.macHint":
    "Para compartir una captura de pantalla: pulsa Shift+Command+4 y luego arrástrala aquí.",
  "appWidget.genericHint":
    "Para compartir una captura de pantalla: haz una y luego pégala o adjúntala aquí.",
  "appWidget.attach": "Adjuntar imagen",
  "appWidget.direct": "Abrir sin el chat",
  "appWidget.openFullChat": "Abrir el chat completo",
  "appWidget.backToOffice": "Volver a la oficina",
  "appWidget.unavailable": "El chat no está disponible.",
  "appWidget.install": "Instalar como app",
  "appWidget.installInBrowser":
    "Para instalarla, abre esta página en tu navegador.",
  "appWidget.copyLink": "Copiar enlace",
  "appWidget.getSignInLink": "Obtener un enlace de inicio de sesión",
  "appWidget.installSteps.safari":
    "Toca Compartir {share} en la barra de herramientas o en la barra de direcciones (puede estar en {more}) y luego Añadir a pantalla de inicio {add}. Si no la ves, desplázate hacia abajo o toca Ver más.",
  "appWidget.installSteps.chrome":
    "Toca Compartir {share} a la derecha de la barra de direcciones y luego Añadir a pantalla de inicio {add}. Si no la ves, desplázate hacia abajo o toca Editar acciones.",
  "appWidget.installSteps.menu":
    "En el menú del navegador, toca Compartir {share} y luego Añadir a pantalla de inicio {add}. Si no la ves, desplázate hacia abajo o toca Editar acciones.",
  "appWidget.installConfirm": "Instalar {appName}",
  "officeInstall.notice": "Isomux funciona mejor como app.",
  "officeInstall.noticeSteps": "Isomux funciona mejor como app. {steps}",
  "officeInstall.install": "Instalar",
  "mobile.addressLabel": "Dirección de tu oficina o enlace de inicio de sesión",
  "mobile.continue": "Continuar",
  "mobile.scan": "Escanear un código QR",
  "mobile.scan.where":
    "Escanea el código que tu oficina muestra en otro dispositivo, en Ajustes → Tú → Nuevo dispositivo.",
  "mobile.scan.noCamera":
    "Isomux no puede usar la cámara. Permítela en los ajustes del teléfono, o cancela y escribe la dirección.",
  "mobile.demo": "Ver una oficina de demostración",
  "mobile.demo.close": "Salir de la demostración",
  "mobile.looking": "Buscando la oficina…",
  "mobile.cancel": "Cancelar",
  "mobile.open": "Abrir",
  "mobile.opening": "Abriendo…",
  "mobile.otherOffice": "Usar otra dirección",
  "mobile.offices": "Oficinas",
  "mobile.call.leave": "¿Colgar y salir?",
  "mobile.call.end": "Colgar",
  "mobile.call.channel": "Llamadas",
  "mobile.push.ask": "¿Mostrar las notificaciones de {address}?",
  "mobile.push.allow": "Permitir",
  "mobile.push.channel": "Mensajes",
  "mobile.push.unreadable": "Mensaje nuevo en Isomux",
  "mobile.push.nothing": "Nada nuevo en Isomux",
  "mobile.push.more": "Mensajes nuevos en Isomux: {count}",
  "mobile.push.reopen": "Abre Isomux para seguir recibiendo notificaciones",
  "mobile.share.copying": "Preparando…",
  "mobile.share.office": "Elige una oficina",
  "mobile.share.failed":
    "Isomux no ha recibido lo que has compartido. Guárdalo como archivo en este teléfono y comparte el archivo.",
  "mobile.share.many": "Puedes compartir hasta {count} archivos a la vez.",
  "mobile.share.tooOld":
    "Esta oficina usa una versión anterior de Isomux que no puede recibir lo que compartes. Pide al propietario de la oficina que la actualice y vuelve a compartirlo.",
  "mobile.share.waits": "Lo que has compartido irá a la oficina que abras.",
  "mobile.share.openApp":
    "Aún no se ha enviado. Abre Isomux para elegir el agente.",
  "mobile.file.saving": "Guardando en Descargas…",
  "mobile.file.saved": "Guardado en Descargas.",
  "mobile.file.failed":
    "Archivo no guardado. Comprueba la conexión y el espacio libre.",
  "mobile.company.address":
    "El inicio de sesión con cuenta de empresa solo funciona en {address}. Toca Añadir una oficina en tu lista de oficinas, introduce esa dirección e inicia sesión allí.",
  "mobile.attach.photo": "Hacer una foto",
  "mobile.attach.file": "Elegir un archivo",
  "mobile.attach.noCamera":
    "Isomux no puede usar la cámara. Permítela en los ajustes del teléfono.",
  "mobile.addOffice": "Añadir una oficina",
  "mobile.remove": "Quitar",
  "mobile.removeAsk": "¿Quitar esta oficina?",
  "mobile.removeSignsOut": "Se cerrará tu sesión en este teléfono.",
  "mobile.error.notRemoved":
    "No se ha quitado esta oficina. Inténtalo de nuevo.",
  "mobile.error.invalid":
    "Escribe la dirección de una oficina, como office.example.com.",
  "mobile.error.needsHttps": "Usa una dirección que empiece por https://.",
  "mobile.error.notOffice":
    "No hay ninguna oficina de Isomux en esa dirección.",
  "mobile.error.unreachable":
    "Esa dirección no responde. Si tu oficina está en Tailscale, comprueba que Tailscale esté activado.",
  "mobile.noOffice":
    "¿Aún no tienes oficina? Funciona en tu propio servidor o en el de tu empresa.",
  "mobile.guide": "Crear una en un ordenador con Linux",
  "mobile.privacy": "Política de privacidad",
  "mobile.consent.agree": "Aceptar",
  "mobile.consent.decline": "Ahora no",
  "mobile.consent.office.title": "Quién recibe lo que envías",
  "mobile.consent.office.server":
    "Lo que escribes, dices o envías en una oficina va al servidor de la oficina, no a Isomux LLC. Las personas que gestionan el servidor pueden leerlo.",
  "mobile.consent.office.companies":
    "El servidor lo envía a las empresas de IA que usa la oficina, por ejemplo Anthropic, OpenAI o Google.",
  "mobile.consent.voice.title": "Quién recibe tu voz",
  "mobile.consent.voice.text":
    "En una llamada, el sonido va directamente de este teléfono a Google. Cuando dictas un mensaje con el micrófono integrado del teléfono, puede ir a {company}. Si eliges Google u OpenAI para el micrófono, va al servidor de la oficina, y de ahí a ellos.",
  "mobile.report.title": "Denunciar contenido de IA",
  "mobile.report.about":
    "Esto llega a Isomux, que hace esta app, no a tu oficina. Si quieres una respuesta, añade tu correo electrónico.",
  "mobile.report.label": "¿Qué ha escrito o hecho un agente?",
  "mobile.report.send": "Enviar",
  "mobile.report.sending": "Enviando…",
  "mobile.report.notSent":
    "No se ha enviado. Inténtalo más tarde o escribe a llc@isomux.com.",
  "mobile.report.sent": "Se ha enviado. Gracias.",
  "mobile.report.close": "Cerrar",
};
