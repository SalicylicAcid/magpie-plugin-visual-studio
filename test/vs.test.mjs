import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_INPUT_TOKENS,
  DEFAULT_OUTPUT_TOKENS,
  USER_CONFIGURATION_ID,
  buildProvider,
  isOwnedProvider,
  mergeModels,
  newReferenceId,
  sanitizeModels,
  userKeptProvider,
} from "../lib/vs.mjs";

const URL = "http://127.0.0.1:3425/v1";

test("newReferenceId returns a 32 character hex id", () => {
  const id = newReferenceId();
  assert.match(id, /^[0-9a-f]{32}$/);
  assert.notEqual(id, newReferenceId());
});

test("sanitizeModels normalises entries and drops duplicates", () => {
  const models = sanitizeModels(
    [
      {
        Id: "  m1  ",
        DisplayName: " Model One ",
        IsToolCallingEnabled: false,
        IsVisionEnabled: true,
        MaxInputTokens: 5000,
        MaxOutputTokens: 9000,
      },
      { Id: "m1", DisplayName: "duplicate" },
      { Id: "m2" },
      { Id: "" },
      null,
    ],
    URL,
  );

  assert.deepEqual(
    models.map((m) => m.Id),
    ["m1", "m2"],
  );
  assert.equal(models[0].DisplayName, "Model One");
  assert.equal(models[0].IsToolCallingEnabled, false);
  assert.equal(models[0].IsVisionEnabled, true);
  assert.equal(models[0].MaxInputTokens, 5000);
  assert.equal(models[0].MaxOutputTokens, 5000, "output is clamped to input");
  assert.equal(models[0].CustomURL, URL);

  assert.equal(models[1].DisplayName, "m2");
  assert.equal(models[1].IsToolCallingEnabled, true);
  assert.equal(models[1].MaxInputTokens, DEFAULT_INPUT_TOKENS);
  assert.equal(models[1].MaxOutputTokens, DEFAULT_OUTPUT_TOKENS);
});

test("mergeModels keeps user ticks and appends models added in Visual Studio", () => {
  const generated = sanitizeModels(
    [
      { Id: "a", IsVisionEnabled: false },
      { Id: "b", IsVisionEnabled: false },
    ],
    URL,
  );
  const existing = [
    { Id: "a", IsSelected: false, DisplayName: "old a" },
    { Id: "mine", DisplayName: "My model", IsSelected: true },
    { Id: "b" },
    { Id: "mine", DisplayName: "duplicate mine" },
  ];

  const merged = mergeModels(generated, existing);
  assert.deepEqual(
    merged.models.map((m) => m.Id),
    ["a", "b", "mine"],
  );
  assert.equal(merged.models[0].IsSelected, false);
  assert.equal(merged.models[1].IsSelected, true);
  assert.equal(merged.models[2].DisplayName, "My model");
  assert.deepEqual(merged.generatedIds, ["a", "b"]);
  assert.deepEqual(
    merged.userAdded.map((m) => m.Id),
    ["mine"],
  );
});

test("buildProvider writes the Visual Studio provider shape and keeps unknown keys", () => {
  const provider = buildProvider({
    customURL: URL,
    models: sanitizeModels([{ Id: "a" }], URL),
    referenceId: "abc123",
    base: {
      SchemaVersion: 4,
      Name: "old",
      ReferenceId: "old",
      UserConfigurationId: "x",
      IsApiKeyAvailable: false,
      Models: [],
      Endpoint: 1,
      IsEnabled: false,
      CustomURL: "old",
      FutureField: true,
    },
  });

  assert.deepEqual(Object.keys(provider), [
    "SchemaVersion",
    "Name",
    "ReferenceId",
    "UserConfigurationId",
    "IsApiKeyAvailable",
    "Models",
    "Endpoint",
    "IsEnabled",
    "CustomURL",
    "FutureField",
  ]);
  assert.equal(provider.SchemaVersion, 5);
  assert.equal(provider.Name, "openai-compatible");
  assert.equal(provider.ReferenceId, "abc123");
  assert.equal(provider.UserConfigurationId, USER_CONFIGURATION_ID);
  assert.equal(provider.IsApiKeyAvailable, true);
  assert.equal(provider.Endpoint, 11);
  assert.equal(provider.IsEnabled, true);
  assert.equal(provider.CustomURL, URL);
  assert.equal(provider.FutureField, true);
});

test("isOwnedProvider only matches the provider this bridge wrote", () => {
  const bridge = { referenceId: "abc123" };
  const ours = { Name: "openai-compatible", UserConfigurationId: "magpie", ReferenceId: "abc123" };

  assert.equal(isOwnedProvider(ours, bridge), true);
  assert.equal(isOwnedProvider({ ...ours, ReferenceId: "other" }, bridge), false);
  assert.equal(isOwnedProvider({ ...ours, UserConfigurationId: "" }, bridge), false);
  assert.equal(isOwnedProvider({ ...ours, Name: "azure" }, bridge), false);
  assert.equal(isOwnedProvider(ours, null), true);
  assert.equal(isOwnedProvider(null, bridge), false);
});

test("userKeptProvider hands left-over models back to the user", () => {
  const ours = buildProvider({
    customURL: URL,
    models: sanitizeModels([{ Id: "a" }, { Id: "mine" }], URL),
    referenceId: "abc123",
  });
  const kept = userKeptProvider(ours, [ours.Models[1]]);

  assert.equal(kept.UserConfigurationId, "");
  assert.equal(kept.ReferenceId, "abc123");
  assert.equal(kept.CustomURL, URL);
  assert.equal(kept.IsEnabled, true);
  assert.deepEqual(
    kept.Models.map((m) => m.Id),
    ["mine"],
  );
});
