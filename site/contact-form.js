// The contact form of /enterprise and /small-business: GET /api/contact gives
// the Turnstile site key, the invisible widget gets a token on Send, and the
// form posts as JSON. If either is missing, the form gives way to the mail
// address. data-form on the form names it for the API ("enterprise",
// "small-business"), for Turnstile ("<name>-contact") and for the count in
// Google Analytics ("<name>_contact_sent", with _ for -).
//
// The texts follow <html lang>. The API answers in English, so a page in
// another language names the error by its code, or by its field.
//
// Loaded in place, not deferred: Turnstile's script calls the functions
// defined here.
(function () {
  var form = document.getElementById("contact-form");
  var name = form.dataset.form;
  var status = document.getElementById("contact-status");
  var button = form.querySelector("button");
  var startedAt = null;
  var widget = null;
  var siteKey = null;
  var turnstileReady = false;
  var TEXTS = {
    en: {
      mail: "Write to llc@isomux.com instead.",
      unavailable: "The form is not available right now.",
      botCheck: "The bot check failed.",
      sending: "Sending...",
      notSent: "Could not send.",
      sent: function (email) {
        return "Thanks, we got your message. We reply to " + email + ".";
      },
      gap: " ",
    },
    es: {
      mail: "Escribe a llc@isomux.com.",
      unavailable: "El formulario no está disponible ahora mismo.",
      botCheck: "La comprobación antibots ha fallado.",
      sending: "Enviando...",
      notSent: "No se ha podido enviar.",
      sent: function (email) {
        return (
          "Gracias, hemos recibido tu mensaje. Te responderemos a " +
          email +
          "."
        );
      },
      gap: " ",
      errors: {
        name: "Escribe tu nombre.",
        email: "Escribe una dirección de correo válida.",
        message: "Escribe un mensaje.",
        rate_limit_exceeded: "Demasiados mensajes. Prueba más tarde.",
        verification_failed:
          "No se ha superado la comprobación antibots. Recarga la página e inténtalo de nuevo.",
        verification_unavailable:
          "No se ha podido hacer la comprobación antibots.",
      },
    },
    ca: {
      mail: "Escriu a llc@isomux.com.",
      unavailable: "El formulari no està disponible ara mateix.",
      botCheck: "La comprovació antibots ha fallat.",
      sending: "S'està enviant...",
      notSent: "No s'ha pogut enviar.",
      sent: function (email) {
        return (
          "Gràcies, hem rebut el teu missatge. Et respondrem a " + email + "."
        );
      },
      gap: " ",
      errors: {
        name: "Escriu el teu nom.",
        email: "Escriu una adreça de correu vàlida.",
        message: "Escriu un missatge.",
        rate_limit_exceeded: "Massa missatges. Prova-ho més tard.",
        verification_failed:
          "No s'ha superat la comprovació antibots. Recarrega la pàgina i torna-ho a provar.",
        verification_unavailable: "No s'ha pogut fer la comprovació antibots.",
      },
    },
    zh: {
      mail: "请改为写信至 llc@isomux.com。",
      unavailable: "表单暂时无法使用。",
      botCheck: "人机验证失败。",
      sending: "正在发送...",
      notSent: "发送失败。",
      sent: function (email) {
        return "谢谢，我们已收到你的消息。我们会回复至 " + email + "。";
      },
      gap: "",
      errors: {
        name: "请填写你的姓名。",
        email: "请填写有效的电子邮箱地址。",
        message: "请填写消息。",
        rate_limit_exceeded: "消息过多，请稍后再试。",
        verification_failed: "未通过人机验证。请刷新页面后重试。",
        verification_unavailable: "无法进行人机验证。",
      },
    },
  };
  var text = TEXTS[document.documentElement.lang] || TEXTS.en;

  function orMail(sentence) {
    return sentence + text.gap + text.mail;
  }
  function problem(error) {
    if (!text.errors) return error.message || text.notSent;
    var key = error.code === "invalid_request" ? error.field : error.code;
    return text.errors[key] || text.notSent;
  }

  function unavailable() {
    button.disabled = true;
    status.textContent = orMail(text.unavailable);
  }
  function render() {
    if (!siteKey || !turnstileReady || widget !== null) return;
    try {
      widget = window.turnstile.render("#contact-turnstile", {
        sitekey: siteKey,
        action: name + "-contact",
        execution: "execute",
        callback: post,
        "error-callback": function () {
          status.textContent = orMail(text.botCheck);
          button.disabled = false;
          return true;
        },
      });
      button.disabled = false;
    } catch (e) {
      unavailable();
    }
  }
  window.onContactTurnstile = function () {
    turnstileReady = true;
    render();
  };
  window.onContactTurnstileError = unavailable;
  fetch("/api/contact")
    .then(function (res) {
      if (!res.ok) throw new Error(String(res.status));
      return res.json();
    })
    .then(function (config) {
      siteKey = config.turnstileSiteKey;
      // The server's time: it measures the fill time on its own clock.
      startedAt = config.startedAt;
      if (!siteKey) throw new Error("no site key");
      render();
    })
    .catch(unavailable);

  function post(token) {
    var body = { form: name, startedAt: startedAt, turnstileToken: token };
    // Turnstile adds an input of its own; only the form's fields go.
    ["name", "email", "company", "message", "website"].forEach(function (key) {
      var field = form.elements[key];
      if (field) body[key] = field.value;
    });
    body.email = body.email.trim();
    fetch("/api/contact", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    })
      .then(function (res) {
        return res.json().then(
          function (json) {
            return { ok: res.ok, json: json };
          },
          function () {
            return { ok: false, json: null };
          },
        );
      })
      .then(function (result) {
        if (result.ok) {
          // A sent form, with nothing of what was typed in it.
          // site/analytics.js defines gtag on isomux.com only.
          if (typeof window.gtag === "function") {
            window.gtag("event", name.replace(/-/g, "_") + "_contact_sent");
          }
          form.replaceChildren(status);
          status.textContent = text.sent(body.email);
          return;
        }
        var error = (result.json && result.json.error) || {};
        var field = error.field && form.elements[error.field];
        if (field) field.focus();
        status.textContent = field ? problem(error) : orMail(problem(error));
        button.disabled = false;
        window.turnstile.reset(widget);
      })
      .catch(function () {
        status.textContent = orMail(text.notSent);
        button.disabled = false;
        window.turnstile.reset(widget);
      });
  }

  form.addEventListener("submit", function (event) {
    event.preventDefault();
    if (!form.checkValidity()) {
      form.reportValidity();
      return;
    }
    if (widget === null) return;
    button.disabled = true;
    status.textContent = text.sending;
    window.turnstile.execute(widget);
  });
})();
