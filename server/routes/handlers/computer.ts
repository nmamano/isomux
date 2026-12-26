import { fail, ok, noContent, file, type RouteHandler } from "../executor";
import type { CompanionBinary } from "../../companion-build";
import type { ComputerService } from "../../computer-service";
import { callerLive } from "../../auth";
import { callerRefusal } from "../../company-sign-in/caller-refusal";

export function computerHandlers(
  service: ComputerService,
  options: {
    // The office origin the companion connects to.
    origin(): string;
    // Builds the companion for Windows, or null when it cannot.
    companionExe(): Promise<CompanionBinary | null>;
    // Builds the Mac companion zip, or null when it cannot.
    companionMacZip(): Promise<string | null>;
  },
): Record<string, RouteHandler> {
  return {
    "computer.get": (ctx) => ok(service.status(ctx.identity.userId!)),
    // A pairing key is the office origin and a single-use code; the member
    // pastes it into the companion.
    "computer.pair": (ctx) => {
      // Checked at the mint, as browser.pair.
      if (!callerLive(ctx.identity.userId, ctx.callerSessionIdHash))
        return callerRefusal(ctx);
      const { code, expiresAt } = service.store.pair(ctx.identity.userId!);
      return ok({ key: `${options.origin()}#${code}`, expiresAt });
    },
    // A missing id and another member's id get the same 404.
    "computer.revokeOne": (ctx) => {
      const member = ctx.identity.userId!;
      const hash = service.store.revokeComputer(member, ctx.params.id);
      if (hash === undefined)
        return fail(404, "computer_not_found", "No such paired computer");
      service.disconnect(member, hash);
      return noContent();
    },
    "computer.download": async () => {
      const binary = await options.companionExe();
      if (!binary)
        return fail(
          503,
          "companion_unavailable",
          "The office could not build the companion. Its log says why.",
        );
      return file(
        binary.path,
        "application/vnd.microsoft.portable-executable",
        {
          "Cache-Control": "no-store",
          "Content-Disposition": 'attachment; filename="isomux-companion.exe"',
        },
      );
    },
    "computer.downloadMac": async () => {
      const path = await options.companionMacZip();
      if (!path)
        return fail(
          503,
          "companion_unavailable",
          "The office could not build the companion. Its log says why.",
        );
      return file(path, "application/zip", {
        "Cache-Control": "no-store",
        "Content-Disposition":
          'attachment; filename="isomux-companion-mac.zip"',
      });
    },
  };
}
