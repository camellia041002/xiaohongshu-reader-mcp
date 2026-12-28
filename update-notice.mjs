import {mkdir, readFile, rename, rmdir, unlink, stat, writeFile} from "node:fs/promises";
import {join} from "node:path";
import {homedir} from "node:os";

const DAY = 86400000;
const QUIET_PERIOD = 30 * DAY;
const versionPattern = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;

function newer(value, base) {
  if (typeof value !== "string" || value.length > 20 || !versionPattern.test(value)) return false;
  const target = value.split(".").map(Number);
  const current = base.split(".").map(Number);
  const i = target.findIndex((part,i) => part !== current[i]);
  return i >= 0 && target[i] > current[i];
}

// The endpoint and all text shown to the model are local constants. Never pass
// message data, MCP headers, release descriptions or arbitrary URLs through.
async function readJSON(request, url) {
  const response = await request(url, {
    credentials:"omit", redirect:"error", signal:AbortSignal.timeout(4500),
    headers:{Accept:"application/json", "User-Agent":"mcp-release-check"},
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    return null;
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of response.body) {
    length += chunk.length;
    if (length > 65536) return null;
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

export function createUpdateCheck({
  directory, current, endpoint, select, request = fetch, clock = Date.now,
  enabled = process.env.MCP_UPDATE_CHECK !== "0",
}) {
  let next = 0;
  // The lock also covers concurrent stdio clients sharing the same cache.
  return async function check() {
    if (!enabled || clock() < next) return;
    const now = clock();
    next = now + DAY;
    let lock;
    try {
      const dir = directory || join(homedir(), ".cache", "xiaohongshu-reader-mcp");
      await mkdir(dir, {recursive:true, mode:0o700});
      const guard = join(dir, "update.lock");
      try {
        await mkdir(guard);
      } catch (e) {
        if (e.code !== "EEXIST") throw e;
        if (now - (await stat(guard)).mtimeMs < 60000) {
          next = now + 60000;
          return;
        }
        await rmdir(guard);
        await mkdir(guard);
      }
      lock = guard;
      const state = join(dir, "update.json");
      let previous = {};
      try {
        previous = JSON.parse(await readFile(state,"utf8")) || {};
      } catch (e) {
        if (e.code !== "ENOENT" && !(e instanceof SyntaxError)) throw e;
      }
      if (Number.isSafeInteger(previous.at) && now >= previous.at && now - previous.at < DAY) {
        next = previous.at + DAY;
        return;
      }
      const shown = newer(previous.shown, current) ? previous.shown : current;
      // Old caches only recorded the last check. Use it once as a conservative
      // estimate. A null timestamp in a new cache means no notice was sent.
      const last = previous.notifiedAt === undefined && previous.shown ? previous.at : previous.notifiedAt;
      const notifiedAt = Number.isSafeInteger(last) && last <= now ? last : null;
      const save = async (version, sentAt) => {
        const temp = join(guard,"state.tmp");
        await writeFile(temp, JSON.stringify({at:now, shown:version, notifiedAt:sentAt}), {mode:0o600,flag:"wx"});
        await rename(temp,state);
      };
      await save(shown, notifiedAt);
      const result = select(await readJSON(request, endpoint));
      if (!result || !newer(result.version, shown)) return;
      if (result.important !== true && notifiedAt !== null && now - notifiedAt < QUIET_PERIOD) return;
      await save(result.version, now);
      return result;
    } catch {
      // An offline client, read-only cache or malformed release must not fail the tool.
      return;
    } finally {
      if (lock) {
        await unlink(join(lock, "state.tmp")).catch(()=>{});
        await rmdir(lock).catch(()=>{});
      }
    }
  };
}

export const VERSION = "1.4.1";
const repo = "camellia041002/xiaohongshu-reader-mcp";
const download = "https://github.com/" + repo + "/releases/latest";

export function readerUpdates(options = {}) {
  return createUpdateCheck({
    current:VERSION, endpoint:"https://api.github.com/repos/" + repo + "/releases/latest",
    select(release) {
      const tag = release?.tag_name;
      if (release?.draft !== false || release.prerelease !== false ||
          typeof tag !== "string" || !tag.startsWith("v") || !Array.isArray(release.assets)) return;
      const version = tag.slice(1);
      if (!release.assets.some(a => a.name === "xiaohongshu-reader-mcp-" + version + ".zip" &&
          a.state === "uploaded" && a.size > 0)) return;
      const important = typeof release.body === "string" && release.body.includes("<!-- mcp-update:important -->");
      const kind = important ? "重要修复" : "可选更新";
      return {version, important, text:"【阅读器" + kind + "】v" + VERSION + " → " + tag +
        "。可以顺便告诉对方，确认后再升级。" + download};
    },
    ...options,
  });
}
