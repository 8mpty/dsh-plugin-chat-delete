/**
 * Filesystem side of a deletion: find the chat's artifacts, prove they are the
 * chat's own, then remove them.
 *
 * Nothing here knows the storage layout. The mounted persistence backend
 * reports where a session lives (`resolveCurrentLog`), because that mapping
 * belongs to the backend and changes with it. The three proofs below are what
 * makes acting on that answer safe:
 *
 *   1. the artifact is a session log file, not some other document;
 *   2. its directory sits under the backend's configured root, so a wrong or
 *      hostile answer cannot point at `C:\Windows`;
 *   3. for an ordinary `session-…` id, the directory is named after that id,
 *      so one chat can never resolve onto another chat's directory.
 *
 * @module dsh-plugin-chat-delete/session-artifacts
 */

import { rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, relative, resolve } from "node:path";

import { DeleteError } from "./errors.js";

/** One stored session log filename: `session.jsonl`, `session.v3.jsonl.zstd`, … */
const LOG_FILENAME = /^session(?:\.v\d+)?\.jsonl(?:\.zstd)?$/u;

/** Ids made only of safe path characters are expected to name their own directory. */
const PLAIN_SEGMENT = /^[A-Za-z0-9_-]+$/u;

/**
 * Ask the mounted backend for one session's current log path.
 *
 * The public JSONL service answers directly; another backend is reached
 * through a read handle's storage face. A backend answering neither yields
 * `undefined` — the caller reports that as unsupported rather than guessing a
 * path that might belong to something else.
 *
 * @param persistence - mounted session-persistence service.
 * @param sessionId - session to locate.
 * @returns the current log path, or undefined when nothing is stored on disk.
 */
async function resolveLogPath(persistence, sessionId) {
	if (typeof persistence?.resolveCurrentLog === "function") {
		const logPath = await persistence.resolveCurrentLog(sessionId);
		return typeof logPath === "string" && logPath !== "" ? logPath : undefined;
	}
	if (typeof persistence?.open !== "function") return undefined;
	let handle;
	try {
		handle = await persistence.open(sessionId, "read");
	} catch {
		return undefined;
	}
	try {
		const storage = handle?.storage;
		if (typeof storage?.resolveCurrentLog !== "function") return undefined;
		const logPath = await storage.resolveCurrentLog(sessionId);
		return typeof logPath === "string" && logPath !== "" ? logPath : undefined;
	} finally {
		await handle?.close?.().catch(() => {});
	}
}

/**
 * Prove one artifact may be removed. See the three proofs in the module note.
 *
 * @param persistence - mounted persistence backend, for its configured `root`.
 * @param logPath - artifact path the backend reported.
 * @param sessionId - session whose artifacts are about to be removed.
 * @throws {DeleteError} `unsafe-artifact` or `unsafe-path` when a proof fails.
 */
export function assertDeletableArtifact(persistence, logPath, sessionId) {
	if (!LOG_FILENAME.test(basename(logPath))) {
		throw new DeleteError(500, "unsafe-artifact", `refusing to delete a non-session artifact "${basename(logPath)}"`);
	}
	const directory = resolve(dirname(logPath));
	const root = typeof persistence?.root === "string" ? resolve(persistence.root) : undefined;
	if (root !== undefined) {
		const inside = relative(root, directory);
		if (inside === "" || inside.startsWith("..") || isAbsolute(inside)) {
			throw new DeleteError(500, "unsafe-path", `refusing to delete "${directory}" outside the session root`);
		}
	}
	if (PLAIN_SEGMENT.test(sessionId) && basename(directory) !== sessionId) {
		throw new DeleteError(500, "unsafe-path", `refusing to delete "${directory}": it is not the Session's own directory`);
	}
}

/**
 * Remove one session's artifact directory, after proving it may be removed.
 *
 * The directory is removed rather than just the log file: whatever else the
 * backend keeps beside that log (lock files, staging files) describes the same
 * chat and would otherwise be orphaned.
 *
 * @param persistence - mounted persistence backend.
 * @param sessionId - session to remove from disk.
 * @returns the removed directory, or undefined when the backend stores nothing.
 * @throws {DeleteError} when the resolved artifact is unsafe.
 */
export async function removeSessionArtifacts(persistence, sessionId) {
	const logPath = await resolveLogPath(persistence, sessionId);
	if (logPath === undefined) return undefined;
	assertDeletableArtifact(persistence, logPath, sessionId);
	const directory = dirname(logPath);
	await rm(directory, { recursive: true, force: true });
	return directory;
}
