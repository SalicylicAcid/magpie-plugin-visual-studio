import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { connect } from "../vs-copilot.agent.js";
import { start } from "../index.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(predicate, timeout = 4000) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (predicate()) return true;
    await sleep(25);
  }
  return predicate();
}

test("runtime watches state.json, syncs Visual Studio and restores on disconnect", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vs-copilot-runtime-"));
  const dir = path.join(root, "bridge");
  const target = path.join(root, "byok", "ConfiguredBringYourOwnModel_v2.json");
  const stateFile = path.join(dir, "state.json");
  const keys = {
    MAGPIE_VS_COPILOT_CONFIG_DIR: dir,
    MAGPIE_VS_COPILOT_STATE_FILE: stateFile,
    MAGPIE_VS_COPILOT_BRIDGE_FILE: path.join(dir, "bridge.json"),
    MAGPIE_VS_COPILOT_BACKUP_FILE: path.join(dir, "backup.json"),
    MAGPIE_VS_COPILOT_BYOK_FILE: target,
  };
  const previous = {};
  for (const [key, value] of Object.entries(keys)) {
    previous[key] = process.env[key];
    process.env[key] = value;
  }

  const runtime = start({ client: { app: { log: () => {} } } });
  t.after(() => {
    runtime?.stop?.();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  assert.ok(runtime);
  assert.equal(fs.readFileSync(stateFile, "utf8"), "{}\n");

  const state = connect({
    gateway: { url: "http://127.0.0.1:3425", v1: "http://127.0.0.1:3425/v1", key: "k" },
    model: { id: "auto/glm-5.4" },
    models: [{ id: "auto/glm-5.4" }],
  });
  fs.writeFileSync(stateFile, `${JSON.stringify({ ...state, model: "magpie/auto/glm-5.4" })}\n`, "utf8");

  assert.equal(
    await waitFor(() => fs.existsSync(target)),
    true,
    "target file should be written after state.json changes",
  );
  const providers = JSON.parse(fs.readFileSync(target, "utf8"));
  assert.equal(providers[0].UserConfigurationId, "magpie");
  assert.equal(providers[0].Models[0].Id, "auto/glm-5.4");

  fs.writeFileSync(stateFile, "{}\n", "utf8");
  assert.equal(
    await waitFor(() => !fs.existsSync(target)),
    true,
    "target file should be removed again after disconnect",
  );
});
