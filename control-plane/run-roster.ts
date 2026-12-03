// WHICH HANDLERS THE TICK LOOP IS BUILT FROM, in one place a test can read.
//
// This used to be an array literal inside `cli.ts`'s `makeTicker`, and `cli.ts`
// runs `main()` at import - so nothing could read the roster without running
// the CLI. That mattered more than it sounds: the grant matrix is derived from
// what the deployed command reaches, and the roster is the first half of that
// derivation. With the list unreadable, the audit's only pin was a
// hand-maintained copy, and a handler added here would touch a new table while
// every test about the matrix stayed green - which is the same class of
// omission that left the invite seam unable to read a reservation row
// (reviewer finding, 2026-08-12).
//
// So the composition lives here, `cli.ts` calls it, and
// `cmdrun-reachability.test.ts` reads the ACTUAL roster and requires every kind
// in it to be audited. A handler added to this function fails that test.
//
// IT DECIDES NOTHING. Every choice - which handlers exist, what
// `allowedAssetStates` means, and which provider means each handler receives -
// is stated where it was made; moving the list did not move any of it.

import { cancelAssetHandler, removeDnsHandler } from "./deprovision.ts";
import {
  type HandlerDeps,
  boxHandlers,
  createInstanceHandler,
  waitForAddressHandler,
} from "./handlers.ts";
import type { CreateCoordinator } from "./create-coordinator.ts";
import { rebootHandler } from "./reboot.ts";
import {
  paymentNoticeHandler,
  paymentReminderHandler,
  type PaymentNoticeDeps,
} from "./payment-notice.ts";
import { powerOnHandler } from "./resume.ts";
import { powerOffHandler } from "./stripe/suspension.ts";
import { checkoutExpiryHandler } from "./reinstatement-operations.ts";
import type { StripeClient } from "./stripe/client.ts";
import type { StripeObjectReader } from "./stripe/reader.ts";
import type { Handler } from "./tick.ts";
import type { InstanceView } from "./provider.ts";

/**
 * The provider verbs the credential-dependent handlers need, or nothing.
 *
 * Bound verb by verb rather than as an adapter, and that is a rule rather than
 * a style: a handler holding the adapter also holds paid create. The create
 * handler receives a ready-made narrow coordinator instead. Types come FROM
 * the handlers, so a changed handler parameter cannot leave this interface
 * behind.
 */
export interface ProviderVerbs {
  reboot: Parameters<typeof rebootHandler>[0]["reboot"];
  powerOff: Parameters<typeof powerOffHandler>[0]["powerOff"];
  powerOn: Parameters<typeof powerOnHandler>[0]["powerOn"];
  cancel: Parameters<typeof cancelAssetHandler>[0]["cancel"];
  getAsset: Parameters<typeof cancelAssetHandler>[0]["get"];
  getAddress: (providerId: string) => Promise<InstanceView>;
}

/**
 * THE PRODUCT SET for a cancel, not a test-box guard.
 *
 * After R-2026-08-10-3 the asset is deliberately not cancel-scheduled during
 * retention, so `active` is the state that legitimately exists at
 * `deprovision_due`; `cancel_scheduled` is here because a term that was already
 * ending is not a reason to refuse. The loop's one-box restriction lives in
 * `exercises/cancel-asset-probe.ts`.
 */
export const CANCEL_ALLOWED_ASSET_STATES = [
  "active",
  "cancel_scheduled",
] as const;

/**
 * The kinds that exist ONLY when provider credentials do.
 *
 * Named here, beside the branch that registers them, so the deployed process
 * can report whether it has provider means by asking the roster it actually
 * built. `set_dns` and `remove_dns` are deliberately absent. They DO mutate,
 * but through the Cloudflare writer injected into the handler deps rather than
 * through provider credentials, so provider means do not gate them and they
 * are registered either way. Note the cost of registering them either way: a
 * deployment with no Cloudflare writer registers them anyway, so a missing
 * credential surfaces as a retrying operation with attention raised, not as
 * slice 2's no-handler condition.
 */
export const PROVIDER_DEPENDENT_KINDS = [
  "create_instance",
  "wait_for_address",
  "reboot",
  "power_off",
  "power_on",
  "cancel_asset",
] as const;

/**
 * Every handler the tick loop registers.
 *
 * Paid create and provider-address discovery are registered only when both the
 * provider verbs and the narrow create coordinator are present. Without them,
 * an enqueued provider operation fails visibly through the no-handler path.
 *
 * WITHOUT PROVIDER CREDENTIALS the provider handlers stay UNREGISTERED rather
 * than stubbed, the same choice slice 3 made for power_off: an enqueued
 * operation then surfaces as slice 2's no-handler condition - a failed
 * operation with attention raised - instead of looking like work that quietly
 * did nothing.
 */
export function tickerHandlerRoster(args: {
  box: HandlerDeps;
  provider: ProviderVerbs | null;
  create?: {
    coordinator: CreateCoordinator;
    createRequest: NonNullable<HandlerDeps["createRequest"]>;
  } | null;
  report: (line: string) => void;
  stripe?: { client: StripeClient; reader: StripeObjectReader } | null;
  /** The mail sender, only when the provisioner holds the Resend key. Without
   * it a payment_notice or payment_reminder surfaces through the no-handler
   * path; the payment deletion stays held for the notice, not the reminder. */
  mail?: { send: PaymentNoticeDeps["send"] } | null;
}): Handler[] {
  const { box, provider, report } = args;
  const provision =
    provider && args.create
      ? {
          ...box,
          coordinator: args.create.coordinator,
          createRequest: args.create.createRequest,
          getCreatedAsset: provider.getAddress,
        }
      : box;
  return [
    ...(provider && args.create
      ? [createInstanceHandler(provision), waitForAddressHandler(provision)]
      : []),
    ...boxHandlers(provision),
    ...(provider
      ? [
          rebootHandler({ reboot: provider.reboot, report }),
          powerOffHandler({ powerOff: provider.powerOff, report }),
          powerOnHandler({ powerOn: provider.powerOn, report }),
          cancelAssetHandler({
            cancel: provider.cancel,
            // The reconcile read after a refused cancel. Contabo answers a
            // second cancel with 422 (measured 2026-08-10), so without this the
            // operation would retry into a permanent error.
            get: provider.getAsset,
            allowedAssetStates: [...CANCEL_ALLOWED_ASSET_STATES],
            report,
          }),
        ]
      : []),
    // No provider credential needed: remove_dns uses the injected Cloudflare writer.
    removeDnsHandler({ report, officeDns: box.officeDns }),
    ...(args.stripe ? [checkoutExpiryHandler(args.stripe)] : []),
    ...(args.mail
      ? [
          paymentNoticeHandler({ send: args.mail.send, report }),
          paymentReminderHandler({ send: args.mail.send, report }),
        ]
      : []),
  ];
}
