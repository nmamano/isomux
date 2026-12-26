import { JsonRpcLiteClient, type JsonRpcNotification } from "./client.ts";
import type { LoginAccountResponse } from "./_generated/v2/LoginAccountResponse.ts";
import type { GetAccountResponse } from "./_generated/v2/GetAccountResponse.ts";
import type { AccountLoginCompletedNotification } from "./_generated/v2/AccountLoginCompletedNotification.ts";

const INIT = {
  clientInfo: { name: "isomux", version: "1", title: null },
  capabilities: {
    experimentalApi: true,
    requestAttestation: false,
    optOutNotificationMethods: null,
  },
} as const;

export interface CodexAccountInfo {
  connected: boolean;
  label?: string;
}
export interface CodexLoginStart {
  loginId: string;
  authUrl: string;
  userCode?: string;
}

function httpsUrl(value: unknown): string {
  if (typeof value !== "string")
    throw new Error("Codex returned an invalid sign-in URL.");
  const url = new URL(value);
  if (url.protocol !== "https:")
    throw new Error("Codex returned an invalid sign-in URL.");
  return url.toString();
}

export class CodexAccountClient {
  private readonly client: JsonRpcLiteClient;
  // The end of the sign-in; rejects when the process goes before it.
  private readonly completion =
    Promise.withResolvers<AccountLoginCompletedNotification>();

  constructor(env?: Record<string, string | undefined>) {
    // The card reads and writes the stored sign-in, never the env key.
    this.client = new JsonRpcLiteClient({ env, providerKeyLogin: false });
    this.client.onNotification((n: JsonRpcNotification) => {
      if (n.method === "account/login/completed")
        this.completion.resolve(n.params as AccountLoginCompletedNotification);
    });
    // Nobody waits for it in a status check.
    this.completion.promise.catch(() => {});
    this.client.onClose(() => this.endWait());
  }

  async start(): Promise<void> {
    await this.client.start();
    await this.client.initialize(INIT);
  }

  async read(): Promise<CodexAccountInfo> {
    const r = await this.client.request<GetAccountResponse>("account/read", {
      refreshToken: false,
    });
    if (!r.account) return { connected: false };
    return {
      connected: true,
      label:
        r.account.type === "chatgpt"
          ? (r.account.email ?? "ChatGPT")
          : "API key",
    };
  }

  async login(method: "browser" | "device"): Promise<CodexLoginStart> {
    const r = await this.client.request<LoginAccountResponse>(
      "account/login/start",
      method === "device" ? { type: "chatgptDeviceCode" } : { type: "chatgpt" },
    );
    if (r.type === "chatgpt")
      return { loginId: r.loginId, authUrl: httpsUrl(r.authUrl) };
    if (r.type === "chatgptDeviceCode")
      return {
        loginId: r.loginId,
        authUrl: httpsUrl(r.verificationUrl),
        userCode: r.userCode,
      };
    throw new Error("Codex returned an unsupported sign-in response.");
  }

  waitForCompletion(): Promise<AccountLoginCompletedNotification> {
    return this.completion.promise;
  }

  private endWait(): void {
    this.completion.reject(new Error("Sign-in was interrupted. Start again."));
  }

  async cancel(loginId: string): Promise<void> {
    await this.client.request("account/login/cancel", { loginId });
  }

  async logout(): Promise<void> {
    await this.client.request("account/logout", undefined);
  }

  close(): Promise<void> {
    this.endWait();
    return this.client.close();
  }

  // Resolves once the process ended, or once the client closed before one.
  processEnded(): Promise<void> {
    return this.client.processEnded();
  }
}
