// Commands in the containers of a closed test office, and requests to it.
import { spawnSync } from "node:child_process";

export const HOST = "office.closed.test";
export const ORIGIN = `https://${HOST}`;
/** Where the image holds the office's code. */
export const CODE = "/opt/isomux";
/** The company's Keycloak, on the closed network (office.sh). */
export const PROVIDER = "https://provider.closed.test:8443";

export const containers = (name: string) => ({
  office: `${name}-office`,
  tester: `${name}-tester`,
  /** Holds the stand-in browser and computer. */
  guest: `${name}-guest`,
  /** Holds the Keycloak of company sign-in. */
  provider: `${name}-provider`,
  volume: `${name}-data`,
  network: `${name}-net`,
});

export function run(cmd: string, args: string[], input?: string): string {
  const r = spawnSync(cmd, args, {
    encoding: "utf8",
    input,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0)
    throw new Error(`${cmd} ${args[0]} failed (${r.status}): ${r.stderr}`);
  return r.stdout;
}

/** A shell command in a container. Text it needs goes in through stdin. */
export const inside = (
  container: string,
  user: string,
  command: string,
  input?: string,
): string =>
  run(
    "docker",
    ["exec", "-i", "-u", user, container, "bash", "-c", command],
    input,
  );

export interface OfficeRequest {
  method: string;
  /** Of the office. A whole address goes to another host, with these headers only. */
  path: string;
  headers?: Record<string, string>;
  body?: string;
}
export interface OfficeResponse {
  status: number;
  text: string;
  cookies: string[];
  location: string | null;
}

// Runs in the office container: one request on each line of stdin, one
// answer on each line of stdout, in order.
const RELAY = `
for await (const line of console) {
  const r = JSON.parse(line);
  try {
    const res = await fetch(r.path.startsWith("/") ? "http://127.0.0.1:10000" + r.path : r.path, {
      method: r.method, headers: r.headers, body: r.body, redirect: "manual",
    });
    console.log(JSON.stringify({ status: res.status, text: await res.text(), cookies: res.headers.getSetCookie(), location: res.headers.get("location") }));
  } catch (error) {
    console.log(JSON.stringify({ status: 0, text: String(error), cookies: [], location: null }));
  }
}`;

/** Requests to the office from its own container, over one process. */
export function officeClient(container: string) {
  const relay = Bun.spawn(
    ["docker", "exec", "-i", container, "bun", "-e", RELAY],
    { stdin: "pipe", stdout: "pipe", stderr: "inherit" },
  );
  const reader = relay.stdout.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const nextLine = async (): Promise<string> => {
    for (;;) {
      const end = buffer.indexOf("\n");
      if (end >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        return line;
      }
      const { done, value } = await reader.read();
      if (done) throw new Error("the office container closed the relay");
      buffer += decoder.decode(value, { stream: true });
    }
  };
  return {
    // One at a time: the answers come in the order of the requests.
    async send(request: OfficeRequest): Promise<OfficeResponse> {
      const headers = request.path.startsWith("/")
        ? { Host: HOST, Origin: ORIGIN, ...request.headers }
        : request.headers;
      relay.stdin.write(`${JSON.stringify({ ...request, headers })}\n`);
      relay.stdin.flush();
      return JSON.parse(await nextLine()) as OfficeResponse;
    },
    close: () => relay.kill(),
  };
}
export type OfficeClient = ReturnType<typeof officeClient>;

type Json = ReturnType<typeof JSON.parse>;

/** The office's API. */
export class Office {
  #ip = 0;
  constructor(readonly client: OfficeClient) {}

  /** A request that must succeed. */
  async must(
    auth: Record<string, string>,
    method: string,
    path: string,
    body?: unknown,
  ): Promise<Json> {
    const res = await this.send({
      method,
      path,
      headers: { ...auth, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (res.status >= 300 || res.status === 0)
      throw new Error(`${method} ${path}: ${res.status} ${res.text}`);
    try {
      return JSON.parse(res.text);
    } catch {
      return res.text;
    }
  }

  send(request: OfficeRequest): Promise<OfficeResponse> {
    return this.client.send(request);
  }

  /** A form, from a client address of its own, as the forms have a limit for each. */
  form(
    headers: Record<string, string>,
    path: string,
    form: Record<string, string>,
  ): Promise<OfficeResponse> {
    const n = ++this.#ip;
    return this.send({
      method: "POST",
      path,
      headers: {
        ...headers,
        "Content-Type": "application/x-www-form-urlencoded",
        "X-Forwarded-For": `198.18.${n >> 8}.${n & 255}`,
      },
      body: new URLSearchParams(form).toString(),
    });
  }

  /** The session of a sign-in form. */
  async signIn(
    path: string,
    form: Record<string, string>,
    headers: Record<string, string> = {},
  ): Promise<string> {
    return sessionOf(path, await this.form(headers, path, form));
  }
}

/** The Cookie header that an answer asks for. */
export const cookiesOf = ({ cookies }: OfficeResponse): string =>
  cookies.map((c) => c.split(";", 1)[0]).join("; ");

/** The session cookie of an answer to a sign-in. */
export function sessionOf(path: string, res: OfficeResponse): string {
  const cookie = cookiesOf(res)
    .split("; ")
    .find((c) => c.startsWith("__Host-isomux_session"));
  if (!cookie) throw new Error(`${path}: ${res.status}, no session cookie`);
  return cookie;
}

export const asCookie = (cookie: string) => ({ Cookie: cookie });
export const asToken = (token: string) => ({
  Authorization: `Bearer ${token}`,
});

export async function until<T>(
  what: string,
  read: () => Promise<T | null | undefined>,
  seconds = 60,
): Promise<T> {
  const end = Date.now() + seconds * 1000;
  while (Date.now() < end) {
    const got = await read();
    if (got !== null && got !== undefined) return got;
    await Bun.sleep(300);
  }
  throw new Error(`timed out: ${what}`);
}
