// An ask's link to an office page or an agent's chat (shared/office-links.ts).
// App provides the opener, which goes through the same doors as the rest of
// the office, so history and the page stack behave the same. With no opener
// the card draws no link.

import { createContext } from "react";
import type { PlainMessageKey } from "../shared/i18n/translate.ts";
import type {
  AutomationsTab,
  IntegrationsTab,
  LinkedSettingsSection,
  OfficeLink,
  Page,
  PageLink,
} from "../shared/office-links.ts";

export const OfficeLinkOpener = createContext<
  ((link: OfficeLink) => void) | null
>(null);

const PAGE_LABEL: Record<Page, PlainMessageKey> = {
  tasks: "common.tasks",
  cronjobs: "common.automations",
  apps: "common.apps",
  skills: "common.skills",
  integrations: "common.integrations",
  settings: "common.settings",
  asks: "asks.title",
};

// Also the Integrations page's sidebar rows.
export const TAB_LABEL: Record<IntegrationsTab, PlainMessageKey> = {
  providers: "integrations.tabs.providers",
  mcp: "integrations.tabs.mcp",
  secrets: "integrations.tabs.secrets",
  variables: "integrations.tabs.variables",
  voice: "integrations.tabs.voice",
  browser: "integrations.tabs.browser",
  computer: "integrations.tabs.computer",
  github: "integrations.tabs.github",
  "api-tokens": "settings.sidebar.apiTokens",
  messages: "integrations.tabs.messages",
};

// Also the Automations page's tabs.
export const AUTOMATIONS_TAB_LABEL: Record<AutomationsTab, PlainMessageKey> = {
  webhooks: "schedules.tab.webhooks",
  runs: "schedules.tab.runs",
};

const SECTION_LABEL: Record<LinkedSettingsSection, PlainMessageKey> = {
  signIn: "settings.part.signIn",
  mail: "settings.sidebar.mail",
  storage: "settings.sidebar.storage",
  enterprise: "settings.sidebar.enterprise",
  notifications: "settings.part.notifications",
};

/** The catalog key of the page, tab or section a link opens. */
export function officeLinkLabel(link: PageLink): PlainMessageKey {
  if (link.automationsTab) return AUTOMATIONS_TAB_LABEL[link.automationsTab];
  if (link.settingsSection) return SECTION_LABEL[link.settingsSection];
  return link.tab ? TAB_LABEL[link.tab] : PAGE_LABEL[link.page];
}
