/**
 * A collector for bookkeeping steps that must not fail the whole deletion.
 *
 * Once the log directory is gone the chat is unrecoverable, so a failing
 * cleanup step (an unpin, a schedule row, an archive write) is reported to the
 * caller as a warning instead of being thrown: throwing would tell the user
 * "delete failed" while the data is already gone.
 */
export class Warnings {
	#items = [];

	/**
	 * Run one best-effort step and record its failure instead of propagating it.
	 * @param label - short name reported when the step fails, such as `unpin`.
	 * @param step - operation to attempt.
	 * @returns true when the step succeeded.
	 */
	async run(label, step) {
		try {
			await step();
			return true;
		} catch (error) {
			this.#items.push(`${label}: ${messageOf(error)}`);
			return false;
		}
	}

	/**
	 * Record a failure that was already caught.
	 * @param label - short name reported for the failure.
	 * @param error - the caught error.
	 */
	add(label, error) {
		this.#items.push(`${label}: ${messageOf(error)}`);
	}

	/** The warnings collected so far, as a fresh array. */
	get items() {
		return [...this.#items];
	}
}

/**
 * Render any thrown value as a message.
 * @param error - caught value.
 * @returns its message, or its string form for non-errors.
 */
function messageOf(error) {
	return error instanceof Error ? error.message : String(error);
}
