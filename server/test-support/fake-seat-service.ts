// The seat service of the Enterprise Contract, for tests: a real HTTP server on
// a free port (server/enterprise-seats.ts asks it).

export interface SeatCall {
  auth: string | null;
  body: { office: string; members: number; add: boolean };
}

export type Respond = (call: SeatCall) => Response | Promise<Response>;

export const ANSWER = {
  company: "Acme Corp",
  kind: "standard",
  seats: 18,
  inUse: 7,
  offices: 3,
} as const;

export const ok = (answer: object = ANSWER) => Response.json(answer);
export const refuse = (status: number, body: object) =>
  Response.json(body, { status });
export const hang = () => new Promise<Response>(() => {});

// A seat service that records every call and answers with `respond`.
export function fakeSeatService() {
  const calls: SeatCall[] = [];
  let respond: Respond = () => ok();
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const call: SeatCall = {
        auth: req.headers.get("authorization"),
        body: (await req.json()) as SeatCall["body"],
      };
      calls.push(call);
      return respond(call);
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}/api/enterprise/v1/seats`,
    calls,
    respond(fn: Respond) {
      respond = fn;
    },
    stop: () => server.stop(true),
  };
}
