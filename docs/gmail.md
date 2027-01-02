---
description: Connect your Gmail to Isomux with your own free Google key, choose which agent gets which emails and may write replies, and see what stays when you disconnect.
---

# Gmail

Isomux reads your Gmail and hands new email to the agents you choose. It can only read until you let an agent write replies. It never changes or deletes email.

## Connect

In **Integrations → Messages**, select **Connect** next to Gmail and follow the three steps:

1. **Make a key at Google.** The link opens Google's page with most of it filled in. Use the account of the mailbox, and create a new project: disconnecting Gmail in Isomux also signs out other tools with a key of the same project. The key is free and works only for that account.
2. **Give Isomux the key.** Choose the file that Google lets you download, or paste its two values.
3. **Choose who reads your email:** Gmail's Primary tab, Primary and Updates, or only the senders and labels you choose. Isomux offers a new agent, Mail, with no shell.

Then sign in with Google. Isomux reads the mailbox every 5 minutes, starting now: it does not hand over older email.

If your office has no https address, the form asks for a Desktop key. After the sign-in, your browser stops on a page that does not open: paste its address into the form.

## Replies

Each row has **Replies**: **Read only**, **Drafts in Gmail** or **Send from the Inbox**. For the last two, Google asks you for a permission. The one for drafts cannot send.

The agent then writes a reply, and you see its address and text in your Inbox.

**Drafts in Gmail:** press **Put in Gmail**, then open the draft with the link and send it there. An agent writes no new reply while a draft waits in that conversation, also one of yours.

**Send from the Inbox:** when you press **Send**, Google shows its own question there, and your answer sends the reply or stops it. If you choose one of Google's "Always allow" answers, Google keeps it for up to 90 days, also after you disconnect. Each reply still needs your Send.

Google makes the draft or sends the reply, with two limits:

- The other person can see it as a new conversation.
- A link in it opens a page of Google first.

Google's permission stays when you go back to **Read only**. It ends when you disconnect Gmail.

## Pass emails on

An agent can pass an email on to any agent that it may message, also one with a shell. It chooses which emails, and Isomux sends each one unchanged. Your log shows who passed it on.

A harmful email can make the agent pass on any email it got, a login code too.

## Work accounts

A company's Google admin can refuse the key, or make Google hold back email from outside the company. Ask them to allow your key.

## Who can read the emails

Everyone who can open the agent's room can read the emails in its chat. The form names them, but not those of an agent that gets an email passed on. Anyone can send you email and forge the sender, so an agent with a shell is a risk.

## Disconnect

**Edit → Disconnect** deletes the key, your choices, the log lines and the emails that wait. Emails that agents already got stay in their chats, the summaries of those chats and old backups. Replies that agents wrote stay too, with the start of the email. One that waits in your Inbox can no longer go out. Drafts in Gmail stay there.
