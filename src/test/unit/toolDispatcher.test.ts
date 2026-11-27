/**
 * Unit tests for harness/toolDispatcher.ts
 *
 * Tests the AgentToolDispatcher facade (Phase 3.1).
 */

import * as assert from 'assert';
import { AgentToolDispatcher, createToolDispatcher, type AgentWithToolExecution } from '../../harness/toolDispatcher';

// ── Mock agent ────────────────────────────────────────────────────────────────

function makeAgent(handler: (name: string, args: Record<string, unknown>, toolId: string) => Promise<string>): AgentWithToolExecution {
    return { dispatchTool: handler };
}

// ── AgentToolDispatcher ───────────────────────────────────────────────────────

describe('AgentToolDispatcher', () => {
    it('delegates to agent.dispatchTool', async () => {
        const agent = makeAgent(async (name, args) => `${name}:${JSON.stringify(args)}`);
        const dispatcher = new AgentToolDispatcher(agent);
        const result = await dispatcher.dispatch('read_file', { path: 'foo.ts' });
        assert.strictEqual(result, 'read_file:{"path":"foo.ts"}');
    });

    it('passes a generated toolId to the agent', async () => {
        let receivedToolId = '';
        const agent = makeAgent(async (_name, _args, toolId) => { receivedToolId = toolId; return ''; });
        const dispatcher = new AgentToolDispatcher(agent);
        await dispatcher.dispatch('shell_read', { command: 'ls' });
        assert.ok(receivedToolId.startsWith('dispatch_shell_read_'));
    });

    it('increments toolId counter across calls', async () => {
        const toolIds: string[] = [];
        const agent = makeAgent(async (_name, _args, toolId) => { toolIds.push(toolId); return ''; });
        const dispatcher = new AgentToolDispatcher(agent);
        await dispatcher.dispatch('read_file', { path: 'a.ts' });
        await dispatcher.dispatch('read_file', { path: 'b.ts' });
        assert.ok(toolIds[0].endsWith('_1'));
        assert.ok(toolIds[1].endsWith('_2'));
    });

    it('passes through tool errors from agent', async () => {
        const agent = makeAgent(async () => { throw new Error('tool failed'); });
        const dispatcher = new AgentToolDispatcher(agent);
        await assert.rejects(() => dispatcher.dispatch('run_command', { command: 'bad' }), /tool failed/);
    });
});

// ── createToolDispatcher ──────────────────────────────────────────────────────

describe('createToolDispatcher', () => {
    it('returns a dispatcher that delegates to the agent', async () => {
        const agent = makeAgent(async (name) => `result:${name}`);
        const dispatcher = createToolDispatcher(agent);
        const result = await dispatcher.dispatch('workspace_summary', {});
        assert.strictEqual(result, 'result:workspace_summary');
    });
});
