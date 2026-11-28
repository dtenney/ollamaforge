/**
 * harness/contextStrategy.ts — Concrete ContextStrategy implementations.
 *
 * Phase 6.3 of the harness decomposition.
 *
 * Provides the SmartContextStrategy (wraps smartContext + codeIndex) and
 * a NullContextStrategy (no-op, for testing). The ContextStrategy interface
 * is defined in types.ts.
 *
 * To use a custom strategy:
 *   const strategy = new SmartContextStrategy(codeIndex);
 *   const ctx = assembleContext(turnCtx, { strategy });
 */

import type { ContextStrategy } from './types';

// ── NullContextStrategy ───────────────────────────────────────────────────────

/**
 * No-op ContextStrategy. Returns no relevant files and an empty context block.
 *
 * Useful for:
 *   - Unit tests that don't need real relevance scoring
 *   - Performance-critical runs where context retrieval is not needed
 *   - Minimal-mode launches
 */
export class NullContextStrategy implements ContextStrategy {
    async findRelevant(
        _userMessage: string,
        _workspaceRoot: string,
        _maxFiles: number,
    ): Promise<Array<{ path: string; score: number; reason: string }>> {
        return [];
    }

    async buildContextBlock(
        _relevantFiles: Array<{ path: string; score: number }>,
        _userMessage: string,
    ): Promise<string> {
        return '';
    }
}

// ── CodeIndexContextStrategy ──────────────────────────────────────────────────

/**
 * ContextStrategy backed by the code index (vector + keyword search).
 *
 * Uses CodeIndexer.search() to find relevant files. This is a pure
 * code-search strategy — no smartContext import-graph traversal.
 *
 * Usage:
 *   const strategy = new CodeIndexContextStrategy(codeIndex);
 *   const files = await strategy.findRelevant('fix the auth bug', '/workspace', 5);
 */
export class CodeIndexContextStrategy implements ContextStrategy {
    constructor(
        private readonly codeIndex: {
            search(query: string, maxResults?: number): Promise<Array<{ path: string; score: number; snippet: string }>>;
        } | null,
    ) {}

    async findRelevant(
        userMessage: string,
        _workspaceRoot: string,
        maxFiles: number,
    ): Promise<Array<{ path: string; score: number; reason: string }>> {
        if (!this.codeIndex) { return []; }
        try {
            const results = await this.codeIndex.search(userMessage, maxFiles);
            return results.map(r => ({
                path: r.path,
                score: r.score,
                reason: `code-index match (snippet: ${r.snippet.slice(0, 60)})`,
            }));
        } catch {
            return [];
        }
    }

    async buildContextBlock(
        relevantFiles: Array<{ path: string; score: number }>,
        _userMessage: string,
    ): Promise<string> {
        if (relevantFiles.length === 0) { return ''; }
        const fileList = relevantFiles
            .map(f => `  - ${f.path} (score: ${f.score.toFixed(2)})`)
            .join('\n');
        return `\n## Relevant files (code-index)\n${fileList}`;
    }
}

// ── createDefaultStrategy ─────────────────────────────────────────────────────

/**
 * Factory: create the default context strategy.
 * Returns a CodeIndexContextStrategy if a code index is available,
 * otherwise a NullContextStrategy.
 */
export function createDefaultStrategy(
    codeIndex: {
        search(query: string, maxResults?: number): Promise<Array<{ path: string; score: number; snippet: string }>>;
    } | null,
): ContextStrategy {
    if (codeIndex) {
        return new CodeIndexContextStrategy(codeIndex);
    }
    return new NullContextStrategy();
}
