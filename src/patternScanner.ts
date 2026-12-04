/**
 * Deterministic pattern scanner — runs BEFORE the LLM review pass.
 * Inspired by unslop-anything's detect.js: a zero-cost regex layer that
 * catches known bad patterns so the LLM only verifies hits in context
 * instead of scanning from scratch.
 *
 * "A hit is evidence, not a finding." The LLM must confirm each hit
 * before reporting it to the user.
 */

export type Severity = 'critical' | 'noticeable' | 'minor';

export interface PatternHit {
    file: string;
    line: number;
    severity: Severity;
    rule: string;
    message: string;
    snippet: string;
}

interface Rule {
    id: string;
    severity: Severity;
    message: string;
    pattern: RegExp;
    /** Only apply to files matching this glob (optional). */
    filePattern?: RegExp;
    /** Skip if the line also matches this (e.g. a comment). */
    skipIf?: RegExp;
}

const RULES: Rule[] = [
    // --- Critical ---
    {
        id: 'hardcoded-secret',
        severity: 'critical',
        message: 'Possible hardcoded secret (API key, token, or password).',
        pattern: /(?:api[_-]?key|secret|token|password|passwd|pwd)\s*[=:]\s*['"][A-Za-z0-9+/=_\-]{16,}['"]/i,
    },
    {
        id: 'eval-usage',
        severity: 'critical',
        message: 'eval() is a code-injection risk.',
        pattern: /\beval\s*\(/,
    },
    {
        id: 'innerhtml-raw',
        severity: 'critical',
        message: 'innerHTML with a template literal or variable — XSS risk.',
        pattern: /\.innerHTML\s*=\s*(?!['"](?:[a-z0-9\s<>-]+)['"])/,
        filePattern: /\.(tsx?|jsx?|html|vue|svelte)$/i,
    },
    {
        id: 'dangerously-set-innerhtml',
        severity: 'critical',
        message: 'dangerouslySetInnerHTML — verify the source is sanitised.',
        pattern: /dangerouslySetInnerHTML/,
        filePattern: /\.(tsx?|jsx?)$/i,
    },
    {
        id: 'sql-string-concat',
        severity: 'critical',
        message: 'SQL built via string concatenation — injection risk.',
        pattern: /(?:SELECT|INSERT|UPDATE|DELETE)\s+.*['"]\s*\+\s*/i,
    },

    // --- Noticeable ---
    {
        id: 'ts-any',
        severity: 'noticeable',
        message: 'Explicit `any` type — consider a concrete type or `unknown` + narrowing.',
        pattern: /:\s*any\b|<any>|as\s+any\b/,
        filePattern: /\.tsx?$/i,
    },
    {
        id: 'ts-ignore',
        severity: 'noticeable',
        message: '@ts-ignore / @ts-expect-error — verify the suppression is still needed.',
        pattern: /@ts-(?:ignore|expect-error)/,
        filePattern: /\.tsx?$/i,
    },
    {
        id: 'empty-catch',
        severity: 'noticeable',
        message: 'Empty catch block — errors are silently swallowed.',
        pattern: /catch\s*\([^)]*\)\s*\{\s*\}/,
    },
    {
        id: 'missing-await',
        severity: 'noticeable',
        message: 'Promise-returning call without await (or .then) — possible unhandled rejection.',
        pattern: /(?<!await\s)(?<!\.then\s)\b(?:fetch|readFile|writeFile|exec|query|request)\s*\([^)]*\)\s*;?\s*$/, 
        skipIf: /await\s|\.then\s|void\s|return\s/,
    },
    {
        id: 'console-log',
        severity: 'noticeable',
        message: 'console.log in production code — use the project logger.',
        pattern: /console\.(log|debug|info)\s*\(/,
        skipIf: /test|spec|__mocks__|fixture/i,
    },
    {
        id: 'loose-equality',
        severity: 'noticeable',
        message: 'Loose equality (==) — prefer === to avoid type coercion bugs.',
        pattern: /[^=!<>]==[^=]/,
        skipIf: /===|!==/,
    },
    {
        id: 'hardcoded-ip',
        severity: 'noticeable',
        message: 'Hardcoded IP address — use a config value or environment variable.',
        pattern: /\b(?:\d{1,3}\.){3}\d{1,3}\b/,
        skipIf: /0\.0\.0\.0|127\.0\.0\.1|255\./,
    },
    {
        id: 'require-in-esm',
        severity: 'noticeable',
        message: 'require() in an ESM module — use import instead.',
        pattern: /\brequire\s*\(/,
        filePattern: /\.m?ts$/i,
        skipIf: /\/\*.*@ts-.*\*\//,
    },

    // --- Minor ---
    {
        id: 'var-keyword',
        severity: 'minor',
        message: '`var` — prefer `let` or `const` for block scoping.',
        pattern: /\bvar\s+\w+/,
        skipIf: /\/\/\s*eslint-disable|\/\*\s*eslint-disable/,
    },
    {
        id: 'todo-fixture',
        severity: 'minor',
        message: 'TODO / FIXME / HACK comment — track it or resolve it.',
        pattern: /\b(?:TODO|FIXME|HACK|XXX)\b/,
    },
    {
        id: 'unused-param',
        severity: 'minor',
        message: 'Function parameter starts with underscore (likely unused) — remove or document why it is kept.',
        pattern: /\(\s*_\w+\s*[),]/,
        skipIf: /\/\*\s*@param|eslint-disable-next-line/,
    },
    {
        id: 'magic-number',
        severity: 'minor',
        message: 'Magic number — extract to a named constant for clarity.',
        pattern: /\b\d{4,}\b/,
        skipIf: /\/\*|\/\/|import|require|version|port|timeout|limit|size|width|height|year|202[0-9]|19[0-9]{2}/,
        filePattern: /\.(tsx?|jsx?|py|rs|go)$/i,
    },
];

/**
 * Scan a diff (unified format) and return pattern hits.
 * Only scans added lines (lines starting with `+`) to avoid flagging
 * pre-existing code.
 */
export function scanDiff(diff: string): PatternHit[] {
    const hits: PatternHit[] = [];
    const lines = diff.split('\n');
    let currentFile = '';
    let lineNum = 0;

    for (const raw of lines) {
        // Track file header
        if (raw.startsWith('+++ ')) {
            currentFile = raw.slice(4).replace(/^b\//, '').trim();
            continue;
        }
        if (raw.startsWith('--- ')) {
            continue;
        }
        // Track line numbers from hunk headers
        const hunk = raw.match(/^@@ -\d+(?:,\d+)? \+(\d+)/);
        if (hunk) {
            // Hunk header says the first content line is line N.
            // We increment before processing, so start at N-1.
            lineNum = parseInt(hunk[1], 10) - 1;
            continue;
        }
        // Only scan added lines
        if (raw.startsWith('+') && !raw.startsWith('+++')) {
            const content = raw.slice(1);
            lineNum++;
            for (const rule of RULES) {
                if (rule.filePattern && !rule.filePattern.test(currentFile)) continue;
                if (rule.skipIf && rule.skipIf.test(content)) continue;
                if (rule.pattern.test(content)) {
                    hits.push({
                        file: currentFile,
                        line: lineNum,
                        severity: rule.severity,
                        rule: rule.id,
                        message: rule.message,
                        snippet: content.trim().slice(0, 120),
                    });
                }
            }
        } else if (!raw.startsWith('-') && !raw.startsWith('---')) {
            lineNum++;
        }
    }

    // Deduplicate: same file+line+rule = one hit
    const seen = new Set<string>();
    return hits.filter(h => {
        const key = `${h.file}:${h.line}:${h.rule}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

/**
 * Format hits into a markdown block for inclusion in the LLM review prompt.
 * The LLM is instructed to verify each hit before reporting it.
 */
export function formatHits(hits: PatternHit[]): string {
    if (hits.length === 0) return '';

    const bySeverity: Record<Severity, PatternHit[]> = { critical: [], noticeable: [], minor: [] };
    for (const h of hits) bySeverity[h.severity].push(h);

    const label: Record<Severity, string> = {
        critical: '🔴 Critical',
        noticeable: '🟡 Noticeable',
        minor: '⚪ Minor',
    };

    const parts: string[] = [];
    for (const sev of ['critical', 'noticeable', 'minor'] as Severity[]) {
        const group = bySeverity[sev];
        if (group.length === 0) continue;
        parts.push(`**${label[sev]}** (${group.length})`);
        for (const h of group) {
            parts.push(`- \`${h.file}:${h.line}\` — ${h.message}\n  \`${h.snippet}\``);
        }
    }

    return (
        `**Pre-scan findings** (deterministic pattern matches — verify each before reporting):\n\n` +
        parts.join('\n') +
        `\n\n> A hit is evidence, not a finding. Read the surrounding context and confirm each hit is a real issue before including it in your review. Skip false positives.`
    );
}
