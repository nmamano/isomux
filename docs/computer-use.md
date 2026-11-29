---
description: Let agents use apps on your own Windows computer or Mac. Install and pair the Isomux companion, allow apps one at a time, and unpair a computer.
---

# Computer use

Agents can use apps on your own Windows computer or Mac: they read a window, click, type and press keys. Input goes to the window in the background, so your pointer and keyboard stay yours.

## Install and pair

In **Integrations → Computer Use**, download the companion for your computer and run it there.

- Windows can warn that it protected your PC: select **More info**, then **Run anyway**.
- On a Mac (Apple silicon), open the downloaded file. The first time, macOS blocks it: open **System Settings → Privacy & Security** and select **Open Anyway**. The companion opens in Terminal.

Then select **Create pairing key** in Integrations and paste the key into the companion window. A key works once and expires after five minutes. The companion starts each time you sign in. On Windows it has an icon in the notification area of the taskbar (select **^** if it is hidden).

The companion updates itself from your office.

On its first run the companion downloads [Cua Driver](https://github.com/trycua/cua), an open-source program that reads windows and sends input to them, and turns its telemetry off. On a Mac, Cua Driver then asks you to turn on two switches in System Settings: **Accessibility** and **Screen Recording**. If Cua Driver is not in the Screen Recording list, select **+**, press Cmd+Shift+G, and add CuaDriver.app from `~/Library/Application Support/Isomux/companion`. The first time an agent reads a window, macOS asks whether Cua Driver may access your screen directly: select **Allow**.

## Allow apps

The first time an agent uses an app, the computer asks you: **Allow until restart**, **Always allow** or **Deny**. Only your own agents can use your computer. For a terminal, File Explorer and other apps that can run programs, the prompt warns that the agent can then use every app and file on your computer.

On Windows, the companion's icon shows which agent uses which app. Its menu opens the activity log, a record of every action, and **Stop agent use** stops all agent use at once. The companion starts again at your next sign-in, or when you run it again.

On a Mac, the companion window lists what each agent does. Close it to stop all agent use at once.

## Unpair a computer

Select **Unpair** in Integrations → Computer Use. The companion stops and forgets every app you allowed.

On Windows, **Unpair this computer** in the companion's menu also stops it and forgets every app you allowed, but the computer stays in the list in Integrations until you unpair it there too.

On a Mac, Cua Driver keeps its two switches: to remove them, select Cua Driver in **System Settings → Privacy & Security → Accessibility** and **Screen Recording**, then select **−**. Cua Driver keeps its settings in the `.cua-driver` folder in your home folder.
