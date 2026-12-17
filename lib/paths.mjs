// Default paths and environment overrides for local development and tests.
// The plugin itself has no settings UI yet, so env vars are the easiest way
// to point the bridge at a copy of the VS file without touching the real one.
import os from "node:os";
import path from "node:path";

export function configDir(env = process.env) {
  return (
    env.MAGPIE_VS_COPILOT_CONFIG_DIR ||
    path.join(os.homedir(), ".config", "magpie", "vs-copilot-byok")
  );
}

export function statePath(env = process.env) {
  return env.MAGPIE_VS_COPILOT_STATE_FILE || path.join(configDir(env), "state.json");
}

export function bridgePath(env = process.env) {
  return env.MAGPIE_VS_COPILOT_BRIDGE_FILE || path.join(configDir(env), "bridge.json");
}

// Snapshot of the BYOK file before the plugin first changed it. Kept beside
// the bridge metadata so Disconnect can put the original bytes back.
export function backupPath(env = process.env) {
  return env.MAGPIE_VS_COPILOT_BACKUP_FILE || path.join(configDir(env), "backup.json");
}

export function targetPath(env = process.env) {
  if (env.MAGPIE_VS_COPILOT_BYOK_FILE) {
    return env.MAGPIE_VS_COPILOT_BYOK_FILE;
  }
  const local =
    env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  return path.join(
    local,
    "Microsoft",
    "VisualStudio",
    "Copilot",
    "BringYourOwnModel",
    "ConfiguredBringYourOwnModel_v2.json",
  );
}
