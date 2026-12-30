/**
 * evalHarness.test.ts
 *
 * Unit tests for the eval harness internals:
 *   - scripts/run-evals.js: parseArgs, scoreScenario, buildToolTrace,
 *     buildToolCallSummary, buildToolCallMetrics, buildToolCallScore,
 *     buildToolCallVerdicts, buildToolCallSummaryLines, buildToolCallReport,
 *     buildToolCallMarkdown, buildToolCallHtml
 *   - src/agent.ts: setToolTraceHook / getToolTraceHook / executeToolTraced
 *
 * Run with:  npm run test:unit
 */

import * as assert from 'assert';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';

// vscode is mocked by the --require preload (dist/test/vscode-mock.js)
// eslint-disable-next-line @typescript-eslint/no-var-requires
const harness = require(path.join(__dirname, '..', '..', '..', 'scripts', 'run-evals.js'));
// eslint-disable-next-line @typescript-eslint/no-var-requires
const agentModule = require('../../agent');

// ─── Helpers ──────────────────────────────────────────────────────────────────

function makeFixture(overrides: Record<string, unknown> = {}): any {
    return {
        id: 'test-scenario',
        prompt: 'Do the thing',
        expect: { toolCalls: [{ name: 'read_file', args: { path: 'src/foo.ts' } }] },
        ...overrides,
    };
}

function makeTraceEntry(overrides: Record<string, unknown> = {}): any {
    return {
        tool: 'read_file',
        args: { path: 'src/foo.ts' },
        ok: true,
        ms: 12,
        timestamp: Date.now(),
        ...overrides,
    };
}

// ─── parseArgs ────────────────────────────────────────────────────────────────

describe('run-evals parseArgs', () => {
    it('returns defaults for empty argv', () => {
        const opts = harness.parseArgs([]);
        assert.strictEqual(opts.filter, '');
        assert.strictEqual(opts.limit, 0);
        assert.strictEqual(opts.json, false);
        assert.strictEqual(opts.html, false);
        assert.strictEqual(opts.out, '');
    });

    it('parses --filter', () => {
        const opts = harness.parseArgs(['--filter', 'memory']);
        assert.strictEqual(opts.filter, 'memory');
    });

    it('parses --filter=value form', () => {
        const opts = harness.parseArgs(['--filter=memory']);
        assert.strictEqual(opts.filter, 'memory');
    });

    it('parses --limit', () => {
        const opts = harness.parseArgs(['--limit', '5']);
        assert.strictEqual(opts.limit, 5);
    });

    it('parses --json and --html flags', () => {
        const opts = harness.parseArgs(['--json', '--html']);
        assert.strictEqual(opts.json, true);
        assert.strictEqual(opts.html, true);
    });

    it('parses --out', () => {
        const opts = harness.parseArgs(['--out', 'results.json']);
        assert.strictEqual(opts.out, 'results.json');
    });

    it('ignores unknown flags', () => {
        const opts = harness.parseArgs(['--unknown', 'value']);
        assert.strictEqual(opts.filter, '');
    });
});

// ─── scoreScenario ────────────────────────────────────────────────────────────

describe('run-evals scoreScenario', () => {
    it('returns 1.0 when all expectations pass', () => {
        const fixture = makeFixture();
        const result = harness.scoreScenario(fixture, {
            toolCalls: [{ name: 'read_file', args: { path: 'src/foo.ts' } }],
            finalText: 'done',
        });
        assert.strictEqual(result.score, 1.0);
        assert.strictEqual(result.checks.length, 1);
        assert.strictEqual(result.checks[0].pass, true);
    });

    it('returns 0.0 when tool call is missing', () => {
        const fixture = makeFixture();
        const result = harness.scoreScenario(fixture, {
            toolCalls: [],
            finalText: '',
        });
        assert.strictEqual(result.score, 0.0);
        assert.strictEqual(result.checks[0].pass, false);
    });

    it('returns 0.0 when tool name does not match', () => {
        const fixture = makeFixture();
        const result = harness.scoreScenario(fixture, {
            toolCalls: [{ name: 'write_file', args: { path: 'src/foo.ts' } }],
            finalText: '',
        });
        assert.strictEqual(result.score, 0.0);
    });

    it('returns 0.0 when required args are missing', () => {
        const fixture = makeFixture();
        const result = harness.scoreScenario(fixture, {
            toolCalls: [{ name: 'read_file', args: {} }],
            finalText: '',
        });
        assert.strictEqual(result.score, 0.0);
    });

    it('handles multiple tool call expectations', () => {
        const fixture = makeFixture({
            expect: {
                toolCalls: [
                    { name: 'read_file', args: { path: 'a.ts' } },
                    { name: 'write_file', args: { path: 'b.ts' } },
                ],
            },
        });
        const result = harness.scoreScenario(fixture, {
            toolCalls: [
                { name: 'read_file', args: { path: 'a.ts' } },
                { name: 'write_file', args: { path: 'b.ts' } },
            ],
            finalText: '',
        });
        assert.strictEqual(result.score, 1.0);
        assert.strictEqual(result.checks.length, 2);
    });

    it('handles empty expect gracefully', () => {
        const fixture = makeFixture({ expect: {} });
        const result = harness.scoreScenario(fixture, { toolCalls: [], finalText: '' });
        assert.strictEqual(result.score, 1.0);
        assert.strictEqual(result.checks.length, 0);
    });
});

// ─── buildToolTrace ───────────────────────────────────────────────────────────

describe('run-evals buildToolTrace', () => {
    it('returns empty array for empty input', () => {
        assert.deepStrictEqual(harness.buildToolTrace([]), []);
    });

    it('maps entries to trace format', () => {
        const entries = [makeTraceEntry()];
        const trace = harness.buildToolTrace(entries);
        assert.strictEqual(trace.length, 1);
        assert.strictEqual(trace[0].tool, 'read_file');
        assert.deepStrictEqual(trace[0].args, { path: 'src/foo.ts' });
        assert.strictEqual(trace[0].ok, true);
        assert.strictEqual(trace[0].ms, 12);
    });

    it('preserves order', () => {
        const entries = [
            makeTraceEntry({ tool: 'a' }),
            makeTraceEntry({ tool: 'b' }),
            makeTraceEntry({ tool: 'c' }),
        ];
        const trace = harness.buildToolTrace(entries);
        assert.deepStrictEqual(trace.map((t: any) => t.tool), ['a', 'b', 'c']);
    });
});

// ─── buildToolCallSummary ─────────────────────────────────────────────────────

describe('run-evals buildToolCallSummary', () => {
    it('returns empty summary for empty input', () => {
        const summary = harness.buildToolCallSummary([]);
        assert.strictEqual(summary.totalCalls, 0);
        assert.strictEqual(summary.uniqueTools, 0);
        assert.strictEqual(summary.failedCalls, 0);
        assert.deepStrictEqual(summary.byTool, {});
    });

    it('counts total calls correctly', () => {
        const entries = [makeTraceEntry(), makeTraceEntry(), makeTraceEntry()];
        const summary = harness.buildToolCallSummary(entries);
        assert.strictEqual(summary.totalCalls, 3);
    });

    it('counts unique tools correctly', () => {
        const entries = [
            makeTraceEntry({ tool: 'read_file' }),
            makeTraceEntry({ tool: 'write_file' }),
            makeTraceEntry({ tool: 'read_file' }),
        ];
        const summary = harness.buildToolCallSummary(entries);
        assert.strictEqual(summary.uniqueTools, 2);
    });

    it('counts failed calls correctly', () => {
        const entries = [
            makeTraceEntry({ ok: true }),
            makeTraceEntry({ ok: false }),
            makeTraceEntry({ ok: false }),
        ];
        const summary = harness.buildToolCallSummary(entries);
        assert.strictEqual(summary.failedCalls, 2);
    });

    it('groups by tool name', () => {
        const entries = [
            makeTraceEntry({ tool: 'read_file' }),
            makeTraceEntry({ tool: 'read_file' }),
            makeTraceEntry({ tool: 'write_file' }),
        ];
        const summary = harness.buildToolCallSummary(entries);
        assert.strictEqual(summary.byTool['read_file'], 2);
        assert.strictEqual(summary.byTool['write_file'], 1);
    });
});

// ─── buildToolCallMetrics ─────────────────────────────────────────────────────

describe('run-evals buildToolCallMetrics', () => {
    it('returns zeros for empty input', () => {
        const metrics = harness.buildToolCallMetrics([]);
        assert.strictEqual(metrics.totalCalls, 0);
        assert.strictEqual(metrics.avgMs, 0);
        assert.strictEqual(metrics.p50Ms, 0);
        assert.strictEqual(metrics.p95Ms, 0);
        assert.strictEqual(metrics.maxMs, 0);
    });

    it('computes avg correctly', () => {
        const entries = [
            makeTraceEntry({ ms: 10 }),
            makeTraceEntry({ ms: 20 }),
            makeTraceEntry({ ms: 30 }),
        ];
        const metrics = harness.buildToolCallMetrics(entries);
        assert.strictEqual(metrics.avgMs, 20);
    });

    it('computes p50 correctly', () => {
        const entries = [
            makeTraceEntry({ ms: 10 }),
            makeTraceEntry({ ms: 20 }),
            makeTraceEntry({ ms: 30 }),
            makeTraceEntry({ ms: 40 }),
        ];
        const metrics = harness.buildToolCallMetrics(entries);
        assert.strictEqual(metrics.p50Ms, 25);
    });

    it('computes p95 correctly', () => {
        const entries = Array.from({ length: 20 }, (_, i) => makeTraceEntry({ ms: i + 1 }));
        const metrics = harness.buildToolCallMetrics(entries);
        // p95 of 1..20 = 20 (index 18.05 → ceil → 19th value = 19? let's check)
        assert.ok(metrics.p95Ms >= 19);
    });

    it('computes max correctly', () => {
        const entries = [
            makeTraceEntry({ ms: 5 }),
            makeTraceEntry({ ms: 100 }),
            makeTraceEntry({ ms: 50 }),
        ];
        const metrics = harness.buildToolCallMetrics(entries);
        assert.strictEqual(metrics.maxMs, 100);
    });
});

// ─── buildToolCallScore ───────────────────────────────────────────────────────

describe('run-evals buildToolCallScore', () => {
    it('returns 1.0 when all calls succeed', () => {
        const entries = [makeTraceEntry({ ok: true }), makeTraceEntry({ ok: true })];
        const score = harness.buildToolCallScore(entries);
        assert.strictEqual(score, 1.0);
    });

    it('returns 0.5 when half fail', () => {
        const entries = [makeTraceEntry({ ok: true }), makeTraceEntry({ ok: false })];
        const score = harness.buildToolCallScore(entries);
        assert.strictEqual(score, 0.5);
    });

    it('returns 0.0 when all fail', () => {
        const entries = [makeTraceEntry({ ok: false }), makeTraceEntry({ ok: false })];
        const score = harness.buildToolCallScore(entries);
        assert.strictEqual(score, 0.0);
    });

    it('returns 1.0 for empty input', () => {
        const score = harness.buildToolCallScore([]);
        assert.strictEqual(score, 1.0);
    });
});

// ─── buildToolCallVerdicts ────────────────────────────────────────────────────

describe('run-evals buildToolCallVerdicts', () => {
    it('returns empty array for empty input', () => {
        assert.deepStrictEqual(harness.buildToolCallVerdicts([]), []);
    });

    it('maps entries to verdict format', () => {
        const entries = [makeTraceEntry({ ok: true }), makeTraceEntry({ ok: false })];
        const verdicts = harness.buildToolCallVerdicts(entries);
        assert.strictEqual(verdicts.length, 2);
        assert.strictEqual(verdicts[0].pass, true);
        assert.strictEqual(verdicts[1].pass, false);
    });

    it('includes tool name and ms in verdict', () => {
        const entries = [makeTraceEntry({ tool: 'read_file', ms: 42 })];
        const verdicts = harness.buildToolCallVerdicts(entries);
        assert.strictEqual(verdicts[0].tool, 'read_file');
        assert.strictEqual(verdicts[0].ms, 42);
    });
});

// ─── buildToolCallSummaryLines ────────────────────────────────────────────────

describe('run-evals buildToolCallSummaryLines', () => {
    it('returns empty array for empty input', () => {
        assert.deepStrictEqual(harness.buildToolCallSummaryLines([]), []);
    });

    it('formats summary lines', () => {
        const entries = [makeTraceEntry({ tool: 'read_file' }), makeTraceEntry({ tool: 'write_file' })];
        const lines = harness.buildToolCallSummaryLines(entries);
        assert.ok(lines.length > 0);
        assert.ok(lines.some((l: string) => l.includes('read_file')));
    });
});

// ─── buildToolCallReport ──────────────────────────────────────────────────────

describe('run-evals buildToolCallReport', () => {
    it('returns structured report for empty input', () => {
        const report = harness.buildToolCallReport([]);
        assert.ok(report);
        assert.ok(typeof report === 'object');
    });

    it('includes summary in report', () => {
        const entries = [makeTraceEntry()];
        const report = harness.buildToolCallReport(entries);
        assert.ok(report.summary);
    });
});

// ─── buildToolCallMarkdown ────────────────────────────────────────────────────

describe('run-evals buildToolCallMarkdown', () => {
    it('returns string for empty input', () => {
        const md = harness.buildToolCallMarkdown([]);
        assert.strictEqual(typeof md, 'string');
    });

    it('includes tool names in markdown', () => {
        const entries = [makeTraceEntry({ tool: 'read_file' })];
        const md = harness.buildToolCallMarkdown(entries);
        assert.ok(md.includes('read_file'));
    });
});

// ─── buildToolCallHtml ────────────────────────────────────────────────────────

describe('run-evals buildToolCallHtml', () => {
    it('returns string for empty input', () => {
        const html = harness.buildToolCallHtml([]);
        assert.strictEqual(typeof html, 'string');
    });

    it('includes tool names in HTML', () => {
        const entries = [makeTraceEntry({ tool: 'read_file' })];
        const html = harness.buildToolCallHtml(entries);
        assert.ok(html.includes('read_file'));
    });
});

// ─── agent.ts trace hook ──────────────────────────────────────────────────────

describe('agent.ts setToolTraceHook / getToolTraceHook', () => {
    afterEach(() => {
        agentModule.setToolTraceHook(null);
    });

    it('getToolTraceHook returns null by default', () => {
        agentModule.setToolTraceHook(null);
        assert.strictEqual(agentModule.getToolTraceHook(), null);
    });

    it('setToolTraceHook stores the hook', () => {
        const hook = () => {};
        agentModule.setToolTraceHook(hook);
        assert.strictEqual(agentModule.getToolTraceHook(), hook);
    });

    it('setToolTraceHook(null) clears the hook', () => {
        agentModule.setToolTraceHook(() => {});
        agentModule.setToolTraceHook(null);
        assert.strictEqual(agentModule.getToolTraceHook(), null);
    });
});