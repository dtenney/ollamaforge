/**
 * harness/turnExecutor.ts — Turn execution interface.
 *
 * Phase 2.1 of the harness decomposition.
 *
 * This module defines the TurnExecutor interface and a concrete implementation
 * that delegates to Agent.run(). The interface contract is what matters for
 * Phase 2 — it allows TurnExecutor to be injected/mocked in tests and future
 * implementations (Phase 4+) to fully decouple the loop from Agent.
 *
 * Current implementation: AgentTurnExecutor wraps an Agent instance and
 * delegates run() to it. Full loop extraction happens in Phase 4 (Slim Down Agent).
 *
 * The ToolDispatcher interface is also defined here (Phase 3 will implement it).
 */

import type { TurnContext, TurnResult, ModelClient } from './types';
import type { OllamaMessage, StreamResult } from '../ollamaClient';
import type { PostFn } from '../memoryNudge';

// ── ToolDispatcher ────────────────────────────────────────────────────────────

/**
 * Interface for dispatching tool calls within a turn.
 * The turn loop calls dispatch() for each tool; the implementation routes
 * to per-tool handlers. Phase 3 will provide a concrete ToolDispatcherImpl.
 */
export interface ToolDispatcher {
    dispatch(toolName: string, args: Record<string, unknown>): Promise<string>;
}

// ── TurnExecutor ──────────────────────────────────────────────────────────────

/**
 * Interface for executing a single agent turn (call model → parse → dispatch tools → loop).
 *
 * Implementations:
 *   - AgentTurnExecutor (this file): delegates to Agent.run()
 *   - Future: StandaloneTurnExecutor — fully decoupled from Agent class
 */
export interface TurnExecutor {
    /**
     * Execute one complete agent run (may span multiple model calls / tool batches).
     * Returns a TurnResult summarising what happened.
     */
    execute(userMessage: string, model: string, post: PostFn): Promise<TurnResult>;
}

// ── AgentTurnExecutor ─────────────────────────────────────────────────────────

/**
 * Minimal interface for an Agent instance as seen by the executor.
 * Only includes the parts visible from outside the class.
 */
export interface AgentRunnable {
    run(userMessage: string, model: string, post: PostFn): Promise<void>;
}

/**
 * Concrete TurnExecutor that delegates to an Agent instance.
 *
 * This is the Phase 2.1 implementation — the interface exists, but the
 * loop itself still lives in Agent.run(). Full extraction is Phase 4.
 *
 * Metrics (toolCallCount, etc.) are approximated by observing the post stream.
 * Phase 4 will expose these properly via TurnContext.
 *
 * Usage:
 *   const executor = new AgentTurnExecutor(agent);
 *   const result = await executor.execute(userMessage, model, post);
 */
export class AgentTurnExecutor implements TurnExecutor {
    constructor(private readonly agent: AgentRunnable) {}

    async execute(userMessage: string, model: string, post: PostFn): Promise<TurnResult> {
        let finalText = '';
        let tokensGenerated = 0;
        let toolCallCount = 0;
        let aborted = false;
        let completed = false;

        const wrappedPost: PostFn = (msg: object) => {
            const m = msg as Record<string, unknown>;
            if (m['type'] === 'token' && typeof m['text'] === 'string') {
                finalText += m['text'] as string;
                tokensGenerated += (m['text'] as string).length;
            } else if (m['type'] === 'toolCall') {
                toolCallCount++;
            } else if (m['type'] === 'agentDone' || m['type'] === 'done') {
                completed = true;
            } else if (m['type'] === 'agentStop' || m['type'] === 'externalStop') {
                aborted = true;
            }
            post(msg);
        };

        await this.agent.run(userMessage, model, wrappedPost);

        return {
            finalText,
            toolCallCount,
            aborted,
            abortReason: aborted ? 'user stop or spiral abort' : undefined,
            completed,
            tokensGenerated,
        };
    }
}

// ── createTurnExecutor ────────────────────────────────────────────────────────

/**
 * Factory: create a TurnExecutor from an Agent-like object.
 * Returns an AgentTurnExecutor until Phase 4 completes the full extraction.
 */
export function createTurnExecutor(agent: AgentRunnable): TurnExecutor {
    return new AgentTurnExecutor(agent);
}

// ── OllamaModelClient ─────────────────────────────────────────────────────────

/**
 * Concrete ModelClient backed by ollamaClient.streamChatRequest.
 *
 * This is the Phase 6.1 implementation — the real Ollama backend wrapped
 * behind the ModelClient interface so it can be swapped in tests.
 *
 * Usage:
 *   const client = new OllamaModelClient();
 *   const result = await client.stream(messages, model, onToken);
 */
export class OllamaModelClient implements ModelClient {
    async stream(
        messages: OllamaMessage[],
        model: string,
        onToken: (token: string) => void,
        options?: { temperature?: number; top_p?: number; num_predict?: number; tools?: unknown[]; stopRef?: { stop: boolean; destroy?: () => void } },
    ): Promise<StreamResult> {
        // Lazy-import to avoid circular dep at module load time
        const { streamChatRequest } = await import('../ollamaClient');
        return streamChatRequest(
            model,
            messages,
            options?.tools ?? [],
            onToken,
            options?.stopRef ?? { stop: false },
            options?.num_predict !== undefined ? { numPredict: options.num_predict } : undefined,
        );
    }

    async listModels(): Promise<string[]> {
        const { fetchModels } = await import('../ollamaClient');
        return fetchModels();
    }
}

/**
 * Factory: create the default (real Ollama) ModelClient.
 */
export function createModelClient(): ModelClient {
    return new OllamaModelClient();
}
