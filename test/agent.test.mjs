import test from "node:test";
import assert from "node:assert/strict";
import { agent, connect } from "../vs-copilot.agent.js";

const gateway = {
  url: "http://127.0.0.1:3425",
  v1: "http://127.0.0.1:3425/v1/",
  key: "magpie-test-key",
};

test("agent descriptor matches Magpie's agent plugin contract", () => {
  assert.equal(agent.id, "vs-copilot");
  assert.equal(agent.format, "json");
  assert.equal(agent.model, "model");
  assert.equal(agent.prefix, "magpie/");
  assert.equal(agent.effort, true);
  assert.ok(agent.ua.includes("openai"));
  assert.match(agent.config, /state\.json$/);
  assert.ok(agent.notice.length > 0);
  assert.equal(typeof connect, "function");
});

test("connect returns one byok key with Visual Studio provider fields", () => {
  const result = connect({
    gateway,
    model: { id: "auto/glm-5.4" },
    models: [
      { id: "auto/glm-5.4", context: 100000, output: 8192, images: false },
      { id: "auto/vision", context: 200000, output: 16384, images: true },
    ],
  });

  assert.deepEqual(Object.keys(result), ["byok"]);
  const { byok } = result;
  assert.equal(byok.version, 1);
  assert.equal(byok.providerName, "openai-compatible");
  assert.equal(byok.userConfigurationId, "magpie");
  assert.equal(byok.schemaVersion, 5);
  assert.equal(byok.endpoint, 11);
  assert.equal(byok.wireApi, "Completions");
  assert.equal(byok.customURL, "http://127.0.0.1:3425/v1");
  assert.equal(byok.selectedModel, "auto/glm-5.4");
  assert.equal(byok.models.length, 2);

  assert.deepEqual(byok.models[0], {
    Id: "auto/glm-5.4",
    DisplayName: "auto/glm-5.4",
    IsToolCallingEnabled: true,
    IsVisionEnabled: false,
    MaxInputTokens: 100000,
    MaxOutputTokens: 8192,
    ProviderName: "openai-compatible",
    IsCustom: false,
    IsSelected: true,
    CustomURL: "http://127.0.0.1:3425/v1",
    WireApi: "Completions",
  });
  assert.equal(byok.models[1].IsVisionEnabled, true);
  assert.equal(byok.models[1].MaxOutputTokens, 16384);
});

test("connect falls back to gateway.url + /v1 and fills defaults", () => {
  const { byok } = connect({
    gateway: { url: "http://127.0.0.1:3425/" },
    model: { id: "tiny" },
    models: [
      { id: "tiny", output: 999999 },
      { id: "tiny" },
      { id: "" },
      null,
      { id: "other" },
    ],
  });

  assert.equal(byok.customURL, "http://127.0.0.1:3425/v1");
  assert.deepEqual(
    byok.models.map((m) => m.Id),
    ["tiny", "other"],
  );
  assert.equal(byok.models[0].MaxInputTokens, 131072);
  assert.equal(byok.models[0].MaxOutputTokens, 131072);
  assert.equal(byok.models[1].MaxOutputTokens, 8192);
});

test("connect throws when Magpie gives no gateway URL", () => {
  assert.throws(() => connect({ gateway: {}, models: [] }), /gateway URL/);
  assert.throws(() => connect({ models: [] }), /gateway URL/);
});
