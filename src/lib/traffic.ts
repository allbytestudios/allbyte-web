// Site traffic + navigation panel data layer. Reads the admin-gated aggregate
// from the allbyte-studio-traffic stack (daily aggregator over the CloudFront
// access logs; render-ready page-hit bars + a pre-computed user-flow Sankey).
// Same admin gate as the play funnel: server verifies the Bearer JWT + tier.

// ReadEndpoint of the allbyte-studio-traffic stack (us-east-1). CORS allows
// https://allbyte.studio + http://localhost:4321, so dev hits it directly too.
export const TRAFFIC_URL =
  "https://5ouei12hh0.execute-api.us-east-1.amazonaws.com/traffic";

export interface SankeyNode {
  x: number; y: number; w: number; h: number;
  color: string; label: string; col: number; val: number;
}
export interface SankeyRibbon { d: string; color: string; op: number; tip: string; }
export interface SankeyLabel {
  x: number; y: number; anchor: string; text: string; pct?: string; cls: string;
}
export interface SankeyColhead { x: number; anchor: string; text: string; }
export interface Sankey {
  viewBox: string; h: number;
  nodes: SankeyNode[]; ribbons: SankeyRibbon[];
  labels: SankeyLabel[]; colheads: SankeyColhead[];
}

export interface TrafficMeta {
  date_range: [string, string];
  n_files: number;
  raw_page_hits: number;
  bot_hits: number;
  bot_pct: number;
  /**
   * Our own Deploy QA / smoke runs against prod, removed from the figures above.
   * They used to read as play traffic and swamped the real players (~50:1 on the
   * busiest deploy days), which is what made this panel disagree with the play
   * funnel. Surfaced rather than silently dropped so a misfiring filter is
   * visible. Optional: aggregates written before the filter shipped lack them.
   */
  ci_hits?: number;
  ci_ips?: number;
  human_pageviews: number;
  n_sessions: number;
  avg_pages: number;
  mobile_pct: number;
  desktop_pct: number;
  generatedAt: number;
}
export interface Traffic {
  meta: TrafficMeta;
  /**
   * Plays per UTC day as the CDN saw them: one entry per sessionised request for
   * the game's main pack. This is the measurement the play beacon cannot make —
   * a privacy browser blocks the beacon but still has to ask the CDN for the
   * pack. It is NOT a superset: a returning player served by the service worker
   * never re-requests the pack, so the beacon sees them and this does not.
   * Shown alongside the beacon series rather than replacing it.
   */
  game_daily?: [string, number][];
  /**
   * Minutes per UTC day, measured as the span between a session's first and
   * last request. A LOWER BOUND: the CDN only hears from a client when the page
   * or game asks for something, so quiet play inside one scene is invisible.
   * The beacon's played_s is the precise figure — this one's value is that it
   * still exists for players whose browser blocks the beacon.
   */
  game_minutes_daily?: [string, number][];
  /** Longest sessions as [day, minutes], no addresses. Aggregate only. */
  game_sessions?: [string, number][];
  /** Per address: [host, visits, page views]. Missing in aggregates from before 2027-01-01. */
  sites?: [string, number, number][];
  /** Everything each distribution served, bots and files included. The Academy has only this: no visits are logged there. */
  totals?: { name: string; requests: number; bytes: number }[];
  /**
   * Jacquard Academy's own daily totals. A browser counts once a day, and no one is identified, so these are browsers
   * and not people. The last 30 days, and `months` a year. `days` is [day, visitors, new, started or finished a
   * lesson, minutes in lessons], `sessions` is [minutes, how many lasted at least that], and `lessons` is
   * [name, started, finished, minutes].
   */
  academy?: {
    since: string | null;
    days: [string, number, number, number, number][];
    months: [string, number][];
    sessions: [number, number][];
    lessons: [string, number, number, number][];
  };
  top_pages: [string, number, string][];
  section_totals: [string, number][];
  entry_sources: [string, number][];
  ext_referrers: [string, number][];
  device_split: { mobile: number; desktop: number };
  sankey: Sankey;
}

// Section palette — matches the site "Engine" accent family. Shared by the bar
// chart (page section) and the Sankey (node colouring is baked server-side).
export const SECTION_COLOR: Record<string, string> = {
  home: "#a7f3d0", play: "#5eead4", devlog: "#7dd3fc",
  console: "#c4b5fd", other: "#fcd34d", nesis: "#fda4af", lasse: "#fbbf24",
};
export const SECTION_LABEL: Record<string, string> = {
  home: "Home", play: "Play", devlog: "Devlog",
  console: "Dev console", other: "Other pages",
  nesis: "Chronicles of Nesis", lasse: "Lasse Engine",
};

/** Admin-gated fetch. Returns null when there's no aggregate yet. */
export async function fetchTraffic(token: string): Promise<Traffic | null> {
  const res = await fetch(TRAFFIC_URL, {
    cache: "no-store",
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  const data = await res.json();
  if (!data || (data as any).empty) return null;
  return data as Traffic;
}
