<script lang="ts">
  import { auth } from "../lib/auth.svelte.ts";
  import { isAdmin } from "../lib/tier";
  import { onMount } from "svelte";
  import {
    fetchTraffic, SECTION_COLOR, SECTION_LABEL, type Traffic,
  } from "../lib/traffic";

  let loading = $state(true);
  let error = $state<string | null>(null);
  let data = $state<Traffic | null>(null);

  let viewerIsAdmin = $derived(isAdmin(auth.currentUser));

  onMount(async () => {
    let waited = 0;
    while (!auth.authReady && waited < 5000) {
      await new Promise((r) => setTimeout(r, 100));
      waited += 100;
    }
    if (!isAdmin(auth.currentUser)) {
      loading = false;
      return;
    }
    await load();
  });

  async function load() {
    loading = true;
    error = null;
    try {
      data = await fetchTraffic(auth.authToken ?? "");
    } catch (err: any) {
      error = err?.message ?? String(err);
    } finally {
      loading = false;
    }
  }

  let maxPage = $derived(
    data ? Math.max(1, ...data.top_pages.map((p) => p[1])) : 1
  );
  let totalSectionPv = $derived(
    data ? data.section_totals.reduce((s, [, v]) => s + v, 0) : 0
  );
  function pageLabel(p: string): string {
    return p === "/" ? "/ (home)" : p;
  }
  function when(ts: number): string {
    return new Date(ts * 1000).toLocaleString();
  }
</script>

<div class="traffic">
  {#if loading}
    <p class="muted">Loading traffic…</p>
  {:else if !viewerIsAdmin}
    <p class="muted">Admin only. Sign in with the owner account to view site traffic.</p>
  {:else if error}
    <p class="err">Couldn’t load traffic: {error}</p>
    <button class="btn" onclick={load}>Retry</button>
  {:else if !data}
    <p class="muted">No aggregate yet — the daily job writes it from the CDN logs. Check back after the next run.</p>
    <button class="btn" onclick={load}>Refresh</button>
  {:else}
    <div class="head">
      <span class="muted">
        {data.meta.date_range[0]} → {data.meta.date_range[1]} ·
        bot &amp; crawler traffic removed ({data.meta.bot_pct}% of page requests){#if data.meta.ci_hits},
        including {data.meta.ci_hits.toLocaleString()} hits from own CI{/if} ·
        updated {when(data.meta.generatedAt)}
      </span>
      <button class="btn" onclick={load}>Refresh</button>
    </div>

    <div class="cards">
      <div class="card accent">
        <div class="num">{data.meta.n_sessions.toLocaleString()}</div>
        <div class="lbl">Sessions <span class="sub">unique visits</span></div>
      </div>
      <div class="card">
        <div class="num">{data.meta.human_pageviews.toLocaleString()}</div>
        <div class="lbl">Page views <span class="sub">humans only</span></div>
      </div>
      <div class="card">
        <div class="num">{data.meta.avg_pages}</div>
        <div class="lbl">Pages / session <span class="sub">bounce-leaning</span></div>
      </div>
      <div class="card">
        <div class="num">{data.meta.mobile_pct}<span class="pctsign">%</span></div>
        <div class="lbl">Mobile <span class="sub">{data.meta.desktop_pct}% desktop</span></div>
      </div>
    </div>

    {#if data.sites && data.totals}
      <section>
        <h3>By site</h3>
        <div class="cols2">
          <table>
            <thead><tr><th>Address</th><th class="tnum">Visits</th><th class="tnum">Page views</th></tr></thead>
            <tbody>
              {#each data.sites as [host, visits, views] (host)}
                <tr><td>{host}</td><td class="tnum">{visits.toLocaleString()}</td><td class="tnum">{views.toLocaleString()}</td></tr>
              {/each}
            </tbody>
          </table>
          <table>
            <thead><tr><th>Everything served</th><th class="tnum">Requests</th><th class="tnum">GB</th></tr></thead>
            <tbody>
              {#each data.totals as t (t.name)}
                <tr><td>{t.name}</td><td class="tnum">{t.requests.toLocaleString()}</td><td class="tnum">{(t.bytes / 1e9).toFixed(1)}</td></tr>
              {/each}
            </tbody>
          </table>
        </div>
        <p class="cap after">
          The right side counts bots, files and game downloads too. Jacquard Academy keeps no log of visits, so it has
          its own totals below.
        </p>
      </section>
    {/if}

    {#if data.academy}
      {@const a = data.academy}
      {@const sum = (i: 1 | 2 | 3 | 4) => a.days.reduce((n, day) => n + day[i], 0)}
      {@const top = Math.max(1, ...a.days.map((d) => d[1]))}
      {@const sessions = a.sessions[0][1]}
      {@const most = Math.max(1, ...a.lessons.map((l) => l[3]))}
      <section>
        <h3>Jacquard Academy <span class="sub">(last 30 days)</span></h3>
        {#if !a.since}
          <p class="cap">Nothing counted yet.</p>
        {:else}
          <div class="cards">
            <div class="card accent">
              <div class="num">{(a.months.at(-1)?.[1] ?? 0).toLocaleString()}</div>
              <div class="lbl">Visitors in {a.months.at(-1)?.[0]} <span class="sub">each browser once; {sum(2).toLocaleString()} new in 30 days</span></div>
            </div>
            <div class="card"><div class="num">{sessions.toLocaleString()}</div><div class="lbl">Lesson sessions <span class="sub">a minute or more</span></div></div>
            <div class="card"><div class="num">{sessions ? Math.round(sum(4) / sessions) : 0}<span class="pctsign"> min</span></div><div class="lbl">Average session <span class="sub">active time in lessons</span></div></div>
            <div class="card"><div class="num">{(sum(4) / 60).toFixed(1)}<span class="pctsign"> h</span></div><div class="lbl">In lessons <span class="sub">all visitors together</span></div></div>
          </div>
          <div class="days" role="img" aria-label="Academy visitors per day, and how many of them started or finished a lesson">
            {#each a.days as [day, visitors, fresh, learners, minutes] (day)}
              <div class="day" title="{day}: {visitors} visitors, {fresh} new, {learners} started or finished a lesson, {minutes} minutes in lessons">
                <i style="height:{(visitors / top) * 100}%"></i><b style="height:{(Math.min(learners, visitors) / top) * 100}%"></b>
              </div>
            {/each}
          </div>
          <p class="cap">Visitors per day, up to {top}. The dark part started or finished a lesson that day.</p>
          <p class="cap">
            How long sessions last:
            {#each a.sessions.slice(1) as [minutes, n], i (minutes)}{i ? ", " : " "}<b>{sessions ? Math.round((n / sessions) * 100) : 0}%</b> reach {minutes} min{/each}.
          </p>
          <table>
            <thead><tr><th>Lesson</th><th>Time spent</th><th class="tnum">Minutes</th><th class="tnum">Started</th><th class="tnum">Finished</th></tr></thead>
            <tbody>
              {#each a.lessons as [name, started, finished, minutes] (name)}
                <tr>
                  <td>{name}</td>
                  <td class="spent"><div class="bar"><div class="fill learn" style="width:{(minutes / most) * 100}%"></div></div></td>
                  <td class="tnum">{minutes.toLocaleString()}</td><td class="tnum">{started.toLocaleString()}</td><td class="tnum">{finished.toLocaleString()}</td>
                </tr>
              {:else}
                <tr><td colspan="5">No lesson used yet.</td></tr>
              {/each}
            </tbody>
          </table>
          <p class="cap after">
            Counted since {a.since}. These are browsers, not people: someone on two devices counts twice, and a
            shared computer counts once. Browsers that ask not to be tracked aren’t counted.
          </p>
        {/if}
      </section>
    {/if}

    <!-- Top pages -->
    <section>
      <h3>Pages hit most <span class="sub">(human page views · <code>/test/</code> is this console, not public)</span></h3>
      <div class="bars">
        {#each data.top_pages as [path, cnt, sec] (path)}
          <div class="bar-row">
            <span class="bar-label" title={path}>{pageLabel(path)}</span>
            <div class="bar">
              <div class="fill" style="width:{(cnt / maxPage) * 100}%;background:{SECTION_COLOR[sec] ?? 'var(--ink-soft)'}"></div>
            </div>
            <span class="bar-n">{cnt}</span>
          </div>
        {/each}
      </div>
      <div class="legend">
        {#each data.section_totals as [sec, v] (sec)}
          <span class="lg">
            <i style="background:{SECTION_COLOR[sec] ?? 'var(--ink-soft)'}"></i>
            {SECTION_LABEL[sec] ?? sec} <b>{v}</b>
            <span class="lgp">{totalSectionPv ? Math.round((v / totalSectionPv) * 100) : 0}%</span>
          </span>
        {/each}
      </div>
    </section>

    <!-- User-flow Sankey -->
    <section>
      <h3>How they move through the site</h3>
      <p class="cap">
        Each ribbon is sessions flowing <b>entry source → the page they landed on → where they went next</b>.
        Thin grey ribbons left after one page (most of them); coloured ribbons went deeper. Hover a ribbon for its count.
      </p>
      <div class="sankey-wrap">
        <svg viewBox={data.sankey.viewBox} width="100%" preserveAspectRatio="xMidYMid meet"
          role="img" aria-label="User flow from entry source to landing page to next page or exit">
          <g>
            {#each data.sankey.ribbons as r, i (i)}
              <path class="rib" d={r.d} fill={r.color} fill-opacity={r.op}><title>{r.tip}</title></path>
            {/each}
          </g>
          <g>
            {#each data.sankey.nodes as n, i (i)}
              <rect x={n.x} y={n.y} width={n.w} height={n.h} rx="2" fill={n.color}>
                <title>{n.label} — {n.val} sessions</title>
              </rect>
            {/each}
          </g>
          <g>
            {#each data.sankey.labels as l, i (i)}
              <text x={l.x} y={l.y} text-anchor={l.anchor} class={l.cls}>{l.text}{#if l.pct}<tspan class="nlp"> {l.pct}</tspan>{/if}</text>
            {/each}
          </g>
          {#each data.sankey.colheads as c, i (i)}
            <text x={c.x} y={data.sankey.h - 8} text-anchor={c.anchor} class="colhead">{c.text}</text>
          {/each}
        </svg>
      </div>
    </section>

    <!-- Acquisition -->
    <section>
      <h3>Where they came from</h3>
      <p class="cap">
        Most sessions report no referrer (browsers &amp; in-app links strip it), so “Direct” is inflated and named
        referrers <b>under-count</b> real reach — treat the list as a floor.
      </p>
      <div class="cols2">
        <table>
          <thead><tr><th>Entry source</th><th class="tnum">Sessions</th></tr></thead>
          <tbody>
            {#each data.entry_sources as [s, c] (s)}
              <tr><td>{s}</td><td class="tnum">{c}</td></tr>
            {/each}
          </tbody>
        </table>
        <table>
          <thead><tr><th>External referrer</th><th class="tnum">Hits</th></tr></thead>
          <tbody>
            {#each data.ext_referrers as [h, c] (h)}
              <tr><td>{h}</td><td class="tnum">{c}</td></tr>
            {/each}
          </tbody>
        </table>
      </div>
    </section>

    <p class="foot muted">
      Source: CloudFront access logs, rolling 14 days ({data.meta.n_files.toLocaleString()} files). Pages only
      (trailing-slash GET, 200/304); assets, packs and the game WASM excluded. Sessions = client IP + user-agent
      within a 30-min gap. Our own Deploy QA / boot-smoke runs are excluded from <code>/play/</code> — they
      self-identify by user-agent, plus a cohort rule for logs older than that filter. Mobile visitors are never
      treated as CI, so referrer-less arrivals from social apps still count.
    </p>
  {/if}
</div>

<style>
  .traffic {
    background: var(--panel);
    color: var(--ink);
    font-family: "Iowan Old Style", "Palatino Linotype", Georgia, serif;
    padding: 1.25rem;
    max-width: 1120px;
    margin: 0 auto;
  }
  .muted { color: var(--ink-soft); }
  .err { color: var(--sem-danger); }
  .sub { color: var(--ink-soft); font-weight: normal; font-size: 0.78rem; }
  .head { display: flex; justify-content: space-between; align-items: baseline; gap: 1rem; margin-bottom: 1rem; flex-wrap: wrap; }
  .btn {
    background: transparent; color: var(--crimson); border: 1px solid var(--rule);
    border-radius: 4px; padding: 0.3rem 0.7rem; font-family: inherit; cursor: pointer; white-space: nowrap;
  }
  .btn:hover { background: var(--paperblend); }

  .cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 0.75rem; }
  .card { background: var(--paperblend); border: 1px solid var(--rule); border-radius: 6px; padding: 0.9rem 1rem; }
  .num { font-size: 1.7rem; font-weight: 700; color: var(--ink); font-variant-numeric: tabular-nums; }
  .card.accent .num { color: var(--crimson); }
  .pctsign { font-size: 1rem; }
  .lbl { font-size: 0.82rem; margin-top: 0.2rem; }
  .lbl .sub { display: block; }

  section { margin-top: 1.9rem; }
  h3 { color: var(--crimson); font-size: 1rem; margin: 0 0 0.6rem; font-weight: 700; }
  .cap { color: var(--ink-soft); font-size: 0.82rem; margin: 0 0 0.9rem; max-width: 78ch; line-height: 1.5; }
  .cap.after { margin: 0.7rem 0 0; }
  .cap b, .foot b { color: var(--ink-soft); }
  code { background: var(--paperblend); padding: 0 0.3rem; border-radius: 3px; }

  .bars { display: flex; flex-direction: column; gap: 0.4rem; }
  .bar-row { display: grid; grid-template-columns: 13rem 1fr 3rem; align-items: center; gap: 0.6rem; font-size: 0.8rem; }
  .bar-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .bar { background: var(--paperblend); border-radius: 3px; height: 15px; overflow: hidden; }
  .fill { height: 100%; border-radius: 3px; opacity: 0.9; }
  .bar-n { text-align: right; color: var(--ink-soft); font-variant-numeric: tabular-nums; }
  .legend { display: flex; flex-wrap: wrap; gap: 1rem; margin-top: 1rem; padding-top: 0.9rem; border-top: 1px solid var(--rule); font-size: 0.76rem; color: var(--ink-soft); }
  .lg { display: inline-flex; align-items: center; gap: 0.4rem; }
  .lg i { width: 10px; height: 10px; border-radius: 2px; display: inline-block; }
  .lg b { color: var(--ink); }
  .lgp { color: var(--ink-soft); }

  .sankey-wrap { background: #0c1420; border: 1px solid var(--rule); border-radius: 8px; padding: 0.75rem; overflow-x: auto; }
  .sankey-wrap svg { display: block; min-width: 640px; }
  .rib { transition: fill-opacity 0.12s; }
  .sankey-wrap:hover .rib { fill-opacity: 0.1; }
  .rib:hover { fill-opacity: 0.75 !important; }
  :global(.traffic .colhead) { fill: var(--ink-soft); font-size: 11px; letter-spacing: 0.1em; text-transform: uppercase; }
  :global(.traffic .nl) { fill: var(--ink); font-size: 11.5px; paint-order: stroke; stroke: #0c1420; stroke-width: 3px; }
  :global(.traffic .nlm) { fill: #cfe6ff; }
  :global(.traffic .nlp) { fill: var(--ink-soft); font-size: 10px; }

  .days { display: flex; gap: 3px; height: 90px; margin: 1.1rem 0 0.5rem; border-bottom: 1px solid var(--rule); }
  .day { flex: 1; position: relative; }
  .day i, .day b { position: absolute; inset: auto 0 0; border-radius: 2px 2px 0 0; background: #9dbfae; }
  .day b, .fill.learn { background: #1f6f54; }
  td.spent { width: 32%; padding-right: 1rem; }

  .cols2 { display: grid; grid-template-columns: 1fr 1fr; gap: 1.25rem; }
  table { width: 100%; border-collapse: collapse; font-size: 0.8rem; }
  th { text-align: left; color: var(--ink-soft); font-weight: 600; font-size: 0.72rem; text-transform: uppercase; letter-spacing: 0.06em; padding: 0 0 0.5rem; border-bottom: 1px solid var(--rule); }
  td { padding: 0.35rem 0; border-bottom: 1px solid rgba(255, 255, 255, 0.05); }
  td.tnum, th.tnum { text-align: right; color: var(--ink-soft); font-variant-numeric: tabular-nums; }

  .foot { font-size: 0.72rem; margin-top: 1.6rem; line-height: 1.6; max-width: 90ch; }

  @media (max-width: 720px) {
    .bar-row { grid-template-columns: 9rem 1fr 2.5rem; }
    .cols2 { grid-template-columns: 1fr; }
  }
  @media (prefers-reduced-motion: reduce) { .rib { transition: none; } }
</style>
