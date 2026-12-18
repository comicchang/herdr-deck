/**
 * Evangelion UI (https://www.ff.bio/ui/evangelion/components — Original 1995)
 * Exact port of .eu-panel, .eu-dir-card, .eu-kpi-card, .eu-chamber-card & EvaEmergencyHex:
 *   - Edge-to-edge horizontal text (x=6..138, 132px usable width, zero side decorations)
 *   - Subtle 45° chamfered wireframe hull (x=1.5..142.5)
 *   - Authentic typography: DIN Condensed (--eva-telop), SF Mono (--eva-mono),
 *     PingFang SC (CJK titles), horizontally compressed Hiragino Mincho ProN (--eva-mincho)
 *   - Official tokens: --eu-bg #060405, --eu-surface #0b0607, --eu-surface-2 #12090a,
 *     --eu-accent #f08724, --eu-mint #5ee39b, --eu-alert #e31c18, --eu-blue #4c96ff, --eu-ink #f4e8dc
 */
import type { GitInfo } from "./bridge";
import { type FooterItem, footerRow } from "./glyphs";
import type { Term } from "./model";
import { RAM_SVG } from "./ram";
import type { AgentState, Counts } from "./state";

const EU_BG = "#060405";
const EU_SURFACE = "#0b0607";
const EU_SURFACE_2 = "#12090a";
const EU_ACCENT = "#f08724";
const EU_BORDER = "#7d4614"; // rgba(240, 135, 36, 0.5) over #060405
const EU_BORDER_SOFT = "#3f240b"; // rgba(240, 135, 36, 0.24) over #060405
const EU_INK = "#f4e8dc";
const EU_MUTED = "#a39589"; // rgba(244, 232, 220, 0.62)
const EU_DIM = "#6d6057";
const EU_MINT = "#5ee39b";
const EU_MINT_BORDER = "#2e754f";
const EU_ALERT = "#e31c18";
const EU_HEX_RED = "#ff2214";
const EU_HEX_INK = "#120100";
const EU_ALERT_BG = "#160404";
const EU_BLUE = "#4c96ff";
const EU_BLUE_LIT = "#7cc0ff";
const EU_BLUE_BORDER = "#2a528a";
const EU_WHITE = "#ffffff";

const FONT_TELOP = "'DIN Condensed','Avenir Next Condensed','Arial Narrow',sans-serif";
const FONT_SANS = "-apple-system,'PingFang SC','Hiragino Sans','Helvetica Neue',sans-serif";
const FONT_MONO = "'SF Mono',Menlo,Consolas,monospace";
const FONT_MINCHO = "'Hiragino Mincho ProN','YuMincho','Songti SC',Georgia,serif";

export type TileOpts = {
	dim?: boolean;
	focused?: boolean;
	footer?: string;
	footerRed?: boolean;
	mark?: string;
	inScope?: boolean;
};

function shortMachine(machine: string | undefined): string {
	if (!machine) return "";
	const up = machine.toUpperCase();
	if (up === "ALL" || up === "PICK" || up === "LOCAL") return up === "LOCAL" ? "LOC" : up;
	const ipv4 = machine.match(/(\.\d+)$/);
	if (ipv4) return ipv4[1];
	const low = machine.toLowerCase();
	if (low.includes("wsl")) return "WSL";
	const segs = machine.split(/[-_.]+/).filter(Boolean);
	if (segs.length >= 2 && /^\d+$/.test(segs[segs.length - 1])) {
		return (segs[segs.length - 2][0] + segs[segs.length - 1]).toUpperCase();
	}
	return machine.slice(0, 4).toUpperCase();
}

function shortTermId(address: string): string {
	const slash = address.lastIndexOf("/");
	return (slash >= 0 ? address.slice(slash + 1) : address).toUpperCase();
}

function chamferPts(x: number, y: number, w: number, h: number, c = 6): string {
	return [
		`${x + c},${y}`,
		`${x + w - c},${y}`,
		`${x + w},${y + c}`,
		`${x + w},${y + h - c}`,
		`${x + w - c},${y + h}`,
		`${x + c},${y + h}`,
		`${x},${y + h - c}`,
		`${x},${y + c}`,
	].join(" ");
}

/** Authentic EVA horizontally compressed Mincho serif kanji (scaleX 0.78). */
function evaKanji(x: number, y: number, word: string, size: number, fill: string, anchor: "start" | "middle" | "end" = "end"): string {
	return `<g transform="translate(${x},${y}) scale(0.78,1)"><text x="0" y="0" fill="${fill}" font-family="${FONT_MINCHO}" font-size="${size}" font-weight="800" text-anchor="${anchor}">${esc(word)}</text></g>`;
}

/**
 * Borderless-sides EVA horizontal-rule panel (ZERO left/right vertical borders!).
 * Only crisp top & bottom horizontal EVA structural rails so text occupies x=2..142 (140px).
 */
function euPanelShell(
	_id: string,
	border: string,
	bg: string,
	inner: string,
	opts: { focused?: boolean; hazardTop?: boolean } = {},
): string {
	// Per evangelion.css line 772: focus uses crisp warm ivory --eu-ink (#f4e8dc), not green!
	const topCol = opts.focused ? EU_INK : border;
	const barH = opts.focused ? 3 : 2;
	let topHaz = "";
	if (opts.hazardTop) {
		topHaz = `<g>`;
		for (let px = -6; px < 150; px += 9) {
			topHaz += `<polygon points="${px},4 ${px + 4.5},4 ${px + 8},0 ${px + 3.5},0" fill="${EU_ALERT}"/>`;
		}
		topHaz += `</g>`;
	}
	return (
		`<rect width="144" height="144" fill="${bg}"/>` +
		inner +
		(opts.hazardTop ? topHaz : `<rect x="0" y="0" width="144" height="${barH}" fill="${topCol}"/>`) +
		`<rect x="0" y="${144 - barH}" width="144" height="${barH}" fill="${topCol}"/>`
	);
}

/** Full-width .eu-panel-head strip (x=0..144, text x=2..142). */
function euPanelHead(
	leftLabel: string,
	rightTag: string,
	opts: { accent: string; border: string; leftColor?: string; rightColor?: string; headBg?: string; alertTag?: boolean },
): string {
	const maxChars = rightTag.length > 4 ? 15 : 17;
	let s = `<rect x="0" y="2" width="144" height="23" fill="${opts.headBg ?? EU_SURFACE_2}"/>`;
	s += `<line x1="0" y1="25" x2="144" y2="25" stroke="${opts.border}" stroke-width="1"/>`;
	s += `<text x="2" y="19" fill="${opts.leftColor ?? opts.accent}" font-family="${FONT_TELOP}" font-size="14.5" font-weight="700" letter-spacing="0.5">${esc(truncate(leftLabel.toUpperCase(), maxChars))}</text>`;
	if (opts.alertTag) {
		const bw = Math.max(24, [...rightTag].length * 6.4 + 6);
		const bx = 142 - bw;
		s += `<rect x="${bx}" y="7.5" width="${bw}" height="12.5" fill="${EU_ALERT}"/>`;
		s += `<text x="${round(bx + bw / 2)}" y="17" fill="${EU_INK}" font-family="${FONT_MONO}" font-size="8.8" font-weight="800" text-anchor="middle">${esc(rightTag)}</text>`;
	} else {
		s += `<text x="142" y="18" fill="${opts.rightColor ?? EU_MUTED}" font-family="${FONT_MONO}" font-size="9.5" font-weight="700" text-anchor="end">${esc(rightTag)}</text>`;
	}
	return s;
}

/** Full-width .eu-panel footer strip (x=0..144, text x=2..142). */
function euPanelFoot(
	leftText: string,
	rightJp: string,
	opts: { barBg: string; barInk: string; border: string; jpColor?: string },
): string {
	let s = `<rect x="0" y="115" width="144" height="27" fill="${opts.barBg}"/>`;
	s += `<line x1="0" y1="115" x2="144" y2="115" stroke="${opts.border}" stroke-width="1"/>`;
	s += `<text x="2" y="134" fill="${opts.barInk}" font-family="${FONT_TELOP}" font-size="16.5" font-weight="700" letter-spacing="0.6">${esc(truncate(leftText, 15))}</text>`;
	if (rightJp) {
		s += evaKanji(142, 133, rightJp, 13.5, opts.jpColor ?? opts.barInk, "end");
	}
	return s;
}

export function inkOn(hex: string): string {
	const lum = (h: string) => {
		const [r, g, b] = [1, 3, 5].map((i) => {
			const c = parseInt(h.slice(i, i + 2), 16) / 255;
			return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
		});
		return 0.2126 * r + 0.7152 * g + 0.0722 * b;
	};
	const l = lum(hex);
	const onBlack = (l + 0.05) / (lum(EU_BG) + 0.05);
	const onWhite = 1.05 / (l + 0.05);
	return onBlack >= onWhite ? EU_BG : EU_WHITE;
}

function dataUrl(svg: string): string {
	return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}

function esc(s: string): string {
	return s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

function truncate(s: string, maxChars: number): string {
	const chars = [...s];
	if (chars.length <= maxChars) {
		return s;
	}
	return chars.slice(0, maxChars - 1).join("") + "…";
}

function charEm(c: string): number {
	const cp = c.codePointAt(0) ?? 0;
	if (cp > 0x2e7f) return 1.02;
	if (c === " ") return 0.28;
	if (/[ilI1.,:;'!|]/.test(c)) return 0.34;
	if (/[MW@#%&]/.test(c)) return 0.88;
	if (/[A-Z]/.test(c)) return 0.68;
	if (/[0-9]/.test(c)) return 0.6;
	if (/[-_/\\]/.test(c)) return 0.44;
	return 0.57;
}

function measureWidth(value: string, fontSize: number): number {
	let em = 0;
	for (const c of value) {
		em += charEm(c);
	}
	return em * fontSize;
}

function clipToWidth(value: string, maxPx: number, fontSize: number): string {
	if (measureWidth(value, fontSize) <= maxPx) {
		return value;
	}
	const ellW = measureWidth("…", fontSize);
	let out = "";
	let w = 0;
	for (const c of value) {
		const cw = charEm(c) * fontSize;
		if (w + cw + ellW > maxPx) {
			break;
		}
		out += c;
		w += cw;
	}
	return out.replace(/[\s\-_:;,/]+$/, "") + "…";
}

function wrapFixed(raw: string, maxPx: number, fontSize: number, maxLines: number): string[] {
	const cleaned = raw.replace(/\s+/g, " ").trim();
	if (!cleaned) {
		return [];
	}
	const tokens: string[] = [];
	let buf = "";
	const flush = () => {
		if (buf) {
			tokens.push(buf);
			buf = "";
		}
	};
	for (const ch of cleaned) {
		const cp = ch.codePointAt(0) ?? 0;
		if (ch === " ") {
			flush();
			tokens.push(" ");
		} else if (cp > 0x2e7f) {
			flush();
			tokens.push(ch);
		} else if (ch === "/" || ch === ":" || ch === "-" || ch === "_") {
			buf += ch;
			flush();
		} else {
			buf += ch;
		}
	}
	flush();

	const lines: string[] = [];
	let current = "";
	for (let i = 0; i < tokens.length; i++) {
		const tok = tokens[i];
		if (!current && tok === " ") {
			continue;
		}
		const candidate = current + tok;
		if (measureWidth(candidate, fontSize) <= maxPx) {
			current = candidate;
			continue;
		}
		if (lines.length === maxLines - 1) {
			const rest = (current + tokens.slice(i).join("")).trim();
			lines.push(clipToWidth(rest, maxPx, fontSize));
			current = "";
			break;
		}
		if (current.trim()) {
			lines.push(current.trim());
			current = tok === " " ? "" : tok;
			if (measureWidth(current, fontSize) > maxPx) {
				let piece = "";
				let rem = "";
				let split = false;
				for (const c of current) {
					if (!split && measureWidth(piece + c, fontSize) <= maxPx) {
						piece += c;
					} else {
						split = true;
						rem += c;
					}
				}
				if (piece) {
					lines.push(piece);
					current = rem;
				}
			}
		} else {
			let piece = "";
			let rem = "";
			let split = false;
			for (const c of tok) {
				if (!split && measureWidth(piece + c, fontSize) <= maxPx) {
					piece += c;
				} else {
					split = true;
					rem += c;
				}
			}
			lines.push(piece || tok);
			current = rem;
		}
	}
	if (current.trim() && lines.length < maxLines) {
		lines.push(clipToWidth(current.trim(), maxPx, fontSize));
	} else if (current.trim() && lines.length === maxLines) {
		lines[maxLines - 1] = clipToWidth(lines[maxLines - 1] + current, maxPx, fontSize);
	}
	return lines;
}

export function fitName(name: string): { lines: string[]; size: number } {
	return { lines: wrapFixed(name, 130, 15, 2), size: 15 };
}

type StateTheme = {
	bg: string;
	border: string;
	accent: string;
	footBg: string;
	footInk: string;
	jpTag: string;
	hazardTop?: boolean;
};

const STATE_THEME: Record<AgentState, StateTheme> = {
	blocked: {
		bg: EU_ALERT_BG,
		border: EU_ALERT,
		accent: EU_HEX_RED,
		footBg: EU_ALERT,
		footInk: EU_INK,
		jpTag: "緊急",
		hazardTop: true,
	},
	error: {
		bg: EU_ALERT_BG,
		border: EU_ALERT,
		accent: EU_HEX_RED,
		footBg: EU_ALERT,
		footInk: EU_INK,
		jpTag: "異常",
		hazardTop: true,
	},
	unseen: {
		bg: EU_ALERT_BG,
		border: EU_ALERT,
		accent: EU_HEX_RED,
		footBg: EU_ALERT,
		footInk: EU_INK,
		jpTag: "確認",
		hazardTop: true,
	},
	working: {
		bg: EU_SURFACE,
		border: EU_BORDER,
		accent: EU_ACCENT,
		footBg: EU_SURFACE_2,
		footInk: EU_ACCENT,
		jpTag: "稼働",
	},
	busy: {
		bg: EU_SURFACE,
		border: EU_BLUE_BORDER,
		accent: EU_BLUE_LIT,
		footBg: "#0a1220",
		footInk: EU_BLUE_LIT,
		jpTag: "連携",
	},
	idle: {
		bg: EU_SURFACE,
		border: EU_BLUE_BORDER,
		accent: EU_BLUE_LIT,
		footBg: "#0a1220",
		footInk: EU_BLUE_LIT,
		jpTag: "待機",
	},
};

function stateWord(agent: Term, state: AgentState): string {
	const subTag = agent.subagents > 0 ? ` +${agent.subagents}` : "";
	if (agent.subagentAlert && state !== "blocked" && state !== "error") {
		return "SUB ALERT";
	}
	switch (state) {
		case "blocked":
			return agent.kind ? agent.kind.toUpperCase() : "BLOCKED";
		case "error":
			return "ERROR";
		case "working":
			return agent.progress != null ? `RUN ${agent.progress}%${subTag}` : `ACTIVE${subTag}`;
		case "busy":
			return `SUB ×${agent.subagents}`;
		case "unseen":
			return agent.subagentUnseen && agent.turn <= agent.seen ? `SUB NEW +${agent.subagentUnseen}` : "NEED CHECK";
		default:
			return `${(agent.status || "idle").toUpperCase()}${subTag}`;
	}
}

export function agentTile(agent: Term, state: AgentState, info: GitInfo, opt: TileOpts = {}): string {
	const effectiveState: AgentState =
		agent.subagentAlert && state !== "blocked" && state !== "error"
			? "error"
			: (agent.subagentUnseen ?? 0) > 0 && state === "idle"
				? "unseen"
				: state;
	const th = STATE_THEME[effectiveState];
	const isDone = effectiveState === "idle" && agent.status === "done";
	const needsAttention = effectiveState === "blocked" || effectiveState === "error" || effectiveState === "unseen";

	// Keep unified MAGI Amber architectural chrome (--eu-surface / --eu-surface-2 / --eu-border)
	// across ALL non-alert cards; use --eu-mint (#5ee39b) ONLY as a surgical text accent on DONE!
	const bg = needsAttention ? EU_ALERT_BG : EU_SURFACE;
	const border = needsAttention ? EU_ALERT : EU_BORDER;
	const accent = needsAttention ? EU_HEX_RED : EU_ACCENT;
	const footBg = opt.footerRed || needsAttention ? EU_ALERT : EU_SURFACE_2;
	const footInk = opt.footerRed || needsAttention ? EU_INK : isDone ? EU_MINT : th.footInk;
	const jpTag = isDone ? "完了" : th.jpTag;

	const hostTag = shortMachine(agent.machine) || "LOC";
	const badgeText = needsAttention && !agent.machine ? (effectiveState === "unseen" ? "NEW" : "ALERT") : opt.focused && !agent.machine ? "LOCK" : hostTag;
	const sessionTitle = agent.title || (info.repo && info.repo !== agent.name ? info.repo : "") || agent.spaceName;
	const footer = opt.footer ?? stateWord(agent, state);

	let inner = "";
	if (opt.dim) {
		inner += `<g opacity="0.45">`;
	}

	// === TOP .eu-panel-head STRIP (unified MAGI Amber chrome) ===
	inner += euPanelHead(agent.spaceName, badgeText, {
		accent,
		border,
		leftColor: opt.focused ? EU_INK : accent,
		rightColor: opt.focused && !agent.machine ? EU_INK : agent.machine ? accent : EU_MUTED,
		headBg: needsAttention ? "#240606" : EU_SURFACE_2,
		alertTag: needsAttention,
	});

	// === BODY ROW 1: Unit / Manual Name (y=44, full edge-to-edge x=2..142!) ===
	if (agent.roleName) {
		const roleText = agent.roleName.toUpperCase();
		const roleColor = agent.isSubTab ? EU_BLUE_LIT : accent;
		inner += `<text x="2" y="45" fill="${roleColor}" font-family="${FONT_TELOP}" font-size="19" font-weight="700" letter-spacing="0.5">${esc(truncate(roleText, 18))}</text>`;
		inner += `<text x="142" y="43.5" fill="${agent.isSubTab ? EU_BLUE : EU_DIM}" font-family="${FONT_MONO}" font-size="8.8" font-weight="700" text-anchor="end">${agent.isSubTab ? "SUB" : "ROOT"}</text>`;
		inner += `<line x1="0" y1="49.5" x2="144" y2="49.5" stroke="${roleColor}" stroke-opacity="0.28" stroke-width="1"/>`;
	} else {
		inner += `<text x="2" y="42" fill="${EU_MUTED}" font-family="${FONT_MONO}" font-size="10" font-weight="700" letter-spacing="0.5">${esc(shortTermId(agent.address))}</text>`;
		if (agent.appLabel) {
			inner += `<text x="142" y="42" fill="${EU_DIM}" font-family="${FONT_MONO}" font-size="8.8" font-weight="700" text-anchor="end">${esc(agent.appLabel)}</text>`;
		}
		inner += `<line x1="0" y1="47.5" x2="144" y2="47.5" stroke="${border}" stroke-opacity="0.3" stroke-width="1"/>`;
	}

	// === BODY ROW 2: Full-width 140px session title (fixed 14px flush-left, x=2..142, y=67/85/103) ===
	const TITLE_SIZE = 14;
	const TITLE_PITCH = 18;
	const lines = wrapFixed(sessionTitle, 140, TITLE_SIZE, 3);
	lines.forEach((line, i) => {
		inner += `<text x="2" y="${67 + i * TITLE_PITCH}" fill="${EU_INK}" font-family="${FONT_SANS}" font-size="${TITLE_SIZE}" font-weight="600">${esc(line)}</text>`;
	});

	// === BOTTOM .eu-panel FOOTER (y=115..142) ===
	inner += euPanelFoot(footer, jpTag, {
		barBg: footBg,
		barInk: footInk,
		border: needsAttention ? EU_ALERT : border,
		jpColor: needsAttention ? EU_INK : footInk,
	});

	if (opt.dim) {
		inner += `</g>`;
	}
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 144">${euPanelShell("p_agent", border, bg, inner, { focused: Boolean(opt.focused && !opt.dim), hazardTop: th.hazardTop })}</svg>`;
	return dataUrl(svg);
}

const STATES: { state: AgentState; colour: string; word: string }[] = [
	{ state: "blocked", colour: EU_HEX_RED, word: "BLOCKED" },
	{ state: "error", colour: EU_ALERT, word: "ERROR" },
	{ state: "unseen", colour: EU_ALERT, word: "NEED YOU" },
	{ state: "working", colour: EU_ACCENT, word: "ACTIVE" },
	{ state: "busy", colour: EU_BLUE_LIT, word: "SUB-AGT" },
	{ state: "idle", colour: EU_MINT, word: "NOMINAL" },
];

export type SummaryLook = "list" | "ring";

export type SummaryOpts = {
	dim?: boolean;
	footer?: string;
	footerRed?: boolean;
	scoped?: boolean;
	spaceCount?: number;
	globalAlert?: { urgent: number; unseen: number };
};

/** Clean EvaEmergencyHex inside unified .eu-panel shell when any agent needs attention. */
function emergencyHexSvg(word: string, subCount: string, caption: string): string {
	const cx = 72;
	const cy = 70;
	const rx = 52;
	const ry = 38;
	const hex = `${cx - rx / 2},${cy - ry} ${cx + rx / 2},${cy - ry} ${cx + rx},${cy} ${cx + rx / 2},${cy + ry} ${cx - rx / 2},${cy + ry} ${cx - rx},${cy}`;
	const upTri = `${cx},${cy - 29} ${cx + 12},${cy - 11} ${cx - 12},${cy - 11}`;
	const downTri = `${cx - 12},${cy + 11} ${cx + 12},${cy + 11} ${cx},${cy + 29}`;

	let inner = "";
	inner += euPanelHead("MAGI·RED", "ALERT", {
		accent: EU_HEX_RED,
		border: EU_ALERT,
		headBg: "#240505",
		alertTag: true,
	});
	inner += `<polygon points="${hex}" fill="${EU_HEX_RED}"/>`;
	inner += `<polygon points="${upTri}" fill="${EU_HEX_INK}"/>`;
	inner += `<polygon points="${downTri}" fill="${EU_HEX_INK}"/>`;
	inner += `<text x="${cx}" y="${cy + 6}" fill="${EU_HEX_INK}" font-family="${FONT_TELOP}" font-size="19.5" font-weight="700" letter-spacing="0.8" text-anchor="middle">${esc(word)}</text>`;
	inner += euPanelFoot(`${caption} ${subCount}`, "非常事態", {
		barBg: EU_ALERT,
		barInk: EU_INK,
		border: EU_HEX_RED,
	});
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 144">${euPanelShell("p_emg", EU_ALERT, EU_ALERT_BG, inner, { hazardTop: true })}</svg>`;
	return dataUrl(svg);
}

/**
 * Key 0 (Summary): Clean .eu-panel MAGI 3-Chambers (normal) or EvaEmergencyHex (alert).
 */
export function summaryTile(counts: Counts | null, _look: SummaryLook, opt: SummaryOpts = {}): string {
	const urgent = opt.globalAlert?.urgent ?? (counts ? counts.blocked + counts.error : 0);
	const unseen = opt.globalAlert?.unseen ?? (counts ? counts.unseen : 0);

	if (urgent > 0) {
		return emergencyHexSvg("EMERGENCY", `×${urgent}`, "ALERT");
	}
	if (unseen > 0) {
		return emergencyHexSvg("ATTENTION", `×${unseen}`, "NEED");
	}

	const isScoped = Boolean(opt.scoped);
	const accent = isScoped ? EU_BLUE_LIT : EU_ACCENT;
	const border = isScoped ? EU_BLUE_BORDER : EU_BORDER;

	let inner = "";
	if (opt.dim) {
		inner += `<g opacity="0.45">`;
	}
	inner += euPanelHead(isScoped ? "MAGI·SPC" : "MAGI·01", isScoped ? "SPC" : "SYS", {
		accent,
		border,
		headBg: EU_SURFACE_2,
	});

	const running = counts ? counts.working + counts.busy : 0;
	const done = counts ? counts.idle : 0;
	const spaces = opt.spaceCount ?? (counts ? counts.total : 0);

	// Clean MAGI 3-chambers in unified amber chrome (mint ONLY on DONE number & NOMINAL text!)
	inner += `<polygon points="32,31 112,31 112,57 104,66 40,66 32,57" fill="${EU_SURFACE_2}" stroke="${border}" stroke-width="1.2"/>`;
	inner += `<text x="72" y="42" fill="${EU_MUTED}" font-family="${FONT_MONO}" font-size="7.2" font-weight="700" letter-spacing="0.5" text-anchor="middle">SPACES</text>`;
	inner += `<text x="72" y="61" fill="${EU_INK}" font-family="${FONT_TELOP}" font-size="22" font-weight="700" text-anchor="middle">${counts ? String(spaces) : "–"}</text>`;

	inner += `<polygon points="2,71 69,71 69,108 10,108 2,100" fill="${EU_SURFACE_2}" stroke="${EU_BORDER}" stroke-width="1.2"/>`;
	inner += `<text x="36" y="82" fill="${EU_MUTED}" font-family="${FONT_MONO}" font-size="7" font-weight="700" letter-spacing="0.4" text-anchor="middle">RUNNING</text>`;
	inner += `<text x="36" y="103" fill="${EU_ACCENT}" font-family="${FONT_TELOP}" font-size="22" font-weight="700" text-anchor="middle">${counts ? String(running) : "—"}</text>`;

	inner += `<polygon points="75,71 142,71 142,100 134,108 75,108" fill="${EU_SURFACE_2}" stroke="${EU_BORDER}" stroke-width="1.2"/>`;
	inner += `<text x="108" y="82" fill="${EU_MUTED}" font-family="${FONT_MONO}" font-size="7" font-weight="700" letter-spacing="0.4" text-anchor="middle">DONE</text>`;
	inner += `<text x="108" y="103" fill="${EU_MINT}" font-family="${FONT_TELOP}" font-size="22" font-weight="700" text-anchor="middle">${counts ? String(done) : "—"}</text>`;

	const leftStatus = opt.footer ? truncate(opt.footer, 12) : isScoped ? "◄ ALL SPACES" : "NOMINAL";
	inner += euPanelFoot(leftStatus, isScoped ? "全体" : "可決", {
		barBg: EU_SURFACE_2,
		barInk: isScoped ? EU_ACCENT : EU_MINT,
		border,
	});

	if (opt.dim) {
		inner += `</g>`;
	}
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 144">${euPanelShell("p_magi", border, EU_SURFACE, inner)}</svg>`;
	return dataUrl(svg);
}

export type ControlFace = {
	caption: string;
	badge?: string;
	value: string;
	footer: string;
	tone: "blue" | "green" | "mauve";
	color?: string;
	fill?: string;
	dim?: boolean;
	alertCount?: number;
	flash?: { text: string; ok: boolean };
};

const TONE: Record<ControlFace["tone"], string> = { blue: EU_BLUE_LIT, green: EU_MINT, mauve: EU_ACCENT };

/** Key 1 (SPACES): Clean .eu-kpi-card / .eu-dir-card with edge-to-edge DIN Condensed label. */
export function controlTile(face: ControlFace): string {
	const hasAlert = Boolean(face.alertCount && face.alertCount > 0);
	const accent = hasAlert ? EU_HEX_RED : (face.fill ?? TONE[face.tone]);
	const border = hasAlert ? EU_ALERT : face.tone === "green" ? EU_MINT_BORDER : face.tone === "blue" ? EU_BLUE_BORDER : EU_BORDER;
	const bg = hasAlert ? EU_ALERT_BG : EU_SURFACE;
	const badge = face.badge === "NEW" ? "NEW" : (shortMachine(face.badge) || "ALL");

	let inner = "";
	if (face.dim) {
		inner += `<g opacity="0.45">`;
	}

	inner += euPanelHead(face.caption, badge, {
		accent,
		border,
		headBg: hasAlert ? "#240505" : face.tone === "green" ? "#091810" : face.tone === "blue" ? "#0a1220" : EU_SURFACE_2,
		rightColor: accent,
		alertTag: hasAlert,
	});

	// Subtle horizontal rule watermark (no busy graphics behind text)
	inner += `<line x1="0" y1="70" x2="144" y2="70" stroke="${accent}" stroke-opacity="0.1" stroke-width="1"/>`;

	const rawVal = face.value.toUpperCase();
	if (rawVal === "+") {
		inner += text(72, 90, "+", 58, accent, 700, FONT_TELOP);
	} else if ([...rawVal].length <= 5) {
		inner += text(72, 84, rawVal, 44, EU_INK, 700, FONT_TELOP);
	} else {
		const lines = wrapFixed(rawVal, 140, 20, 2);
		const startY = lines.length === 1 ? 78 : 66;
		lines.forEach((line, i) => {
			inner += `<text x="2" y="${startY + i * 24}" fill="${EU_INK}" font-family="${FONT_TELOP}" font-size="22" font-weight="700" letter-spacing="0.5">${esc(line)}</text>`;
		});
	}

	const barBg = face.flash ? (face.flash.ok ? "#091810" : EU_ALERT) : hasAlert ? EU_ALERT : face.tone === "green" ? "#091810" : face.tone === "blue" ? "#0a1220" : EU_SURFACE_2;
	const barInk = face.flash ? (face.flash.ok ? EU_MINT : EU_INK) : hasAlert ? EU_INK : accent;
	const leftFoot = face.flash ? face.flash.text : hasAlert ? `! ${face.alertCount} ALERT` : face.footer.toUpperCase();
	inner += euPanelFoot(leftFoot, hasAlert ? "警報" : face.tone === "green" ? "新規" : "区域", { barBg, barInk, border });

	if (face.dim) {
		inner += `</g>`;
	}
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 144">${euPanelShell("p_ctrl", border, bg, inner, { hazardTop: hasAlert })}</svg>`;
	return dataUrl(svg);
}

function text(x: number, y: number, value: string, size: number, colour: string, weight: number, family = FONT_SANS): string {
	return `<text x="${x}" y="${round(y)}" fill="${colour}" font-family="${family}" font-size="${size}" font-weight="${weight}" text-anchor="middle">${esc(value)}</text>`;
}

function round(n: number): number {
	return Number(n.toFixed(2));
}

export function pagerTile(left: boolean, current: number, total: number, dim: boolean): string {
	const more = left ? current > 1 : current < total;
	const accent = more ? EU_ACCENT : EU_DIM;
	const border = more ? EU_BORDER : EU_BORDER_SOFT;

	let inner = "";
	if (dim) {
		inner += `<g opacity="0.45">`;
	}
	inner += euPanelHead(left ? "PREV" : "NEXT", `${current}/${total}`, { accent, border });
	const chevron = left ? "M86 44 L54 70 L86 96" : "M58 44 L90 70 L58 96";
	inner += `<path d="${chevron}" fill="none" stroke="${accent}" stroke-width="7" stroke-linecap="square" stroke-linejoin="miter"/>`;
	inner += euPanelFoot(`${String(current).padStart(2, "0")} / ${String(total).padStart(2, "0")}`, "頁", {
		barBg: EU_SURFACE_2,
		barInk: more ? EU_INK : EU_DIM,
		border,
	});
	if (dim) {
		inner += `</g>`;
	}
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 144">${euPanelShell("p_page", border, EU_SURFACE, inner)}</svg>`;
	return dataUrl(svg);
}

export function backTile(): string {
	let inner = euPanelHead("RETURN", "ESC", { accent: EU_ACCENT, border: EU_BORDER });
	inner += `<path d="M86 44 L54 70 L86 96" fill="none" stroke="${EU_ACCENT}" stroke-width="7" stroke-linecap="square" stroke-linejoin="miter"/>`;
	inner += euPanelFoot("BACK", "戻", { barBg: EU_SURFACE_2, barInk: EU_ACCENT, border: EU_BORDER });
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 144">${euPanelShell("p_back", EU_BORDER, EU_SURFACE, inner)}</svg>`;
	return dataUrl(svg);
}

export function scopeOptionTile(name: string, color: string | undefined, counts: Counts, current: boolean, machine?: string): string {
	const urgent = counts.blocked + counts.error;
	const accent = urgent ? EU_HEX_RED : current ? EU_MINT : (color || (machine ? EU_ACCENT : EU_BLUE_LIT));
	const border = urgent ? EU_ALERT : current ? EU_MINT_BORDER : machine ? EU_BORDER : EU_BLUE_BORDER;
	const hostTag = shortMachine(machine || "LOCAL");

	let inner = euPanelHead("SPACE", hostTag, {
		accent,
		border,
		rightColor: accent,
		headBg: urgent ? "#240505" : current ? "#091810" : EU_SURFACE_2,
		alertTag: urgent > 0,
	});
	const lines = wrapFixed(name.toUpperCase(), 140, 18, 2);
	lines.forEach((line, i) => {
		inner += `<text x="2" y="${62 + i * 22}" fill="${EU_INK}" font-family="${FONT_TELOP}" font-size="21" font-weight="700" letter-spacing="0.5">${esc(line)}</text>`;
	});
	if (urgent) {
		inner += `<text x="2" y="104" fill="${EU_HEX_RED}" font-family="${FONT_MONO}" font-size="10.5" font-weight="800">! ${urgent} ALERT</text>`;
	}
	inner += euPanelFoot(`${counts.total} UNIT${counts.total === 1 ? "" : "S"}`, urgent ? "緊急" : current ? "選択" : "区域", {
		barBg: urgent ? EU_ALERT : current ? "#091810" : EU_SURFACE_2,
		barInk: urgent ? EU_INK : accent,
		border,
	});
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 144">${euPanelShell("p_opt", border, urgent ? EU_ALERT_BG : EU_SURFACE, inner, { focused: current, hazardTop: urgent > 0 })}</svg>`;
	return dataUrl(svg);
}

export function openTile(): string {
	return dataUrl(RAM_SVG);
}

export function emptyTile(slot?: number): string {
	const num = String(slot !== undefined ? slot + 1 : 0).padStart(2, "0");
	const monolithInk = "#8a5a32";
	const ghostBorder = "#1f130a";
	const inner =
		`<g opacity="0.34">` +
		`<text x="72" y="34" fill="${monolithInk}" font-family="${FONT_MONO}" font-size="10.5" font-weight="700" letter-spacing="3.5" text-anchor="middle" opacity="0.72">SEELE</text>` +
		`<text x="72" y="88" fill="${monolithInk}" font-family="${FONT_TELOP}" font-size="56" font-weight="700" letter-spacing="2" text-anchor="middle">${num}</text>` +
		`<line x1="34" y1="98" x2="110" y2="98" stroke="${monolithInk}" stroke-width="1" opacity="0.5"/>` +
		`<text x="72" y="116" fill="${monolithInk}" font-family="${FONT_TELOP}" font-size="13.5" font-weight="700" letter-spacing="2.4" text-anchor="middle">SOUND ONLY</text>` +
		`</g>`;
	return dataUrl(
		`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 144">${euPanelShell(`p_empty_${num}`, ghostBorder, EU_BG, inner)}</svg>`,
	);
}

export function newSpaceTile(dim: boolean): string {
	let inner = "";
	if (dim) {
		inner += `<g opacity="0.45">`;
	}
	inner += euPanelHead("SPACE", "NEW", { accent: EU_MINT, border: EU_MINT_BORDER });
	inner += `<text x="72" y="86" fill="${EU_MINT}" font-family="${FONT_TELOP}" font-size="48" font-weight="700" text-anchor="middle">+</text>`;
	inner += euPanelFoot("NEW SPACE", "追加", { barBg: "#091810", barInk: EU_MINT, border: EU_MINT_BORDER });
	if (dim) {
		inner += `</g>`;
	}
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 144">${euPanelShell("p_new", EU_MINT_BORDER, EU_SURFACE, inner)}</svg>`;
	return dataUrl(svg);
}

function messageTile(lines: string[], color: string): string {
	const border = color === EU_ALERT ? EU_ALERT : EU_BORDER;
	let inner = "";
	let y = 78 - 14 * (lines.length - 1);
	for (const line of lines) {
		inner += `<text x="72" y="${y}" fill="${color}" font-family="${FONT_TELOP}" font-size="22" font-weight="700" letter-spacing="1" text-anchor="middle">${esc(truncate(line, 12))}</text>`;
		y += 28;
	}
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 144 144">${euPanelShell("p_msg", border, EU_SURFACE, inner, { hazardTop: color === EU_ALERT })}</svg>`;
	return dataUrl(svg);
}

export function connectingTile(): string {
	return messageTile(["HERDR", "SYNCING…"], EU_ACCENT);
}

export function noAgentsTile(scope: string): string {
	return messageTile(["NO UNITS", scope === "ALL" ? "STANDBY" : scope.toUpperCase()], EU_MUTED);
}

export function offlineTile(): string {
	return messageTile(["LINK LOST", "OFFLINE"], EU_ALERT);
}

export const _FONT_TELOP = FONT_TELOP;
export const _footerRow = footerRow;
export type _FooterItem = FooterItem;
export const _STATES = STATES;
