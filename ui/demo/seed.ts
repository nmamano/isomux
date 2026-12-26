// Fills the demo office, once.
import { versionOf } from "../../shared/blob-version.ts";
import type { TaskItem } from "../../shared/types.ts";
import {
  LOBBY_ROOM_ID,
  DEFAULT_EFFORT,
  OPENCODE_DEFAULT_MODEL,
} from "../../shared/types.ts";
import { demoSubscriptionUsage } from "../demo-account-usage.ts";
import {
  DEMO_BACKEND_DEFAULTS,
  demoContextUsage,
  OFFICE_CHARACTERS,
} from "./characters.ts";
import { seedUsers } from "./members.ts";
import {
  DEMO_ROOM_LOOKS,
  DEMO_ROOM_NAMES,
  DEMO_ROOM_SKINS,
  seedDms,
  seedMembersChat,
} from "./rooms.ts";
import { seedCronjobs } from "./schedules.ts";
import { embedMode, state, users } from "./state.ts";
import { seedWebhooks } from "./webhooks.ts";

export let demoSeededAt = 0;

function seedOffice() {
  const chars = embedMode
    ? OFFICE_CHARACTERS.filter((c) => c.room === 0)
    : OFFICE_CHARACTERS;
  const maxRoom = Math.max(...chars.map((c) => c.room));
  if (maxRoom >= DEMO_ROOM_NAMES.length) {
    throw new Error("Every demo room needs an explicit name");
  }
  state.renameRoom(state.rooms[0].id, DEMO_ROOM_NAMES[0]);
  for (let i = 1; i <= maxRoom; i++)
    state.createRoom(DEMO_ROOM_NAMES[i], DEMO_ROOM_SKINS[i]);
  for (let i = 0; i <= maxRoom; i++) {
    const roomId = state.rooms[i].id;
    state.setRoomDecor(roomId, DEMO_ROOM_LOOKS[i].decor);
    state.setRoomPet(roomId, DEMO_ROOM_LOOKS[i].pet);
  }
  // The members before the agents: each agent names its manager.
  seedUsers();

  for (const char of chars) {
    const manager = users.get(char.manager.toLowerCase());
    if (!manager) throw new Error(`No demo member ${char.manager}`);
    const id = `demo-${char.name.toLowerCase().replace(/\s+/g, "-")}`;
    const backend = DEMO_BACKEND_DEFAULTS[char.agentType];
    state.addExistingAgent({
      id,
      name: char.name,
      desk: char.desk,
      roomId: state.rooms[char.room].id,
      cwd: char.cwd,
      outfit: char.outfit,
      permissionMode: backend.permissionMode,
      modelFamily: char.modelFamily,
      effort: DEFAULT_EFFORT,
      state: char.state,
      topic: char.topic,
      topicState: null,
      customInstructions: char.customInstructions,
      customInstructionsVersion: versionOf(char.customInstructions ?? ""),
      agentType: char.agentType,
      capabilities: backend.capabilities,
      codexSandbox: backend.codexSandbox,
      userId: manager.id,
      manager: manager.name,
      queue: [],
      sessionSwapping: false,
      turnMemberIds: [],
      subscriptionUsage: demoSubscriptionUsage(char.agentType),
      // Both sign-ins, so the demo shows the office tint beside the plain bars.
      signIn: char.desk % 2 === 0 ? "individual" : "office",
      contextUsage: demoContextUsage(char.desk, char.modelFamily),
      backgroundTasks: null,
    });
  }
  // The receptionist: the lobby's one agent, outside every room, as the real
  // server seeds it. The embed shows a single room and no lobby.
  if (!embedMode) {
    state.ensureLobby();
    const backend = DEMO_BACKEND_DEFAULTS.opencode;
    const modelFamily = OPENCODE_DEFAULT_MODEL;
    state.addExistingAgent({
      id: "demo-receptionist",
      name: "Receptionist",
      desk: 0,
      roomId: LOBBY_ROOM_ID,
      cwd: "~",
      outfit: {
        hat: "none",
        color: "#C97B4A",
        hair: "#3B2A20",
        hairStyle: "bun",
        skin: "#E8B48A",
        beard: "none",
        accessory: "glasses",
      },
      permissionMode: backend.permissionMode,
      modelFamily,
      effort: DEFAULT_EFFORT,
      state: "idle",
      topic: null,
      topicState: null,
      customInstructions: null,
      customInstructionsVersion: versionOf(""),
      agentType: "opencode",
      capabilities: backend.capabilities,
      userId: null,
      manager: null,
      queue: [],
      sessionSwapping: false,
      turnMemberIds: [],
      subscriptionUsage: null,
      contextUsage: demoContextUsage(0, modelFamily),
    });
  }
}

let seeded = false;
export function ensureSeeded() {
  if (seeded) return;
  seeded = true;
  demoSeededAt = Date.now();
  seedOffice();
  seedCronjobs();
  seedWebhooks();
  seedMembersChat(Date.now());
  seedDms(Date.now());
  state.setOfficeSettings(
    "Be concise. No paragraphs when bullets will do. Never push to main without asking. Draft, never send, anything that goes out under a member's name.",
    null,
    "AntiFeed Office",
  );
  const now = Date.now();
  // The board opens filtered to the room the visitor is standing in, so tasks
  // seeded with no roomId (= office-global) left the demo's board reading "No
  // tasks". Most of these sit in the first room; one stays global so the
  // Global filter has something behind it too. Rooms the embed leaves out
  // take their tasks with them.
  const roomOf = (name: (typeof DEMO_ROOM_NAMES)[number]) =>
    state.rooms.find((r) => r.name === name)?.id;
  const day = 86400000;
  const hour = 3600000;
  // Rooms the embed leaves out take their tasks with them.
  const tasks: Omit<TaskItem, "version">[] = [
    {
      id: "a1b2c3d4",
      title: "Slack: messages sent during a reconnect are never handled",
      description:
        "Send three Slack messages while AntiFeed reconnects: none of them reaches the feed or gets handled.",
      priority: "P1",
      status: "in_progress",
      assignee: "Dev Worker 1",
      createdBy: "Support",
      createdAt: now - 2 * day,
      roomId: roomOf("AntiFeed Dev"),
    },
    {
      id: "e5f6a7b8",
      title: "Annual billing plan",
      description: "Offer a yearly plan at two months free, next to monthly.",
      priority: "P2",
      status: "in_progress",
      assignee: "Dev Worker 2",
      createdBy: "Maya",
      createdAt: now - 5 * day,
      roomId: roomOf("AntiFeed Dev"),
    },
    {
      id: "b3c4d5e6",
      title: "Outlook calendar import fails for some accounts",
      description:
        "A user reports that connecting an Outlook calendar does nothing.",
      status: "open",
      createdBy: "Support",
      createdAt: now - 5 * hour,
      roomId: roomOf("AntiFeed Dev"),
    },
    {
      id: "d1e2f3a4",
      title: "Sign-in: the reset link stays valid after use",
      description:
        "A password reset link works a second time. Found by the Security Auditor.",
      priority: "P1",
      status: "open",
      createdBy: "Security Auditor",
      createdAt: now - 3 * hour,
      roomId: roomOf("AntiFeed Dev"),
    },
    {
      id: "c5d6e7f8",
      title: "2.0 launch campaign",
      description: "Blog post, newsletter, social posts and a launch ad.",
      priority: "P1",
      status: "in_progress",
      assignee: "Growth PM",
      createdBy: "Omar",
      createdAt: now - 4 * day,
      roomId: roomOf("AntiFeed Growth"),
    },
    {
      id: "a9b8c7d6",
      title: "Update 3 packages with security advisories",
      priority: "P2",
      status: "in_progress",
      assignee: "Dependency Watch",
      createdBy: "Marco",
      createdAt: now - day,
      roomId: roomOf("AntiFeed Security"),
    },
    {
      id: "e1f2a3b4",
      title: "Help articles for the 2.0 rules",
      priority: "P2",
      status: "in_progress",
      assignee: "Help Center",
      createdBy: "Nadia",
      createdAt: now - 2 * day,
      roomId: roomOf("AntiFeed Support"),
    },
    {
      id: "f7a8b9c0",
      title: "Offline maps take too much storage",
      priority: "P2",
      status: "in_progress",
      assignee: "Hiking Maps",
      createdBy: "Marco",
      createdAt: now - 3 * day,
      roomId: roomOf("Side Projects"),
    },
    {
      id: "b5c6d7e8",
      title: "Book a table for Mom's birthday",
      status: "open",
      assignee: "Family Calendar",
      createdBy: "Lena",
      createdAt: now - 6 * hour,
      roomId: roomOf("Family"),
    },
    {
      id: "c9d0e1f2",
      title: "Renew the antifeed domain before it expires",
      priority: "P2",
      status: "open",
      assignee: "Dev PM",
      createdBy: "Maya",
      createdAt: now - 7 * day,
    },
  ];
  state.setTasksDirect(
    tasks.filter((task) => task.roomId !== undefined || task.id === "c9d0e1f2"),
  );
}
