/**
 * The deletion itself, written as the sequence it is.
 *
 * Read top to bottom, `deleteSession` is the contract:
 *
 *   inspect → flush → remove files → clear schedules → forget bookkeeping → announce
 *
 * Each step is one function with one reason to fail, so the refusals stay
 * where a reader looks for them and every failure mode names itself.
 *
 * @module dsh-plugin-chat-delete/delete-session
 */

import { DeleteError } from "./errors.js";
import { descendantSessionIds } from "./lineage.js";
import { removeSessionArtifacts } from "./session-artifacts.js";
import { forgetSession, purgeSchedules } from "./session-bookkeeping.js";
import { serviceOf } from "./services.js";
import { Warnings } from "./warnings.js";

/**
 * Permanently delete one chat: its log(s), its schedules, and every durable
 * record that would otherwise keep naming it.
 *
 * @param ctx - composed host context.
 * @param sessionId - session to delete.
 * @returns `{ sessionId, live, removed, warnings }`:
 *   `removed` lists deleted directories (descendants first), and `warnings`
 *   lists best-effort steps that failed after the log was already gone.
 * @throws {DeleteError} for every refusal or unsafe condition, before or
 *   during file removal.
 */
export async function deleteSession(ctx, sessionId) {
	const target = await inspectTarget(ctx, sessionId);

	await settleLiveSession(target);

	const warnings = new Warnings();
	const removed = await removeArtifacts(ctx, target, warnings);

	await purgeSchedules(ctx, target.id, warnings);
	await forgetSession(ctx, target.id, { keepArchived: target.session !== undefined }, warnings);

	ctx.emit("api-session/removed", target.id);

	return {
		sessionId: target.id,
		live: target.session !== undefined,
		removed,
		warnings: warnings.items
	};
}

/**
 * Resolve the chat and refuse the cases a plugin must not delete.
 *
 * @param ctx - composed host context.
 * @param sessionId - requested session.
 * @returns the resolved target: identity, header, live session (if any), and
 *   the services the later steps need.
 * @throws {DeleteError} when persistence is missing, the chat is unknown, it
 *   is a subagent transcript, or it is running right now.
 */
async function inspectTarget(ctx, sessionId) {
	const persistence = serviceOf(ctx, "sessionPersistence");
	if (persistence === undefined) {
		throw new DeleteError(503, "persistence-unavailable", "session persistence is not mounted in this profile");
	}

	const sessions = serviceOf(ctx, "sessions");
	const session = sessions?.get?.(sessionId);
	const header = session?.header ?? (await persistence.stat(sessionId))?.header;
	if (header === undefined) {
		throw new DeleteError(404, "not-found", `session "${sessionId}" was not found`);
	}

	if (header.origin === "subagent") {
		throw new DeleteError(409, "subagent-session", "a subagent Session is owned by its lineage; delete the Session that started it");
	}

	if (serviceOf(ctx, "agents")?.get?.(sessionId)?.status === "running") {
		throw new DeleteError(409, "session-running", "this chat is running; stop it before deleting it");
	}

	return { id: sessionId, header, session, persistence, sessions };
}

/**
 * Make a live session's log durable before its directory disappears.
 *
 * Buffered events flushed after the removal would recreate a directory for a
 * chat the user just deleted; flushing first leaves nothing pending to land.
 *
 * @param target - the resolved deletion target.
 */
async function settleLiveSession(target) {
	if (target.session === undefined) return;
	if (typeof target.sessions?.flush === "function") await target.sessions.flush(target.session);
}

/**
 * Remove the chat's own directory and those of its subagent descendants.
 *
 * Descendants go first so a failure there aborts before the root is touched:
 * the operation stays retryable and never leaves a half-deleted tree.
 *
 * @param ctx - composed host context.
 * @param target - the resolved deletion target.
 * @param warnings - best-effort failure collector for descendant cleanup.
 * @returns every directory that was removed, descendants first.
 * @throws {DeleteError} `unsupported-backend` when a cold chat's path cannot
 *   be resolved at all.
 */
async function removeArtifacts(ctx, target, warnings) {
	const removed = [];

	for (const id of await descendantSessionIds(serviceOf(ctx, "sessionQuery"), target.id)) {
		await warnings.run(`subagent ${id}`, async () => {
			const directory = await removeSessionArtifacts(target.persistence, id);
			if (directory !== undefined) removed.push(directory);
		});
	}

	const rootDirectory = await removeSessionArtifacts(target.persistence, target.id);
	if (rootDirectory !== undefined) {
		removed.push(rootDirectory);
		return removed;
	}

	if (target.session === undefined) {
		throw new DeleteError(409, "unsupported-backend", "this persistence backend does not expose Session artifact paths");
	}
	return removed;
}
