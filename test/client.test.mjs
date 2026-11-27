import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

/**
 * Execute the browser bundle under a fake module loader and hand its factory
 * minimal stand-ins for the baseline modules it requests. The bundle is
 * evaluated per call (rather than imported once) so each test gets a fresh
 * plugin instance.
 * @returns the plugin exports produced inside the factory.
 */
async function loadClientBundle() {
	const registration = { id: undefined, factory: undefined };
	const window = {
		__ModuleLoader__: {
			load(entry) {
				registration.id = entry.id;
				registration.factory = entry.factory;
			}
		}
	};
	globalThis.window = window;
	globalThis.document = {
		querySelector: () => null,
		createElement: () => ({ dataset: {}, textContent: "" }),
		head: { appendChild() {} }
	};
	const source = await readFile(new URL("../lib/client.js", import.meta.url), "utf8");
	new Function("window", source)(window);
	assert.equal(registration.id, "dsh-plugin-chat-delete");
	const requireStub = (specifier) => {
		if (specifier === "@deepseek-ai/dsh-client-store") return { createSnapshotStore };
		if (specifier === "react") return { useState: (initial) => [initial, () => {}] };
		if (specifier === "react/jsx-runtime") {
			return {
				jsx: (type, props) => ({ type, props }),
				jsxs: (type, props) => ({ type, props })
			};
		}
		if (specifier === "@deepseek-ai/dsh-client-ui-primitives") {
			return new Proxy({}, { get: (_target, key) => () => ({ type: String(key), props: {} }) });
		}
		throw new Error(`unexpected require: ${specifier}`);
	};
	const exports = registration.factory(requireStub);
	return exports;
}

/** A minimal snapshot store with the shape the bundle uses. */
function createSnapshotStore(initial) {
	let value = initial;
	const listeners = new Set();
	return {
		getSnapshot: () => value,
		subscribe(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		set(next) {
			value = next;
			for (const listener of listeners) listener();
		}
	};
}

/**
 * Record the slot and locale contributions a plugin makes.
 * @returns the fake context plus its recorded contributions.
 */
function makeContext() {
	const slots = [];
	const locales = [];
	const effects = [];
	const refreshes = [];
	const ctx = {
		effect(fn) {
			effects.push(fn());
		},
		locale: {
			register(namespace, dictionaries) {
				locales.push({ namespace, dictionaries });
			}
		},
		slots: {
			inject(name, register) {
				register();
			},
			register(options, component) {
				slots.push({ options, component });
			}
		},
		get(name) {
			return name === "sessions" ? {
				async refresh() {
					refreshes.push(true);
				}
			} : undefined;
		}
	};
	return { ctx, slots, locales, effects, refreshes };
}

test("the browser half registers a destructive menu row and one overlay", async () => {
	const exports = await loadClientBundle();
	assert.equal(typeof exports.apply, "function");
	assert.deepEqual(exports.inject, ["slots", "locale"]);

	const { ctx, slots, locales } = makeContext();
	exports.apply(ctx);

	assert.deepEqual(slots.map((entry) => entry.options.name), [
		"sidebar.workspaces.session.menu.item",
		"shell.overlay"
	]);
	const [menu, overlay] = slots;
	assert.equal(menu.options.id, "chat-delete");
	assert.equal(menu.options.order, 500);
	assert.equal(menu.options.locale, "chat-delete");
	assert.equal(typeof menu.component, "function");
	assert.equal(overlay.options.id, "chat-delete-dialog");
	assert.equal(locales.length, 1);
	assert.equal(locales[0].namespace, "chat-delete");
	assert.ok(locales[0].dictionaries.en["menu.delete"] === "Delete chat");
	assert.ok(locales[0].dictionaries.zh["menu.delete"] === "删除对话");
});

test("request, dismissal, and confirmation share one state machine", async () => {
	const exports = await loadClientBundle();
	const { ctx, slots, refreshes } = makeContext();
	exports.apply(ctx);
	const [, overlay] = slots;

	const menuShare = slots[0].options.inject();
	const overlayShare = overlay.options.inject();
	const store = overlayShare.hooks.deleteRequest;
	assert.equal(store.getSnapshot().pending, null);

	menuShare.requestDelete("session-1", "Fix the build");
	assert.deepEqual(store.getSnapshot().pending, { sessionId: "session-1", title: "Fix the build" });

	overlayShare.dismiss();
	assert.equal(store.getSnapshot().pending, null);

	menuShare.requestDelete("session-1", "");
	assert.equal(store.getSnapshot().pending.title, "session-1");

	const requests = [];
	globalThis.fetch = async (url, init) => {
		requests.push({ url, init });
		return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
	};
	await overlayShare.confirmDelete("session-1");
	assert.equal(requests.length, 1);
	assert.equal(requests[0].url, "api/session.delete");
	assert.equal(requests[0].init.method, "POST");
	assert.deepEqual(JSON.parse(requests[0].init.body), { sessionId: "session-1" });
	assert.equal(store.getSnapshot().pending, null);
	assert.equal(refreshes.length, 1);
});

test("a rejected deletion keeps the dialog open with the host message", async () => {
	const exports = await loadClientBundle();
	const { ctx, slots } = makeContext();
	exports.apply(ctx);
	const menuShare = slots[0].options.inject();
	const overlayShare = slots[1].options.inject();
	const store = overlayShare.hooks.deleteRequest;

	menuShare.requestDelete("session-2", "Half-written chat");
	globalThis.fetch = async () => new Response(JSON.stringify({ error: "session-running", message: "this chat is running; stop it before deleting it" }), {
		status: 409,
		headers: { "content-type": "application/json" }
	});
	await overlayShare.confirmDelete("session-2");
	const state = store.getSnapshot();
	assert.equal(state.busy, false);
	assert.equal(state.pending.sessionId, "session-2");
	assert.match(state.error, /stop it before deleting/u);
});
