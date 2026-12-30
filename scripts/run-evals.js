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

// ── Helpers ──────────────────────────────────────────────────────────────────────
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

  // For now, this is a placeholder that simulates a run.
  // In a real implementation, this would:
  //   1. Spin up a headless agent loop (or use the extension's agent.ts directly)
  //   2. Inject the fixture prompt
  //   3. Collect tool calls + final output
  //   4. Return the actual results

  // Simulated actual results (replace with real agent invocation):
  const actual = {
    toolsCalled: ['read_file', 'edit_file'],
    toolCallCount: 2,
    finalOutput: 'Done. Added triple function to src/calc.ts.',
    loopDetected: false,
  };

  const score = scoreFixture(fixture, actual);
  const duration = Date.now() - startTime;
  console.log(`[${fixture.name}] ${score.pass ? 'PASS' : 'FAIL'} (${duration}ms)`);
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

main().catch(err => {
  console.error(err);
  process.exit(1);
});