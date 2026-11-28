/**
 * Unit tests for harness/contextStrategy.ts
 *
 * Tests the ContextStrategy implementations (Phase 6.3).
 */

import * as assert from 'assert';
import {
    NullContextStrategy,
    CodeIndexContextStrategy,
    createDefaultStrategy,
} from '../../harness/contextStrategy';

// ── NullContextStrategy ───────────────────────────────────────────────────────

describe('NullContextStrategy', () => {
    it('findRelevant returns empty array', async () => {
        const strategy = new NullContextStrategy();
        const result = await strategy.findRelevant('fix bug', '/workspace', 5);
        assert.deepStrictEqual(result, []);
    });

    it('buildContextBlock returns empty string', async () => {
        const strategy = new NullContextStrategy();
        const result = await strategy.buildContextBlock([{ path: 'foo.ts', score: 0.9 }], 'message');
        assert.strictEqual(result, '');
    });
});

// ── CodeIndexContextStrategy ──────────────────────────────────────────────────

function makeCodeIndex(results: Array<{ path: string; score: number; snippet: string }>) {
    return {
        async search(_query: string, _max?: number) { return results; },
    };
}

describe('CodeIndexContextStrategy', () => {
    it('returns results from codeIndex.search', async () => {
        const idx = makeCodeIndex([
            { path: 'src/auth.ts', score: 0.9, snippet: 'export function login' },
        ]);
        const strategy = new CodeIndexContextStrategy(idx);
        const results = await strategy.findRelevant('fix login bug', '/workspace', 5);
        assert.strictEqual(results.length, 1);
        assert.strictEqual(results[0].path, 'src/auth.ts');
        assert.strictEqual(results[0].score, 0.9);
        assert.ok(results[0].reason.includes('code-index'));
    });

    it('returns empty array when codeIndex is null', async () => {
        const strategy = new CodeIndexContextStrategy(null);
        const results = await strategy.findRelevant('query', '/workspace', 5);
        assert.deepStrictEqual(results, []);
    });

    it('returns empty array when codeIndex.search throws', async () => {
        const idx = {
            async search() { throw new Error('search failed'); },
        };
        const strategy = new CodeIndexContextStrategy(idx);
        const results = await strategy.findRelevant('query', '/workspace', 5);
        assert.deepStrictEqual(results, []);
    });

    it('buildContextBlock includes file paths and scores', async () => {
        const strategy = new CodeIndexContextStrategy(null);
        const block = await strategy.buildContextBlock(
            [{ path: 'src/auth.ts', score: 0.9 }],
            'query',
        );
        assert.ok(block.includes('src/auth.ts'));
        assert.ok(block.includes('0.90'));
    });

    it('buildContextBlock returns empty string for empty array', async () => {
        const strategy = new CodeIndexContextStrategy(null);
        const block = await strategy.buildContextBlock([], 'query');
        assert.strictEqual(block, '');
    });

    it('passes maxFiles to codeIndex.search', async () => {
        let receivedMax: number | undefined;
        const idx = {
            async search(_q: string, max?: number) {
                receivedMax = max;
                return [];
            },
        };
        const strategy = new CodeIndexContextStrategy(idx);
        await strategy.findRelevant('query', '/workspace', 10);
        assert.strictEqual(receivedMax, 10);
    });
});

// ── createDefaultStrategy ─────────────────────────────────────────────────────

describe('createDefaultStrategy', () => {
    it('returns NullContextStrategy when codeIndex is null', () => {
        const strategy = createDefaultStrategy(null);
        assert.ok(strategy instanceof NullContextStrategy);
    });

    it('returns CodeIndexContextStrategy when codeIndex is provided', () => {
        const idx = makeCodeIndex([]);
        const strategy = createDefaultStrategy(idx);
        assert.ok(strategy instanceof CodeIndexContextStrategy);
    });
});
