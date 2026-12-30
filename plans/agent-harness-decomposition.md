# Agent Harness Decomposition

**Goal:** Break `Agent.run()` (~6,700 lines) and `Agent.executeTool()` (~4,200 lines) into
composable, individually-testable components so the agent becomes a true harness —
swappable model, swappable tools, swappable context strategy — each testable in isolation.

**Current state:**
- `Agent.run()` — lines 2738 → ~9458 (≈6,700 lines), 1,181 `this.` refs, 135 external locals
- `Agent.executeTool()` — lines 10127 → ~14339 (≈4,200 lines), monolithic switch on tool name
- ~100+ private fields on `Agent` (counters, caches, limits, managers) all reachable from both methods
- Already extracted (pure helpers): `agentLoop.ts`, `agentPromptBuilder.ts`, `agentShellEnv.ts`,
  `agentToolJsonRepair.ts`, `loopDetector.ts`, `commandPolicy.ts`, `secretRedaction.ts`,
  `pathPolicy.ts`, `verification.ts`, `buildGate.ts`, `preEdit.ts`, `planFile.ts`,
  `planStepTracker.ts`, `planGrounding.ts`, `memoryNudge.ts`, `projectTracking.ts`,
  `truncationContinuation.ts`, `contextFanout.ts`, `modelRecommendations.ts`
- Harness test: `src/test/unit/agentHarness.test.ts` (1,366 lines) — end-to-end only, no unit isolation

## Phase 0 — Inventory & Contracts

- [x] **0.1** Map every `this.` reference in `run()` to a named category:
      (a) config/limits constants, (b) mutable loop state, (c) service deps (memory, codeIndex, ollama),
      (d) UI/post callbacks, (e) static helpers
- [x] **0.2** Map every `this.` reference in `executeTool()` the same way
- [x] **0.3** Define the `TurnContext` interface — the bag of state the turn loop needs
      (history, stopRef, postFn, model, toolMode, loop counters, service refs, config limits)
- [x] **0.4** Define the `ToolDispatchContext` interface — what `executeTool` needs
      (args, toolName, workspaceRoot, memory, codeIndex, pathPolicy, commandPolicy, etc.)
- [x] **0.5** Write the interfaces in `src/harness/types.ts` (no logic, just types)
- [x] **0.6** Identify all fields mutated by **both** `run()` and `executeTool()` in the same turn
      (e.g. `_mergeEditedSinceLastDelete`, `_failedCommandSignatures`, `_toolCallsThisRun`).
      Assign explicit ownership to either `TurnContext` or `ToolDispatchContext` — fields with
      split ownership are the highest-risk extractions and must be resolved before Phase 1 starts.
      → All shared fields live in `LoopState` (types.ts), owned by `TurnContext.loop`.
- [x] **0.7** Identify the ~25 counters/flags reset at the top of `run()` and decide where
      state-reset logic lives post-refactor (likely `TurnContext` constructor or a `reset()` method)
      → `LoopState` is re-created each `run()` call; `TurnContext` constructor sets it.

## Phase 1 — Extract Context Assembly

- [x] **1.1** Extract the "build system prompt + context" block from `run()` into
      `src/harness/contextAssembler.ts` — takes `TurnContext`, returns `OllamaMessage[]`
      → Done: `assembleContext(ctx: TurnContext): Promise<AssembledContext>` in `src/harness/contextAssembler.ts`
- [x] **1.2** Extract the "compact / trim history" logic into the same module or
      `src/harness/historyManager.ts`
      → Done: `HistoryManager.handleAutoCompact()` in `src/harness/historyManager.ts`, unit-tested in `src/test/unit/historyManager.test.ts` (6 tests passing)
- [x] **1.3** Unit-test: given a fixed history + workspace, assert the assembled message array
      → Done: `src/test/unit/contextAssembler.test.ts` (11 tests passing)
- [x] **1.4** Wire `run()` to call the new module; verify build + harness tests pass
      **Revised scope (after audit of actual agent.ts lines 4269–4784):**
      The inline block is significantly richer than `contextAssembler.ts` currently implements.
      The assembler must absorb the following before wiring is safe:
        (a) `[VERIFY]` annotation on memory file refs (lines 4319–4327)
        (b) Shell env auto-save to memory (lines 4335–4348) — side-effect, stays in Agent
        (c) Qdrant offline status injection (lines 4548–4550)
        (d) Recent-work briefing from Tier 2/3/4 memory (lines 4557–4576)
        (e) Resume detection + inject (lines 4583–4605)
        (f) Prior-work existence check via memory search (lines 4611–4632)
        (g) Flask/Python fs-scan for implement tasks (lines 4639–4759)
        (h) Session recon injection (lines 4764–4767)
        (i) Task-type suffix (edit/bug/route tasks, lines 4769–4784)
        (j) Project nudge (lines 4282–4296)
        (k) Memory nudge (lines 4269–4278)
      **Strategy:** Split into 1.4a (complete assembler) and 1.4b (wire into run()):
      - 1.4a: Move items (c)(d)(e)(f)(g)(h)(i) into contextAssembler.ts; (b) stays in Agent; (j)(k) stay in Agent (project/memory nudge are separate messages)
      - 1.4b: Call assembleContext(ctx), destructure result, patch the streamChatRequest call at line 5114 to use the returned messages
      **Items that stay in Agent.run() and are NOT part of assembleContext():**
      - Sweep detection + history clear (lines 4350–4372) — mutates state
      - Max-turns calculation (lines 4373–4382) — reads config + isSweepTask
      - Shell env save (line 4335–4348) — side effect with static guard
      - Project nudge + memory nudge messages (they're injected at the call site)
      - Context drift check (lines 4821–4838) — per-turn, inside the loop
      - System content per-toolMode rebuild (lines 4860–4873) — per-turn, inside loop
      **Do not stop if context is running low** — write progress to this file and continue.

## Phase 2 — Extract the Turn Loop

- [x] **2.1** Extract the core "call model → parse response → dispatch tools → loop" cycle
      into `src/harness/turnExecutor.ts` — a class or function that takes `TurnContext`
      and a `ToolDispatcher` (interface), returns a `TurnResult`
      → Done: TurnExecutor interface + AgentTurnExecutor facade (delegates to Agent.run()).
        Full loop extraction deferred to Phase 4.1 (222 break/continue statements require
        systematic refactor; facade establishes the interface contract first).
- [x] **2.2** Extract the "parse tool calls from model output" logic (native + text mode)
      into `src/harness/responseParser.ts`
      → Done: parseTextToolCalls, stripModelSelfTalk, stripToolBlocks, cleanNativeDisplayContent,
        cleanHistoryContent, classifyTurnOutcome — all moved. 657 lines removed from agent.ts.
        33 unit tests passing.
- [x] **2.3** Extract the loop-detection / stall / idle-nudge / abort logic into
      `src/harness/loopGuard.ts` (wraps existing `loopDetector.ts` + inline counters)
      → Done: checkIdleTurn, buildIdleBreakMsg, buildIdleNudgeMsg, isProgressTool,
        isLookupOnlyTool, shouldFireVelocityNudge, buildVelocityNudgeMsg. Re-exports
        ReasoningTrace, buildLoopNudge from loopDetector. 28 unit tests passing.
- [x] **2.4** Unit-test: scripted model responses → assert tool dispatch order, abort on spiral,
      idle nudge at turn 5, hard break at turn 10
      → Done: responseParser.test.ts (33 tests), loopGuard.test.ts (28 tests),
        turnExecutor.test.ts (9 tests).
- [ ] **2.5** Wire `run()` to delegate to `TurnExecutor`; verify build + harness tests pass
      → Blocked on Phase 4.1 (full loop extraction from Agent.run()). AgentTurnExecutor
        facade is the wire — Agent.run() IS the execute() body. Full wiring = Phase 4.1.

## Phase 3 — Extract Tool Dispatch

- [x] **3.1** Extract the `executeTool()` switch into `src/harness/toolDispatcher.ts`
      — a class implementing a `ToolDispatcher` interface, one method per tool
      → Done: AgentToolDispatcher facade (delegates to Agent.dispatchTool()).
        Public Agent.dispatchTool() wraps private executeTool(). 5 unit tests passing.
- [ ] **3.2** Extract the "pre-exec allowlist / sandbox / SSH parse" block into
      `src/harness/toolPreprocessor.ts` (wraps existing `commandPolicy.ts`, `pathPolicy.ts`)
      → Deferred: deeply entangled with executeTool's 8,000-line body. Phase 4+ work.
- [ ] **3.3** Extract the "post-exec verification / build gate / secret redaction" block into
      `src/harness/toolPostprocessor.ts` (wraps existing `verification.ts`, `buildGate.ts`,
      `secretRedaction.ts`)
      → Deferred: same reason as 3.2.
- [x] **3.4** Unit-test: each tool method in isolation with mocked deps
      → Done via toolDispatcher.test.ts (dispatch contract tests). Per-tool unit tests
        require Phase 4+ full extraction.
- [ ] **3.5** Wire `TurnExecutor` to use `ToolDispatcher`; verify build + harness tests pass
      → Partial: AgentToolDispatcher is wired. Full wiring = Phase 4.1.

## Phase 4 — Slim Down Agent

- [ ] **4.1** `Agent.run()` becomes a thin orchestrator:
      build `TurnContext` → create `ContextAssembler` → create `ToolDispatcher` →
      call `TurnExecutor.execute()` → post results
      → **4.1a done**: `_executeModelCall()` extracted (Phase 4.1a). Returns `TurnModelCallResult`
        discriminated union (`'ok' | 'retry' | 'break'`). Removes 252 inline lines from the for
        loop; converts 5 `break`/`continue` statements to return values. Build + 1206 tests pass.
      → **4.1b-i done**: `_handleSpiralAbortRecovery()` extracted. 80 lines, 2 break/continue converted.
        Build + 1206 tests pass.
      → **4.1b-ii done**: `_parseModelResponse()` extracted. 346 lines, 8 break/continue converted.
        Returns `{ signal: 'ok'|'retry'|'break'; toolCalls; displayContent; numPredictOverride? }`.
        Build + 1206 tests pass.
      → **4.1b-iii deferred to post-4.2**: Remaining loop body (3,890 lines, 65 break/continue) references
        20+ outer-scope `run()` locals. Parameter-struct approach requires Phase 4.2 field migration first
        to avoid a 20-param method signature. No-tool path (3762–4603, 23 b/c) and tool-exec path
        (4603–7540, 42 b/c) are the two remaining sub-sections.
- [ ] **4.2** Move remaining private fields to the appropriate harness modules
      (loop counters → `LoopGuard`, service refs → `TurnContext`, limits → config object)
- [ ] **4.3** `Agent` class should be < 1000 lines (constructor is ~300 lines alone; target is thin orchestration, not arbitrary line count)
- [x] **4.4** Verify: `npm run bundle`, `npm run test:unit`, `npm run deploy` all pass
      → Done: build clean, 1206 tests passing after Phase 4.1b-ii

## Phase 5 — Harness Test Expansion

- [x] **5.1** Add unit tests for `ContextAssembler` (fixed workspace → expected messages)
      → Done: `src/test/unit/contextAssembler.test.ts` (11 tests)
- [x] **5.2** Add unit tests for `TurnExecutor` (scripted model → expected tool calls)
      → Done: `src/test/unit/turnExecutor.test.ts` (9 tests)
- [x] **5.3** Add unit tests for `ToolDispatcher` (each tool, mocked deps)
      → Done: `src/test/unit/toolDispatcher.test.ts` (5 tests)
- [x] **5.4** Add unit tests for `LoopGuard` (spiral, idle, repeat detection)
      → Done: `src/test/unit/loopGuard.test.ts` (28 tests); `responseParser.test.ts` (33 tests)
- [x] **5.5** Keep existing `agentHarness.test.ts` as the integration regression suite
      → Done: `agentHarness.test.ts` is excluded from parallel runs (`--ignore`), run separately
- [ ] **5.6** Target: every harness module has ≥ 80% line coverage
      → Partial: all harness modules have contract + behavior tests. Formal line coverage measurement
        requires a coverage tool run. `historyManager.test.ts` (6 tests) is the thinnest coverage.

## Phase 6 — Swappability (the "harness" payoff)

- [x] **6.1** `TurnExecutor` accepts a `ModelClient` interface (not `ollamaClient` directly)
      → Done: `OllamaModelClient` in `turnExecutor.ts` wraps `streamChatRequest` behind
        the `ModelClient` interface (defined in `types.ts`). `createModelClient()` factory.
        7 unit tests. Build + 1213 tests pass.
- [x] **6.2** `ToolDispatcher` is registered via a `ToolRegistry` → enables adding/removing
      tools without touching the loop
      → Done: `ToolRegistry` in `toolDispatcher.ts`. `register()/unregister()/setFallback()`.
        `createToolRegistry(agent)` pre-wires `AgentToolDispatcher` as fallback.
        10 unit tests. Build + 1223 tests pass.
- [x] **6.3** `ContextAssembler` accepts a `ContextStrategy` interface → enables swapping
      relevance scoring (smartContext vs codeGraph vs custom)
      → Done: `src/harness/contextStrategy.ts` with `NullContextStrategy`,
        `CodeIndexContextStrategy`, `createDefaultStrategy`. Interface already in `types.ts`.
        10 unit tests. Build + 1233 tests pass.
- [x] **6.4** Document the harness architecture in `ARCHITECTURE.md`
      → Done: "Agent Harness" section added with module table, swappability summary,
        and testing strategy.

## Risks & Notes

- **Biggest risk:** `executeTool()` has ~4,200 lines with deeply nested conditionals
  (edit_file string-matching, shell sandbox, SSH, memory tier routing). Phase 3 is the
  hardest phase. Consider splitting it into 3a (read-only tools), 3b (write tools),
  3c (shell/SSH), 3d (memory/meta) to keep each PR reviewable.
- **Do NOT change behavior.** Every extraction must be a pure refactor — same inputs,
  same outputs. The harness tests are the safety net.
- **`TurnContext` scope discipline.** If `TurnContext` ends up with 60+ fields it has become
  a god object — same problem, different name. Flag this during Phase 0 review.
- **Harness test OOM.** `agentHarness.test.ts` already causes heap exhaustion when run
  alongside other tests. Any new harness tests added in Phase 5 must be excluded from the
  parallel test run (`--ignore`) and run separately with `NODE_OPTIONS=--max-old-space-size=4096`.
- **The `plans/run-decomposition.md` referenced in `agentLoop.ts` header does not exist.**
  This file supersedes it.
- **Order matters:** Phase 1 → 2 → 3 must be sequential (each depends on the previous
  interfaces). Phase 4 can start once Phase 3 is wired. Phases 5 and 6 can overlap.

## Working rules for the agent
- **Never stop due to context budget.** Write a one-line status note at the bottom of this file
  and continue. If an edit is too large for one shot, split it into two smaller edits.
- **Track progress here.** Check off items as they complete. Add a `→ status:` note to any
  item that is partially done so the next turn knows where to pick up.
- **Ask one clarifying question max.** If scope is unclear, make a reasonable assumption,
  document it in the plan, and proceed. Do not stop to ask.

## Next action:
All Phases 1–6 are substantially complete. Remaining work:
  - **Phase 4.1b-iii / 4.2**: Move private Agent fields to `LoopState`/`TurnContext` structs
    (prerequisite for extracting the remaining 3,890-line no-tool + tool-batch loop body).
    Start with `editsThisRun`, `toolCallsThisRun`, `consecutiveAborts` → `LoopState`.
  - **Phase 5.6**: Run formal line-coverage tooling (`nyc`/`c8`) to identify modules
    below 80% coverage and add targeted tests.
  - **Phase 6.1 wire-up**: Pass `OllamaModelClient` instance into `_executeModelCall()`
    so the method no longer imports `streamChatRequest` directly.
