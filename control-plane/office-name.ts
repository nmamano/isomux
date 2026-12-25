// The rule for a customer's office name, and what the signup form makes of the
// text a person types. It imports nothing, so the browser and the server run
// the same rule.

/** Why a name is refused. "name_taken" is the reservation's answer (signup.ts);
 * the others are syntax. The signup form words each code at the name field. */
export const OFFICE_NAME_CODES = [
  "name_empty",
  "name_too_long",
  "name_characters",
  "name_punycode",
  "name_reserved",
  "name_taken",
] as const;
export type OfficeNameCode = (typeof OFFICE_NAME_CODES)[number];

export type NameVerdict =
  { ok: true } | { ok: false; code: OfficeNameCode; reason: string };

export function isOfficeNameCode(value: unknown): value is OfficeNameCode {
  return (OFFICE_NAME_CODES as readonly unknown[]).includes(value);
}

/**
 * Names we serve centrally, so a customer's office may not take them.
 *
 * The design's list plus the obvious operational neighbours. It is a plain
 * constant rather than configuration: a name that shadows our own hostnames is
 * wrong on every deployment, not just this one.
 */
const RESERVED_OFFICE_NAMES = new Set([
  "admin",
  "api",
  "apps",
  "assets",
  "auth",
  "billing",
  "blog",
  "cdn",
  "cloud",
  "dashboard",
  "dev",
  "docs",
  "ftp",
  "help",
  "imap",
  "isomux",
  "localhost",
  "login",
  "mail",
  "ns1",
  "ns2",
  "smtp",
  "staging",
  "static",
  "status",
  "support",
  "test",
  "webhook",
  "webhooks",
  "www",
]);

/**
 * A customer's office name: a DNS label, and not one of ours.
 *
 * Strict on purpose. The name becomes a hostname, a certificate subject and the
 * origin of every link and cookie the customer holds, and the design makes it
 * immutable after provisioning - so a name that merely "mostly works" is a
 * problem nobody can fix later.
 */
export function validateOfficeName(raw: string): NameVerdict {
  const refuse = (code: OfficeNameCode, reason: string): NameVerdict => ({
    ok: false,
    code,
    reason,
  });
  if (raw === "") return refuse("name_empty", "enter a name for the office");
  if (raw.length > 63)
    return refuse(
      "name_too_long",
      "an office name can have at most 63 characters",
    );
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(raw))
    return refuse(
      "name_characters",
      "an office name can hold only lowercase letters (a-z), digits and " +
        "hyphens, and must start and end with a letter or digit",
    );
  // Punycode: a browser would show another name than the one typed.
  if (raw.startsWith("xn--"))
    return refuse("name_punycode", "an office name cannot start with xn--");
  if (RESERVED_OFFICE_NAMES.has(raw))
    return refuse("name_reserved", `the name "${raw}" is reserved`);
  return { ok: true };
}

/** Letters that Unicode does not take apart into a plain letter and a mark. */
const PLAIN_LETTERS: Readonly<Record<string, string>> = {
  ß: "ss",
  æ: "ae",
  œ: "oe",
  ø: "o",
  ł: "l",
  đ: "d",
  ð: "d",
  þ: "th",
  ı: "i",
};

/** One character as plain letters and digits, or itself when it has no such
 * form: a Chinese or Cyrillic character stays whole. */
function plainCharacter(character: string): string {
  const plain = character
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase();
  if (Object.hasOwn(PLAIN_LETTERS, plain)) return PLAIN_LETTERS[plain];
  return /^[a-z0-9 ]+$/.test(plain) ? plain : character;
}

// One class for the whole run: the server runs this on text from the address,
// so a long run of hyphens must cost no more than its length.
const SEPARATORS = /[\s_\u2010-\u2015\u2212\uff0d-]+/g;

/**
 * What the name field holds while a person types `raw`.
 *
 * Capitals, accents and spaces become their valid form. What has no valid form
 * stays, so that nothing the person typed goes without a word and the rule can
 * be shown beside it. A hyphen at the end stays too: more text can follow. A
 * valid name comes back unchanged, and so does this function's own output.
 */
export function typedOfficeName(raw: string): string {
  return (
    [
      ...raw
        // Apostrophes, also the ones phones write, and characters nobody sees.
        .replace(/['\u2018\u2019\u00ad\u200b\u2060\ufeff]/g, "")
        .normalize("NFC"),
    ]
      .map(plainCharacter)
      .join("")
      // A mark that has no composed letter ("x" with a circumflex).
      .replace(/([a-z0-9])\p{M}+/gu, "$1")
      // Spaces, underscores and the dashes phones write for "--", with any
      // hyphen beside them, are one hyphen. Hyphens alone stay as typed.
      .replace(SEPARATORS, (run) => (/^-+$/.test(run) ? run : "-"))
      .replace(/^-+/, "")
  );
}

/** The name `raw` stands for once the person is done typing. A phone keyboard
 * adds a space after a word, so a hyphen at the end is not theirs. */
export function finishedOfficeName(raw: string): string {
  const typed = typedOfficeName(raw);
  // A loop, not /-+$/, which costs the square of a run of hyphens.
  let end = typed.length;
  while (typed[end - 1] === "-") end--;
  return typed.slice(0, end);
}

/** The problem to show while a person still types: the rule's, except one that
 * more typing can repair ("test" is on the way to "test-kitchen"). */
export function typingProblem(text: string): OfficeNameCode | null {
  const verdict = validateOfficeName(finishedOfficeName(text));
  if (verdict.ok) return null;
  return verdict.code === "name_empty" || verdict.code === "name_reserved"
    ? null
    : verdict.code;
}
