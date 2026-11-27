/**
 * HTTP edge of the plugin: one authenticated route.
 *
 * The route is registered on the connection's Fetch registry, which is the
 * same carrier and the same Host/Origin + browser-auth policy the rest of the
 * GUI uses. That means this handler only has to translate between HTTP and
 * `deleteSession`, and to keep the browser's error text worth showing.
 *
 * @module dsh-plugin-chat-delete/route
 */

import { deleteSession } from "./delete-session.js";
import { DeleteError } from "./errors.js";

export const ROUTE_PATH = "/api/session.delete";

/**
 * Handle one `POST /api/session.delete`.
 *
 * @param request - incoming Fetch request.
 * @param ctx - composed host context.
 * @returns `200 { ok, sessionId, live, removed, warnings }`, or a JSON error
 *   with the status the failure names.
 */
export async function handleDeleteRequest(request, ctx) {
	if (request.method !== "POST") return jsonResponse(405, { error: "method-not-allowed" });
	try {
		const sessionId = await readSessionId(request);
		return jsonResponse(200, { ok: true, ...(await deleteSession(ctx, sessionId)) });
	} catch (error) {
		if (error instanceof DeleteError) {
			return jsonResponse(error.status, { error: error.code, message: error.message });
		}
		return jsonResponse(500, { error: "internal", message: messageOf(error) });
	}
}

/**
 * Answer one request as JSON.
 * @param status - HTTP status.
 * @param body - JSON-serializable payload.
 * @returns the response.
 */
function jsonResponse(status, body) {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			"content-type": "application/json; charset=utf-8",
			"cache-control": "no-store"
		}
	});
}

/**
 * Read the requested session id from the JSON body.
 *
 * Only shape is validated here. Whether the id exists, and whether it may be
 * deleted, is decided in `inspectTarget` against real state.
 *
 * @param request - incoming request.
 * @returns the requested session id.
 * @throws {DeleteError} `invalid-json`, `invalid-body`, or `invalid-session-id`.
 */
async function readSessionId(request) {
	let body;
	try {
		body = await request.json();
	} catch {
		throw new DeleteError(400, "invalid-json", "request body must be a JSON object");
	}
	if (typeof body !== "object" || body === null || Array.isArray(body)) {
		throw new DeleteError(400, "invalid-body", "request body must be a JSON object");
	}
	const sessionId = body.sessionId;
	if (typeof sessionId !== "string" || sessionId === "" || sessionId.length > 512) {
		throw new DeleteError(400, "invalid-session-id", "sessionId must be a non-empty string");
	}
	return sessionId;
}

/**
 * Render any thrown value as a message.
 * @param error - caught value.
 * @returns its message, or its string form for non-errors.
 */
function messageOf(error) {
	return error instanceof Error ? error.message : String(error);
}
