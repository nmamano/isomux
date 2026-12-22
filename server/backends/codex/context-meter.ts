// The token totals of a Codex thread: the usage that is new since the last
// report, and how full the context is.

import type { ContextUsage, NormalizedEvent, TokenUsage } from "../types.ts";
import type { ThreadTokenUsageUpdatedNotification } from "./_generated/v2/ThreadTokenUsageUpdatedNotification.ts";
import {
  codexModelCall,
  codexTokenUsage,
  subtractTokenUsage,
} from "./token-usage.ts";
import { modelDisplayLabel } from "./models.ts";

export class CodexContextMeter {
  // Running totals from Codex's cumulative tokenUsage notifications. We diff
  // against this when emitting usage_update so the orchestrator's accumulator
  // (which sums deltas) gets the right value.
  private lastCumulativeUsage: TokenUsage = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadInputTokens: 0,
    cacheCreationInputTokens: 0,
  };
  // Resumed threads only. Codex's `total` counts from thread start, and after
  // thread/resume codex may replay the last persisted usage under an old
  // turnId. A notification counts toward usage only when its turnId is a turn
  // this session saw start; the first such one sets the baseline to
  // total - last, so the pre-resume lifetime is never emitted again.
  private ownTurnIds = new Set<string>();
  private resumeBaselineSet = false;
  // Window size from the latest tokenUsage notification; the /context
  // denominator. Null until the first notification arrives.
  private modelContextWindow: number | null = null;
  // Latest snapshot for /context. We use the `last` (most recent turn) field
  // of the tokenUsage notification, not `total` (cumulative-since-thread-
  // start). `last.inputTokens` is the prompt size of the last turn - i.e.
  // what was in context when the model spoke - and `last.outputTokens` is
  // what was appended after. Together they approximate the context fullness
  // heading into the next turn. Using `total.*` here would mis-report cache
  // re-reads (which sum across turns) as live context usage. Null until the
  // first notification arrives: on a new thread, after the first turn; on a
  // resumed thread, codex 0.160.0 replays the last persisted usage right
  // after thread/resume, before any turn (measured 2026-10-19).
  private lastTurnBreakdown: {
    inputNewTokens: number;
    inputCachedTokens: number;
    outputTokens: number;
    reasoningOutputTokens: number;
  } | null = null;

  constructor(
    private readonly opts: { resumed: boolean; modelFamily: string },
    private readonly emit: (ev: NormalizedEvent) => void,
  ) {}

  // A turn this session saw start: its reports count toward usage.
  ownTurnStarted(turnId: string): void {
    this.ownTurnIds.add(turnId);
  }

  // Wire shape: ThreadTokenUsageUpdatedNotification (v2). The payload
  // carries two breakdowns: `total` (cumulative since thread start) and
  // `last` (most recent turn only). We use them for different things:
  //   - `total` → usage_update delta (lifetime billing accounting)
  //   - `last`  → /context snapshot (current context fullness)
  // TokenUsageBreakdown field semantics (per OpenAI):
  //   inputTokens   = prompt total (incl. cache hits)
  //   cachedInputTokens = subset that came from cache
  //   outputTokens  = completion tokens (reasoning is a subset for
  //                    reasoning-capable models, not separate)
  //   reasoningOutputTokens = reasoning subset of outputTokens
  // Translation to our Claude-style TokenUsage:
  //   ours inputTokens = inputTokens - cachedInputTokens (new prompt)
  //   ours cacheReadInputTokens = cachedInputTokens
  //   ours cacheCreationInputTokens = 0 (Codex doesn't separate)
  //   ours outputTokens = outputTokens (reasoning already included)
  update(notif: ThreadTokenUsageUpdatedNotification | null | undefined): void {
    const tu = notif?.tokenUsage;
    if (!tu) return;
    // `total` drives the cumulative usage_update event (lifetime billing).
    const cumulative = codexTokenUsage(tu.total);
    let delta: TokenUsage = codexTokenUsage(null);
    const resumed = this.opts.resumed;
    // On a resumed thread, a report for a turn this session did not start
    // (the resume replay) emits a zero delta: it still refreshes /context.
    const own = !resumed || this.ownTurnIds.has(notif.turnId);
    if (own) {
      if (resumed && !this.resumeBaselineSet) {
        // The first report of a turn has total = pre-turn total + last.
        this.lastCumulativeUsage = subtractTokenUsage(
          cumulative,
          codexTokenUsage(tu.last),
        );
        this.resumeBaselineSet = true;
      }
      delta = subtractTokenUsage(cumulative, this.lastCumulativeUsage);
      this.lastCumulativeUsage = cumulative;
    }
    // `last` drives the /context snapshot (current context fullness).
    const last = tu.last;
    const lastInput = last.inputTokens;
    const lastCached = last.cachedInputTokens;
    const lastOutput = last.outputTokens;
    const lastReasoning = last.reasoningOutputTokens;
    if (tu.modelContextWindow !== null) {
      this.modelContextWindow = tu.modelContextWindow;
    }
    this.lastTurnBreakdown = {
      inputNewTokens: Math.max(0, lastInput - lastCached),
      inputCachedTokens: lastCached,
      outputTokens: Math.max(0, lastOutput - lastReasoning),
      reasoningOutputTokens: lastReasoning,
    };
    // The call first, so the usage_update's ledger write carries it.
    if (own) this.emit(codexModelCall(last));
    this.emit({ kind: "usage_update", tokenUsage: delta });
  }

  async getContextUsage(): Promise<ContextUsage | null> {
    // Codex doesn't expose a context-usage RPC; we synthesize one from the
    // last-turn breakdown cached in the `thread/tokenUsage/updated` handler.
    // See the lastTurnBreakdown field comment for why `last.*` is the right
    // signal (vs `total.*`, which sums cache re-reads across turns).
    if (
      this.lastTurnBreakdown === null ||
      this.modelContextWindow === null ||
      this.modelContextWindow <= 0
    ) {
      return null;
    }
    const maxTokens = this.modelContextWindow;
    const b = this.lastTurnBreakdown;
    const totalTokens =
      b.inputNewTokens +
      b.inputCachedTokens +
      b.outputTokens +
      b.reasoningOutputTokens;
    const percentage = Math.min(100, (totalTokens / maxTokens) * 100);
    const categories = [
      { name: "Input (new)", tokens: b.inputNewTokens },
      { name: "Input (cached)", tokens: b.inputCachedTokens },
      { name: "Output", tokens: b.outputTokens },
      { name: "Reasoning", tokens: b.reasoningOutputTokens },
    ];
    return {
      model: modelDisplayLabel(this.opts.modelFamily),
      totalTokens,
      maxTokens,
      percentage,
      categories,
      // No compactAtTokens: where Codex compacts is not knowable at runtime,
      // so the automatic handoff uses its token and 85% limits alone. With the
      // upstream defaults (codex-rs 0.153.4: openai_models.rs
      // auto_compact_token_limit = min(configured limit, 90% of the raw
      // window); turn_context.rs reports the usable window, 95% of the raw
      // one), Codex compacts at 0.9 raw and the 85% limit fires at 0.8075 raw,
      // about 25k tokens earlier on a 272k model. But the model catalog can
      // come from the backend, config.toml can set
      // model_auto_compact_token_limit, and app-server reports neither
      // (config/read gives only a configured limit; Model has no such field).
    };
  }
}
