// Which key the Codex engine signs in with (task b34bf45c, GitHub #120).
//
// The only key Codex signs in with is the one set with "Use an API key" on
// the Codex card of the Model providers page (provider-api-keys.ts). The env
// builder's provider option puts it in the env under CODEX_PROVIDER_KEY_ENV;
// the app-server client (client.ts) takes it out of the spawn env and logs
// in with it, in memory. A model key in the env (OPENAI_API_KEY,
// CODEX_API_KEY), from a variable, a secret or the server's own environment,
// is for the agent's commands only: Codex reads no API key from its env.

type Env = { [key: string]: string | undefined };

// The private name of the card key in a Codex engine env. Only the store
// sets it (env-loader.ts drops it from every other layer), and it never
// reaches Codex, its commands or its hooks.
export const CODEX_PROVIDER_KEY_ENV = "ISOMUX_CODEX_PROVIDER_KEY";

// The variables Codex does not read: the keys it does not sign in with, and
// the base URL (Codex takes its own from config, openai_base_url).
export const CODEX_COMMAND_KEYS = [
  "OPENAI_API_KEY",
  "CODEX_API_KEY",
  "OPENAI_BASE_URL",
] as const;

// The card key in `env`, or null.
export function codexProviderKey(env: Env): string | null {
  return env[CODEX_PROVIDER_KEY_ENV] || null;
}

// Whether the Codex engine started on `env` signs in with a card key.
export function codexProviderKeyApplied(env: Env): boolean {
  return codexProviderKey(env) !== null;
}

// The env the Codex engine on `env` signs in with, as the readers see it
// (usage key, no-limit check, sign-in check): the variables it does not read
// out, and the card key, when set, as OPENAI_API_KEY. The private name never
// stays. For the readers only: no Codex process starts on it (the client
// logs in with the card key instead).
export function codexEngineEnvForReaders(env: Env): Env {
  const engine: Env = { ...env };
  const key = codexProviderKey(env);
  delete engine[CODEX_PROVIDER_KEY_ENV];
  for (const name of CODEX_COMMAND_KEYS) delete engine[name];
  if (key) engine.OPENAI_API_KEY = key;
  return engine;
}
