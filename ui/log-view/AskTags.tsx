// The tags of an ask card (Dismiss, Postpone, Rewrite): their labels and hues,
// their suggestions, the mark on a button that sends, and the Undo line of a tap
// that replaced the reply field's words. See the header of AskCard.tsx.

import { useI18n } from "../i18n.tsx";
import type { AskTag } from "../../shared/types.ts";
import type { PlainMessageKey } from "../../shared/i18n/translate.ts";

// Each tag's name, on its button, its chip and the send button.
export const TAG_LABEL: Record<AskTag, PlainMessageKey> = {
  dismiss: "asks.tag.dismiss",
  postpone: "asks.tag.postpone",
  rewrite: "asks.tag.rewrite",
};
// Each tag's own hue (themes.ts): its button, its suggestions, its chip and
// the send button it names take it, so each group reads as downstream of
// its tag. `text` is the text strength; `tint` the 14% wash behind it.
export const tagHue = (tag: AskTag) => ({
  text: `var(--ask-${tag}-text)`,
  tint: `color-mix(in srgb, var(--ask-${tag}) 14%, transparent)`,
});
// A tag button's colours, laid over the button's own size and shape. Every
// button named Dismiss takes tagLook("dismiss"), also off an ask card: it has
// one colour everywhere (Nil, task 10e10d9b).
export const tagLook = (tag: AskTag) => {
  const { text, tint } = tagHue(tag);
  return {
    border: `1px solid ${text}`,
    background: tint,
    color: text,
    fontWeight: 600,
  } as const;
};
// The suggestions above the field: a tap puts their words in the field in
// place of what it held, and a tap on the one the field holds sends it, as
// an option's does (task 6439c0f5). "File as a task" is words too: the agent
// files it. An `open` suggestion asks for words after it, so it never sends.
// They depend on the tag only, never on the ask (Nil, 2026-12-02): every ask
// that takes a tag shows all of that tag's suggestions. AskSuggestions takes
// no ask, so it cannot filter them for one kind of ask.
type SuggestedTag = "postpone" | "rewrite";
const SUGGESTIONS: Record<
  SuggestedTag,
  readonly { name: string; label: PlainMessageKey; open?: true }[]
> = {
  postpone: [
    { name: "file", label: "asks.suggest.file" },
    { name: "circle-back", label: "asks.suggest.circleBack", open: true },
  ],
  rewrite: [
    { name: "simplify", label: "asks.suggest.simplify" },
    { name: "context", label: "asks.suggest.context" },
    { name: "visuals", label: "asks.suggest.visuals" },
    { name: "answer", label: "asks.suggest.answer", open: true },
  ],
};
export const hasSuggestions = (tag: AskTag | null): tag is SuggestedTag =>
  tag !== null && tag in SUGGESTIONS;

// "... and automate" (task 33891b5b): the opener and the section's send
// button, named after what the card sends.
export const AUTOMATE_LABEL: Record<AskTag | "reply", PlainMessageKey> = {
  reply: "asks.automateAs.reply",
  dismiss: "asks.automateAs.dismiss",
  postpone: "asks.automateAs.postpone",
  rewrite: "asks.automateAs.rewrite",
};
// While the section is open, the opener and the first send button are
// disabled and faded. The fade is Nil's sign-off call (task 62b4c430): he
// asked for this greyed look over disabledLook alone, which did not read as
// disabled beside the section.
export const AUTOMATE_FADED: React.CSSProperties = { opacity: 0.55 };

// The line under the reply field when a tap replaced its words, with Undo.
export function ReplacedLine({
  disabled,
  isMobile,
  onUndo,
}: {
  disabled: boolean;
  isMobile: boolean;
  onUndo: () => void;
}) {
  const { t } = useI18n();
  return (
    <div
      data-ask-replaced=""
      style={{
        display: "flex",
        alignItems: "center",
        flexWrap: "wrap",
        gap: 6,
        color: "var(--text-dim)",
        fontSize: isMobile ? 12 : 11,
      }}
    >
      {t("asks.textReplaced")}
      <button
        type="button"
        data-ask-replaced-undo=""
        disabled={disabled}
        onClick={onUndo}
        style={{
          padding: 0,
          border: "none",
          background: "none",
          color: "var(--accent-text)",
          fontFamily: "var(--font-ui)",
          fontSize: "inherit",
          fontWeight: 600,
          cursor: "pointer",
        }}
      >
        {t("asks.undo")}
      </button>
    </div>
  );
}

// What an option button does: a send arrow on the option the reply field
// holds, a pencil on the others (a tap puts the option in the field to
// edit). One size for both, so a fill moves no button. SVG, not a glyph: iOS Safari draws arrows through the
// emoji font. The button's text says the option; the mark is decoration.
export function OptionMark({ sends, size }: { sends: boolean; size: number }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={2.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ flexShrink: 0, display: "block" }}
    >
      {sends ? (
        <path d="M4 12h15M13 6l6 6-6 6" />
      ) : (
        <path d="M4 20h4L20 8l-4-4L4 16v4zM14 6l4 4" />
      )}
    </svg>
  );
}

// The row of a tag's suggestions, in the tag's hue. The one the field holds
// sends (onSend), filled as the tag that sends; a tap on another gives its
// words (onWords), with a space after a label that ends with a colon.
export function AskSuggestions({
  tag,
  reply,
  automateOpen,
  disabled,
  sendBusy,
  isMobile,
  fontSize,
  onSend,
  onWords,
}: {
  tag: SuggestedTag;
  reply: string;
  automateOpen: boolean;
  disabled: boolean;
  sendBusy: boolean;
  isMobile: boolean;
  fontSize: number;
  onSend: () => void;
  onWords: (words: string) => void;
}) {
  const { t } = useI18n();
  const hue = tagHue(tag);
  return (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 5 }}>
      {SUGGESTIONS[tag].map(({ name, label, open }) => {
        const words = t(label);
        const sends = !automateOpen && !open && reply.trim() === words.trim();
        return (
          <button
            key={name}
            type="button"
            data-ask-suggestion={name}
            {...(sends ? { "data-ask-suggestion-sends": "" } : {})}
            disabled={disabled || (sends && sendBusy)}
            onClick={() =>
              sends
                ? onSend()
                : // A label that ends with a colon asks for words after it.
                  onWords(words.endsWith(":") ? `${words} ` : words)
            }
            style={{
              // The tag's hue: a suggestion belongs to the tag above it,
              // not to the options.
              display: "inline-flex",
              alignItems: "center",
              gap: 5,
              padding: isMobile ? "4px 9px" : "2px 8px",
              borderRadius: 4,
              border: `1px solid ${hue.text}`,
              background: sends ? hue.text : hue.tint,
              color: sends ? "var(--bg-base)" : hue.text,
              fontFamily: "var(--font-ui)",
              fontSize,
              cursor: "pointer",
            }}
          >
            <span>{words}</span>
            <OptionMark sends={sends} size={11} />
          </button>
        );
      })}
    </div>
  );
}
