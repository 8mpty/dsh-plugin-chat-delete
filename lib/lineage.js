/**
 * Lineage lookup: which sessions were started by one session.
 *
 * A root chat owns its subagent transcripts. Their directory names are their
 * own session ids, so deleting the root without them leaves unreachable logs
 * behind; deleting them first also keeps the whole operation retryable, since
 * a failure before the root is touched leaves a consistent state.
 *
 * @module dsh-plugin-chat-delete/lineage
 */

/**
 * Collect every subagent descendant of one root session, in lineage order.
 *
 * Absent session-query, or a query failure, yields no descendants rather than
 * failing the deletion: the root log still goes away, and an orphaned child
 * log is recoverable in a way a half-deleted root is not.
 *
 * @param query - session-query service, when this deployment mounts it.
 * @param sessionId - root session.
 * @returns descendant ids, parents before children, each once.
 */
export async function descendantSessionIds(query, sessionId) {
	if (typeof query?.traceSession !== "function") return [];
	let trace;
	try {
		trace = await query.traceSession(sessionId);
	} catch {
		return [];
	}
	const ids = [];
	const walk = (nodes) => {
		if (!Array.isArray(nodes)) return;
		for (const node of nodes) {
			const id = node?.session?.header?.id;
			if (typeof id !== "string" || id === sessionId || ids.includes(id)) continue;
			ids.push(id);
			walk(node.descendants);
		}
	};
	walk(trace?.descendants);
	return ids;
}
