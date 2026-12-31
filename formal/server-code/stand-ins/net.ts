// Model only: a request goes to the servers of the model.
type Answer = {
  ok: boolean;
  status: number;
  headers?: unknown;
  json(): Promise<unknown>;
  body: { getReader(): unknown; cancel(): Promise<void> } | null;
};
export const net: { answer: (url: any, init: any) => Promise<Answer> } = {
  answer: () => Promise.reject(new Error("no server")),
};
export const fetch = (url: any, init: any = {}) => net.answer(url, init);
