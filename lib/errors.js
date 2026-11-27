export class DeleteError extends Error {
	/**
	 * @param status - HTTP status the route answers with.
	 * @param code - stable machine-readable reason, such as `not-found` or `session-running`.
	 * @param message - human-readable explanation, shown to the user as-is.
	 */
	constructor(status, code, message) {
		super(message);
		this.name = "DeleteError";
		this.status = status;
		this.code = code;
	}
}
