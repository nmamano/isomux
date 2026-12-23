import { StatusShape } from "./StatusShape.tsx";
import { SAVE_FAILED } from "../theme-provider.tsx";
import { useTheme } from "../store.tsx";
import { THEMES, type Theme } from "../themes.ts";
import { hint } from "./access-shared.tsx";
import { settingsSectionTitle } from "./dialog-styles.ts";
import { useI18n } from "../i18n.tsx";

const HEADING_ID = "theme-block-heading";

// The theme in You > Looks. It is a preference of the member, so it follows
// them to every device (ui/theme-state.ts). A pick shows and saves at once,
// outside the form it sits in, and needs no loaded record.
export function ThemeBlock() {
  const { theme: currentId, setTheme, saveError } = useTheme();
  const { t } = useI18n();
  return (
    <div data-theme-block="">
      <h5 id={HEADING_ID} style={settingsSectionTitle}>
        {t("common.theme")}
      </h5>
      <p style={{ ...hint, margin: "8px 0 0" }}>{t("settings.theme.intro")}</p>
      <div
        role="radiogroup"
        aria-labelledby={HEADING_ID}
        style={{ marginTop: 12, maxWidth: 360 }}
      >
        {THEMES.map((theme) => (
          <ThemeRow
            key={theme.id}
            theme={theme}
            selected={theme.id === currentId}
            onSelect={() => setTheme(theme.id)}
          />
        ))}
      </div>
      {/* Last, so it moves nothing. */}
      {saveError !== null && (
        <p
          data-theme-error=""
          role="alert"
          style={{ ...hint, color: "var(--red-text)", margin: "8px 0 0" }}
        >
          {saveError === SAVE_FAILED ? t("common.saveFailed") : saveError}
        </p>
      )}
    </div>
  );
}

function ThemeRow({
  theme,
  selected,
  onSelect,
}: {
  theme: Theme;
  selected: boolean;
  onSelect: () => void;
}) {
  const { t } = useI18n();
  return (
    <button
      data-theme-row
      data-selected={selected || undefined}
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      onMouseEnter={(e) => {
        if (!selected) e.currentTarget.style.background = "var(--bg-hover)";
      }}
      onMouseLeave={(e) => {
        if (!selected) e.currentTarget.style.background = "transparent";
      }}
      style={{
        display: "flex",
        alignItems: "center",
        gap: 12,
        width: "100%",
        padding: "9px 12px",
        border: "none",
        background: selected ? "var(--accent-bg)" : "transparent",
        color: selected ? "var(--accent-text)" : "var(--text-primary)",
        fontSize: 13,
        borderRadius: 8,
        cursor: "pointer",
        textAlign: "left",
      }}
    >
      <ThemeSwatch theme={theme} />
      <span style={{ flex: 1 }}>{t(theme.displayNameKey)}</span>
      {selected && (
        <span aria-hidden style={{ fontSize: 13, lineHeight: 1 }}>
          <StatusShape kind="check" />
        </span>
      )}
    </button>
  );
}

// A tiny 4-color chip previewing the theme's base, accent, green, and red.
// Helps the member recognize themes at a glance without having to read names.
function ThemeSwatch({ theme }: { theme: Theme }) {
  const colors = [
    theme.vars["--bg-base"],
    theme.vars["--accent"],
    theme.vars["--green"],
    theme.vars["--red"],
  ];
  return (
    <span
      style={{
        display: "inline-flex",
        width: 20,
        height: 20,
        borderRadius: 4,
        overflow: "hidden",
        border: "1px solid var(--border-light)",
        flexShrink: 0,
      }}
    >
      {colors.map((c, i) => (
        <span key={i} style={{ flex: 1, background: c, display: "block" }} />
      ))}
    </span>
  );
}
