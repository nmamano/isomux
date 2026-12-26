import type { ReactNode } from "react";

/**
 * The line under a field: a note, or the field's problem in its place.
 *
 * The note stays behind the problem unseen and keeps the height: a problem that
 * appears as the person presses the button must not move the button away. The
 * input names `problemId` in its aria-describedby while there is a problem.
 */
export function FieldNote({
  children,
  noteTestId,
  problem,
  problemId,
  problemTestId,
}: {
  children: ReactNode;
  noteTestId?: string;
  problem: string | null;
  problemId: string;
  problemTestId: string;
}) {
  return (
    <div className="field-note">
      <p
        className="note"
        data-testid={problem ? undefined : noteTestId}
        aria-hidden={problem ? true : undefined}
      >
        {children}
      </p>
      {problem && (
        <p
          id={problemId}
          className="field-problem"
          data-testid={problemTestId}
          role="alert"
        >
          {problem}
        </p>
      )}
    </div>
  );
}
