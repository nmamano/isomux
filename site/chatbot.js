// Shared chat widget. Loaded by site/index.html (landing chatbot), its Spanish,
// Catalan and Simplified Chinese copies under site/es, site/ca and site/zh, and the per-page docs chatbot
// rendered by scripts/build-docs.ts.
//
// Page-specific context: if `window.__docContext` is set (a string of raw
// markdown for the current docs page), it's sent to /api/chat as
// `pageContext`, which the API appends to the system prompt so the bot can
// answer questions about the current docs page accurately.
//
// The widget's own fixed labels follow the page's `<html lang>`; any other
// value falls back to English. The bot's answers come from /api/chat and are
// not touched here. A starter button is both a label and the message it sends,
// so a translated starter asks its question in that language.
//
// The look is the office's app chat widget (CHAT_PANEL_CSS in
// ui/AppWidgetPage.tsx), copied by hand: the office code needs an office
// session, and this page has none. The character is the lobby Receptionist.

(function () {
  const closeSvg = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>`;

  // The Receptionist: the shapes of ui/office/Character.tsx (its `chat` poses)
  // in the outfit of shared/receptionist-profile.ts. Drawn awake, since the
  // office's idle pose sleeps, and with every pose's arms in the drawing:
  // site/chatbot.css shows the ones that go with data-state and moves them.
  // The page holds two copies, so the drawing has no ids. Its own size and
  // hidden arms are for a page whose chatbot.css is missing: it stays small,
  // in the idle pose.
  const figureArm = (sleeve, forearm, hand, attrs = "") =>
    `<g ${attrs}><path d="${sleeve}" stroke="#000" stroke-opacity=".16" stroke-width="5.8"/><path d="${sleeve}" stroke="#c97b4a" stroke-width="4.8"/><path d="${forearm}" stroke="#000" stroke-opacity=".16" stroke-width="4.8"/><path d="${forearm}" stroke="#e8b48a" stroke-width="3.8"/><g fill="#e8b48a" stroke="#000" stroke-opacity=".12" stroke-width=".5">${hand}</g></g>`;
  const figureHand = (x, y) =>
    `<rect x="${x}" y="${y}" width="4.8" height="4.8" rx="2.4"/>`;
  const figureSvg = `<svg class="chat-figure" data-state="idle" width="34" height="44" viewBox="0 0 52 68" fill="none" stroke-linecap="round" aria-hidden="true">
      <g class="chat-figure-legs"><g fill="#000"><ellipse cx="26" cy="62.6" rx="11.5" ry="2.6" opacity=".1"/><ellipse cx="26" cy="62.6" rx="8.6" ry="1.8" opacity=".14"/></g><path d="M20 50 H32 Q33.6 50 33.6 52 V60 H18.4 V52 Q18.4 50 20 50 Z" fill="#3b4154"/><path d="M26 53.4 V60" stroke="#000" stroke-opacity=".22"/><path d="M17.2 62.4 Q16.8 58.6 21.4 58.6 Q25.3 58.6 25.1 62.4 Z M26.9 62.4 Q26.7 58.6 30.6 58.6 Q35.2 58.6 34.8 62.4 Z" fill="#20232c"/><path d="M18.6 59.8 Q20 59.1 21.6 59.3 M28.4 59.3 Q30 59.1 31.4 59.8" stroke="#fff" stroke-opacity=".2" stroke-width=".7"/></g>
      <rect x="23.4" y="32" width="5.2" height="6.4" rx="2" fill="#e8b48a"/>
      <path d="M16.4 42 Q16.4 36.4 21.6 36.4 H30.4 Q35.6 36.4 35.6 42 L34.9 51.6 Q34.8 53 33.4 53 H18.6 Q17.2 53 17.1 51.6 Z" fill="#c97b4a"/>
      <path d="M22.2 36.4 Q26 40.2 29.8 36.4 Z" fill="#e8b48a" stroke="#000" stroke-opacity=".2" stroke-width=".9" stroke-linejoin="round"/>
      <rect x="23.4" y="34.4" width="5.2" height="2.4" fill="#000" opacity=".14"/>
      <path d="M30.4 36.4 Q35.6 36.4 35.6 42 L34.9 51.6 Q34.8 53 33.4 53 H29.4 Q32.2 45 30.4 36.4 Z" fill="#000" opacity=".12"/>
      <path d="M18.2 40.4 Q18.8 38.2 21 37.8" stroke="#fff" stroke-opacity=".3"/>
      <g transform="translate(26 25)" stroke-width=".8">
        <g fill="#e8b48a"><circle cx="-9.7" cy="1.4" r="2.1"/><circle cx="9.7" cy="1.4" r="2.1"/><circle r="10"/></g>
        <path d="M-10.3 .6 Q-9 1.4 -10 2.6 M10.3 .6 Q9 1.4 10 2.6" stroke="#000" stroke-opacity=".2" stroke-width=".7"/>
        <path d="M9.4 3.4 Q8 9.4 0 10 Q6 8.6 9.4 3.4 Z M-9.4 3.4 Q-8 9.4 0 10 Q-6 8.6 -9.4 3.4 Z" fill="#000" opacity=".1"/>
        <path d="M-5.6 -2.6 Q-4 -3.4 -2.5 -2.7 M2.5 -2.7 Q4 -3.4 5.6 -2.6" stroke="#2e2a33" stroke-opacity=".6"/>
        <g fill="#ff5f73" opacity=".24"><ellipse cx="-6.4" cy="4.5" rx="2" ry="1.25"/><ellipse cx="6.4" cy="4.5" rx="2" ry="1.25"/></g>
        <ellipse cy="-12" rx="5" ry="4.5" fill="#3b2a20"/>
        <path d="M-3 -14 Q1 -17 3 -12" stroke="#fff" stroke-opacity=".16"/>
        <path d="M-10 0 Q-12 -10 -3 -11 Q7 -14 10 -5 L10 0 L8 -3 Q4 -3 2 -7 Q-2 -2 -8 -3 Z" fill="#3b2a20"/>
        <path d="M-7 -7 Q-3 -11 2 -9" stroke="#fff" stroke-opacity=".13"/>
        <g stroke="#40505d" stroke-width="1"><rect x="-8.5" y="-2" width="7" height="6" rx="2.3"/><rect x="1.5" y="-2" width="7" height="6" rx="2.3"/><path d="M-1.5 0 Q0 -1 1.5 0 M-10 -1 L-8.5 0 M8.5 0 L10 -1"/><path d="M-7 -1 H-5 M3 -1 H5" stroke="#fff" stroke-opacity=".5" stroke-width=".7"/></g>
        <g class="chat-figure-eyes"><g fill="#2e2a33"><ellipse cx="-4" cy="1" rx="1.55" ry="1.95"/><ellipse cx="4" cy="1" rx="1.55" ry="1.95"/></g><g fill="#fff"><circle cx="-3.45" cy=".3" r=".6"/><circle cx="4.55" cy=".3" r=".6"/></g></g>
        <path d="M-2.8 5 Q0 7.6 2.8 5" stroke="#2e2a33" stroke-width=".95"/>
      </g>
      <g class="chat-figure-rest">${figureArm("M18.3 39.6 L15.5 44.6", "M15.5 44.6 L15.2 50", figureHand(12.8, 47.6))}${figureArm("M33.7 39.6 L36.5 44.6", "M36.5 44.6 L36.8 50", figureHand(34.4, 47.6), 'class="chat-figure-right"')}</g>
      ${figureArm("M34.6 39.6 L36 31.5", "M36 31.5 V22.4", '<circle cx="33.1" cy="23.3" r="1.35"/><rect x="33" y="18.8" width="6" height="7.2" rx="3"/>', 'class="chat-figure-wave" display="none"')}
      <g class="chat-figure-typing" display="none"><g>${figureArm("M18.3 39.6 L15.6 45", "M15.6 45 L19.4 47.6", figureHand(17, 45.2), 'class="chat-figure-hand"')}${figureArm("M33.7 39.6 L36.4 45", "M36.4 45 L32.6 47.6", figureHand(30.2, 45.2), 'class="chat-figure-hand"')}</g><rect x="17" y="41" width="18" height="11.4" rx="1.6" fill="#35404d" stroke="#84909c" stroke-width=".6"/><circle cx="26" cy="46.6" r="1.5" fill="#9fd8ff"/></g>
    </svg>`;

  // Read embedded page context once at load. Docs pages set
  // window.__docContext to the raw markdown for the current page; the
  // landing has no such variable and pageContext stays empty.
  const pageContext =
    typeof window.__docContext === "string" ? window.__docContext.trim() : "";
  // Which page kind /api/chat is told about. A language copy of a page lives
  // under its own directory (site/es, site/ca, site/zh), so the prefix comes off before
  // the classification: /es/hosted is the hosted page, not the landing. Keep
  // the codes in step with SUPPORTED_LANGUAGES in shared/languages.ts; English
  // has no prefix.
  const LANGUAGE_PREFIX = /^\/(?:es|ca|zh)(?=\/|$)/;
  const pagePath = window.location.pathname.replace(LANGUAGE_PREFIX, "");
  const page = pagePath.startsWith("/hosted") ? "hosted" : "main";

  const LABELS = {
    en: {
      pageStarters: [
        "Summarize this page",
        "What's not covered here?",
        "How does this relate to the rest of Isomux?",
        "What is Isomux?",
      ],
      starters: [
        "What is Isomux?",
        "How do I get started?",
        "What features does it have?",
        "Does it work on mobile?",
      ],
      pageIntro: "Ask me about this page or Isomux!",
      intro: "Ask me anything about Isomux!",
      launcher: "Ask about Isomux",
      name: "Receptionist",
      send: "Send",
      close: "Close",
      placeholder: "Type a message...",
      powered: "Powered by Claude",
      dailyLimit:
        "I've reached my limit of answers for today. You can find most answers in the [docs](https://isomux.com/docs).",
      noCredits: "The chatbot has run out of credits. Please try again later!",
      failed: "Something went wrong. Please try again.",
    },
    es: {
      pageStarters: [
        "Resume esta página",
        "¿Qué no cubre?",
        "¿Cómo encaja esto en el resto de Isomux?",
        "¿Qué es Isomux?",
      ],
      starters: [
        "¿Qué es Isomux?",
        "¿Cómo empiezo?",
        "¿Qué funciones tiene?",
        "¿Funciona en el móvil?",
      ],
      pageIntro: "¡Pregúntame sobre esta página o sobre Isomux!",
      intro: "¡Pregúntame lo que quieras sobre Isomux!",
      launcher: "Pregunta sobre Isomux",
      name: "Recepcionista",
      send: "Enviar",
      close: "Cerrar",
      placeholder: "Escribe un mensaje...",
      powered: "Funciona con Claude",
      dailyLimit:
        "He llegado a mi límite de respuestas por hoy. Encontrarás casi todas las respuestas en la [documentación](https://isomux.com/docs).",
      noCredits: "El chatbot se ha quedado sin crédito. ¡Inténtalo más tarde!",
      failed: "Algo ha ido mal. Inténtalo otra vez.",
    },
    zh: {
      pageStarters: [
        "总结此页面",
        "这里没有介绍哪些内容？",
        "这与 Isomux 的其他部分有什么关系？",
        "Isomux 是什么？",
      ],
      starters: [
        "Isomux 是什么？",
        "如何开始使用？",
        "有哪些功能？",
        "可以在手机上使用吗？",
      ],
      pageIntro: "可以向我询问此页面或 Isomux！",
      intro: "可以向我询问任何 Isomux 问题！",
      launcher: "询问 Isomux",
      name: "接待员",
      send: "发送",
      close: "关闭",
      placeholder: "输入消息…",
      powered: "由 Claude 提供支持",
      dailyLimit:
        "我今天的回答次数已达上限。大多数答案都可以在[文档](https://isomux.com/docs)中找到。",
      noCredits: "聊天机器人的额度已用完。请稍后重试！",
      failed: "出现错误。请重试。",
    },
    ca: {
      pageStarters: [
        "Resumeix aquesta pàgina",
        "Què no cobreix?",
        "Com encaixa això amb la resta d'Isomux?",
        "Què és Isomux?",
      ],
      starters: [
        "Què és Isomux?",
        "Com començo?",
        "Quines funcions té?",
        "Funciona al mòbil?",
      ],
      pageIntro: "Pregunta'm sobre aquesta pàgina o sobre Isomux!",
      intro: "Pregunta'm el que vulguis sobre Isomux!",
      launcher: "Pregunta sobre Isomux",
      name: "Recepcionista",
      send: "Envia",
      close: "Tanca",
      placeholder: "Escriu un missatge...",
      powered: "Funciona amb Claude",
      dailyLimit:
        "He arribat al meu límit de respostes per avui. Trobaràs gairebé totes les respostes a la [documentació](https://isomux.com/docs).",
      noCredits:
        "El chatbot s'ha quedat sense crèdit. Torna-ho a provar més tard!",
      failed: "Alguna cosa ha anat malament. Torna-ho a provar.",
    },
  };
  const L = LABELS[document.documentElement.lang] || LABELS.en;

  const starters = pageContext ? L.pageStarters : L.starters;

  // One id per page load, which is also the life of `messages`. /api/chat
  // puts it in its log posts, so the posts of one conversation group together.
  const conversationId = Array.from(
    crypto.getRandomValues(new Uint8Array(16)),
    (b) => (b % 36).toString(36),
  ).join("");

  // What /api/chat accepts in one request (CHAT_LIMITS in api/chat.ts; keep
  // the numbers in step).
  const MAX_MESSAGES = 41;
  const MAX_MESSAGE_CHARS = 16000;
  const MAX_TOTAL_CHARS = 48000;

  const messages = [];
  // One answer at a time: "waiting" from the send to the first text, then
  // "streaming" until the answer ends or fails.
  let state = "idle";

  const container = document.getElementById("chat-widget");

  function formatText(text) {
    // The answer is model output: escape all of it, and link only http(s)
    // URLs. Code and finished links wait in \x00 placeholders, so no later
    // step reaches into them; a URL never takes in a placeholder, and a NUL
    // in the answer is removed so it cannot read as one.
    const blocks = [];
    const inlines = [];
    const links = [];
    const emph = (s) =>
      s
        .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
        .replace(/\*([^*]+)\*/g, "<em>$1</em>");
    text = text.replace(/\x00/g, "");
    text = text.replace(
      /```[^\n`]*\n?([\s\S]*?)```/g,
      (_, code) => `\x00B${blocks.push(code) - 1}\x00`,
    );
    text = text.replace(
      /`([^`\n]+)`/g,
      (_, code) => `\x00I${inlines.push(code) - 1}\x00`,
    );
    text = escHtml(text).replace(
      /\[([^\]]+)\]\((https?:\/\/[^\s)\x00]+)\)/g,
      (_, label, url) =>
        `\x00L${
          links.push(
            `<a href="${url}" target="_blank" rel="noopener">${emph(label)}</a>`,
          ) - 1
        }\x00`,
    );
    // A bare URL stops at an escaped quote or angle bracket.
    text = emph(text).replace(
      /(^|[^"'>])(https?:\/\/(?:(?!&(?:quot|#39|lt|gt);)[^\s<)\x00])+)/g,
      '$1<a href="$2" target="_blank" rel="noopener">$2</a>',
    );
    text = text.replace(/\x00L(\d+)\x00/g, (_, i) => links[+i]);
    // The block brings its own space, so the line breaks around it go.
    text = text.replace(
      /\n{0,2}\x00B(\d+)\x00\n{0,2}/g,
      (_, i) => `<pre><code>${esc(blocks[+i].replace(/\n$/, ""))}</code></pre>`,
    );
    text = text.replace(
      /\x00I(\d+)\x00/g,
      (_, i) => `<code>${esc(inlines[+i])}</code>`,
    );
    return text;
  }

  function esc(s) {
    const d = document.createElement("div");
    d.textContent = s;
    return d.innerHTML;
  }

  // Safe in text and in a quoted attribute.
  function escHtml(s) {
    return s
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  // Cut to the per-message cap, never between the halves of a surrogate pair.
  function cut(text) {
    if (text.length <= MAX_MESSAGE_CHARS) return text;
    const code = text.charCodeAt(MAX_MESSAGE_CHARS - 1);
    const end =
      code >= 0xd800 && code <= 0xdbff
        ? MAX_MESSAGE_CHARS - 1
        : MAX_MESSAGE_CHARS;
    return text.slice(0, end);
  }

  // The turns sent with the visitor's new one: answered exchanges only (no
  // failed or empty answer, nor the question it answered), the most recent
  // that fit under the caps.
  function requestMessages() {
    const newTurn = messages[messages.length - 1];
    const exchanges = [];
    for (let i = 0; i < messages.length - 2; i++) {
      const answer = messages[i + 1];
      if (
        messages[i].role === "user" &&
        answer.role === "assistant" &&
        !answer.error &&
        answer.content.trim()
      ) {
        exchanges.push([
          { role: "user", content: cut(messages[i].content) },
          { role: "assistant", content: cut(answer.content) },
        ]);
      }
    }
    const sent = [{ role: "user", content: cut(newTurn.content) }];
    let total = sent[0].content.length;
    for (let i = exchanges.length - 1; i >= 0; i--) {
      const size =
        exchanges[i][0].content.length + exchanges[i][1].content.length;
      if (sent.length + 2 > MAX_MESSAGES || total + size > MAX_TOTAL_CHARS)
        break;
      sent.unshift(...exchanges[i]);
      total += size;
    }
    return sent;
  }

  if (!container) return;

  // Built once: an answer changes only its own message and the state, so the
  // visitor's draft, focus and selection stay as they are.
  container.innerHTML = `
      <button type="button" class="chat-btn" aria-label="${L.launcher}" title="${L.launcher}" aria-expanded="false" aria-controls="chat-panel"><span class="chat-btn-figure">${figureSvg}</span></button>
      <div class="chat-panel" id="chat-panel" role="dialog" aria-label="${L.name}" hidden>
        <div class="chat-header">
          ${figureSvg}
          <div class="chat-header-left">${L.name}</div>
          <button type="button" class="chat-close" aria-label="${L.close}" title="${L.close}">${closeSvg}</button>
        </div>
        <div class="chat-messages" role="log">
          <div class="chat-starters">
            <p>${pageContext ? L.pageIntro : L.intro}</p>
            ${starters.map((q, i) => `<button type="button" class="chat-starter-btn" onclick="window.__chatStarter(${i})">${esc(q)}</button>`).join("")}
          </div>
        </div>
        <form class="chat-form">
          <textarea class="chat-input" id="chat-input" rows="2" placeholder="${L.placeholder}" aria-label="${L.placeholder}" maxlength="${MAX_MESSAGE_CHARS}" enterkeyhint="send" autocomplete="off"></textarea>
          <div class="chat-actions">
            <span class="chat-powered">${L.powered}</span>
            <button type="submit" class="chat-send">${L.send}</button>
          </div>
        </form>
      </div>`;

  const launcher = container.querySelector(".chat-btn");
  const panel = container.querySelector(".chat-panel");
  const log = container.querySelector(".chat-messages");
  const input = container.querySelector(".chat-input");
  const sendButton = container.querySelector(".chat-send");
  const figures = container.querySelectorAll(".chat-figure");
  const dots = document.createElement("div");
  dots.className = "chat-loading";
  dots.innerHTML = "<span></span><span></span><span></span>";

  function setState(next) {
    state = next;
    for (const figure of figures)
      figure.dataset.state = state === "idle" ? "idle" : "answering";
    sendButton.disabled = state !== "idle";
    // A screen reader reads the answer when it is whole.
    log.setAttribute("aria-busy", String(state !== "idle"));
    if (state === "waiting") log.append(dots);
    else dots.remove();
  }

  function scrollToEnd() {
    log.scrollTop = log.scrollHeight;
  }

  /** Change the list; the end stays in view when the visitor is near it. */
  function followEnd(change) {
    const near = log.scrollHeight - log.scrollTop - log.clientHeight < 50;
    change();
    if (near) scrollToEnd();
  }

  function addMessage(message) {
    messages.push(message);
    const el = document.createElement("div");
    const user = message.role === "user";
    el.className = `chat-msg chat-msg-${user ? "user" : "bot"}`;
    if (user) el.textContent = message.content;
    else el.innerHTML = formatText(message.content);
    log.append(el);
    return el;
  }

  /** Start a send; false when it is refused, and the text stays the caller's. */
  function sendMessage(text) {
    if (!text.trim() || state !== "idle") return false;
    log.querySelector(".chat-starters")?.remove();
    addMessage({ role: "user", content: text });
    setState("waiting");
    scrollToEnd();
    void receiveAnswer();
    return true;
  }

  async function receiveAnswer() {
    try {
      const body = {
        messages: requestMessages(),
        page,
        conversationId,
      };
      if (pageContext) body.pageContext = pageContext;

      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        // Covers the whole answer, which the server stops at 45 s
        // (CHAT_UPSTREAM in api/chat.ts). A browser without it has no limit.
        signal: AbortSignal.timeout?.(60_000),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw Object.assign(
          new Error(err.error?.message || err.error || "Request failed"),
          { code: err.error?.code },
        );
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      const answer = { role: "assistant", content: "" };
      let answerEl = null;

      let buffer = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";
        for (const line of lines) {
          if (!line.startsWith("data: ")) continue;
          const data = line.slice(6);
          if (data === "[DONE]") break;
          let parsed;
          try {
            parsed = JSON.parse(data);
          } catch {
            continue;
          }
          if (parsed.error) throw new Error(parsed.error);
          if (!parsed.text) continue;
          answer.content += parsed.text;
          if (!answer.content.trim()) continue;
          followEnd(() => {
            if (answerEl) answerEl.innerHTML = formatText(answer.content);
            else {
              setState("streaming");
              answerEl = addMessage(answer);
            }
          });
        }
      }
      if (!answerEl) throw new Error("Empty answer");
      setState("idle");
    } catch (err) {
      const errorText =
        err.code === "daily_limit_reached"
          ? L.dailyLimit
          : err.message?.includes("credit") || err.message?.includes("balance")
            ? L.noCredits
            : L.failed;
      followEnd(() => {
        setState("idle");
        addMessage({ role: "assistant", content: errorText, error: true });
      });
    }
  }

  // --- Open and close ---
  const phone = window.matchMedia("(max-width: 600px), (max-height: 500px)");
  const finePointer = window.matchMedia("(pointer: fine)");

  // A phone's keyboard covers the page's lower part without a resize of the
  // page. While it is up, the panel fills what is left to see. A pinch zoom
  // shrinks the visual viewport too, and it is not a keyboard. On the demo
  // page the panel lives in a layer under the banner, and its top counts from
  // that layer's top, which the banner covers above.
  function fitPanel() {
    const vv = window.visualViewport;
    const keyboard =
      vv &&
      !panel.hidden &&
      phone.matches &&
      Math.abs(vv.scale - 1) < 0.01 &&
      window.innerHeight - vv.height > 120;
    panel.style.top = keyboard ? "0px" : "";
    const layerTop = keyboard ? panel.getBoundingClientRect().top : 0;
    const seenTop = keyboard ? Math.max(0, vv.offsetTop, layerTop) : 0;
    const seen = keyboard ? vv.offsetTop + vv.height - seenTop : 0;
    if (keyboard) panel.style.top = `${seenTop - layerTop + 8}px`;
    panel.style.bottom = keyboard ? "auto" : "";
    panel.style.height = keyboard ? `${seen - 16}px` : "";
    // A phone on its side: only the messages and the composer fit.
    panel.classList.toggle("chat-panel-short", Boolean(keyboard && seen < 300));
  }
  window.visualViewport?.addEventListener("resize", fitPanel);
  window.visualViewport?.addEventListener("scroll", fitPanel);

  // With touch, focus brings the keyboard up over the starters.
  function focusInput() {
    if (finePointer.matches) input.focus();
  }

  // On a phone the page's buttons fill the width, so some of them come to rest
  // under the launcher. It then leans in from the screen's edge instead.
  function makeRoom() {
    let covers = false;
    if (phone.matches && panel.hidden) {
      // The place it stands in, not the box it has while it leans.
      const style = getComputedStyle(launcher);
      const right = window.innerWidth - parseFloat(style.right);
      const bottom = window.innerHeight - parseFloat(style.bottom);
      for (const x of [right - 48, right - 25, right - 2])
        for (const y of [bottom - 61, bottom - 41, bottom - 22, bottom - 2])
          covers ||= document
            .elementsFromPoint(x, y)
            .some(
              (el) =>
                !container.contains(el) &&
                el.closest("a, button, summary, input, select, textarea"),
            );
    }
    launcher.classList.toggle("chat-btn-aside", covers);
  }
  let roomTimer;
  function makeRoomSoon() {
    clearTimeout(roomTimer);
    roomTimer = setTimeout(makeRoom, 150);
  }
  window.addEventListener("scroll", makeRoomSoon, { passive: true });
  window.addEventListener("resize", makeRoomSoon);
  window.addEventListener("load", makeRoomSoon);
  makeRoomSoon();

  function setOpen(open) {
    panel.hidden = !open;
    launcher.setAttribute("aria-expanded", String(open));
    fitPanel();
    makeRoom();
    if (open) {
      // The starters open at their top.
      if (messages.length) scrollToEnd();
      focusInput();
    } else launcher.focus();
  }

  function submit() {
    if (sendMessage(input.value)) input.value = "";
  }

  window.__chatOpen = () => setOpen(true);
  window.__chatClose = () => setOpen(false);
  window.__chatSubmit = submit;
  window.__chatSend = sendMessage;
  // A starter's text never goes into the onclick attribute.
  window.__chatStarter = (i) => {
    if (sendMessage(starters[i])) focusInput();
  };

  launcher.addEventListener("click", () => setOpen(panel.hidden));
  container
    .querySelector(".chat-close")
    .addEventListener("click", () => setOpen(false));
  container.querySelector(".chat-form").addEventListener("submit", (event) => {
    event.preventDefault();
    submit();
  });
  container.addEventListener("keydown", (event) => {
    // Keys of an IME composition are the IME's. Safari sends the Enter that
    // confirms one with isComposing false and keyCode 229.
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape" && !panel.hidden) setOpen(false);
    else if (
      event.key === "Enter" &&
      !event.shiftKey &&
      event.target === input
    ) {
      event.preventDefault();
      submit();
    }
  });
})();
