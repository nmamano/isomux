// The mark of a part that opens: to the right, and down while it is open. An
// SVG, not a glyph: Safari draws shape glyphs with the emoji font.
export function ChevronIcon({ open }: { open: boolean }) {
  return (
    <svg
      width="10"
      height="10"
      viewBox="0 0 10 10"
      style={{
        display: "block",
        transform: open ? "rotate(90deg)" : undefined,
      }}
    >
      <path
        d="M3 1.5 7 5 3 8.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      />
    </svg>
  );
}
