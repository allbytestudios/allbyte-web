import { defineConfig } from "astro/config";
import svelte from "@astrojs/svelte";
import sitemap from "@astrojs/sitemap";
import tailwindcss from "@tailwindcss/vite";
import { createReadStream, existsSync, statSync, appendFileSync, readFileSync, writeFileSync, realpathSync, watch as fsWatch, readdirSync } from "node:fs";
import { join, normalize, resolve, sep, relative } from "node:path";
import { spawn, spawnSync } from "node:child_process";
import chokidar from "chokidar";
import remarkDirective from "remark-directive";
import remarkWalkthroughDirectives from "./scripts/remark-walkthrough-directives.mjs";
import { isNoIndexPath } from "./src/lib/seo.mjs";
import { deployTrigger } from "./scripts/lib/deploy-endpoint.mjs";

// Draft devlog URLs, derived from frontmatter at BUILD time.
//
// Drafts are deliberately BUILT and deployed — an admin previews them in place
// at their real URL, with the body CSS-gated behind body.is-admin (see
// devlog/[...slug].astro). So they are reachable, which is exactly why they
// must be kept out of the sitemap and carry noindex: a half-written post is the
// worst possible thing for a stranger to meet in search results.
//
// Scanned rather than hand-listed so un-drafting a post removes it from this
// set automatically, with no second place to remember to edit. The route is
// /devlog/<file-id>/ (flat .md files, slug === post.id) and trailingSlash is
// "always", so the trailing slash here is not optional.
function draftDevlogPaths() {
  const dir = new URL("./src/content/devlogs/", import.meta.url);
  let files = [];
  try {
    files = readdirSync(dir).filter((f) => f.endsWith(".md") || f.endsWith(".mdx"));
  } catch {
    return new Set(); // no collection dir (fresh clone / partial checkout)
  }
  const drafts = new Set();
  for (const file of files) {
    let raw = "";
    try {
      raw = readFileSync(new URL(file, dir), "utf8");
    } catch {
      continue;
    }
    // Only inspect the frontmatter block — "draft: true" appearing in prose
    // (these posts discuss drafting) must not pull a published post out.
    const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(raw);
    if (!fm) continue;
    if (/^draft:\s*true\s*$/m.test(fm[1])) {
      drafts.add(`/devlog/${file.replace(/\.mdx?$/, "")}/`);
    }
  }
  return drafts;
}

const DRAFT_DEVLOG_PATHS = draftDevlogPaths();

// SITE build stamp — distinct from the GAME version in game-version.json.
// The two move independently: a site deploy ships new Astro/Svelte output while
// the game stays put, and a game promote does the reverse. Without a site
// stamp there is no way to tell, from a loaded page, which site build you are
// looking at — which cost real time confirming whether a fix had shipped.
// Falls back to a timestamp where git isn't available (it always is in CI).
const SITE_BUILD = (() => {
  let sha = "nogit";
  try {
    const r = spawnSync("git", ["rev-parse", "--short=8", "HEAD"], { encoding: "utf8" });
    if (r.status === 0 && r.stdout.trim()) sha = r.stdout.trim();
  } catch {
    /* no git — the timestamp below still identifies the build */
  }
  return `${sha}·${new Date().toISOString().slice(0, 16).replace("T", " ")}Z`;
})();

const chroniclesRoot = resolve(
  process.env.CHRONICLES_DIR ||
    "C:/Users/drew/Desktop/GameDev/ChroniclesOfNesis"
);

// Dev-only proxy: serves /test-data/* AND /godot/* live from the Chronicles
// repo so neither the test dashboard nor the playable Godot demo need a manual
// copy step when CON Claude rebuilds. In prod, /test-snapshot/* and /godot/*
// come from the S3 bucket populated by `npm run push-assets`.
function chroniclesProxy() {
  // Where Godot's HTML5 export lands inside the Chronicles repo.
  const godotExportRel = "WebBootstrap/export";

  function streamFile(full, res, isGodot) {
    res.setHeader("Cache-Control", "no-store");
    if (isGodot) {
      res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
      res.setHeader("Cross-Origin-Embedder-Policy", "require-corp");
      res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    }
    const lower = full.toLowerCase();
    if (lower.endsWith(".json")) {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
    } else if (lower.endsWith(".ndjson")) {
      res.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
    } else if (lower.endsWith(".html") || lower.endsWith(".htm")) {
      res.setHeader("Content-Type", "text/html; charset=utf-8");
    } else if (lower.endsWith(".js")) {
      res.setHeader("Content-Type", "application/javascript; charset=utf-8");
    } else if (lower.endsWith(".wasm")) {
      res.setHeader("Content-Type", "application/wasm");
    } else if (lower.endsWith(".pck")) {
      res.setHeader("Content-Type", "application/octet-stream");
    } else if (lower.endsWith(".png")) {
      res.setHeader("Content-Type", "image/png");
    } else if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) {
      res.setHeader("Content-Type", "image/jpeg");
    } else if (lower.endsWith(".webm")) {
      res.setHeader("Content-Type", "video/webm");
    } else if (lower.endsWith(".log") || lower.endsWith(".txt")) {
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
    }
    createReadStream(full).pipe(res);
  }

  function makeProxy(prefix, baseRel, isGodot) {
    return (req, res, next) => {
      try {
        const url = new URL(req.url || "/", "http://localhost");
        const rel = decodeURIComponent(url.pathname).replace(/^\/+/, "");
        const baseDir = baseRel
          ? normalize(join(chroniclesRoot, baseRel))
          : chroniclesRoot;
        const full = normalize(join(baseDir, rel));
        // First check: the normalized path must be under baseDir (catches ../
        // traversal in the URL).
        if (!full.startsWith(baseDir + sep) && full !== baseDir) {
          res.statusCode = 400;
          return res.end("bad path");
        }
        if (!existsSync(full) || !statSync(full).isFile()) {
          return next();
        }
        // Second check: resolve symlinks, reject if the real path escapes
        // baseDir. Protects against a symlink inside Chronicles pointing out.
        let realFull;
        try {
          realFull = realpathSync(full);
        } catch {
          res.statusCode = 500;
          return res.end("cannot resolve path");
        }
        const realBase = realpathSync(baseDir);
        if (!realFull.startsWith(realBase + sep) && realFull !== realBase) {
          res.statusCode = 403;
          return res.end("forbidden");
        }
        streamFile(realFull, res, isGodot);
      } catch (err) {
        res.statusCode = 500;
        res.end(String(err && err.message ? err.message : err));
      }
    };
  }

  return {
    name: "allbyte-chronicles-proxy",
    configureServer(server) {
      server.middlewares.use("/test-data", makeProxy("/test-data", "", false));
      // Local exports keep ONE shared packs/ dir (WebBootstrap/export/packs/)
      // for all channels, but deployed channels each carry their own packs/
      // subdir (push-channel syncs them per-channel). Rewrite
      // /godot/<channel>/packs/* → /godot/packs/* when the channel-local copy
      // doesn't exist, so ?channel= pack mounts behave in dev like prod.
      server.middlewares.use("/godot", (req, _res, next) => {
        const m = /^\/([A-Za-z0-9-]+)\/(packs\/[^/?#]+)(\?.*)?$/.exec(req.url || "");
        if (m) {
          const channelLocal = normalize(join(chroniclesRoot, godotExportRel, m[1], m[2]));
          const shared = normalize(join(chroniclesRoot, godotExportRel, m[2]));
          if (!existsSync(channelLocal) && existsSync(shared)) {
            req.url = "/" + m[2] + (m[3] || "");
          }
        }
        next();
      });
      server.middlewares.use("/godot", makeProxy("/godot", godotExportRel, true));
    },
  };
}

// Dev-only proxy for autoplay-capture artifacts. Serves files from the
// local capture output dir (default .tmp/capture-out/) at /captures-local/*
// so the marketing-queue UI can fetch manifest.json + clip MP4s + thumbs
// without committing the (large, churn-heavy) artifact files to git.
//
// In prod, the marketing-queue will read from S3 instead — this proxy
// doesn't ship.
// Dev-only: preview the manual SNAPSHOT with the live override layer bypassed.
//
// /manual/ is a static snapshot in public/, but on load it fetches the PROD
// override API and overlays any section an admin has edited. That layer always
// wins, so an edit made to the snapshot in this repo is invisible locally --
// you cannot see your own change until it is published. This plugin closes that
// gap: `?snapshot=1` serves the same file with loadOverrides() neutered, so what
// renders is exactly what the repo says.
//
// Served at /manual-snapshot/ rather than /manual/?snapshot=1: public/manual/
// exists on disk, so Vite's static middleware answers it before any plugin
// middleware can. A path with no file behind it avoids that ordering fight
// entirely. A <base> tag is injected so the page's relative asset/ URLs still
// resolve against /manual/.
function manualSnapshotPreview() {
  const manualFile = resolve(join(process.cwd(), "public", "manual", "index.html"));
  return {
    name: "allbyte-manual-snapshot-preview",
    configureServer(server) {
      server.middlewares.use("/manual-snapshot", (req, res, next) => {
        try {
          if (!existsSync(manualFile)) return next();

          let html = readFileSync(manualFile, "utf8");
          const marker = "function loadOverrides() {";
          const i = html.indexOf(marker);
          if (i === -1) {
            // Renderer changed shape; fail loudly rather than serving a page
            // that silently still overlays prod.
            res.statusCode = 500;
            res.setHeader("Content-Type", "text/plain; charset=utf-8");
            res.end("manual snapshot preview: loadOverrides() not found in public/manual/index.html");
            return;
          }
          // Comment out the ORIGINAL body including its closing brace -- leaving
          // that brace behind orphans it and breaks the whole script block.
          const close = "\n  }";
          const j = html.indexOf(close, i);
          if (j === -1) {
            res.statusCode = 500;
            res.setHeader("Content-Type", "text/plain; charset=utf-8");
            res.end("manual snapshot preview: could not find end of loadOverrides()");
            return;
          }
          const jEnd = j + close.length;
          html =
            html.slice(0, i) +
            "function loadOverrides() { overrides = {}; return Promise.resolve(); }\n  /* snapshot preview: prod overrides bypassed" +
            html.slice(i + marker.length, jEnd) +
            "*/" +
            html.slice(jEnd);
          html = html.replace(
            "</head>",
            '<base href="/manual/">' +
              '<style>body::before{content:"SNAPSHOT PREVIEW \\2014 prod overrides bypassed";' +
              "position:fixed;z-index:9999;top:0;left:0;right:0;background:#8A2B21;color:#E4D8BB;" +
              'font:600 13px/2.2 system-ui,sans-serif;text-align:center;letter-spacing:.06em}' +
              "body{padding-top:29px}</style></head>"
          );
          res.setHeader("Content-Type", "text/html; charset=utf-8");
          res.setHeader("Cache-Control", "no-store");
          res.end(html);
        } catch {
          next();
        }
      });
    },
  };
}

function captureLocalProxy() {
  const captureRoot = resolve(
    process.env.CAPTURE_OUT_DIR ||
      join(process.cwd(), ".tmp", "capture-out")
  );

  function streamLocalFile(full, res) {
    res.setHeader("Cache-Control", "no-store");
    const lower = full.toLowerCase();
    if (lower.endsWith(".json")) {
      res.setHeader("Content-Type", "application/json; charset=utf-8");
    } else if (lower.endsWith(".mp4")) {
      res.setHeader("Content-Type", "video/mp4");
    } else if (lower.endsWith(".png")) {
      res.setHeader("Content-Type", "image/png");
    } else if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) {
      res.setHeader("Content-Type", "image/jpeg");
    }
    createReadStream(full).pipe(res);
  }

  return {
    name: "allbyte-capture-local-proxy",
    configureServer(server) {
      server.middlewares.use("/captures-local", (req, res, next) => {
        try {
          const url = new URL(req.url || "/", "http://localhost");
          const rel = decodeURIComponent(url.pathname).replace(/^\/+/, "");
          const full = normalize(join(captureRoot, rel));
          if (!full.startsWith(captureRoot + sep) && full !== captureRoot) {
            res.statusCode = 400;
            return res.end("bad path");
          }
          if (!existsSync(full) || !statSync(full).isFile()) {
            return next();
          }
          // Symlink-safety: same realpath check as chroniclesProxy. Capture
          // root may not exist on a fresh checkout — bail to next() in that
          // case so the UI's empty-state path renders cleanly.
          let realFull, realBase;
          try {
            realFull = realpathSync(full);
            realBase = realpathSync(captureRoot);
          } catch {
            return next();
          }
          if (!realFull.startsWith(realBase + sep) && realFull !== realBase) {
            res.statusCode = 403;
            return res.end("forbidden");
          }
          streamLocalFile(realFull, res);
        } catch (err) {
          res.statusCode = 500;
          res.end(String(err && err.message ? err.message : err));
        }
      });
    },
  };
}

// Dev-only POST endpoint for publishing marketing-queue clips to Postiz.
// Spawns the `postiz` global CLI under the marketing/postiz.ps1 wrapper
// so POSTIZ_API_KEY + POSTIZ_API_URL come from the gitignored .env file
// (never the env of this dev server). Receives { platform, content,
// mediaUrl, dryRun } and returns the CLI exit code + stdout/stderr.
//
// Production deploy doesn't include this middleware — the marketing UI
// hides publish buttons when import.meta.env.DEV is false.
function marketingPublish() {
  const MAX_BODY = 32 * 1024;
  const ALLOWED_PLATFORMS = new Set([
    "discord", "bluesky", "mastodon", "twitter", "x", "youtube",
    "instagram", "tiktok", "reddit", "linkedin", "threads",
  ]);

  function spawnPostiz(args, cb) {
    // Wrapper resolves env (key, URL) and forwards to global `postiz`.
    // Using PowerShell since the wrapper is .ps1 (Windows-only as written).
    const wrapper = join(process.cwd(), "infrastructure", "marketing", "postiz.ps1");
    const child = spawn(
      "powershell.exe",
      ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", wrapper, ...args],
      { cwd: process.cwd() },
    );
    let stdout = "", stderr = "";
    child.stdout.on("data", (d) => { stdout += d.toString(); });
    child.stderr.on("data", (d) => { stderr += d.toString(); });
    child.on("close", (code) => cb(code, stdout, stderr));
    child.on("error", (err) => cb(-1, stdout, stderr + String(err)));
  }

  function findIntegrationId(platform, cb) {
    spawnPostiz(["integrations:list"], (code, stdout, stderr) => {
      if (code !== 0) return cb(new Error(`integrations:list exit ${code}: ${stderr}`));
      // CLI prints a header line, then a JSON array. Find the JSON.
      const jsonStart = stdout.indexOf("[");
      if (jsonStart === -1) return cb(new Error("no JSON in integrations:list output"));
      try {
        const list = JSON.parse(stdout.slice(jsonStart));
        const match = list.find((i) => i.identifier === platform && !i.disabled);
        if (!match) return cb(new Error(`no enabled integration for platform '${platform}'`));
        cb(null, match.id, match);
      } catch (e) {
        cb(new Error(`failed to parse integrations: ${e.message}`));
      }
    });
  }

  return {
    name: "allbyte-marketing-publish",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.method !== "POST" || (req.url || "").replace(/\/$/, "") !== "/api/marketing/publish") {
          return next();
        }
        let body = "", tooLarge = false;
        req.on("data", (chunk) => {
          if (tooLarge) return;
          body += chunk;
          if (body.length > MAX_BODY) {
            tooLarge = true;
            res.statusCode = 413;
            res.end(JSON.stringify({ error: "body too large" }));
            req.destroy();
          }
        });
        req.on("end", () => {
          if (tooLarge) return;
          let payload;
          try { payload = JSON.parse(body); } catch {
            res.statusCode = 400;
            return res.end(JSON.stringify({ error: "invalid JSON body" }));
          }
          const { platform, content, mediaUrl, dryRun } = payload || {};
          if (!platform || typeof platform !== "string" || !ALLOWED_PLATFORMS.has(platform)) {
            res.statusCode = 400;
            return res.end(JSON.stringify({ error: "platform required and must be a known identifier" }));
          }
          if (!content || typeof content !== "string" || content.length === 0 || content.length > 4000) {
            res.statusCode = 400;
            return res.end(JSON.stringify({ error: "content required, 1-4000 chars" }));
          }
          if (mediaUrl && typeof mediaUrl !== "string") {
            res.statusCode = 400;
            return res.end(JSON.stringify({ error: "mediaUrl must be a string if present" }));
          }

          findIntegrationId(platform, (err, integrationId, integration) => {
            if (err) {
              res.statusCode = 502;
              return res.end(JSON.stringify({ error: err.message }));
            }
            if (dryRun) {
              res.setHeader("Content-Type", "application/json");
              return res.end(JSON.stringify({ ok: true, dryRun: true, integration }));
            }
            const args = [
              "posts:create",
              "-c", content,
              "-s", new Date().toISOString(),
              "-i", integrationId,
              "-t", "schedule",
            ];
            if (mediaUrl) args.push("-m", mediaUrl);
            spawnPostiz(args, (code, stdout, stderr) => {
              res.setHeader("Content-Type", "application/json");
              if (code !== 0) {
                res.statusCode = 502;
                return res.end(JSON.stringify({
                  error: `posts:create exit ${code}`,
                  stdout: stdout.slice(-2000),
                  stderr: stderr.slice(-2000),
                }));
              }
              res.end(JSON.stringify({
                ok: true,
                integration: { id: integrationId, platform, name: integration.name },
                stdout: stdout.slice(-2000),
              }));
            });
          });
        });
      });
    },
  };
}

// Dev-only POST endpoint for caption drafting via the host's `claude` CLI.
// Spawns tests/autoplay-capture/caption_drafter.py which shells out to
// `claude -p ... --json-schema ...`. Consumes Claude Code subscription
// quota, NOT the Anthropic API (per the owner's "use this account" pref).
//
// Request shape:
//   { clip?: string }  — if present, draft just that one clip's captions.
//                        Otherwise drafts the whole manifest.
//
// Production: middleware doesn't exist. UI button hides in prod.
function captionDrafter() {
  const MAX_BODY = 2 * 1024;
  return {
    name: "allbyte-caption-drafter",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.method !== "POST" || (req.url || "").replace(/\/$/, "") !== "/api/marketing/draft-captions") {
          return next();
        }
        let body = "", tooLarge = false;
        req.on("data", (chunk) => {
          if (tooLarge) return;
          body += chunk;
          if (body.length > MAX_BODY) {
            tooLarge = true;
            res.statusCode = 413;
            res.end(JSON.stringify({ error: "body too large" }));
            req.destroy();
          }
        });
        req.on("end", () => {
          if (tooLarge) return;
          let payload = {};
          if (body) {
            try { payload = JSON.parse(body); } catch {
              res.statusCode = 400;
              return res.end(JSON.stringify({ error: "invalid JSON body" }));
            }
          }
          const clip = typeof payload.clip === "string" ? payload.clip : null;
          if (clip && !/^[A-Za-z0-9_-]{1,64}$/.test(clip)) {
            res.statusCode = 400;
            return res.end(JSON.stringify({ error: "invalid clip name" }));
          }

          const scriptPath = join(
            process.cwd(),
            "tests", "autoplay-capture", "caption_drafter.py",
          );
          const captureOut = process.env.CAPTURE_OUT_DIR ||
            join(process.cwd(), ".tmp", "capture-out");
          const clipsDir = join(captureOut, "clips");

          const args = [scriptPath];
          if (clip) args.push(clip);

          const child = spawn("python", args, {
            cwd: process.cwd(),
            env: {
              ...process.env,
              CLIPS_DIR: clipsDir,
              // CAPTION_BACKEND defaults to "cli" inside the script.
            },
          });
          let stdout = "", stderr = "";
          child.stdout.on("data", (d) => { stdout += d.toString(); });
          child.stderr.on("data", (d) => { stderr += d.toString(); });
          child.on("close", (code) => {
            res.setHeader("Content-Type", "application/json");
            if (code !== 0) {
              res.statusCode = 502;
              return res.end(JSON.stringify({
                error: `caption_drafter exit ${code}`,
                stdout: stdout.slice(-2000),
                stderr: stderr.slice(-2000),
              }));
            }
            res.end(JSON.stringify({
              ok: true,
              stdout: stdout.slice(-2000),
              clip,
            }));
          });
          child.on("error", (err) => {
            res.statusCode = 500;
            res.end(JSON.stringify({ error: String(err.message ?? err) }));
          });
        });
      });
    },
  };
}

// Dev-only POST endpoint that promotes a marketing-queue clip to /artwork.
//
// 1. Copies the clip's MP4 + thumbnail from s3://.../captures/latest/clips/
//    to s3://.../captures/recordings/<id>.* so the file survives the next
//    autoplay-capture run that overwrites /captures/latest/.
// 2. Appends a new entry to src/data/recordings.json with the supplied
//    title/description (which the UI pulls from the editable caption
//    textareas) + the stable S3 URL.
// 3. Returns the new entry so the UI can confirm + link to /artwork.
//
// The entry lands with draft:true so it's admin-only until the owner
// commits + pushes recordings.json. After that, it's publicly visible
// at /artwork/.
//
// Production: this middleware doesn't exist. The marketing queue's
// approve button is hidden in prod.
function marketingApproveToArtwork() {
  const MAX_BODY = 16 * 1024;
  const BUCKET = process.env.AWS_S3_BUCKET || "allbyte.studio-site";
  const SRC_PREFIX = "captures/latest/clips";
  const DST_PREFIX = "captures/recordings";

  function awsCopy(srcKey, dstKey) {
    const res = spawnSync(
      "aws",
      ["s3", "cp", `s3://${BUCKET}/${srcKey}`, `s3://${BUCKET}/${dstKey}`],
      { encoding: "utf8" },
    );
    return { code: res.status, stderr: res.stderr || "", stdout: res.stdout || "" };
  }

  function slugify(s) {
    return String(s || "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40);
  }

  return {
    name: "allbyte-marketing-approve-to-artwork",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.method !== "POST" || (req.url || "").replace(/\/$/, "") !== "/api/marketing/approve-to-artwork") {
          return next();
        }
        let body = "", tooLarge = false;
        req.on("data", (chunk) => {
          if (tooLarge) return;
          body += chunk;
          if (body.length > MAX_BODY) {
            tooLarge = true;
            res.statusCode = 413;
            res.end(JSON.stringify({ error: "body too large" }));
            req.destroy();
          }
        });
        req.on("end", () => {
          if (tooLarge) return;
          let payload;
          try { payload = JSON.parse(body); } catch {
            res.statusCode = 400;
            return res.end(JSON.stringify({ error: "invalid JSON body" }));
          }
          const { clip, title, description, category, scene, duration_s } = payload || {};
          if (!clip || typeof clip !== "string" || !/^[A-Za-z0-9_-]{1,32}$/.test(clip)) {
            res.statusCode = 400;
            return res.end(JSON.stringify({ error: "invalid clip name" }));
          }

          // Stable, sortable ID. Timestamp prefix means future approvals
          // don't collide with prior ones, even for the same source clip.
          const ts = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
          const slug = slugify(title) || clip;
          const id = `capture-${ts}-${slug}`.slice(0, 80);

          // Copy MP4 + thumbnail to the durable recordings prefix.
          const mp4Copy = awsCopy(`${SRC_PREFIX}/${clip}.mp4`, `${DST_PREFIX}/${id}.mp4`);
          if (mp4Copy.code !== 0) {
            res.statusCode = 502;
            return res.end(JSON.stringify({
              error: "aws s3 cp (mp4) failed",
              detail: (mp4Copy.stderr || mp4Copy.stdout || "").slice(-500),
            }));
          }
          const thumbCopy = awsCopy(`${SRC_PREFIX}/${clip}.thumb.png`, `${DST_PREFIX}/${id}.thumb.png`);
          // Thumb failure is non-fatal — the recordings page falls back to
          // first-frame extraction if no thumbnail exists.
          const thumbOk = thumbCopy.code === 0;

          // Read + append + write recordings.json. Pretty-printed so the
          // diff is reviewable when AllByte commits the file.
          const recordingsPath = join(process.cwd(), "src", "data", "recordings.json");
          let recordings;
          try {
            recordings = JSON.parse(readFileSync(recordingsPath, "utf8"));
          } catch (err) {
            res.statusCode = 500;
            return res.end(JSON.stringify({
              error: "couldn't read recordings.json",
              detail: String(err.message || err),
            }));
          }
          if (!Array.isArray(recordings.recordings)) recordings.recordings = [];

          const newEntry = {
            id,
            title: title || `Capture ${ts}`,
            description: description || "",
            scene: scene || "Unknown",
            category: category || "gameplay",
            duration_s: Number.isFinite(duration_s) ? duration_s : 30,
            src: `https://allbyte.studio/${DST_PREFIX}/${id}.mp4`,
            ...(thumbOk ? { thumbnail: `https://allbyte.studio/${DST_PREFIX}/${id}.thumb.png` } : {}),
            draft: true,
            captured_at: new Date().toISOString(),
            source_clip: clip,
          };
          recordings.recordings.push(newEntry);

          try {
            writeFileSync(recordingsPath, JSON.stringify(recordings, null, 2) + "\n");
          } catch (err) {
            res.statusCode = 500;
            return res.end(JSON.stringify({
              error: "couldn't write recordings.json",
              detail: String(err.message || err),
            }));
          }

          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({
            ok: true,
            entry: newEntry,
            thumb_uploaded: thumbOk,
          }));
        });
      });
    },
  };
}

// Dev-only POST endpoint for owner decision write-back.
// Writes to agent_chat.ndjson in the Chronicles repo.
// Dev-only POST endpoint for the dialogue editor (/test/dialogue/). Merges one
// dialogue's edited lines into tools/dialogue_overrides.json — the overlay Arc
// applies to core_Dialogue.json. App NEVER writes core_Dialogue.json; this file
// is the boundary. Absent file is created on first save; `revert:true` removes an
// id from the overlay. Arc archives (empties) the file on apply.
function dialogueOverrideWriteback() {
  return {
    name: "allbyte-dialogue-override-writeback",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url?.replace(/\/$/, "") ?? "";
        if (req.method !== "POST" || url !== "/api/dialogue-override") return next();
        const MAX_BODY = 32 * 1024;
        let body = "";
        let tooLarge = false;
        req.on("data", (chunk) => {
          if (tooLarge) return;
          body += chunk;
          if (body.length > MAX_BODY) {
            tooLarge = true;
            res.statusCode = 413;
            res.end(JSON.stringify({ error: "body too large" }));
            req.destroy();
          }
        });
        req.on("end", () => {
          if (tooLarge) return;
          try {
            const { id, lines, revert } = JSON.parse(body);
            // Dialogue ids are integers (can be negative, e.g. synthetic -2).
            const idNum =
              typeof id === "number"
                ? id
                : typeof id === "string" && /^-?\d+$/.test(id)
                  ? parseInt(id, 10)
                  : null;
            if (idNum === null || !Number.isInteger(idNum)) {
              res.statusCode = 400;
              return res.end(JSON.stringify({ error: "id must be an integer" }));
            }
            const overridesPath = normalize(join(chroniclesRoot, "tools", "dialogue_overrides.json"));
            let overrides = {};
            try {
              const existing = readFileSync(overridesPath, "utf-8").trim();
              if (existing) overrides = JSON.parse(existing);
            } catch {}
            if (revert === true) {
              delete overrides[String(idNum)];
            } else {
              if (
                !Array.isArray(lines) ||
                lines.length === 0 ||
                lines.length > 100 ||
                !lines.every((l) => typeof l === "string" && l.length <= 4096)
              ) {
                res.statusCode = 400;
                return res.end(JSON.stringify({ error: "lines must be 1-100 strings, each <=4096 chars" }));
              }
              overrides[String(idNum)] = { lines };
            }
            writeFileSync(overridesPath, JSON.stringify(overrides, null, 2) + "\n");
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify({ ok: true, id: idNum, reverted: revert === true }));
          } catch (err) {
            res.statusCode = 500;
            res.end(JSON.stringify({ error: String(err?.message ?? err) }));
          }
        });
      });
    },
  };
}

// Dev-only POST for editing Arc's ambient dialogue (origin:"arc"). Merges a
// situation's edited variants into tools/ambient_overrides.json, keyed
// npc -> situation_id -> {variants}. Arc's apply_ambient_overrides.py folds these
// back into core_NpcAmbientDialogue.json. Separate overlay from the owner path.
function ambientOverrideWriteback() {
  return {
    name: "allbyte-ambient-override-writeback",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url?.replace(/\/$/, "") ?? "";
        if (req.method !== "POST" || url !== "/api/ambient-override") return next();
        const MAX_BODY = 64 * 1024;
        let body = "";
        let tooLarge = false;
        req.on("data", (chunk) => {
          if (tooLarge) return;
          body += chunk;
          if (body.length > MAX_BODY) {
            tooLarge = true;
            res.statusCode = 413;
            res.end(JSON.stringify({ error: "body too large" }));
            req.destroy();
          }
        });
        req.on("end", () => {
          if (tooLarge) return;
          try {
            const { npc, situation_id, variants, revert, clear } = JSON.parse(body);
            const overridesPath = normalize(join(chroniclesRoot, "tools", "ambient_overrides.json"));
            let overrides = {};
            try {
              const existing = readFileSync(overridesPath, "utf-8").trim();
              if (existing) overrides = JSON.parse(existing);
            } catch {}
            if (clear === true) {
              writeFileSync(overridesPath, "{}\n");
              return res.end(JSON.stringify({ ok: true, cleared: true }));
            }
            if (typeof npc !== "string" || !npc || typeof situation_id !== "string" || !situation_id) {
              res.statusCode = 400;
              return res.end(JSON.stringify({ error: "npc and situation_id required" }));
            }
            if (revert === true) {
              if (overrides[npc]) {
                delete overrides[npc][situation_id];
                if (Object.keys(overrides[npc]).length === 0) delete overrides[npc];
              }
            } else {
              if (
                !Array.isArray(variants) ||
                variants.length === 0 ||
                variants.length > 100 ||
                !variants.every((v) => typeof v === "string" && v.length <= 4096)
              ) {
                res.statusCode = 400;
                return res.end(JSON.stringify({ error: "variants must be 1-100 strings, each <=4096 chars" }));
              }
              if (!overrides[npc]) overrides[npc] = {};
              overrides[npc][situation_id] = { variants };
            }
            writeFileSync(overridesPath, JSON.stringify(overrides, null, 2) + "\n");
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify({ ok: true, npc, situation_id, reverted: revert === true }));
          } catch (err) {
            res.statusCode = 500;
            res.end(JSON.stringify({ error: String(err?.message ?? err) }));
          }
        });
      });
    },
  };
}

// Dev-only overlay for the walkthrough inline editor (owner's prose edits).
//   GET  /api/walkthrough-overrides  -> { overrides: { <code>: {...} } }
//   POST /api/walkthrough-override   -> save one (body markdown only) or revert.
// The overlay applies over Quinn's VERBATIM base at render — her scenes/*.md are
// never touched. Every real edit also appends a diff record to her learning feed
// so she can fold improvements back into her source. Store + feed live in the
// coord dir (parent of the Chronicles repo), where Quinn reads.
function whHash(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0;
  return h.toString(36);
}
// Dev-only POST for the Game Text tab (bead mak7p). ONE append-only route for
// both streams: a proposal (owner edits a line) or a review (verdict on one).
// Lines land in tools/game_text_proposals.ndjson / game_text_reviews.ndjson;
// Arc's apply_game_text.py reads them. Append-only on purpose — status is
// DERIVED (from reviews + the next export's hash), never edited in place, so
// there is no record to corrupt and the history is the audit trail.
function gameTextWriteback() {
  const SAFE_ID = /^[A-Za-z0-9_.:\/#|-]{1,200}$/;
  const HASH = /^[0-9a-f]{12}$/;
  const PEOPLE = new Set(["owner", "arc", "app", "quinn", "rowan"]);
  const VERDICTS = new Set(["approve", "change", "reject"]);
  return {
    name: "allbyte-game-text-writeback",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url?.replace(/\/$/, "") ?? "";
        if (req.method !== "POST" || url !== "/api/game-text") return next();
        const MAX_BODY = 16 * 1024;
        let body = "";
        let tooLarge = false;
        req.on("data", (chunk) => {
          if (tooLarge) return;
          body += chunk;
          if (body.length > MAX_BODY) {
            tooLarge = true;
            res.statusCode = 413;
            res.end(JSON.stringify({ error: "body too large" }));
            req.destroy();
          }
        });
        req.on("end", () => {
          if (tooLarge) return;
          const fail = (msg) => { res.statusCode = 400; res.end(JSON.stringify({ error: msg })); };
          try {
            const b = JSON.parse(body);
            const ts = new Date().toISOString();
            let file, rec;
            if (b.type === "proposal") {
              if (typeof b.text_id !== "string" || !SAFE_ID.test(b.text_id)) return fail("text_id invalid");
              if (typeof b.base_hash !== "string" || !HASH.test(b.base_hash)) return fail("base_hash must be 12 hex");
              if (typeof b.proposed !== "string" || !b.proposed || b.proposed.length > 4096) return fail("proposed must be 1-4096 chars");
              if (!PEOPLE.has(b.author)) return fail("author unknown");
              rec = {
                proposal_id: `p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
                text_id: b.text_id, base_hash: b.base_hash, proposed: b.proposed, author: b.author, ts,
              };
              file = "game_text_proposals.ndjson";
            } else if (b.type === "review") {
              if (typeof b.proposal_id !== "string" || !/^p_[a-z0-9_]{4,40}$/.test(b.proposal_id)) return fail("proposal_id invalid");
              if (!PEOPLE.has(b.reviewer)) return fail("reviewer unknown");
              if (!VERDICTS.has(b.verdict)) return fail("verdict must be approve|change|reject");
              const note = typeof b.note === "string" ? b.note.slice(0, 2000) : "";
              rec = { proposal_id: b.proposal_id, reviewer: b.reviewer, verdict: b.verdict, note, ts };
              file = "game_text_reviews.ndjson";
            } else return fail("type must be proposal|review");
            appendFileSync(normalize(join(chroniclesRoot, "tools", file)), JSON.stringify(rec) + "\n");
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify({ ok: true, record: rec }));
          } catch (e) {
            fail(`bad request: ${e.message}`);
          }
        });
      });
    },
  };
}
// Dev-only POST for editing relic vignette prose (the owner-approval gate).
// Merges a relic's edited tier lines into tools/relic_vignette_overrides.json,
// keyed "<relic_name>|<tier>" -> {lines}. Arc's apply_relic_vignette_overrides.py
// folds these back into core_RelicVignettes.json. Mirrors the dialogue overlay.
function relicVignetteOverrideWriteback() {
  return {
    name: "allbyte-relic-vignette-override-writeback",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url?.replace(/\/$/, "") ?? "";
        if (req.method !== "POST" || url !== "/api/relic-vignette-override") return next();
        const MAX_BODY = 64 * 1024;
        let body = "";
        let tooLarge = false;
        req.on("data", (chunk) => {
          if (tooLarge) return;
          body += chunk;
          if (body.length > MAX_BODY) {
            tooLarge = true;
            res.statusCode = 413;
            res.end(JSON.stringify({ error: "body too large" }));
            req.destroy();
          }
        });
        req.on("end", () => {
          if (tooLarge) return;
          try {
            const { relic_name, tier, lines, revert } = JSON.parse(body);
            if (typeof relic_name !== "string" || !relic_name || relic_name.length > 120) {
              res.statusCode = 400;
              return res.end(JSON.stringify({ error: "relic_name required" }));
            }
            const tierNum =
              typeof tier === "number"
                ? tier
                : typeof tier === "string" && /^\d+$/.test(tier)
                  ? parseInt(tier, 10)
                  : null;
            if (tierNum === null || !Number.isInteger(tierNum) || tierNum < 1 || tierNum > 20) {
              res.statusCode = 400;
              return res.end(JSON.stringify({ error: "tier must be a positive integer" }));
            }
            const key = relic_name + "|" + tierNum;
            const overridesPath = normalize(join(chroniclesRoot, "tools", "relic_vignette_overrides.json"));
            let overrides = {};
            try {
              const existing = readFileSync(overridesPath, "utf-8").trim();
              if (existing) overrides = JSON.parse(existing);
            } catch {}
            if (revert === true) {
              delete overrides[key];
            } else {
              if (
                !Array.isArray(lines) ||
                lines.length === 0 ||
                lines.length > 50 ||
                !lines.every((l) => typeof l === "string" && l.length <= 4096)
              ) {
                res.statusCode = 400;
                return res.end(JSON.stringify({ error: "lines must be 1-50 strings, each <=4096 chars" }));
              }
              overrides[key] = { lines };
            }
            writeFileSync(overridesPath, JSON.stringify(overrides, null, 2) + "\n");
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify({ ok: true, key, reverted: revert === true }));
          } catch (err) {
            res.statusCode = 500;
            res.end(JSON.stringify({ error: String(err?.message ?? err) }));
          }
        });
      });
    },
  };
}

function walkthroughOverrideWriteback() {
  const COORD = normalize(join(chroniclesRoot, ".."));
  const STORE = join(COORD, "walkthrough_overrides.dev.json");
  const FEED = join(COORD, "WALKTHROUGH_EDITS_FOR_QUINN.ndjson");
  const readStore = () => {
    try {
      const t = readFileSync(STORE, "utf-8").trim();
      return t ? JSON.parse(t) : {};
    } catch {
      return {};
    }
  };
  return {
    name: "allbyte-walkthrough-override-writeback",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url?.replace(/\/$/, "") ?? "";
        if (req.method === "GET" && url === "/api/walkthrough-overrides") {
          res.setHeader("Content-Type", "application/json");
          return res.end(JSON.stringify({ overrides: readStore() }));
        }
        if (req.method !== "POST" || url !== "/api/walkthrough-override") return next();
        const MAX_BODY = 64 * 1024;
        let body = "";
        let tooLarge = false;
        req.on("data", (chunk) => {
          if (tooLarge) return;
          body += chunk;
          if (body.length > MAX_BODY) {
            tooLarge = true;
            res.statusCode = 413;
            res.end(JSON.stringify({ error: "body too large" }));
            req.destroy();
          }
        });
        req.on("end", () => {
          if (tooLarge) return;
          try {
            const { code, scene, edited_md, base_md, note, revert } = JSON.parse(body);
            if (typeof code !== "string" || !/^[A-Z]+-\d+\.\d+$/.test(code)) {
              res.statusCode = 400;
              return res.end(JSON.stringify({ error: "code must look like L-1.7" }));
            }
            const overrides = readStore();
            if (revert === true) {
              delete overrides[code];
              writeFileSync(STORE, JSON.stringify(overrides, null, 2) + "\n");
              res.setHeader("Content-Type", "application/json");
              return res.end(JSON.stringify({ ok: true, code, reverted: true }));
            }
            if (typeof edited_md !== "string" || !edited_md.trim() || edited_md.length > 20000) {
              res.statusCode = 400;
              return res.end(JSON.stringify({ error: "edited_md required, <=20000 chars" }));
            }
            const id = `${code}-${whHash(edited_md)}`;
            const ts = new Date().toISOString();
            const override = {
              id,
              code,
              scene: typeof scene === "string" ? scene : undefined,
              edited_md,
              base_md: typeof base_md === "string" ? base_md : undefined,
              note: typeof note === "string" && note.trim() ? note.trim() : undefined,
              ts,
            };
            overrides[code] = override;
            writeFileSync(STORE, JSON.stringify(overrides, null, 2) + "\n");
            // Append to Quinn's learning feed only when the text actually changed.
            if (typeof base_md === "string" && base_md.trim() !== edited_md.trim()) {
              const rec = { op: "edit", id, code, scene: override.scene, ts, base_md, edited_md, note: override.note };
              try {
                appendFileSync(FEED, JSON.stringify(rec) + "\n");
              } catch {}
            }
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify({ ok: true, override }));
          } catch (err) {
            res.statusCode = 500;
            res.end(JSON.stringify({ error: String(err?.message ?? err) }));
          }
        });
      });
    },
  };
}

function decisionWriteback() {
  return {
    name: "allbyte-decision-writeback",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url?.replace(/\/$/, "") ?? "";
        if (req.method !== "POST" || url !== "/api/decisions") return next();
        // Body size cap — prevents a trivial flood that appends megabytes
        // to agent_chat.ndjson. 16KB is plenty for a decision + note.
        const MAX_BODY = 16 * 1024;
        let body = "";
        let tooLarge = false;
        req.on("data", (chunk) => {
          if (tooLarge) return;
          body += chunk;
          if (body.length > MAX_BODY) {
            tooLarge = true;
            res.statusCode = 413;
            res.end(JSON.stringify({ error: "body too large" }));
            req.destroy();
          }
        });
        req.on("end", () => {
          if (tooLarge) return;
          try {
            const { decisionId, choice } = JSON.parse(body);
            if (!decisionId || !choice) {
              res.statusCode = 400;
              return res.end(JSON.stringify({ error: "decisionId and choice required" }));
            }
            // Validate decisionId shape: letters/digits/dash/underscore only,
            // max 64 chars. Blocks injection via weird IDs.
            if (typeof decisionId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(decisionId)) {
              res.statusCode = 400;
              return res.end(JSON.stringify({ error: "invalid decisionId format" }));
            }
            // Choice: string, max 4KB (custom replies allowed, but not essays).
            if (typeof choice !== "string" || choice.length > 4096) {
              res.statusCode = 400;
              return res.end(JSON.stringify({ error: "invalid choice" }));
            }
            const chatPath = normalize(join(chroniclesRoot, "tickets", "agent_chat.ndjson"));
            // Append owner decision as a new chat message
            const msg = {
              timestamp: new Date().toISOString(),
              from: "Owner",
              to: "Arc",
              channel: "decisions",
              message: `Decision ${decisionId}: ${choice}`,
              decision: { id: decisionId, choice, status: "resolved" },
            };
            appendFileSync(chatPath, JSON.stringify(msg) + "\n");
            // Update the original decision's status in the NDJSON
            const lines = readFileSync(chatPath, "utf-8").trim().split("\n");
            let updated = false;
            const newLines = lines.map((line) => {
              try {
                const parsed = JSON.parse(line);
                if (parsed.decision?.id === decisionId && parsed.from !== "Owner") {
                  parsed.decision.status = "resolved";
                  parsed.decision.chosenBy = "Owner";
                  parsed.decision.chosenOption = choice;
                  updated = true;
                  return JSON.stringify(parsed);
                }
              } catch {}
              return line;
            });
            if (updated) writeFileSync(chatPath, newLines.join("\n") + "\n");
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify({ ok: true, decisionId, choice }));
          } catch (err) {
            res.statusCode = 500;
            res.end(JSON.stringify({ error: String(err?.message ?? err) }));
          }
        });
      });
    },
  };
}

// Dev-only POST endpoint for owner answer write-back. Append-only NDJSON
// stream at tickets/owner_answers.ndjson — Arc tails this and applies
// answers to the source-of-truth files (tickets, epics, agent_chat).
// Kept separate from agent_chat.ndjson so verification + freeText answers
// don't pollute the conversation stream. Choice answers are mirrored to
// BOTH this file AND agent_chat.ndjson during a transition window so the
// existing decision-resolved flow keeps working.
function ownerAnswerWriteback() {
  return {
    name: "allbyte-owner-answer-writeback",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url?.replace(/\/$/, "") ?? "";
        if (req.method !== "POST" || url !== "/api/answers") return next();
        const MAX_BODY = 16 * 1024;
        let body = "";
        let tooLarge = false;
        req.on("data", (chunk) => {
          if (tooLarge) return;
          body += chunk;
          if (body.length > MAX_BODY) {
            tooLarge = true;
            res.statusCode = 413;
            res.end(JSON.stringify({ error: "body too large" }));
            req.destroy();
          }
        });
        req.on("end", () => {
          if (tooLarge) return;
          try {
            const parsed = JSON.parse(body);
            const { questionId, answerType, choice, verified, issueNote, freeText } = parsed;
            if (!questionId || !answerType) {
              res.statusCode = 400;
              return res.end(JSON.stringify({ error: "questionId and answerType required" }));
            }
            // Validate questionId — same rule as decisionId
            if (typeof questionId !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(questionId)) {
              res.statusCode = 400;
              return res.end(JSON.stringify({ error: "invalid questionId format" }));
            }
            if (!["choice", "verification", "freeText"].includes(answerType)) {
              res.statusCode = 400;
              return res.end(JSON.stringify({ error: "invalid answerType" }));
            }
            // Per-type field validation. Exactly one payload field per type.
            if (answerType === "choice") {
              if (typeof choice !== "string" || choice.length === 0 || choice.length > 4096) {
                res.statusCode = 400;
                return res.end(JSON.stringify({ error: "choice must be 1-4096 char string" }));
              }
            } else if (answerType === "verification") {
              if (typeof verified !== "boolean") {
                res.statusCode = 400;
                return res.end(JSON.stringify({ error: "verified must be boolean" }));
              }
              if (verified === false && issueNote != null && (typeof issueNote !== "string" || issueNote.length > 4096)) {
                res.statusCode = 400;
                return res.end(JSON.stringify({ error: "issueNote must be 0-4096 char string when present" }));
              }
            } else if (answerType === "freeText") {
              if (typeof freeText !== "string" || freeText.length === 0 || freeText.length > 4096) {
                res.statusCode = 400;
                return res.end(JSON.stringify({ error: "freeText must be 1-4096 char string" }));
              }
            }
            const answersPath = normalize(join(chroniclesRoot, "tickets", "owner_answers.ndjson"));
            const entry = {
              questionId,
              answeredAt: new Date().toISOString(),
              answeredBy: "AllByte",
              answerType,
              choice: answerType === "choice" ? choice : null,
              verified: answerType === "verification" ? verified : null,
              issueNote: answerType === "verification" && verified === false ? (issueNote ?? null) : null,
              freeText: answerType === "freeText" ? freeText : null,
            };
            appendFileSync(answersPath, JSON.stringify(entry) + "\n");

            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify({ ok: true, questionId, answerType }));
          } catch (err) {
            res.statusCode = 500;
            res.end(JSON.stringify({ error: String(err?.message ?? err) }));
          }
        });
      });
    },
  };
}

// Shared SSE client set + broadcast. Used by both testDataEvents (Chronicles
// file changes) and godotReload (public/godot/ deploy detection). Hoisted to
// module scope so both plugins can push to connected browsers.
const sseClients = new Set();
function sseBroadcast(relPath) {
  const payload = JSON.stringify({ path: relPath, at: Date.now() });
  const msg = `event: change\ndata: ${payload}\n\n`;
  for (const res of sseClients) {
    try { res.write(msg); } catch {}
  }
}

// Dev-only SSE endpoint pushing file-change events from the Chronicles repo
// to connected browsers, so the dashboard updates within ~200ms of Arc's daemon
// mutating state instead of waiting for the next 5s poll. Polling remains as
// fallback if the SSE connection drops.
function testDataEvents() {
  // Files we broadcast. Everything else in Chronicles is ignored to keep the
  // event stream quiet and the subscriber surface small.
  const WATCHED_RELS = [
    ".beads/issues.jsonl",
    "tickets/owner_questions.json",
    "tickets/owner_answers.ndjson",
    "tickets/.answer_daemon_heartbeat.json",
    "test_index.json",
    "test_roadmap.json",
  ];

  // Debounce map: relPath -> timer. fs.watch fires multiple events per write
  // (rename + change on atomic replace). Coalesce to one broadcast per ~50ms.
  const pending = new Map();

  function scheduleBroadcast(relPath) {
    if (pending.has(relPath)) return;
    const t = setTimeout(() => {
      pending.delete(relPath);
      sseBroadcast(relPath);
    }, 50);
    pending.set(relPath, t);
  }

  function startWatchers() {
    const dirs = new Map(); // dir -> Set<basename we care about>
    for (const rel of WATCHED_RELS) {
      const full = normalize(join(chroniclesRoot, rel));
      const dir = full.substring(0, full.lastIndexOf(sep));
      const base = full.substring(full.lastIndexOf(sep) + 1);
      if (!dirs.has(dir)) dirs.set(dir, new Set());
      dirs.get(dir).add(base);
    }
    for (const [dir, bases] of dirs) {
      if (!existsSync(dir)) continue; // Chronicles not present, skip silently
      try {
        fsWatch(dir, { persistent: false }, (_event, filename) => {
          if (!filename) return;
          if (!bases.has(filename)) return;
          const relPath = relative(chroniclesRoot, join(dir, filename)).replace(/\\/g, "/");
          scheduleBroadcast(relPath);
        });
      } catch {
        // fs.watch can fail on some mounts; fall through — clients still poll.
      }
    }
  }

  let watchersStarted = false;

  return {
    name: "allbyte-test-data-events",
    configureServer(server) {
      server.middlewares.use("/test-data-events", (req, res, next) => {
        if (req.method !== "GET") return next();
        if (!watchersStarted) {
          watchersStarted = true;
          startWatchers();
        }
        res.setHeader("Content-Type", "text/event-stream");
        res.setHeader("Cache-Control", "no-store, no-transform");
        res.setHeader("Connection", "keep-alive");
        res.setHeader("X-Accel-Buffering", "no");
        res.flushHeaders?.();
        res.write(`event: ready\ndata: {}\n\n`);
        sseClients.add(res);
        // Heartbeat every 15s so proxies / browsers don't close idle connections
        const hb = setInterval(() => {
          try { res.write(`event: ping\ndata: {}\n\n`); } catch {}
        }, 15000);
        req.on("close", () => {
          clearInterval(hb);
          sseClients.delete(res);
        });
      });
    },
  };
}

// Dev-only: watch public/godot/** and push a full-reload to connected clients
// when Arc's redeploy_web.sh finishes syncing. Debounced so one deploy (~8
// files copied in quick succession) produces one reload, not eight.
// awaitWriteFinish guards against partial reads of the large index.pck file.
function godotReload() {
  return {
    name: "allbyte-godot-reload",
    configureServer(server) {
      let timer = null;
      let changed = 0;
      const godotDir = resolve("public/godot");
      console.log(`[godot-reload] watching ${godotDir}`);
      const watcher = chokidar.watch(godotDir, {
        ignoreInitial: true,
        usePolling: true,
        interval: 500,
        awaitWriteFinish: { stabilityThreshold: 200, pollInterval: 100 },
      });
      const trigger = () => {
        console.log(`[godot-reload] reload iframe (${changed} file(s))`);
        sseBroadcast("godot/reload");
        changed = 0;
      };
      watcher.on("all", () => {
        changed++;
        clearTimeout(timer);
        timer = setTimeout(trigger, 250);
      });
      server.httpServer?.once("close", () => watcher.close());
    },
  };
}

// Dev-only: serves the private marketing strategy to the distribution panel.
// The strategy lives in a gitignored file and must never reach the public repo
// or the public CDN, so the panel fetches it at RUNTIME rather than baking it
// into the build. This endpoint is the dev half of that contract; in prod the
// same shape comes from the admin-gated Lambda (GET /admin/marketing/distribution),
// which is why the panel needs no dev/prod branching beyond the URL.
//
// Read-only by design. If the strategy ever becomes writable from the console,
// this is NOT the place to add the write — it would need the same admin gate
// the prod route has, and this middleware has no auth at all (dev-only, bound
// to the local dev server).
function marketingDistribution() {
  const distPath = resolve("./private/marketing/devlog-distribution.json");
  return {
    name: "allbyte-marketing-distribution",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url?.replace(/\/$/, "") ?? "";
        if (req.method !== "GET" || url !== "/api/marketing-distribution") return next();
        res.setHeader("Content-Type", "application/json");
        res.setHeader("Cache-Control", "no-store");
        if (!existsSync(distPath)) {
          // Absent private file is expected on a fresh clone — report it as a
          // typed payload so the panel can render a real hint instead of a
          // silent blank (the old .astro version swallowed this case).
          res.statusCode = 404;
          return res.end(JSON.stringify({ error: "no-private-strategy", path: "private/marketing/devlog-distribution.json" }));
        }
        try {
          res.end(readFileSync(distPath, "utf8"));
        } catch (e) {
          res.statusCode = 500;
          res.end(JSON.stringify({ error: "read-failed", detail: e.message }));
        }
      });
    },
  };
}

export default defineConfig({
  // Workshop cleanup (owner-approved 2026-10-29): retired console tabs keep
  // their URLs as redirects, so old bookmarks and relayed links still land.
  // Scenarios moved into Saves; Players + Traffic merged into Audience; the
  // rest fall back to the console home.
  redirects: {
    // The game had this address for a day, and may get it back.
    "/nesis/": "/",
    "/test/scenarios/": "/test/saves/",
    "/test/play-funnel/": "/test/audience/",
    "/test/traffic/": "/test/audience/",
    "/test/decisions/": "/test/",
    "/test/tickets/": "/test/",
    "/test/tests/": "/test/",
    "/test/marketing-queue/": "/test/",
    "/test/session/": "/test/",
  },
  // Required for sitemap generation and absolute URLs. Kept identical to the
  // SITE constant BaseLayout uses for canonical/OG tags — if one moves, move both.
  site: "https://allbyte.studio",
  integrations: [
    svelte(),
    // Sitemap: the public, indexable surface only.
    //
    // The filter is a PREDICATE, not a maintained blocklist — adding a page
    // under /test/ or drafting a devlog post removes it from the sitemap with
    // no edit here. It shares isNoIndexPath() with the <meta name="robots">
    // tag in BaseLayout, so a page can never be noindex-ed and simultaneously
    // advertised for crawling.
    sitemap({
      // /manual/ is a hand-authored static page under public/, not an Astro
      // route, so route discovery cannot see it — and it is one of the most
      // player-facing pages on the site (the hero links straight to it). Listed
      // explicitly rather than left out.
      customPages: ["https://allbyte.studio/manual/"],
      filter: (page) => {
        // `page` is an absolute URL; compare on pathname only.
        let path = page;
        try {
          path = new URL(page).pathname;
        } catch {
          /* already a path */
        }
        if (isNoIndexPath(path)) return false;
        if (DRAFT_DEVLOG_PATHS.has(path)) return false;
        return true;
      },
      // Relative emphasis across the pages that ARE indexed (owner 2026-10-06).
      // The order is deliberate and reflects what the site is FOR: playing the
      // game comes first, the Game Manual second, art/soundtrack visible but
      // behind both. Everything studio- or engineering-flavoured is not in this
      // file at all.
      //
      // Be clear-eyed about what this buys: Google has stated publicly that it
      // ignores <priority>, so this does NOT move Google rankings. Bing and
      // smaller crawlers do still read it, and it costs nothing to state the
      // intent accurately. The levers that actually decide "manual over
      // everything else" are internal linking and titles — which is why the
      // manual sits in the hero CTA, is labelled "Game Manual" in both footer
      // navs, and now carries "Game Manual" in its <title>.
      serialize: (item) => {
        const path = new URL(item.url).pathname;
        const priority =
          path === "/" || path === "/play/"
            ? 1.0
            : path === "/manual/"
              ? 0.9
              : path === "/artwork/"
                ? 0.8
                : ["/walkthrough/", "/chronicles_of_nesis/", "/fonts/"].includes(path)
                  ? 0.6
                  : 0.5;
        return { ...item, priority };
      },
    }),
  ],
  trailingSlash: "always",
  build: {
    // Inline the stylesheets rather than linking them.
    //
    // /play/ server-renders the AllByte boot shell, so it COULD paint as soon
    // as the HTML lands (~110ms). Measured on a throttled 1.5Mbps/120ms link it
    // painted at 666ms instead, because the render-blocking stylesheet cannot
    // even begin loading until the HTML is parsed (291ms) and then costs
    // another 259ms on the wire. That gap is the pause after the homepage's
    // pixel dissolve — the browser has navigated but has nothing it may paint.
    //
    // The two sheets are ~35KB raw but ~6KB gzipped, so inlining trades a few
    // KB per document for an entire blocking round trip. Worth it here: most
    // visits are a single page (the homepage, or /play/ direct from a link),
    // so there is little cross-page stylesheet reuse to lose.
    inlineStylesheets: "always",
  },
  markdown: {
    // Order matters: remarkDirective parses the `::name[...]{...}` syntax into
    // directive nodes, and our transform must run AFTER it to see them.
    remarkPlugins: [remarkDirective, remarkWalkthroughDirectives],
  },
  vite: {
    define: {
      // Available to any component as __SITE_BUILD__; surfaced on the page by
      // BaseLayout so it can be read without devtools.
      __SITE_BUILD__: JSON.stringify(SITE_BUILD),
    },
    plugins: [tailwindcss(), marketingDistribution(), decisionWriteback(), ownerAnswerWriteback(), dialogueOverrideWriteback(), ambientOverrideWriteback(), relicVignetteOverrideWriteback(), gameTextWriteback(), walkthroughOverrideWriteback(), testDataEvents(), godotReload(), chroniclesProxy(), captureLocalProxy(), marketingPublish(), captionDrafter(), marketingApproveToArtwork(), manualSnapshotPreview(), deployTrigger()],
    server: {
      host: "0.0.0.0",
      allowedHosts: true,
      headers: {
        "Cross-Origin-Opener-Policy": "same-origin",
        "Cross-Origin-Embedder-Policy": "credentialless",
      },
      watch: {
        // Exclude public/godot/ from Vite's built-in watcher. Without this,
        // Vite detects changes to public/ and does a full program reload
        // (tearing down HMR) before our godot-reload plugin can send its
        // custom iframe-only reload event.
        ignored: ["**/public/godot/**"],
      },
      // Dev-only proxy: forwards /tempo-api/* to http://localhost:3200/api/*.
      // Tempo's HTTP query API has no built-in CORS, so the InFlightApp svelte
      // component fetches through this proxy instead of hitting Tempo directly.
      // In prod (allbyte.studio) this proxy doesn't exist; fetches 404 and the
      // in-flight UI silently shows empty — the desired behavior since Tempo
      // is bound 127.0.0.1-only and never reachable from the public site.
      //
      // Subtle: Astro's `trailingSlash: "always"` only routes through this
      // proxy when the request path itself carries a trailing slash before the
      // query string (e.g. /tempo-api/search/?tags=...). Tempo, however,
      // returns 404 for /api/search/ — it expects /api/search. So we strip
      // the trailing slash before forwarding. The InFlightApp client must
      // request paths in /tempo-api/<endpoint>/ form.
      proxy: {
        "/tempo-api": {
          target: "http://localhost:3200",
          changeOrigin: true,
          rewrite: (path) => path.replace(/^\/tempo-api/, "/api").replace(/\/(\?|$)/, "$1"),
        },
      },
    },
  },
});
