// What the operator's sign-out of a member (POST /admin/revoke) ends in this
// office, beside the sign-ins of server/auth/refusal.ts. Each step runs in the
// revoke's auth mutex section, so it must stay synchronous, and none throws: a
// step that fails answers saved false and the others still run.
import { ADMIN_ACTOR, type AdminSocketDeps } from "./admin-socket.ts";
import {
  computerService,
  discordSupervisor,
  extensionService,
  pagerDelivery,
  pagerSettings,
  gmailSupervisor,
  telegramSupervisor,
  webPushDelivery,
  webPushStore,
  whatsappSupervisor,
} from "./office-managers.ts";
import { cancelOfficeMoveOf } from "./office-move-wiring.ts";
import { endPagerAddress } from "./pager-settings.ts";
import { webhookRegistry } from "./webhooks/registry.ts";

// Runs one step. False when it threw. The log line is fixed text: these files
// hold endpoints and tokens, and an error can quote one.
function done(what: string, step: () => void): boolean {
  try {
    step();
    return true;
  } catch {
    console.error(`[admin-socket] revoke: ${what} did not end`);
    return false;
  }
}

export const signOutEnds: Pick<
  AdminSocketDeps,
  | "revokeDevices"
  | "endMove"
  | "endNotifications"
  | "endChatBridges"
  | "webhooksOn"
> = {
  // Each store drops its pending code first, then its devices; the connections
  // close after, also when a write failed (those devices reconnect).
  revokeDevices(userId) {
    let count = 0;
    let saved = true;
    for (const store of [extensionService?.store, computerService?.store]) {
      if (!store) continue;
      try {
        count += store.revoke(userId);
      } catch (err) {
        saved = false;
        console.error(`[admin-socket] revoke: a devices write failed:`, err);
      }
    }
    extensionService?.disconnect(userId, true);
    computerService?.disconnect(userId);
    return { count, saved };
  },

  endMove(userId) {
    try {
      return { ended: cancelOfficeMoveOf(userId, ADMIN_ACTOR), saved: true };
    } catch (err) {
      console.error(`[admin-socket] revoke: the move did not end:`, err);
      return { ended: false, saved: false };
    }
  },

  endNotifications(userId) {
    let devices = 0;
    let pageWebhook = false;
    const devicesEnded = done("the devices with notifications", () => {
      devices =
        webPushStore.list(userId).length + webPushStore.phones(userId).length;
      webPushStore.removeMember(userId);
    });
    const webhookEnded = done("the page webhook", () => {
      pageWebhook = pagerSettings.get(userId).webhookUrl !== undefined;
      endPagerAddress(pagerSettings, userId);
    });
    // The open pages go by the settings as they are now.
    pagerDelivery.rescheduleMember(userId);
    webPushDelivery.rescheduleMember(userId);
    return { devices, pageWebhook, saved: devicesEnded && webhookEnded };
  },

  endChatBridges(userId) {
    const hadTelegram = telegramSupervisor.botId(userId) !== null;
    const telegramEnded = done("the Telegram bot", () =>
      telegramSupervisor.disconnect(userId),
    );
    const hadGmail = gmailSupervisor.status(userId) !== null;
    const gmailEnded = done("Gmail", () => gmailSupervisor.disconnect(userId));
    const discord = discordSupervisor.endMember(userId);
    const whatsapp = whatsappSupervisor.endMember(userId);
    return {
      count:
        (hadTelegram ? 1 : 0) +
        (hadGmail ? 1 : 0) +
        discord.count +
        whatsapp.count,
      saved: telegramEnded && gmailEnded && discord.saved && whatsapp.saved,
    };
  },

  webhooksOn(userId) {
    try {
      return webhookRegistry
        .list()
        .filter((hook) => hook.userId === userId && hook.enabled).length;
    } catch (err) {
      console.error(`[admin-socket] revoke: the webhooks were not read:`, err);
      return null;
    }
  },
};
