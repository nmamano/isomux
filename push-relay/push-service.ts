// What the relay asks of Apple's and Google's push services.

export type PushMessage = {
  /** The phone's address at its push service. */
  token: string;
  /** The app's own id for the office, passed on as `o`. */
  id: string;
  /** The closed message, passed on as `m`. The relay cannot open it. */
  body: Uint8Array;
  /** Seconds that the service keeps the message for a phone that is off. */
  ttl: number;
  /** Two messages with one topic are about the same thing. */
  topic?: string;
};

/**
 * - taken: the service has the message.
 * - dead: the service says that this token will never work again. Only this
 *   makes an office drop the phone.
 * - refused: the service said no for any other reason. It can be our own
 *   setup (a wrong key, the wrong environment), so it says nothing about the
 *   phone.
 * - unavailable: no answer in time, or a fault or limit of the service.
 */
export type PushResult = "taken" | "dead" | "refused" | "unavailable";

export interface PushService {
  /** Never throws. Settles within the service's timeoutMs. */
  send(message: PushMessage): Promise<PushResult>;
  /** True when the service accepts our key. Needs no phone, never throws. */
  check(): Promise<boolean>;
  /** Waits for the running requests, then ends the connection. */
  close(): Promise<void>;
}
