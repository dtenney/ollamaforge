/**
 * harness/toolDispatcher.ts — Tool dispatch interface + facade.
 *
 * Phase 3.1 of the harness decomposition.
 *
 * This module defines the AgentToolDispatcher facade (and ToolRegistry) that implement
 * the ToolDispatcher interface from types.ts, delegating to Agent.executeTool().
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

// ── ToolRegistry (Phase 6.2) ──────────────────────────────────────────────────

/** Handler function type for a registered tool. */
export type ToolHandler = (args: Record<string, unknown>) => Promise<string>;

/**
 * Registry-based ToolDispatcher.
 *
 * Holds a map of `toolName → ToolHandler` and routes dispatch() calls
 * to the registered handler. Unknown tools are routed to a fallback
 * dispatcher (default: throws an error).
 *
 * This enables adding/removing tools at runtime without modifying the
 * turn loop or the Agent class. Phase 4+ per-tool extractions will
 * register individual handlers here rather than extending the monolithic
 * executeTool() switch.
 *
 * Usage:
 *   const registry = new ToolRegistry();
 *   registry.register('read_file', async ({ path }) => readFile(path as string));
 *   registry.register('write_file', async ({ path, content }) => writeFile(...));
 *   const result = await registry.dispatch('read_file', { path: 'foo.ts' });
 */
export class ToolRegistry {
    private readonly _handlers = new Map<string, ToolHandler>();
    private _fallback: ((toolName: string, args: Record<string, unknown>) => Promise<string>) | null = null;

    /**
     * Register a handler for a tool name.
     * Re-registering overwrites the previous handler.
     */
    register(toolName: string, handler: ToolHandler): this {
        this._handlers.set(toolName, handler);
        return this;
    }

    /**
     * Unregister a tool handler.
     * After unregistering, calls to that tool name fall through to the fallback.
     */
    unregister(toolName: string): this {
        this._handlers.delete(toolName);
        return this;
    }

    /**
     * Set a fallback dispatcher for tools not in the registry.
     * If no fallback is set, dispatching an unknown tool throws an error.
     */
    setFallback(fallback: (toolName: string, args: Record<string, unknown>) => Promise<string>): this {
        this._fallback = fallback;
        return this;
    }

    /** Returns the list of registered tool names. */
    registeredTools(): string[] {
        return [...this._handlers.keys()];
    }

    /** Returns true if a handler is registered for the given tool name. */
    has(toolName: string): boolean {
        return this._handlers.has(toolName);
    }

    async dispatch(toolName: string, args: Record<string, unknown>): Promise<string> {
        const handler = this._handlers.get(toolName);
        if (handler) {
            return handler(args);
        }
        if (this._fallback) {
            return this._fallback(toolName, args);
        }
        throw new Error(`ToolRegistry: no handler registered for tool "${toolName}"`);
    }
}

/**
 * Factory: create a ToolRegistry pre-wired with an AgentToolDispatcher fallback.
 * Any tool not in the registry is routed to the agent's existing executeTool logic.
 * This allows incremental migration: register extracted tools, leave the rest as fallback.
 */
export function createToolRegistry(fallbackAgent: AgentWithToolExecution): ToolRegistry {
    const registry = new ToolRegistry();
    const fallbackDispatcher = new AgentToolDispatcher(fallbackAgent);
    registry.setFallback((toolName, args) => fallbackDispatcher.dispatch(toolName, args));
    return registry;
}

// ── EvalTracingDispatcher ─────────────────────────────────────────────────────

import type { EvalTraceSink } from './types';

/**
 * Wraps any dispatcher and records every call to an EvalTraceSink.
 * Used by the eval runner — has zero overhead in production (not instantiated).
 */
export class EvalTracingDispatcher {
    constructor(
        private readonly inner: { dispatch(toolName: string, args: Record<string, unknown>): Promise<string> },
        private readonly sink: EvalTraceSink,
    ) {}

    async dispatch(toolName: string, args: Record<string, unknown>): Promise<string> {
        const t0 = Date.now();
        let ok = true;
        try {
            const result = await this.inner.dispatch(toolName, args);
            ok = !result.startsWith('[') || !result.includes('error');
            return result;
        } catch (err) {
            ok = false;
            throw err;
        } finally {
            this.sink.push({ tool: toolName, args, ok, ms: Date.now() - t0 });
        }
    }
}
