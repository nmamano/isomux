## Connect a provider and send a message

In the office, open **Integrations → Model providers**.

- For Claude or Codex, select the provider's sign-in control and follow the
  steps. Both ship bundled with Isomux.
- For OpenCode, open or create an OpenCode agent and choose a model. Its model
  picker offers Free, Pay-as-you-go, and Subscription options. Free models need
  no paid account.
- For an Anthropic API key, select **Use an API key** on the Claude card.
- For another provider API key, add its environment variable on the
  **Variables** tab: `OPENAI_API_KEY` or `OPENCODE_API_KEY`, as applicable.
  Codex signs in with it only when no sign-in is connected.

Open an agent that uses the connected provider and send a short message. A reply
confirms that the office can use your provider account. Provider charges and
subscription limits are separate from hosting.

For Claude through Amazon Bedrock or another connection method, use the
[provider reference](llm-providers.md#use-your-own-provider-account).
