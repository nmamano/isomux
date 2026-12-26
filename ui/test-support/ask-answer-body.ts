// What the member answered, from the body an ask card posts: the body without
// its try id, which is new for each answer. That each answer has one, and that
// a repeated try keeps it, is in ui/ask-answer-send.dom.test.tsx.
export function withoutTryId(body: unknown): Record<string, unknown> {
  const { clientMessageId: _id, ...answer } = (body ?? {}) as Record<
    string,
    unknown
  >;
  return answer;
}
