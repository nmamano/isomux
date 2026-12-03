---
description: Let agents use apps on your own Windows computer. Install and pair the Isomux companion, allow apps one at a time, and unpair a computer.
---

# Computer use

Agents can use apps on your own Windows computer: they read a window, click, type and press keys. Input goes to the window in the background, so your pointer and keyboard stay yours.

## Install and pair

In **Integrations → Computer Use**, download the companion and run it on the computer. Windows can warn that it protected your PC: select **More info**, then **Run anyway**. Then select **Create pairing key** there and paste the key into the companion window. A key works once and expires after five minutes. The companion starts each time you sign in to Windows.

On its first run the companion downloads [Cua Driver](https://github.com/trycua/cua), an open-source program that reads windows and sends input to them, and turns its telemetry off.

## Allow apps

The first time an agent uses an app, the computer asks you: **Allow until restart**, **Always allow** or **Deny**. Only your own agents can use your computer. Agents never get browsers (they use [Browser use](browser-use.md)), terminals, File Explorer, Settings, installers, password managers or remote-access tools, and they cannot type into password fields.

The companion window lists what each agent does. Close it to stop all agent use at once.

## Unpair a computer

Select **Unpair** in Integrations → Computer Use. The companion stops and forgets every app you allowed.
