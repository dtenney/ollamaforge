/**
 * harness/toolDispatcher.ts — Tool dispatch interface + facade.
 *
 * Phase 3.1 of the harness decomposition.
 *
 * This module defines the ToolDispatcherImpl class that implements the
 * ToolDispatcher interface from turnExecutor.ts, delegating to Agent.executeTool().
 *
 * The interface contract is what matters for Phase 3 — it allows the dispatcher
 * to be injected/mocked in tests and future implementations to fully decouple
 * tool execution from Agent.
 *
 * Current implementation: AgentToolDispatcher wraps an Agent-like object and
 * delegates to its internal executeTool-equivalent method. Full extraction of
 * per-tool handlers happens in Phase 4+.
 *
 * Phase 3.2/3.3 (toolPreprocessor, toolPostprocessor) are deferred — the
 * pre/post logic is deeply entangled with executeTool's 8,000-line switch.
 */

// ── AgentWithToolExecution ────────────────────────────────────────────────────

/**
 * Minimal interface for an Agent instance as seen by the dispatcher.
 * Uses the internal executeTool-equivalent via a delegation wrapper.
 */
export interface AgentWithToolExecution {
    /** Dispatch a tool call and return its result string. */
    dispatchTool(name: string, args: Record<string, unknown>, toolId: string): Promise<string>;
}

// ── AgentToolDispatcher ───────────────────────────────────────────────────────

/**
 * Concrete ToolDispatcher that delegates to an Agent instance's dispatchTool method.
 *
 * This is the Phase 3.1 implementation — the interface exists, but the
 * per-tool logic still lives in Agent.executeTool(). Full extraction is Phase 4+.
 *
 * Usage:
 *   const dispatcher = new AgentToolDispatcher(agent);
 *   const result = await dispatcher.dispatch('read_file', { path: 'foo.ts' });
 */
export class AgentToolDispatcher {
    private _callCounter = 0;

    constructor(private readonly agent: AgentWithToolExecution) {}

    async dispatch(toolName: string, args: Record<string, unknown>): Promise<string> {
        const toolId = `dispatch_${toolName}_${++this._callCounter}`;
        return this.agent.dispatchTool(toolName, args, toolId);
    }
}

// ── createToolDispatcher ──────────────────────────────────────────────────────

/**
 * Factory: create an AgentToolDispatcher from an AgentWithToolExecution.
 */
export function createToolDispatcher(agent: AgentWithToolExecution): AgentToolDispatcher {
    return new AgentToolDispatcher(agent);
}
