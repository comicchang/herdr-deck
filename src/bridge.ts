/**
 * Everything the deck asks of Herdr, over its two local sockets:
 * herdr-core (terminals, status, sending) and the app window (focus,
 * spaces, tabs). The controller only sees this surface.
 */
import { execFile } from "node:child_process";
import { basename as pathBasename } from "node:path";
import { promisify } from "node:util";

import { AppOffline, HerdrApp } from "./app";
import { herdrInFront } from "./front";
import { HcClient, type HcEvent, type HcTerminal } from "./hc";
import { buildSnapshot, type Focus, type LayoutDoc, type Snapshot } from "./model";

const execFileAsync = promisify(execFile);

/** The app keeps its spaces and tabs in this core document. */
const LAYOUT_DOC = "herdr-app";

/**
 * terminal.send waits for a person's unsent draft (up to 60 s since their
 * last key) and then for ~3 s of quiet before it types.
 */
const SEND_TIMEOUT_MS = 70_000;
const KEYS_TIMEOUT_MS = 15_000;

/** Event types that can change what a key shows; size and title churn are not among them. */
const RELEVANT = new Set([
	"created",
	"doc",
	"finished",
	"labels",
	"lost",
	"missed",
	"removed",
	"restarted",
	"status",
	"title",
	"turn",
]);

export type BridgeOptions = {
	hc?: HcClient;
	app?: HerdrApp;
	/** Whether Herdr is the app in front; null when it cannot tell. */
	inFront?: () => Promise<boolean | null>;
	log?: (message: string) => void;
};

export class Bridge {
	private readonly app: HerdrApp;
	private readonly hc: HcClient;
	private readonly inFront: () => Promise<boolean | null>;
	private readonly log: (message: string) => void;
	private wasOpen: boolean | undefined;

	constructor(opts: BridgeOptions = {}) {
		this.hc = opts.hc ?? new HcClient();
		this.app = opts.app ?? new HerdrApp();
		this.inFront = opts.inFront ?? herdrInFront;
		this.log = opts.log ?? (() => {});
	}

	public async createSpace(): Promise<void> {
		await this.app.ensureOpen();
		await this.app.run("space.new", {});
		await this.app.raise();
	}

	public async createTab(spaceId: string, folder: string | undefined): Promise<void> {
		await this.app.ensureOpen();
		await this.app.run("tab.new", { space: spaceId, ...(folder ? { folder } : {}) });
		await this.app.raise();
	}

	/** The window's focus, and whether Herdr is in front (cheap enough to ask every second). */
	public async focus(): Promise<Focus | null> {
		try {
			const [status, front] = await Promise.all([this.app.status(), this.inFront()]);
			this.noteWindow(true);
			return { ...status, front: front ?? true };
		} catch (err) {
			if (err instanceof AppOffline) {
				this.noteWindow(false);
				return null;
			}
			throw err;
		}
	}

	/**
	 * Shows the agent in the window (opening the window if it is closed) and brings it forward.
	 * Headless/orphan sub-agents have no pane in Herdr.app, so `agent.focus` silently returns
	 * `{ ok: true }` without moving focus; fall back to `terminal.peek` so the user can view/keep it.
	 */
	public async focusAgent(address: string): Promise<"focused" | "peeked"> {
		await this.app.ensureOpen();
		await this.app.run("overlay.close", {}).catch(() => {});
		await this.app.run("agent.focus", { terminal: address });
		const after = await this.app.status().catch(() => null);
		if (after?.terminal !== address) {
			await this.app.run("terminal.peek", { terminal: address });
			await this.app.raise();
			return "peeked";
		}
		await this.app.raise();
		return "focused";
	}

	/** Pastes the text and presses Enter; the core refuses a blocked agent. */
	public async send(address: string, text: string): Promise<void> {
		await this.hc.request("terminal.send", { terminal: address, text }, SEND_TIMEOUT_MS);
	}

	public async sendKeys(address: string, keys: string[]): Promise<void> {
		await this.hc.request("terminal.keys", { terminal: address, keys }, KEYS_TIMEOUT_MS);
	}

	public async snapshot(): Promise<Snapshot> {
		const [list, doc, focus, colors] = await Promise.all([
			this.hc.request<{ terminals: HcTerminal[] }>("terminal.list", {}),
			this.hc.request<{ value: LayoutDoc | null }>("doc.get", { name: LAYOUT_DOC }).catch(() => ({ value: null })),
			this.focus(),
			this.app.spaceColors(),
		]);
		return buildSnapshot(list.terminals ?? [], doc.value ?? null, focus, colors);
	}

	/**
	 * Streams change notifications. Resolves once subscribed; the events
	 * themselves only trigger a refresh, so the snapshot stays authoritative.
	 * Foreground changes count only when the folder moved (repository and
	 * branch follow it), not on every tool an agent runs.
	 */
	public async subscribeChanges(onChange: () => void, onClose: () => void): Promise<void> {
		const cwds = new Map<string, string>();
		const result = await this.hc.subscribe(
			{},
			(event: HcEvent) => {
				if (event.type === "foreground") {
					const cwd = typeof event.data?.cwd === "string" ? event.data.cwd : "";
					if (event.terminal && cwd && cwds.get(event.terminal) !== cwd) {
						cwds.set(event.terminal, cwd);
						onChange();
					}
					return;
				}
				if (RELEVANT.has(event.type)) {
					onChange();
				}
			},
			onClose,
		);
		for (const term of result.terminals ?? []) {
			cwds.set(term.address, term.foreground?.cwd ?? term.cwd);
		}
	}

	private noteWindow(open: boolean): void {
		if (this.wasOpen !== open) {
			this.wasOpen = open;
			this.log(open ? "herdr: window is open" : "herdr: window is closed");
		}
	}
}

export type GitInfo = {
	/** Repository directory name, or the folder's basename outside git. */
	repo: string;
	/** Current branch, or short commit hash when detached; empty outside git. */
	branch: string;
};

const GIT_TIMEOUT_MS = 2500;
const GIT_CACHE_TTL_MS = 5000;
const gitCache = new Map<string, { info: GitInfo; fetchedAt: number; refreshing: boolean }>();

/**
 * Returns the cached repository/branch for a folder, refreshing in the
 * background. The first call for a folder answers with its basename while
 * git runs; onRefresh fires when a refresh changes the answer.
 */
export function gitInfoFor(cwd: string, onRefresh: () => void): GitInfo {
	if (!cwd) {
		return { repo: "", branch: "" };
	}
	const cached = gitCache.get(cwd);
	if (cached && (Date.now() - cached.fetchedAt < GIT_CACHE_TTL_MS || cached.refreshing)) {
		return cached.info;
	}
	const placeholder: GitInfo = cached?.info ?? { repo: basename(cwd), branch: "" };
	gitCache.set(cwd, { info: placeholder, fetchedAt: cached?.fetchedAt ?? 0, refreshing: true });
	void refreshGitInfo(cwd).then((info) => {
		const previous = gitCache.get(cwd)?.info;
		gitCache.set(cwd, { info, fetchedAt: Date.now(), refreshing: false });
		if (!previous || previous.repo !== info.repo || previous.branch !== info.branch) {
			onRefresh();
		}
	});
	return placeholder;
}

async function refreshGitInfo(cwd: string): Promise<GitInfo> {
	const top = await gitOutput(cwd, "rev-parse", "--show-toplevel");
	if (!top) {
		return { repo: basename(cwd), branch: "" };
	}
	let branch = await gitOutput(cwd, "rev-parse", "--abbrev-ref", "HEAD");
	if (branch === "HEAD") {
		branch = await gitOutput(cwd, "rev-parse", "--short", "HEAD");
	}
	return { repo: basename(top), branch };
}

async function gitOutput(cwd: string, ...args: string[]): Promise<string> {
	try {
		const { stdout } = await execFileAsync("git", ["-C", cwd, ...args], { timeout: GIT_TIMEOUT_MS });
		return stdout.trim();
	} catch {
		return "";
	}
}

function basename(path: string): string {
	return pathBasename(path.replace(/[/\\]+$/, ""));
}
