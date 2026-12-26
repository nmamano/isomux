// Who set a tab's mute last; extensionId when an extension did.
interface ChromeMutedInfo {
  muted: boolean;
  reason?: string;
  extensionId?: string;
}
interface ChromeDebuggee {
  tabId: number;
  sessionId?: string;
}
declare const chrome: {
  alarms: {
    create(name: string, options: { delayInMinutes: number }): Promise<void>;
    clear(name: string): Promise<boolean>;
    onAlarm: { addListener(callback: (alarm: { name: string }) => void): void };
  };
  action: {
    setBadgeText(options: {
      text: string | null;
      tabId?: number;
    }): Promise<void>;
    setBadgeBackgroundColor(options: {
      color: string;
      tabId?: number;
    }): Promise<void>;
    setTitle(options: { title: string; tabId?: number }): Promise<void>;
  };
  windows: {
    update(id: number, options: { focused: boolean }): Promise<unknown>;
    create(options: {
      focused?: boolean;
      state?: "normal" | "minimized";
      url?: string;
      left?: number;
      top?: number;
      width?: number;
      height?: number;
    }): Promise<{ id?: number; tabs?: { id?: number }[] }>;
    get(id: number): Promise<{ id?: number; state?: string }>;
    getLastFocused(options: { windowTypes: "normal"[] }): Promise<{
      id?: number;
      focused?: boolean;
      state?: string;
      left?: number;
      top?: number;
      width?: number;
      height?: number;
    }>;
  };
  management: {
    getSelf(): Promise<{ installType: string }>;
  };
  runtime: {
    id: string;
    getURL(path: string): string;
    getManifest(): { version: string };
    reload(): void;
    sendMessage(message: unknown): Promise<unknown>;
    onMessage: {
      addListener(
        callback: (
          message: unknown,
          sender: { id?: string; url?: string },
          reply: (value: unknown) => void,
        ) => boolean | undefined,
      ): void;
    };

    onStartup: { addListener(callback: () => void): void };
    onInstalled: {
      addListener(callback: (details: { reason: string }) => void): void;
    };
  };
  storage: {
    local: {
      set(value: Record<string, unknown>): Promise<void>;
      // null reads every key.
      get(keys: string | string[] | null): Promise<Record<string, unknown>>;
      remove(keys: string | string[]): Promise<void>;
      setAccessLevel(options: {
        accessLevel: "TRUSTED_CONTEXTS";
      }): Promise<void>;
    };
    session: {
      set(value: Record<string, unknown>): Promise<void>;
      get(key: string | null): Promise<Record<string, unknown>>;
      remove(key: string): Promise<void>;
    };
    onChanged: {
      addListener(
        callback: (changes: Record<string, unknown>, area: string) => void,
      ): void;
    };
  };
  scripting: {
    executeScript<T>(injection: {
      target: { tabId: number; allFrames?: boolean };
      func: () => T;
    }): Promise<{ frameId: number; result?: T }[]>;
  };
  webNavigation: {
    onCreatedNavigationTarget: {
      addListener(
        callback: (event: { sourceTabId: number; tabId: number }) => void,
      ): void;
    };
  };
  tabs: {
    onUpdated: {
      addListener(
        callback: (tabId: number, change: { status?: string }) => void,
      ): void;
    };
    query(options: { active: boolean; currentWindow: boolean }): Promise<
      {
        id?: number;
        url?: string;
        title?: string;
        active?: boolean;
        windowId?: number;
        mutedInfo?: ChromeMutedInfo;
      }[]
    >;
    get(id: number): Promise<{
      id?: number;
      url?: string;
      active?: boolean;
      windowId?: number;
      mutedInfo?: ChromeMutedInfo;
    }>;
    update(
      id: number,
      options: { active?: boolean; autoDiscardable?: boolean; muted?: boolean },
    ): Promise<{ windowId: number; mutedInfo?: ChromeMutedInfo }>;
    create(options: {
      windowId?: number;
      url?: string;
      active?: boolean;
    }): Promise<{ id?: number; windowId?: number }>;
    remove(ids: number | number[]): Promise<void>;
  };
  debugger: {
    getTargets(): Promise<{ id: string; tabId?: number; type: string }[]>;
    attach(target: ChromeDebuggee, version: string): Promise<void>;
    detach(target: ChromeDebuggee): Promise<void>;
    sendCommand(
      target: ChromeDebuggee,
      method: string,
      params?: Record<string, unknown>,
    ): Promise<unknown>;
    onEvent: {
      addListener(
        callback: (
          source: ChromeDebuggee,
          method: string,
          params?: Record<string, unknown>,
        ) => void,
      ): void;
    };
    onDetach: {
      addListener(
        callback: (source: ChromeDebuggee, reason: string) => void,
      ): void;
    };
  };
};
