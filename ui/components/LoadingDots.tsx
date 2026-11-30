// The office's loading animation (task 19cfa942): three small dots that
// bounce in turn, for a value that fills in on a line that is already there.
// The dots are shorter than a text line, so the line keeps its height.

const DELAYS = ["0s", "0.2s", "0.4s"];

export function LoadingDots() {
  return (
    <span
      data-loading-dots=""
      aria-hidden="true"
      style={{ display: "inline-flex", alignItems: "center", gap: 3 }}
    >
      {DELAYS.map((delay) => (
        <span
          key={delay}
          style={{
            width: 4,
            height: 4,
            borderRadius: "50%",
            background: "var(--text-muted)",
            animation: "dotBounce 1.4s ease-in-out infinite",
            animationDelay: delay,
          }}
        />
      ))}
    </span>
  );
}
