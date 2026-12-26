# Set up Hosted Isomux

Hosted Isomux is the paid option. You need an email address or a Google account
to sign in, a payment method, and an AI provider account. The service supplies the server and office
address. You do not need to buy a domain or install Isomux on your computer.

## Sign in and choose an office

1. Choose a plan on the [Hosted page](https://isomux.com/hosted).
2. Enter your email address, select **Email me a sign-in link**, and open the
   link in the email. Or select **Continue with Google**.
3. Enter an office name and check the address preview.
   The address cannot be changed after setup.
4. Check the plan, its price and its resources in the form before
   continuing. Hosting does not include AI provider usage.

## Pay

Review the linked terms and policies and select **Continue to payment**.
Complete payment on Stripe's checkout page. You return to your office's page in
the Hosted Isomux dashboard, and setup starts.

## Save the administrator key

On the office's page, your browser creates a server administrator SSH key.
Download or copy the private key and save it somewhere only you can access. This
key can administer the whole server. Keep it outside the office, where agents
cannot read it.

Select **I saved it**, then **Add this key to my server**. You can do this once,
and only before the date on the page. You need the key on the server before you
can open the office.

## Open the office

The dashboard shows setup progress. Wait until the office is serving, then
select **Get my owner invite**. Open the sign-in link in the browser profile you
will use for the office. The link works once and expires after five minutes;
request another if necessary.

Make sure the office opens in that browser. Return to the dashboard, confirm
that the office is open, and select **Remove Hosted Isomux Provisioning access**.
The dashboard reports the result. After access is removed, the provisioning
service cannot create another owner invite.

<!-- include: provider -->

<!-- include: invites -->

## Return to the office

Bookmark the office address. You can also sign in to the
[Hosted Isomux dashboard](https://cloud.isomux.com) and open the office from its
card. Use the office's device links when adding another browser or phone.

The dashboard holds billing and cancellation controls. Your administrator SSH
key is needed for server administration and repair; Isomux agents and the
built-in terminal do not have root access. Sign in as root from your own device
with `ssh -i <key file> root@<office address>`, where the office address is the
host name without `https://`.

## Sign-in mail

A new office comes with the `Isomux mail relay` set up in `Settings` → `Office` → `Mail`: you need no mail account. For an office from before, or to replace the key, select **Make a key** on your office's page in the dashboard and paste the key there. A new key stops the one before. Your own mail account also works.

## Connect an agent to your account

Claude, ChatGPT and other MCP clients can read your Isomux Cloud account at `https://cloud.isomux.com/mcp`: your offices, their status and your Enterprise license. Add it as a custom connector, sign in, and select **Allow**. The app can also restart an office, and rename or remove your license's offices. For a new office, a cancellation, a new license, a seat change or a billing change, it gives you a link to the page where you confirm it. Your account page lists the apps with access, and **Revoke** ends one. To work with the agents in an office, use the office's own MCP ([developer API](../developer-api.md#reach-your-office-over-mcp)).

## Update the office

When the office header reports a new release, the owner can open the Updates
pane and apply it. Finish active agent work first: the update restarts the
office. Keep the pane open through the restart, then refresh when it offers.
If the new version cannot start, the updater restores the previous code and state.

## Restart the server

Ubuntu installs its security updates by itself. Some take effect only after a
restart of the server: the office header then tells the owners. Sign in to the
[Hosted Isomux dashboard](https://cloud.isomux.com), open the office's page and
select **Restart my server**. The restart interrupts every agent and takes a
couple of minutes.

<!-- include: backup -->

For browser control and deployment boundaries, see the
[hosting reference](hosting-reference.md).
