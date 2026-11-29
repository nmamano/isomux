// The relay's copy of the office's mail templates (task 3be8a01f part 6).
// The control plane may not import shared/, so these are copies of the mail.*
// entries of shared/i18n/{en,ca,es,zh}.ts, kept equal by a drift test, and of
// the supported language codes of shared/languages.ts.

import type { MailRelayKind } from "./mail-relay.ts";

/** The office's supported language codes (shared/languages.ts). */
export const RELAY_LANGUAGES = ["en", "ca", "es", "zh"] as const;
export type RelayLanguage = (typeof RELAY_LANGUAGES)[number];

/** One kind's subject and body, with {office}, {member}, {address} and
 * {link} placeholders as in the office catalogs. */
export interface RelayTemplate {
  subject: string;
  body: string;
}

/** Per language, per relay kind ("email" is the office's mail.signIn). */
export const RELAY_TEMPLATES: Record<
  RelayLanguage,
  Record<MailRelayKind, RelayTemplate>
> = {
  en: {
    email: {
      subject: "Sign in to {office}",
      body: "Open this link to sign in to {office} as {member}. It works once, for 15 minutes:\n{link}\n\nIf you did not ask for this, ignore this mail.",
    },
    confirm: {
      subject: "Confirm your sign-in email for {office}",
      body: "{office} will use {address} to sign in {member}.\n\nTo confirm it, open this link in a browser where you are signed in as {member}:\n{link}\n\nIf you did not expect this mail, ignore it.",
    },
    notice: {
      subject: "Your sign-in email for {office} changed",
      body: "{office} no longer uses this address to sign in {member}.\n\nIf you did not expect this, tell an owner of {office}.",
    },
    test: {
      subject: "Test mail from {office}",
      body: "{office} can send mail.",
    },
    invite: {
      subject: "Sign in to {office}",
      body: "You were added to {office}. Open this link to sign in as {member}. It works once, for 3 days:\n{link}\n\nIf you did not expect this mail, ignore it.",
    },
  },
  ca: {
    email: {
      subject: "Inicia la sessió a {office}",
      body: "Obre aquest enllaç per iniciar la sessió a {office} com a {member}. Funciona una vegada, durant 15 minuts:\n{link}\n\nSi no ho has demanat, ignora aquest correu.",
    },
    confirm: {
      subject: "Confirma el teu correu d'inici de sessió per a {office}",
      body: "{office} farà servir {address} per iniciar la sessió de {member}.\n\nPer confirmar-ho, obre aquest enllaç en un navegador on tinguis la sessió iniciada com a {member}:\n{link}\n\nSi no esperaves aquest correu, ignora'l.",
    },
    notice: {
      subject: "El teu correu d'inici de sessió per a {office} ha canviat",
      body: "{office} ja no fa servir aquesta adreça per iniciar la sessió de {member}.\n\nSi no t'ho esperaves, avisa un propietari de {office}.",
    },
    test: {
      subject: "Correu de prova de {office}",
      body: "{office} pot enviar correus.",
    },
    invite: {
      subject: "Inicia la sessió a {office}",
      body: "T'han afegit a {office}. Obre aquest enllaç per iniciar la sessió com a {member}. Funciona una vegada, durant 3 dies:\n{link}\n\nSi no esperaves aquest correu, ignora'l.",
    },
  },
  es: {
    email: {
      subject: "Inicia sesión en {office}",
      body: "Abre este enlace para iniciar sesión en {office} como {member}. Funciona una vez, durante 15 minutos:\n{link}\n\nSi no lo pediste, ignora este correo.",
    },
    confirm: {
      subject: "Confirma tu correo de inicio de sesión para {office}",
      body: "{office} usará {address} para iniciar la sesión de {member}.\n\nPara confirmarlo, abre este enlace en un navegador donde tengas la sesión iniciada como {member}:\n{link}\n\nSi no esperabas este correo, ignóralo.",
    },
    notice: {
      subject: "Tu correo de inicio de sesión para {office} ha cambiado",
      body: "{office} ya no usa esta dirección para iniciar la sesión de {member}.\n\nSi no lo esperabas, avisa a un propietario de {office}.",
    },
    test: {
      subject: "Correo de prueba de {office}",
      body: "{office} puede enviar correos.",
    },
    invite: {
      subject: "Inicia sesión en {office}",
      body: "Te añadieron a {office}. Abre este enlace para iniciar sesión como {member}. Funciona una vez, durante 3 días:\n{link}\n\nSi no esperabas este correo, ignóralo.",
    },
  },
  zh: {
    email: {
      subject: "登录 {office}",
      body: "打开此链接，以 {member} 的身份登录 {office}。链接只能使用一次，15 分钟内有效：\n{link}\n\n如果这不是你本人的请求，请忽略此邮件。",
    },
    confirm: {
      subject: "确认你在 {office} 的登录邮箱",
      body: "{office} 将使用 {address} 为 {member} 登录。\n\n要确认，请在已以 {member} 身份登录的浏览器中打开此链接：\n{link}\n\n如果你没有预料到这封邮件，请忽略它。",
    },
    notice: {
      subject: "你在 {office} 的登录邮箱已更改",
      body: "{office} 不再使用此地址为 {member} 登录。\n\n如果这不在你的预料之中，请告诉 {office} 的所有者。",
    },
    test: {
      subject: "来自 {office} 的测试邮件",
      body: "{office} 可以发送邮件了。",
    },
    invite: {
      subject: "登录 {office}",
      body: "你已被添加到 {office}。打开此链接，以 {member} 的身份登录。链接只能使用一次，3 天内有效：\n{link}\n\n如果你没有预料到这封邮件，请忽略它。",
    },
  },
};

/** The word for a name that sanitizes to nothing, per language: the office
 * reads as "Isomux", which also starts a sentence well. */
export const RELAY_NEUTRAL_NAMES: Record<
  RelayLanguage,
  { office: string; member: string }
> = {
  en: { office: "Isomux", member: "a member" },
  ca: { office: "Isomux", member: "un membre" },
  es: { office: "Isomux", member: "un miembro" },
  zh: { office: "Isomux", member: "成员" },
};
