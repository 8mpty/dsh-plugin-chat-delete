/**
 * dsh-plugin-chat-delete — host half and package entry.
 *
 * Adds `POST /api/session.delete`, which permanently removes one chat. The
 * browser half ([`../client.js`](../client.js)) adds the row menu entry and
 * the confirmation dialog that call it.
 *
 * Reading order for the host half:
 *
 *   index.js            this file: plugin shape and route registration
 *   route.js            HTTP in/out, body validation, error mapping
 *   delete-session.js   the deletion as a named sequence, plus its refusals
 *   session-artifacts.js find the chat's files and prove they are its own
 *   session-bookkeeping.js schedules, workspace membership, pin/archive sets
 *   lineage.js          subagent descendants of the chat
 *   warnings.js         best-effort cleanup that must not fail a delete
 *   services.js         optional service lookup
 *   errors.js           the one deliberate failure type
 *
 * Two design constraints shape all of it. First, the package imports only Node
 * builtins, because a plugin that installs with no dependency tree cannot break
 * on a version mismatch. Second, every durable owner keeps its own API: this
 * plugin never edits another component's storage, it asks that owner to change
 * it (workspace registry, schedule service, session store).
 *
 * @module dsh-plugin-chat-delete
 */

import { deleteSession } from "./delete-session.js";
import { DeleteError } from "./errors.js";
import { handleDeleteRequest, ROUTE_PATH } from "./route.js";
import { serviceOf } from "./services.js";

export const name = "chat-delete";

export const inject = ["connection"];

export { DeleteError, ROUTE_PATH, deleteSession };

export { handleDeleteRequest as handle };

/**
 * Mount the delete route.
 *
 * Without a connection service there is no HTTP surface to attach to, and the
 * plugin stays inert rather than failing the profile (a headless deployment
 * loads the same package).
 *
 * @param ctx - host context carrying `connection`.
 */
export function apply(ctx) {
	const connection = serviceOf(ctx, "connection");
	if (connection === undefined || typeof connection?.fetch?.register !== "function") return;

	ctx.effect(() => {
		const unregister = connection.fetch.register({
			path: ROUTE_PATH,
			methods: ["POST"],
			requestBody: "buffered",
			fetch: (request) => handleDeleteRequest(request, ctx)
		});
		return () => unregister();
	}, "chat-delete: session delete route");
}
