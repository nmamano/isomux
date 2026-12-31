// The calls of the schedule REST tests (routes-cronjobs-*.test.ts). Each test
// file keeps its own server and stops it in its own afterEach.

import { expect } from "bun:test";
import { type TestServer } from "./harness.ts";
import type { CronjobListWire } from "../../shared/types.ts";

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface Res {
  status: number;
  body: unknown;
}

export async function api(
  srv: TestServer,
  path: string,
  init: {
    method?: string;
    body?: unknown;
    rawSessionId?: string;
    bearer?: string;
  } = {},
): Promise<Res> {
  const headers: Record<string, string> = {};
  if (init.bearer) headers["Authorization"] = `Bearer ${init.bearer}`;
  if (init.body !== undefined) headers["Content-Type"] = "application/json";
  const res = await srv.http(path, {
    method: init.method ?? "GET",
    headers,
    rawSessionId: init.rawSessionId,
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

// api as one caller, an agent or a member.
export type Caller = { bearer: string } | { rawSessionId: string };
export const apiAs = (
  srv: TestServer,
  path: string,
  caller: Caller,
  init: { method?: string; body?: unknown } = {},
): Promise<Res> => api(srv, path, { ...init, ...caller });

export const errCode = (r: Res) =>
  (r.body as { error?: { code?: string } } | null)?.error?.code;
// Status and error code together, so a refusal from an earlier check
// (a 404 room, a 400 cwd) cannot pass for the one under test.
export const outcome = (r: Res) => [r.status, errCode(r) ?? null];

export async function create(
  srv: TestServer,
  caller: Caller,
  body: Record<string, unknown>,
): Promise<CronjobListWire> {
  const made = await apiAs(srv, "/api/cronjobs", caller, {
    method: "POST",
    body,
  });
  expect(made.status).toBe(201);
  return made.body as CronjobListWire;
}

export const runById = (srv: TestServer, jobId: string, runId: string) =>
  srv.cronjobManager.getRunsForCronjob(jobId).find((r) => r.id === runId);
