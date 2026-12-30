/**
 * harness/loopGuard.ts — Pure loop-guard utilities.
 *
 * Extracted from Agent.run() as part of Phase 2.3 of the harness decomposition.
 * All functions here are pure (no `this.*`, no loop-control side effects).
 *
 * Wraps/re-exports from loopDetector.ts (ReasoningTrace, buildLoopNudge) and
 * adds inline loop-guard helpers that were previously embedded in run().
 *
 * Exports:
 *   - checkIdleTurn      — determine whether a turn was idle (no progress)
 *   - buildIdleBreakMsg  — build the break-message for idle-turn limit
 *   - buildIdleNudgeMsg  — build the nudge for idle-turn warning
 *   - isProgressTool     — returns true if a tool name counts as "real progress"
 *   - isLookupOnlyTool   — returns true if a tool is a pure read/lookup (no state change)
 *   - ReasoningTrace     — re-exported from loopDetector
 *   - buildLoopNudge     — re-exported from loopDetector
 */

export { ReasoningTrace, buildLoopNudge } from '../loopDetector';
export { resetContinuationState, updateContinuationState } from '../truncationContinuation';

// ── Progress classification ───────────────────────────────────────────────────

/**
 * Tool names that count as "real progress" for the consecutive-no-write stall counter.
 * Write/edit/command tools and active investigative tools (search, find, gather) qualify.
 */
const PROGRESS_TOOL_NAMES = new Set([
    'write_file', 'edit_file', 'edit_file_at_line',
    'run_command', 'shell_read',
    'web_search', 'web_fetch',
    'run_command_pip', 'run_command_destructive',
    // Active investigative tools — not idle read/narration
    'search_files', 'find_files', 'gather_context',
]);

/**
 * Returns true if the tool name represents meaningful forward progress
 * (i.e., a write, command, or active investigative action).
 */
export function isProgressTool(toolName: string): boolean {
    return PROGRESS_TOOL_NAMES.has(toolName);
}

/**
 * Tool names that are pure lookup/read (no state changes).
 * Used for Q&A detection: a run that only used lookup tools can be treated as
 * a complete answer rather than a mid-task pause.
 */
const LOOKUP_ONLY_TOOL_NAMES = new Set([
    'read_file', 'shell_read', 'find_files', 'search_files',
    'memory_search', 'memory_list', 'memory_tier_list', 'memory_stats',
    'web_fetch', 'web_search',
    'code_search', 'workspace_summary',
    'graph_query', 'graph_status',
]);

/**
 * Returns true if the tool is a pure lookup/read with no state changes.
 */
export function isLookupOnlyTool(toolName: string): boolean {
    return LOOKUP_ONLY_TOOL_NAMES.has(toolName);
}

// ── Idle-turn helpers ─────────────────────────────────────────────────────────

/**
 * Check whether a turn counts as idle (no meaningful progress was made).
 * A turn is idle when `_progressThisTurn` was never set — i.e., no write/edit/command
 * ran this turn.
 */
export function checkIdleTurn(progressThisTurn: boolean): boolean {
    return !progressThisTurn;
}

/**
 * Build the system message injected when the idle-turn limit is reached.
 * Caller should break the loop after injecting this.
 */
export function buildIdleBreakMsg(idleTurns: number): string {
    return `[SYSTEM: You have completed ${idleTurns} consecutive turns without making meaningful progress (no file writes, edits, or commands). You appear to be spinning. STOP researching. Either: (1) make the edit/command you have been planning, or (2) tell the user what is blocking you and ask for guidance. Do NOT search or read more files.]`;
}

/**
 * Build the system message injected as a nudge when IDLE_TURN_NUDGE threshold is crossed.
 */
export function buildIdleNudgeMsg(idleTurns: number): string {
    return `[SYSTEM: You have now spent ${idleTurns} turns without writing, editing, or running commands. You are spinning. If you have enough information, make the change NOW. If you are blocked, say so explicitly and stop searching.]`;
}

// ── Velocity check helpers ────────────────────────────────────────────────────

/** Tool names that count as "read" tools for the velocity check. */
const READ_TOOL_NAMES_FOR_VELOCITY = new Set([
    'read_file', 'shell_read', 'find_files', 'search_files',
]);

/**
 * Returns true if the velocity nudge should fire this turn.
 * Fires at turn 12 when: no edits, ≥ 6 tool calls, ≥ 4 read tool calls.
 */
export function shouldFireVelocityNudge(
    turn: number,
    editsThisRun: number,
    isSweepTask: boolean,
    toolCallsThisRun: Array<{ name: string }>,
    velocityNudgeFiredThisRun: boolean,
): boolean {
    if (turn !== 12) { return false; }
    if (editsThisRun !== 0) { return false; }
    if (isSweepTask) { return false; }
    if (toolCallsThisRun.length < 6) { return false; }
    if (velocityNudgeFiredThisRun) { return false; }
    const readToolCount = toolCallsThisRun.filter(t => READ_TOOL_NAMES_FOR_VELOCITY.has(t.name)).length;
    return readToolCount >= 4;
}

/**
 * Build the velocity nudge message (stop researching, start acting).
 */
export function buildVelocityNudgeMsg(turn: number, readToolCount: number): string {
    return `[SYSTEM: You have spent ${turn} turns reading and researching with no file changes. If this is a write/edit task, you have enough context — stop reading and make the change now. Call write_file or edit_file with your changes. If this is a pure research or Q&A task, write your answer to the user and stop.]`;
}
