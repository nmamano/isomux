import {
  OFFICE_MARKER_HEADER,
  fields,
  type Fields,
} from "../shared/browser-extension-protocol";

// Which events of a page the office gets (task 42b421d9). The events of all
// requests are almost all the bytes of a heavy page, and on a slow line the
// answers to commands wait behind them. The office reads only the requests
// that load a page or a frame.
//
// documents: the ids of those requests in flight in this tab. By id and not
// by session, as a frame's request can start in its parent's session and end
// in its own. params is Chrome's object, which others read too: a change goes
// into a copy.
export function eventForOffice(
  documents: Set<string>,
  method: string,
  params: Fields,
): Fields | undefined {
  // The office reads neither, and a page can log without end.
  if (method === "Runtime.consoleAPICalled" || method === "Log.entryAdded")
    return;
  if (!method.startsWith("Network.")) return params;
  const id = params.requestId;
  if (typeof id !== "string") return;
  const isDocument = params.type === "Document" || documents.has(id);
  switch (method) {
    case "Network.requestWillBeSent":
      if (!isDocument) return;
      documents.add(id);
      return {
        ...params,
        // The call stack is most of the event on a heavy page.
        initiator: { type: fields(params.initiator ?? {}).type },
        // The extra info stays here, so the client must not wait for it.
        ...("redirectHasExtraInfo" in params
          ? { redirectHasExtraInfo: false }
          : {}),
      };
    case "Network.responseReceived":
      if (!isDocument && !fromOffice(params)) return;
      return { ...params, hasExtraInfo: false };
    case "Network.loadingFinished":
    case "Network.loadingFailed":
      documents.delete(id);
      return isDocument ? params : undefined;
  }
}

// How the office learns the address of another office.
function fromOffice(params: Fields): boolean {
  const { headers } = fields(params.response ?? {});
  return (
    !!headers &&
    typeof headers === "object" &&
    Object.keys(headers).some(
      (name) => name.toLowerCase() === OFFICE_MARKER_HEADER,
    )
  );
}

// The handles of the objects a page logged. Chrome keeps each object until
// its handle is released, and the office never sees these.
export function loggedObjects(method: string, params: Fields): string[] {
  const args =
    method === "Runtime.consoleAPICalled"
      ? params.args
      : method === "Log.entryAdded"
        ? fields(params.entry ?? {}).args
        : undefined;
  if (!Array.isArray(args)) return [];
  return args
    .map((arg) => (arg as Fields | null)?.objectId)
    .filter((id): id is string => typeof id === "string");
}
