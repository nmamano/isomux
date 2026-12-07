// The integration's own message (the Discord bot's own, an agent's own
// WhatsApp send) never reaches an agent.
permit (principal is EchoSource, action == Action::"sender.echo", resource is EchoMessage)
when { !resource.own };
