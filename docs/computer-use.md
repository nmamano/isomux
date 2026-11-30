---
description: Let agents use apps on your own Windows computer or Mac. Install and pair the Isomux companion, allow apps one at a time, and unpair a computer.
---

# Computer use

Agents can use apps on your own Windows computer or Mac: they read a window, click, type and press keys. Input goes to the window in the background, so your pointer and keyboard stay yours.

## Install and pair

In **Integrations → Computer Use**, download the companion for your computer and run it there.

- Windows can warn that it protected your PC: select **More info**, then **Run anyway**.
- On a Mac (Apple silicon), open the downloaded file. The first time, macOS blocks it: open **System Settings → Privacy & Security** and select **Open Anyway**. A Terminal window opens too: you can close it.

Then select **Create pairing key** in Integrations and paste the key into the companion window. A key works once and expires after five minutes. The companion starts each time you sign in. It has an icon in the notification area of the taskbar on Windows (select **^** if it is hidden), and in the menu bar on a Mac.

When you pair a computer again, the new entry replaces the offline entry with the same computer name. So give each computer its own name: an offline computer with the same name loses its pairing. If the computer's name changes, its old entry stays until you unpair it.

The companion updates itself from your office.

On its first run the companion downloads [Cua Driver](https://github.com/trycua/cua), an open-source program that reads windows and sends input to them, and turns its telemetry off. On a Mac, System Settings then opens: turn on Isomux under **Accessibility**, then under **Screen Recording**. The first time an agent reads a window, macOS asks whether Isomux may access your screen directly: select **Allow**.

## Allow apps

The first time an agent uses an app, the computer asks you: **Allow until restart**, **Always allow** or **Deny**. The prompt stays until you answer it. Only your own agents can use your computer. For a terminal, File Explorer and other apps that can run programs, the prompt warns that the agent can then use every app and file on your computer.

The companion's icon shows which agent uses which app. Its menu opens the activity log, a record of every action, and **Stop agent use** stops all agent use at once. The companion starts again at your next sign-in, or when you run it again.

## Unpair a computer

Select **Unpair** in Integrations → Computer Use. The companion stops and forgets every app you allowed.

**Unpair this computer** in the companion's menu does the same.

On a Mac, the two switches stay on: to remove them, select Isomux in **System Settings → Privacy & Security → Accessibility** and **Screen Recording**, then select **−**. Cua Driver keeps its settings in the `.cua-driver` folder in your home folder.
