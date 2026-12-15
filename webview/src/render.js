// ── Markdown renderer ─────────────────────────────────────────────────────────

/** @param {string} s */
function escHtml(s) {
    return s
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

/** @param {string} text */
function renderMarkdown(text) {
    // 0. Collapse double-newlines between short lines (list items, file names, etc.)
    //    Keeps \n\n between prose paragraphs (lines > 80 chars) intact.
    const parts = text.split('\n\n');
    if (parts.length > 1) {
        let collapsed = parts[0];
        for (let i = 1; i < parts.length; i++) {
            const prev = (i === 1 ? parts[0] : parts[i - 1]);
            const prevLastLine = prev.split('\n').pop() || '';
            const nextFirstLine = parts[i].split('\n')[0] || '';
            // If both surrounding lines are short, collapse to single newline
            if (prevLastLine.length < 80 && nextFirstLine.length < 80
                && prevLastLine.trim() && nextFirstLine.trim()) {
                collapsed += '\n' + parts[i];
            } else {
                collapsed += '\n\n' + parts[i];
            }
        }
        text = collapsed;
    }

    // 1. Extract fenced code blocks → placeholders
    /** @type {{lang:string, code:string}[]} */
    const codeBlocks = [];
    text = text.replace(/```(\w*)\n?([\s\S]*?)```/g, (_, lang, code) => {
        const id = `\x01CB${codeBlocks.length}\x01`;
        codeBlocks.push({ lang: lang || '', code: code.replace(/\n$/, '') });
        return id;
    });

    // 2. Extract inline code → placeholders
    /** @type {string[]} */
    const inlines = [];
    text = text.replace(/`([^`\n]+)`/g, (_, code) => {
        const id = `\x01IC${inlines.length}\x01`;
        inlines.push(code);
        return id;
    });

    // 3. Extract <think> and <scratch_pad> blocks → placeholders
    // <think> is used by Qwen3/DeepSeek/Hermes4; <scratch_pad> is Hermes 3 GOAP reasoning.
    // Both are routed into the collapsible "Thought process" details block.
    /** @type {string[]} */
    const thinks = [];
    text = text.replace(/<think>([\s\S]*?)<\/think>/gi, (_, content) => {
        const id = `\x01TH${thinks.length}\x01`;
        thinks.push(content.trim());
        return id;
    });
    text = text.replace(/<scratch_pad>([\s\S]*?)<\/scratch_pad>/gi, (_, content) => {
        const id = `\x01TH${thinks.length}\x01`;
        thinks.push(content.trim());
        return id;
    });

    // 4. Escape remaining HTML
    text = escHtml(text);

    // 4b. Collapse blank lines between consecutive list items
    text = text.replace(/^(\s*[-*\d].*)\n\n(?=\s*[-*\d])/gm, '$1\n');

    // 5. Block-level markdown
    text = text.replace(/^#{4} (.+)$/gm, '<h4>$1</h4>');
    text = text.replace(/^#{3} (.+)$/gm, '<h3>$1</h3>');
    text = text.replace(/^#{2} (.+)$/gm, '<h3>$1</h3>');
    text = text.replace(/^# (.+)$/gm,    '<h2>$1</h2>');
    text = text.replace(/^&gt; (.+)$/gm, '<blockquote>$1</blockquote>');
    text = text.replace(/^---+$/gm,      '<hr>');
    text = text.replace(/^\s*[-*] (.+)$/gm, '<li>$1</li>');
    text = text.replace(/(<li>.*<\/li>\n?)+/g, (m) => `<ul>${m}</ul>`);
    text = text.replace(/^\s*\d+\. (.+)$/gm, '<li>$1</li>');

    // 6. Inline markdown
    text = text.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    text = text.replace(/__([^_\n]+)__/g,      '<strong>$1</strong>');
    text = text.replace(/\*([^*\n]+)\*/g,      '<em>$1</em>');
    text = text.replace(/_([^_\n]+)_/g,        '<em>$1</em>');
    text = text.replace(/~~([^~\n]+)~~/g,      '<s>$1</s>');

    // 7. Paragraphs (skip lines that are already block elements)
    text = text.split('\n\n').map((p) => {
        p = p.trim();
        if (!p) { return ''; }
        if (/^<(h[2-4]|ul|ol|li|blockquote|hr|details|div)/.test(p)) { return p; }
        return `<p>${p.replace(/\n/g, '<br>')}</p>`;
    }).join('');

    // 8. Restore code blocks with optional syntax highlighting
    codeBlocks.forEach(({ lang, code }, i) => {
        let highlighted = escHtml(code);

        // Use highlight.js if available and the language is known
        if (typeof window.hljs !== 'undefined' && lang) {
            try {
                const validLang = window.hljs.getLanguage(lang);
                if (validLang) {
                    highlighted = window.hljs.highlight(code, { language: lang, ignoreIllegals: true }).value;
                } else {
                    // Try auto-detection as fallback for unknown language tags
                    const auto = window.hljs.highlightAuto(code, ['javascript','typescript','python','rust','go','java','bash','json']);
                    if (auto.relevance > 5) { highlighted = auto.value; }
                }
            } catch { highlighted = escHtml(code); }
        }

        const header = `<div class="code-header">` +
            `<span class="code-lang-label">${escHtml(lang || 'code')}</span>` +
            `<div style="display:flex;gap:6px;">` +
            `<button class="apply-btn" data-apply-idx="${i}">Apply</button>` +
            `<button class="copy-btn" data-copy-idx="${i}">Copy</button>` +
            `</div>` +
            `</div>`;
        text = text.replace(
            `\x01CB${i}\x01`,
            `<div class="code-block" data-block-idx="${i}">${header}<pre class="hljs">${highlighted}</pre></div>`
        );
    });

    // 9. Restore inline codes — and linkify file paths inside them
    inlines.forEach((code, i) => {
        const isFilePath = /^[./\\]/.test(code) || /\.[a-z]{1,6}$/i.test(code) && /[/\\]/.test(code);
        const inner = isFilePath
            ? `<a class="file-link" data-file="${escHtml(code)}" href="#" title="Open in VS Code">${escHtml(code)}</a>`
            : escHtml(code);
        text = text.replace(
            `\x01IC${i}\x01`,
            `<code class="inline">${inner}</code>`
        );
    });

    // 9b. Linkify bare file paths in prose (e.g. "docs/foo.md", "src/agent.ts")
    // Must come after inline-code restore so we don't double-wrap.
    // Guard: extract existing <a class="file-link"> tags first so we don't re-wrap paths already linked.
    /** @type {string[]} */
    const existingLinks = [];
    text = text.replace(/<a class="file-link"[^>]*>[\s\S]*?<\/a>/g, (m) => {
        const id = `\x01FL${existingLinks.length}\x01`;
        existingLinks.push(m);
        return id;
    });
    // Absolute Windows paths: c:\Users\...\file.ext (spaces allowed in folder names)
    text = text.replace(
        /(?<![">])([a-zA-Z]:\\(?:[^\\<>\n"]+\\)*[^\\<>\n"]+\.[a-zA-Z]{1,6})/g,
        (match) => `<a class="file-link" data-file="${escHtml(match)}" href="#" title="Open in VS Code">${escHtml(match)}</a>`
    );
    // Relative paths without spaces (e.g. "docs/foo.md", "src/agent.ts")
    text = text.replace(
        /(?<![">\/\\])(\b(?:[a-zA-Z0-9_\-]+\/)+[a-zA-Z0-9_\-]+\.[a-zA-Z]{1,6}\b)/g,
        (match) => `<a class="file-link" data-file="${escHtml(match)}" href="#" title="Open in VS Code">${escHtml(match)}</a>`
    );
    existingLinks.forEach((link, i) => {
        text = text.replace(`\x01FL${i}\x01`, link);
    });

    // 10. Restore think blocks
    thinks.forEach((content, i) => {
        const inner = escHtml(content).replace(/\n/g, '<br>');
        text = text.replace(
            `\x01TH${i}\x01`,
            `<details class="think-block"><summary>Reasoning (click to expand)</summary><div class="think-content">${inner}</div></details>`
        );
    });

    return text || '&nbsp;';
}

// ── Copy code — event delegation (CSP-safe, no onclick attributes) ────────────

messagesEl.addEventListener('click', (e) => {
    const btn = /** @type {HTMLElement} */ (e.target);

    // Copy button
    if (btn.classList.contains('copy-btn')) {
        const block = btn.closest('.code-block');
        if (!block) { return; }
        const pre = block.querySelector('pre');
        if (!pre) { return; }
        navigator.clipboard?.writeText(pre.textContent ?? '').then(() => {
            btn.textContent = 'Copied!';
            setTimeout(() => (btn.textContent = 'Copy'), 1500);
        }).catch(() => {
            btn.textContent = 'Copy';
        });
        return;
    }

    // Open file link
    if (btn.classList.contains('file-link') || btn.closest('a.file-link')) {
        const link = /** @type {HTMLElement} */ (btn.classList.contains('file-link') ? btn : btn.closest('a.file-link'));
        e.preventDefault();
        const filePath = link?.dataset?.file ?? '';
        if (filePath) { vscode.postMessage({ command: 'openFile', path: filePath }); }
        return;
    }

    // Apply button
    if (btn.classList.contains('apply-btn')) {
        const block = btn.closest('.code-block');
        if (!block) { return; }
        const pre = block.querySelector('pre');
        if (!pre) { return; }
        const lang = block.querySelector('.code-lang-label')?.textContent ?? '';
        vscode.postMessage({ command: 'applyCodeBlock', code: pre.textContent ?? '', lang });
        btn.textContent = 'Applying…';
        btn.disabled = true;
        setTimeout(() => { btn.textContent = 'Apply'; btn.disabled = false; }, 2000);
        return;
    }
});

// ── Scroll helpers ────────────────────────────────────────────────────────────

/** Whether the agent loop is actively running (broader than streaming — covers tool execution gaps) */
let agentActive = false;

// True while scrollBottom() is executing — prevents the scroll event from
// re-locking userScrolledUp when the programmatic scroll fires the listener.
let _programmingScroll = false;

function scrollBottom(force = false) {
    if (force || (!userScrolledUp && (streaming || agentActive))) {
        _programmingScroll = true;
        messagesEl.scrollTop = messagesEl.scrollHeight;
        // Clear flag after the scroll event has fired (next microtask is too early;
        // rAF ensures the browser has processed the scroll event handler).
        requestAnimationFrame(() => { _programmingScroll = false; });
    }
}

messagesEl.addEventListener('scroll', () => {
    // Ignore scroll events that we triggered ourselves — they must not re-lock
    // userScrolledUp after the user has already scrolled back to the bottom.
    if (_programmingScroll) { return; }
    const distFromBottom = messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight;
    userScrolledUp = distFromBottom > 60;
    scrollBtn.classList.toggle('visible', userScrolledUp && (streaming || agentActive));
});

scrollBtn.addEventListener('click', () => {
    userScrolledUp = false;
    scrollBtn.classList.remove('visible');
    scrollBottom(true);
});

// ── Tool icons ────────────────────────────────────────────────────────────────

const TOOL_ICONS = {
    workspace_summary: '🗂️',
    read_file:         '📄',
    list_files:        '📁',
    find_files:        '🔎',
    search_files:      '🔍',
    create_file:       '🆕',
    edit_file:         '✏️',
    write_file:        '💾',
    append_to_file:    '📝',
    rename_file:       '🔄',
    delete_file:       '🗑️',
    shell_read:        '🐚',
    run_command:       '⚡',
    memory_search:     '🧠',
    memory_list:       '🧠',
    memory_write:      '💾',
    memory_tier_write: '💾',
    memory_delete:     '🗑️',
    get_diagnostics:   '💡',
    read_terminal:     '🖥️',
    web_search:        '🌐',
    web_fetch:         '🌍',
};

// ── Time helper ───────────────────────────────────────────────────────────────

function getTimeStr() {
    return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** Format a timestamp as relative time ("just now", "2m ago", "1h ago", "yesterday"). */
function relativeTimeStr(ts) {
    if (!ts) return '';
    const diff = Date.now() - ts;
    if (diff < 60_000) return 'just now';
    if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m ago`;
    if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h ago`;
    if (diff < 172_800_000) return 'yesterday';
    return `${Math.floor(diff / 86_400_000)}d ago`;
}

// Update relative timestamps every 60s
setInterval(() => {
    document.querySelectorAll('time.msg-time[data-ts]').forEach(el => {
        el.textContent = relativeTimeStr(Number(el.dataset.ts));
    });
}, 60_000);

// ── Chat helpers ──────────────────────────────────────────────────────────────

function hideWelcome() {
    if (welcomeEl && welcomeEl.parentNode === messagesEl) {
        messagesEl.removeChild(welcomeEl);
    }
}

// ── Pin helpers ──────────────────────────────────────────────────────────────
function assignMsgId(el) {
    const id = 'msg-' + (++msgIdCounter);
    el.dataset.msgId = id;
    return id;
}

function createPinBtn(msgEl) {
    const btn = document.createElement('button');
    btn.className = 'pin-btn';
    btn.title = 'Pin message';
    btn.textContent = '\u{1F4CC}';
    btn.addEventListener('click', () => togglePin(msgEl));
    return btn;
}

function togglePin(msgEl) {
    const id = msgEl.dataset.msgId;
    if (!id) return;
    if (pinnedIds.has(id)) {
        pinnedIds.delete(id);
        msgEl.querySelector('.pin-btn')?.classList.remove('pinned');
    } else {
        pinnedIds.add(id);
        msgEl.querySelector('.pin-btn')?.classList.add('pinned');
    }
    renderPinnedSection();
    vscode.postMessage({ command: 'updatePins', pins: [...pinnedIds] });
}

function renderPinnedSection() {
    pinnedList.innerHTML = '';
    const msgs = messagesEl.querySelectorAll('.message[data-msg-id]');
    let count = 0;
    msgs.forEach(m => {
        if (!pinnedIds.has(m.dataset.msgId)) return;
        count++;
        const clone = m.cloneNode(true);
        clone.querySelectorAll('.pin-btn').forEach(b => b.remove());
        clone.querySelectorAll('.retry-btn').forEach(b => b.remove());
        const unpin = document.createElement('button');
        unpin.className = 'pin-btn pinned';
        unpin.textContent = '\u{1F4CC}';
        unpin.title = 'Unpin';
        const origId = m.dataset.msgId;
        unpin.addEventListener('click', () => {
            pinnedIds.delete(origId);
            m.querySelector('.pin-btn')?.classList.remove('pinned');
            renderPinnedSection();
            vscode.postMessage({ command: 'updatePins', pins: [...pinnedIds] });
        });
        clone.querySelector('.msg-header')?.appendChild(unpin);
        pinnedList.appendChild(clone);
    });
    pinnedSection.classList.toggle('has-pins', count > 0);
}

// addUserMessage is defined later in the History section with optional timestamp support

function startAssistantMessage() {
    hideWelcome();
    const div = document.createElement('div');
    div.className = 'message assistant';
    const now = Date.now();
    div.innerHTML =
        `<div class="msg-header">` +
            `<span class="msg-role">Agent <span class="dots"><span></span><span></span><span></span></span></span>` +
            `<time class="msg-time" data-ts="${now}" title="${new Date(now).toLocaleString()}">${relativeTimeStr(now)}</time>` +
        `</div>` +
        `<div class="msg-content"></div>`;
    messagesEl.insertBefore(div, scrollBtn);
    assignMsgId(div);
    div.querySelector('.msg-header').appendChild(createPinBtn(div));
    currentMsgEl = div;
    currentRaw = '';
    inThinkingBlock = false;
    thinkingBuf = '';
    scrollBottom();
    return div;
}

/** @param {string} token */
function appendToken(token) {
    if (!currentMsgEl) { return; }

    // Handle thinking headline sentinel — arrives after THINK_END with the summary text
    if (token.includes('\x01THINK_HEADLINE\x01')) {
        const idx = token.indexOf('\x01THINK_HEADLINE\x01');
        const headline = token.slice(idx + '\x01THINK_HEADLINE\x01'.length).trim();
        const details = currentMsgEl?.querySelector('.thinking-block');
        if (details && headline) {
            const summary = details.querySelector('summary');
            if (summary) { summary.textContent = '💭 ' + headline; }
        }
        return;
    }
    // Handle thinking sentinels — sentinels may arrive concatenated with content,
    // so split on them rather than using strict equality.
    if (token.includes('\x01THINK_START\x01') || token.includes('\x01THINK_END\x01')) {
        const parts = token.split(/(\x01THINK_(?:START|END)\x01)/);
        for (const part of parts) {
            if (part === '\x01THINK_START\x01') {
                inThinkingBlock = true;
                thinkingBuf = '';
                const content = currentMsgEl.querySelector('.msg-content');
                if (content && !currentMsgEl.querySelector('.thinking-block')) {
                    const details = document.createElement('details');
                    details.className = 'thinking-block';
                    const summary = document.createElement('summary');
                    summary.textContent = '💭 Thinking…';
                    const pre = document.createElement('pre');
                    pre.className = 'thinking-content';
                    pre.style.cssText = 'font-size:0.78em;opacity:0.6;white-space:pre-wrap;margin:4px 0 0;';
                    details.appendChild(summary);
                    details.appendChild(pre);
                    content.before(details);
                }
            } else if (part === '\x01THINK_END\x01') {
                inThinkingBlock = false;
                const details = currentMsgEl?.querySelector('.thinking-block');
                if (details) {
                    const summary = details.querySelector('summary');
                    if (summary) { summary.textContent = '💭 Thought process'; }
                }
                scrollBottom();
            } else if (part) {
                appendToken(part); // recurse with clean segment
            }
        }
        return;
    }
    if (inThinkingBlock) {
        thinkingBuf += token;
        const pre = currentMsgEl?.querySelector('.thinking-content');
        if (pre) { pre.textContent = thinkingBuf; scrollBottom(); }
        return;
    }

    currentRaw += token;
    const content = currentMsgEl.querySelector('.msg-content');
    if (content) {
        // During streaming: strip complete <tool>...</tool> blocks, then hide any
        // in-progress (unclosed) tool block at the tail so partial JSON doesn't show.
        let display = stripToolBlocksClient(currentRaw);
        // Strip bare remnants of split tool tags and alternate closing tags
        display = display.replace(/\btool>\s*/gi, '').replace(/<\/tool(?:_call)?>/gi, '').replace(/<\/?(?:parameter|function)>/gi, '');

        // Strip inline <think>...</think>, <scratch_pad>...</scratch_pad>, and
        // <antThinking>...</antThinking> blocks.
        // Qwen3 embeds <think> in content; Hermes 3 uses <scratch_pad> for GOAP reasoning;
        // some models trained on Claude data emit <antThinking> self-talk blocks.
        // Completed blocks: extract content into the collapsible thinking block.
        // In-progress (unclosed) block: hide everything from the open tag to end of string.
        const thinkRe = /<think>([\s\S]*?)<\/think>/gi;
        const scratchRe = /<scratch_pad>([\s\S]*?)<\/scratch_pad>/gi;
        const antThinkRe = /<antThinking>([\s\S]*?)<\/antThinking>/gi;
        let thinkMatch;
        let hasCompletedThink = false;
        let collectedThinking = '';
        while ((thinkMatch = thinkRe.exec(display)) !== null) {
            collectedThinking += thinkMatch[1];
            hasCompletedThink = true;
        }
        while ((thinkMatch = scratchRe.exec(display)) !== null) {
            collectedThinking += (collectedThinking ? '\n\n' : '') + thinkMatch[1];
            hasCompletedThink = true;
        }
        while ((thinkMatch = antThinkRe.exec(display)) !== null) {
            collectedThinking += (collectedThinking ? '\n\n' : '') + thinkMatch[1];
            hasCompletedThink = true;
        }
        display = display.replace(/<think>[\s\S]*?<\/think>/gi, '');
        display = display.replace(/<scratch_pad>[\s\S]*?<\/scratch_pad>/gi, '');
        display = display.replace(/<antThinking>[\s\S]*?<\/antThinking>/gi, '');
        // Strip Claude-format tool XML blocks that leak into visible content
        // (models trained on Claude API data emit these as raw text)
        display = display.replace(/<function_calls>[\s\S]*?<\/function_calls>/gi, '');
        display = display.replace(/<invoke(?:\s[^>]*)?>[\s\S]*?<\/invoke>/gi, '');
        display = display.replace(/<parameter name="[\s\S]*?<\/antml:parameter>/gi, '');
        // Strip bare opening/closing tags that arrive without a matching pair
        display = display.replace(/<\/?antThinking>/gi, '');
        display = display.replace(/<\/think>/gi, '').replace(/<\/scratch_pad>/gi, '');
        display = display.replace(/<\/?function_calls>/gi, '').replace(/<invoke(?:\s[^>]*)?>/gi, '').replace(/<\/invoke>/gi, '');
        display = display.replace(/<\/?antml:parameter\b[^>]*>/gi, '');

        // Render collected thinking into the collapsed details block
        if (hasCompletedThink && collectedThinking.trim()) {
            let thinkEl = currentMsgEl.querySelector('.thinking-block');
            if (!thinkEl) {
                thinkEl = document.createElement('details');
                thinkEl.className = 'thinking-block';
                const summary = document.createElement('summary');
                summary.textContent = '💭 Thought process';
                const pre = document.createElement('pre');
                pre.className = 'thinking-content';
                pre.style.cssText = 'font-size:0.78em;opacity:0.6;white-space:pre-wrap;margin:4px 0 0;';
                thinkEl.appendChild(summary);
                thinkEl.appendChild(pre);
                content.before(thinkEl);
            }
            const pre = thinkEl.querySelector('.thinking-content');
            if (pre) { pre.textContent = collectedThinking.trim(); }
        }

        // Hide any in-progress (unclosed) <think>, <scratch_pad>, or <antThinking> block at the tail
        const openThinkIdx = display.toLowerCase().lastIndexOf('<think>');
        if (openThinkIdx !== -1 && display.toLowerCase().indexOf('</think>', openThinkIdx) === -1) {
            display = display.slice(0, openThinkIdx);
        }
        const openScratchIdx = display.toLowerCase().lastIndexOf('<scratch_pad>');
        if (openScratchIdx !== -1 && display.toLowerCase().indexOf('</scratch_pad>', openScratchIdx) === -1) {
            display = display.slice(0, openScratchIdx);
        }
        const openAntThinkIdx = display.toLowerCase().lastIndexOf('<antthinking>');
        if (openAntThinkIdx !== -1 && display.toLowerCase().indexOf('</antthinking>', openAntThinkIdx) === -1) {
            display = display.slice(0, openAntThinkIdx);
        }
        const openFnCallsIdx = display.toLowerCase().lastIndexOf('<function_calls>');
        if (openFnCallsIdx !== -1 && display.toLowerCase().indexOf('</function_calls>', openFnCallsIdx) === -1) {
            display = display.slice(0, openFnCallsIdx);
        }
        // Find last <invoke> or <invoke name="..."> that isn't closed
        const openInvokeMatch = /<invoke(?:\s[^>]*)?>/gi;
        let openInvokeIdx = -1;
        let m;
        while ((m = openInvokeMatch.exec(display)) !== null) { openInvokeIdx = m.index; }
        if (openInvokeIdx !== -1 && display.toLowerCase().indexOf('</invoke>', openInvokeIdx) === -1) {
            display = display.slice(0, openInvokeIdx);
        }

        // If an unclosed <tool*> variant is still open at the end, hide everything from it onward
        // Covers: <tool>, <tool{, <tool_edit>, <tool_read>, <tooltoolname>, <tooledit>, etc.
        const openToolIdx = display.search(/<tool[\w_{>]/i);
        if (openToolIdx !== -1) {
            // Only hide if there's no matching closing tag after it
            const afterOpen = display.slice(openToolIdx);
            if (!/<\/tool[\w_]*>/i.test(afterOpen)) {
                display = display.slice(0, openToolIdx);
            }
        }

        // Hide text-mode tool call blocks that leak during streaming.
        // These appear as: 🔧\n"tool_name"\nkey="value"\n... (no XML wrapper)
        // The pattern: a line containing only a quoted known tool name, preceded by optional 🔧.
        const TEXT_TOOL_RE = /(?:^|\n)(?:🔧\s*\n)?\s*"(?:edit_file|write_file|read_file|shell_read|run_command|search_files|find_files|list_files|web_search|web_fetch|memory_write|memory_search|delegate_task)[^\n]*(?:\n(?:[a-z_]+=[\s\S]*?))*$/;
        const textToolMatch = TEXT_TOOL_RE.exec(display);
        if (textToolMatch) {
            display = display.slice(0, textToolMatch.index);
        }
        // Do NOT run extractModelSelfTalk during streaming — the "Final Answer:" splitter
        // causes visible content to jump/disappear as the model emits headings mid-stream.
        // Self-talk extraction runs once at finalizeMessage() on the complete response.

        // Streaming oscillation guard: if visible content is clearly self-talk/reasoning
        // (oscillating "I'll X. Wait. Actually Y." pattern with no tool calls yet), route
        // it into the collapsed thinking block and show a spinner in main content.
        // Counts lines starting with "Wait," / "Actually," / "I'll " / "I will " — if 4+
        // of those appear in the visible text it's internal monologue, not a real answer.
        const selfTalkLines = display.split('\n').filter(l => {
            const t = l.trim();
            return /^(?:wait[,.]|actually[,.]|i(?:'ll |'m | will | should | need | can )|let me |i'll )/i.test(t) && t.length < 200;
        });
        const isOscillating = selfTalkLines.length >= 4
            && !display.includes('```')
            && display.split('\n').filter(l => l.trim()).length > 0
            // Only suppress if the MAJORITY of lines are self-talk (not a real answer with some hedging)
            && selfTalkLines.length / Math.max(1, display.split('\n').filter(l => l.trim()).length) > 0.5;

        // Early self-talk suppression: if the stream STARTS with internal-dialog preamble
        // and no substantive content (headings, code blocks, long paragraphs) has arrived yet,
        // hide it immediately rather than waiting for the 4-line threshold above.
        // This prevents the brief "flash" of internal monologue before isOscillating fires.
        const SELF_TALK_START_RE = /^(?:(?:ok(?:ay)?[,.]?\s+)?(?:let me|i(?:'ll| will| need to| should| can)|let's|first[,.]?\s+i|so[,.]?\s+(?:i|let me)|alright[,.]?\s+(?:i|let me)))/i;
        const hasSubstantiveContent = display.includes('```') || /^#{1,3}\s/m.test(display) || display.split('\n').some(l => l.trim().length > 120);
        // Fire immediately when the stream starts with self-talk and has no substantive content yet —
        // even a single self-talk line is enough; the ratio guard is dropped for the early case.
        const isEarlySelfTalk = SELF_TALK_START_RE.test(display.trim())
            && !hasSubstantiveContent
            && selfTalkLines.length >= 1;

        if (isOscillating || isEarlySelfTalk) {
            // Route self-talk into the thinking block so it's not lost
            let thinkEl = currentMsgEl.querySelector('.thinking-block');
            if (!thinkEl) {
                thinkEl = document.createElement('details');
                thinkEl.className = 'thinking-block';
                const summary = document.createElement('summary');
                summary.textContent = '💭 Thought process';
                const pre = document.createElement('pre');
                pre.className = 'thinking-content';
                pre.style.cssText = 'font-size:0.78em;opacity:0.6;white-space:pre-wrap;margin:4px 0 0;';
                thinkEl.appendChild(summary);
                thinkEl.appendChild(pre);
                content.before(thinkEl);
            }
            const thinkPre = thinkEl.querySelector('.thinking-content');
            if (thinkPre) { thinkPre.textContent = display.trim(); }
            content.textContent = '⏳ Reasoning…';
        } else {
            content.textContent = display.trim();
        }
        scrollBottom();
    }
}

/**
 * Extract model self-talk from visible output, returning both the clean answer
 * and the extracted monologue (to be placed in the collapsed thinking block).
 *
 * Gemma4 and similar models emit reasoning narration then duplicate the answer
 * after "Final Answer:". This function captures that preamble rather than discarding it.
 *
 * @param {string} text
 * @returns {{ visible: string, selfTalk: string }}
 */
function extractModelSelfTalk(text) {
    if (!text) { return { visible: text, selfTalk: '' }; }

    // 1. "Final Answer:" splitter — keep only what follows the last marker.
    const finalAnswerRe = /(?:^|\n)\s*(?:\*{0,2}#{0,3}\s*)?final\s+answer[:\s*]*/gi;
    let lastMatch = null, m;
    while ((m = finalAnswerRe.exec(text)) !== null) { lastMatch = m; }
    if (lastMatch) {
        const afterMarker = text.slice(lastMatch.index + lastMatch[0].length).trim();
        const before = text.slice(0, lastMatch.index).trim();
        if (afterMarker.length > 0) {
            return { visible: afterMarker, selfTalk: before };
        }
    }

    // 2. Strip leading self-talk paragraphs only (stop at first non-self-talk paragraph).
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
        // Never classify as self-talk if: contains a question (user-facing), or is long
        // (substantive findings report), or contains code backticks (technical output).
        const isUserFacing = para.includes('?') || para.length > 160 || para.includes('`');
        if (!isUserFacing && selfTalkPrefixes.some(re => re.test(para))) { startIdx = i + 1; }
        else { break; }
    }
    if (startIdx > 0) {
        return {
            visible: paragraphs.slice(startIdx).join('\n\n').trim(),
            selfTalk: paragraphs.slice(0, startIdx).join('\n\n').trim(),
        };
    }
    return { visible: text, selfTalk: '' };
}

/** Strip <tool>...</tool> blocks and raw JSON tool calls from text (client-side).
 *  Uses brace-counting to handle nested JSON (e.g. {"arguments":{}}).
 */
function stripToolBlocksClient(text) {
    let result = text;

    // Remove <tool>{...}</tool> and malformed <tool{...} using brace counting for nested JSON
    let pos = 0;
    while (pos < result.length) {
        const lower = result.toLowerCase();
        const idxA = lower.indexOf('<tool>', pos);
        const idxB = lower.indexOf('<tool{', pos);
        const idx = idxA === -1 ? idxB : idxB === -1 ? idxA : Math.min(idxA, idxB);
        if (idx === -1) break;
        // For malformed <tool{ the brace starts at offset 5, for <tool> at offset 6
        const isMalformed = result[idx + 5] === '{';
        const scanStart = idx + (isMalformed ? 5 : 6);
        // Find the balanced closing brace
        let depth = 0, jsonEnd = -1;
        for (let i = scanStart; i < result.length; i++) {
            if (result[i] === '{') { depth++; }
            else if (result[i] === '}') { depth--; if (depth === 0) { jsonEnd = i + 1; break; } }
        }
        if (jsonEnd === -1) { // unclosed — strip from <tool> to end
            result = result.slice(0, idx);
            break;
        }
        // Find optional </tool> after the JSON
        let endPos = jsonEnd;
        const afterJson = result.slice(jsonEnd).match(/^\s*<\/tool>/i);
        if (afterJson) endPos = jsonEnd + afterJson[0].length;
        result = result.slice(0, idx) + result.slice(endPos);
        pos = idx; // re-scan from same position
    }

    // Strip <tool_edit>{...}</tool>, <tool_read>{...}</tool>, <tool_edit>{...}</tool_edit>, etc.
    // Models emit opening tags like <tool_edit> or <tooledit> but close with </tool> or </tool_edit>
    // Pattern 1: <tool_*> or <tool*> closed by any </tool*> variant
    result = result.replace(/<tool[\w_]+>[\s\S]*?<\/tool[\w_]*>/gi, '');
    // Pattern 2: unclosed <tool_*> — strip to end of string
    result = result.replace(/<tool[\w_]+>[\s\S]*/gi, '');

    // Strip <tooltoolname>...</tooltoolname><toolarguments>...</toolarguments> format
    result = result.replace(/<tooltoolname>[\s\S]*?<\/tooltoolname>\s*<toolarguments>[\s\S]*?<\/toolarguments>/gi, '');
    result = result.replace(/<tooltoolname>[\s\S]*/gi, ''); // unclosed
    result = result.replace(/<toolarguments>[\s\S]*?<\/toolarguments>/gi, ''); // closed
    result = result.replace(/<toolarguments>[\s\S]*/gi, ''); // unclosed

    // Strip Claude-format <function_calls>/<invoke> blocks (models trained on Claude API data)
    result = result.replace(/<function_calls>[\s\S]*?<\/function_calls>/gi, '');
    result = result.replace(/<invoke(?:\s[^>]*)?>[\s\S]*?<\/invoke>/gi, '');
    // Remove orphaned closing tags (no matching opening tag)
    result = result.replace(/<\/tool(?:_call)?>/gi, '');
    result = result.replace(/<\/parameter>/gi, '');
    result = result.replace(/<\/?function>/gi, '');
    result = result.replace(/<\/invoke>/gi, '');
    result = result.replace(/<\/function_calls>/gi, '');
    result = result.replace(/<invoke(?:\s[^>]*)?>/gi, '');
    // Remove markdown code blocks containing tool calls
    result = result.replace(/```(?:json)?\s*\n?\s*\{[\s\S]*?"name"[\s\S]*?\}\s*\n?```/gi, '');
    // Remove [TOOL RESULT: ...] blocks injected as context
    result = result.replace(/\[TOOL RESULT:.*?\][\s\S]*?\[END TOOL RESULT\]/g, '');
    // Remove [wait for result] hints
    result = result.replace(/\[wait for result[^\]]*\]/gi, '');
    // Strip JSON tail fragments that leak when a tool call is split mid-stream:
    // patterns like `\n```", "path": "..."}}`  or lone `}}` at start of content
    result = result.replace(/^\s*(?:```[^`]*)?,?\s*"[^"]+"\s*:\s*"[^"]*"\s*\}\}?\s*$/gm, '');
    result = result.replace(/^\s*\}\}?\s*$/gm, '');
    // Strip text-mode tool call blocks (no XML wrapper): 🔧 + "tool_name" + key=value lines
    result = result.replace(/(?:^|\n)(?:🔧\s*\n)?\s*"(?:edit_file|write_file|read_file|shell_read|run_command|search_files|find_files|list_files|web_search|web_fetch|memory_write|memory_search|delegate_task)"[\s\S]*/g, '');
    // Collapse excessive newlines — double newlines become single
    return result.replace(/\n{2,}/g, '\n').trim();
}

/**
 * Show a persistent warning bubble in the chat with markdown rendering.
 * Used for actionable warnings (e.g. context too small) that the user needs
 * time to read — unlike appendSystemNote which fades after 4s.
 */
function appendWarningBubble(text) {
    finalizeMessage();
    const div = document.createElement('div');
    div.className = 'msg system-msg warning-bubble';
    div.style.cssText = 'border-left:3px solid var(--vscode-editorWarning-foreground,#cca700);padding:8px 12px;margin:4px 0;background:rgba(204,167,0,0.08);border-radius:4px;';
    div.innerHTML = renderMarkdown(text);
    messagesEl.insertBefore(div, scrollBtn);
    scrollBottom();
}

/** Show a transient system note in the chat (e.g. "message queued"). Auto-fades after 4s. */
function appendSystemNote(text) {
    const div = document.createElement('div');
    div.className = 'msg system-note';
    div.style.cssText = 'opacity:0.7;font-size:0.85em;padding:4px 12px;color:var(--vscode-descriptionForeground);transition:opacity 3s ease 1s;';
    div.textContent = text;
    messagesEl.appendChild(div);
    messagesEl.scrollTop = messagesEl.scrollHeight;
    // Fade out and remove
    requestAnimationFrame(() => { div.style.opacity = '0'; });
    setTimeout(() => div.remove(), 4500);
}

/**
 * Render a collapsible session-trace panel showing the agent's full run:
 * turns, outcome, context %, tool calls, guard events, and files changed.
 */
function renderTracePanel(msg) {
    // Remove any existing trace panel
    document.getElementById('session-trace-panel')?.remove();

    const panel = document.createElement('div');
    panel.id = 'session-trace-panel';
    panel.style.cssText = `margin:8px 0;border:1px solid var(--vscode-editorWidget-border);` +
        `border-radius:6px;background:var(--vscode-editorWidget-background);overflow:hidden;`;

    // Header (clickable to toggle)
    const header = document.createElement('div');
    header.style.cssText = `display:flex;align-items:center;gap:8px;padding:8px 12px;cursor:pointer;` +
        `font-weight:600;font-size:0.88em;background:var(--vscode-editorWidget-background);` +
        `user-select:none;`;
    const chevron = document.createElement('span');
    chevron.textContent = '▸';
    chevron.style.cssText = 'transition:transform 0.15s;';
    const title = document.createElement('span');
    title.textContent = `🔍 Session Trace — ${msg.turns ?? 0} turn(s), ${msg.toolCalls?.length ?? 0} tool call(s)`;
    const outcomeBadge = document.createElement('span');
    const outcome = msg.outcome || 'unknown';
    outcomeBadge.textContent = outcome;
    outcomeBadge.style.cssText = `margin-left:auto;font-size:0.8em;padding:2px 8px;border-radius:10px;` +
        `background:${outcome === 'success' ? 'rgba(64,192,64,0.15)' : outcome === 'stopped' ? 'rgba(204,167,0,0.15)' : 'rgba(239,69,69,0.15)'};` +
        `color:${outcome === 'success' ? '#40c040' : outcome === 'stopped' ? '#cca700' : '#ef4545'};`;
    header.appendChild(chevron);
    header.appendChild(title);
    header.appendChild(outcomeBadge);

    // Body
    const body = document.createElement('div');
    body.style.cssText = 'padding:8px 12px;font-size:0.82em;display:none;';

    // Context bar
    if (msg.contextPct != null) {
        const ctxRow = document.createElement('div');
        ctxRow.style.cssText = 'margin-bottom:10px;';
        ctxRow.innerHTML = `<span style="opacity:0.7">Context usage:</span> <strong>${msg.contextPct}%</strong>`;
        body.appendChild(ctxRow);
    }

    // Tool calls
    if (msg.toolCalls && msg.toolCalls.length > 0) {
        const tcSection = document.createElement('div');
        tcSection.style.cssText = 'margin-bottom:10px;';
        const tcTitle = document.createElement('div');
        tcTitle.style.cssText = 'font-weight:600;margin-bottom:4px;opacity:0.8;';
        tcTitle.textContent = `Tool Calls (${msg.toolCalls.length})`;
        tcSection.appendChild(tcTitle);
        const tcList = document.createElement('div');
        tcList.style.cssText = 'display:flex;flex-direction:column;gap:3px;';
        msg.toolCalls.forEach((tc, i) => {
            const row = document.createElement('div');
            row.style.cssText = 'display:flex;align-items:center;gap:6px;padding:3px 6px;border-radius:4px;' +
                'background:var(--vscode-textCodeBlock-background);';
            const icon = tc.success === false ? '❌' : '✅';
            const name = document.createElement('span');
            name.textContent = `${icon} ${tc.name}`;
            name.style.cssText = 'font-weight:500;';
            const detail = document.createElement('span');
            detail.textContent = tc.detail || '';
            detail.style.cssText = 'opacity:0.6;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:60%;';
            row.appendChild(name);
            row.appendChild(detail);
            tcList.appendChild(row);
        });
        tcSection.appendChild(tcList);
        body.appendChild(tcSection);
    }

    // Guard events
    if (msg.guardEvents && msg.guardEvents.length > 0) {
        const geSection = document.createElement('div');
        geSection.style.cssText = 'margin-bottom:10px;';
        const geTitle = document.createElement('div');
        geTitle.style.cssText = 'font-weight:600;margin-bottom:4px;opacity:0.8;';
        geTitle.textContent = `Guard Events (${msg.guardEvents.length})`;
        geSection.appendChild(geTitle);
        msg.guardEvents.forEach(ge => {
            const row = document.createElement('div');
            row.style.cssText = 'padding:3px 6px;border-radius:4px;margin-bottom:2px;' +
                'background:rgba(204,167,0,0.08);border-left:3px solid #cca700;';
            row.textContent = ge.message || ge.type || 'guard event';
            geSection.appendChild(row);
        });
        body.appendChild(geSection);
    }

    // Files changed
    if (msg.filesChanged && msg.filesChanged.length > 0) {
        const fcSection = document.createElement('div');
        fcSection.style.cssText = 'margin-bottom:4px;';
        const fcTitle = document.createElement('div');
        fcTitle.style.cssText = 'font-weight:600;margin-bottom:4px;opacity:0.8;';
        fcTitle.textContent = `Files Changed (${msg.filesChanged.length})`;
        fcSection.appendChild(fcTitle);
        msg.filesChanged.forEach(f => {
            const row = document.createElement('div');
            row.style.cssText = 'padding:2px 6px;font-family:var(--vscode-editor-font-family);font-size:0.95em;';
            row.textContent = `  ${f}`;
            fcSection.appendChild(row);
        });
        body.appendChild(fcSection);
    }

    // Toggle
    let expanded = false;
    header.addEventListener('click', () => {
        expanded = !expanded;
        body.style.display = expanded ? 'block' : 'none';
        chevron.style.transform = expanded ? 'rotate(90deg)' : '';
    });

    panel.appendChild(header);
    panel.appendChild(body);

    // Insert before the input area (at the end of messagesEl)
    messagesEl.appendChild(panel);
    messagesEl.scrollTop = messagesEl.scrollHeight;
}

/**
 * Show a persistent resume banner at the top of the restored chat.
 * If the summary contains "⏸ Paused:" (set when pendingContinuation is present),
 * shows a ▶ Resume button that sends "continue" on click.
 * Otherwise shows a passive informational banner.
 */
function showResumeBanner(summary) {
    document.getElementById('resume-banner')?.remove();
    const isPaused = summary.includes('⏸ Paused:');
    const div = document.createElement('div');
    div.id = 'resume-banner';
    div.style.cssText = `font-size:0.82em;padding:5px 12px;display:flex;align-items:center;gap:8px;` +
        `color:var(--vscode-descriptionForeground);` +
        `background:var(--vscode-editor-inactiveSelectionBackground);` +
        `border-left:3px solid ${isPaused ? 'var(--vscode-notificationsWarningIcon-foreground,#cca700)' : 'var(--vscode-activityBarBadge-background)'};` +
        `margin-bottom:8px;border-radius:0 4px 4px 0;`;
    const label = document.createElement('span');
    label.style.flex = '1';
    label.textContent = isPaused ? summary : `↩ Restored: ${summary}`;
    div.appendChild(label);
    if (isPaused) {
        const btn = document.createElement('button');
        btn.textContent = '▶ Resume';
        btn.style.cssText = 'font-size:0.85em;padding:2px 8px;cursor:pointer;border:1px solid var(--vscode-button-border,transparent);' +
            'background:var(--vscode-button-background);color:var(--vscode-button-foreground);border-radius:3px;white-space:nowrap;';
        btn.addEventListener('click', () => {
            div.remove();
            promptEl.value = 'continue';
            promptEl.dispatchEvent(new Event('input'));
            sendBtn.click();
        });
        div.appendChild(btn);
    }
    // Insert at the top of the messages container.
    // insertAdjacentElement('afterbegin') always works regardless of child state.
    messagesEl.insertAdjacentElement('afterbegin', div);
}

/**
 * Detect common hallucination patterns in the agent's final text.
 * Returns an array of matched phrases, or an empty array if none found.
 * Only flags a phrase if it appears in the agent's visible text
 * (not in tool output, which is stripped before this runs).
 */
function checkHallucinationPatterns(text) {
    const patterns = [
        /\bfirewall\b/i,
        /\bblocked by\b/i,
        /\bpolicy violation\b/i,
        /\brate[- ]limit(?:ed)?\b/i,
        /\bpermission denied by (?:the )?(?:server|admin|system)\b/i,
        /\bnetwork (?:is )?(?:unavailable|unreachable|down)\b/i,
        /\bDNS (?:resolution )?fail(?:ed|ure)\b/i,
        /\btimeout due to\b/i,
        /\bconnection (?:was )?refused by\b/i,
        /\bauthentication (?:was )?denied by\b/i,
    ];
    const matches = [];
    for (const re of patterns) {
        const m = text.match(re);
        if (m) { matches.push(m[0]); }
    }
    return matches;
}

function finalizeMessage() {
    if (!currentMsgEl) { return; }

    // If the bubble has no content at all (pure tool-call turn with no final text),
    // remove it — empty agent bubbles clutter the history with blank entries.
    if (!currentRaw) {
        const hasThinking = !!currentMsgEl.querySelector('.thinking-block');
        if (!hasThinking) {
            currentMsgEl.remove();
            currentMsgEl = null;
            currentRaw = '';
            return;
        }
    }

    // Remove loading dots from role label
    const roleEl = currentMsgEl.querySelector('.msg-role');
    if (roleEl) { roleEl.innerHTML = 'Agent'; }

    // Strip tool blocks before rendering (text-mode tool calls leak into streamed content)
    let cleanRaw = stripToolBlocksClient(currentRaw);
    // Strip bare remnants of split/partial tool tags that slipped past the block stripper
    // (e.g. "tool>" when "<" was consumed separately, or stray "</tool>")
    cleanRaw = cleanRaw.replace(/\btool>\s*/gi, '').replace(/<\/tool>/gi, '').trim();

    // Strip inline <think>...</think> and <antThinking>...</antThinking> blocks and move
    // them into the collapsed details element.
    const thinkReFinal = /<think>([\s\S]*?)<\/think>/gi;
    const antThinkReFinal = /<antThinking>([\s\S]*?)<\/antThinking>/gi;
    let thinkMatchFinal;
    let finalThinking = '';
    while ((thinkMatchFinal = thinkReFinal.exec(cleanRaw)) !== null) {
        finalThinking += thinkMatchFinal[1];
    }
    while ((thinkMatchFinal = antThinkReFinal.exec(cleanRaw)) !== null) {
        finalThinking += (finalThinking ? '\n\n' : '') + thinkMatchFinal[1];
    }
    cleanRaw = cleanRaw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
    cleanRaw = cleanRaw.replace(/<antThinking>[\s\S]*?<\/antThinking>/gi, '').trim();
    // Strip any unclosed <think> or <antThinking> block at the tail (stream interrupted mid-thinking).
    // Move the partial content into finalThinking so it appears in the collapsed block, not in chat.
    const openThinkFinalIdx = cleanRaw.toLowerCase().lastIndexOf('<think>');
    if (openThinkFinalIdx !== -1 && cleanRaw.toLowerCase().indexOf('</think>', openThinkFinalIdx) === -1) {
        const unclosedThink = cleanRaw.slice(openThinkFinalIdx + '<think>'.length).trim();
        if (unclosedThink) { finalThinking += (finalThinking ? '\n\n' : '') + unclosedThink; }
        cleanRaw = cleanRaw.slice(0, openThinkFinalIdx).trim();
    }
    const openAntThinkFinalIdx = cleanRaw.toLowerCase().lastIndexOf('<antthinking>');
    if (openAntThinkFinalIdx !== -1 && cleanRaw.toLowerCase().indexOf('</antthinking>', openAntThinkFinalIdx) === -1) {
        const unclosedAntThink = cleanRaw.slice(openAntThinkFinalIdx + '<antthinking>'.length).trim();
        if (unclosedAntThink) { finalThinking += (finalThinking ? '\n\n' : '') + unclosedAntThink; }
        cleanRaw = cleanRaw.slice(0, openAntThinkFinalIdx).trim();
    }
    // Strip Claude-format tool XML blocks (including invoke with attributes like <invoke name="...">)
    cleanRaw = cleanRaw.replace(/<function_calls>[\s\S]*?<\/function_calls>/gi, '').trim();
    cleanRaw = cleanRaw.replace(/<invoke(?:\s[^>]*)?>[\s\S]*?<\/invoke>/gi, '').trim();
    // Strip bare stray tags (no matching pair)
    cleanRaw = cleanRaw.replace(/<\/?antThinking>/gi, '').replace(/<\/think>/gi, '').trim();
    cleanRaw = cleanRaw.replace(/<\/?function_calls>/gi, '').replace(/<invoke(?:\s[^>]*)?>/gi, '').replace(/<\/invoke>/gi, '').trim();
    cleanRaw = cleanRaw.replace(/<\/?antml:parameter\b[^>]*>/gi, '').trim();

    // Extract model self-talk (Gemma4-style monologue / "Final Answer:" prefix).
    // Merge it into finalThinking so it ends up in the collapsed thinking block.
    const { visible: cleanVisible, selfTalk } = extractModelSelfTalk(cleanRaw);
    cleanRaw = cleanVisible;
    if (selfTalk) { finalThinking = selfTalk + (finalThinking ? '\n\n---\n\n' + finalThinking : ''); }

    if (finalThinking.trim()) {
        let thinkEl = currentMsgEl.querySelector('.thinking-block');
        if (!thinkEl) {
            const content2 = currentMsgEl.querySelector('.msg-content');
            thinkEl = document.createElement('details');
            thinkEl.className = 'thinking-block';
            const summary = document.createElement('summary');
            summary.textContent = '💭 Thought process';
            const pre = document.createElement('pre');
            pre.className = 'thinking-content';
            pre.style.cssText = 'font-size:0.78em;opacity:0.6;white-space:pre-wrap;margin:4px 0 0;';
            thinkEl.appendChild(summary);
            thinkEl.appendChild(pre);
            if (content2) { content2.before(thinkEl); }
        }
        const pre = thinkEl.querySelector('.thinking-content');
        if (pre) { pre.textContent = finalThinking.trim(); }
    }

    // If cleaning reduced the content to nothing and there's no thinking block, remove the bubble
    if (!cleanRaw.trim() && !finalThinking.trim()) {
        currentMsgEl.remove();
        currentMsgEl = null;
        currentRaw = '';
        return;
    }

    // Render full markdown
    const content = currentMsgEl.querySelector('.msg-content');
    if (content) { content.innerHTML = renderMarkdown(cleanRaw); }

    // Hallucination-pattern detector: flag common invented-cause phrases
    const hwMatches = checkHallucinationPatterns(cleanRaw);
    if (hwMatches.length > 0 && content) {
        const warn = document.createElement('div');
        warn.className = 'hallucination-warning';
        warn.title = 'These phrases are common hallucination patterns. Verify against the actual tool output before relying on them.';
        const label = document.createElement('span');
        label.className = 'hw-label';
        label.textContent = '⚠ Unverified claim: ';
        warn.appendChild(label);
        warn.appendChild(document.createTextNode(hwMatches.join(', ') + ' — check the tool output for exact wording.'));
        content.appendChild(warn);
    }

    // Add retry + feedback buttons to completed assistant messages
    const header = currentMsgEl.querySelector('.msg-header');
    if (header && currentRaw) {
        const actions = document.createElement('div');
        actions.className = 'msg-actions';
        const retryBtn = document.createElement('button');
        retryBtn.className = 'msg-action-btn retry-btn';
        retryBtn.title = 'Retry this response';
        retryBtn.textContent = '↺ Retry';
        actions.appendChild(retryBtn);
        const thumbsUpBtn = document.createElement('button');
        thumbsUpBtn.className = 'msg-action-btn thumbsup-btn';
        thumbsUpBtn.title = 'This response was helpful';
        thumbsUpBtn.textContent = '👍';
        thumbsUpBtn.dataset.msgText = cleanRaw.slice(0, 800);
        actions.appendChild(thumbsUpBtn);
        const feedbackBtn = document.createElement('button');
        feedbackBtn.className = 'msg-action-btn feedback-btn';
        feedbackBtn.title = 'Report issue with this response';
        feedbackBtn.textContent = '👎';
        feedbackBtn.dataset.msgText = cleanRaw.slice(0, 800);
        actions.appendChild(feedbackBtn);
        header.appendChild(actions);
    }

    currentMsgEl = null;
    currentRaw = '';
    inThinkingBlock = false;
    thinkingBuf = '';
    scrollBottom();
}

/** Remove the last assistant message element from the DOM (used for retry). */
function removeLastAssistantMsg() {
    // Walk backwards from scrollBtn (our fixed last child)
    let node = scrollBtn.previousSibling;
    while (node) {
        const el = /** @type {HTMLElement} */ (node);
        if (el.classList && el.classList.contains('message') && el.classList.contains('assistant')) {
            el.remove();
            return;
        }
        node = node.previousSibling;
    }
}

/**
 * @param {string} id
 * @param {string} name
 * @param {Record<string, unknown>} args
 */
function addToolCard(id, name, args) {
    const icon = TOOL_ICONS[name] || '🔧';
    let argsStr;
    if (name === 'memory_search') {
        argsStr = `query="${args.query ?? ''}"`;
    } else if (name === 'memory_tier_write' || name === 'memory_write') {
        const tier = args.tier !== undefined ? `Tier ${args.tier} — ` : '';
        const content = String(args.content ?? '').slice(0, 60);
        argsStr = `${tier}"${content}${content.length >= 60 ? '…' : ''}"`;
    } else if (name === 'web_search') {
        argsStr = `"${String(args.query ?? '').slice(0, 80)}"`;
    } else if (name === 'web_fetch') {
        argsStr = String(args.url ?? '').slice(0, 80);
    } else if (name === 'run_command' || name === 'shell_read') {
        // Show the command itself without the key name prefix
        argsStr = String(args.command ?? '');
    } else {
        argsStr = Object.entries(args)
            .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
            .join(' ');
    }
    const div = document.createElement('div');
    div.className = 'tool-card';
    div.id = `tool-${id}`;
    div.innerHTML =
        `<div class="tool-header" title="Click to expand/collapse">` +
            `<div class="tool-icon">${icon}</div>` +
            `<div class="tool-info">` +
                `<div class="tool-name">${escHtml(name)}</div>` +
                `<div class="tool-args">${escHtml(argsStr)}</div>` +
            `</div>` +
            `<div class="dots"><span></span><span></span><span></span></div>` +
        `</div>`;
    messagesEl.insertBefore(div, scrollBtn);
    scrollBottom();
}

/**
 * @param {string} id
 * @param {boolean} success
 * @param {string} preview
 */
function updateToolCard(id, success, preview, fullResult) {
    const card = document.getElementById(`tool-${id}`);
    if (!card) { return; }
    card.classList.add(success ? 'success' : 'error');
    const dots = card.querySelector('.dots');
    if (dots) { dots.remove(); }

    // Build summary line for collapsed view
    const toolName = card.querySelector('.tool-name')?.textContent || '';
    const output = fullResult || preview;
    let summary = success ? '✓' : '✗';
    if (output) {
        const lines = output.split('\n').filter(l => l.trim());
        if (toolName === 'read_file') {
            summary += ` ${lines.length} lines`;
        } else if (toolName === 'search_files') {
            const m = output.match(/(\d+)\)/);
            summary += m ? ` ${m[1]} matches` : ` ${lines.length} lines`;
        } else if (toolName === 'list_files') {
            summary += ` ${lines.length} entries`;
        } else if (toolName === 'memory_search') {
            const foundM = output.match(/\((\d+) found\)/);
            const queryM = output.match(/for "([^"]{1,40})"/);
            if (!success || output.includes('No relevant memories')) {
                summary += ` no memories found`;
            } else if (foundM && queryM) {
                summary += ` ${foundM[1]} memories — "${queryM[1]}"`;
            } else {
                summary += ` ${lines.length} results`;
            }
        } else if (toolName === 'memory_tier_write' || toolName === 'memory_write') {
            if (/^Error:|^Filtered:|^Duplicate:|content is required|too short/i.test(output)) {
                summary += ` — ${output.slice(0, 80)}`;
            } else {
                const tierM = output.match(/Tier (\d+)/);
                const snip = output.replace(/Note saved.*?\./i, '').trim().slice(0, 50);
                summary += tierM ? ` saved to Tier ${tierM[1]}` : ` saved`;
                if (snip) { summary += ` — ${snip}`; }
            }
        } else if (toolName === 'web_search') {
            const countM = output.match(/(\d+) results?/i);
            if (!success || output.startsWith('(web_search unavailable')) {
                summary += ` unavailable`;
            } else if (countM) {
                summary += ` ${countM[1]} results`;
            } else {
                summary += ` ${lines.length} lines`;
            }
        } else if (toolName === 'web_fetch') {
            if (!success) {
                summary += ` failed`;
            } else {
                const chars = output.length;
                summary += ` ${chars > 1000 ? Math.round(chars / 1000) + 'k' : chars} chars`;
            }
        } else {
            summary += ` ${lines.length} lines`;
        }
    }

    // Add summary badge
    const header = card.querySelector('.tool-header');
    if (header) {
        const badge = document.createElement('span');
        badge.className = 'tool-summary';
        badge.textContent = summary;
        header.appendChild(badge);
    }

    // Add collapsible output body (collapsed by default)
    if (output) {
        const body = document.createElement('div');
        body.className = 'tool-body collapsed';
        const outputDiv = document.createElement('div');
        outputDiv.className = 'tool-output';
        outputDiv.textContent = output;
        body.appendChild(outputDiv);
        card.appendChild(body);

        // Toggle collapse on header click
        if (header) {
            header.style.cursor = 'pointer';
            header.addEventListener('click', () => {
                body.classList.toggle('collapsed');
                card.classList.toggle('expanded');
            });
        }
    }
    scrollBottom();
}

/** @param {string} text */
/** Map raw error strings to user-friendly messages with actions. */
function friendlyErrorMsg(raw) {
    if (/ECONNREFUSED|connect ECONNREFUSED/i.test(raw))
        return '🔌 Ollama isn\'t running. Start it with: <code class="inline">ollama serve</code>';
    if (/timed out/i.test(raw))
        return '⏱ Request timed out. The model may still be loading — try again in a moment.';
    // Match Ollama's real 404 body: `model '<name>' not found`. The old
    // /model.*not found/i was greedy and fired on ANY error that merely contained
    // both words far apart, producing a misleading "Model not found" message.
    if (/model\s+'[^']*'\s+not found/i.test(raw))
        return '📦 Model not found. Install it with: <code class="inline">ollama pull &lt;model-name&gt;</code>';
    if (/context length|too long/i.test(raw))
        return '📏 Message exceeds the model\'s context window. Try compacting the conversation or starting a new chat.';
    if (/does not support tools/i.test(raw))
        return '⚙️ This model doesn\'t support native tool calling — text-mode will be used automatically.';
    // Don't prepend ⚠ if the message already starts with an emoji or ⚠ (avoids "⚠ ⚠️ ...")
    if (/^[\u26A0\u{1F300}-\u{1FFFF}\u{2600}-\u{27BF}]/u.test(raw)) return escHtml(raw);
    return `⚠ ${escHtml(raw)}`;
}

/** Returns true if the error text represents a transient network drop (retryable). */
function isNetworkError(text) {
    return /ECONNRESET|ECONNABORTED|ENETUNREACH|EHOSTUNREACH|ENOTFOUND|network\s*(error|drop|lost)|connection\s*(lost|dropped|reset|refused|closed)/i.test(text);
}

function addErrorMessage(text) {
    finalizeMessage();
    const div = document.createElement('div');

    if (isNetworkError(text)) {
        // Soft connection-issue card with retry button
        div.className = 'message conn-warn-msg';
        div.innerHTML =
            `<div class="conn-warn-body">` +
                `<span class="conn-warn-icon">⚡</span>` +
                `<div class="conn-warn-text">` +
                    `<strong>Connection hiccup</strong>` +
                    `<span>Lost contact with the model — this is usually temporary.</span>` +
                `</div>` +
                `<button class="conn-warn-retry">Retry</button>` +
            `</div>`;
        messagesEl.insertBefore(div, scrollBtn);
        div.querySelector('.conn-warn-retry').addEventListener('click', () => {
            div.remove();
            setStreaming(true);
            vscode.postMessage({ command: 'retryLast', model: modelSelect.value });
        });
    } else {
        div.className = 'message error-msg';
        div.innerHTML =
            `<div class="msg-header">` +
                `<span class="msg-role" style="color:var(--vscode-errorForeground,#f48771);opacity:0.9">Error</span>` +
                `<time class="msg-time">${getTimeStr()}</time>` +
            `</div>` +
            `<div class="msg-content" style="color:var(--vscode-errorForeground,#f48771)">${friendlyErrorMsg(text)}</div>`;
        messagesEl.insertBefore(div, scrollBtn);
    }
    scrollBottom(true);
}

function addTimeoutRetryCard(attempt, delayS) {
    finalizeMessage();
    const div = document.createElement('div');
    div.className = 'message timeout-retry-msg';
    div.innerHTML =
        `<div class="tr-body">` +
            `<span class="tr-icon">⏱</span>` +
            `<span class="tr-text">Model is loading — retrying in <span class="tr-countdown">${delayS}</span>s&hellip; <span class="tr-attempt">(attempt ${attempt}/3)</span></span>` +
        `</div>`;
    messagesEl.insertBefore(div, scrollBtn);
    scrollBottom();
    // Countdown timer
    const countdownEl = div.querySelector('.tr-countdown');
    let remaining = delayS;
    const tick = setInterval(() => {
        remaining--;
        if (countdownEl) { countdownEl.textContent = String(Math.max(0, remaining)); }
        if (remaining <= 0) { clearInterval(tick); }
    }, 1000);
}

function addTurnLimitCard(text, canAutoContinue, longSession) {
    finalizeMessage();
    const div = document.createElement('div');
    div.className = 'message turn-limit-msg';

    // Parse the summary text into sections for display
    const lines = text.split('\n').filter(l => l.trim());
    const doneLines = lines.filter(l => /^\*\*Done:\*\*|^\s+\[ok\]/.test(l));
    const hintLine = lines.find(l => /^\*\*Last file|^\*\*Still open/.test(l)) || '';
    const newChatHint = longSession
        ? `<span class="tl-hint">Long session — consider starting a new chat if the agent seems slow.</span>`
        : '';

    let doneHtml = '';
    if (doneLines.length > 0) {
        const items = doneLines.map(l => `<span>${escHtml(l.replace(/^\s+\[ok\]\s*/, '').replace(/\*\*/g, ''))}</span>`).join('');
        doneHtml = `<div class="tl-done">${items}</div>`;
    }

    const hasRealSteps = doneLines.some(l => /^\s+\[ok\]/.test(l));
    const isMidTask = !!hintLine || hasRealSteps;
    const actionHtml = canAutoContinue
        ? `<span class="tl-status tl-continuing">Continuing…</span>`
        : isMidTask
        ? `<button class="tl-keep-going">Continue <span class="tl-countdown">(5)</span></button><button class="tl-stop-continue" title="Stop auto-continue">✕</button>`
        : `<button class="tl-keep-going">Keep going</button>`;

    div.innerHTML =
        `<div class="tl-body">` +
            `<div class="tl-left">` +
                `<span class="tl-icon">⏸</span>` +
                `<div class="tl-text">` +
                    `<strong>Turn limit reached</strong>` +
                    (hintLine ? `<span>${escHtml(hintLine.replace(/\*\*/g, ''))}</span>` : '') +
                    doneHtml +
                    newChatHint +
                `</div>` +
            `</div>` +
            `<div class="tl-action">${actionHtml}</div>` +
        `</div>`;

    messagesEl.insertBefore(div, scrollBtn);

    const doKeepGoing = () => {
        const btn = div.querySelector('.tl-keep-going');
        if (btn) { btn.disabled = true; btn.textContent = 'Continuing…'; }
        const stopBtn = div.querySelector('.tl-stop-continue');
        if (stopBtn) { stopBtn.remove(); }
        setStreaming(true);
        startAssistantMessage();
        vscode.postMessage({ command: 'sendMessage', text: 'keep going', model: modelSelect.value, trustLevel: trustSelect.value, includeFile: false, includeSelection: false });
    };

    const keepGoingBtn = div.querySelector('.tl-keep-going');
    const stopContinueBtn = div.querySelector('.tl-stop-continue');
    const countdownEl = div.querySelector('.tl-countdown');

    if (keepGoingBtn) {
        if (isMidTask && !canAutoContinue && countdownEl) {
            let remaining = 5;
            const tick = setInterval(() => {
                remaining--;
                if (countdownEl && remaining > 0) {
                    countdownEl.textContent = `(${remaining})`;
                } else {
                    clearInterval(tick);
                    if (!keepGoingBtn.disabled) { doKeepGoing(); }
                }
            }, 1000);
            keepGoingBtn.addEventListener('click', () => { clearInterval(tick); doKeepGoing(); });
            if (stopContinueBtn) {
                stopContinueBtn.addEventListener('click', () => {
                    clearInterval(tick);
                    keepGoingBtn.textContent = 'Keep going';
                    if (countdownEl) { countdownEl.remove(); }
                    stopContinueBtn.remove();
                });
            }
        } else {
            keepGoingBtn.addEventListener('click', () => doKeepGoing());
        }
    }

    scrollBottom(true);
}

function addReasoningCard(msg) {
    const container = document.getElementById('chat-messages');
    if (!container) return;
    const card = document.createElement('div');
    card.className = 'reasoning-card';
    const warnings = msg.warnings && msg.warnings.length > 0
        ? `<div class="rc-warnings">${msg.warnings.map(w => `<span class="rc-warn">⚠ ${escHtml(w)}</span>`).join('')}</div>`
        : '';
    card.innerHTML = `
        <div class="rc-header" onclick="this.parentElement.classList.toggle('rc-open')">
            <span class="rc-icon">🔍</span>
            <span class="rc-title">Research: <code>${escHtml(msg.targetFile)}</code></span>
            <span class="rc-toggle">▸</span>
        </div>
        <div class="rc-body">
            <div class="rc-row"><span class="rc-label">Routes found</span><span class="rc-value">${msg.routes ? msg.routes.length : 0}</span></div>
            <div class="rc-row"><span class="rc-label">Functions found</span><span class="rc-value">${msg.functions ? msg.functions.length : 0}</span></div>
            <div class="rc-row"><span class="rc-label">Models available</span><span class="rc-value">${msg.modelCount || 0}</span></div>
            <div class="rc-row"><span class="rc-label">Pattern found</span><span class="rc-value">${msg.hasPattern ? '✓' : '—'}</span></div>
            <div class="rc-row"><span class="rc-label">Task type</span><span class="rc-value">${msg.isSweep ? 'sweep' : 'single edit'}</span></div>
            ${warnings}
        </div>`;
    container.appendChild(card);
    scrollBottom();
}

function addPlanCard(msg) {
    const container = document.getElementById('chat-messages');
    if (!container) return;
    const card = document.createElement('div');
    card.className = 'plan-card';
    const rows = (msg.plan || []).map(p =>
        `<div class="pc-row">
            <span class="pc-action ${p.action}">${p.action === 'create' ? '✚' : '~'}</span>
            <code class="pc-path">${escHtml(p.relPath)}</code>
            <span class="pc-desc">${escHtml(p.description)}</span>
        </div>`
    ).join('');
    card.innerHTML = `
        <div class="pc-header"><span class="pc-icon">📋</span><span class="pc-title">Multi-file plan</span></div>
        <div class="pc-body">${rows}</div>`;
    container.appendChild(card);
    scrollBottom();
}

function addPlanProgress(msg) {
    const container = document.getElementById('chat-messages');
    if (!container) return;
    const step = msg.step || {};
    const remaining = msg.remaining ?? 0;
    const el = document.createElement('div');
    el.className = 'plan-progress';
    el.innerHTML = `<span class="pp-icon">${step.action === 'create' ? '✚' : '~'}</span>` +
        `<code class="pp-path">${escHtml(step.relPath || '')}</code>` +
        `<span class="pp-desc">${escHtml(step.description || '')}</span>` +
        (remaining > 0 ? `<span class="pp-remaining">(${remaining} more)</span>` : '');
    container.appendChild(el);
    scrollBottom();
}

function addPlanComplete() {
    const container = document.getElementById('chat-messages');
    if (!container) return;
    const el = document.createElement('div');
    el.className = 'plan-complete';
    el.textContent = '✓ Multi-file plan complete';
    container.appendChild(el);
    scrollBottom();
}

function clearChat() {
    // Always reset the sticky confirm bar — leftover bars from prior sessions show as a brown stripe
    const pendingBar = document.getElementById('pending-confirm-bar');
    if (pendingBar) { pendingBar.style.display = 'none'; pendingBar.innerHTML = ''; }
    document.getElementById('resume-banner')?.remove();

    // Remove all message / tool-card children but keep #welcome, #scroll-btn, #pinned-section
    Array.from(messagesEl.childNodes).forEach((node) => {
        const el = /** @type {HTMLElement} */ (node);
        if (el.id === 'scroll-btn') { return; }
        if (el.id === 'welcome') { return; }
        if (el.id === 'pinned-section') { return; }
        el.remove();
    });
    pinnedIds.clear();
    renderPinnedSection();
    // Re-attach welcome if it was removed
    if (!document.getElementById('welcome')) {
        messagesEl.insertBefore(welcomeEl, scrollBtn);
        // Re-attach hint chip handlers
        welcomeEl.querySelectorAll('.hint-chip').forEach((btn) => {
            btn.addEventListener('click', () => {
                const hint = /** @type {HTMLButtonElement} */ (btn).dataset.hint;
                if (hint) { promptEl.value = hint; sendMessage(); }
            });
        });
    }
    currentMsgEl = null;
    currentRaw = '';
    userScrolledUp = false;
    scrollBtn.classList.remove('visible');
    updateContextUsage(0, 0, 0);
    // Reset streaming/agent state so a tab switch never leaves the UI stuck
    inThinkingBlock = false;
    thinkingBuf = '';
    setStreaming(false);
    agentActive = false;
    stopBtn.classList.remove('visible');
    sendBtn.disabled = modelSelect.value === '';
}

// ── Retry via event delegation ────────────────────────────────────────────────

messagesEl.addEventListener('click', (e) => {
    const btn = /** @type {HTMLElement} */ (e.target);
    if (!btn.classList.contains('retry-btn')) { return; }
    if (streaming) { return; }
    // Remove everything back to (but not including) the last user message:
    // tool cards, assistant bubbles, and any orphaned thinking blocks from this run.
    const msgDiv = btn.closest('.message.assistant');
    if (msgDiv) {
        // Collect all nodes from msgDiv back to the previous user message
        const toRemove = [];
        let node = /** @type {HTMLElement|null} */ (msgDiv);
        while (node && !(node.classList?.contains('message') && node.classList?.contains('user'))) {
            toRemove.push(node);
            node = /** @type {HTMLElement|null} */ (node.previousElementSibling);
        }
        toRemove.forEach(n => n.remove());
    }
    setStreaming(true);
    vscode.postMessage({ command: 'retryLast', model: modelSelect.value });
});

// ── Feedback button via event delegation ──────────────────────────────────────

const FEEDBACK_LABELS = [
    { id: 'second-guessed',  label: '🔄 Second-guessed itself' },
    { id: 'extra-loop',      label: '➿ Extra verification loop' },
    { id: 'verbose',         label: '📝 Too verbose / over-explained' },
    { id: 'wrong-tool',      label: '🔧 Wrong tool chosen' },
    { id: 'ignored-result',  label: '🙈 Ignored tool result' },
    { id: 'other',           label: '❓ Other issue' },
];

messagesEl.addEventListener('click', (e) => {
    const btn = /** @type {HTMLElement} */ (e.target);
    if (!btn.classList.contains('feedback-btn')) { return; }

    // Remove any existing picker
    document.querySelector('.feedback-picker')?.remove();

    const picker = document.createElement('div');
    picker.className = 'feedback-picker';
    picker.style.cssText = [
        'position:absolute',
        'background:var(--vscode-menu-background,#1e1e1e)',
        'border:1px solid var(--vscode-panel-border,#444)',
        'border-radius:6px',
        'padding:4px',
        'z-index:999',
        'display:flex',
        'flex-direction:column',
        'gap:2px',
        'min-width:210px',
        'box-shadow:0 4px 12px rgba(0,0,0,0.4)',
    ].join(';');

    const msgText = btn.dataset.msgText || '';

    FEEDBACK_LABELS.forEach(({ id, label }) => {
        const item = document.createElement('button');
        item.style.cssText = [
            'background:none',
            'border:none',
            'color:var(--vscode-menu-foreground,#ccc)',
            'text-align:left',
            'padding:5px 10px',
            'cursor:pointer',
            'font-size:12px',
            'border-radius:4px',
        ].join(';');
        item.textContent = label;
        item.onmouseenter = () => { item.style.background = 'var(--vscode-menu-selectionBackground,#04395e)'; };
        item.onmouseleave = () => { item.style.background = 'none'; };
        item.addEventListener('click', () => {
            picker.remove();
            btn.textContent = '👍';
            btn.title = `Feedback recorded: ${label}`;
            btn.style.opacity = '1';
            btn.classList.remove('feedback-btn'); // prevent double-click
            vscode.postMessage({ command: 'submitFeedback', label: id, msgText });
        });
        picker.appendChild(item);
    });

    // Position below the button
    const rect = btn.getBoundingClientRect();
    const panelRect = messagesEl.getBoundingClientRect();
    picker.style.top = (rect.bottom - panelRect.top + messagesEl.scrollTop + 4) + 'px';
    picker.style.left = Math.max(0, rect.left - panelRect.left - 60) + 'px';
    messagesEl.style.position = 'relative';
    messagesEl.appendChild(picker);

    // Close on outside click
    const close = (/** @type {MouseEvent} */ ev) => {
        if (!picker.contains(/** @type {Node} */ (ev.target))) {
            picker.remove();
            document.removeEventListener('click', close, true);
        }
    };
    setTimeout(() => document.addEventListener('click', close, true), 0);
});

// ── Thumbs-up button via event delegation ─────────────────────────────────────

messagesEl.addEventListener('click', (e) => {
    const btn = /** @type {HTMLElement} */ (e.target);
    if (!btn.classList.contains('thumbsup-btn')) { return; }
    const msgText = btn.dataset.msgText || '';
    btn.classList.remove('thumbsup-btn'); // prevent double-click
    btn.style.opacity = '1';
    btn.title = 'Marked as helpful';
    vscode.postMessage({ command: 'submitPositiveFeedback', msgText });
});

// ── Context bar ───────────────────────────────────────────────────────────────

function updateContextBar() {
    contextBar.innerHTML = '';

    if (ctx.file) {
        const pill = document.createElement('span');
        pill.className = 'ctx-pill' + (ctx.includeFile ? ' active' : '');
        pill.title = ctx.includeFile
            ? 'Full file attached — click × to detach'
            : 'Click to attach full file';

        const fileName = ctx.file.split('/').pop() || ctx.file;
        pill.innerHTML =
            `📄 <span style="overflow:hidden;text-overflow:ellipsis;max-width:100px;display:inline-block;vertical-align:middle">${escHtml(fileName)}</span>` +
            ` <span class="ctx-pill-toggle" data-toggle="file">${ctx.includeFile ? '×' : '+'}</span>`;
        contextBar.appendChild(pill);
    }

    if (ctx.selectionLines > 0) {
        const pill = document.createElement('span');
        pill.className = 'ctx-pill' + (ctx.includeSelection ? ' active' : '');
        pill.title = ctx.includeSelection
            ? 'Selection attached — click × to detach'
            : 'Click to attach selection';
        pill.innerHTML =
            `✂️ ${ctx.selectionLines} line${ctx.selectionLines > 1 ? 's' : ''}` +
            ` <span class="ctx-pill-toggle" data-toggle="selection">${ctx.includeSelection ? '×' : '+'}</span>`;
        contextBar.appendChild(pill);
    }

    // @mention pills
    mentionedFiles.forEach((f) => {
        const pill = document.createElement('span');
        pill.className = 'mention-pill';
        pill.title = f.rel;
        pill.innerHTML =
            `${fileIcon(f.ext)} ${escHtml(f.display)}` +
            ` <span class="mention-pill-remove" data-remove-rel="${escHtml(f.rel)}">×</span>`;
        contextBar.appendChild(pill);
    });

    // Pinned file pills
    pinnedFiles.forEach((f) => {
        const pill = document.createElement('span');
        pill.className = 'pinned-file-pill';
        pill.title = `📌 ${f.rel} (always included)`;
        pill.innerHTML =
            `📌 ${escHtml(f.display)}` +
            ` <span class="pinned-file-remove" data-unpin-rel="${escHtml(f.rel)}">×</span>`;
        contextBar.appendChild(pill);
    });

    // Pin file button
    const pinBtn = document.createElement('button');
    pinBtn.id = 'pin-file-btn';
    pinBtn.title = 'Pin a file (always include in context)';
    pinBtn.textContent = '📌+';
    contextBar.appendChild(pinBtn);
}

contextBar.addEventListener('click', (e) => {
    const el = /** @type {HTMLElement} */ (e.target);

    // Handle @mention pill removal
    if (el.dataset.removeRel) {
        mentionedFiles = mentionedFiles.filter((f) => f.rel !== el.dataset.removeRel);
        updateContextBar();
        updateTokenIndicator();
        return;
    }

    // Handle pinned file removal
    if (el.dataset.unpinRel) {
        pinnedFiles = pinnedFiles.filter((f) => f.rel !== el.dataset.unpinRel);
        vscode.postMessage({ command: 'updatePinnedFiles', files: pinnedFiles.map(f => f.rel) });
        updateContextBar();
        updateTokenIndicator();
        return;
    }

    // Handle pin-file button — trigger file search in pin mode
    if (el.id === 'pin-file-btn') {
        pinModeActive = true;
        // Preserve existing input text; append @ at cursor position
        const cursorPos = promptEl.selectionStart ?? promptEl.value.length;
        const before = promptEl.value.slice(0, cursorPos);
        const after = promptEl.value.slice(cursorPos);
        promptEl.value = before + '@' + after;
        promptEl.focus();
        promptEl.selectionStart = promptEl.selectionEnd = cursorPos + 1;
        mentionAtStart = cursorPos;
        mentionQuery = '';
        vscode.postMessage({ command: 'searchFiles', query: '' });
        return;
    }

    // Handle file/selection toggle
    if (!el.dataset.toggle) { return; }
    if (el.dataset.toggle === 'file') {
        ctx.includeFile = !ctx.includeFile;
        if (ctx.includeFile) { ctx.includeSelection = false; }
    } else if (el.dataset.toggle === 'selection') {
        ctx.includeSelection = !ctx.includeSelection;
        if (ctx.includeSelection) { ctx.includeFile = false; }
    }
    updateContextBar();
    updateTokenIndicator();
});

// ── Command output blocks ─────────────────────────────────────────────────────

/**
 * @param {string} id
 * @param {string} cmd
 */
function addCommandBlock(id, cmd) {
    const div = document.createElement('div');
    div.className = 'cmd-block';
    div.id = `cmd-${id}`;
    // Determine label: show "Shell" as the type, with the command as the detail
    const isSsh = /^\s*(ssh|scp|sftp)\s/i.test(cmd);
    const label = isSsh ? 'Shell (SSH)' : 'Shell';
    // Truncate the command for display — full command shown in title tooltip
    const cmdDisplay = cmd.length > 80 ? cmd.slice(0, 77) + '…' : cmd;
    div.innerHTML =
        `<div class="cmd-header" title="${escHtml(cmd)}">` +
            `<span class="cmd-icon">⚡</span>` +
            `<span class="cmd-type">${escHtml(label)}</span>` +
            `<span class="cmd-label">${escHtml(cmdDisplay)}</span>` +
            `<span class="cmd-toggle" style="margin-left:auto;font-size:0.75em;opacity:0.4;flex-shrink:0;display:none">▶</span>` +
            `<div class="dots"><span></span><span></span><span></span></div>` +
        `</div>` +
        `<div class="cmd-output" style="display:none"></div>`;

    // If a tool-card for this same ID exists (from the toolCall event), replace it
    // in-place so the shell block appears at the right position in the chat.
    const existingCard = document.getElementById(`tool-${id}`);
    if (existingCard) {
        existingCard.replaceWith(div);
    } else {
        messagesEl.insertBefore(div, scrollBtn);
    }

    // Store references on the element so finalizeCommandBlock can access them.
    const header = div.querySelector('.cmd-header');
    const output = div.querySelector('.cmd-output');
    if (header && output) {
        header.style.cursor = 'pointer';
        // Store toggle function on the block so finalizeCommandBlock reuses it.
        div._toggleOutput = () => {
            const isHidden = output.style.display === 'none';
            output.style.display = isHidden ? 'block' : 'none';
            div.dataset.userCollapsed = isHidden ? '' : '1';
            // Update arrow if present
            const arrow = header.querySelector('.cmd-toggle');
            if (arrow) { arrow.textContent = isHidden ? '▼' : '▶'; }
            // Update preview if present
            const preview = div.querySelector('.cmd-preview');
            if (preview) { preview.style.display = isHidden ? 'none' : ''; }
        };
        header.onclick = () => div._toggleOutput && div._toggleOutput();
    }
    scrollBottom();
}

/**
 * @param {string} id
 * @param {string} text
 * @param {'stdout'|'stderr'} stream
 */
function appendCommandChunk(id, text, stream) {
    const block = document.getElementById(`cmd-${id}`);
    if (!block) { return; }
    const output = block.querySelector('.cmd-output');
    if (!output) { return; }
    const span = document.createElement('span');
    if (stream === 'stderr') {
        span.className = 'stderr';
    }
    span.textContent = text;
    output.appendChild(span);
    // Auto-expand while the command is running so live output is visible.
    // Mark as user-collapsed if they click the header during streaming — respect that.
    if (!block.dataset.userCollapsed) {
        output.style.display = 'block';
    }
    // Race-condition fix: commandEnd before commandChunk (fast-failing SSH).
    // finalizeCommandBlock hides the arrow when output is empty; re-show it now.
    if (block.classList.contains('success') || block.classList.contains('error')) {
        const header = block.querySelector('.cmd-header');
        const arrow = header && header.querySelector('.cmd-toggle');
        if (arrow && arrow.style.display === 'none') {
            arrow.style.cssText = 'margin-left:auto;font-size:0.75em;opacity:0.6;flex-shrink:0';
            arrow.textContent = '▼';
            if (header) { header.style.cursor = 'pointer'; }
        }
        if (!block._toggleOutput && header) {
            block._toggleOutput = () => {
                const hidden = output.style.display === 'none';
                output.style.display = hidden ? 'block' : 'none';
                const tog = header.querySelector('.cmd-toggle');
                if (tog) { tog.textContent = hidden ? '▼' : '▶'; }
                block.dataset.userCollapsed = hidden ? '' : '1';
            };
            header.onclick = block._toggleOutput;
        }
    }
    output.scrollTop = output.scrollHeight;
    scrollBottom();
}

/**
 * @param {string} id
 * @param {number} exitCode
 */
function finalizeCommandBlock(id, exitCode) {
    const block = document.getElementById(`cmd-${id}`);
    if (!block) { return; }
    const ok = exitCode === 0;
    block.classList.add(ok ? 'success' : 'error');
    const dots = block.querySelector('.dots');
    if (dots) { dots.remove(); }
    const header = block.querySelector('.cmd-header');
    const output = block.querySelector('.cmd-output');
    const hasOutput = output && output.textContent.trim().length > 0;

    // Add exit badge, toggle arrow, and line count to header, then wire the click.
    // Strategy: append new children directly to the existing header element (no clone),
    // then replace block._toggleOutput so the already-wired click delegate picks it up.
    // The click delegate in addCommandBlock calls div._toggleOutput(), so we just need
    // to update that reference — no need to re-wire listeners or clone the header.
    if (header) {
        // Remove the streaming dots now that the command has finished.
        // (already removed above, but guard in case querySelector missed it)

        // Get the arrow element added by addCommandBlock (always present now).
        // Badge and lineHint are inserted BEFORE the arrow so layout is:
        //   icon | type | label [flex-grow] | badge | lineHint | ▶
        const existingArrow = header.querySelector('.cmd-toggle');

        const badge = document.createElement('span');
        badge.className = 'cmd-exit';
        badge.textContent = ok ? `✓ exit 0` : `✗ exit ${exitCode}`;
        badge.style.color = ok ? '#4ec94e' : '#f44747';
        if (existingArrow) { header.insertBefore(badge, existingArrow); }
        else { header.appendChild(badge); }

        if (hasOutput && output) {
            const lines = output.textContent.split('\n').filter(l => l.trim()).length;

            // Reuse the arrow span that was injected in addCommandBlock's innerHTML.
            let toggleArrow = existingArrow;
            if (!toggleArrow) {
                toggleArrow = document.createElement('span');
                toggleArrow.className = 'cmd-toggle';
                header.appendChild(toggleArrow);
            }
            toggleArrow.style.cssText = 'margin-left:auto;font-size:0.75em;opacity:0.6;flex-shrink:0';

            const lineHint = document.createElement('span');
            lineHint.className = 'cmd-exit';
            lineHint.textContent = `${lines} line${lines !== 1 ? 's' : ''}`;
            lineHint.style.opacity = '0.4';

            // Insert lineHint before arrow so arrow stays last.
            header.insertBefore(lineHint, toggleArrow);
            header.style.cursor = 'pointer';

            // On success: collapse output. On failure: leave expanded. Respect manual toggle.
            if (!block.dataset.userCollapsed) {
                output.style.display = ok ? 'none' : 'block';
            }
            toggleArrow.textContent = output.style.display === 'none' ? '▶' : '▼';

            // Preview strip (first line, shown when collapsed, success only).
            var preview = null;
            if (ok) {
                const firstLine = output.textContent.split('\n').find(l => l.trim()) ?? '';
                if (firstLine.trim()) {
                    preview = document.createElement('div');
                    preview.className = 'cmd-preview';
                    preview.textContent = firstLine.trim();
                    preview.title = 'Click to expand full output';
                    preview.style.display = output.style.display === 'none' ? '' : 'none';
                    block.insertBefore(preview, output);
                }
            }

            // Update block._toggleOutput in-place AND replace the header's onclick
            // so the arrow is guaranteed to work regardless of prior listener state.
            block._toggleOutput = () => {
                const hidden = output.style.display === 'none';
                output.style.display = hidden ? 'block' : 'none';
                toggleArrow.textContent = hidden ? '▼' : '▶';
                block.dataset.userCollapsed = hidden ? '' : '1';
                if (preview) { preview.style.display = hidden ? 'none' : ''; }
            };
            // Use onclick (IDL property) to replace any prior listener — safe because
            // it overwrites the existing handler rather than stacking a second one.
            header.onclick = block._toggleOutput;
            // Also wire preview click directly (it's not covered by the header delegate).
            if (preview) { preview.addEventListener('click', block._toggleOutput); }
        } else {
            // No output — hide the toggle arrow (nothing to expand) and remove pointer cursor.
            if (existingArrow) { existingArrow.style.display = 'none'; }
            if (header) { header.style.cursor = 'default'; }
        } // end if (hasOutput && output)
    } // end if (header)

    scrollBottom();
}

// ── Subagent status cards ─────────────────────────────────────────────────────

/**
 * Create a subagent card in the chat when delegate_task fires.
 * Shows the prompt, live tool activity, and final status.
 * @param {string} id
 * @param {string} prompt
 */
function addSubagentCard(id, prompt) {
    const div = document.createElement('div');
    div.className = 'tool-card subagent-card';
    div.id = `subagent-${id}`;
    const promptDisplay = prompt.length > 100 ? prompt.slice(0, 97) + '…' : prompt;
    div.innerHTML =
        `<div class="tool-header">` +
            `<div class="tool-icon">🤖</div>` +
            `<div class="tool-info">` +
                `<div class="tool-name">Sub-agent running…</div>` +
                `<div class="tool-args subagent-activity">${escHtml(promptDisplay)}</div>` +
            `</div>` +
            `<div class="dots"><span></span><span></span><span></span></div>` +
        `</div>` +
        `<div class="subagent-output" style="display:none"></div>`;
    messagesEl.appendChild(div);
    scrollBottom();
}

/**
 * Update the subagent card with the latest tool being called.
 * @param {string} id
 * @param {string} toolName
 */
function updateSubagentTool(id, toolName) {
    const card = document.getElementById(`subagent-${id}`);
    if (!card) { return; }
    const activity = card.querySelector('.subagent-activity');
    if (!activity) { return; }
    const icon = TOOL_ICONS[toolName] || '🔧';
    activity.textContent = `${icon} ${toolName}`;
}

/**
 * Append a token to the subagent output area.
 * @param {string} id
 * @param {string} text
 */
function appendSubagentChunk(id, text) {
    const card = document.getElementById(`subagent-${id}`);
    if (!card) { return; }
    const out = card.querySelector('.subagent-output');
    if (!out) { return; }
    out.textContent += text;
}

/**
 * Finalize the subagent card with success/failure status.
 * @param {string} id
 * @param {'done'|'failed'|'stopped'} status
 * @param {number} turns
 * @param {number} filesChanged
 */
function finalizeSubagentCard(id, status, turns, filesChanged) {
    const card = document.getElementById(`subagent-${id}`);
    if (!card) { return; }
    const dots = card.querySelector('.dots');
    if (dots) { dots.remove(); }
    const activity = card.querySelector('.subagent-activity');
    const out = card.querySelector('.subagent-output');
    const ok = status === 'done';

    card.classList.add(ok ? 'success' : 'error');

    // Update title from "Sub-agent running…" to "Sub-agent"
    const nameEl = card.querySelector('.tool-name');
    if (nameEl) { nameEl.textContent = 'Sub-agent'; }

    const summary = document.createElement('span');
    summary.className = 'cmd-exit';
    const filesNote = filesChanged > 0 ? `, ${filesChanged} file${filesChanged !== 1 ? 's' : ''} changed` : '';
    summary.textContent = ok ? `✓ done (${turns} turns${filesNote})` : `✗ ${status} (${turns} turns)`;
    summary.style.color = ok ? '#4ec94e' : '#f44747';
    if (activity) { activity.textContent = ''; activity.appendChild(summary); }

    // Show output if there is any, collapsed by default on success
    if (out && out.textContent.trim()) {
        const header = card.querySelector('.tool-header');
        if (header) {
            header.style.cursor = 'pointer';
            header.addEventListener('click', () => {
                out.style.display = out.style.display === 'none' ? 'block' : 'none';
            });
        }
        out.style.display = ok ? 'none' : 'block';
    }
    scrollBottom();
}

// ── File-changed notification ─────────────────────────────────────────────────

const FILE_ACTION_ICONS = {
    created:  '✅',
    edited:   '✏️',
    written:  '💾',
    appended: '📝',
    renamed:  '🔄',
    deleted:  '🗑️',
};

/**
 * @param {string} filePath
 * @param {string} action
 */
function addFileToast(filePath, action) {
    const div = document.createElement('div');
    const isEdit   = action === 'edited'  || action === 'written' || action === 'appended';
    const isDelete = action === 'deleted';
    const isCreate = action === 'created';
    div.className = `file-toast${isEdit ? ' edited' : ''}${isDelete ? ' deleted' : ''}`;
    const icon = FILE_ACTION_ICONS[action] ?? '📁';
    div.innerHTML = `${icon} <span>${escHtml(action.charAt(0).toUpperCase() + action.slice(1))}: <strong>${escHtml(filePath)}</strong></span>`;
    if (isEdit || isDelete || isCreate) {
        const btn = document.createElement('button');
        btn.className = 'compact-btn';
        btn.textContent = '↩ Undo';
        btn.addEventListener('click', () => {
            vscode.postMessage({ command: 'undoLastTool' });
            btn.disabled = true;
            btn.textContent = 'Undoing…';
        });
        div.appendChild(btn);
    }
    messagesEl.insertBefore(div, scrollBtn);
    scrollBottom();
}

// ── Context toast notifications ─────────────────────────────────────────────

function addFileToastSimple(icon, text) {
    const div = document.createElement('div');
    div.className = 'file-toast';
    div.innerHTML = `${icon} <span>${escHtml(text)}</span>`;
    messagesEl.insertBefore(div, scrollBtn);
    scrollBottom();
}

/**
 * Show an inline confirmation card with Accept/Reject buttons.
 * @param {string} id   Unique confirmation ID
 * @param {string} action  Action type: 'run', 'write', 'rename', 'delete'
 * @param {string} detail  Human-readable description
 */
function addAskCard(id, question, options, allowFreeText) {
    const div = document.createElement('div');
    div.className = 'confirm-card ask-card';
    div.id = `ask-${id}`;
    const optsHtml = options.map(o => `<button class="confirm-btn accept ask-opt" data-opt="${escHtml(o)}">${escHtml(o)}</button>`).join('');
    const freeHtml = allowFreeText ? `<input type="text" class="ask-free" placeholder="Or type your answer…" style="width:100%;margin-top:6px;box-sizing:border-box;">` : '';
    div.innerHTML =
        `<div class="confirm-header"><span class="confirm-icon">❓</span><span class="confirm-detail">${escHtml(question)}</span></div>` +
        `<div class="confirm-actions ask-actions">${optsHtml}</div>` + freeHtml;
    messagesEl.appendChild(div);
    div.scrollIntoView({ behavior: 'smooth', block: 'end' });

    let resolved = false;
    function resolve(choice) {
        if (resolved) return;
        resolved = true;
        div.classList.add('accepted');
        div.querySelector('.ask-actions').innerHTML = `<span class="confirm-resolved">→ ${escHtml(choice)}</span>`;
        const free = div.querySelector('.ask-free'); if (free) free.remove();
        vscode.postMessage({ command: 'resolveChoice', choice });
        // Shrink the card to a compact answered strip, then remove it from the DOM
        // so it doesn't take up space in the chat history.
        div.style.transition = 'opacity 0.3s ease';
        div.style.opacity = '0';
        setTimeout(() => { div.remove(); }, 350);
    }
    div.querySelectorAll('.ask-opt').forEach(btn => btn.addEventListener('click', () => resolve(btn.dataset.opt)));
    const free = div.querySelector('.ask-free');
    if (free) {
        free.addEventListener('keydown', e => { if (e.key === 'Enter' && free.value.trim()) resolve(free.value.trim()); });
    }
}

function addConfirmCard(id, action, detail, toolName, trustLevel) {
    const icons = { run: '⚡', write: '💾', rename: '🔄', delete: '🗑️', edit: '✏️' };
    const icon = icons[action] || '❓';
    const pendingBar = document.getElementById('pending-confirm-bar');
    // Accept All shown only in Normal mode and only when toolName is provided.
    // Trust: destructive prompts ask per-occurrence, no Accept All.
    // YOLO: never reaches here (auto-approved in backend).
    const showAcceptAll = toolName && (!trustLevel || trustLevel === 'normal');
    const acceptAllLabel = showAcceptAll
        ? (action === 'run' ? `Accept All "${toolName.length > 40 ? toolName.slice(0, 40) + '…' : toolName}"` : `Accept All ${toolName}`)
        : '';

    function makeCard(forBar) {
        const div = document.createElement('div');
        div.className = 'confirm-card';
        if (!forBar) div.id = `confirm-${id}`;
        div.innerHTML =
            `<div class="confirm-header">` +
                `<span class="confirm-icon">${icon}</span>` +
                `<span class="confirm-detail">${escHtml(detail)}</span>` +
            `</div>` +
            `<div class="confirm-actions">` +
                `<button class="confirm-btn accept">Accept</button>` +
                (showAcceptAll ? `<button class="confirm-btn accept-all" title="Accept all future calls with this exact command">${escHtml(acceptAllLabel)}</button>` : '') +
                `<button class="confirm-btn reject">Reject</button>` +
            `</div>`;
        return div;
    }

    // Card in chat history (scrolls with messages)
    const historyCard = makeCard(false);
    // Card pinned in sticky bar (always visible above input)
    const stickyCard = makeCard(true);

    let resolved = false;
    let cardObserver = null;

    function resolveAll(accepted, label) {
        if (resolved) return;
        resolved = true;
        if (cardObserver) { cardObserver.disconnect(); cardObserver = null; }
        // Update history card
        historyCard.classList.add(accepted ? 'accepted' : 'rejected');
        historyCard.querySelector('.confirm-actions').innerHTML = `<span class="confirm-resolved">${label}</span>`;
        // Clear sticky bar
        if (pendingBar) {
            pendingBar.style.display = 'none';
            pendingBar.innerHTML = '';
        }
    }

    function wireButtons(card) {
        card.querySelector('.confirm-btn.accept').addEventListener('click', () => {
            if (resolved) return;
            vscode.postMessage({ command: 'confirmResponse', id, accepted: true });
            resolveAll(true, '✅ Accepted');
        });
        const acceptAllBtn = card.querySelector('.confirm-btn.accept-all');
        if (acceptAllBtn) {
            acceptAllBtn.addEventListener('click', () => {
                if (resolved) return;
                vscode.postMessage({ command: 'confirmResponseAll', id, toolName: toolName || action });
                resolveAll(true, '✅ ' + escHtml(acceptAllLabel));
            });
        }
        card.querySelector('.confirm-btn.reject').addEventListener('click', () => {
            if (resolved) return;
            vscode.postMessage({ command: 'confirmResponse', id, accepted: false });
            resolveAll(false, '❌ Rejected');
        });
    }

    wireButtons(historyCard);
    wireButtons(stickyCard);

    messagesEl.insertBefore(historyCard, scrollBtn);

    // Show sticky bar only when history card is scrolled out of view
    if (pendingBar) {
        pendingBar.innerHTML = '';
        pendingBar.appendChild(stickyCard);
        // Start hidden — IntersectionObserver will show it if card scrolls out of view
        pendingBar.style.display = 'none';

        cardObserver = new IntersectionObserver((entries) => {
            if (resolved) { cardObserver.disconnect(); cardObserver = null; return; }
            const visible = entries[0].isIntersecting;
            // Only show bar if it has content (guard against stale empty bar)
            pendingBar.style.display = (!visible && pendingBar.innerHTML.trim()) ? 'block' : 'none';
        }, { threshold: 0.1 });
        cardObserver.observe(historyCard);
    }

    scrollBottom();
}

/**
 * Show a context warning/compacted/overflow toast in the chat.
 * @param {'warning'|'compacted'|'overflow'} kind
 * @param {string} text
 * @param {boolean} showCompactBtn
 */
function addContextToast(kind, text, showCompactBtn) {
    const icons = { suggest: '💡', warning: '⚠️', compacted: '📦', overflow: '🔴' };
    const div = document.createElement('div');
    div.className = `context-toast ${kind}`;
    div.innerHTML = `${icons[kind] || '⚠️'} <span>${escHtml(text)}</span>`;
    if (showCompactBtn) {
        const btn = document.createElement('button');
        btn.className = 'compact-btn';
        btn.textContent = 'Compact Now';
        btn.addEventListener('click', () => {
            vscode.postMessage({ command: 'compactContext' });
            btn.disabled = true;
            btn.textContent = 'Compacting…';
        });
        div.appendChild(btn);
    }
    messagesEl.insertBefore(div, scrollBtn);
    scrollBottom();
}

/** @type {HTMLDivElement | null} */
const ctxProgressBar = /** @type {HTMLDivElement | null} */ (document.getElementById('ctx-progress-bar'));
const ctxProgressWrap = /** @type {HTMLDivElement | null} */ (document.getElementById('ctx-progress-wrap'));

/**
 * Update the running context usage indicator in the footer and progress bar.
 * @param {number} percentage
 * @param {number} [usedTokens]
 * @param {number} [totalTokens]
 */
function updateContextUsage(percentage, usedTokens, totalTokens) {
    if (!contextUsageEl) return;

    // Update slim progress bar
    if (ctxProgressBar) {
        const clamped = Math.min(100, Math.max(0, percentage));
        ctxProgressBar.style.width = `${clamped}%`;
        ctxProgressBar.className = percentage >= 99 ? 'over'
            : percentage >= 85 ? 'critical'
            : percentage >= 60 ? 'warn'
            : '';
    }
    if (ctxProgressWrap) {
        ctxProgressWrap.title = totalTokens
            ? `Context: ${Math.round(percentage)}% used (~${(usedTokens || 0).toLocaleString()} / ${totalTokens.toLocaleString()} tokens)`
            : `Context: ${Math.round(percentage)}% used`;
    }

    if (percentage <= 0) {
        contextUsageEl.textContent = '';
        contextUsageEl.className = '';
        if (compactBtnFooter) compactBtnFooter.classList.remove('visible');
        return;
    }
    const pct = Math.round(percentage);
    contextUsageEl.textContent = `${pct}% context`;
    if (percentage >= 99) {
        contextUsageEl.className = 'over';
    } else if (percentage >= 70) {
        contextUsageEl.className = 'critical';
    } else if (percentage >= 50) {
        contextUsageEl.className = 'warn';
    } else {
        contextUsageEl.className = '';
    }
    // Show compact button whenever context usage is visible
    if (compactBtnFooter) compactBtnFooter.classList.toggle('visible', pct > 0);
}

// ── Footer compact button ─────────────────────────────────────────────────────
if (compactBtnFooter) {
    compactBtnFooter.addEventListener('click', () => {
        vscode.postMessage({ command: 'compactContext' });
        compactBtnFooter.textContent = 'Compacting…';
        compactBtnFooter.disabled = true;
    });
}

// ── MCP button ────────────────────────────────────────────────────────────────
const mcpBtn = /** @type {HTMLButtonElement} */ (document.getElementById('mcp-btn'));
if (mcpBtn) {
    mcpBtn.addEventListener('click', () => {
        vscode.postMessage({ command: 'mcpStatus' });
    });
}

// ── Settings button ───────────────────────────────────────────────────────────
if (settingsBtn) {
    settingsBtn.addEventListener('click', () => {
        vscode.postMessage({ command: 'openSettings' });
    });
}

// ── Review button ─────────────────────────────────────────────────────────────
const reviewBtn = /** @type {HTMLButtonElement} */ (document.getElementById('review-btn'));
if (reviewBtn) {
    reviewBtn.addEventListener('click', () => {
        vscode.postMessage({ command: 'reviewProject' });
    });
}

// ── Mode-switch notice (native → text-mode tool calling) ─────────────────────

/** @param {string} model */
function addModeNotice(model) {
    const div = document.createElement('div');
    div.className = 'file-toast';
    div.style.cssText = 'background:rgba(229,192,123,0.08);border-color:rgba(229,192,123,0.35);color:#e5c07b;';
    div.innerHTML =
        `⚙️ <span><strong>${escHtml(model)}</strong> uses text-mode tool calling — ` +
        `remembered for future sessions.</span>`;
    messagesEl.insertBefore(div, scrollBtn);
    scrollBottom(true);
}

