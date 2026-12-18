/**
 * The control keys: what each one shows and what a press sends. The
 * controller owns timing, the Cycle index and settings persistence; this
 * module decides faces and talks to Herdr through the injected bridge.
 */
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename } from "node:path";

import { AppError, AppOffline } from "./app";
import type { Bridge } from "./bridge";
import { HcError } from "./hc";
import { cycleText, cycleValues, DEFAULT_KEYS, parseKeys } from "./keys";
import type { ControlFace } from "./render";
import type { Target, TargetSetting } from "./state";

export type ControlKind = "command" | "cycle" | "keys" | "newtab" | "text";

export type ControlSettings = TargetSetting & {
	command?: string;
	cwd?: string;
	index?: number;
	keys?: string;
	text?: string;
	values?: string;
};

export type ControlBridge = Pick<Bridge, "createTab" | "send" | "sendKeys">;

export type Flash = { text: string; ok: boolean };

function keysSetting(settings: ControlSettings): string {
	return settings.keys?.trim() || DEFAULT_KEYS;
}

function expandHome(path: string): string {
	return path === "~" || path.startsWith("~/") ? homedir() + path.slice(1) : path;
}

function isDirectory(path: string): boolean {
	return existsSync(path) && statSync(path).isDirectory();
}

/** The folder New Tab opens in: the chosen one, else the target's. */
export function newTabDir(settings: ControlSettings, target: Target | undefined): string {
	const chosen = settings.cwd?.trim();
	if (chosen) {
		return expandHome(chosen);
	}
	return target?.ok ? target.term.cwd : "";
}

/** What a press of a text-sending key types, or "" when unset. */
export function sendText(kind: ControlKind, settings: ControlSettings, cycleValue = ""): string {
	switch (kind) {
		case "command":
			return settings.command?.trim() ?? "";
		case "text":
			return settings.text?.trim() ?? "";
		case "cycle":
			return cycleValue ? cycleText(settings.command ?? "", cycleValue) : "";
		default:
			return "";
	}
}

/**
 * The key face. Without a target (connecting, offline, GONE, NO AGENT) the
 * face dims and the footer says why; a press then does nothing.
 */
export function controlFace(
	kind: ControlKind,
	settings: ControlSettings,
	target: Target | undefined,
	cycleIndex: number,
	unready = "",
): ControlFace {
	const dim = !target?.ok;
	const footer = target ? target.footer : unready;
	switch (kind) {
		case "command": {
			const command = settings.command?.trim();
			return command
				? { caption: "command", value: command, footer, tone: "blue", dim }
				: { caption: "command", value: "—", footer: "NOT SET", tone: "blue", dim: true };
		}
		case "text": {
			const first = (settings.text ?? "").split(/\r?\n/)[0].trim();
			return first
				? { caption: "text", value: first, footer, tone: "blue", dim }
				: { caption: "text", value: "—", footer: "NOT SET", tone: "blue", dim: true };
		}
		case "keys": {
			const parsed = parseKeys(keysSetting(settings));
			if ("error" in parsed) {
				return { caption: "keys", value: keysSetting(settings), footer, tone: "blue", dim: true, flash: { text: "BAD KEY", ok: false } };
			}
			return { caption: "keys", value: parsed.keys.join(" "), footer, tone: "blue", dim };
		}
		case "cycle": {
			const values = cycleValues(settings.values ?? "");
			const caption = settings.command?.trim() || "cycle";
			if (values.length === 0) {
				return { caption, value: "—", footer: "NOT SET", tone: "blue", dim: true };
			}
			return { caption, value: values[cycleIndex % values.length], footer, tone: "blue", dim };
		}
		case "newtab": {
			const dir = newTabDir(settings, target);
			return { caption: "NEW TERM", badge: "NEW", value: "+", footer: target?.ok && dir ? basename(dir) || dir : footer, tone: "green", dim };
		}
	}
}

/** Maps Herdr's refusals to the words a key can show. */
export function failure(err: unknown): Flash {
	if (err instanceof AppOffline) {
		return { text: "HERDR CLOSED", ok: false };
	}
	if (err instanceof AppError) {
		return { text: "FAILED", ok: false };
	}
	switch (err instanceof HcError ? err.kind : "") {
		case "blocked":
			return { text: "BLOCKED", ok: false };
		case "unavailable":
		case "status_mismatch":
			return { text: "NOT READY", ok: false };
		case "invalid_params":
			return { text: "BAD KEY", ok: false };
		case "not_found":
		case "finished":
			return { text: "GONE", ok: false };
		default:
			return { text: "FAILED", ok: false };
	}
}

/**
 * Sends one press. An agent waiting at a permission prompt gets no typed
 * text (the core refuses it too), but Send Keys still goes through so esc
 * can dismiss the prompt.
 */
export async function pressControl(
	kind: ControlKind,
	settings: ControlSettings,
	target: Extract<Target, { ok: true }>,
	bridge: ControlBridge,
	cycleValue = "",
): Promise<Flash> {
	const { term } = target;
	try {
		if (kind === "keys") {
			const parsed = parseKeys(keysSetting(settings));
			if ("error" in parsed) {
				return { text: "BAD KEY", ok: false };
			}
			await bridge.sendKeys(term.address, parsed.keys);
			return { text: "SENT", ok: true };
		}
		if (kind === "newtab") {
			const dir = newTabDir(settings, target);
			if (settings.cwd?.trim() && !isDirectory(dir)) {
				return { text: "NO SUCH DIR", ok: false };
			}
			await bridge.createTab(term.herdrSpaceId || term.spaceId, dir || undefined);
			return { text: "OPENED", ok: true };
		}
		const text = sendText(kind, settings, cycleValue);
		if (!text) {
			return { text: "NOT SET", ok: false };
		}
		if (term.status === "blocked") {
			return { text: "BLOCKED", ok: false };
		}
		await bridge.send(term.address, text);
		return { text: "SENT", ok: true };
	} catch (err) {
		return failure(err);
	}
}
