import { dirname } from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import { HerdrApp } from "../src/app";
import { Bridge } from "../src/bridge";
import { HcClient } from "../src/hc";
import { layout, terminals } from "./fixtures";
import { FakeCore, FakeWindow, tempSocket } from "./sockets";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
	for (const fn of cleanups.splice(0).reverse()) {
		await fn();
	}
});

async function setup(opts: { window?: boolean; front?: boolean | null } = {}) {
	const coreSock = tempSocket("hc.sock");
	const core = await new FakeCore(coreSock.path, (rpc) => {
		switch (rpc.method) {
			case "terminal.list":
				return { result: { terminals: terminals() } };
			case "doc.get":
				return { result: { value: layout(), version: 3 } };
			case "events.subscribe":
				return { result: { seq: 1, terminals: terminals() } };
			case "terminal.send":
				return rpc.params.terminal === "t2" ? { error: { kind: "blocked", message: "blocked" } } : { result: { turn: 1 } };
			default:
				return { result: {} };
		}
	}).start();
	const appSock = tempSocket("herdr-app.sock");
	let focusedAgent = "t1";
	const window =
		opts.window === false
			? undefined
			: await new FakeWindow(appSock.path, (req) => {
					if ("status" in req) {
						return { space: "shop", tab: "cms", agent: focusedAgent };
					}
					const args = req.args as { terminal?: string } | undefined;
					if (req.do === "agent.focus" && args?.terminal !== "headless/t9") {
						focusedAgent = String(args?.terminal ?? focusedAgent);
					}
					return { ok: true };
				}).start();
	const opened: string[] = [];
	const hc = new HcClient(coreSock.path, 500);
	const bridge = new Bridge({
		hc,
		app: new HerdrApp({ home: dirname(appSock.path), timeoutMs: 300, open: async (b) => void opened.push(b) }),
		inFront: async () => (opts.front === undefined ? true : opts.front),
	});
	cleanups.push(coreSock.cleanup, appSock.cleanup, () => core.stop(), () => window?.stop(), () => hc.close());
	return { bridge, core, window, opened };
}

describe("snapshot", () => {
	test("joins core terminals, the layout document and the window's focus", async () => {
		const { bridge, core } = await setup();
		const snap = await bridge.snapshot();
		expect(snap.agents.map((a) => a.name)).toEqual(["cms", "ios", "cart", "rss"]);
		expect(snap.focus).toEqual({ space: "shop", tab: "cms", terminal: "t1", front: true });
		expect(core.calls.find((c) => c.method === "doc.get")?.params).toEqual({ name: "herdr-app" });
	});

	test("a closed window leaves focus empty but the agents live", async () => {
		const { bridge } = await setup({ window: false });
		const snap = await bridge.snapshot();
		expect(snap.focus).toBeNull();
		expect(snap.agents).toHaveLength(4);
	});
});

describe("commands", () => {
	test("focusAgent asks the window, then raises it", async () => {
		const { bridge, window, opened } = await setup();
		expect(await bridge.focusAgent("t3")).toBe("focused");
		expect(
			window!.requests.some((r) => r.do === "agent.focus" && (r.args as { terminal?: string } | undefined)?.terminal === "t3"),
		).toBe(true);
		expect(window!.requests.some((r) => r.do === "terminal.peek")).toBe(false);
		expect(opened).toHaveLength(1);
	});

	test("focusAgent falls back to terminal.peek when agent.focus does not move focus", async () => {
		const { bridge, window, opened } = await setup();
		expect(await bridge.focusAgent("headless/t9")).toBe("peeked");
		expect(window!.requests.at(-1)).toEqual({ do: "terminal.peek", args: { terminal: "headless/t9" } });
		expect(opened).toHaveLength(1);
	});

	test("createTab names the space and folder", async () => {
		const { bridge, window } = await setup();
		await bridge.createTab("shop", "/repo");
		expect(window!.requests.at(-1)).toEqual({ do: "tab.new", args: { space: "shop", folder: "/repo" } });
	});

	test("send goes through the core and surfaces its refusal", async () => {
		const { bridge, core } = await setup();
		await bridge.send("t1", "/review");
		expect(core.calls.at(-1)).toMatchObject({ method: "terminal.send", params: { terminal: "t1", text: "/review" } });
		await expect(bridge.send("t2", "hi")).rejects.toMatchObject({ kind: "blocked" });
	});

	test("sendKeys passes the key names", async () => {
		const { bridge, core } = await setup();
		await bridge.sendKeys("t1", ["esc"]);
		expect(core.calls.at(-1)).toMatchObject({ method: "terminal.keys", params: { terminal: "t1", keys: ["esc"] } });
	});
});

describe("subscribeChanges", () => {
	test("drops size churn and tool-by-tool foreground changes", async () => {
		const { bridge, core } = await setup();
		let changes = 0;
		await bridge.subscribeChanges(() => changes++, () => {});
		core.notify("event", { type: "size", terminal: "t1", data: { cols: 80 } });
		core.notify("event", { type: "foreground", terminal: "t1", data: { cwd: "/nonexistent/cms", name: "git" } });
		await new Promise((resolve) => setTimeout(resolve, 40));
		expect(changes).toBe(0);
		core.notify("event", { type: "foreground", terminal: "t1", data: { cwd: "/elsewhere", name: "claude" } });
		core.notify("event", { type: "status", terminal: "t1", data: { status: { state: "idle" } } });
		core.notify("event", { type: "doc", data: { name: "herdr-app" } });
		await new Promise((resolve) => setTimeout(resolve, 40));
		expect(changes).toBe(3);
	});
});

describe("focus", () => {
	test("says whether Herdr is in front, and assumes it is when that cannot be told", async () => {
		expect((await (await setup({ front: false })).bridge.focus())?.front).toBe(false);
		expect((await (await setup({ front: null })).bridge.focus())?.front).toBe(true);
	});
});
