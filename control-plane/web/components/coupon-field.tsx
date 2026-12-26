"use client";

import { useRef, useState } from "react";
import type { SupportedLanguageCode } from "../lib/i18n/languages";
import { webTranslatorFor } from "../lib/i18n/rich";
import { FieldNote } from "./field-note";

const PROBLEM_ID = "coupon-problem";

/** The promotional code field and the server's refusal of a code. Like the
 * office name's, the input is uncontrolled and holds the truth. */
export function useCoupon() {
  const inputRef = useRef<HTMLInputElement | null>(null);
  // The code the server refused, while the field still holds it. The spaces
  // around a code are not part of it: the route drops them.
  const [refused, setRefused] = useState<string | null>(null);
  const [text, setText] = useState("");
  const held = () => inputRef.current?.value.trim() ?? "";

  /** The server refused `code`. False when the field holds another code now,
   * so there is nothing to show. */
  function refuse(code: string): boolean {
    setRefused(code);
    setText(held());
    return held() === code;
  }

  return {
    inputRef,
    held,
    refused: refused !== null && refused === text,
    onEdit: () => setText(held()),
    /** The form goes out: the server judges the code again. */
    clear: () => setRefused(null),
    refuse,
  };
}

export function CouponField({
  language,
  field,
}: {
  language: SupportedLanguageCode;
  field: ReturnType<typeof useCoupon>;
}) {
  const { inputRef, refused, onEdit } = field;
  const { t } = webTranslatorFor(language);
  return (
    <>
      <p>
        <label>
          {t("signup.couponLabel")}{" "}
          <input
            ref={inputRef}
            name="couponId"
            data-testid="coupon"
            autoComplete="off"
            aria-invalid={refused ? true : undefined}
            aria-describedby={refused ? PROBLEM_ID : undefined}
            onChange={onEdit}
          />
        </label>
      </p>
      <FieldNote
        problem={refused ? t("refusals.signupCouponRefused") : null}
        problemId={PROBLEM_ID}
        problemTestId="coupon-error"
      >
        {t("signup.couponHint")}
      </FieldNote>
    </>
  );
}
