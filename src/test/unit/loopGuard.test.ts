/**
 * Unit tests for harness/loopGuard.ts
 *
 * Tests the pure loop-guard utilities extracted from Agent.run() Phase 2.3.
 */

import * as assert from 'assert';
import {
    checkIdleTurn,
    buildIdleBreakMsg,
    buildIdleNudgeMsg,
    isProgressTool,
    isLookupOnlyTool,
    shouldFireVelocityNudge,
    buildVelocityNudgeMsg,
} from '../../harness/loopGuard';

// ── checkIdleTurn ─────────────────────────────────────────────────────────────

describe('checkIdleTurn', () => {
    it('returns true when no progress was made', () => {
        assert.strictEqual(checkIdleTurn(false), true);
    });

    it('returns false when progress was made', () => {
        assert.strictEqual(checkIdleTurn(true), false);
    });
});

// ── buildIdleBreakMsg ─────────────────────────────────────────────────────────

describe('buildIdleBreakMsg', () => {
    it('includes the idle turn count', () => {
        const msg = buildIdleBreakMsg(5);
        assert.ok(msg.includes('5'));
        assert.ok(msg.startsWith('[SYSTEM:'));
    });

    it('contains stop guidance', () => {
        const msg = buildIdleBreakMsg(10);
        assert.ok(msg.includes('STOP'));
    });
});

// ── buildIdleNudgeMsg ─────────────────────────────────────────────────────────

describe('buildIdleNudgeMsg', () => {
    it('includes the idle turn count', () => {
        const msg = buildIdleNudgeMsg(3);
        assert.ok(msg.includes('3'));
        assert.ok(msg.startsWith('[SYSTEM:'));
    });
});

// ── isProgressTool ────────────────────────────────────────────────────────────

describe('isProgressTool', () => {
    it('returns true for write_file', () => {
        assert.strictEqual(isProgressTool('write_file'), true);
    });

    it('returns true for edit_file', () => {
        assert.strictEqual(isProgressTool('edit_file'), true);
    });

    it('returns true for run_command', () => {
        assert.strictEqual(isProgressTool('run_command'), true);
    });

    it('returns true for search_files (active investigative)', () => {
        assert.strictEqual(isProgressTool('search_files'), true);
    });

    it('returns true for gather_context', () => {
        assert.strictEqual(isProgressTool('gather_context'), true);
    });

    it('returns false for read_file', () => {
        assert.strictEqual(isProgressTool('read_file'), false);
    });

    it('returns false for memory_search', () => {
        assert.strictEqual(isProgressTool('memory_search'), false);
    });

    it('returns false for workspace_summary', () => {
        assert.strictEqual(isProgressTool('workspace_summary'), false);
    });
});

// ── isLookupOnlyTool ──────────────────────────────────────────────────────────

describe('isLookupOnlyTool', () => {
    it('returns true for read_file', () => {
        assert.strictEqual(isLookupOnlyTool('read_file'), true);
    });

    it('returns true for web_search', () => {
        assert.strictEqual(isLookupOnlyTool('web_search'), true);
    });

    it('returns true for memory_search', () => {
        assert.strictEqual(isLookupOnlyTool('memory_search'), true);
    });

    it('returns false for write_file', () => {
        assert.strictEqual(isLookupOnlyTool('write_file'), false);
    });

    it('returns false for run_command', () => {
        assert.strictEqual(isLookupOnlyTool('run_command'), false);
    });

    it('returns false for edit_file', () => {
        assert.strictEqual(isLookupOnlyTool('edit_file'), false);
    });
});

// ── shouldFireVelocityNudge ───────────────────────────────────────────────────

describe('shouldFireVelocityNudge', () => {
    const makeReadTools = (n: number) => Array.from({ length: n }, () => ({ name: 'read_file' }));

    it('fires at turn 12 with 0 edits, 4+ reads, 6+ tool calls', () => {
        const tools = makeReadTools(6); // 6 tools, all reads — both thresholds met
        assert.strictEqual(shouldFireVelocityNudge(12, 0, false, tools, false), true);
    });

    it('does not fire at turn 11', () => {
        const tools = makeReadTools(5);
        assert.strictEqual(shouldFireVelocityNudge(11, 0, false, tools, false), false);
    });

    it('does not fire when edits > 0', () => {
        const tools = makeReadTools(5);
        assert.strictEqual(shouldFireVelocityNudge(12, 1, false, tools, false), false);
    });

    it('does not fire for sweep tasks', () => {
        const tools = makeReadTools(5);
        assert.strictEqual(shouldFireVelocityNudge(12, 0, true, tools, false), false);
    });

    it('does not fire when already fired', () => {
        const tools = makeReadTools(5);
        assert.strictEqual(shouldFireVelocityNudge(12, 0, false, tools, true), false);
    });

    it('does not fire when fewer than 6 total tool calls', () => {
        const tools = makeReadTools(5); // only 5 tool calls
        assert.strictEqual(shouldFireVelocityNudge(12, 0, false, tools, false), false);
    });

    it('does not fire when fewer than 4 read tool calls', () => {
        // 6 tool calls but only 3 are reads
        const tools = [
            { name: 'read_file' },
            { name: 'read_file' },
            { name: 'read_file' },
            { name: 'workspace_summary' },
            { name: 'workspace_summary' },
            { name: 'workspace_summary' },
        ];
        assert.strictEqual(shouldFireVelocityNudge(12, 0, false, tools, false), false);
    });
});

// ── buildVelocityNudgeMsg ─────────────────────────────────────────────────────

describe('buildVelocityNudgeMsg', () => {
    it('includes the turn count', () => {
        const msg = buildVelocityNudgeMsg(12, 5);
        assert.ok(msg.includes('12'));
    });

    it('contains write/edit guidance', () => {
        const msg = buildVelocityNudgeMsg(12, 5);
        assert.ok(msg.includes('write_file') || msg.includes('edit_file'));
    });
});
