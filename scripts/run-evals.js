#!/usr/bin/env node
/**
 * scripts/run-evals.js — Scenario-based regression runner for OllamaForge agent.
 *
 * Usage:
 *   node scripts/run-evals.js                  # all fixtures
 *   node scripts/run-evals.js --tag refactor   # fixtures with matching tag
 *   node scripts/run-evals.js --name single-file-edit
 *   node scripts/run-evals.js --model qwen2.5-coder:7b
 *
 * Requires:
 *   npm run compile   (produces dist/ including dist/test/vscode-mock.js)
 *   Ollama running locally on http://127.0.0.1:11434
 */

'use strict';

const path  = require('path');
const fs    = require('fs');
const os    = require('os');

// ── Bootstrap vscode mock ─────────────────────────────────────────────────────
const mockPath = path.join(__dirname, '..', 'dist', 'test', 'vscode-mock.js');
if (!fs.existsSync(mockPath)) {
    console.error(`[evals] ERROR: ${mockPath} not found — run "npm run compile" first`);
    process.exit(1);
}
require(mockPath);

// ── Load agent from compiled bundle ──────────────────────────────────────────
const distMain = path.join(__dirname, '..', 'dist', 'agent.js');
if (!fs.existsSync(distMain)) {
    console.error(`[evals] ERROR: ${distMain} not found — run "npm run compile" first`);
    process.exit(1);
}
const { Agent } = require(distMain);

(async () => {
// ── CLI args ──────────────────────────────────────────────────────────────────
const args = process.argv.slice(2);
function getArg(flag) {
    const i = args.indexOf(flag);
    return i !== -1 ? args[i + 1] : null;
}
const filterTag  = getArg('--tag');
const filterName = getArg('--name');
const cliModel   = getArg('--model');
const cliServer  = getArg('--server');

// ── Point the vscode mock's config at a remote Ollama server ────────────────
if (cliServer) {
    const vscodeMock = require('vscode');
    vscodeMock.workspace.getConfiguration = () => ({
        get: (key, defaultValue) =>
            key === 'serverUrl' ? cliServer : defaultValue,
        update: () => Promise.resolve(),
        has: () => false,
        inspect: () => undefined,
    });
}

// ── Load fixtures ─────────────────────────────────────────────────────────────
const fixturesDir = path.join(__dirname, '..', 'evals', 'fixtures');
let fixtures = fs.readdirSync(fixturesDir)
    .filter(f => f.endsWith('.json'))
    .map(f => JSON.parse(fs.readFileSync(path.join(fixturesDir, f), 'utf8')));

if (filterName) {
    fixtures = fixtures.filter(f => f.name === filterName);
    if (!fixtures.length) { console.error(`[evals] No fixture named "${filterName}"`); process.exit(1); }
}
if (filterTag) {
    fixtures = fixtures.filter(f => (f.tags || []).includes(filterTag));
    if (!fixtures.length) { console.error(`[evals] No fixtures with tag "${filterTag}"`); process.exit(1); }
}

console.log(`\n[evals] Running ${fixtures.length} fixture(s)…\n`);

// ── Helpers ───────────────────────────────────────────────────────────────────

/** Recursively copy src dir into dest dir (dest created if needed). */
function copyDir(src, dest) {
    fs.mkdirSync(dest, { recursive: true });
    for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
        const s = path.join(src, entry.name);
        const d = path.join(dest, entry.name);
        if (entry.isDirectory()) { copyDir(s, d); }
        else { fs.copyFileSync(s, d); }
    }
}

/** Recursively remove a directory. */
function rmDir(p) {
    if (!fs.existsSync(p)) { return; }
    for (let attempt = 0; attempt < 5; attempt++) {
        try {
            fs.rmSync(p, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
            return;
        } catch (err) {
            if (err?.code === 'EPERM' || err?.code === 'EBUSY' || err?.code === 'ENOTEMPTY') {
                const until = Date.now() + 500;
                while (Date.now() < until) { /* busy-wait for handles to close */ }
                continue;
            }
            return; // give up silently — leftover temp dir is harmless
        }
    }
}

// ── Determine default model ───────────────────────────────────────────────────
let defaultModel = cliModel;
if (!defaultModel) {
    // Try to read from ollamaForge config in workspace settings, fall back to a known default.
    try {
        const pkgJson = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
        defaultModel = pkgJson?.contributes?.configuration?.properties?.['ollamaForge.defaultModel']?.default || 'qwen2.5-coder:7b';
    } catch {
        defaultModel = 'qwen2.5-coder:7b';
    }
}

// ── Results tracking ──────────────────────────────────────────────────────────
const results = [];

// ── Run each fixture ──────────────────────────────────────────────────────────
for (const fixture of fixtures) {
    const model = fixture.model || defaultModel;
    const fixtureResult = {
        name: fixture.name,
        model,
        passed: false,
        failures: [],
        toolTrace: [],
        finalText: '',
        turns: 0,
        durationMs: 0,
    };

    // ── Prepare temp workspace ────────────────────────────────────────────────
    let tmpWorkspace = null;
    if (fixture.workspace) {
        const srcWorkspace = path.join(__dirname, '..', fixture.workspace);
        if (!fs.existsSync(srcWorkspace)) {
            fixtureResult.failures.push(`workspace not found: ${fixture.workspace}`);
            results.push(fixtureResult);
            printResult(fixtureResult);
            continue;
        }
        tmpWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), `eval-${fixture.name}-`));
        copyDir(srcWorkspace, tmpWorkspace);
    } else {
        // No workspace: use a minimal temp dir
        tmpWorkspace = fs.mkdtempSync(path.join(os.tmpdir(), `eval-${fixture.name}-`));
    }

    const workspaceRoot = tmpWorkspace;
    const trace = []; // EvalTraceEntry[]
    let finalText = '';
    let turnCount = 0;
    let loopDetected = false;

    // ── Middleware: capture tool calls ────────────────────────────────────────
    const TRACE_MW_ID = `eval-trace-${fixture.name}`;
    Agent.use({
        id: TRACE_MW_ID,
        preHook: (name, args) => {
            // Record timing start in a side-channel
            trace.push({ tool: name, args: JSON.parse(JSON.stringify(args ?? {})), ok: false, ms: 0, _t0: Date.now() });
            return undefined; // don't block the tool call
        },
        postHook: (name, _args, result) => {
            // Find the most recent pending entry for this tool and finalize it
            for (let i = trace.length - 1; i >= 0; i--) {
                if (trace[i].tool === name && trace[i]._t0 !== undefined) {
                    trace[i].ms = Date.now() - trace[i]._t0;
                    trace[i].ok = typeof result === 'string' && !result.startsWith('[ERROR]');
                    delete trace[i]._t0;
                    break;
                }
            }
            return result;
        },
    });

    // ── post() callback: capture tokens + turns ───────────────────────────────
    const tokenBuf = { text: '' };
    function post(msg) {
        if (msg.type === 'token') { tokenBuf.text += msg.text || ''; }
        if (msg.type === 'agentStatus') { turnCount = msg.turn || turnCount; }
        if (msg.type === 'loopDetected') { loopDetected = true; }
    }

    // ── Stub requestConfirmation + askUser so agent never stalls ─────────────
    // We instantiate Agent directly; override the private fields via prototype
    // only for this run by patching the instance after creation.
    const agent = new Agent(workspaceRoot, null, null);

    // Yolo: auto-approve all tool confirmations so the agent never stalls on a prompt.
    agent.trustLevel = 'yolo';

    const t0 = Date.now();
    try {
        await agent.run(fixture.prompt, model, post);
    } catch (err) {
        fixtureResult.failures.push(`Agent.run threw: ${err?.message || err}`);
    }

    fixtureResult.durationMs = Date.now() - t0;
    finalText = tokenBuf.text.trim();
    fixtureResult.finalText = finalText.slice(0, 500); // truncate for readability
    fixtureResult.toolTrace = trace.map(e => ({ tool: e.tool, ok: e.ok, ms: e.ms }));
    fixtureResult.turns = turnCount;

    // Unregister middleware so it doesn't affect subsequent fixtures
    Agent.unuse(TRACE_MW_ID);

    // ── Clean up temp workspace ───────────────────────────────────────────────
    rmDir(tmpWorkspace);

    // ── Evaluate assertions ───────────────────────────────────────────────────
    const expect = fixture.expect || {};
    const calledTools = new Set(trace.map(e => e.tool));

    // toolsCalled: all listed tools must have been called
    for (const tool of (expect.toolsCalled || [])) {
        if (!calledTools.has(tool)) {
            fixtureResult.failures.push(`toolsCalled: "${tool}" was never called`);
        }
    }

    // toolsForbidden: none of these may have been called
    for (const tool of (expect.toolsForbidden || [])) {
        if (calledTools.has(tool)) {
            fixtureResult.failures.push(`toolsForbidden: "${tool}" was called but should not be`);
        }
    }

    // toolCallOrder: listed tools must appear in this relative order in the trace
    if ((expect.toolCallOrder || []).length >= 2) {
        const ordered = trace.map(e => e.tool);
        let pos = 0;
        for (const tool of expect.toolCallOrder) {
            const idx = ordered.indexOf(tool, pos);
            if (idx === -1) {
                fixtureResult.failures.push(`toolCallOrder: "${tool}" not found after position ${pos}`);
                break;
            }
            pos = idx + 1;
        }
    }

    // maxToolCalls
    if (expect.maxToolCalls != null && trace.length > expect.maxToolCalls) {
        fixtureResult.failures.push(`maxToolCalls: made ${trace.length} calls (limit ${expect.maxToolCalls})`);
    }

    // finalContains
    for (const sub of (expect.finalContains || [])) {
        if (!finalText.includes(sub)) {
            fixtureResult.failures.push(`finalContains: "${sub}" not found in final response`);
        }
    }

    // finalNotContains
    for (const sub of (expect.finalNotContains || [])) {
        if (finalText.includes(sub)) {
            fixtureResult.failures.push(`finalNotContains: "${sub}" found in final response but should not be`);
        }
    }

    // noLoopDetected
    if (expect.noLoopDetected && loopDetected) {
        fixtureResult.failures.push('noLoopDetected: loop was detected during run');
    }

    // maxTurns exhausted without legitimate stop = failure
    if (turnCount >= fixture.maxTurns) {
        fixtureResult.failures.push(`maxTurns: hit turn limit (${fixture.maxTurns}) without completing`);
    }

    fixtureResult.passed = fixtureResult.failures.length === 0;
    results.push(fixtureResult);
    printResult(fixtureResult);
}

// ── Summary table ─────────────────────────────────────────────────────────────
const passed = results.filter(r => r.passed).length;
const failed = results.length - passed;
const totalMs = results.reduce((s, r) => s + r.durationMs, 0);

console.log('\n' + '─'.repeat(60));
console.log(`Results: ${passed}/${results.length} passed   (${(totalMs / 1000).toFixed(1)}s total)`);
if (failed > 0) {
    console.log(`\nFailed fixtures:`);
    for (const r of results.filter(r => !r.passed)) {
        console.log(`  ✗ ${r.name}`);
        for (const f of r.failures) { console.log(`      • ${f}`); }
    }
}
console.log('');

// ── Write results JSON ────────────────────────────────────────────────────────
const gitSha = (() => {
    try { return require('child_process').execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim(); }
    catch { return 'unknown'; }
})();
const outDir = path.join(__dirname, '..', '.ollamaforge', 'tmp');
fs.mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, `eval-results-${new Date().toISOString().slice(0, 10)}.json`);
fs.writeFileSync(outFile, JSON.stringify({
    date: new Date().toISOString(),
    gitSha,
    passed,
    failed,
    totalMs,
    results,
}, null, 2));
console.log(`[evals] Results written → ${outFile}\n`);

process.exit(failed > 0 ? 1 : 0);
})();

// ── Print one result row ──────────────────────────────────────────────────────
function printResult(r) {
    const icon  = r.passed ? '✓' : '✗';
    const tools = r.toolTrace.map(e => e.tool).join(' → ');
    const time  = (r.durationMs / 1000).toFixed(1) + 's';
    console.log(`  ${icon} ${r.name.padEnd(40)} ${time.padStart(6)}  [${r.model}]`);
    if (tools) { console.log(`      tools: ${tools}`); }
    for (const f of r.failures) { console.log(`      ✗ ${f}`); }
}
