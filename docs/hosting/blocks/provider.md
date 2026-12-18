## Connect a provider and send a message

In the office, open **Integrations → Model providers**.

- For Claude or Codex, select the provider's sign-in control and follow the
  steps. Both ship bundled with Isomux.
- For OpenCode, open or create an OpenCode agent and choose a model. Its model
  picker offers Free, Pay-as-you-go, and Subscription options. Free models need
  no paid account.
- For a provider API key, add its environment variable on the **Variables** tab:
  `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, or `OPENCODE_API_KEY`, as applicable.
  Claude and Codex sign in with it only when no sign-in is connected. To bill
  Claude to an API key, select **Use an API key** on the Claude card instead.

Open an agent that uses the connected provider and send a short message. A reply
confirms that the office can use your provider account. Provider charges and
subscription limits are separate from hosting.

For Claude through Amazon Bedrock or another connection method, use the
[provider reference](llm-providers.md#use-your-own-provider-account).
