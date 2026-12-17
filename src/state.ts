/**
 * What the snapshot means for the keys: each agent's state, the counts
 * across them, which agent needs attention next, the scope filter, and
 * which terminal a control key's press goes to.
 */
import type { Snapshot, Term } from "./model";

/**
 * One state per agent, first match wins: blocked, error, working, busy
 * (idle but its sub-agents still work), unseen (a finished turn the
 * person has not looked at yet), idle.
 */
export type AgentState = "blocked" | "busy" | "error" | "idle" | "unseen" | "working";

export type Counts = Record<AgentState, number> & { total: number };

export type TargetSetting = { target?: string; targetLabel?: string };

export type Target =
	| {
			ok: true;
			term: Term;
			pinned: boolean;
			footer: string;
			repin?: { target: string; targetLabel: string };
	  }
	| { ok: false; reason: "gone" | "none"; footer: string };

export function agentState(agent: Term): AgentState {
	switch (agent.status) {
		case "blocked":
			return "blocked";
		case "error":
			return "error";
		case "working":
			return "working";
	}
	if (agent.subagents > 0) {
		return "busy";
	}
	return agent.turn > agent.seen ? "unseen" : "idle";
}

/**
 * Agents within the scope: one space's (including its sub-tabs), or every space's
 * top-level agents when scope is "" (ALL hides sub-tabs like sub-se under MAIN).
 */
export function scoped(snapshot: Snapshot, scope: string): Term[] {
	return scope
		? snapshot.agents.filter((agent) => agent.spaceId === scope)
		: snapshot.agents.filter((agent) => !agent.isSubTab);
}

export function countStates(agents: Term[]): Counts {
	const counts: Counts = { blocked: 0, error: 0, working: 0, busy: 0, unseen: 0, idle: 0, total: 0 };
	for (const agent of agents) {
		counts[agentState(agent)]++;
		counts.total++;
	}
	return counts;
}

/** The focused terminal, when the window is open and shows one. */
export function focusedAddress(snapshot: Snapshot): string {
	return snapshot.focus?.terminal ?? "";
}

/**
 * Agents that need the person, most urgent first: blocked, then errors,
 * then finished turns nobody has looked at; each in Herdr's order,
 * skipping the agent already focused.
 */
export function attentionQueue(agents: Term[], focused: string): string[] {
	const queue: string[] = [];
	for (const wanted of ["blocked", "error", "unseen"] as const) {
		for (const agent of agents) {
			if (agent.address !== focused && agentState(agent) === wanted) {
				queue.push(agent.address);
			}
		}
	}
	return queue;
}

/** The scope after this one: all, then each space that has agents, then all again. */
export function nextScope(snapshot: Snapshot, scope: string): string {
	const withAgents = snapshot.spaces.filter((space) => snapshot.agents.some((agent) => agent.spaceId === space.id));
	const ids = ["", ...withAgents.map((space) => space.id)];
	const at = ids.indexOf(scope);
	return ids[(at + 1) % ids.length];
}

export function scopeName(snapshot: Snapshot | undefined, scope: string): string {
	if (!scope) {
		return "ALL";
	}
	return snapshot?.spaces.find((space) => space.id === scope)?.name ?? "GONE";
}

/**
 * The focused terminal; a plain shell gives way to its tab's agent when
 * exactly one runs there.
 */
function focusedTarget(snapshot: Snapshot): Term | undefined {
	const focus = snapshot.focus;
	if (!focus) {
		return undefined;
	}
	const term = snapshot.terms.find((t) => t.address === focus.terminal);
	if (term && term.status === null) {
		const agents = snapshot.agents.filter((agent) => agent.tabId === term.tabId);
		if (agents.length === 1) {
			return agents[0];
		}
	}
	return term;
}

/**
 * A pinned key stores the terminal's address and its "Space / Tab". Core
 * addresses are never reused, so the address holds while it lives; once it
 * is gone, the key re-pins to the one agent now shown at the same place.
 */
export function resolveTarget(snapshot: Snapshot, setting: TargetSetting): Target {
	if (!setting.target) {
		const term = focusedTarget(snapshot);
		if (!term) {
			return { ok: false, reason: "none", footer: snapshot.focus ? "NO AGENT" : "HERDR CLOSED" };
		}
		return { ok: true, term, pinned: false, footer: `> ${term.name}` };
	}
	const byAddress = snapshot.terms.find((term) => term.address === setting.target);
	if (byAddress) {
		return { ok: true, term: byAddress, pinned: true, footer: `# ${byAddress.name}` };
	}
	const byPlace = setting.targetLabel ? snapshot.agents.filter((agent) => agent.where === setting.targetLabel) : [];
	if (byPlace.length !== 1) {
		return { ok: false, reason: "gone", footer: "GONE" };
	}
	const term = byPlace[0];
	return {
		ok: true,
		term,
		pinned: true,
		footer: `# ${term.name}`,
		repin: { target: term.address, targetLabel: term.where },
	};
}
