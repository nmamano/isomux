// The on/off switch of a setting that saves at the tap. Its name is on the row
// beside it, so the button carries it for a screen reader.
export function Switch({
  on,
  label,
  onChange,
  disabled,
  ...attrs
}: {
  on: boolean;
  label: string;
  onChange: () => void;
  disabled?: boolean;
} & { [key: `data-${string}`]: string | boolean | undefined }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      onClick={onChange}
      disabled={disabled}
      {...attrs}
      style={{
        position: "relative",
        flexShrink: 0,
        width: 36,
        height: 20,
        padding: 0,
        border: "none",
        borderRadius: 10,
        background: on ? "var(--accent)" : "var(--border-medium)",
        cursor: "pointer",
        transition: "background 120ms",
      }}
    >
      <span
        aria-hidden
        style={{
          position: "absolute",
          top: 2,
          left: on ? 18 : 2,
          width: 16,
          height: 16,
          borderRadius: "50%",
          background: "#fff",
          transition: "left 120ms",
        }}
      />
    </button>
  );
}
