/**
 * Unit tests for harness/turnExecutor.ts
 *
 * Tests the TurnExecutor interface and AgentTurnExecutor delegation (Phase 2.1).
 */

import * as assert from 'assert';
import * as sinon from 'sinon';
import { AgentTurnExecutor, createTurnExecutor, OllamaModelClient, createModelClient, type AgentRunnable } from '../../harness/turnExecutor';

// ── Mock agent ────────────────────────────────────────────────────────────────

function makeAgent(opts: {
    tokens?: string[];
    toolCalls?: number;
    done?: boolean;
    stop?: boolean;
} = {}): AgentRunnable {
    return {
        async run(_userMessage: string, _model: string, post: (msg: object) => void) {
            // Emit tokens
            for (const t of opts.tokens ?? []) {
                post({ type: 'token', text: t });
            }
            // Emit tool call events
            for (let i = 0; i < (opts.toolCalls ?? 0); i++) {
                post({ type: 'toolCall', name: 'read_file' });
            }
            // Emit completion/stop signal
            if (opts.done) { post({ type: 'agentDone' }); }
            if (opts.stop) { post({ type: 'agentStop' }); }
        },
    };
}

// ── AgentTurnExecutor ─────────────────────────────────────────────────────────

describe('AgentTurnExecutor', () => {
    it('collects finalText from token events', async () => {
        const agent = makeAgent({ tokens: ['Hello', ' world', '!'] });
        const executor = new AgentTurnExecutor(agent);
        const result = await executor.execute('test', 'llama3', () => {});
        assert.strictEqual(result.finalText, 'Hello world!');
    });

    it('accumulates tokensGenerated', async () => {
        const agent = makeAgent({ tokens: ['abc', 'def'] });
        const executor = new AgentTurnExecutor(agent);
        const result = await executor.execute('test', 'llama3', () => {});
        assert.strictEqual(result.tokensGenerated, 6); // 3 + 3
    });

    it('counts toolCallCount from toolCall events', async () => {
        const agent = makeAgent({ toolCalls: 3 });
        const executor = new AgentTurnExecutor(agent);
        const result = await executor.execute('test', 'llama3', () => {});
        assert.strictEqual(result.toolCallCount, 3);
    });

    it('sets completed=true on agentDone', async () => {
        const agent = makeAgent({ done: true });
        const executor = new AgentTurnExecutor(agent);
        const result = await executor.execute('test', 'llama3', () => {});
        assert.strictEqual(result.completed, true);
    });

    it('sets aborted=true on agentStop', async () => {
        const agent = makeAgent({ stop: true });
        const executor = new AgentTurnExecutor(agent);
        const result = await executor.execute('test', 'llama3', () => {});
        assert.strictEqual(result.aborted, true);
        assert.ok(result.abortReason);
    });

    it('sets aborted=false and completed=false when neither fired', async () => {
        const agent = makeAgent({ tokens: ['Just a response'] });
        const executor = new AgentTurnExecutor(agent);
        const result = await executor.execute('test', 'llama3', () => {});
        assert.strictEqual(result.aborted, false);
        assert.strictEqual(result.completed, false);
        assert.strictEqual(result.abortReason, undefined);
    });

    it('passes all events through to the original post function', async () => {
        const agent = makeAgent({ tokens: ['hello'], toolCalls: 1, done: true });
        const executor = new AgentTurnExecutor(agent);
        const received: object[] = [];
        await executor.execute('test', 'llama3', (msg) => { received.push(msg); });
        const types = received.map(m => (m as Record<string, unknown>)['type']);
        assert.ok(types.includes('token'));
        assert.ok(types.includes('toolCall'));
        assert.ok(types.includes('agentDone'));
    });
});

// ── createTurnExecutor ────────────────────────────────────────────────────────

describe('createTurnExecutor', () => {
    it('returns an executor that delegates to the agent', async () => {
        const agent = makeAgent({ tokens: ['result'] });
        const executor = createTurnExecutor(agent);
        const result = await executor.execute('test', 'llama3', () => {});
        assert.strictEqual(result.finalText, 'result');
    });
});

// ── OllamaModelClient ─────────────────────────────────────────────────────────

describe('OllamaModelClient', () => {
    let streamStub: sinon.SinonStub;
    let fetchModelsStub: sinon.SinonStub;

    // Dynamically require the ollamaClient module so we can stub it
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const ollamaClient = require('../../ollamaClient') as typeof import('../../ollamaClient');

    beforeEach(() => {
        streamStub = sinon.stub(ollamaClient, 'streamChatRequest').resolves({
            content: 'mocked response',
            thinking: '',
            toolCalls: [],
            avgLogprob: -0.1,
        } as import('../../ollamaClient').StreamResult);
        fetchModelsStub = sinon.stub(ollamaClient, 'fetchModels').resolves(['model-a', 'model-b']);
    });

    afterEach(() => {
        sinon.restore();
    });

    it('delegates stream() to streamChatRequest with correct args', async () => {
        const client = new OllamaModelClient();
        const messages = [{ role: 'user' as const, content: 'hello' }];
        const onToken = sinon.stub();
        const result = await client.stream(messages, 'test-model', onToken);

        assert.ok(streamStub.calledOnce);
        const [calledModel, calledMessages, calledTools] = streamStub.firstCall.args;
        assert.strictEqual(calledModel, 'test-model');
        assert.deepStrictEqual(calledMessages, messages);
        assert.deepStrictEqual(calledTools, []);
        assert.strictEqual(result.content, 'mocked response');
    });

    it('passes tools option to streamChatRequest', async () => {
        const client = new OllamaModelClient();
        const tools = [{ type: 'function', function: { name: 'read_file' } }];
        await client.stream([], 'model', () => {}, { tools });

        const [, , calledTools] = streamStub.firstCall.args;
        assert.deepStrictEqual(calledTools, tools);
    });

    it('passes num_predict option as numPredict', async () => {
        const client = new OllamaModelClient();
        await client.stream([], 'model', () => {}, { num_predict: 512 });

        const [, , , , , calledOptions] = streamStub.firstCall.args;
        assert.strictEqual(calledOptions?.numPredict, 512);
    });

    it('passes stopRef option to streamChatRequest', async () => {
        const client = new OllamaModelClient();
        const stopRef = { stop: false };
        await client.stream([], 'model', () => {}, { stopRef });

        const [, , , , calledStopRef] = streamStub.firstCall.args;
        assert.strictEqual(calledStopRef, stopRef);
    });

    it('uses fresh stopRef when none provided', async () => {
        const client = new OllamaModelClient();
        await client.stream([], 'model', () => {});

        const [, , , , calledStopRef] = streamStub.firstCall.args;
        assert.strictEqual(calledStopRef.stop, false);
    });

    it('listModels() delegates to fetchModels', async () => {
        const client = new OllamaModelClient();
        const models = await client.listModels();
        assert.deepStrictEqual(models, ['model-a', 'model-b']);
        assert.ok(fetchModelsStub.calledOnce);
    });
});

// ── createModelClient ─────────────────────────────────────────────────────────

describe('createModelClient', () => {
    it('returns an OllamaModelClient instance', () => {
        const client = createModelClient();
        assert.ok(client instanceof OllamaModelClient);
    });
});
