import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { connect } from "../vs-copilot.agent.js";
import { status, syncOnce } from "../lib/sync.mjs";

const GATEWAY = { url: "http://127.0.0.1:3425", v1: "http://127.0.0.1:3425/v1", key: "k" };
const MODELS = [
  { id: "auto/glm-5.4", context: 100000, output: 8192, images: false },
  { id: "auto/vision", context: 200000, output: 16384, images: true },
];

function setup(t, { targetContent, targetPath } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vs-copilot-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, "bridge");
  const target = targetPath || path.join(root, "byok", "ConfiguredBringYourOwnModel_v2.json");
  if (targetContent !== undefined) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, targetContent, "utf8");
  }
  const env = {
    MAGPIE_VS_COPILOT_CONFIG_DIR: dir,
    MAGPIE_VS_COPILOT_STATE_FILE: path.join(dir, "state.json"),
    MAGPIE_VS_COPILOT_BRIDGE_FILE: path.join(dir, "bridge.json"),
    MAGPIE_VS_COPILOT_BACKUP_FILE: path.join(dir, "backup.json"),
    MAGPIE_VS_COPILOT_BYOK_FILE: target,
  };
  return {
    root,
    env,
    dir,
    target,
    stateFile: env.MAGPIE_VS_COPILOT_STATE_FILE,
    bridgeFile: env.MAGPIE_VS_COPILOT_BRIDGE_FILE,
    backupFile: env.MAGPIE_VS_COPILOT_BACKUP_FILE,
  };
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function writeConnected(ctx, models = MODELS, selected = models[0].id) {
  const state = connect({ gateway: GATEWAY, model: { id: selected }, models });
  writeJson(ctx.stateFile, { ...state, model: `magpie/${selected}` });
}

function writeDisconnected(ctx) {
  writeJson(ctx.stateFile, {});
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

test("first sync writes the provider, backup and bridge metadata", (t) => {
  const ctx = setup(t);
  writeConnected(ctx);

  const first = syncOnce({ env: ctx.env, now: () => "2026-12-17T00:00:00.000Z" });
  assert.equal(first.status, "synced");
  assert.equal(first.models, 2);
  assert.equal(first.userModels, 0);

  const providers = readJson(ctx.target);
  assert.ok(Array.isArray(providers));
  assert.equal(providers.length, 1);
  const provider = providers[0];
  assert.equal(provider.Name, "openai-compatible");
  assert.equal(provider.UserConfigurationId, "magpie");
  assert.equal(provider.CustomURL, "http://127.0.0.1:3425/v1");
  assert.equal(provider.Endpoint, 11);
  assert.equal(provider.SchemaVersion, 5);
  assert.equal(provider.IsApiKeyAvailable, true);
  assert.equal(provider.IsEnabled, true);
  assert.deepEqual(
    provider.Models.map((m) => m.Id),
    ["auto/glm-5.4", "auto/vision"],
  );
  assert.equal(provider.Models[0].CustomURL, "http://127.0.0.1:3425/v1");
  assert.equal(provider.Models[1].IsVisionEnabled, true);

  const bridge = readJson(ctx.bridgeFile);
  assert.equal(bridge.referenceId, provider.ReferenceId);
  assert.equal(bridge.modelCount, 2);
  assert.deepEqual(bridge.generatedIds, ["auto/glm-5.4", "auto/vision"]);
  assert.equal(bridge.connectedAt, "2026-12-17T00:00:00.000Z");

  const backup = readJson(ctx.backupFile);
  assert.equal(backup.existed, false);
  assert.equal(backup.content, null);

  const second = syncOnce({ env: ctx.env });
  assert.equal(second.status, "unchanged");
  assert.equal(second.referenceId, bridge.referenceId);
  assert.equal(readJson(ctx.bridgeFile).referenceId, bridge.referenceId);
});

test("sync preserves other providers, user ticks and models added in Visual Studio", (t) => {
  const original =
    JSON.stringify(
      [
        { SchemaVersion: 5, Name: "azure", ReferenceId: "other", Models: [{ Id: "gpt" }] },
      ],
      null,
      2,
    ) + "\n";
  const ctx = setup(t, { targetContent: original });
  writeConnected(ctx);

  assert.equal(syncOnce({ env: ctx.env }).status, "synced");
  let providers = readJson(ctx.target);
  assert.equal(providers.length, 2);
  assert.equal(providers[0].Name, "azure");
  assert.equal(providers[1].UserConfigurationId, "magpie");

  // What Visual Studio writes when the user unticks a model and adds one of
  // their own to the custom endpoint.
  providers[1].Models[0].IsSelected = false;
  providers[1].Models.push({
    Id: "my-local-model",
    DisplayName: "My local model",
    ProviderName: "openai-compatible",
    CustomURL: "http://127.0.0.1:3425/v1",
    IsSelected: true,
  });
  fs.writeFileSync(ctx.target, `${JSON.stringify(providers, null, 2)}\n`, "utf8");

  const result = syncOnce({ env: ctx.env });
  assert.equal(result.status, "synced");
  assert.equal(result.models, 3);
  assert.equal(result.userModels, 1);

  providers = readJson(ctx.target);
  assert.equal(providers.length, 2);
  assert.deepEqual(
    providers[1].Models.map((m) => m.Id),
    ["auto/glm-5.4", "auto/vision", "my-local-model"],
  );
  assert.equal(providers[1].Models[0].IsSelected, false);
  assert.equal(providers[1].Models[1].IsSelected, true);
  assert.equal(providers[1].Models[2].DisplayName, "My local model");

  assert.equal(syncOnce({ env: ctx.env }).status, "unchanged");
});

test("disconnect restores the original file byte for byte", (t) => {
  const original = '[{"SchemaVersion":5,"Name":"azure","ReferenceId":"other","Models":[]}]\n';
  const ctx = setup(t, { targetContent: original });
  writeConnected(ctx);
  assert.equal(syncOnce({ env: ctx.env }).status, "synced");
  assert.notEqual(fs.readFileSync(ctx.target, "utf8"), original);

  writeDisconnected(ctx);
  const result = syncOnce({ env: ctx.env });
  assert.equal(result.status, "restored");
  assert.equal(result.source, "backup");
  assert.equal(fs.readFileSync(ctx.target, "utf8"), original);
  assert.equal(fs.existsSync(ctx.bridgeFile), false);
  assert.equal(fs.existsSync(ctx.backupFile), false);
  assert.equal(fs.readFileSync(ctx.stateFile, "utf8").includes("byok"), false);

  assert.equal(syncOnce({ env: ctx.env }).status, "idle");
});

test("disconnect keeps models the user added in Visual Studio", (t) => {
  const original =
    JSON.stringify([{ SchemaVersion: 5, Name: "azure", ReferenceId: "other", Models: [] }], null, 2) +
    "\n";
  const ctx = setup(t, { targetContent: original });
  writeConnected(ctx);
  syncOnce({ env: ctx.env });

  const providers = readJson(ctx.target);
  providers[1].Models.push({
    Id: "my-local-model",
    DisplayName: "My local model",
    ProviderName: "openai-compatible",
    CustomURL: "http://127.0.0.1:3425/v1",
    IsSelected: true,
  });
  fs.writeFileSync(ctx.target, `${JSON.stringify(providers, null, 2)}\n`, "utf8");

  writeDisconnected(ctx);
  const result = syncOnce({ env: ctx.env });
  assert.equal(result.status, "restored");
  assert.equal(result.source, "surgical");
  assert.equal(result.keptUserModels, 1);

  const after = readJson(ctx.target);
  assert.equal(after.length, 2);
  assert.equal(after[0].Name, "azure");
  assert.equal(after[1].UserConfigurationId, "");
  assert.equal(after[1].CustomURL, "http://127.0.0.1:3425/v1");
  assert.deepEqual(
    after[1].Models.map((m) => m.Id),
    ["my-local-model"],
  );
});

test("disconnect removes a file the plugin created from scratch", (t) => {
  const ctx = setup(t);
  writeConnected(ctx);
  assert.equal(syncOnce({ env: ctx.env }).status, "synced");
  assert.equal(fs.existsSync(ctx.target), true);

  writeDisconnected(ctx);
  const result = syncOnce({ env: ctx.env });
  assert.equal(result.status, "restored");
  assert.equal(result.source, "removed");
  assert.equal(fs.existsSync(ctx.target), false);
});

test("an unreadable target is left untouched", (t) => {
  const ctx = setup(t, { targetContent: "{not json" });
  writeConnected(ctx);

  const result = syncOnce({ env: ctx.env });
  assert.equal(result.status, "waiting");
  assert.equal(result.reason, "target-unreadable");
  assert.equal(fs.readFileSync(ctx.target, "utf8"), "{not json");
  assert.equal(fs.existsSync(ctx.bridgeFile), false);
  assert.equal(fs.existsSync(ctx.backupFile), false);
});

test("an unreadable or invalid state waits instead of restoring", (t) => {
  const ctx = setup(t);
  writeConnected(ctx);
  assert.equal(syncOnce({ env: ctx.env }).status, "synced");
  const synced = fs.readFileSync(ctx.target, "utf8");

  fs.writeFileSync(ctx.stateFile, "{half written", "utf8");
  let result = syncOnce({ env: ctx.env });
  assert.equal(result.status, "waiting");
  assert.equal(result.reason, "state-unreadable");
  assert.equal(fs.readFileSync(ctx.target, "utf8"), synced);
  assert.equal(fs.existsSync(ctx.bridgeFile), true);

  writeJson(ctx.stateFile, { byok: { customURL: "", models: [] } });
  result = syncOnce({ env: ctx.env });
  assert.equal(result.status, "waiting");
  assert.match(result.reason, /^state-invalid:/);
  assert.equal(fs.readFileSync(ctx.target, "utf8"), synced);
});

test("skips when Visual Studio is not installed", (t) => {
  const ctx = setup(t);
  const local = path.join(ctx.root, "local");
  fs.mkdirSync(local, { recursive: true });
  const env = {
    ...ctx.env,
    LOCALAPPDATA: local,
    MAGPIE_VS_COPILOT_BYOK_FILE: "",
  };
  writeConnected(ctx);

  let result = syncOnce({ env });
  assert.equal(result.status, "skipped");
  assert.equal(result.reason, "visual-studio-not-found");
  assert.equal(fs.existsSync(ctx.target), false);

  // A VisualStudio folder from VS 2022 alone is not enough; 18.x or Copilot must be there.
  fs.mkdirSync(path.join(local, "Microsoft", "VisualStudio"), { recursive: true });
  result = syncOnce({ env });
  assert.equal(result.status, "skipped");

  fs.mkdirSync(path.join(local, "Microsoft", "VisualStudio", "18.0_test"), { recursive: true });
  result = syncOnce({ env });
  assert.equal(result.status, "synced");
  assert.equal(fs.existsSync(path.join(local, "Microsoft", "VisualStudio", "Copilot", "BringYourOwnModel", "ConfiguredBringYourOwnModel_v2.json")), true);
});

test("adopts an existing Magpie provider when bridge metadata is missing", (t) => {
  const existing = [
    {
      SchemaVersion: 5,
      Name: "openai-compatible",
      ReferenceId: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      UserConfigurationId: "magpie",
      IsApiKeyAvailable: true,
      Models: [
        {
          Id: "auto/glm-5.4",
          DisplayName: "auto/glm-5.4",
          IsSelected: false,
          ProviderName: "openai-compatible",
          CustomURL: "http://127.0.0.1:3425/v1",
          WireApi: "Completions",
        },
      ],
      Endpoint: 11,
      IsEnabled: true,
      CustomURL: "http://127.0.0.1:3425/v1",
    },
  ];
  const ctx = setup(t, { targetContent: `${JSON.stringify(existing, null, 2)}\n` });
  writeConnected(ctx);

  const result = syncOnce({ env: ctx.env });
  assert.equal(result.status, "synced");
  assert.equal(result.referenceId, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
  const providers = readJson(ctx.target);
  assert.equal(providers.length, 1);
  assert.equal(providers[0].ReferenceId, "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa");
  assert.equal(providers[0].Models[0].IsSelected, false);

  writeDisconnected(ctx);
  assert.equal(syncOnce({ env: ctx.env }).status, "restored");
  assert.equal(readJson(ctx.target).length, 0);
});

test("status summarises state, bridge and target", (t) => {
  const ctx = setup(t);
  writeConnected(ctx);
  syncOnce({ env: ctx.env });

  const info = status({ env: ctx.env });
  assert.equal(info.state.exists, true);
  assert.equal(info.state.valid, true);
  assert.equal(info.state.connected, true);
  assert.equal(info.state.models, 2);
  assert.equal(info.state.customURL, "http://127.0.0.1:3425/v1");
  assert.equal(info.bridge.exists, true);
  assert.match(info.bridge.referenceId, /^[0-9a-f]{32}$/);
  assert.equal(info.backup.exists, true);
  assert.equal(info.backup.existed, false);
  assert.equal(info.target.exists, true);
  assert.equal(info.target.valid, true);
  assert.equal(info.target.providers, 1);
  assert.equal(info.target.magpieModels, 2);
  assert.equal(info.target.userModels, 0);
});
