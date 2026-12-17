/**
 * The deck's view of a Herdr session, built from three sources:
 *
 * - herdr-core's terminals: status, turn, title, folder and labels. The app
 *   labels every terminal it shows with `herdr.space`, `herdr.tab`,
 *   `where` ("Space / Tab") and `herdr.seen` (the last turn the person
 *   looked at).
 * - the app's layout document (`herdr-app` in the core's doc store): space
 *   and tab names and their order.
 * - the app window's status: which space, tab and terminal are focused
 *   (absent while the window is closed).
 */
import type { AppStatus } from "./app";
import type { HcTerminal } from "./hc";

/** A terminal the app shows in a pane: an agent, or a plain shell. */
export type Term = {
	address: string;
	/** Remote machine prefix before "/" in address, or "" for local. */
	machine: string;
	/** Parent terminal address when spawned as a sub-agent/sub-tab, else null. */
	parentAddress: string | null;
	/** True when this terminal is a sub-tab/child of another live agent on the deck. */
	isSubTab: boolean;
	spaceId: string;
	/** Underlying Herdr space ID (for tab.new), if known. */
	herdrSpaceId: string;
	spaceName: string;
	tabId: string;
	tabName: string;
	/** Name shown on keys: the tab name, numbered when a tab holds several agents. */
	name: string;
	/** Custom tab/worker role name (e.g. MAIN, sub-se, qa-audit), or "" when none was set. */
	roleName: string;
	/** Short agent type label (OMP, AGY, CLAUDE, CODEX, etc.). */
	appLabel: string;
	/** "Space / Tab", as Herdr labels the terminal. */
	where: string;
	/** Its window title, e.g. the agent's session name. */
	title: string;
	/** Where it works now: the foreground program's folder. */
	cwd: string;
	/** The status word, or null for a plain shell (or an agent that exited). */
	status: string | null;
	app: string;
	/** permission, question or auth when a blocked agent said which. */
	kind: string;
	msg: string;
	progress: number | null;
	turn: number;
	seen: number;
	/** The space's colour in Herdr, when known. */
	spaceColor?: string;
	/** Live sub-agents (including hidden sub-tabs) still working under this parent. */
	subagents: number;
	/** True when any live descendant sub-agent is blocked or in error state. */
	subagentAlert?: boolean;
	/** Count of live descendant sub-agents with unseen finished turns. */
	subagentUnseen?: number;
	/** Position in Herdr's own order: spaces, then tabs, then panes. */
	order: number;
};

/** A scope (machine × folder) and its EVA accent colour. */
export type Space = { id: string; name: string; machine?: string; folder?: string; color?: string };

/**
 * Herdr's space colour names, resolved the way its own space list does
 * (mods/spaces): a picked colour is stored as #rrggbb, the rest by name.
 */
const SPACE_MARKS: Record<string, string> = {
	ansi1: "#d9649a",
	ansi2: "#3fae6a",
	ansi3: "#e3814f",
	ansi4: "#5b8def",
	ansi5: "#8b7cf6",
	ansi6: "#22a99a",
};

export function spaceColor(value: string | undefined): string | undefined {
	if (!value) {
		return undefined;
	}
	return /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : SPACE_MARKS[value];
}

/** What the window shows, and whether Herdr is the app in front (true when unknown). */
export type Focus = { space: string | null; tab: string | null; terminal: string | null; front: boolean };

export type Snapshot = {
	/** Terminals that report an agent status, in Herdr's order. */
	agents: Term[];
	/** Every terminal shown in a pane, agents and shells alike. */
	terms: Term[];
	spaces: Space[];
	/** null while the app window is closed. */
	focus: Focus | null;
};

/** The parts of the app's layout document the deck reads. */
export type LayoutDoc = {
	spaces?: {
		id: string;
		name?: string;
		folder?: string;
		tabs?: { id: string; name?: string; root?: LayoutNode }[];
	}[];
};

type LayoutNode = { content?: { terminal?: string }; children?: LayoutNode[] };

function paneTerminals(node: LayoutNode | undefined, out: string[] = []): string[] {
	if (!node) {
		return out;
	}
	if (node.content?.terminal) {
		out.push(node.content.terminal);
	}
	for (const child of node.children ?? []) {
		paneTerminals(child, out);
	}
	return out;
}

/** Claude Code / OMP prefix their titles with a spinner, π:, or NerdFont PUA glyph. */
export function cleanTitle(title: string): string {
	return title
		.replace(/^[^\p{L}\p{N}]+/u, "")
		.replace(/^π:\s*[^\p{L}\p{N}]*/u, "")
		.replace(/[\uE000-\uF8FF\u{F0000}-\u{10FFFF}]/gu, "")
		.replace(/\s+/g, " ")
		.trim();
}

/** Parse Herdr base-36 terminal IDs (e.g. t79=261, t7g=268, t7j=271, t83=291, t8v=319). */
function terminalSeq(address: string): number {
	const slash = address.lastIndexOf("/");
	const local = slash >= 0 ? address.slice(slash + 1) : address;
	const m = /^t([0-9a-z]+)$/i.exec(local);
	return m ? Number.parseInt(m[1], 36) : Number.MAX_SAFE_INTEGER;
}

function compareTerms(a: Term, b: Term): number {
	return (
		a.order - b.order ||
		a.machine.localeCompare(b.machine) ||
		terminalSeq(a.address) - terminalSeq(b.address) ||
		a.address.localeCompare(b.address)
	);
}

/** Deterministic hierarchical order: every parent immediately followed by its children. */
function orderHierarchy(list: Term[]): Term[] {
	const byAddress = new Map(list.map((term) => [term.address, term]));
	const children = new Map<string, Term[]>();
	const roots: Term[] = [];
	for (const term of list) {
		if (term.parentAddress && byAddress.has(term.parentAddress) && term.parentAddress !== term.address) {
			const group = children.get(term.parentAddress) ?? [];
			group.push(term);
			children.set(term.parentAddress, group);
		} else {
			roots.push(term);
		}
	}
	roots.sort(compareTerms);
	for (const group of children.values()) {
		group.sort(compareTerms);
	}
	const out: Term[] = [];
	const seen = new Set<string>();
	const visit = (term: Term) => {
		if (seen.has(term.address)) {
			return;
		}
		seen.add(term.address);
		out.push(term);
		for (const child of children.get(term.address) ?? []) {
			visit(child);
		}
	};
	for (const root of roots) {
		visit(root);
	}
	for (const term of list) {
		visit(term);
	}
	return out;
}

function folderLabel(folder: string | undefined): string {
	if (!folder) {
		return "";
	}
	const trimmed = folder.replace(/[/\\]+$/, "");
	if (/^\/(Users|home)\/[^/]+$/.test(trimmed)) {
		return "~";
	}
	const idx = trimmed.lastIndexOf("/");
	return idx >= 0 ? trimmed.slice(idx + 1) : trimmed;
}

function machineOf(address: string): string {
	const slash = address.indexOf("/");
	return slash > 0 ? address.slice(0, slash) : "";
}

function shortApp(app: string): string {
	const low = app.toLowerCase();
	if (low === "antigravity") return "AGY";
	if (low === "claude" || low === "claude-code") return "CLAUDE";
	if (low === "codex") return "CODEX";
	if (low === "omp") return "OMP";
	return app ? app.toUpperCase() : "AGENT";
}

type TabInfo = { spaceId: string; spaceName: string; tabName: string; order: number; panes: string[] };

function tabIndex(doc: LayoutDoc | null): { tabs: Map<string, TabInfo>; spaces: Space[] } {
	const tabs = new Map<string, TabInfo>();
	const spaces: Space[] = [];
	let order = 0;
	for (const space of doc?.spaces ?? []) {
		const spaceName = space.name?.trim() || folderLabel(space.folder) || "Space";
		spaces.push({ id: space.id, name: spaceName });
		for (const tab of space.tabs ?? []) {
			tabs.set(tab.id, {
				spaceId: space.id,
				spaceName,
				tabName: tab.name?.trim() || "",
				order: order++,
				panes: paneTerminals(tab.root),
			});
		}
	}
	return { tabs, spaces };
}

/** Falls back to the `where` label when the layout doc does not know a tab yet. */
function fromWhere(where: string): { spaceName: string; tabName: string } {
	const cut = where.indexOf(" / ");
	return cut >= 0 ? { spaceName: where.slice(0, cut).trim(), tabName: where.slice(cut + 3).trim() } : { spaceName: where.trim(), tabName: "" };
}

/** colors: the app's `space.colors` map, space id to colour name or #rrggbb. */
export function buildSnapshot(
	terminals: HcTerminal[],
	doc: LayoutDoc | null,
	status: (AppStatus & { front?: boolean | null }) | null,
	colors: Record<string, string> = {},
): Snapshot {
	const { tabs, spaces } = tabIndex(doc);
	const live = terminals.filter((term) => term.state === "live");
	const liveAgentAddresses = new Set(live.filter((t) => t.status?.state).map((t) => t.address));

	// Bubble working, blocked/error alerts, and unseen finished turns up the full ancestor chain
	// so root keys in ALL SPACES reflect every nested sub-agent below them.
	const liveByAddress = new Map(live.map((t) => [t.address, t]));
	const working = new Map<string, number>();
	const alerting = new Set<string>();
	const unseenChildren = new Map<string, number>();
	for (const term of live) {
		if (!term.parent) {
			continue;
		}
		const st = term.status?.state;
		const turn = term.turn ?? 0;
		const seen = Number(term.labels?.["herdr.seen"]) || 0;
		const isUnseen = Boolean(st && st !== "working" && st !== "blocked" && st !== "error" && turn > seen);
		let cur: string | null | undefined = term.parent;
		const visited = new Set<string>([term.address]);
		while (cur && !visited.has(cur)) {
			visited.add(cur);
			if (st === "working") {
				working.set(cur, (working.get(cur) ?? 0) + 1);
			}
			if (st === "blocked" || st === "error") {
				alerting.add(cur);
			}
			if (isUnseen) {
				unseenChildren.set(cur, (unseenChildren.get(cur) ?? 0) + 1);
			}
			cur = liveByAddress.get(cur)?.parent;
		}
	}

	const terms: Term[] = [];
	const spaceMeta = new Map<string, Space>();

	for (const term of live) {
		const labels = term.labels ?? {};
		const rawTabId = labels["herdr.tab"];
		const isAgent = Boolean(term.status?.state);
		// Include every tabbed terminal AND every live agent across local + remote machines
		// (even remote/spawned agents that have no herdr.tab label, e.g. remote/t1p).
		if (!rawTabId && !isAgent) {
			continue;
		}
		const machine = machineOf(term.address);
		const where = labels.where ?? "";
		const parsedWhere = fromWhere(where);
		const tab = rawTabId ? tabs.get(rawTabId) : undefined;
		const cwd = term.foreground?.cwd || term.cwd || "";
		const herdrSpaceId = tab?.spaceId || labels["herdr.space"] || "";

		// Group scopes strictly by machine × folder.
		const folder =
			folderLabel(cwd) ||
			(tab?.spaceName && tab.spaceName !== "Space" ? tab.spaceName : "") ||
			parsedWhere.spaceName ||
			machine ||
			"root";
		const spaceId = `mf:${machine || "local"}:${folder.toLowerCase()}`;
		const spaceName = folder;
		const color = spaceColor(colors[herdrSpaceId]);
		if (!spaceMeta.has(spaceId)) {
			spaceMeta.set(spaceId, { id: spaceId, name: folder, machine, folder, color });
		} else if (color && !spaceMeta.get(spaceId)?.color) {
			spaceMeta.get(spaceId)!.color = color;
		}

		const tabId = rawTabId || `agent:${term.address}`;
		const roleName =
			(tab?.tabName && tab.tabName !== "Tab" ? tab.tabName : "") ||
			term.name?.trim() ||
			(parsedWhere.tabName && parsedWhere.tabName !== "1" ? parsedWhere.tabName : "");
		const appLabel = isAgent ? shortApp(term.status?.app ?? "") : "SHELL";
		const rawTabName = roleName || (isAgent ? appLabel : parsedWhere.tabName || "SHELL");

		const pane = tab ? tab.panes.indexOf(term.address) : -1;
		const parentAddress = term.parent ?? null;
		const isSubTab = Boolean(parentAddress && liveAgentAddresses.has(parentAddress));
		// Keep local/doc-ordered terminals first, then remote terminals ordered by machine & base-36 seq.
		const baseOrder = tab ? tab.order : machine ? 500_000 : 100_000;

		terms.push({
			address: term.address,
			machine,
			parentAddress,
			isSubTab,
			spaceId,
			herdrSpaceId,
			spaceName,
			spaceColor: color,
			tabId,
			tabName: rawTabName,
			name: rawTabName,
			roleName,
			appLabel,
			where: where || `${spaceName} / ${rawTabName}`,
			title: cleanTitle(term.title ?? ""),
			cwd,
			status: term.status?.state ?? null,
			app: term.status?.app ?? "",
			kind: term.status?.kind ?? "",
			msg: term.status?.msg ?? "",
			progress: term.status?.progress ?? null,
			turn: term.turn ?? 0,
			seen: Number(labels["herdr.seen"]) || 0,
			subagents: working.get(term.address) ?? 0,
			subagentAlert: alerting.has(term.address),
			subagentUnseen: unseenChildren.get(term.address) ?? 0,
			order: baseOrder * 1000 + (pane >= 0 ? pane : 999),
		});
	}

	// Keep same-machine sub-tabs bound to their parent's machine × folder scope
	// even if a sub-agent temporarily cd's into a subdirectory.
	const termByAddress = new Map(terms.map((t) => [t.address, t]));
	for (const term of terms) {
		if (term.isSubTab && term.parentAddress) {
			const parent = termByAddress.get(term.parentAddress);
			if (parent && parent.machine === term.machine) {
				term.spaceId = parent.spaceId;
				term.spaceName = parent.spaceName;
				term.spaceColor = parent.spaceColor;
			}
		}
	}

	const orderedTerms = orderHierarchy(terms);
	const agents = orderHierarchy(orderedTerms.filter((term) => term.status !== null));
	// A tab with several agents sharing the same label numbers them so their keys tell apart.
	const perTab = new Map<string, Term[]>();
	for (const agent of agents) {
		const key = `${agent.tabId}|${agent.name}`;
		perTab.set(key, [...(perTab.get(key) ?? []), agent]);
	}
	for (const group of perTab.values()) {
		if (group.length > 1) {
			group.forEach((agent, i) => (agent.name = `${agent.tabName} ${i + 1}`));
		}
	}

	// Build machine × folder spaces in canonical agent display order.
	const orderedSpaces: Space[] = [];
	const seenSpaces = new Set<string>();
	for (const agent of agents) {
		if (!seenSpaces.has(agent.spaceId)) {
			const sp = spaceMeta.get(agent.spaceId);
			if (sp) {
				seenSpaces.add(agent.spaceId);
				orderedSpaces.push(sp);
			}
		}
	}
	for (const sp of spaces) {
		if (!seenSpaces.has(sp.id)) {
			sp.color = spaceColor(colors[sp.id]);
		}
	}
	return {
		agents,
		terms: orderedTerms,
		spaces: orderedSpaces,
		focus: status ? { space: status.space, tab: status.tab, terminal: status.terminal, front: status.front ?? true } : null,
	};
}
