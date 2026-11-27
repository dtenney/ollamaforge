/**
 * harness/responseParser.ts — Pure response-parsing utilities.
 *
 * Extracted from Agent.run() as part of Phase 2.2 of the harness decomposition.
 * All functions here are pure (no `this.*`, no loop-control side effects).
 *
 * Exports:
 *   - parseTextToolCalls    — parse tool calls from text-mode model output
 *   - stripModelSelfTalk    — remove reasoning preamble from visible output
 *   - stripToolBlocks       — remove <tool>…</tool> and similar blocks from content
 *   - cleanNativeDisplayContent — clean display content for native (non-text) mode
 *   - cleanHistoryContent   — strip think/scratchpad blocks before storing in history
 *   - classifyTurnOutcome   — classify a turn as TOOL_CALL / TEXT / THINK_ONLY / EMPTY
 */

import type { OllamaToolCall } from '../ollamaClient';
import { logInfo, logWarn } from '../logger';
import { repairToolJson, fixRawNewlinesInJson, extractEditFileArgs } from '../agentToolJsonRepair';

// ── Pre-compiled regexes ──────────────────────────────────────────────────────

/** JSON inside markdown code blocks — ```json\n{...}\n``` */
const CODE_BLOCK_JSON_RE = /```(?:json)?\s*\n?\s*(\{[\s\S]*?\})\s*\n?```/gi;

// ── parseTextToolCalls ────────────────────────────────────────────────────────

/**
 * Parse <tool>…</tool> blocks, raw JSON, or JSON in markdown code blocks
 * from text-mode model output.
 *
 * @param text          Raw model output text
 * @param knownToolNames Set of valid tool names (used for bare-name and fenced-block recovery)
 */
export function parseTextToolCalls(text: string, knownToolNames: Set<string> = new Set()): OllamaToolCall[] {
    const calls: OllamaToolCall[] = [];
    const seenIds = new Set<string>(); // Prevent duplicates

    // Helper to add a parsed tool call
    const addCall = (parsed: { name?: string; arguments?: Record<string, unknown>; [key: string]: unknown }, source: string) => {
        if (!parsed.name || typeof parsed.name !== 'string') return;

        let args: Record<string, unknown>;
        if (parsed.arguments !== undefined) {
            if (typeof parsed.arguments === 'string') {
                try { args = JSON.parse(parsed.arguments as unknown as string); }
                catch { args = {}; }
            } else {
                args = parsed.arguments;
            }
        } else {
            const { name, ...rest } = parsed;
            args = rest as Record<string, unknown>;
        }

        // Recover degenerate args: model sometimes emits one key whose value contains
        // the rest of the args as an embedded JSON string.
        if (Object.keys(args).length === 1) {
            const [soleKey, soleVal] = Object.entries(args)[0];
            if (typeof soleVal === 'string' && /,\s*"/.test(soleVal)) {
                try {
                    const reconstructed = JSON.parse(`{"${soleKey}": ${/^\d/.test(soleVal.trim()) ? soleVal.trim().replace(/^(\d+),/, '$1,') : `"${soleVal}"`}}`);
                    if (Object.keys(reconstructed).length > 1) { args = reconstructed; }
                } catch {
                    try {
                        const attempt = JSON.parse(`{${JSON.stringify(soleKey)}: ${soleVal.replace(/\\"/g, '"').replace(/}$/, '')}}`);
                        if (attempt && typeof attempt === 'object') { args = attempt; }
                    } catch { /* leave args as-is */ }
                }
            }
        }
        // Recover numeric/path args concatenated into a single string
        for (const key of ['offset', 'limit', 'path']) {
            if (typeof args[key] === 'string') {
                const val = (args[key] as string).trim();
                if (/,\s*"/.test(val)) {
                    try {
                        const recovered = JSON.parse(`{${JSON.stringify(key)}: ${val.endsWith('}') ? val : val + '}'}`.replace(/,\s*"(\w+)":\s*/g, ', "$1": '));
                        if (recovered && typeof recovered === 'object') { args = { ...args, ...recovered }; }
                    } catch { /* leave as-is */ }
                }
                if ((key === 'offset' || key === 'limit') && /^\d+$/.test(val)) {
                    args = { ...args, [key]: parseInt(val, 10) };
                }
            }
        }

        // Double-JSON unwrap for command arg
        if (typeof args.command === 'string' && (args.command as string).trimStart().startsWith('{')) {
            const rawCmd = args.command as string;
            let unwrapped = '';
            try {
                const inner = JSON.parse(rawCmd);
                unwrapped = String(inner.command ?? inner.cmd ?? '');
            } catch {
                try {
                    const stripped = rawCmd.replace(/\}+$/, '}');
                    const inner = JSON.parse(stripped);
                    unwrapped = String(inner.command ?? inner.cmd ?? '');
                } catch {
                    const m = rawCmd.match(/"(?:command|cmd)"\s*:\s*"((?:[^"\\]|\\.)*)"/);
                    if (m) { unwrapped = m[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\'); }
                }
            }
            if (unwrapped) {
                logWarn(`[addCall] Double-JSON unwrap: extracted command from stringified args`);
                args = { ...args, command: unwrapped };
            }
        }
        if (args.command !== null && typeof args.command === 'object') {
            const inner = args.command as Record<string, unknown>;
            const unwrapped = String(inner.command ?? inner.cmd ?? '');
            if (unwrapped) {
                logWarn(`[addCall] Object-command unwrap: extracted command from nested object arg`);
                args = { ...args, command: unwrapped };
            }
        }

        // Collapsed write_file/edit_file repair
        if (typeof args.path === 'string' && /,\s*\\?"(?:content|old_string|new_string|offset|limit)"/.test(args.path as string)) {
            try {
                const fragment = (args.path as string).trim();
                const jsonStr = fragment.startsWith('{') ? fragment : `{${JSON.stringify('path')}: ${fragment.startsWith('"') ? fragment : `"${fragment}"`}}`;
                const repaired = JSON.parse(jsonStr.endsWith('}') ? jsonStr : jsonStr + '}');
                if (repaired && typeof repaired === 'object' && ('path' in repaired || 'content' in repaired || 'old_string' in repaired)) {
                    logWarn(`[addCall] Repaired collapsed write/edit args from path fragment`);
                    args = { ...args, ...repaired };
                }
            } catch {
                try {
                    let fragment = (args.path as string).trim();
                    if (fragment.startsWith('"')) { fragment = fragment.slice(1); }
                    const jsonStr = `{"path": ${fragment.startsWith('"') ? fragment : `"${fragment}`}`;
                    const repaired = JSON.parse(jsonStr.endsWith('}') ? jsonStr : jsonStr + '"}');
                    if (repaired && typeof repaired === 'object' && 'path' in repaired) {
                        logWarn(`[addCall] Repaired collapsed write/edit args (strip-quote method)`);
                        args = { ...args, ...repaired };
                    }
                } catch { /* leave as-is */ }
            }
        }

        // Sanitize path arg
        if (typeof args.path === 'string') {
            let p = args.path.trim();
            if (p.startsWith('\\"') && p.endsWith('\\"')) { p = p.slice(2, -2).trim(); }
            if ((p.startsWith('"') && p.endsWith('"')) || (p.startsWith("'") && p.endsWith("'"))) { p = p.slice(1, -1).trim(); }
            if (p.includes(' ') && !p.startsWith('/') && !p.match(/^[A-Za-z]:\\/)) {
                logWarn(`[parseTextToolCalls] Discarding narration path: "${p.slice(0, 60)}"`);
                p = '';
            }
            if (p) { args = { ...args, path: p }; }
            else { const { path: _p, ...rest2 } = args; args = rest2; }
        }

        const callId = `${parsed.name}_${JSON.stringify(args)}`;
        if (!seenIds.has(callId)) {
            seenIds.add(callId);
            logInfo(`[parseTextToolCalls] Found ${source} tool call: ${parsed.name}`);
            calls.push({
                function: {
                    name: parsed.name,
                    arguments: args,
                },
            });
        }
    };

    // Handle <tooltoolname>...</tooltoolname><toolarguments>{...}</toolarguments> format.
    {
        const TOOL_NAME_RE = /<tooltoolname>([\s\S]*?)<\/tooltoolname>\s*<toolarguments>([\s\S]*?)<\/toolarguments>/gi;
        const normalizeToolName = (raw: string): string => {
            const lower = raw.toLowerCase().replace(/[-_\s]/g, '');
            for (const t of knownToolNames) {
                if (t.replace(/_/g, '') === lower) return t;
            }
            return raw;
        };
        let m: RegExpExecArray | null;
        while ((m = TOOL_NAME_RE.exec(text)) !== null) {
            const rawName = m[1].trim();
            const toolName = normalizeToolName(rawName);
            const argsStr = m[2].trim();
            try {
                const args = JSON.parse(argsStr);
                addCall({ name: toolName, arguments: args }, '<tooltoolname>');
            } catch { /* malformed — skip */ }
        }
    }

    // Handle <tooljson>...</tool_json> format (Qwen3 drift variant).
    {
        const OPEN  = '<tooljson>';
        const CLOSE = '</tool_json>';
        let p = 0;
        while (p < text.length) {
            const start = text.indexOf(OPEN, p);
            if (start === -1) break;
            const jsonStart = start + OPEN.length;
            const closeIdx = text.indexOf(CLOSE, jsonStart);
            const jsonStr = (closeIdx === -1 ? text.slice(jsonStart) : text.slice(jsonStart, closeIdx)).trim();
            try {
                const parsed = JSON.parse(jsonStr);
                if (parsed && typeof parsed.name === 'string') {
                    addCall(parsed, '<tooljson>');
                }
            } catch { /* malformed — skip */ }
            p = closeIdx === -1 ? text.length : closeIdx + CLOSE.length;
        }
    }

    // Try <tool>...</tool> format (also handle malformed <tool{...})
    let pos = 0;
    while (pos < text.length) {
        const toolStartA = text.indexOf('<tool>', pos);
        const toolStartB = text.indexOf('<tool{', pos);
        const toolStart = toolStartA === -1 ? toolStartB
                        : toolStartB === -1 ? toolStartA
                        : Math.min(toolStartA, toolStartB);
        if (toolStart === -1) break;

        const isMalformed = text[toolStart + 5] === '{';
        const jsonStart = toolStart + (isMalformed ? 5 : 6);
        let jsonEnd = jsonStart;
        let braceCount = 0;
        let inString = false;
        let escapeNext = false;
        let foundJson = false;

        for (let i = jsonStart; i < text.length; i++) {
            const char = text[i];
            if (escapeNext) { escapeNext = false; continue; }
            if (char === '\\') { escapeNext = true; continue; }
            if (char === '"') { inString = !inString; continue; }
            if (!inString) {
                if (char === '{') { braceCount++; foundJson = true; }
                else if (char === '}') {
                    braceCount--;
                    if (braceCount === 0 && foundJson) { jsonEnd = i + 1; break; }
                }
            }
        }

        if (foundJson && braceCount === 0) {
            const jsonStr = text.slice(jsonStart, jsonEnd).trim();
            try {
                const parsed = JSON.parse(jsonStr);
                addCall(parsed, 'XML');
            } catch {
                let parsed: { name?: string; arguments?: Record<string, unknown> } | null = null;
                try {
                    const escaped = jsonStr.replace(/\\(?!["\\/bfnrtu])/g, '\\\\');
                    parsed = JSON.parse(escaped);
                    addCall(parsed!, 'XML (backslash-escaped)');
                } catch {
                    try {
                        const fixedStr = fixRawNewlinesInJson(jsonStr);
                        parsed = JSON.parse(fixedStr);
                        addCall(parsed!, 'XML (newline-escaped)');
                    } catch {
                        if (jsonStr.includes('"edit_file"') || jsonStr.includes('"edit_file_at_line"')) {
                            const directExtract = extractEditFileArgs(jsonStr);
                            if (directExtract) {
                                addCall(directExtract, 'XML (direct-extract)');
                            } else {
                                logWarn(`[parseTextToolCalls] Failed to extract edit_file args: ${jsonStr.slice(0, 100)}`);
                            }
                        } else {
                            const toolEnd = text.indexOf('</tool>', jsonStart);
                            const fullRaw = toolEnd !== -1 ? text.slice(jsonStart, toolEnd) : jsonStr;
                            const repaired = repairToolJson(fullRaw.includes('"write_file"') ? fullRaw : jsonStr);
                            if (repaired) {
                                try {
                                    const reparsed = JSON.parse(repaired);
                                    addCall(reparsed, 'XML (repaired)');
                                } catch {
                                    logWarn(`[parseTextToolCalls] Failed to parse XML JSON (even after repair): ${jsonStr.slice(0, 100)}`);
                                }
                            } else {
                                logWarn(`[parseTextToolCalls] Failed to parse XML JSON: ${jsonStr.slice(0, 100)}`);
                            }
                        }
                    }
                }
            }
            pos = jsonEnd;
        } else {
            const altEnds = ['</tool>', '</tool_call>', '</function>', '</parameter>'].map(t => text.indexOf(t, jsonStart)).filter(i => i !== -1);
            if (altEnds.length > 0) {
                const altEnd = Math.min(...altEnds);
                const raw = text.slice(jsonStart, altEnd).trim();
                const repaired = repairToolJson(raw);
                if (repaired) {
                    try {
                        const reparsed = JSON.parse(repaired);
                        addCall(reparsed, 'XML (tool_call-boundary repair)');
                        pos = altEnd;
                    } catch {
                        pos = toolStart + 6;
                    }
                } else {
                    pos = toolStart + 6;
                }
            } else {
                pos = toolStart + 6;
            }
        }
    }

    // Try JSON inside markdown code blocks
    if (calls.length === 0) {
        CODE_BLOCK_JSON_RE.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = CODE_BLOCK_JSON_RE.exec(text)) !== null) {
            try {
                const parsed = JSON.parse(match[1]);
                addCall(parsed, 'markdown code block');
            } catch { /* not valid JSON */ }
        }
    }

    // Try raw JSON format
    if (calls.length === 0) {
        const lines = text.split('\n');
        for (const line of lines) {
            const trimmed = line.trim();
            if (trimmed.startsWith('{') && trimmed.includes('"name"')) {
                try {
                    const parsed = JSON.parse(trimmed);
                    addCall(parsed, 'raw JSON (single line)');
                } catch { /* not valid JSON */ }
            }
        }
        if (calls.length === 0) {
            const jsonMatch = text.match(/\{[\s\S]*"name"\s*:\s*"[^"]+"[\s\S]*?\}/g);
            if (jsonMatch) {
                for (const match of jsonMatch) {
                    try {
                        const parsed = JSON.parse(match);
                        addCall(parsed, 'raw JSON (multi-line)');
                    } catch { /* not valid JSON */ }
                }
            }
        }
        if (calls.length === 0) {
            logWarn(`[parseTextToolCalls] No tool calls found in text. First 200 chars: ${text.slice(0, 200)}`);
        }
    }

    // Handle <function=toolname> <parameter=key> value </parameter> ... </function> format
    if (calls.length === 0) {
        const FUNC_RE = /<function=(\w+)>([\s\S]*?)<\/function>/gi;
        const PARAM_RE = /<parameter=(\w+)>([\s\S]*?)<\/parameter>/gi;
        let fm: RegExpExecArray | null;
        while ((fm = FUNC_RE.exec(text)) !== null) {
            const toolName = fm[1];
            const body = fm[2];
            const args: Record<string, unknown> = {};
            let pm: RegExpExecArray | null;
            PARAM_RE.lastIndex = 0;
            while ((pm = PARAM_RE.exec(body)) !== null) {
                const key = pm[1];
                const val = pm[2].trim();
                try { args[key] = JSON.parse(val); } catch { args[key] = val; }
            }
            addCall({ name: toolName, arguments: args }, '<function=> format');
        }
        if (calls.length > 0) {
            logInfo(`[parseTextToolCalls] Recovered ${calls.length} tool call(s) from <function=> format`);
        }
    }

    // Last resort: bare "tool_name {json_args}" lines
    if (calls.length === 0 && knownToolNames.size > 0) {
        const lines = text.split('\n');
        for (const line of lines) {
            const trimmed = line.trim();
            const bareMatch = trimmed.match(/^(\w+)\s*\(?\s*(\{.+\})\s*\)?$/);
            if (bareMatch) {
                const [, toolName, jsonStr] = bareMatch;
                if (knownToolNames.has(toolName)) {
                    try {
                        const args = JSON.parse(jsonStr);
                        addCall({ name: toolName, arguments: args }, 'bare tool name');
                    } catch { /* not valid JSON */ }
                }
            }
        }
        if (calls.length > 0) {
            logInfo(`[parseTextToolCalls] Recovered ${calls.length} tool call(s) from bare tool_name format`);
        }
    }

    // Last-last resort: "tool_name\n```[lang]\ncommand\n```" pattern
    if (calls.length === 0 && knownToolNames.size > 0) {
        const fencedCommandRegex = /\b(\w+)\b[^\n]*\n```[a-z]*\n([\s\S]*?)```/gi;
        let fm: RegExpExecArray | null;
        while ((fm = fencedCommandRegex.exec(text)) !== null) {
            const toolName = fm[1].trim();
            const commandContent = fm[2].trim();
            if (!knownToolNames.has(toolName) || !commandContent) { continue; }
            let args: Record<string, unknown>;
            if (toolName === 'shell_read' || toolName === 'run_command') {
                args = { command: commandContent };
            } else if (toolName === 'edit_file') {
                continue;
            } else {
                try { args = JSON.parse(commandContent); }
                catch { args = { input: commandContent }; }
            }
            addCall({ name: toolName, arguments: args }, 'fenced-block tool call');
        }
        if (calls.length > 0) {
            logInfo(`[parseTextToolCalls] Recovered ${calls.length} tool call(s) from fenced-block tool_name format`);
        }
    }

    return calls;
}

// ── stripModelSelfTalk ────────────────────────────────────────────────────────

/**
 * Strip model self-talk that leaks into visible output.
 * Some models (Gemma4, Llama3, etc.) emit a reasoning preamble before the real
 * answer, then repeat the answer under a "Final Answer:" label.
 */
export function stripModelSelfTalk(text: string): string {
    if (!text) { return text; }

    const finalAnswerRe = /(?:^|\n)\s*(?:\*{0,2}#{0,3}\s*)?final\s+answer[:\s*]*/gi;
    let lastMatch: RegExpExecArray | null = null;
    let m: RegExpExecArray | null;
    while ((m = finalAnswerRe.exec(text)) !== null) { lastMatch = m; }
    if (lastMatch) {
        const afterMarker = text.slice(lastMatch.index + lastMatch[0].length).trim();
        if (afterMarker.length > 0) { return afterMarker; }
    }

    const selfTalkPrefixes = [
        /^the user (?:is asking|asked|wants|needs)\b/i,
        /^(?:from|based on) the (?:previous|earlier|above|context)\b/i,
        /^i (?:have|already have|now have|can see|know|found)\b/i,
        /^i (?:don['']t|do not) need to (?:call|use|run|check)\b/i,
        /^(?:looking at|checking|reviewing) the (?:previous|earlier|above)\b/i,
        /^(?:since|as) (?:the|i|we) (?:previous|already|can see)\b/i,
        /^note[:\s]/i,
    ];

    const paragraphs = text.split(/\n\n+/);
    let startIdx = 0;
    for (let i = 0; i < paragraphs.length; i++) {
        const para = paragraphs[i].trim();
        const isSelfTalk = selfTalkPrefixes.some(re => re.test(para));
        if (isSelfTalk) { startIdx = i + 1; }
        else { break; }
    }

    if (startIdx > 0) {
        return paragraphs.slice(startIdx).join('\n\n').trim();
    }

    return text;
}

// ── stripToolBlocks ───────────────────────────────────────────────────────────

/**
 * Remove <tool>…</tool> blocks, raw JSON tool calls, and markdown code blocks
 * containing tool calls from content.
 *
 * @param text           Raw content string
 * @param knownToolNames Optional set of valid tool names for bare-name line filtering
 */
export function stripToolBlocks(text: string, knownToolNames: Set<string> = new Set()): string {
    let result = text;

    result = result.replace(/<tooltoolname>[\s\S]*?<\/tooltoolname>\s*<toolarguments>[\s\S]*?<\/toolarguments>/gi, '');
    result = result.replace(/<tooltoolname>[\s\S]*/gi, '');
    result = result.replace(/<\/?tool_key>/gi, '');
    result = result.replace(/<\/?arg_key>/gi, '');
    result = result.replace(/<\/?tool_call>/gi, '');
    result = result.replace(/<tooljson>[\s\S]*?<\/tool_json>/gi, '');
    result = result.replace(/<tooljson>[\s\S]*/gi, '');
    result = result.replace(/```(?:json)?\s*\n?\s*\{[\s\S]*"name"[\s\S]*?\}\s*\n?```/gi, '');

    // Remove XML format using bracket counting
    let pos = 0;
    while (pos < result.length) {
        const toolStart = result.indexOf('<tool>', pos);
        if (toolStart === -1) break;
        const jsonStart = toolStart + 6;
        let jsonEnd = jsonStart;
        let braceCount = 0;
        let inString = false;
        let escapeNext = false;
        let foundJson = false;
        for (let i = jsonStart; i < result.length; i++) {
            const char = result[i];
            if (escapeNext) { escapeNext = false; continue; }
            if (char === '\\') { escapeNext = true; continue; }
            if (char === '"') { inString = !inString; continue; }
            if (!inString) {
                if (char === '{') { braceCount++; foundJson = true; }
                else if (char === '}') {
                    braceCount--;
                    if (braceCount === 0 && foundJson) { jsonEnd = i + 1; break; }
                }
            }
        }
        if (foundJson && braceCount === 0) {
            let endPos = jsonEnd;
            const closeTag = result.indexOf('</tool>', jsonEnd);
            if (closeTag !== -1 && closeTag <= jsonEnd + 20) { endPos = closeTag + 7; }
            result = result.slice(0, toolStart) + result.slice(endPos);
            pos = toolStart;
        } else {
            pos = toolStart + 6;
        }
    }

    // Remove raw JSON format and bare tool_name {json} format - line by line
    const lines = result.split('\n');
    const filtered = lines.filter(line => {
        const trimmed = line.trim();
        if (trimmed.startsWith('{') && trimmed.includes('"name"')) {
            try {
                const parsed = JSON.parse(trimmed);
                if (parsed.name && typeof parsed.name === 'string') {
                    const hasArguments = 'arguments' in parsed;
                    const hasOtherFields = Object.keys(parsed).filter(k => k !== 'name').length > 0;
                    if (hasArguments || hasOtherFields) { return false; }
                }
            } catch { /* not valid JSON, keep the line */ }
        }
        if (knownToolNames.size > 0) {
            const bareMatch = trimmed.match(/^(\w+)\s*\(?\s*(\{.+\})\s*\)?$/);
            if (bareMatch && knownToolNames.has(bareMatch[1])) {
                try { JSON.parse(bareMatch[2]); return false; }
                catch { /* not valid JSON, keep */ }
            }
        }
        return true;
    });

    let out = filtered.join('\n').replace(/\n{2,}/g, '\n').trim();
    out = out.replace(/```\w*\s*\n[\s})\]]*\n```/g, '').trim();
    return out;
}

// ── cleanNativeDisplayContent ─────────────────────────────────────────────────

/**
 * Strip leaked XML/think/scratchpad artifacts from native-mode model content.
 * Used when the model uses the native tool_calls API but leaks format tags into text.
 */
export function cleanNativeDisplayContent(content: string): string {
    return content
        .replace(/<think>[\s\S]*?<\/think>/g, '')
        .replace(/<think>[\s\S]*/g, '')
        .replace(/<scratch_pad>[\s\S]*?<\/scratch_pad>/g, '')
        .replace(/<scratch_pad>[\s\S]*/g, '')
        .replace(/<tool_call>[\s\S]*?<\/tool_call>/g, '')
        .replace(/<\/?tool_call>/g, '')
        .replace(/<function_calls>[\s\S]*?<\/function_calls>/g, '')
        .replace(/<\/?function_calls>/g, '')
        .replace(/<invoke(?:\s[^>]*)?>[\s\S]*?<\/invoke>/g, '')
        .replace(/<invoke(?:\s[^>]*)?>/g, '').replace(/<\/invoke>/g, '')
        .replace(/<parameter[^>]*>[\s\S]*?<\/parameter>/g, '')
        .replace(/<\/parameter>/g, '')
        .replace(/<\/?function>/g, '')
        .replace(/<\/?tool_key>/g, '')
        .replace(/<\/?arg_key>/g, '')
        .replace(/^\s*\n/gm, '\n')
        .trim();
}

// ── cleanHistoryContent ───────────────────────────────────────────────────────

/**
 * Strip think/scratchpad blocks from content before storing in history.
 * Qwen3 embeds chain-of-thought in content — these cause rapid context bloat.
 */
export function cleanHistoryContent(displayContent: string, rawContent: string): string {
    return (displayContent || rawContent)
        .replace(/<think>[\s\S]*?<\/think>/gi, '')
        .replace(/<think>[\s\S]*/gi, '')
        .replace(/<scratch_pad>[\s\S]*?<\/scratch_pad>/gi, '')
        .replace(/<scratch_pad>[\s\S]*/gi, '')
        .trim();
}

// ── classifyTurnOutcome ───────────────────────────────────────────────────────

export interface TurnOutcome {
    thinkingLen: number;
    turnHasToolCall: boolean;
    turnHasText: boolean;
    turnHasThinkOnly: boolean;
    turnIsEmpty: boolean;
}

/**
 * Classify a turn into one of four outcome categories:
 *   TOOL_CALL     — model called a tool
 *   TEXT_RESPONSE — model emitted substantial text (≥ 20 chars)
 *   THINK_ONLY    — model thought but emitted nothing
 *   EMPTY         — no thinking, no content, no tools
 */
export function classifyTurnOutcome(
    toolCalls: unknown[],
    displayContent: string,
    thinking: string | undefined,
): TurnOutcome {
    const thinkingLen = (thinking ?? '').length;
    const turnHasToolCall  = toolCalls.length > 0;
    const turnHasText      = displayContent.trim().length >= 20;
    const turnHasThinkOnly = !turnHasToolCall && !displayContent.trim() && thinkingLen > 0;
    const turnIsEmpty      = !turnHasToolCall && !displayContent.trim() && thinkingLen === 0;
    return { thinkingLen, turnHasToolCall, turnHasText, turnHasThinkOnly, turnIsEmpty };
}
