import { resolve } from "node:path";
import { fail, ok, noContent, file, type RouteHandler } from "../executor";
import type { BrowserExtensionService } from "../../browser-extension-service";
import { storeOutdated } from "../../browser-extension-display";
import { BROWSER_NAME_MAX, browserName } from "../../browser-extension-store";
import { callerLive } from "../../auth";
import { callerRefusal } from "../../company-sign-in/caller-refusal";
import {
  validBrowserAccess,
  type BrowserSetAccessReq,
} from "../../../shared/browser-extension-protocol";

export function browserExtensionHandlers(
  service: BrowserExtensionService,
  packagePath = resolve(import.meta.dir, "../../../browser-extension/dist.zip"),
): Record<string, RouteHandler> {
  return {
    "browser.download": async () => {
      const path = packagePath;
      if (!(await Bun.file(path).exists()))
        return fail(
          404,
          "extension_unavailable",
          "The Chrome extension package is unavailable.",
        );
      return file(path, "application/zip", {
        "Cache-Control": "no-store",
        "Content-Disposition": 'attachment; filename="isomux-browser.zip"',
      });
    },
    "browser.get": (ctx) => ok(service.status(ctx.identity.userId!)),
    // A code adds or renews a browser. `replace` is retired: still accepted as a
    // boolean for old clients, and ignored.
    "browser.pair": (ctx) => {
      const body = ctx.body ?? {};
      if (
        typeof body !== "object" ||
        Array.isArray(body) ||
        ("replace" in body && typeof body.replace !== "boolean") ||
        ("name" in body && typeof body.name !== "string")
      )
        return fail(422, "invalid_request", "name must be a string");
      const name = "name" in body ? (body.name as string) : "";
      if (browserName(name) === undefined)
        return fail(
          422,
          "invalid_request",
          `name must be at most ${BROWSER_NAME_MAX} characters`,
        );
      // Checked at the mint, with no await before it: the request may end
      // after an admin revoke or a member delete that started once its
      // identity was resolved.
      if (!callerLive(ctx.identity.userId, ctx.callerSessionIdHash))
        return callerRefusal(ctx);
      return ok(service.store.pair(ctx.identity.userId!, name));
    },
    "browser.revoke": (ctx) => {
      const member = ctx.identity.userId!;
      service.store.revoke(member);
      service.disconnect(member, true);
      return noContent();
    },
    // Looks only among the caller's browsers: a missing id and another
    // member's id get the same 404. A pending code stays valid.
    "browser.revokeOne": (ctx) => {
      const member = ctx.identity.userId!;
      const hash = service.store.revokeBrowser(member, ctx.params.id);
      if (hash === undefined)
        return fail(404, "browser_not_found", "No such paired browser");
      service.disconnect(member, true, hash);
      return noContent();
    },
    // A missing id and another member's id get the same 404, as above.
    "browser.reload": (ctx) => {
      const result = service.reload(ctx.identity.userId!, ctx.params.id);
      if (result === "browser_not_found")
        return fail(404, "browser_not_found", "No such paired browser");
      if (result === "browser_offline")
        return fail(409, "browser_offline", "The browser is not connected");
      if (result === "not_reloadable")
        return fail(
          409,
          "not_reloadable",
          "The browser has no newer extension files in place",
        );
      return noContent();
    },
    // The Apply of a browser-access ask (task 09e2ea81). A missing id and
    // another member's id get the same 404, as above.
    "browser.setAccess": async (ctx) => {
      const { from, access } = (ctx.body ?? {}) as Partial<
        Record<keyof BrowserSetAccessReq, unknown>
      >;
      if (!validBrowserAccess(from) || !validBrowserAccess(access))
        return fail(
          422,
          "invalid_request",
          "from and access are each {agents, members, openTabs}",
        );
      // A pick the browser holds may name a member who is gone since; only a
      // new one must be in the office.
      if (
        access.members.some(
          (id) => !from.members.includes(id) && !service.memberExists(id),
        )
      )
        return fail(
          422,
          "invalid_request",
          "access.members names a member who is not in the office",
        );
      const result = await service.setAccess(
        ctx.identity.userId!,
        ctx.params.id,
        from,
        access,
      );
      switch (result) {
        case "set":
          return noContent();
        case "browser_not_found":
          return fail(404, "browser_not_found", "No such paired browser");
        case "browser_offline":
          return fail(409, "browser_offline", "The browser is not connected");
        case "extension_outdated": {
          const browser = service.browserAccess(
            ctx.identity.userId!,
            ctx.params.id,
          );
          return fail(
            409,
            "extension_outdated",
            browser?.store
              ? `${storeOutdated(browser.name)} Until then, you can change the setting in the extension popup on that computer.`
              : "Update the Isomux extension in this browser first",
          );
        }
        case "access_changed":
          return fail(
            409,
            "access_changed",
            "The setting changed in the browser. Check it and apply again.",
          );
        case "timeout":
          return fail(
            504,
            "set_access_timeout",
            "The browser did not answer, so the setting may have changed",
          );
      }
    },
  };
}
