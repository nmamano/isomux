---
description: Let agents use apps on your own Windows computer. Install and pair the Isomux companion, allow apps one at a time, and unpair a computer.
---

# Computer use

Agents can use apps on your own Windows computer: they read a window, click, type and press keys. Input goes to the window in the background, so your pointer and keyboard stay yours.

## Install and pair

In **Integrations → Computer Use**, download the companion and run it on the computer. Windows can warn that it protected your PC: select **More info**, then **Run anyway**. Then select **Create pairing key** there and paste the key into the companion window. A key works once and expires after five minutes. The companion starts each time you sign in to Windows.

The companion updates itself from your office: its window closes and opens again with the new version, and apps you allowed until restart ask again. It runs each version your office sends, so it trusts your office as much as the first download. If Integrations → Computer Use says a companion stays out of date, close it on that computer, then download it again and run it.

On its first run the companion downloads [Cua Driver](https://github.com/trycua/cua), an open-source program that reads windows and sends input to them, and turns its telemetry off.

## Allow apps

The first time an agent uses an app, the computer asks you: **Allow until restart**, **Always allow** or **Deny**. Only your own agents can use your computer. For a terminal, File Explorer and other apps that can run programs, the prompt warns that the agent can then use every app and file on your computer.

The companion window lists what each agent does. Close it to stop all agent use at once.

## Unpair a computer

Select **Unpair** in Integrations → Computer Use. The companion stops and forgets every app you allowed.
