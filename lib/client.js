window.__ModuleLoader__.load({
	id: "dsh-plugin-chat-delete",
	factory: (require) => {
		"use strict";
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

		const _store = require("@deepseek-ai/dsh-client-store");
		const react_jsx_runtime = require("react/jsx-runtime");
		const react = require("react");
		const primitives = require("@deepseek-ai/dsh-client-ui-primitives");
		const DELETE_ROUTE = "api/session.delete";
		const NS = "chat-delete";

		const zh = {
			"menu.delete": "删除对话",
			"dialog.title": "永久删除这个对话？",
			"dialog.body": "会话日志、子会话日志、定时任务和工作区分组信息都会被移除，此操作无法撤销。",
			"dialog.acknowledge": "我已了解，删除后无法恢复",
			"dialog.confirm": "永久删除",
			"dialog.busy": "正在删除…",
			"dialog.cancel": "取消",
			"dialog.close": "关闭",
			"dialog.failed": "删除失败："
		};

		const en = {
			"menu.delete": "Delete chat",
			"dialog.title": "Delete this chat permanently?",
			"dialog.body": "Its session log, subagent sessions, schedules, and workspace group entry are removed. This cannot be undone.",
			"dialog.acknowledge": "I understand this cannot be undone",
			"dialog.confirm": "Delete",
			"dialog.busy": "Deleting…",
			"dialog.cancel": "Cancel",
			"dialog.close": "Close",
			"dialog.failed": "Delete failed: "
		};

		/**
		 * Stand-in for the owner-provided menu-open hook, used only if a host
		 * renders this entry outside a menu. Calling it keeps the hook order
		 * identical in both cases.
		 * @returns a closed-menu state and a no-op setter.
		 */
		function noMenuState() {
			return [false, () => {}];
		}

		/**
		 * The "Delete chat" row.
		 * @param props - session id and display title from the slot, the injected
		 *   `requestDelete`, the owner's menu-open hook, and the locale-bound `t`.
		 * @returns the row.
		 */
		function DeleteChatMenuItem(props) {
			const { sessionId, displayTitle, requestDelete, t } = props;
			const useMenuState = typeof props.useMenuOpenState === "function" ? props.useMenuOpenState : noMenuState;
			const [, setMenuOpen] = useMenuState();
			return (0, react_jsx_runtime.jsx)(primitives.MenuItemButton, {
				icon: (0, react_jsx_runtime.jsx)(primitives.IconTrashOutlineRegular, { size: 14 }),
				// The shipped primitive owns the destructive red treatment.
				danger: true,
				onSelect: () => {
					setMenuOpen(false);
					requestDelete(sessionId, typeof displayTitle === "string" ? displayTitle : "");
				},
				children: t("menu.delete")
			});
		}

		/**
		 * Name the chat and append the last failure, if any.
		 * @param pending - the request being confirmed.
		 * @param error - last failure message, or null.
		 * @param t - locale-bound translator.
		 * @returns the dialog description.
		 */
		function describeRequest(pending, error, t) {
			const subject = pending.title === pending.sessionId
				? pending.sessionId
				: `${pending.title} (${pending.sessionId})`;
			const description = `${t("dialog.body")} ${subject}`;
			return error === null ? description : `${description} ${t("dialog.failed")}${error}`;
		}

		/**
		 * The shared `shell.overlay` entry: nothing while no request is pending.
		 * @param props - the pending-request hook, both settlements, and `t`.
		 * @returns the open dialog, or null.
		 */
		function DeleteChatDialog(props) {
			const { useDeleteRequest, dismiss, confirmDelete, t } = props;
			const state = useDeleteRequest((value) => value);
			if (state.pending === null) return null;
			return (0, react_jsx_runtime.jsx)(DeleteChatConfirmation, {
				pending: state.pending,
				busy: state.busy,
				error: state.error,
				dismiss,
				confirmDelete,
				t
			}, state.pending.sessionId);
		}

		/**
		 * One request's confirmation; mounting it keyed by session id is what
		 * resets the acknowledgement checkbox for every new request.
		 * @param props - the request, its state, its settlements, and `t`.
		 * @returns the risk-confirmation dialog.
		 */
		function DeleteChatConfirmation(props) {
			const { pending, busy, error, dismiss, confirmDelete, t } = props;
			const [acknowledged, setAcknowledged] = react.useState(false);
			return (0, react_jsx_runtime.jsx)(primitives.RiskConfirmation, {
				open: true,
				title: t("dialog.title"),
				description: describeRequest(pending, error, t),
				acknowledgeLabel: t("dialog.acknowledge"),
				cancelLabel: t("dialog.cancel"),
				closeLabel: t("dialog.close"),
				confirmLabel: busy ? t("dialog.busy") : t("dialog.confirm"),
				acknowledged,
				disabled: busy,
				onAcknowledgedChange: setAcknowledged,
				onCancel: () => {
					if (!busy) dismiss();
				},
				onConfirm: () => {
					if (!busy) confirmDelete(pending.sessionId);
				}
			});
		}

		/**
		 * The one piece of state the menu row and the dialog share:
		 * `{ pending, busy, error }`, where `pending` is `{ sessionId, title }`.
		 *
		 * All three transitions live here so neither component has to know how
		 * the other behaves: `requestDelete` arms, `dismiss` forgets, and
		 * `confirmDelete` posts once and keeps the dialog open with the host's
		 * message when the host refuses.
		 *
		 * @param ctx - browser context, used to resync the session list.
		 * @returns the store and the three transitions.
		 */
		function createDeleteController(ctx) {
			const state = (0, _store.createSnapshotStore)({ pending: null, busy: false, error: null });

			const requestDelete = (sessionId, title) => {
				state.set({
					pending: { sessionId, title: title === "" ? sessionId : title },
					busy: false,
					error: null
				});
			};

			const dismiss = () => {
				if (state.getSnapshot().busy) return;
				state.set({ pending: null, busy: false, error: null });
			};

			const confirmDelete = async (sessionId) => {
				const current = state.getSnapshot();
				if (current.pending === null || current.busy) return;
				state.set({ ...current, busy: true, error: null });
				try {
					const response = await fetch(DELETE_ROUTE, {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({ sessionId }),
						credentials: "same-origin"
					});
					const payload = await response.json().catch(() => null);
					if (!response.ok) {
						const message = typeof payload?.message === "string" ? payload.message : `HTTP ${response.status}`;
						throw new Error(message);
					}
					state.set({ pending: null, busy: false, error: null });
					refreshSessionList(ctx);
				} catch (error) {
					state.set({
						pending: current.pending,
						busy: false,
						error: messageOf(error)
					});
				}
			};

			return { state, requestDelete, dismiss, confirmDelete };
		}

		/**
		 * Re-read the host's session list after a removal.
		 *
		 * The host also emits `api-session/removed`, which drops the row on its
		 * own; this covers a list that was already stale. Failure is not worth
		 * failing the deletion over, so it is logged and ignored.
		 * @param ctx - browser context.
		 */
		function refreshSessionList(ctx) {
			const sessions = ctx.get("sessions");
			if (typeof sessions?.refresh !== "function") return;
			Promise.resolve(sessions.refresh()).catch((reason) => {
				console.warn("[chat-delete] session list refresh failed:", reason);
			});
		}

		/**
		 * Render any thrown value as a message.
		 * @param error - caught value.
		 * @returns its message, or its string form for non-errors.
		 */
		function messageOf(error) {
			return error instanceof Error ? error.message : String(error);
		}

		const inject = ["slots", "locale"];

		/**
		 * Register the copy and both slot entries.
		 * @param ctx - browser context carrying `slots` and `locale`.
		 */
		function apply(ctx) {
			const controller = createDeleteController(ctx);

			ctx.effect(() => ctx.locale.register(NS, { zh, en }), "chat-delete: browser dictionaries");

			ctx.slots.inject("sidebar.workspaces.session.menu.item", () => ctx.slots.register({
				name: "sidebar.workspaces.session.menu.item",
				id: "chat-delete",
				order: 500,
				locale: NS,
				inject: () => ({ requestDelete: controller.requestDelete })
			}, DeleteChatMenuItem));

			ctx.slots.inject("shell.overlay", () => ctx.slots.register({
				name: "shell.overlay",
				id: "chat-delete-dialog",
				locale: NS,
				inject: () => ({
					hooks: { deleteRequest: controller.state },
					dismiss: controller.dismiss,
					confirmDelete: controller.confirmDelete
				})
			}, DeleteChatDialog));
		}

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
