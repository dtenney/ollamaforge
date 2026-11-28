/**
 * Unit tests for harness/toolDispatcher.ts
 *
 * Tests the AgentToolDispatcher facade (Phase 3.1).
 */

import * as assert from 'assert';
import { AgentToolDispatcher, createToolDispatcher, ToolRegistry, createToolRegistry, type AgentWithToolExecution } from '../../harness/toolDispatcher';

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

// ── ToolRegistry ──────────────────────────────────────────────────────────────

describe('ToolRegistry', () => {
    it('dispatches to a registered handler', async () => {
        const registry = new ToolRegistry();
        registry.register('read_file', async ({ path }) => `content of ${path}`);
        const result = await registry.dispatch('read_file', { path: 'foo.ts' });
        assert.strictEqual(result, 'content of foo.ts');
    });

    it('throws for unknown tool with no fallback', async () => {
        const registry = new ToolRegistry();
        await assert.rejects(
            () => registry.dispatch('unknown_tool', {}),
            /no handler registered for tool "unknown_tool"/,
        );
    });

    it('routes unknown tools to fallback', async () => {
        const registry = new ToolRegistry();
        registry.setFallback(async (name) => `fallback:${name}`);
        const result = await registry.dispatch('some_tool', {});
        assert.strictEqual(result, 'fallback:some_tool');
    });

    it('registered handler takes priority over fallback', async () => {
        const registry = new ToolRegistry();
        registry.register('read_file', async () => 'registered');
        registry.setFallback(async () => 'fallback');
        const result = await registry.dispatch('read_file', {});
        assert.strictEqual(result, 'registered');
    });

    it('unregister removes a handler', async () => {
        const registry = new ToolRegistry();
        registry.register('read_file', async () => 'registered');
        registry.unregister('read_file');
        registry.setFallback(async () => 'fallback');
        const result = await registry.dispatch('read_file', {});
        assert.strictEqual(result, 'fallback');
    });

    it('register() is chainable', () => {
        const registry = new ToolRegistry();
        const returned = registry.register('read_file', async () => 'x');
        assert.strictEqual(returned, registry);
    });

    it('registeredTools() lists all registered tool names', () => {
        const registry = new ToolRegistry();
        registry.register('read_file', async () => '');
        registry.register('write_file', async () => '');
        const tools = registry.registeredTools();
        assert.ok(tools.includes('read_file'));
        assert.ok(tools.includes('write_file'));
        assert.strictEqual(tools.length, 2);
    });

    it('has() returns true for registered tools', () => {
        const registry = new ToolRegistry();
        registry.register('read_file', async () => '');
        assert.strictEqual(registry.has('read_file'), true);
        assert.strictEqual(registry.has('write_file'), false);
    });
});

// ── createToolRegistry ────────────────────────────────────────────────────────

describe('createToolRegistry', () => {
    it('falls back to agent for unregistered tools', async () => {
        const agent = makeAgent(async (name) => `agent:${name}`);
        const registry = createToolRegistry(agent);
        const result = await registry.dispatch('shell_read', { command: 'ls' });
        assert.strictEqual(result, 'agent:shell_read');
    });

    it('registered handler overrides agent fallback', async () => {
        const agent = makeAgent(async () => 'agent-result');
        const registry = createToolRegistry(agent);
        registry.register('read_file', async () => 'registry-result');
        const result = await registry.dispatch('read_file', { path: 'foo.ts' });
        assert.strictEqual(result, 'registry-result');
    });
});
