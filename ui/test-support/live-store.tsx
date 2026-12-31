// A component over the real reducer, for a test that sends session contexts.
// Load it with `await import(...)` after setUpDomTestFile().
import type { ReactElement } from "react";
import type { SessionContext } from "../../shared/types.ts";
import { DispatchCtx, StateCtx, reducer } from "../store.tsx";
import { LanguageProvider } from "../i18n.tsx";
import { stateWithSelfUser } from "./language-fixture.tsx";

export function StoreCtxOf(element: ReactElement) {
  let state = { ...stateWithSelfUser("en"), connected: true };
  let changed = () => {};
  const dispatch = (action: Parameters<typeof reducer>[1]) => {
    state = reducer(state, action);
    changed();
  };
  return {
    dispatch,
    onChange: (next: () => void) => void (changed = next),
    tree: () => (
      <StateCtx.Provider value={state}>
        <DispatchCtx.Provider value={dispatch}>
          <LanguageProvider>{element}</LanguageProvider>
        </DispatchCtx.Provider>
      </StateCtx.Provider>
    ),
    session: (over: Partial<SessionContext>) =>
      dispatch({
        type: "session_context",
        context: { ...stateWithSelfUser("en").sessionContext!, ...over },
      }),
  };
}
