const test = require("node:test");
const assert = require("node:assert/strict");

const C = require("../extension/common.js");

test("glob matcher supports **, *, ?", () => {
  assert.equal(C.matchesGlob("src/app/main.ts", "src/**"), true);
  assert.equal(C.matchesGlob("src/app/main.ts", "src/*.ts"), false);
  assert.equal(C.matchesGlob("src/app.ts", "src/*.ts"), true);
  assert.equal(C.matchesGlob("abc/file.js", "a?c/*.js"), true);
  assert.equal(C.matchesGlob("abc/file.js", "a?d/*.js"), false);
  assert.equal(C.matchesGlob("dist/bundle.js", "**/dist/**"), true);
  assert.equal(C.matchesGlob("yarn.lock", "**/*.lock"), true);
});

test("ignore matching uses pattern list", () => {
  const patterns = ["**/*.lock", "**/dist/**", "docs/**"];
  assert.equal(C.isIgnoredPath("pnpm-lock.yaml", patterns), false);
  assert.equal(C.isIgnoredPath("yarn.lock", patterns), true);
  assert.equal(C.isIgnoredPath("pkg/package-lock.lock", patterns), true);
  assert.equal(C.isIgnoredPath("src/dist/bundle.js", patterns), true);
  assert.equal(C.isIgnoredPath("dist/bundle.js", patterns), true);
  assert.equal(C.isIgnoredPath("docs/README.md", patterns), true);
  assert.equal(C.isIgnoredPath("src/main.ts", patterns), false);
});

test("template renderer substitutes known variables", () => {
  const output = C.renderTemplate("repo={{repo}} #{{prNumber}} {{missing}}", {
    repo: "owner/repo",
    prNumber: 42
  });
  assert.equal(output, "repo=owner/repo #42 ");
});

test("schema validator accepts valid payload", () => {
  const payload = {
    results: [
      {
        path: "src/index.ts",
        score: 82,
        tags: ["core-logic", "bugfix"],
        risk_level: "medium",
        confidence: 0.83,
        rationale: "Touches core runtime path."
      }
    ]
  };

  const validation = C.validateAiResponse(payload);
  assert.equal(validation.ok, true);
  assert.deepEqual(validation.errors, []);
});

test("schema validator rejects additional properties", () => {
  const payload = {
    results: [
      {
        path: "src/index.ts",
        score: 12,
        tags: ["docs"],
        risk_level: "low",
        confidence: 0.5,
        rationale: "Docs only.",
        extra: true
      }
    ],
    bad: 1
  };

  const validation = C.validateAiResponse(payload);
  assert.equal(validation.ok, false);
  assert.ok(validation.errors.length >= 1);
});

test("normalize results adds default entries for missing paths", () => {
  const aiTargets = ["a.ts", "b.ts", "c.ts"];
  const normalized = C.normalizeAiResults(
    {
      results: [
        {
          path: "b.ts",
          score: 70,
          tags: ["core-logic"],
          risk_level: "high",
          confidence: 0.9,
          rationale: "Important path."
        }
      ]
    },
    aiTargets
  );

  assert.equal(Object.keys(normalized).length, 3);
  assert.equal(normalized["b.ts"].score, 70);
  assert.equal(normalized["a.ts"].score, 0);
  assert.equal(normalized["c.ts"].confidence, 0);
});

test("buildAiOrder sorts by score then original order and appends ignored", () => {
  const order = C.buildAiOrder({
    aiTargets: ["core.ts", "docs.md", "auth.ts"],
    originalOrder: ["docs.md", "core.ts", "auth.ts", "yarn.lock"],
    ignoredPaths: ["yarn.lock"],
    resultsByPath: {
      "core.ts": { score: 70 },
      "docs.md": { score: 20 },
      "auth.ts": { score: 70 }
    }
  });

  assert.deepEqual(order, ["core.ts", "auth.ts", "docs.md", "yarn.lock"]);
});

test("sha256Hex returns deterministic digest", async () => {
  const one = await C.sha256Hex("abc");
  const two = await C.sha256Hex("abc");
  assert.equal(one, two);
  assert.equal(one.length, 64);
});
