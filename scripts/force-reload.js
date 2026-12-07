#!/usr/bin/env node
/**
 * force-reload.js — make every open /play/ tab reload onto the live build.
 *
 * Deploys never reload a running game (owner, 2026-12-06): players pick up a
 * new build the next time they load. This is the deliberate exception, for a
 * shipped build that breaks the game. It sets `forceReload: true` on the
 * channel's entry in s3://…/godot/channels.json; /play/ polls that file once a
 * minute (and when the tab comes back into view) and reloads any game running
 * an older version.
 *
 * The flag lasts for one deploy only: push-channel.js rewrites the channel's
 * entry on every deploy, so the next ordinary push clears it.
 *
 *   npm run force-reload                    # force everyone on alpha onto the live build
 *   npm run force-reload -- --clear         # take the flag back off
 *   npm run force-reload -- --dry-run
 */
import { execSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);
const arg = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const channel = arg("--channel", "alpha");
const clear = args.includes("--clear");
const dryRun = args.includes("--dry-run");
const bucket = process.env.AWS_S3_BUCKET || "allbyte.studio-site";
const region = process.env.AWS_REGION || "us-east-1";
const distribution = process.env.DISTRIBUTION_ID || "E1M9YWY7UW7130";
const key = "godot/channels.json";

const dir = mkdtempSync(join(tmpdir(), "force-reload-"));
const tmp = join(dir, "channels.json");
try {
  execSync(`aws s3 cp s3://${bucket}/${key} "${tmp}" --region ${region}`, { stdio: "ignore" });
  const channels = JSON.parse(readFileSync(tmp, "utf8"));
  const entry = channels[channel];
  if (!entry?.version) throw new Error(`channels.json has no "${channel}" entry`);
  if (clear) delete entry.forceReload;
  else entry.forceReload = true;
  console.log(`[force-reload] ${channel} ${entry.version}: forceReload ${clear ? "cleared" : "ON"}`);
  if (dryRun) {
    console.log(JSON.stringify(channels, null, 2));
  } else {
    writeFileSync(tmp, JSON.stringify(channels));
    execSync(
      `aws s3 cp "${tmp}" s3://${bucket}/${key} --region ${region} --cache-control "no-cache, max-age=0, must-revalidate" --content-type "application/json"`,
      { stdio: "inherit" },
    );
    execSync(`aws cloudfront create-invalidation --distribution-id ${distribution} --paths "/godot/channels.json"`, {
      stdio: "ignore",
    });
    console.log(
      clear
        ? "[force-reload] done."
        : "[force-reload] done. Open games reload within about a minute; the next deploy clears the flag.",
    );
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
