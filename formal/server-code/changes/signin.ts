// The accept page's own check that a signed-in browser takes no other member's link.
import type { Changes } from "../code.ts";
import { all, exported, replaceFunction } from "../text.ts";

export const signin: Changes = {
  files: {
    "server/auth-middleware.ts": all(
      // The model gives the session's cookie as it is.
      replaceFunction("inviteIdentityConflict", (old) =>
        old.replace("readSessionCookie(req)", "(req as any).cookie"),
      ),
      exported("inviteIdentityConflict"),
    ),
  },
};
