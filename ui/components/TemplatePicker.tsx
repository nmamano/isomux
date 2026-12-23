// The template picker of the spawn dialog (EditAgentDialog).

import type { Dispatch, RefObject, SetStateAction } from "react";
import { FilterChevron } from "./ChevronSelect.tsx";
import { Character } from "../office/Character.tsx";
import { useI18n } from "../i18n.tsx";
import { useAppState } from "../store.tsx";
import { dialogHint, dialogLabel } from "./dialog-styles.ts";
import { AGENT_TEMPLATES, type AgentTemplate } from "../agent-templates.ts";
import {
  templateAvatarStyle,
  templateCardDescriptionStyle,
  templateCardStyle,
  templateCardTextStyle,
  templateCardTitleStyle,
  templatePopoverStyle,
  templateSheetBackdropStyle,
  templateSheetStyle,
} from "./agent-template-styles.ts";

// The spawn dialog's template row and the list it opens: a popover, or a
// sheet on a phone. The form holds the open state, for its Escape key.
export function TemplatePicker({
  pickerRef,
  triggerRef,
  open,
  setOpen,
  closeList,
  selectedKey,
  onPick,
}: {
  pickerRef: RefObject<HTMLDivElement | null>;
  triggerRef: RefObject<HTMLButtonElement | null>;
  open: boolean;
  setOpen: Dispatch<SetStateAction<boolean>>;
  // Closes the list and focuses the row.
  closeList: () => void;
  // Null: Blank.
  selectedKey: string | null;
  onPick: (template: AgentTemplate | null) => void;
}) {
  const { t } = useI18n();
  const { isMobile } = useAppState();
  const chosenTemplate =
    AGENT_TEMPLATES.find((template) => template.key === selectedKey) ?? null;
  return (
    <section className="agent-settings-group spawn-template-section">
      <label id="spawn-template-label" style={dialogLabel}>
        {t("dialogs.agent.group.template")}
      </label>
      <div ref={pickerRef} style={{ position: "relative" }}>
        <button
          ref={triggerRef}
          type="button"
          data-profile-trigger
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-labelledby="spawn-template-label spawn-template-value"
          autoFocus
          onClick={() => setOpen((shown) => !shown)}
          style={{
            ...templateCardStyle(false, chosenTemplate?.group),
            width: "100%",
            // One height with or without an avatar.
            minHeight: 46,
            padding: "6px 10px",
          }}
        >
          {chosenTemplate && (
            <span
              style={{ ...templateAvatarStyle, height: 32 }}
              aria-hidden="true"
            >
              <Character
                state="idle"
                outfit={chosenTemplate.outfit}
                portrait
                height={30}
              />
            </span>
          )}
          <span
            id="spawn-template-value"
            style={{
              ...templateCardTextStyle,
              flex: 1,
              flexDirection: "row",
              alignItems: "baseline",
              gap: 8,
              whiteSpace: "nowrap",
            }}
          >
            <span style={templateCardTitleStyle}>
              {chosenTemplate
                ? t(chosenTemplate.labelKey)
                : t("dialogs.agent.blank")}
            </span>
            <span
              style={{
                ...templateCardDescriptionStyle,
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {chosenTemplate
                ? t(chosenTemplate.descriptionKey)
                : t("dialogs.agent.blankHint")}
            </span>
          </span>
          <FilterChevron />
        </button>
        {open && (
          <>
            {isMobile && (
              <div
                aria-hidden="true"
                onClick={closeList}
                style={templateSheetBackdropStyle}
              />
            )}
            <div
              data-profile-list
              role="listbox"
              aria-labelledby="spawn-template-label"
              style={isMobile ? templateSheetStyle : templatePopoverStyle}
            >
              <p style={{ ...dialogHint, margin: "0 0 8px" }}>
                {t("dialogs.agent.templateHint")}
              </p>
              <div
                style={{
                  display: "grid",
                  gridTemplateColumns: isMobile
                    ? "minmax(0, 1fr)"
                    : "repeat(auto-fill, minmax(260px, 1fr))",
                  gap: 6,
                }}
              >
                <button
                  type="button"
                  data-profile-option
                  role="option"
                  aria-selected={selectedKey === null}
                  onClick={() => onPick(null)}
                  style={{
                    ...templateCardStyle(selectedKey === null),
                    gridColumn: "1 / -1",
                  }}
                >
                  <span style={templateCardTextStyle}>
                    <span style={templateCardTitleStyle}>
                      {t("dialogs.agent.blank")}
                    </span>
                    <span style={templateCardDescriptionStyle}>
                      {t("dialogs.agent.blankHint")}
                    </span>
                  </span>
                </button>
                {AGENT_TEMPLATES.map((template) => {
                  const selected = selectedKey === template.key;
                  return (
                    <button
                      key={template.key}
                      type="button"
                      data-profile-option
                      role="option"
                      aria-selected={selected}
                      onClick={() => onPick(template)}
                      style={templateCardStyle(selected, template.group)}
                    >
                      <span style={templateAvatarStyle} aria-hidden="true">
                        <Character
                          state="idle"
                          outfit={template.outfit}
                          portrait
                          height={44}
                        />
                      </span>
                      <span style={templateCardTextStyle}>
                        <span style={templateCardTitleStyle}>
                          {t(template.labelKey)}
                        </span>
                        <span style={templateCardDescriptionStyle}>
                          {t(template.descriptionKey)}
                        </span>
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
