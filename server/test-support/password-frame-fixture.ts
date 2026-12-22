import type { Frame } from "playwright-core";

export const FRAME_SECRET = "frame-secret-1";
export const FRAME_SEARCH = "green-text";

/** What the read of a document with no text field answers. For fake frames
 * of tests about something else. */
export const noPasswordFacts = (timeOrigin = 1) => ({
  timeOrigin,
  values: [],
  fields: [],
  shown: [],
  texts: [],
});

/** Playwright's error for a call that a navigation cut, and for one whose
 * client closed. */
export const contextDestroyed = () =>
  new Error(
    "frame.evaluate: Execution context was destroyed, most likely because of a navigation",
  );
export const clientClosed = () =>
  new Error("frame.evaluate: Target page, context or browser has been closed");

type Answer = "at once" | "never" | number | Error;

/** A fake frame whose document has a password field #pw and a text field.
 * answer: when its next password reads answer; "never" leaves them in
 * `waiting`. The facts are those of the moment of the answer. */
export class PasswordDocument {
  type: "password" | "text" = "password";
  value = FRAME_SECRET;
  reads = 0;
  readonly waiting: { answer(): void; fail(error: Error): void }[] = [];
  constructor(
    public timeOrigin: number,
    public answer: Answer = "at once",
    readonly children: PasswordDocument[] = [],
  ) {}
  /** As the page's own "Show password" button. */
  show() {
    this.type = "text";
  }
  /** The same document as a later client sees it. */
  forNextClient(): PasswordDocument {
    const next = new PasswordDocument(
      this.timeOrigin,
      "at once",
      this.children.map((child) => child.forNextClient()),
    );
    next.type = this.type;
    next.value = this.value;
    return next;
  }
  private facts(arg: unknown) {
    const typed = this.type === "password";
    // The page matches the list of remembered fields that the read passes.
    const known = JSON.stringify(arg ?? "").includes("pw");
    return {
      timeOrigin: this.timeOrigin,
      values: typed ? [this.value] : [],
      fields: typed ? [{ attribute: "id", value: "pw" }] : [],
      shown: !typed && known ? [this.value] : [],
      texts: typed ? [FRAME_SEARCH] : [this.value, FRAME_SEARCH],
    };
  }
  readonly frame: Frame = {
    childFrames: () => this.children.map((child) => child.frame),
    isDetached: () => false,
    getByRole: (role: string) => ({ role }),
    evaluate: (_read: unknown, arg: unknown) => {
      this.reads++;
      const answer = this.answer;
      if (answer === "at once") return Promise.resolve(this.facts(arg));
      if (answer instanceof Error) return Promise.reject(answer);
      return new Promise((resolve, reject) => {
        const settle = () => resolve(this.facts(arg));
        if (typeof answer === "number") setTimeout(settle, answer);
        else this.waiting.push({ answer: settle, fail: reject });
      });
    },
    locator: () => ({
      first() {
        return this;
      },
      waitFor: async () => {},
      count: async () => 0,
      innerText: async () => `Your password is ${this.value}`,
      ariaSnapshot: async () =>
        `- textbox "Password": ${this.value}\n- textbox "Search": ${FRAME_SEARCH}`,
      locator: () => noCandidates,
    }),
  } as unknown as Frame;
}

// The snapshot supplements find nothing to add.
const noCandidates: object = {
  and: () => noCandidates,
  filter: () => noCandidates,
  count: async () => 0,
};

/** Which of the two fields a read shows in plain text. */
export const shownIn = (read: string) => ({
  password: read.includes(FRAME_SECRET),
  search: read.includes(FRAME_SEARCH),
});
export const BOTH_MASKED = { password: false, search: false };
export const PASSWORD_MASKED = { password: false, search: true };
