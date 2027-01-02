---
description: Connect your Gmail to Isomux with your own free Google key, choose which agent gets which emails, and see what stays when you disconnect.
---

# Gmail

Isomux reads your Gmail and hands new email to the agents you choose. It can only read: nothing is sent, changed or deleted.

## Connect

In **Integrations → Messages**, select **Connect** next to Gmail and follow the three steps:

1. **Make a key at Google.** The link opens Google's page with most of it filled in. Use the account of the mailbox, and create a new project: disconnecting Gmail in Isomux also signs out other tools with a key of the same project. The key is free and works only for that account.
2. **Give Isomux the key.** Choose the file that Google lets you download, or paste its two values.
3. **Choose who reads your email:** Gmail's Primary tab, Primary and Updates, or only the senders and labels you choose. Isomux offers a new agent, Mail, with no shell.

Then sign in with Google. Isomux reads the mailbox every 5 minutes, starting now: it does not hand over older email.

If your office has no https address, the form asks for a Desktop key. After the sign-in, your browser stops on a page that does not open: paste its address into the form.

## Pass emails on

Under **Edit** of an entry you can list up to 10 agents that its agent may pass emails to. The agent chooses which emails, and Isomux sends each one unchanged. Your log shows who passed it on.

A harmful email can make the agent pass any email it got to an agent on the list, a login code too. List an agent with a shell only if you accept that.

## Work accounts

A company's Google admin can refuse the key, or make Google hold back email from outside the company. Ask them to allow your key.

## Who can read the emails

Everyone who can open the agent's room can read the emails in its chat, and the same goes for an agent that gets an email passed on. The form names them. Anyone can send you email and forge the sender, so an agent with a shell is a risk.

## Disconnect

**Edit → Disconnect** deletes the key, your choices, the log lines and the emails that wait. Emails that agents already got stay in their chats, the summaries of those chats and old backups.
