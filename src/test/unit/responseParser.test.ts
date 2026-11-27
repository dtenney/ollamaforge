/**
 * Unit tests for harness/responseParser.ts
 *
 * Tests the pure response-parsing utilities extracted from Agent.run() Phase 2.2.
 */

import * as assert from 'assert';
import {
    parseTextToolCalls,
    stripModelSelfTalk,
    stripToolBlocks,
    cleanNativeDisplayContent,
    cleanHistoryContent,
    classifyTurnOutcome,
} from '../../harness/responseParser';

// ── parseTextToolCalls ────────────────────────────────────────────────────────

describe('parseTextToolCalls', () => {
    it('parses a single <tool> block', () => {
        const text = '<tool>{"name":"read_file","arguments":{"path":"src/foo.ts"}}</tool>';
        const calls = parseTextToolCalls(text);
        assert.strictEqual(calls.length, 1);
        assert.strictEqual(calls[0].function.name, 'read_file');
        assert.strictEqual((calls[0].function.arguments as { path: string }).path, 'src/foo.ts');
    });

    it('parses multiple <tool> blocks', () => {
        const text = [
            '<tool>{"name":"read_file","arguments":{"path":"a.ts"}}</tool>',
            '<tool>{"name":"write_file","arguments":{"path":"b.ts","content":"hello"}}</tool>',
        ].join('\n');
        const calls = parseTextToolCalls(text);
        assert.strictEqual(calls.length, 2);
        assert.strictEqual(calls[0].function.name, 'read_file');
        assert.strictEqual(calls[1].function.name, 'write_file');
    });

    it('deduplicates identical tool calls', () => {
        const block = '<tool>{"name":"read_file","arguments":{"path":"a.ts"}}</tool>';
        const calls = parseTextToolCalls(block + '\n' + block);
        assert.strictEqual(calls.length, 1);
    });

    it('parses raw JSON format', () => {
        const text = '{"name":"shell_read","arguments":{"command":"ls -la"}}';
        const calls = parseTextToolCalls(text);
        assert.strictEqual(calls.length, 1);
        assert.strictEqual(calls[0].function.name, 'shell_read');
    });

    it('parses markdown code block JSON', () => {
        const text = '```json\n{"name":"find_files","arguments":{"pattern":"*.ts"}}\n```';
        const calls = parseTextToolCalls(text);
        assert.strictEqual(calls.length, 1);
        assert.strictEqual(calls[0].function.name, 'find_files');
    });

    it('handles <function=> format', () => {
        const text = '<function=shell_read><parameter=command>ls -la</parameter></function>';
        const calls = parseTextToolCalls(text);
        assert.strictEqual(calls.length, 1);
        assert.strictEqual(calls[0].function.name, 'shell_read');
        assert.strictEqual((calls[0].function.arguments as { command: string }).command, 'ls -la');
    });

    it('returns empty array for text with no tool calls', () => {
        const text = 'This is just a plain text response with no tool calls.';
        const calls = parseTextToolCalls(text);
        assert.strictEqual(calls.length, 0);
    });

    it('unwraps double-JSON command arg', () => {
        // The model emits command as a stringified JSON object
        const innerJson = JSON.stringify({ command: 'git status' });
        const text = `<tool>{"name":"run_command","arguments":{"command":${JSON.stringify(innerJson)}}}</tool>`;
        const calls = parseTextToolCalls(text);
        assert.strictEqual(calls.length, 1);
        assert.strictEqual((calls[0].function.arguments as { command: string }).command, 'git status');
    });

    it('sanitizes narration path args', () => {
        const text = '<tool>{"name":"read_file","arguments":{"path":"Let me read the auth.py"}}</tool>';
        const calls = parseTextToolCalls(text);
        assert.strictEqual(calls.length, 1);
        // narration path should be stripped
        assert.strictEqual((calls[0].function.arguments as { path?: string }).path, undefined);
    });

    it('uses knownToolNames for bare tool name recovery', () => {
        const text = 'shell_read {"command":"ls -la"}';
        const known = new Set(['shell_read', 'read_file', 'write_file']);
        const calls = parseTextToolCalls(text, known);
        assert.strictEqual(calls.length, 1);
        assert.strictEqual(calls[0].function.name, 'shell_read');
    });

    it('handles <tooljson> format', () => {
        const text = '<tooljson>{"name":"read_file","arguments":{"path":"foo.ts"}}</tool_json>';
        const calls = parseTextToolCalls(text);
        assert.strictEqual(calls.length, 1);
        assert.strictEqual(calls[0].function.name, 'read_file');
    });

    it('coerces string offset/limit to numbers', () => {
        const text = '<tool>{"name":"read_file","arguments":{"path":"foo.ts","offset":"10","limit":"50"}}</tool>';
        const calls = parseTextToolCalls(text);
        assert.strictEqual(calls.length, 1);
        const args = calls[0].function.arguments as { offset: number; limit: number };
        assert.strictEqual(typeof args.offset, 'number');
        assert.strictEqual(args.offset, 10);
        assert.strictEqual(args.limit, 50);
    });
});

// ── stripModelSelfTalk ────────────────────────────────────────────────────────

describe('stripModelSelfTalk', () => {
    it('keeps text after Final Answer:', () => {
        const text = 'The user is asking about X.\n\nFinal Answer: The answer is Y.';
        assert.strictEqual(stripModelSelfTalk(text), 'The answer is Y.');
    });

    it('handles bold Final Answer marker', () => {
        const text = 'Reasoning here.\n\n**Final Answer:** The result.';
        assert.strictEqual(stripModelSelfTalk(text), 'The result.');
    });

    it('strips leading self-talk paragraphs', () => {
        const text = 'The user is asking for a summary.\n\nHere is the summary you requested.';
        const result = stripModelSelfTalk(text);
        assert.strictEqual(result, 'Here is the summary you requested.');
    });

    it('passes through clean text unchanged', () => {
        const text = 'Here is the answer to your question.';
        assert.strictEqual(stripModelSelfTalk(text), text);
    });

    it('handles empty string', () => {
        assert.strictEqual(stripModelSelfTalk(''), '');
    });
});

// ── stripToolBlocks ───────────────────────────────────────────────────────────

describe('stripToolBlocks', () => {
    it('removes <tool>...</tool> block', () => {
        const text = 'Before\n<tool>{"name":"read_file","arguments":{"path":"a.ts"}}</tool>\nAfter';
        const result = stripToolBlocks(text);
        assert.ok(!result.includes('<tool>'));
        assert.ok(result.includes('Before'));
        assert.ok(result.includes('After'));
    });

    it('removes raw JSON tool call lines', () => {
        const text = '{"name":"shell_read","arguments":{"command":"ls"}}';
        const result = stripToolBlocks(text);
        assert.strictEqual(result.trim(), '');
    });

    it('removes <tool_call> tags', () => {
        const text = 'Text<tool_call>foo</tool_call>more text';
        const result = stripToolBlocks(text);
        assert.ok(!result.includes('<tool_call>'));
    });

    it('passes through plain text unchanged', () => {
        const text = 'This is plain text with no tool blocks.';
        assert.strictEqual(stripToolBlocks(text), text);
    });
});

// ── cleanNativeDisplayContent ─────────────────────────────────────────────────

describe('cleanNativeDisplayContent', () => {
    it('strips <think>...</think> blocks', () => {
        const text = 'Before<think>internal reasoning</think>After';
        const result = cleanNativeDisplayContent(text);
        assert.ok(!result.includes('<think>'));
        assert.ok(!result.includes('internal reasoning'));
        assert.ok(result.includes('Before'));
        assert.ok(result.includes('After'));
    });

    it('strips unclosed <think> blocks', () => {
        const text = 'Start<think>incomplete thought';
        const result = cleanNativeDisplayContent(text);
        assert.ok(!result.includes('<think>'));
        assert.ok(result.includes('Start'));
    });

    it('strips <function_calls>...</function_calls>', () => {
        const text = 'Text<function_calls>foo(bar)</function_calls>more';
        const result = cleanNativeDisplayContent(text);
        assert.ok(!result.includes('<function_calls>'));
    });

    it('passes through clean text', () => {
        const text = 'Clean response text.';
        assert.strictEqual(cleanNativeDisplayContent(text), text);
    });
});

// ── cleanHistoryContent ───────────────────────────────────────────────────────

describe('cleanHistoryContent', () => {
    it('uses displayContent when available', () => {
        const result = cleanHistoryContent('clean display', 'raw with <think>noise</think>');
        assert.strictEqual(result, 'clean display');
    });

    it('falls back to raw content and strips think blocks', () => {
        const result = cleanHistoryContent('', 'prefix<think>reasoning</think>suffix');
        assert.ok(!result.includes('<think>'));
        assert.ok(result.includes('prefix'));
        assert.ok(result.includes('suffix'));
    });

    it('strips scratchpad blocks', () => {
        const result = cleanHistoryContent('', 'text<scratch_pad>notes</scratch_pad>end');
        assert.ok(!result.includes('<scratch_pad>'));
        assert.ok(result.includes('text'));
    });
});

// ── classifyTurnOutcome ───────────────────────────────────────────────────────

describe('classifyTurnOutcome', () => {
    it('classifies tool call turn', () => {
        const result = classifyTurnOutcome([{ function: { name: 'read_file', arguments: {} } }], '', undefined);
        assert.strictEqual(result.turnHasToolCall, true);
        assert.strictEqual(result.turnHasThinkOnly, false);
        assert.strictEqual(result.turnIsEmpty, false);
    });

    it('classifies text response turn', () => {
        const result = classifyTurnOutcome([], 'This is a substantial response.', undefined);
        assert.strictEqual(result.turnHasToolCall, false);
        assert.strictEqual(result.turnHasText, true);
        assert.strictEqual(result.turnHasThinkOnly, false);
        assert.strictEqual(result.turnIsEmpty, false);
    });

    it('classifies think-only turn', () => {
        const result = classifyTurnOutcome([], '', 'some internal thinking here');
        assert.strictEqual(result.turnHasToolCall, false);
        assert.strictEqual(result.turnHasText, false);
        assert.strictEqual(result.turnHasThinkOnly, true);
        assert.strictEqual(result.turnIsEmpty, false);
        assert.ok(result.thinkingLen > 0);
    });

    it('classifies empty turn', () => {
        const result = classifyTurnOutcome([], '', undefined);
        assert.strictEqual(result.turnHasToolCall, false);
        assert.strictEqual(result.turnHasText, false);
        assert.strictEqual(result.turnHasThinkOnly, false);
        assert.strictEqual(result.turnIsEmpty, true);
    });

    it('requires 20+ chars for text classification', () => {
        const result = classifyTurnOutcome([], 'short', undefined);
        assert.strictEqual(result.turnHasText, false);
        // 'short' is not empty string — turnIsEmpty requires displayContent.trim() to be falsy
        assert.strictEqual(result.turnIsEmpty, false);
    });
});
