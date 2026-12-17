// Magpie Bun runtime entry (package.json "main").
//
// Magpie's agent engine writes what connect() chose into state.json. This
// watcher mirrors state.byok into Visual Studio's ConfiguredBringYourOwnModel_v2.json
// and restores the original file when Magpie disconnects the agent. It must
// never take the shared Bun host down, so every failure is caught and logged.
import fs from "node:fs";
import path from "node:path";
import { backupPath, bridgePath, statePath, targetPath } from "./lib/paths.mjs";
import { syncOnce } from "./lib/sync.mjs";

const STARTED = Symbol.for("magpie.vs-copilot-byok.runtime.v1");
const POLL_MS = 2000;
const DEBOUNCE_MS = 60;

function statSignature(file) {
  try {
    const st = fs.statSync(file);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return "missing";
  }
}

export function start(input = {}) {
  if (globalThis[STARTED]) return null;
  globalThis[STARTED] = true;

  const env = process.env;
  const log = (level, message) => {
    try {
      input?.client?.app?.log?.({ body: { service: "vs-copilot", level, message } })?.catch?.(() => {});
    } catch {}
    try {
      console.log(`[vs-copilot] ${message}`);
    } catch {}
  };

  // Magpie decides whether an agent is detected by looking for its config
  // file. Create an empty state file so the row appears on the Agents page
  // before the first connect.
  try {
    const state = statePath(env);
    fs.mkdirSync(path.dirname(state), { recursive: true });
    if (!fs.existsSync(state)) fs.writeFileSync(state, "{}\n", "utf8");
  } catch {}

  let lastSignature = "";
  let lastLogKey = "";
  let retry = false;
  let stopped = false;
  let debounceTimer = null;
  const watchers = new Map();

  const runSync = (force = false) => {
    if (stopped) return;
    try {
      const files = [statePath(env), bridgePath(env), backupPath(env), targetPath(env)];
      const signature = files.map(statSignature).join("|");
      if (!force && !retry && signature === lastSignature) return;
      lastSignature = signature;

      const result = syncOnce({ env });
      retry = result.status === "waiting" || result.status === "error";

      const key = `${result.status}:${result.reason || ""}:${result.source || ""}:${result.models ?? ""}:${result.keptUserModels ?? ""}`;
      if (key === lastLogKey) return;
      lastLogKey = key;

      switch (result.status) {
        case "synced":
          log(
            "info",
            `synced ${result.models} models into Visual Studio; restart Visual Studio to pick them up`,
          );
          break;
        case "restored":
          log(
            "info",
            result.keptUserModels
              ? `restored Visual Studio BYOK; kept ${result.keptUserModels} models added in Visual Studio`
              : "restored Visual Studio BYOK after Magpie disconnected",
          );
          break;
        case "waiting":
          log(
            "warn",
            `waiting: ${result.reason || "file not ready"}${result.error ? ` (${result.error})` : ""}`,
          );
          break;
        case "error":
          log("error", `sync failed: ${result.reason || "unknown error"}`);
          break;
        case "skipped":
          log("info", `skipped: ${result.reason}`);
          break;
        default:
          break;
      }
    } catch (err) {
      log("error", `sync failed: ${err && err.message ? err.message : String(err)}`);
    }
  };

  const scheduleSync = (delay = DEBOUNCE_MS) => {
    if (stopped) return;
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      runSync(true);
    }, delay);
    debounceTimer.unref?.();
  };

  const attachDirWatcher = (key, dir, wantedFile) => {
    if (stopped || watchers.has(key) || !fs.existsSync(dir)) return;
    try {
      const watcher = fs.watch(dir, (_event, filename) => {
        if (!filename || String(filename) === wantedFile) scheduleSync();
      });
      watcher.on?.("error", () => {
        try {
          watcher.close();
        } catch {}
        watchers.delete(key);
      });
      watchers.set(key, watcher);
    } catch {}
  };

  const attachWatchers = () => {
    attachDirWatcher("state", path.dirname(statePath(env)), path.basename(statePath(env)));
    attachDirWatcher("target", path.dirname(targetPath(env)), path.basename(targetPath(env)));
  };

  const cleanup = () => {
    stopped = true;
    if (debounceTimer) clearTimeout(debounceTimer);
    for (const watcher of watchers.values()) {
      try {
        watcher.close();
      } catch {}
    }
    watchers.clear();
  };

  log("info", "adapter started");
  runSync(true);
  attachWatchers();

  const interval = setInterval(() => {
    attachWatchers();
    runSync(false);
  }, POLL_MS);
  interval.unref?.();

  process.once("exit", cleanup);
  process.once("SIGTERM", cleanup);
  process.once("SIGINT", cleanup);

  return { stop: cleanup, sync: () => runSync(true) };
}

export default {
  id: "magpie-plugin-vs-copilot-byok",
  server: async (input) => {
    start(input);
    return {};
  },
};
