---
navTitle: LLM providers
---

# LLM provider connections

The office owner can set up office-wide connections for each LLM provider; invited members can override them with their own.

## Use your own provider account

Sign in to a provider on the `Integrations` page, `Model providers` tab: under `Office-wide` for every agent in the office (owners only), or under `Personal` for the agents you spawn. Claude and Codex support browser sign-in in either scope. Isomux creates a separate personal provider home when needed.

Claude records an end date for some sign-ins. From 3 days before that date, an Inbox card says that the sign-in may end. When it has ended, Isomux pages the office owners, or the member whose own sign-in it was (not on macOS when the sign-in is in the Keychain).

For CLI sign-in, the personal provider directory takes precedence. A member's own Claude sign-in, API key or cloud wins over the office's. A Bedrock or Vertex route set in the environment Isomux starts with applies to every agent that has no cloud of its own, also over a personal sign-in.

To run Claude or Codex agents on an API key, select `Use an API key` under the provider on the `Model providers` tab, `Personal` or `Office-wide`. A personal key applies to the agents you spawn; the office-wide key applies to agents of members who have no personal sign-in or key for that provider.

The OpenCode section of the `Model providers` tab sets `OPENCODE_API_KEY`.

Variables on the `Integrations` page reach the agents' shell commands. Isomux stores personal and office-wide variables in managed files under `~/.isomux/`. Personal variables override office-wide variables. Other per-user variables work the same way: for example, each member can set `GH_TOKEN` so their agents use their own GitHub credentials.

Claude agents start without the claude.ai Artifact tool, which makes every request larger. Set `CLAUDE_CODE_ARTIFACT=1` on the `Variables` tab to turn it on.

## Claude on Amazon Bedrock or Google Vertex AI

On the `Model providers` tab, select `Use Amazon Bedrock` or `Use Google Vertex AI` under Claude, `Office-wide` or `Personal`.

- Bedrock: the region, and a Bedrock API key (AWS console, Bedrock → API keys), an IAM access key, or no key: the AWS credentials of the machine Isomux runs on (an instance role, a pod's IAM role, `~/.aws`). Temporary credentials expire, so the card takes no session token: use no key and let the machine renew them.
- Vertex AI: the project ID, the region (`global` by default), and a service account key (JSON), or no key: the Google credentials of the machine.

Variables do not choose a cloud: `CLAUDE_CODE_USE_BEDROCK` and `CLAUDE_CODE_USE_VERTEX` there have no effect. AWS and Google variables still reach the agents' shell commands.

Agents run the same Claude models as with a Claude login, or the version before where your region does not serve the newest one yet. To use a different model, add `ANTHROPIC_DEFAULT_SONNET_MODEL` (or `_HAIKU_`, `_OPUS_`, `_FABLE_`) with its ID on the `Variables` tab.

Bedrock offices outside the US, EU, India, Australia and Japan, and Vertex offices in a region that does not serve the current models, must set these to a model their region serves.

The card does not check model access in your cloud account.

## Connection variables and directories

An office owner picks a member on the `Integrations` page and sees the names of that member's variables and the accounts of their Claude and Codex sign-ins. The owner can sign the member in or out with the member's own account, and replace or remove a variable; the values stay with the member.

An explicit absolute provider directory in the managed variables still overrides the Isomux-managed personal directory. Isomux does not expand `~` or `$VAR` there.

```text
CLAUDE_CONFIG_DIR=/home/<linux-user>/.isomux-users/<user>/.claude
CODEX_HOME=/home/<linux-user>/.isomux-users/<user>/.codex
OPENCODE_CONFIG_DIR=/home/<linux-user>/.isomux-users/<user>/opencode
```

OpenCode agents load user-level plugins and config from `OPENCODE_CONFIG_DIR`, else from `~/.config/opencode` of the OS user that runs the agents. Isomux's own OpenCode settings take precedence. Changes load after you send `/reload-plugins` to an OpenCode agent, after Isomux restarts, or when your variables change on the Integrations page.

## Google models in OpenCode

OpenCode agents can use Google's Gemini models. Create a key in [Google AI Studio](https://aistudio.google.com/app/apikey) and add it on the `Integrations` page, `Variables` tab, under `Personal` or `Office-wide`:

```text
GEMINI_API_KEY=...
```

Gemini 4 Neon needs a paid key. A free key runs only the free-tier models, and Google can use your prompts to improve its products. Google does not let other apps sign in with a Google AI Pro or Ultra plan.

## NVIDIA models in OpenCode

OpenCode agents can use the models that NVIDIA hosts for free. Create a key at [build.nvidia.com](https://build.nvidia.com/settings/api-keys) and add it on the `Integrations` page, `Variables` tab, under `Personal` or `Office-wide`:

```text
NVIDIA_API_KEY=...
```

NVIDIA verifies a mobile number before it creates a key. The models show in the model picker under Free. Free use is rate limited and is for prototyping. Some models can be slow or unavailable: if one does not answer, pick another.

## OpenCode on your own model server

OpenCode agents can use a model server that you run, such as Ollama. Add it as a provider in `opencode.json` in the OpenCode config folder (`OPENCODE_CONFIG_DIR`, else `~/.config/opencode`), with the models to show in the model picker:

```json
{
  "providers": {
    "ollama": {
      "package": "@opencode/ai/providers/openai-compatible",
      "settings": { "baseURL": "http://<server>:11434/v1" },
      "models": { "qwen3:32b": {} }
    }
  }
}
```
