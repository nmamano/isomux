---
description: Let agents use apps on your own Windows computer or Mac. Install and pair the Isomux companion, allow apps one at a time, and unpair a computer.
---

# Computer use

Agents can use apps on your own Windows computer or Mac: they read a window, click, drag, type, choose from dropdowns and press keys. Input goes to the window in the background, so your pointer and keyboard stay yours. An agent can also bring a window to the front for you; your keyboard then types into that window. On Windows, an agent must do this first to press keys in Chrome and some other apps.

## Install and pair

In **Integrations → Computer Use**, download the companion for your computer and run it there.

- Windows can warn that it protected your PC: select **More info**, then **Run anyway**.
- On a Mac (Apple silicon), open the downloaded file. The first time, macOS blocks it: open **System Settings → Privacy & Security** and select **Open Anyway**. A Terminal window opens too: you can close it.

Then select **Create pairing key** in Integrations and paste the key into the companion window. A key works once and expires after five minutes. The companion starts each time you sign in. It has an icon in the notification area of the taskbar on Windows (select **^** if it is hidden), and in the menu bar on a Mac.

Pairing a computer again replaces its offline entry.

Your agents can download the companion and create a pairing key for you.

The companion updates itself from your office.

On its first run the companion downloads [Cua Driver](https://github.com/trycua/cua), an open-source program that reads windows and sends input to them, and turns off its telemetry and its update check. On a Mac, System Settings then opens: turn on Isomux under **Accessibility**, then under **Screen Recording**. The first time an agent reads a window, macOS asks whether Isomux may access your screen directly: select **Allow**.

## Allow apps

The first time an agent uses an app, the computer asks you: **Allow until restart**, **Always allow** or **Deny**. The prompt stays until you answer it. The same question comes to your Inbox, so you can answer it away from the computer; the first answer counts. Only your own agents can use your computer, one at a time. For a terminal, File Explorer and other apps that can run programs, the prompt warns that the agent can then use every app and file on your computer.

The companion's icon shows which agent uses which app. Its menu opens the activity log, a record of every action, and **Stop agent use** stops all agent use at once. The companion starts again at your next sign-in, or when you run it again. If it stops unexpectedly, it starts again on its own.

## Unpair a computer

Select **Unpair** in Integrations → Computer Use. The companion stops and forgets every app you allowed.

**Unpair this computer** in the companion's menu does the same.

On a Mac, the two switches stay on: to remove them, select Isomux in **System Settings → Privacy & Security → Accessibility** and **Screen Recording**, then select **−**. Cua Driver keeps its settings in the `.cua-driver` folder in your home folder.
