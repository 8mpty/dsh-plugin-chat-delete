import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { DeleteError, ROUTE_PATH, apply, deleteSession, handle } from "../lib/index.js";

const here = dirname(fileURLToPath(import.meta.url));

/**
 * Build one isolated world: a fake session root, one directory per stored
 * Session, and fake services that record every bookkeeping call.
 * @param options - per-test fixture configuration.
 * @returns the fixture, plus a disposer that removes the temporary root.
 */
async function makeWorld(options = {}) {
	const {
		ids = [],
		liveIds = [],
		runningIds = [],
		descendants = [],
		members = new Set(ids),
		badPaths = new Map(),
		subagentIds = new Set(),
		schedules = [],
		scheduleError = false
	} = options;
	const root = await mkdtemp(join(here, "tmp-"));
	const headers = new Map();
	const paths = new Map();
	for (const id of ids) {
		const directory = join(root, "project", id);
		await mkdir(directory, { recursive: true });
		await writeFile(join(directory, "session.v4.jsonl.zstd"), "log");
		headers.set(id, { id, cwd: join(root, "project"), origin: subagentIds.has(id) ? "subagent" : undefined });
		paths.set(id, badPaths.get(id) ?? join(directory, "session.v4.jsonl.zstd"));
	}
	const calls = [];
	const events = [];
	const flushes = [];
	const deletedSchedules = [];
	const live = new Map(liveIds.map((id) => [id, { header: headers.get(id) ?? { id, cwd: join(root, "project") } }]));
	const persistence = {
		root,
		async stat(id) {
			const header = headers.get(id);
			return header === undefined ? undefined : { header };
		},
		async resolveCurrentLog(id) {
			return paths.get(id);
		}
	};
	const sessions = {
		get: (id) => live.get(id),
		async flush(session) {
			flushes.push(session.header.id);
			return true;
		}
	};
	const agents = {
		get: (id) => (runningIds.includes(id) ? { status: "running" } : undefined)
	};
	const query = {
		async traceSession(id) {
			if (id !== ids[0]) return { descendants: [] };
			return {
				descendants: descendants.map((childId) => ({ session: { header: { id: childId } }, descendants: [] }))
			};
		}
	};
	const registry = {
		list: () => [{
			sessionIds: [...members],
			async detachSession(id) {
				calls.push(["detach", id]);
				members.delete(id);
			}
		}],
		async unpinSession(id) {
			calls.push(["unpin", id]);
		},
		async unarchiveSession(id) {
			calls.push(["unarchive", id]);
		},
		async archiveSession(id, archiveOptions) {
			calls.push(["archive", id, archiveOptions?.stopActivity === true]);
		}
	};
	const services = new Map([
		["sessionPersistence", persistence],
		["sessions", sessions],
		["agents", agents],
		["sessionQuery", query],
		["workspaceRegistry", registry],
		["schedule", {
			async list(request) {
				if (scheduleError) throw new Error("schedule domain unavailable");
				return schedules.filter((task) => task.sessionId === request.sessionId).map((task) => ({ id: task.id }));
			},
			async delete(request) {
				deletedSchedules.push(request.id);
				return { id: request.id, deleted: true };
			}
		}]
	]);
	const ctx = {
		get: (name) => services.get(name),
		emit: (name, ...args) => events.push([name, ...args])
	};
	return {
		root,
		ctx,
		calls,
		events,
		flushes,
		deletedSchedules,
		paths,
		dispose: () => rm(root, { recursive: true, force: true })
	};
}

test("deletes a cold chat, forgets it everywhere, and announces the removal", async () => {
	const world = await makeWorld({ ids: ["session-cold-1"] });
	try {
		const result = await deleteSession(world.ctx, "session-cold-1");
		assert.equal(result.live, false);
		assert.deepEqual(result.warnings, []);
		assert.equal(result.removed.length, 1);
		assert.equal(existsSync(join(world.root, "project", "session-cold-1")), false);
		assert.deepEqual(world.calls, [
			["unpin", "session-cold-1"],
			["detach", "session-cold-1"],
			["unarchive", "session-cold-1"]
		]);
		assert.deepEqual(world.events, [["api-session/removed", "session-cold-1"]]);
	} finally {
		await world.dispose();
	}
});

test("removes subagent descendants first", async () => {
	const world = await makeWorld({
		ids: ["session-parent", "session-child"],
		descendants: ["session-child"]
	});
	try {
		const result = await deleteSession(world.ctx, "session-parent");
		assert.equal(result.removed.length, 2);
		assert.equal(existsSync(join(world.root, "project", "session-child")), false);
		assert.equal(existsSync(join(world.root, "project", "session-parent")), false);
	} finally {
		await world.dispose();
	}
});

test("refuses a subagent chat", async () => {
	const world = await makeWorld({ ids: ["session-sub"], subagentIds: new Set(["session-sub"]) });
	try {
		await assert.rejects(deleteSession(world.ctx, "session-sub"), (error) => {
			assert.ok(error instanceof DeleteError);
			assert.equal(error.status, 409);
			assert.equal(error.code, "subagent-session");
			return true;
		});
		assert.equal(existsSync(join(world.root, "project", "session-sub")), true);
		assert.deepEqual(world.events, []);
	} finally {
		await world.dispose();
	}
});

test("refuses a running chat and leaves it on disk", async () => {
	const world = await makeWorld({ ids: ["session-run"], liveIds: ["session-run"], runningIds: ["session-run"] });
	try {
		await assert.rejects(deleteSession(world.ctx, "session-run"), (error) => {
			assert.equal(error.code, "session-running");
			return true;
		});
		assert.equal(existsSync(join(world.root, "project", "session-run")), true);
		assert.deepEqual(world.calls, []);
	} finally {
		await world.dispose();
	}
});

test("flushes a live chat, keeps an archive entry, and removes its files", async () => {
	const world = await makeWorld({ ids: ["session-live"], liveIds: ["session-live"] });
	try {
		const result = await deleteSession(world.ctx, "session-live");
		assert.equal(result.live, true);
		assert.deepEqual(world.flushes, ["session-live"]);
		assert.equal(existsSync(join(world.root, "project", "session-live")), false);
		assert.deepEqual(world.calls, [
			["unpin", "session-live"],
			["detach", "session-live"],
			["archive", "session-live", true]
		]);
	} finally {
		await world.dispose();
	}
});

test("refuses a log path outside the session root", async () => {
	const outside = join(here, "outside", "session-escape", "session.v4.jsonl.zstd");
	await mkdir(dirname(outside), { recursive: true });
	await writeFile(outside, "log");
	const world = await makeWorld({
		ids: ["session-escape"],
		badPaths: new Map([["session-escape", outside]])
	});
	try {
		await assert.rejects(deleteSession(world.ctx, "session-escape"), (error) => {
			assert.equal(error.code, "unsafe-path");
			return true;
		});
		assert.equal(existsSync(outside), true);
	} finally {
		await world.dispose();
		await rm(join(here, "outside"), { recursive: true, force: true });
	}
});

test("accepts a live chat that never materialized a log", async () => {
	const world = await makeWorld({ liveIds: ["session-blank"] });
	world.ctx.get("sessions").get = () => ({ header: { id: "session-blank", cwd: join(world.root, "project") } });
	try {
		const result = await deleteSession(world.ctx, "session-blank");
		assert.equal(result.live, true);
		assert.deepEqual(result.removed, []);
		assert.deepEqual(world.events, [["api-session/removed", "session-blank"]]);
	} finally {
		await world.dispose();
	}
});

test("clears the chat's schedules and leaves other chats' schedules alone", async () => {
	const world = await makeWorld({
		ids: ["session-sched"],
		members: new Set(["session-sched", "session-other"]),
		schedules: [
			{ id: "sched-1", sessionId: "session-sched" },
			{ id: "sched-2", sessionId: "session-sched" },
			{ id: "sched-other", sessionId: "session-other" }
		]
	});
	try {
		const result = await deleteSession(world.ctx, "session-sched");
		assert.deepEqual(result.warnings, []);
		assert.deepEqual(world.deletedSchedules, ["sched-1", "sched-2"]);
	} finally {
		await world.dispose();
	}
});

test("a schedule failure is reported as a warning, not a failed delete", async () => {
	const world = await makeWorld({ ids: ["session-sched"], scheduleError: true });
	try {
		const result = await deleteSession(world.ctx, "session-sched");
		assert.equal(result.removed.length, 1);
		assert.equal(result.warnings.length, 1);
		assert.match(result.warnings[0], /schedule list/u);
		assert.deepEqual(world.events, [["api-session/removed", "session-sched"]]);
	} finally {
		await world.dispose();
	}
});

test("answers 404 for an unknown chat", async () => {
	const world = await makeWorld({ ids: [] });
	try {
		await assert.rejects(deleteSession(world.ctx, "session-missing"), (error) => {
			assert.equal(error.status, 404);
			return true;
		});
	} finally {
		await world.dispose();
	}
});

test("the route rejects non-POST, malformed JSON, and invalid ids", async () => {
	const world = await makeWorld({ ids: ["session-route"] });
	try {
		const get = await handle(new Request("http://host/api/session.delete", { method: "GET" }), world.ctx);
		assert.equal(get.status, 405);

		const malformed = await handle(new Request("http://host/api/session.delete", {
			method: "POST",
			body: "{"
		}), world.ctx);
		assert.equal(malformed.status, 400);
		assert.equal((await malformed.json()).error, "invalid-json");

		const invalid = await handle(new Request("http://host/api/session.delete", {
			method: "POST",
			body: JSON.stringify({ sessionId: 42 })
		}), world.ctx);
		assert.equal(invalid.status, 400);
		assert.equal((await invalid.json()).error, "invalid-session-id");

		const ok = await handle(new Request("http://host/api/session.delete", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ sessionId: "session-route" })
		}), world.ctx);
		assert.equal(ok.status, 200);
		const payload = await ok.json();
		assert.equal(payload.ok, true);
		assert.equal(payload.sessionId, "session-route");
	} finally {
		await world.dispose();
	}
});

test("apply registers the route and disposes it", async () => {
	const registered = [];
	const disposers = [];
	const ctx = {
		get: (name) => name === "connection" ? {
			fetch: {
				register(route) {
					registered.push(route);
					return async () => {};
				}
			}
		} : undefined,
		effect(fn) {
			disposers.push(fn());
		}
	};
	apply(ctx);
	assert.equal(registered.length, 1);
	assert.equal(registered[0].path, ROUTE_PATH);
	assert.deepEqual(registered[0].methods, ["POST"]);
	assert.equal(registered[0].requestBody, "buffered");
	assert.equal(disposers.length, 1);
});
