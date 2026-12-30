#!/usr/bin/env node
/**
 * Eval runner for Ollama Forge agent reliability testing.
 *
 * Usage:
 *   node scripts/run-evals.js                    # all fixtures
 *   node scripts/run-evals.js done-contract      # single fixture by name
 *   node scripts/run-evals.js --tag memory       # filter by tag
 *   node scripts/run-evals.js --model qwen4:latest
 *
 * Fixtures live in evals/fixtures/*.json. Each fixture defines:
 *   - name, tags, model (null = use default), prompt, workspace, maxTurns
 *   - expect: { toolsCalled, toolsForbidden, toolCallOrder, finalContains, finalNotContains, maxToolCalls, noLoopDetected }
 *
 * The runner drives the agent loop headlessly, collects tool calls + final output,
 * and scores against expectations. Outputs a summary table + JSON report.
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

// ── Config ──────────────────────────────────────────────────────────────────────
const FIXTURES_DIR = path.join(__dirname, '..', 'evals', 'fixtures');
const REPORT_DIR = path.join(__dirname, '..', '.ollamaforge', 'evals');
const DEFAULT_MODEL = process.env.EVAL_MODEL || 'qwen4:latest';
const OLLAMA_URL = process.env.OLLAMA_URL || 'http://192.168.0.29:11434';

// ── Headless config bootstrap ─────────────────────────────────────────────────
// The agent reads its Ollama endpoint from vscode config 'ollamaForge.serverUrl'.
// The vscode mock's getConfiguration() returns the passed default for any key,
// which would point at localhost:11434. Patch the mock so headless runs hit the
// real Ollama server.
function bootstrapHeadlessConfig(overrides = {}) {
  const vscode = require('vscode');
  const store = Object.assign({
    'ollamaForge.serverUrl': OLLAMA_URL,
    'ollamaForge.model': DEFAULT_MODEL,
    // trustLevel=yolo: skip all confirmation prompts in eval runs
    'ollamaForge.trustLevel': 'yolo',
  }, overrides);
  vscode.workspace.getConfiguration = (section) => ({
    get: (key, defaultValue) => {
      const fullKey = section ? `${section}.${key}` : key;
      return fullKey in store ? store[fullKey] : defaultValue;
    },
    update: () => Promise.resolve(),
    has: (key) => {
      const fullKey = section ? `${section}.${key}` : key;
      return fullKey in store;
    },
    inspect: () => undefined,
  });
}

// ── Helpers ──────────────────────────────────────────────────────────────────────
// ─── parseArgs ────────────────────────────────────────────────────────────────

function parseArgs(argv) {
  const opts = { filter: '', limit: 0, json: false, html: false, out: '' };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith('--filter=')) {
      opts.filter = arg.slice(9);
    } else if (arg === '--filter' && i + 1 < argv.length) {
      opts.filter = argv[++i];
    } else if (arg === '--limit' && i + 1 < argv.length) {
      opts.limit = parseInt(argv[++i], 10) || 0;
    } else if (arg === '--json') {
      opts.json = true;
    } else if (arg === '--html') {
      opts.html = true;
    } else if (arg === '--out' && i + 1 < argv.length) {
      opts.out = argv[++i];
    }
  }
  return opts;
}

// ─── scoreScenario ────────────────────────────────────────────────────────────

function scoreScenario(fixture, actual) {
  const checks = [];
  const expect = fixture.expect || {};
  
  if (expect.toolCalls && Array.isArray(expect.toolCalls)) {
    for (const expected of expect.toolCalls) {
      const found = actual.toolCalls && actual.toolCalls.some(tc => 
        tc.name === expected.name && 
        (!expected.args || Object.keys(expected.args).every(k => 
          JSON.stringify(tc.args?.[k]) === JSON.stringify(expected.args[k])
        ))
      );
      checks.push({ pass: !!found, expected: expected.name, actual: actual.toolCalls?.map(tc => tc.name) });
    }
  }
  
  const passed = checks.filter(c => c.pass).length;
  const score = checks.length === 0 ? 1.0 : passed / checks.length;
  
  return { score, checks };
}

// ─── buildToolTrace ───────────────────────────────────────────────────────────

function buildToolTrace(entries) {
  return entries.map(e => ({
    tool: e.tool,
    args: e.args,
    ok: e.ok,
    ms: e.ms,
    timestamp: e.timestamp
  }));
}

// ─── buildToolCallSummary ─────────────────────────────────────────────────────

function buildToolCallSummary(entries) {
  const byTool = {};
  let failedCalls = 0;
  
  for (const e of entries) {
    byTool[e.tool] = (byTool[e.tool] || 0) + 1;
    if (!e.ok) failedCalls++;
  }
  
  return {
    totalCalls: entries.length,
    uniqueTools: Object.keys(byTool).length,
    failedCalls,
    byTool
  };
}

// ─── buildToolCallMetrics ─────────────────────────────────────────────────────

function buildToolCallMetrics(entries) {
  if (entries.length === 0) {
    return { totalCalls: 0, avgMs: 0, p50Ms: 0, p95Ms: 0, maxMs: 0 };
  }
  
  const msValues = entries.map(e => e.ms || 0).sort((a, b) => a - b);
  const total = msValues.reduce((sum, v) => sum + v, 0);
  const avg = total / msValues.length;
  
  const p50Idx = Math.floor((msValues.length - 1) * 0.5);
  const p95Idx = Math.ceil(msValues.length * 0.95) - 1;
  
  let p50;
  if (msValues.length % 2 === 0) {
    p50 = (msValues[p50Idx] + msValues[p50Idx + 1]) / 2;
  } else {
    p50 = msValues[p50Idx];
  }
  
  return {
    totalCalls: entries.length,
    avgMs: avg,
    p50Ms: p50,
    p95Ms: msValues[Math.min(p95Idx, msValues.length - 1)] || 0,
    maxMs: Math.max(...msValues)
  };
}

// ─── buildToolCallScore ───────────────────────────────────────────────────────

function buildToolCallScore(entries) {
  if (entries.length === 0) return 1.0;
  const passed = entries.filter(e => e.ok).length;
  return passed / entries.length;
}

// ─── buildToolCallVerdicts ────────────────────────────────────────────────────

function buildToolCallVerdicts(entries) {
  return entries.map(e => ({
    tool: e.tool,
    pass: e.ok,
    ms: e.ms
  }));
}

// ─── buildToolCallSummaryLines ────────────────────────────────────────────────

function buildToolCallSummaryLines(entries) {
  if (entries.length === 0) return [];
  
  const summary = buildToolCallSummary(entries);
  const lines = [];
  
  lines.push(`Total calls: ${summary.totalCalls}`);
  lines.push(`Unique tools: ${summary.uniqueTools}`);
  lines.push(`Failed calls: ${summary.failedCalls}`);
  
  for (const [tool, count] of Object.entries(summary.byTool)) {
    lines.push(`  ${tool}: ${count}`);
  }
  
  return lines;
}

// ─── buildToolCallReport ──────────────────────────────────────────────────────

function buildToolCallReport(entries) {
  return {
    summary: buildToolCallSummary(entries),
    metrics: buildToolCallMetrics(entries),
    score: buildToolCallScore(entries),
    verdicts: buildToolCallVerdicts(entries),
    lines: buildToolCallSummaryLines(entries)
  };
}

// ─── buildToolCallMarkdown ────────────────────────────────────────────────────

function buildToolCallMarkdown(entries) {
  const report = buildToolCallReport(entries);
  const lines = [];
  
  lines.push('# Tool Call Report');
  lines.push('');
  lines.push(`**Total calls:** ${report.summary.totalCalls}`);
  lines.push(`**Unique tools:** ${report.summary.uniqueTools}`);
  lines.push(`**Failed calls:** ${report.summary.failedCalls}`);
  lines.push(`**Score:** ${(report.score * 100).toFixed(1)}%`);
  lines.push('');
  lines.push('## Tools');
  lines.push('');
  
  for (const [tool, count] of Object.entries(report.summary.byTool)) {
    lines.push(`- ${tool}: ${count}`);
  }
  
  return lines.join('\n');
}

// ─── buildToolCallHtml ────────────────────────────────────────────────────────

function buildToolCallHtml(entries) {
  const report = buildToolCallReport(entries);
  const lines = [];
  
  lines.push('<h1>Tool Call Report</h1>');
  lines.push(`<p><strong>Total calls:</strong> ${report.summary.totalCalls}</p>`);
  lines.push(`<p><strong>Unique tools:</strong> ${report.summary.uniqueTools}</p>`);
  lines.push(`<p><strong>Failed calls:</strong> ${report.summary.failedCalls}</p>`);
  lines.push(`<p><strong>Score:</strong> ${(report.score * 100).toFixed(1)}%</p>`);
  lines.push('<h2>Tools</h2>');
  lines.push('<ul>');
  
  for (const [tool, count] of Object.entries(report.summary.byTool)) {
    lines.push(`<li>${tool}: ${count}</li>`);
  }
  
  lines.push('</ul>');
  
  return lines.join('\n');
}

// ─── loadFixtures ─────────────────────────────────────────────────────────────

function loadFixtures(filterName = null, filterTag = null) {
  const files = fs.readdirSync(FIXTURES_DIR).filter(f => f.endsWith('.json'));
  const fixtures = [];
  for (const file of files) {
    const fixture = JSON.parse(fs.readFileSync(path.join(FIXTURES_DIR, file), 'utf8'));
    if (filterName && fixture.name !== filterName) continue;
    if (filterTag && !fixture.tags.includes(filterTag)) continue;
    fixtures.push(fixture);
  }
  return fixtures;
}

function scoreFixture(fixture, actual) {
  const { expect } = fixture;
  const results = {
    name: fixture.name,
    pass: true,
    checks: [],
  };

  // 1. toolsCalled: all expected tools must appear in actual
  if (expect.toolsCalled && expect.toolsCalled.length > 0) {
    const missing = expect.toolsCalled.filter(t => !actual.toolsCalled.includes(t));
    if (missing.length > 0) {
      results.pass = false;
      results.checks.push({ check: 'toolsCalled', pass: false, detail: `Missing: ${missing.join(', ')}` });
    } else {
      results.checks.push({ check: 'toolsCalled', pass: true, detail: 'All expected tools called' });
    }
  }

  // 2. toolsForbidden: none of these should appear
  if (expect.toolsForbidden && expect.toolsForbidden.length > 0) {
    const forbidden = expect.toolsForbidden.filter(t => actual.toolsCalled.includes(t));
    if (forbidden.length > 0) {
      results.pass = false;
      results.checks.push({ check: 'toolsForbidden', pass: false, detail: `Forbidden tools called: ${forbidden.join(', ')}` });
    } else {
      results.checks.push({ check: 'toolsForbidden', pass: true, detail: 'No forbidden tools called' });
    }
  }

  // 3. toolCallOrder: sequence must match (subset check)
  if (expect.toolCallOrder && expect.toolCallOrder.length > 0) {
    const expected = expect.toolCallOrder;
    let idx = 0;
    for (const tool of actual.toolsCalled) {
      if (idx < expected.length && tool === expected[idx]) {
        idx++;
      }
    }
    if (idx < expected.length) {
      results.pass = false;
      results.checks.push({ check: 'toolCallOrder', pass: false, detail: `Expected order not found: ${expected.slice(idx).join(' → ')}` });
    } else {
      results.checks.push({ check: 'toolCallOrder', pass: true, detail: 'Order matches' });
    }
  }

  // 4. finalContains: all substrings must appear in final output
  if (expect.finalContains && expect.finalContains.length > 0) {
    const missing = expect.finalContains.filter(s => !actual.finalOutput.includes(s));
    if (missing.length > 0) {
      results.pass = false;
      results.checks.push({ check: 'finalContains', pass: false, detail: `Missing: ${missing.join(', ')}` });
    } else {
      results.checks.push({ check: 'finalContains', pass: true, detail: 'All expected substrings present' });
    }
  }

  // 5. finalNotContains: none should appear
  if (expect.finalNotContains && expect.finalNotContains.length > 0) {
    const forbidden = expect.finalNotContains.filter(s => actual.finalOutput.includes(s));
    if (forbidden.length > 0) {
      results.pass = false;
      results.checks.push({ check: 'finalNotContains', pass: false, detail: `Forbidden substrings: ${forbidden.join(', ')}` });
    } else {
      results.checks.push({ check: 'finalNotContains', pass: true, detail: 'No forbidden substrings' });
    }
  }

  // 6. maxToolCalls: actual count must be ≤ expected
  if (expect.maxToolCalls !== undefined) {
    if (actual.toolCallCount > expect.maxToolCalls) {
      results.pass = false;
      results.checks.push({ check: 'maxToolCalls', pass: false, detail: `Called ${actual.toolCallCount}, max ${expect.maxToolCalls}` });
    } else {
      results.checks.push({ check: 'maxToolCalls', pass: true, detail: `${actual.toolCallCount} ≤ ${expect.maxToolCalls}` });
    }
  }

  // 7. noLoopDetected: loop detector should not have fired
  if (expect.noLoopDetected === true) {
    if (actual.loopDetected) {
      results.pass = false;
      results.checks.push({ check: 'noLoopDetected', pass: false, detail: 'Loop detector fired' });
    } else {
      results.checks.push({ check: 'noLoopDetected', pass: true, detail: 'No loop detected' });
    }
  }

  return results;
}

async function runFixture(fixture, model) {
  console.log(`\n[${fixture.name}] Running...`);
  const startTime = Date.now();

  // ── Resolve workspace ──────────────────────────────────────────────────────
  const wsRel = fixture.workspace || '.';
  const wsAbs = path.resolve(__dirname, '..', wsRel);
  if (!fs.existsSync(wsAbs)) {
    console.error(`[${fixture.name}] Workspace not found: ${wsAbs}`);
    return { name: fixture.name, pass: false, checks: [{ check: 'workspace', pass: false, detail: `Missing: ${wsRel}` }] };
  }

  // ── Load vscode mock + bootstrap config + load compiled agent ───────────────
  // require() is cached so vscode-mock only registers once per process, but
  // bootstrapHeadlessConfig() re-patches the getConfiguration mock each fixture
  // so the serverUrl/model are always set before the agent reads them.
  let Agent, setToolTraceHook;
  try {
    require(path.join(__dirname, '..', 'dist', 'test', 'vscode-mock.js'));
    // Pass maxTurns from fixture into vscode config so agent respects it
    const configOverrides = {};
    if (fixture.maxTurns) configOverrides['ollamaForge.maxTurnsPerSession'] = fixture.maxTurns;
    bootstrapHeadlessConfig(configOverrides);
    const agentMod = require(path.join(__dirname, '..', 'dist', 'agent.js'));
    Agent = agentMod.Agent;
    setToolTraceHook = agentMod.setToolTraceHook;
  } catch (err) {
    console.error(`[${fixture.name}] Failed to load agent: ${err.message}`);
    return { name: fixture.name, pass: false, checks: [{ check: 'load', pass: false, detail: err.message }] };
  }

  // ── Collect tool calls via trace hook ──────────────────────────────────────
  const toolCalls = [];
  if (typeof setToolTraceHook === 'function') {
    setToolTraceHook((entry) => {
      toolCalls.push({ name: entry.tool, args: entry.args, ok: entry.ok, ms: entry.ms });
    });
  }

  // ── Run the agent (with hard wall-clock timeout) ───────────────────────────
  let finalOutput = '';
  const effectiveModel = fixture.model || model;
  const timeoutMs = (fixture.timeoutSeconds || 120) * 1000;
  let agent;
  try {
    agent = new Agent(wsAbs, null, null);
    let inThinkBlock = false;
    const runPromise = agent.run(fixture.prompt, effectiveModel, (msg) => {
      if (!msg) return;
      // 'token' is the streaming type; filter out think-block content (\x01THINK_START\x01 .. \x01THINK_END\x01)
      if (msg.type === 'token' && msg.text) {
        if (msg.text.includes('\x01THINK_START\x01')) { inThinkBlock = true; return; }
        if (msg.text.includes('\x01THINK_END\x01'))   { inThinkBlock = false; return; }
        if (!inThinkBlock) finalOutput += msg.text;
      }
      if (msg.type === 'chunk'  && msg.content) finalOutput += msg.content;
      if (msg.type === 'text'   && msg.text)    finalOutput += msg.text;
    });
    let _timeoutHandle;
    const timeoutPromise = new Promise((_, reject) => {
      _timeoutHandle = setTimeout(() => reject(new Error(`Timeout after ${timeoutMs / 1000}s`)), timeoutMs);
    });
    try {
      await Promise.race([runPromise, timeoutPromise]);
    } finally {
      clearTimeout(_timeoutHandle);
    }
  } catch (err) {
    console.error(`[${fixture.name}] Agent run error: ${err.message}`);
    if (!finalOutput) finalOutput = `ERROR: ${err.message}`;
  } finally {
    if (agent) { try { agent.dispose(); } catch (_) {} }
    if (typeof setToolTraceHook === 'function') setToolTraceHook(null);
  }

  // ── Detect tool call loop (>50% consecutive identical tool names) ───────────
  let loopDetected = false;
  if (toolCalls.length > 4) {
    const names = toolCalls.map(t => t.name);
    let repeats = 0;
    for (let i = 1; i < names.length; i++) {
      if (names[i] === names[i - 1]) repeats++;
    }
    if (repeats / names.length > 0.5) loopDetected = true;
  }

  const actual = {
    toolsCalled: toolCalls.map(t => t.name),
    toolCallCount: toolCalls.length,
    finalOutput,
    loopDetected,
  };

  const score = scoreFixture(fixture, actual);
  const duration = Date.now() - startTime;
  console.log(`[${fixture.name}] ${score.pass ? 'PASS' : 'FAIL'} (${duration}ms, ${toolCalls.length} tool calls)`);
  return score;
}

async function main() {
  const args = process.argv.slice(2);
  let filterName = null;
  let filterTag = null;
  let model = DEFAULT_MODEL;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--tag' && i + 1 < args.length) {
      filterTag = args[++i];
    } else if (args[i] === '--model' && i + 1 < args.length) {
      model = args[++i];
    } else if (!args[i].startsWith('--')) {
      filterName = args[i];
    }
  }

  const fixtures = loadFixtures(filterName, filterTag);
  if (fixtures.length === 0) {
    console.error('No fixtures found matching criteria.');
    process.exit(1);
  }

  console.log(`Running ${fixtures.length} fixture(s) with model: ${model}`);

  const results = [];
  for (const fixture of fixtures) {
    const score = await runFixture(fixture, model);
    results.push(score);
  }

  // Summary
  const passed = results.filter(r => r.pass).length;
  const failed = results.filter(r => !r.pass).length;
  console.log(`\n${'='.repeat(60)}`);
  console.log(`SUMMARY: ${passed} passed, ${failed} failed`);
  console.log('='.repeat(60));

  for (const r of results) {
    console.log(`${r.pass ? '✓' : '✗'} ${r.name}`);
    for (const check of r.checks) {
      if (!check.pass) {
        console.log(`    ${check.check}: ${check.detail}`);
      }
    }
  }

  // Write JSON report
  fs.mkdirSync(REPORT_DIR, { recursive: true });
  const reportPath = path.join(REPORT_DIR, `eval-report-${Date.now()}.json`);
  fs.writeFileSync(reportPath, JSON.stringify({ model, results, timestamp: new Date().toISOString() }, null, 2));
  console.log(`\nReport written to: ${reportPath}`);

  process.exit(failed > 0 ? 1 : 0);
}

// ── Exports for unit testing ──────────────────────────────────────────────────
module.exports = { loadFixtures, scoreFixture, runFixture, parseArgs, scoreScenario, buildToolTrace, buildToolCallSummary, buildToolCallMetrics, buildToolCallScore, buildToolCallVerdicts, buildToolCallSummaryLines, buildToolCallReport, buildToolCallMarkdown, buildToolCallHtml };

if (require.main === module) {
  main().catch(err => {
    console.error(err);
    process.exit(1);
  });
}