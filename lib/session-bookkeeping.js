/**
 * Durable state that still names the chat after its log is gone.
 *
 * The log directory is only part of what makes a chat visible. Three other
 * owners keep their own records, each through its own API:
 *
 *   - schedules  — a storage domain keyed by session id; left alone, a task
 *                  keeps firing at a chat that no longer exists;
 *   - workspace  — the group's ordered membership; left alone, the group keeps
 *                  a slot for a session that cannot open;
 *   - pin/archive — registry-global sets; left alone, a pinned id persists and
 *                  a deleted row never disappears from the archived view.
 *
 * Every step here is best-effort: the log is already unrecoverable, so a
 * failure is reported as a warning instead of becoming a failed deletion.
 *
 * @module dsh-plugin-chat-delete/session-bookkeeping
 */

import { serviceOf } from "./services.js";

/**
 * Delete every schedule bound to one session.
 *
 * `schedule.delete` is a pure storage deletion (no session resolution), so it
 * is safe wherever it runs in the teardown. A profile without the schedule
 * plugin simply has nothing to do here.
 *
 * @param ctx - composed host context.
 * @param sessionId - session whose schedules stop existing.
 * @param warnings - best-effort failure collector.
 */
export async function purgeSchedules(ctx, sessionId, warnings) {
	const schedule = serviceOf(ctx, "schedule");
	if (typeof schedule?.list !== "function" || typeof schedule?.delete !== "function") return;

	let tasks;
	try {
		tasks = await schedule.list({ sessionId });
	} catch (error) {
		warnings.add("schedule list", error);
		return;
	}
	for (const task of Array.isArray(tasks) ? tasks : []) {
		await warnings.run(`schedule ${String(task.id)}`, () => schedule.delete({ sessionId, id: task.id }));
	}
}

/**
 * Drop the chat from durable workspace bookkeeping.
 *
 * A cold chat can never be shown again, so its pin and archive entries are
 * dead weight and are removed. A still-live chat is the reverse case: its
 * in-memory session survives until the process exits, so it is pinned off and
 * archived instead — the archive set both hides the row and blocks further
 * model steps, which is the closest a plugin can get to closing a live agent
 * without private lifecycle access.
 *
 * @param ctx - composed host context.
 * @param sessionId - session being removed.
 * @param options.keepArchived - true for a still-live session.
 * @param warnings - best-effort failure collector.
 */
export async function forgetSession(ctx, sessionId, { keepArchived }, warnings) {
	const registry = serviceOf(ctx, "workspaceRegistry");
	if (registry === undefined) return;

	await warnings.run("unpin", () => registry.unpinSession(sessionId));
	for (const workspace of registry.list()) {
		if (!workspace.sessionIds.includes(sessionId)) continue;
		await warnings.run("detach", () => workspace.detachSession(sessionId));
	}
	if (keepArchived) {
		await warnings.run("archive", () => registry.archiveSession(sessionId, { stopActivity: true }));
	} else {
		await warnings.run("unarchive", () => registry.unarchiveSession(sessionId));
	}
}
