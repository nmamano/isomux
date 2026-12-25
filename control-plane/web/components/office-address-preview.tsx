"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  finishedOfficeName,
  typedOfficeName,
  typingProblem,
  validateOfficeName,
  type OfficeNameCode,
} from "../../office-name";
import type { SupportedLanguageCode } from "../lib/i18n/languages";
import { derivedKey } from "../lib/i18n/refusal-text";
import { webTranslatorFor } from "../lib/i18n/rich";

/** The example hostname shown before a name is typed. It stays English in every
 * language: it is a DNS label the customer is about to replace, not copy. */
const EXAMPLE_NAME = "your-name";

const PROBLEM_ID = "office-name-problem";

/**
 * The name field's text and its problem.
 *
 * THE INPUT HOLDS THE TRUTH, not this state: a person can type before the
 * script runs. So the input is uncontrolled, and every decision reads it.
 */
export function useOfficeName(initialName: string) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [initial] = useState(() => finishedOfficeName(initialName));
  const [text, setText] = useState(initial);
  // An input composition (a Chinese keyboard, most phone keyboards) owns the
  // text until it ends: no change to it and no problem shown.
  const [composing, setComposing] = useState(false);
  // A problem of one finished name. It shows only while the field holds it.
  const [refused, setRefused] = useState<{
    name: string;
    code: OfficeNameCode;
  } | null>(null);

  /** The field after an edit, with the caret kept after the typed part. */
  const onEdit = useCallback((isComposing: boolean) => {
    const input = inputRef.current;
    if (!input) return;
    setComposing(isComposing);
    if (!isComposing) {
      const raw = input.value;
      const typed = typedOfficeName(raw);
      if (typed !== raw) {
        const before = raw.slice(0, input.selectionStart ?? raw.length);
        const caret = Math.min(typedOfficeName(before).length, typed.length);
        input.value = typed;
        input.setSelectionRange(caret, caret);
      }
    }
    setText(input.value);
  }, []);

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    // What the person typed before the page was live.
    setText(input.value);
    // The browsers do not agree on whether an input event follows the end of a
    // composition, so the end is an edit of its own.
    const composed = () => onEdit(false);
    input.addEventListener("compositionend", composed);
    return () => input.removeEventListener("compositionend", composed);
  }, [onEdit]);

  /** The person is done typing: the field gets the finished name. Returns the
   * name, or null when the rule refuses it. An empty field is a problem only
   * at the button. */
  function finish(at: "blur" | "submit"): string | null {
    const input = inputRef.current;
    if (!input) return null;
    const name = finishedOfficeName(input.value);
    if (input.value !== name) input.value = name;
    setText(name);
    setComposing(false);
    const verdict = validateOfficeName(name);
    if (verdict.ok) {
      // A refusal from the server stands until the name goes out again.
      if (at === "submit") setRefused(null);
      return name;
    }
    if (at === "submit" || verdict.code !== "name_empty")
      setRefused({ name, code: verdict.code });
    return null;
  }

  /** The server refused `name`. False when the field holds another name now,
   * so there is nothing to show. */
  function refuse(name: string, code: OfficeNameCode): boolean {
    setRefused({ name, code });
    return finishedOfficeName(inputRef.current?.value ?? "") === name;
  }

  const problem = composing
    ? null
    : (typingProblem(text) ?? (refused?.name === text ? refused.code : null));

  return { inputRef, initial, text, problem, onEdit, finish, refuse };
}

export function OfficeAddressPreview({
  language,
  domain,
  field,
}: {
  language: SupportedLanguageCode;
  domain: string;
  field: ReturnType<typeof useOfficeName>;
}) {
  const { inputRef, initial, text, problem, onEdit, finish } = field;
  const { t, rich } = webTranslatorFor(language);
  const problemKey = problem && derivedKey("refusals.signup", problem);
  const name = typingProblem(text) ? "" : finishedOfficeName(text);

  return (
    <>
      <p>
        <label>
          {t("signup.officeName")}{" "}
          <input
            ref={inputRef}
            name="officeName"
            data-testid="office-name"
            defaultValue={initial}
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            aria-invalid={problemKey ? true : undefined}
            aria-describedby={problemKey ? PROBLEM_ID : undefined}
            onChange={(event) =>
              onEdit((event.nativeEvent as InputEvent).isComposing === true)
            }
            onBlur={() => finish("blur")}
          />
        </label>
      </p>
      {/* The problem stands in the place of the address, which stays behind it
          unseen and keeps the height: a problem that appears as the person
          presses the button must not move the button away. */}
      <div className="office-address">
        <p
          className="note"
          data-testid={problemKey ? undefined : "office-address-preview"}
          aria-hidden={problemKey ? true : undefined}
        >
          {rich("signup.addressPreview", {
            hostname: `${name || EXAMPLE_NAME}.${domain}`,
            name: (chunk) => <strong>{chunk}</strong>,
          })}
        </p>
        {problemKey && (
          <p
            id={PROBLEM_ID}
            className="field-problem"
            data-testid="office-name-error"
            role="alert"
          >
            {t(problemKey)}
          </p>
        )}
      </div>
    </>
  );
}
