// The parts of the chat's composer around its textarea.
import { useI18n } from "../i18n.tsx";

export function SessionSwapIndicator({ swapping }: { swapping: boolean }) {
  const i18n = useI18n();
  if (!swapping) return null;
  return (
    <div
      style={{
        display: "flex",
        alignItems: "center",
        gap: 8,
        marginBottom: 8,
        color: "var(--text-muted)",
        fontSize: 12,
        animation: "fadeIn 0.2s ease-out",
      }}
    >
      <span style={{ display: "inline-flex", gap: 3 }}>
        <span
          style={{
            width: 4,
            height: 4,
            borderRadius: "50%",
            background: "var(--text-muted)",
            animation: "dotBounce 1.4s ease-in-out infinite",
            animationDelay: "0s",
          }}
        />
        <span
          style={{
            width: 4,
            height: 4,
            borderRadius: "50%",
            background: "var(--text-muted)",
            animation: "dotBounce 1.4s ease-in-out infinite",
            animationDelay: "0.2s",
          }}
        />
        <span
          style={{
            width: 4,
            height: 4,
            borderRadius: "50%",
            background: "var(--text-muted)",
            animation: "dotBounce 1.4s ease-in-out infinite",
            animationDelay: "0.4s",
          }}
        />
      </span>
      <span>{i18n.t("logView.restartingSession")}</span>
    </div>
  );
}
