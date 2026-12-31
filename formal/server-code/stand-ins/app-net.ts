// Model only: the port of an app. A request and a socket wait there until the model answers them, in order.
import { Headers, URL } from "./globals.ts";

type Waiting = { signal: { aborted: boolean }; answer: (result: any) => void };
export const fetches = { waiting: [] as Waiting[] };
export const fetch = (_target: string, init: any): Promise<any> =>
  new Promise((answer) => {
    fetches.waiting = [...fetches.waiting, { signal: init.signal, answer }];
  });
export const dials = { waiting: [] as Waiting[] };
export const dialAppUpstream = (options: any): Promise<any> =>
  new Promise((answer) => {
    dials.waiting = [...dials.waiting, { signal: options.signal, answer }];
  });

/** A stream whose reader is the model: `source.pull` asks for one more piece. */
export class ReadableStream {
  source: any;
  got: any[] = [];
  state = "open";
  controller: any;
  constructor(source: any) {
    this.source = source;
    this.controller = {
      enqueue: (piece: any) => {
        this.got = [...this.got, piece];
      },
      close: () => {
        this.state = "closed";
      },
      error: (_error: unknown) => {
        this.state = "cut";
      },
    };
    source.start?.(this.controller);
  }
}
export class DOMException extends Error {}

/** What a browser sends to the office. */
export const request = (
  url: string,
  headers: Record<string, string>,
  method = "GET",
): any => ({
  url,
  method,
  headers: new Headers({ ...headers, host: new URL(url).host }),
  body: null,
  signal: {
    aborted: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  },
});
