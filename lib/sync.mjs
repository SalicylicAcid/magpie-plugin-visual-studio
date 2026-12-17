// Bridge between Magpie's agent state and Visual Studio's BYOK provider file.
//
// Magpie writes connect()'s result to state.json ({ byok: {...}, model: "..." })
// and removes that key again when the agent is disconnected. This module
// mirrors state.byok into ConfiguredBringYourOwnModel_v2.json and puts the
// original file back once Magpie lets go. It is plain Node/Bun code with no
// dependencies, so the CLI can drive it too.
import fs from "node:fs";
import path from "node:path";
import {
  PROVIDER_NAME,
  USER_CONFIGURATION_ID,
  buildProvider,
  isObject,
  isOwnedProvider,
  mergeModels,
  newReferenceId,
  sanitizeModels,
  userKeptProvider,
} from "./vs.mjs";
import { backupPath, bridgePath, statePath, targetPath } from "./paths.mjs";

const BRIDGE_VERSION = 1;
const BACKUP_VERSION = 1;

function pathSet(env) {
  return {
    state: statePath(env),
    bridge: bridgePath(env),
    backup: backupPath(env),
    target: targetPath(env),
  };
}

function isOurProvider(entry, meta) {
  return (
    isOwnedProvider(entry, meta) ||
    (isObject(entry) &&
      entry.Name === PROVIDER_NAME &&
      entry.UserConfigurationId === USER_CONFIGURATION_ID)
  );
}

function parseJson(text) {
  const clean = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  return JSON.parse(clean);
}

function readText(file) {
  try {
    return { exists: true, text: fs.readFileSync(file, "utf8") };
  } catch (err) {
    if (err && err.code === "ENOENT") return { exists: false, text: "" };
    return { exists: true, error: err };
  }
}

function readJson(file) {
  const r = readText(file);
  if (!r.exists) return { exists: false };
  if (r.error) return { exists: true, ok: false, raw: null, error: r.error.message };
  try {
    return { exists: true, ok: true, value: parseJson(r.text), raw: r.text };
  } catch (err) {
    return { exists: true, ok: false, raw: r.text, error: err.message };
  }
}

function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {}
}

// Write through a sibling temp file so Visual Studio never reads half a file.
// Renames on Windows can transiently fail with EPERM/EBUSY while another
// process has the destination open, so retry briefly before giving up.
export function writeTextAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`;
  fs.writeFileSync(tmp, text, "utf8");
  let lastError;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      fs.renameSync(tmp, file);
      return;
    } catch (err) {
      lastError = err;
      if (!err || !["EPERM", "EACCES", "EBUSY"].includes(err.code)) break;
      sleepSync(25 * (attempt + 1));
    }
  }
  try {
    fs.rmSync(tmp, { force: true });
  } catch {}
  throw lastError;
}

// The BYOK file is an array of provider entries; older builds wrote a single
// object. Both are accepted, and what we write is always the array.
function providerList(value) {
  if (Array.isArray(value)) return value;
  if (isObject(value)) return [value];
  return null;
}

// What state.byok asks for, or null when Magpie is not connected (no byok
// key). An invalid payload is reported instead of touching Visual Studio.
export function desiredFromState(state) {
  if (!isObject(state) || !isObject(state.byok)) return null;
  const { byok } = state;
  const customURL =
    typeof byok.customURL === "string" ? byok.customURL.trim().replace(/\/+$/, "") : "";
  if (!customURL) return { invalid: true, reason: "byok.customURL is empty" };
  const models = sanitizeModels(byok.models, customURL);
  if (models.length === 0) return { invalid: true, reason: "byok.models has no valid model" };
  return { customURL, models };
}

// Creating the BYOK file from scratch is only right when Visual Studio 2026
// has left its per-user data here; a test or CLI run may point at a custom
// file with the env override instead.
function targetCreatable(env, target) {
  if (env && env.MAGPIE_VS_COPILOT_BYOK_FILE) return true;
  // ...\Microsoft\VisualStudio\Copilot\BringYourOwnModel\<file>.json
  const vsRoot = path.dirname(path.dirname(path.dirname(target)));
  if (fs.existsSync(path.dirname(target))) return true;
  try {
    return fs
      .readdirSync(vsRoot, { withFileTypes: true })
      .some((entry) => entry.isDirectory() && (/^18\./.test(entry.name) || entry.name === "Copilot"));
  } catch {
    return false;
  }
}

function applyConnected({ env, paths, desired, now }) {
  const targetRead = readJson(paths.target);
  if (targetRead.exists && !targetRead.ok) {
    return { status: "waiting", reason: "target-unreadable", error: targetRead.error };
  }
  if (!targetRead.exists && !targetCreatable(env, paths.target)) {
    return { status: "skipped", reason: "visual-studio-not-found" };
  }
  const entries = targetRead.exists ? providerList(targetRead.value) : [];
  if (!entries) return { status: "waiting", reason: "target-not-a-provider-list" };

  const bridgeRead = readJson(paths.bridge);
  const meta = bridgeRead.ok && isObject(bridgeRead.value) ? bridgeRead.value : null;
  let referenceId = meta && typeof meta.referenceId === "string" ? meta.referenceId : "";

  let index = entries.findIndex((entry) => isOurProvider(entry, meta));
  if (index < 0 && referenceId) {
    index = entries.findIndex((entry) => isObject(entry) && entry.ReferenceId === referenceId);
  }
  const existing = index >= 0 ? entries[index] : null;
  if (existing && typeof existing.ReferenceId === "string" && existing.ReferenceId) {
    referenceId = existing.ReferenceId;
  }
  if (!referenceId) referenceId = newReferenceId();

  const merged = mergeModels(desired.models, existing ? existing.Models : []);
  const provider = buildProvider({
    customURL: desired.customURL,
    models: merged.models,
    referenceId,
    base: existing || undefined,
  });

  const nextEntries = entries.slice();
  if (index >= 0) nextEntries[index] = provider;
  else nextEntries.push(provider);

  const nextText = `${JSON.stringify(nextEntries, null, 2)}\n`;
  const sameTarget = targetRead.exists && targetRead.raw === nextText;

  // Keep the untouched original before our first write. If bridge.json is
  // already there the file may contain our entry, so never re-snapshot it.
  const backupRead = readJson(paths.backup);
  if (!bridgeRead.exists && !backupRead.exists) {
    const backup = {
      version: BACKUP_VERSION,
      existed: targetRead.exists,
      content: targetRead.exists ? targetRead.raw : null,
      savedAt: now(),
    };
    writeTextAtomic(paths.backup, `${JSON.stringify(backup, null, 2)}\n`);
  }

  if (!sameTarget) writeTextAtomic(paths.target, nextText);

  const generatedIds = merged.generatedIds;
  const metaUnchanged =
    Boolean(meta) &&
    meta.version === BRIDGE_VERSION &&
    meta.referenceId === referenceId &&
    meta.targetPath === paths.target &&
    meta.modelCount === merged.models.length &&
    Array.isArray(meta.generatedIds) &&
    JSON.stringify(meta.generatedIds) === JSON.stringify(generatedIds);
  if (sameTarget && metaUnchanged) {
    return {
      status: "unchanged",
      models: merged.models.length,
      userModels: merged.userAdded.length,
      referenceId,
      target: paths.target,
    };
  }

  const nextMeta = {
    version: BRIDGE_VERSION,
    referenceId,
    targetPath: paths.target,
    modelCount: merged.models.length,
    generatedIds,
    connectedAt: meta && typeof meta.connectedAt === "string" ? meta.connectedAt : now(),
    updatedAt: now(),
  };
  const nextMetaText = `${JSON.stringify(nextMeta, null, 2)}\n`;
  if (!bridgeRead.ok || bridgeRead.raw !== nextMetaText) {
    writeTextAtomic(paths.bridge, nextMetaText);
  }

  return {
    status: "synced",
    models: merged.models.length,
    userModels: merged.userAdded.length,
    referenceId,
    target: paths.target,
  };
}

function applyDisconnect({ paths }) {
  const bridgeRead = readJson(paths.bridge);
  const backupRead = readJson(paths.backup);
  const meta = bridgeRead.ok && isObject(bridgeRead.value) ? bridgeRead.value : null;
  const hadBridge = bridgeRead.exists || backupRead.exists;

  const cleanup = () => {
    for (const file of [paths.bridge, paths.backup]) {
      try {
        fs.rmSync(file, { force: true });
      } catch {}
    }
  };

  const targetRead = readJson(paths.target);
  if (!targetRead.exists) {
    cleanup();
    return hadBridge ? { status: "restored", source: "missing-target" } : { status: "idle" };
  }

  const backup = backupRead.ok && isObject(backupRead.value) ? backupRead.value : null;
  const backupHasRaw = Boolean(
    backup && backup.existed === true && typeof backup.content === "string",
  );

  if (!targetRead.ok) {
    if (backupHasRaw) {
      writeTextAtomic(paths.target, backup.content);
      cleanup();
      return { status: "restored", source: "backup", target: paths.target };
    }
    return { status: "waiting", reason: "target-unreadable", error: targetRead.error };
  }

  const entries = providerList(targetRead.value);
  if (!entries) {
    if (backupHasRaw) {
      writeTextAtomic(paths.target, backup.content);
      cleanup();
      return { status: "restored", source: "backup", target: paths.target };
    }
    return { status: "waiting", reason: "target-not-a-provider-list" };
  }

  let oursIndex = entries.findIndex((entry) => isOurProvider(entry, meta));
  if (oursIndex < 0 && meta && typeof meta.referenceId === "string") {
    oursIndex = entries.findIndex(
      (entry) => isObject(entry) && entry.ReferenceId === meta.referenceId,
    );
  }
  if (oursIndex < 0 && !hadBridge) return { status: "idle" };

  const ours = oursIndex >= 0 ? entries[oursIndex] : null;
  // Without bridge metadata there is no record of which models Magpie wrote,
  // so nothing in our provider can be attributed to the user: remove it whole.
  const generatedIds = new Set(
    meta && Array.isArray(meta.generatedIds) ? meta.generatedIds : [],
  );
  const kept =
    meta && ours && Array.isArray(ours.Models)
      ? ours.Models.filter(
          (m) => isObject(m) && typeof m.Id === "string" && !generatedIds.has(m.Id),
        )
      : [];

  const remaining = entries.filter((entry) => !isOurProvider(entry, meta));

  // Untouched while connected: the file is the backup plus our entry, so put
  // the original bytes back exactly (comments or formatting included).
  if (backupHasRaw && kept.length === 0) {
    let backupEntries = null;
    try {
      backupEntries = providerList(parseJson(backup.content));
    } catch {}
    if (backupEntries && JSON.stringify(remaining) === JSON.stringify(backupEntries)) {
      writeTextAtomic(paths.target, backup.content);
      cleanup();
      return {
        status: "restored",
        source: "backup",
        target: paths.target,
        removedModels: ours && Array.isArray(ours.Models) ? ours.Models.length : 0,
      };
    }
  }

  if (!ours) {
    cleanup();
    return { status: "restored", source: "none", target: paths.target };
  }

  const nextEntries = remaining.slice();
  if (kept.length > 0) nextEntries.push(userKeptProvider(ours, kept));

  if (backup && backup.existed === false && nextEntries.length === 0) {
    try {
      fs.rmSync(paths.target, { force: true });
    } catch {}
    cleanup();
    return { status: "restored", source: "removed", target: paths.target };
  }

  const nextText = `${JSON.stringify(nextEntries, null, 2)}\n`;
  if (nextText !== targetRead.raw) writeTextAtomic(paths.target, nextText);
  cleanup();
  return {
    status: "restored",
    source: "surgical",
    target: paths.target,
    keptUserModels: kept.length,
  };
}

// One reconcile pass. Returns a result object and never throws for expected
// I/O or JSON problems; callers decide whether a result is worth logging.
export function syncOnce({
  env = process.env,
  now = () => new Date().toISOString(),
  disconnect = false,
} = {}) {
  const paths = pathSet(env);
  try {
    if (disconnect) return applyDisconnect({ paths });
    const stateRead = readJson(paths.state);
    if (stateRead.exists && !stateRead.ok) {
      return { status: "waiting", reason: "state-unreadable", error: stateRead.error };
    }
    const state = stateRead.exists ? stateRead.value : null;
    const desired = desiredFromState(state);
    if (!desired) return applyDisconnect({ paths });
    if (desired.invalid) {
      return { status: "waiting", reason: `state-invalid: ${desired.reason}` };
    }
    return applyConnected({ env, paths, desired, now });
  } catch (err) {
    return { status: "error", reason: err && err.message ? err.message : String(err) };
  }
}

// Read-only snapshot for the CLI and for troubleshooting.
export function status({ env = process.env } = {}) {
  const paths = pathSet(env);
  const stateRead = readJson(paths.state);
  const bridgeRead = readJson(paths.bridge);
  const backupRead = readJson(paths.backup);
  const targetRead = readJson(paths.target);

  const state = { exists: stateRead.exists, valid: Boolean(stateRead.ok), connected: false };
  if (stateRead.ok && isObject(stateRead.value)) {
    const desired = desiredFromState(stateRead.value);
    state.model = typeof stateRead.value.model === "string" ? stateRead.value.model : null;
    state.connected = Boolean(desired && !desired.invalid);
    if (desired && !desired.invalid) {
      state.models = desired.models.length;
      state.customURL = desired.customURL;
    } else if (desired && desired.invalid) {
      state.error = desired.reason;
    }
  } else if (stateRead.exists && !stateRead.ok) {
    state.error = stateRead.error;
  }

  const target = { exists: targetRead.exists, valid: false, providers: 0, magpieModels: 0 };
  if (targetRead.ok) {
    const entries = providerList(targetRead.value);
    if (entries) {
      target.valid = true;
      target.providers = entries.length;
      const ours = entries.find((entry) => isOurProvider(entry, null));
      if (ours && Array.isArray(ours.Models)) {
        target.magpieModels = ours.Models.length;
        const generated = new Set(
          Array.isArray(bridgeRead.value && bridgeRead.value.generatedIds)
            ? bridgeRead.value.generatedIds
            : [],
        );
        target.userModels = generated.size
          ? ours.Models.filter(
              (m) => isObject(m) && typeof m.Id === "string" && !generated.has(m.Id),
            ).length
          : 0;
      }
    }
  }

  return {
    paths,
    state,
    bridge: {
      exists: bridgeRead.exists,
      referenceId:
        bridgeRead.ok && isObject(bridgeRead.value) && typeof bridgeRead.value.referenceId === "string"
          ? bridgeRead.value.referenceId
          : null,
    },
    backup: {
      exists: backupRead.exists,
      existed:
        backupRead.ok && isObject(backupRead.value) && typeof backupRead.value.existed === "boolean"
          ? backupRead.value.existed
          : null,
    },
    target,
  };
}
