// The menu in the name line of an ask action card: what the step's name can
// mean, when several match (a chat, a place, a device). It chooses nothing for
// the member: it starts on the disabled prompt.
//
// Selector for tests: select[data-ask-action-pick].

import type { ReactNode } from "react";
import { ChevronSelect } from "../components/ChevronSelect.tsx";
import type { UiTranslator } from "../i18n.tsx";

export interface PickOption {
  value: string;
  label: string;
}

// The name line has this height from the first draw (ActionView.menuLine), so
// a menu that a read brings moves nothing.
export const menuHeight = (isMobile: boolean) => (isMobile ? 34 : 24);

export function PickMenu({
  prompt,
  value,
  options,
  isMobile,
  onPick,
}: {
  // The first, empty option and the menu's name.
  prompt: string;
  value: string | null;
  options: PickOption[];
  isMobile: boolean;
  onPick: (value: string) => void;
}): ReactNode {
  const chosen = options.find((o) => o.value === value);
  return (
    <ChevronSelect
      data-ask-action-pick=""
      aria-label={prompt}
      label={chosen?.label ?? prompt}
      value={chosen?.value ?? ""}
      onChange={(e) => onPick(e.target.value)}
      style={{
        minWidth: 0,
        height: menuHeight(isMobile),
        boxSizing: "border-box",
        padding: "0 8px",
        borderRadius: 6,
        border: "1px solid var(--border)",
        background: "var(--bg-input)",
        color: "var(--text-primary)",
        font: "inherit",
      }}
    >
      <option value="" disabled>
        {prompt}
      </option>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </ChevronSelect>
  );
}

// "WhatsApp: Book club", with the menu in the place of the name when there is
// more than one option.
export function pickName(
  { t, rich }: Pick<UiTranslator, "t" | "rich">,
  app: string,
  name: string,
  menu: Parameters<typeof PickMenu>[0],
): ReactNode {
  return menu.options.length > 1
    ? rich("asks.action.routeName", { app, name: <PickMenu {...menu} /> })
    : t("asks.action.routeName", { app, name });
}
