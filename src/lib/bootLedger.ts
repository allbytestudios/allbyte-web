// Boot ledger: a crash trail that survives the tab being killed.
//
// iOS kills a WebContent process that goes over its memory limit (jetsam) with
// no warning: no pagehide, no error event, no last beacon. The watchdog's boot
// reports never fire, so the owner's iPad (2026-12-06, bead zb4ac) died on
// every load and told us nothing. The tab dies 4-9s after index.pck lands,
// while the engine compiles.
//
// So while a load is in flight we write a small trail of where it has got to
// into localStorage, every poll tick. A load that finishes clears it. If the
// NEXT /play/ load finds a trail that never finished, the previous load died
// mid-boot, and the trail (last stage, last engine log line, which files had
// arrived, how long it ran) goes out as a boot_failure report,
// "killed_previous_load". iOS auto-reloads a crashed tab, so this normally
// files within seconds of the crash.
//
// Cost: one small localStorage write per 500ms tick, during load only.

import { sendBootReport, consoleTail } from "./bootReport";

const KEY = "allbyte_boot_ledger";
// A trail older than this is a closed tab from long ago, not a crash we can
// say anything useful about.
const STALE_MS = 30 * 60 * 1000;
const MAX_CRUMBS = 40;

interface Crumb {
  t: number; // ms since the load started
  s: string; // stage / short state
}
interface Ledger {
  id: string;
  startedAt: number;
  version: string;
  last: Record<string, string | number>; // latest snapshot, overwritten each tick
  crumbs: Crumb[]; // stage changes only
  logTail: string[];
  kills: number; // consecutive killed loads before this one
}

let cur: Ledger | null = null;
let lastStage = "";
const seen = new Set<string>();

function read(): Ledger | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Ledger) : null;
  } catch {
    return null;
  }
}
function write() {
  if (!cur) return;
  try {
    localStorage.setItem(KEY, JSON.stringify(cur));
  } catch {
    /* storage full or blocked — the load itself is unaffected */
  }
}

/**
 * True when the last /play/ load on this device died mid-boot: an unfinished,
 * recent trail that doesn't end in the player leaving or our own self-heal.
 * Read BEFORE startBootLedger replaces the trail. /play/ uses it to fall back
 * to the memory-safe lite boot after a crash.
 */
export function previousLoadDied(): boolean {
  const prev = read();
  if (!prev || Date.now() - prev.startedAt >= STALE_MS) return false;
  const last = prev.crumbs[prev.crumbs.length - 1]?.s ?? "";
  return !["pagehide", "hidden", "self_heal_reload"].includes(last);
}

/**
 * Begin a load. Files the previous load's trail first if it never finished.
 * Call when the game iframe is about to mount.
 */
export function startBootLedger(version: string, meta: Record<string, unknown>): void {
  if (typeof window === "undefined") return;
  const prev = read();
  let kills = 0;
  if (prev && Date.now() - prev.startedAt < STALE_MS) {
    kills = (prev.kills || 0) + 1;
    const lastCrumb = prev.crumbs[prev.crumbs.length - 1];
    sendBootReport(
      "killed_previous_load",
      `previous load died at "${lastCrumb?.s ?? "start"}" after ${prev.last.elapsedMs ?? "?"}ms (kill #${kills})`,
      prev.logTail,
      {
        ...meta,
        prevVersion: prev.version,
        prevStartedAt: new Date(prev.startedAt).toISOString(),
        prevCrumbs: prev.crumbs.map((c) => `${c.t}:${c.s}`).join(" > ").slice(0, 1500),
        prevLast: prev.last,
        consecutiveKills: kills,
      },
    );
  }
  cur = {
    id: Math.random().toString(36).slice(2, 10),
    startedAt: Date.now(),
    version,
    last: {},
    crumbs: [],
    logTail: [],
    kills,
  };
  lastStage = "";
  seen.clear();
  crumb("iframe_mount");
  // Tell a kill apart from the player leaving: a crash fires neither of these,
  // so a trail ending in "hidden"/"pagehide" was a closed or backgrounded tab
  // (or iOS evicting a background tab), not a mid-boot jetsam.
  if (!listening) {
    listening = true;
    window.addEventListener("pagehide", () => crumb("pagehide"));
    document.addEventListener("visibilitychange", () =>
      crumb(document.visibilityState === "hidden" ? "hidden" : "visible"),
    );
  }
}
let listening = false;

/**
 * Record a stage change (deduped against the previous stage). `once` records a
 * milestone only the first time, for stages the poller re-reports every tick.
 */
export function crumb(stage: string, once = false): void {
  if (!cur || stage === lastStage) return;
  if (once) {
    if (seen.has(stage)) return;
    seen.add(stage);
  }
  lastStage = stage;
  cur.crumbs.push({ t: Date.now() - cur.startedAt, s: stage.slice(0, 80) });
  if (cur.crumbs.length > MAX_CRUMBS) cur.crumbs.splice(1, 1); // keep the first
  write();
}

/** Per-tick snapshot from the load poller. */
export function tickBootLedger(snap: Record<string, string | number>, logs: unknown): void {
  if (!cur) return;
  cur.last = { ...snap, elapsedMs: Date.now() - cur.startedAt };
  cur.logTail = consoleTail(logs).slice(-25);
  write();
}

/** The load reached an interactive title: nothing to report next time. */
export function finishBootLedger(): void {
  cur = null;
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* nothing to clear */
  }
}
