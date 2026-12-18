import type { JsonObject } from "@elgato/utils";

import { type Bridge, gitInfoFor } from "./bridge";
import { controlFace, type ControlKind, type ControlSettings, failure, type Flash, pressControl } from "./controls";
import { cycleValues } from "./keys";
import { Assignment, clamp, pageCount, pageOf, pagerActive, pageSize, visibleRange } from "./layout";
import type { Snapshot, Term } from "./model";
import {
	agentTile,
	backTile,
	connectingTile,
	controlTile,
	emptyTile,
	newSpaceTile,
	noAgentsTile,
	offlineTile,
	openTile,
	pagerTile,
	scopeOptionTile,
	type SummaryLook,
	summaryTile,
} from "./render";
import { Backoff, Coalescer, pollDue, SUBSCRIBE_BACKOFF_CAP_TICKS } from "./schedule";
import {
	agentState,
	attentionQueue,
	countStates,
	focusedAddress,
	nextScope,
	resolveTarget,
	scoped,
	scopeName,
	type Target,
} from "./state";

const OFFLINE_AFTER_FAILURES = 3;
const FOCUS_PENDING_TIMEOUT_MS = 8000;
const FOCUS_FAILURE_FLASH_MS = 1000;
const FLASH_OK_MS = 900;
const FLASH_FAIL_MS = 1500;
/** terminal.send can hold a press for a person's draft; SENDING… shows meanwhile. */
const SENDING_MAX_MS = 75_000;
const EVENT_DEBOUNCE_MS = 75;
const EVENT_MIN_GAP_MS = 300;
/** How long a key with a hold action must stay down: Summary jumps to an agent, Scope opens its picker. */
export const LONG_PRESS_MS = 500;

/** The profile bundled with the plugin, as the manifest names it. */
export const DECK_PROFILE = "profiles/Herdr Deck";

export type KeyKind = ControlKind | "agent" | "back" | "newSpace" | "open" | "scope" | "summary";

/** The parts of a Stream Deck key action the controller drives. */
export type KeyHandle = {
	readonly coordinates?: Readonly<{ column: number; row: number }>;
	readonly deviceId?: string;
	setImage(image?: string): Promise<void>;
	setSettings(settings: JsonObject): Promise<void>;
	showAlert(): Promise<void>;
};

export type BridgeLike = Omit<
	Pick<Bridge, "createSpace" | "createTab" | "focus" | "focusAgent" | "send" | "sendKeys" | "snapshot" | "subscribeChanges">,
	"focusAgent"
> & {
	focusAgent: (address: string) => Promise<"focused" | "peeked" | void>;
};

export type Logger = { error(message: string): void; info(message: string): void };

export type ControllerOptions = {
	bridge: BridgeLike;
	log: Logger;
	/** Switches a device to a bundled profile, or back to the previous one when profile is undefined. */
	switchProfile?: (deviceId: string, profile?: string) => Promise<void>;
	/** Persists the scope across restarts (plugin-wide settings). */
	saveScope?: (scope: string) => void;
	/** Run the 1 Hz poll/subscribe loop; tests drive refresh() instead. */
	tick?: boolean;
};

type Role = "agent" | "inert" | "newSpace" | "pagerLeft" | "pagerRight" | "scopeOption";

/** The scope picker closes by itself after this long without a press. */
export const PICKER_TIMEOUT_MS = 20_000;

type Instance = {
	handle: KeyHandle;
	column: number;
	kind: KeyKind;
	row: number;
	settings: JsonObject;
};

const CONTROL_KINDS: ReadonlySet<KeyKind> = new Set<KeyKind>(["command", "cycle", "keys", "newtab", "text"]);

function isControl(kind: KeyKind): kind is ControlKind {
	return CONTROL_KINDS.has(kind);
}

/**
 * Mirrors the Herdr session onto every participating key: the agent grid
 * (stable slots, state backgrounds, the dynamic two-key pager), summary,
 * scope and navigation keys, and the control keys. Keys opt in by carrying
 * an action; the grid only ever uses keys carrying the Herdr Agent action.
 */
export class DeckController {
	private readonly assigned = new Map<string, string>();
	private assignment = new Assignment();
	private readonly bridge: BridgeLike;
	private readonly cycleIndex = new Map<string, number>();
	/** Pending hold timers of keys that are down and have a hold action. */
	private readonly downs = new Map<string, NodeJS.Timeout>();
	private everConnected = false;
	private failedAddress = "";
	private failedUntil = 0;
	private failures = 0;
	private readonly flashes = new Map<string, { flash: Flash; until: number }>();
	private readonly instances = new Map<string, Instance>();
	private lastAttention = "";
	private lastFocused = "";
	private readonly log: Logger;
	private page = 0;
	private pendingFocus = "";
	private pendingSince = 0;
	private pickerTimer: NodeJS.Timeout | undefined;
	private picking = false;
	private polling = false;
	private readonly refreshSoon = new Coalescer(EVENT_DEBOUNCE_MS, () => void this.poll(), EVENT_MIN_GAP_MS);
	private readonly rendered = new Map<string, string>();
	private readonly resubscribe = new Backoff(SUBSCRIBE_BACKOFF_CAP_TICKS);
	private readonly roles = new Map<string, Role>();
	private readonly saveScope: (scope: string) => void;
	private scope = "";
	private sending: Promise<void> = Promise.resolve();
	private snapshot: Snapshot | undefined;
	private subscribeFailing = false;
	private subscribed = false;
	private subscribing = false;
	private readonly summaryTargets = new Map<string, string>();
	private readonly switchProfile: (deviceId: string, profile?: string) => Promise<void>;
	private ticksSincePoll = 0;

	constructor(opts: ControllerOptions) {
		this.bridge = opts.bridge;
		this.log = opts.log;
		this.switchProfile = opts.switchProfile ?? (async () => {});
		this.saveScope = opts.saveScope ?? (() => {});
		if (opts.tick !== false) {
			setInterval(() => this.tick(), 1000);
		}
	}

	public add(id: string, handle: KeyHandle, kind: KeyKind, settings: JsonObject = {}): void {
		const coordinates = handle.coordinates ?? { column: 0, row: 0 };
		this.instances.set(id, { handle, column: coordinates.column, kind, row: coordinates.row, settings });
		if (kind === "cycle" && !this.cycleIndex.has(id)) {
			const index = (settings as ControlSettings).index;
			this.cycleIndex.set(id, Number.isInteger(index) && index! >= 0 ? index! : 0);
		}
		this.rendered.delete(id);
		this.render();
	}

	/**
	 * Keys act on key-down, like Stream Deck's own actions. A key with a hold
	 * action (Summary, Scope) cannot know yet which one is meant: it waits,
	 * acting as a tap on a key-up before LONG_PRESS_MS, or performing the
	 * hold the moment LONG_PRESS_MS passes while still held (the key-up that
	 * follows is then ignored).
	 */
	public keyDown(id: string): void {
		const inst = this.instances.get(id);
		if (!inst) {
			return;
		}
		if (!this.hasHold(inst)) {
			this.downs.delete(id);
			this.tap(id, inst);
			return;
		}
		clearTimeout(this.downs.get(id));
		this.downs.set(
			id,
			setTimeout(() => {
				this.downs.delete(id);
				const held = this.instances.get(id);
				if (held) {
					this.hold(id, held);
				}
			}, LONG_PRESS_MS),
		);
	}

	/** Completes a tap on a key that also has a hold; any other key-up does nothing. */
	public keyUp(id: string): void {
		const timer = this.downs.get(id);
		if (timer === undefined) {
			return;
		}
		clearTimeout(timer);
		this.downs.delete(id);
		const inst = this.instances.get(id);
		if (inst) {
			this.tap(id, inst);
		}
	}

	/** Snapshot-backed refresh, awaited by tests. */
	public async refresh(): Promise<void> {
		await this.poll();
	}

	public remove(id: string): void {
		this.instances.delete(id);
		this.rendered.delete(id);
		this.roles.delete(id);
		this.assigned.delete(id);
		clearTimeout(this.downs.get(id));
		this.downs.delete(id);
		this.flashes.delete(id);
		this.summaryTargets.delete(id);
		this.render();
	}

	/** Restores the scope saved in the plugin's settings. */
	public setScope(scope: string): void {
		if (scope === this.scope) {
			return;
		}
		this.scope = scope;
		this.assignment = new Assignment();
		this.page = 0;
		this.render();
	}

	/** Pin choices for the property inspector: every agent, by where Herdr shows it. */
	public targetItems(): { label: string; value: string }[] {
		return (this.snapshot?.agents ?? []).map((agent) => ({ label: agent.where, value: agent.address }));
	}

	public updateSettings(id: string, settings: JsonObject): void {
		const inst = this.instances.get(id);
		if (!inst) {
			return;
		}
		inst.settings = settings;
		this.render();
	}

	private activeFlash(id: string): Flash | undefined {
		const entry = this.flashes.get(id);
		if (entry && Date.now() < entry.until) {
			return entry.flash;
		}
		this.flashes.delete(id);
		return undefined;
	}

	private agentsInScope(): Term[] {
		return this.snapshot ? scoped(this.snapshot, this.scope) : [];
	}

	/** Closes the scope picker; a scope applies it, undefined leaves the filter as it was. */
	private closePicker(scope: string | undefined): void {
		this.picking = false;
		clearTimeout(this.pickerTimer);
		if (scope !== undefined && scope !== this.scope) {
			this.setScope(scope);
			this.saveScope(scope);
		} else {
			this.render();
		}
	}

	private async createSpace(id: string): Promise<void> {
		try {
			await this.bridge.createSpace();
		} catch (err) {
			await this.instances.get(id)?.handle.showAlert();
			this.log.error(`create space failed: ${err}`);
		}
	}

	private cycleScope(): void {
		if (!this.ready() || !this.snapshot) {
			return;
		}
		const urgentAddrs = attentionQueue(this.snapshot.agents, "");
		if (urgentAddrs.length > 0) {
			const byAddr = new Map(this.snapshot.agents.map((a) => [a.address, a]));
			const urgentSpaces: string[] = [];
			for (const addr of urgentAddrs) {
				const sid = byAddr.get(addr)?.spaceId;
				if (sid && !urgentSpaces.includes(sid)) {
					urgentSpaces.push(sid);
				}
			}
			if (urgentSpaces.length > 0) {
				const curIdx = urgentSpaces.indexOf(this.scope);
				const next = curIdx >= 0 ? urgentSpaces[(curIdx + 1) % urgentSpaces.length] : urgentSpaces[0];
				this.setScope(next);
				this.saveScope(next);
				return;
			}
		}
		const next = nextScope(this.snapshot, this.scope);
		this.setScope(next);
		this.saveScope(next);
	}

	/**
	 * Keeps the event subscription alive; while it is down the 1 Hz tick
	 * both polls and doubles as the resubscribe retry loop.
	 */
	private ensureSubscribed(): void {
		if (this.subscribed || this.subscribing) {
			return;
		}
		this.subscribing = true;
		this.bridge
			.subscribeChanges(
				() => this.refreshSoon.trigger(),
				() => {
					this.subscribed = false;
				},
			)
			.then(
				() => {
					this.subscribed = true;
					this.subscribing = false;
					this.subscribeFailing = false;
					this.resubscribe.reset();
					this.log.info("herdr: subscribed to herdr-core events");
					this.refreshSoon.trigger();
				},
				(err) => {
					this.subscribing = false;
					this.resubscribe.failure();
					if (!this.subscribeFailing) {
						this.subscribeFailing = true;
						this.log.info(`herdr: event subscription failed, polling instead: ${err}`);
					}
				},
			);
	}

	private flash(id: string, flash: Flash, ms = flash.ok ? FLASH_OK_MS : FLASH_FAIL_MS): void {
		this.flashes.set(id, { flash, until: Date.now() + ms });
		this.render();
		setTimeout(() => this.render(), ms + 50);
	}

	private async focus(address: string): Promise<void> {
		try {
			const outcome = await this.bridge.focusAgent(address);
			if (outcome === "peeked") {
				this.pendingFocus = "";
				this.render();
				return;
			}
			void this.pollFocus();
		} catch (err) {
			this.pendingFocus = "";
			this.failedAddress = address;
			this.failedUntil = Date.now() + FOCUS_FAILURE_FLASH_MS;
			this.render();
			this.log.error(`focus ${address} failed: ${err}`);
			setTimeout(() => this.render(), FOCUS_FAILURE_FLASH_MS + 100);
		}
	}

	private alertingDescendant(rootAddress: string): string | undefined {
		if (!this.snapshot) {
			return undefined;
		}
		const byAddress = new Map(this.snapshot.agents.map((a) => [a.address, a]));
		const isDescendant = (agent: Term): boolean => {
			let cur = agent.parentAddress;
			const seen = new Set<string>([agent.address]);
			while (cur && !seen.has(cur)) {
				if (cur === rootAddress) {
					return true;
				}
				seen.add(cur);
				cur = byAddress.get(cur)?.parentAddress ?? null;
			}
			return false;
		};
		for (const wanted of ["blocked", "error"] as const) {
			const hit = this.snapshot.agents.find((a) => a.address !== rootAddress && agentState(a) === wanted && isDescendant(a));
			if (hit) {
				return hit.address;
			}
		}
		return undefined;
	}

	/** FOCUSING… while a requested focus is unconfirmed, FAILED briefly after an error. */
	private focusFeedback(address: string): { footer?: string; footerRed?: boolean } {
		const now = Date.now();
		if (address === this.failedAddress && now < this.failedUntil) {
			return { footer: "FAILED", footerRed: true };
		}
		const focused = this.snapshot ? focusedAddress(this.snapshot) : "";
		if (address === this.pendingFocus && address !== focused && now - this.pendingSince < FOCUS_PENDING_TIMEOUT_MS) {
			return { footer: "FOCUSING…" };
		}
		return {};
	}

	/** Keys whose hold does something else; Scope does not while its picker is open. */
	private hasHold(inst: Instance): boolean {
		return inst.kind === "summary" || (inst.kind === "scope" && !this.picking);
	}

	private hold(id: string, inst: Instance): void {
		if (inst.kind === "summary") {
			if (this.scope) {
				this.scope = "";
				this.assignment = new Assignment();
				this.page = 0;
				this.saveScope("");
				this.render();
			} else {
				this.pressSummary(id);
			}
		} else if (inst.kind === "scope") {
			this.openPicker();
		}
	}

	private offline(): boolean {
		return this.failures >= OFFLINE_AFTER_FAILURES;
	}

	private openDeck(inst: Instance): void {
		if (!inst.handle.deviceId) {
			return;
		}
		this.switchProfile(inst.handle.deviceId, DECK_PROFILE).catch((err) => this.log.error(`open deck failed: ${err}`));
	}

	/**
	 * Holding Scope turns the agent keys into one key per space with agents;
	 * a press there applies that space, a press on Scope goes back to all.
	 * Without agent keys to show the choices on, a hold just cycles.
	 */
	private openPicker(): void {
		if (!this.ready() || this.orderedInstances("agent").length === 0) {
			this.cycleScope();
			return;
		}
		this.picking = true;
		clearTimeout(this.pickerTimer);
		this.pickerTimer = setTimeout(() => this.closePicker(undefined), PICKER_TIMEOUT_MS);
		this.render();
	}

	private orderedInstances(kind: KeyKind): [string, Instance][] {
		return [...this.instances.entries()]
			.filter(([, inst]) => inst.kind === kind)
			.sort(([, a], [, b]) => a.row - b.row || a.column - b.column);
	}

	private persist(id: string, inst: Instance, settings: JsonObject): void {
		inst.settings = settings;
		inst.handle.setSettings(settings).catch((err) => this.log.error(`save settings for ${id} failed: ${err}`));
	}

	private async poll(): Promise<void> {
		if (this.polling) {
			return;
		}
		this.polling = true;
		this.ticksSincePoll = 0;
		try {
			const snapshot = await this.bridge.snapshot();
			if (this.offline()) {
				this.log.info("herdr: reachable again");
			}
			this.failures = 0;
			this.everConnected = true;
			this.snapshot = snapshot;
			this.settlePendingFocus();
			this.render();
		} catch (err) {
			this.failures++;
			// Keep the last good frame through two failed polls to avoid flicker.
			if (this.failures === OFFLINE_AFTER_FAILURES) {
				this.log.info(`herdr: offline: ${err}`);
				this.render();
			}
		} finally {
			this.polling = false;
		}
	}

	/** Between full refreshes, only the window's focus is asked for. */
	private async pollFocus(): Promise<void> {
		if (!this.snapshot || this.offline()) {
			return;
		}
		try {
			const focus = await this.bridge.focus();
			const before = JSON.stringify(this.snapshot.focus);
			if (this.snapshot && JSON.stringify(focus) !== before) {
				this.snapshot = { ...this.snapshot, focus };
				this.settlePendingFocus();
				this.render();
			}
		} catch {
			// The next full refresh reports trouble.
		}
	}

	private pressControl(id: string, inst: Instance, kind: ControlKind): void {
		if (!this.ready() || !this.snapshot) {
			return;
		}
		const target = this.targetFor(id, inst);
		if (!target.ok) {
			return;
		}
		const settings = inst.settings as ControlSettings;
		let cycleValue = "";
		if (kind === "cycle") {
			const values = cycleValues(settings.values ?? "");
			if (values.length === 0) {
				this.flash(id, { text: "NOT SET", ok: false });
				return;
			}
			const index = (this.cycleIndex.get(id) ?? 0) % values.length;
			cycleValue = values[index];
			const next = (index + 1) % values.length;
			this.cycleIndex.set(id, next);
			this.persist(id, inst, { ...inst.settings, index: next });
		}
		this.flash(id, { text: kind === "newtab" ? "OPENING…" : "SENDING…", ok: true }, SENDING_MAX_MS);
		// One press at a time: overlapping pastes would interleave in the agent's input.
		this.sending = this.sending
			.then(async () => {
				const flash = await pressControl(kind, settings, target, this.bridge, cycleValue);
				if (!flash.ok) {
					this.log.info(`${kind} press on ${target.term.address}: ${flash.text}`);
				}
				this.flash(id, flash);
			})
			.catch((err) => {
				this.flash(id, failure(err));
				this.log.error(`${kind} press failed: ${err}`);
			});
	}

	/** Round-robins through all global agents needing attention: blocked, error, then unseen. */
	private pressSummary(id: string): void {
		if (!this.ready() || !this.snapshot) {
			return;
		}
		const queue = attentionQueue(this.snapshot.agents, "");
		if (queue.length === 0) {
			this.lastAttention = "";
			this.flash(id, { text: "ALL CLEAR", ok: true });
			return;
		}
		const focused = focusedAddress(this.snapshot);
		const lastIdx = this.lastAttention ? queue.indexOf(this.lastAttention) : -1;
		const curIdx = focused ? queue.indexOf(focused) : -1;
		const nextIdx =
			lastIdx >= 0 ? (lastIdx + 1) % queue.length : curIdx >= 0 ? (curIdx + 1) % queue.length : 0;
		const next = queue[nextIdx];
		this.lastAttention = next;
		this.summaryTargets.set(id, next);
		this.startFocus(next);
	}

	private ready(): boolean {
		return this.everConnected && this.snapshot !== undefined && !this.offline();
	}

	private render(): void {
		this.renderAgents();
		this.renderSummaries();
		this.renderNavigation();
		this.renderControls();
	}

	private renderAgents(): void {
		for (const key of this.roles.keys()) {
			this.roles.set(key, "inert");
		}
		this.assigned.clear();

		const ready = this.ready();
		for (const [id, inst] of this.orderedInstances("newSpace")) {
			if (ready) {
				this.roles.set(id, "newSpace");
			}
			this.setImage(id, inst, newSpaceTile(!ready));
		}
		const ordered = this.orderedInstances("agent");
		if (ordered.length === 0) {
			return;
		}

		if (!this.everConnected || this.snapshot === undefined) {
			this.setImage(...ordered[0], connectingTile());
			for (const [offset, [id, inst]] of ordered.slice(1).entries()) {
				this.setImage(id, inst, emptyTile(offset + 1));
			}
			return;
		}

		if (this.picking && this.snapshot && !this.offline()) {
			this.renderPicker(ordered, this.snapshot);
			return;
		}

		const offline = this.offline();
		const agents = this.agentsInScope();
		if (agents.length === 0 && !offline) {
			this.setImage(...ordered[0], noAgentsTile(scopeName(this.snapshot, this.scope)));
			for (const [offset, [id, inst]] of ordered.slice(1).entries()) {
				this.setImage(id, inst, emptyTile(offset + 1));
			}
			return;
		}

		const byAddress = new Map(agents.map((agent) => [agent.address, agent]));
		// Always preserve exact canonical display order (parent immediately followed by its sub-tabs).
		const slots = agents.map((agent) => agent.address);

		const keys = ordered.length;
		const pagerOn = pagerActive(slots.length, keys);
		const size = pageSize(keys, pagerOn);
		const count = pageCount(slots.length, size);

		const focused = focusedAddress(this.snapshot);
		if (focused && focused !== this.lastFocused) {
			const index = slots.indexOf(focused);
			if (index >= 0) {
				this.page = pageOf(index, size);
			}
		}
		this.lastFocused = focused;
		this.page = clamp(this.page, count);

		const [start, end] = visibleRange(this.page, size, slots.length);
		const visible = slots.slice(start, end);

		const contentKeys = pagerOn ? ordered.slice(0, keys - 2) : ordered;
		for (const [i, [id, inst]] of contentKeys.entries()) {
			if (i >= visible.length) {
				this.setImage(id, inst, emptyTile(i));
				continue;
			}
			const agent = byAddress.get(visible[i]) as Term;
			const opt = {
				dim: offline,
				// The selection only shows while Herdr is the app in front.
				focused: agent.address === focused && this.snapshot.focus?.front !== false,
				footer: undefined as string | undefined,
				footerRed: false,
				mark: this.scope ? undefined : agent.spaceColor,
				inScope: Boolean(this.scope),
			};
			if (!offline) {
				this.roles.set(id, "agent");
				this.assigned.set(id, agent.address);
				Object.assign(opt, this.focusFeedback(agent.address));
			}
			const info = gitInfoFor(agent.cwd, () => this.render());
			this.setImage(id, inst, agentTile(agent, agentState(agent), info, opt));
		}
		if (pagerOn) {
			const [leftId, left] = ordered[keys - 2];
			const [rightId, right] = ordered[keys - 1];
			if (!offline) {
				this.roles.set(leftId, "pagerLeft");
				this.roles.set(rightId, "pagerRight");
			}
			this.setImage(leftId, left, pagerTile(true, this.page + 1, count, offline));
			this.setImage(rightId, right, pagerTile(false, this.page + 1, count, offline));
		}
		if (offline) {
			this.setImage(...ordered[0], offlineTile());
		}
	}

	private renderControls(): void {
		const connecting = !this.everConnected || this.snapshot === undefined;
		const offline = this.offline();
		for (const [id, inst] of this.instances) {
			if (!isControl(inst.kind)) {
				continue;
			}
			const settings = inst.settings as ControlSettings;
			const index = this.cycleIndex.get(id) ?? 0;
			let target: Target | undefined;
			if (!connecting && !offline) {
				target = this.targetFor(id, inst);
			}
			const face = controlFace(inst.kind, settings, target, index, offline ? "OFFLINE" : "");
			const flash = this.activeFlash(id);
			this.setImage(id, inst, controlTile(flash ? { ...face, flash } : face));
		}
	}

	/** Back, Open Herdr Deck and Scope. */
	private renderNavigation(): void {
		const live = this.ready() && this.snapshot !== undefined;
		for (const [id, inst] of this.instances) {
			switch (inst.kind) {
				case "back":
					this.setImage(id, inst, backTile());
					break;
				case "open":
					this.setImage(id, inst, openTile());
					break;
				case "scope": {
					const n = this.agentsInScope().length;
					const curSpace = live ? this.snapshot?.spaces.find((space) => space.id === this.scope) : undefined;
					const allCounts = live && this.snapshot ? countStates(this.snapshot.agents) : undefined;
					const globalUrgent = allCounts ? allCounts.blocked + allCounts.error : 0;
					this.setImage(
						id,
						inst,
						this.picking
							? controlTile({
								caption: "SPACES",
								badge: "PICK",
								value: "ALL",
								footer: "TAP → ALL",
								tone: "mauve",
								color: "#ffffff",
							})
							: controlTile({
								caption: "SPACES",
								badge: !this.scope ? "ALL" : curSpace?.machine || "LOCAL",
								value: scopeName(this.snapshot, this.scope),
								fill: curSpace?.color,
								color: "#ffffff",
								footer: live ? `${n} UNIT${n === 1 ? "" : "S"}` : this.offline() ? "OFFLINE" : "",
								tone: this.scope ? "blue" : "mauve",
								dim: !live,
								alertCount: globalUrgent,
							}),
					);
					break;
				}
			}
		}
	}

	private renderPicker(ordered: [string, Instance][], snapshot: Snapshot): void {
		const choices = snapshot.spaces.filter((space) => snapshot.agents.some((agent) => agent.spaceId === space.id));
		for (const [i, [id, inst]] of ordered.entries()) {
			const space = choices[i];
			if (!space) {
				this.setImage(id, inst, emptyTile(i));
				continue;
			}
			this.roles.set(id, "scopeOption");
			this.assigned.set(id, space.id);
			const counts = countStates(scoped(snapshot, space.id));
			this.setImage(id, inst, scopeOptionTile(space.name, space.color, counts, space.id === this.scope, space.machine));
		}
	}

	private renderSummaries(): void {
		const connecting = !this.everConnected || this.snapshot === undefined;
		const offline = this.offline();
		for (const [id, inst] of this.instances) {
			if (inst.kind !== "summary") {
				continue;
			}
			const look: SummaryLook = inst.settings.look === "list" ? "list" : "ring";
			let image: string;
			if (connecting) {
				image = summaryTile(null, look, { footer: "CONNECTING" });
			} else if (offline) {
				image = summaryTile(null, look, { dim: true, footer: "OFFLINE", footerRed: true });
			} else {
				const flash = this.activeFlash(id);
				const target = this.summaryTargets.get(id);
				const feedback = flash
					? { footer: flash.text, footerRed: !flash.ok }
					: target
						? this.focusFeedback(target)
						: {};
				const scopedCounts = countStates(this.agentsInScope());
				const allAgents = this.snapshot?.agents ?? [];
				const allCounts = countStates(allAgents);
				const activeSpaces = this.scope
					? 1
					: (this.snapshot?.spaces.filter((sp) => allAgents.some((a) => a.spaceId === sp.id)).length ?? 0);
				image = summaryTile(scopedCounts, look, {
					...feedback,
					scoped: Boolean(this.scope),
					spaceCount: activeSpaces,
					globalAlert: {
						urgent: allCounts.blocked + allCounts.error,
						unseen: allCounts.unseen,
					},
				});
			}
			this.setImage(id, inst, image);
		}
	}

	private setImage(id: string, inst: Instance, image: string): void {
		if (this.rendered.get(id) === image) {
			return;
		}
		this.rendered.set(id, image);
		inst.handle.setImage(image).catch(() => this.rendered.delete(id));
	}

	private settlePendingFocus(): void {
		if (this.pendingFocus && this.snapshot) {
			const arrived = focusedAddress(this.snapshot) === this.pendingFocus;
			if (arrived || Date.now() - this.pendingSince > FOCUS_PENDING_TIMEOUT_MS) {
				this.pendingFocus = "";
			}
		}
	}

	private startFocus(address: string): void {
		this.pendingFocus = address;
		this.pendingSince = Date.now();
		this.render();
		void this.focus(address);
	}

	/** What a press does (a tap, for keys that also have a hold). */
	private tap(id: string, inst: Instance): void {
		switch (inst.kind) {
			case "summary":
				if (this.picking) {
					this.closePicker("");
				} else {
					this.pressSummary(id);
				}
				return;
			case "open":
				this.openDeck(inst);
				return;
			case "back":
				if (inst.handle.deviceId) {
					this.switchProfile(inst.handle.deviceId).catch((err) => this.log.error(`back failed: ${err}`));
				}
				return;
			case "scope":
				if (this.picking) {
					this.closePicker("");
				} else {
					this.cycleScope();
				}
				return;
		}
		if (isControl(inst.kind)) {
			this.pressControl(id, inst, inst.kind);
			return;
		}
		switch (this.roles.get(id)) {
			case "pagerLeft":
				this.page--;
				this.render();
				break;
			case "pagerRight":
				this.page++;
				this.render();
				break;
			case "agent": {
				const address = this.assigned.get(id);
				if (address) {
					const agent = this.snapshot?.agents.find((a) => a.address === address);
					const st = agent ? agentState(agent) : null;
					const target =
						!this.scope && agent?.subagentAlert && st !== "blocked" && st !== "error"
							? (this.alertingDescendant(address) ?? address)
							: address;
					this.startFocus(target);
				}
				break;
			}
			case "scopeOption": {
				const scope = this.assigned.get(id);
				if (scope !== undefined) {
					this.closePicker(scope);
				}
				break;
			}
			case "newSpace":
				void this.createSpace(id);
				break;
			default:
				break;
		}
	}

	/**
	 * Resolves a control key's target and keeps its pin current: a re-pin
	 * once the pinned terminal is gone, or the place it moved to while alive.
	 */
	private targetFor(id: string, inst: Instance): Target {
		const settings = inst.settings as ControlSettings;
		if (inst.kind === "newtab" && !settings.target && this.snapshot) {
			const focused = resolveTarget(this.snapshot, settings);
			if (this.scope) {
				if (focused.ok && focused.term.spaceId === this.scope) {
					return focused;
				}
				const inScope = this.snapshot.agents.find((a) => a.spaceId === this.scope);
				if (inScope) {
					return { ok: true, term: inScope, pinned: false, footer: inScope.spaceName || inScope.name };
				}
			}
			if (focused.ok) {
				return focused;
			}
			const first = this.snapshot.agents[0];
			if (first) {
				return { ok: true, term: first, pinned: false, footer: first.spaceName || first.name };
			}
			return focused;
		}
		const target = resolveTarget(this.snapshot!, settings);
		if (target.ok && target.pinned) {
			const pin = target.repin ?? { target: target.term.address, targetLabel: target.term.where };
			if (settings.target !== pin.target || settings.targetLabel !== pin.targetLabel) {
				this.persist(id, inst, { ...inst.settings, ...pin });
			}
		}
		return target;
	}

	private tick(): void {
		if (this.resubscribe.due()) {
			this.ensureSubscribed();
		}
		this.ticksSincePoll++;
		if (pollDue(this.subscribed, this.ticksSincePoll)) {
			void this.poll();
		} else {
			void this.pollFocus();
		}
	}
}
