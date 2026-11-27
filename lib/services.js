/**
 * Read one optional service from the composed host context.
 *
 * Services are looked up rather than injected so a profile that omits one
 * capability (schedules, session search, a workspace registry) degrades to a
 * narrower deletion instead of refusing to load. A disposed context can make
 * `ctx.get` throw, and that must not turn an optional capability into a crash.
 *
 * @param ctx - composed host context.
 * @param serviceName - service key, for example `sessionPersistence`.
 * @returns the service, or undefined when this deployment does not mount it.
 */
export function serviceOf(ctx, serviceName) {
	try {
		return ctx.get(serviceName);
	} catch {
		return undefined;
	}
}
