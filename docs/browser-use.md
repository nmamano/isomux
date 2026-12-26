---
description: Let agents use a tab in your desktop Chrome. Install and pair the Isomux Browser extension, offer a tab or let agents open their own, send a page to an agent, unpair a browser and update the extension.
---

# Browser use

Agents can open pages, click, fill forms and save files such as PDFs to the server in a desktop Chrome tab that you offer them, with your logins.

## Install and pair

In **Integrations → Browser Use**, follow the steps there to install the extension in Chrome from the [Chrome Web Store](https://chromewebstore.google.com/detail/mbpamngnppgjikiilfccmaibgbadpocd). Chrome may say the extension is "not trusted". It says this for new developers. Select Continue to install. If you can't use the store, install it from the ZIP. Then create a pairing code there, open the extension and enter the office address and the code. A code expires after five minutes. Your agents can download the extension and create a code for you. Each member pairs their own browsers, with one code for each computer. Agents use the browsers of their manager, also when another member speaks in the chat, and the browsers of other members who let them in.

To pair the extension with another office too, pick **Add an office** in the popup's office list. The popup shows the office you pick, with its own settings and tabs. One office at a time can use a tab.

Chrome warns **Read your browsing history**. The extension uses this permission to bind site-opened popups to the agent's tab. It does not collect browsing history. Chrome also shows its own debugger warning during control. The [privacy policy](https://isomux.com/browser-extension-privacy) says what the extension reads and where it sends it.

## Offer a tab

Open an HTTP(S) tab and turn on **Use this tab** in the extension popup. **Agents** in the popup chooses who may use your offered tabs and open their own: **My agents** (the default), **My agents and members I pick**, or **All agents**, which adds the agents of every member in the rooms you can access. The agents of other members act as you in the tab. A change applies at once, also to the tabs you already offered. The **ON** badge marks offered tabs and the popups that their sites open. When you turn off control, the pages stay open.

## Let agents open tabs

In the extension popup, turn on **Open their own tabs**. The agents that **Agents** chooses then open their own tabs in a separate Agents window when they need one, without asking you to offer a tab. The popup lists the open agent tabs, with **Show tab** and **Close tab**. Agent tabs start muted: to hear one, open the popup on it and click **Unmute tab**. An agent can also mute a tab you offer; it gets its sound back when you stop offering it. When you turn the switch off, agents lose control of their tabs, and the tabs stay open.

Your agent can also ask you to change **Agents** or **Open their own tabs** in your Inbox, so you can do it away from the computer. The browser must be online.

## Send a page to an agent

In the extension popup, choose an agent under **Send this page to an agent** and click **Send**. The agent gets the page's link, its title and the text you selected, as a message from you. It gets no control of the tab. The popup keeps your last pick.

## Unpair a browser

The popup can disconnect or unpair. To revoke a browser that is offline, unpair it in Integrations → Browser Use. If you remove the extension and pair again, unpair its old entry there.

## Update

Chrome updates an extension from the Chrome Web Store by itself. For a ZIP install, update the server and the extension together: the server refuses an extension with an older protocol. Integrations → Browser Use shows the steps when an update is ready. When the new files are in the extension folder, select **Reload** there or in the extension popup. A reload of the extension ends agent control of every tab, in every office, so offer the tabs again.
