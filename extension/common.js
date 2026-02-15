(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  }
  root.ReorderAICommon = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const SCHEMA_VERSION = 2;

  const STORAGE_KEYS = {
    promptProfiles: "reorderai_promptProfiles",
    activePromptProfileId: "reorderai_activePromptProfileId",
    providerProfiles: "reorderai_providerProfiles",
    activeProviderProfileId: "reorderai_activeProviderProfileId",
    ignorePatterns: "reorderai_ignorePatterns"
  };

  const DEFAULT_IGNORE_PATTERNS = [
    "**/*.lock",
    "package-lock.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    "**/dist/**",
    "**/build/**",
    "**/vendor/**",
    "**/.next/**",
    "**/coverage/**"
  ];

  const DEFAULT_SYSTEM_MESSAGE =
    "You are a senior code reviewer optimizing the review order of a pull request for human cognition. Output must be valid JSON only. Do not include any extra text.";

  const DEFAULT_PROMPT_TEMPLATE = [
    "You will receive a pull request with changed files and their truncated diffs (patches).",
    "Your goal: produce a review order that is optimal for a human reviewer's cognitive flow.",
    "",
    "## Step 1: Group files by logical coupling",
    "",
    "First, mentally group files that should be reviewed together:",
    "- A service and its caller, a type/interface and its consumer, a config and its usage",
    "- A module and its corresponding test file",
    "- Files that touch the same feature, endpoint, or data flow",
    "",
    "## Step 2: Order the groups (highest-risk group first)",
    "",
    "Rank groups by the highest-priority file in each group:",
    "- 90-100: security, auth, permissions, secrets, payment — breach or financial risk",
    "- 75-89 : core-logic, bugfix — central business logic or high-impact bug fixes",
    "- 60-74 : data-migration, api-contract — schema/contract changes affecting consumers",
    "- 45-59 : performance, infra-ci — performance-sensitive paths, CI/CD, deploy config",
    "- 25-44 : refactor, deps — refactors with behavior-change risk, dependency updates",
    "- 0-24  : tests, docs, generated — test-only, documentation, auto-generated or lock files",
    "",
    "## Step 3: Order files within each group",
    "",
    "Within a group, order for comprehension:",
    "1. Contract/interface/type definition first (understand the shape)",
    "2. Implementation (understand the behavior)",
    "3. Callers/consumers (understand the impact)",
    "4. Tests last (verify correctness)",
    "",
    "Higher-risk files within the same group get higher scores.",
    "",
    "## Scoring rules",
    "",
    "- Each file gets a score 0-100. Higher = review earlier.",
    "- CRITICAL: Assign fine-grained, well-distributed scores. Avoid clustering.",
    "- Each file MUST get a distinct score reflecting its relative position in the final order.",
    "- Files in the same group should have close but distinct scores.",
    "- Files in higher-priority groups must score higher than files in lower-priority groups.",
    "",
    "## Tags",
    "",
    "Assign 1-3 tags per file from this list:",
    "security, auth, permissions, secrets, payment, core-logic, bugfix,",
    "data-migration, api-contract, performance, infra-ci, refactor, deps, tests, docs, generated, unknown",
    "",
    "## Output rules",
    "",
    "- Return JSON only, conforming to the provided schema.",
    "- Only score paths listed in FILES below.",
    "- Analyze the diff content (patch field) carefully — do not rely solely on file path heuristics.",
    "- If patch is missing or empty, infer from path/metadata only and set confidence lower.",
    "- Rationale: 1-3 sentences explaining the group this file belongs to and why it has this priority.",
    "",
    "PR:",
    "repo={{repo}}",
    "prNumber={{prNumber}}",
    "title={{title}}",
    "body={{body}}",
    "",
    "FILES (each entry has `path` and optional `patch` with truncated diff):",
    "{{files}}"
  ].join("\n");

  const ALLOWED_TAGS = [
    "security",
    "auth",
    "permissions",
    "secrets",
    "payment",
    "core-logic",
    "bugfix",
    "data-migration",
    "api-contract",
    "performance",
    "infra-ci",
    "refactor",
    "deps",
    "tests",
    "docs",
    "generated",
    "unknown"
  ];

  const RESPONSE_SCHEMA = {
    name: "reorder_ai_scores",
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        results: {
          type: "array",
          items: {
            type: "object",
            additionalProperties: false,
            properties: {
              path: { type: "string" },
              score: { type: "number", minimum: 0, maximum: 100 },
              tags: {
                type: "array",
                items: {
                  type: "string",
                  enum: ALLOWED_TAGS.slice()
                }
              },
              risk_level: { type: "string", enum: ["low", "medium", "high"] },
              confidence: { type: "number", minimum: 0, maximum: 1 },
              rationale: { type: "string" }
            },
            required: ["path", "score", "tags", "risk_level", "confidence", "rationale"]
          }
        }
      },
      required: ["results"]
    },
    strict: true
  };

  function defaultPromptProfile(now) {
    return {
      id: "general",
      name: "general",
      template: DEFAULT_PROMPT_TEMPLATE,
      updatedAt: now
    };
  }

  function defaultProviderProfile(now) {
    return {
      id: "default-openai-compat",
      name: "Default Provider",
      format: "openai_compat",
      endpoint: "",
      model: "",
      auth: {
        type: "apiKey",
        apiKey: "",
        headerName: "Authorization",
        headerTemplateJson: {}
      },
      jsonResponseMode: "schema",
      timeoutMs: 30000,
      updatedAt: now
    };
  }

  function getDefaultSettings(now) {
    const ts = typeof now === "number" ? now : Date.now();
    const prompt = defaultPromptProfile(ts);
    const provider = defaultProviderProfile(ts);

    return {
      promptProfiles: [prompt],
      activePromptProfileId: prompt.id,
      providerProfiles: [provider],
      activeProviderProfileId: provider.id,
      ignorePatterns: DEFAULT_IGNORE_PATTERNS.slice()
    };
  }

  function deepClone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function generateId(prefix) {
    const seed = Math.random().toString(36).slice(2, 8);
    return `${prefix || "id"}-${Date.now()}-${seed}`;
  }

  function isObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
  }

  function stableStringify(value) {
    if (value === null || typeof value !== "object") {
      return JSON.stringify(value);
    }
    if (Array.isArray(value)) {
      const items = value.map(function (item) {
        return stableStringify(item);
      });
      return `[${items.join(",")}]`;
    }
    const keys = Object.keys(value).sort();
    const parts = [];
    for (let i = 0; i < keys.length; i += 1) {
      const key = keys[i];
      parts.push(`${JSON.stringify(key)}:${stableStringify(value[key])}`);
    }
    return `{${parts.join(",")}}`;
  }

  async function sha256Hex(input) {
    const text = typeof input === "string" ? input : stableStringify(input);

    if (
      typeof globalThis !== "undefined" &&
      globalThis.crypto &&
      globalThis.crypto.subtle &&
      typeof TextEncoder !== "undefined"
    ) {
      const encoder = new TextEncoder();
      const digest = await globalThis.crypto.subtle.digest("SHA-256", encoder.encode(text));
      const bytes = Array.from(new Uint8Array(digest));
      return bytes
        .map(function (b) {
          return b.toString(16).padStart(2, "0");
        })
        .join("");
    }

    if (typeof require === "function") {
      const nodeCrypto = require("crypto");
      return nodeCrypto.createHash("sha256").update(text).digest("hex");
    }

    throw new Error("SHA-256 is unavailable in this environment");
  }

  function normalizePath(path) {
    return String(path || "").replace(/\\+/g, "/").replace(/^\.\//, "");
  }

  function escapeRegExp(source) {
    return source.replace(/[|\\{}()[\]^$+?.]/g, "\\$&");
  }

  function globToRegExp(glob) {
    const tokenDoubleStarSlash = "__DOUBLE_STAR_SLASH__";
    const tokenSlashDoubleStar = "__SLASH_DOUBLE_STAR__";
    const input = normalizePath(glob)
      .replace(/\*\*\//g, tokenDoubleStarSlash)
      .replace(/\/\*\*/g, tokenSlashDoubleStar);

    let out = "^";
    for (let i = 0; i < input.length; i += 1) {
      if (input.startsWith(tokenDoubleStarSlash, i)) {
        out += "(?:.*/)?";
        i += tokenDoubleStarSlash.length - 1;
        continue;
      }
      if (input.startsWith(tokenSlashDoubleStar, i)) {
        out += "(?:/.*)?";
        i += tokenSlashDoubleStar.length - 1;
        continue;
      }

      const ch = input[i];
      const next = input[i + 1];

      if (ch === "*" && next === "*") {
        out += ".*";
        i += 1;
        continue;
      }
      if (ch === "*") {
        out += "[^/]*";
        continue;
      }
      if (ch === "?") {
        out += "[^/]";
        continue;
      }
      out += escapeRegExp(ch);
    }

    out += "$";
    return new RegExp(out);
  }

  function matchesGlob(path, pattern) {
    if (!pattern || typeof pattern !== "string") {
      return false;
    }
    try {
      return globToRegExp(pattern).test(normalizePath(path));
    } catch (_error) {
      return false;
    }
  }

  function isIgnoredPath(path, patterns) {
    const list = Array.isArray(patterns) ? patterns : [];
    for (let i = 0; i < list.length; i += 1) {
      if (matchesGlob(path, list[i])) {
        return true;
      }
    }
    return false;
  }

  function renderTemplate(template, vars) {
    const base = String(template || "");
    const dict = isObject(vars) ? vars : {};
    return base.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, function (_match, key) {
      if (!Object.prototype.hasOwnProperty.call(dict, key)) {
        return "";
      }
      const value = dict[key];
      return value === undefined || value === null ? "" : String(value);
    });
  }

  function extractJsonObjectFromText(text) {
    const raw = String(text || "").trim();
    if (!raw) {
      return null;
    }

    try {
      return JSON.parse(raw);
    } catch (_e) {
      // Continue and attempt to parse the first object-like block.
    }

    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start < 0 || end <= start) {
      return null;
    }

    const candidate = raw.slice(start, end + 1);
    try {
      return JSON.parse(candidate);
    } catch (_e2) {
      return null;
    }
  }

  function clampNumber(value, min, max) {
    if (typeof value !== "number" || Number.isNaN(value)) {
      return null;
    }
    if (value < min || value > max) {
      return null;
    }
    return value;
  }

  function validateAiResponse(payload) {
    const errors = [];

    if (!isObject(payload)) {
      errors.push("Top-level response must be an object");
      return { ok: false, errors: errors };
    }

    const topKeys = Object.keys(payload);
    if (topKeys.length !== 1 || topKeys[0] !== "results") {
      errors.push("Top-level object must only contain 'results'");
    }

    if (!Array.isArray(payload.results)) {
      errors.push("'results' must be an array");
      return { ok: false, errors: errors };
    }

    for (let i = 0; i < payload.results.length; i += 1) {
      const item = payload.results[i];
      const prefix = `results[${i}]`;

      if (!isObject(item)) {
        errors.push(`${prefix} must be an object`);
        continue;
      }

      const keys = Object.keys(item).sort();
      const required = ["confidence", "path", "rationale", "risk_level", "score", "tags"];
      if (keys.length !== required.length || required.some(function (key, idx) { return keys[idx] !== key; })) {
        errors.push(`${prefix} must contain only required fields`);
      }

      if (typeof item.path !== "string" || item.path.trim() === "") {
        errors.push(`${prefix}.path must be a non-empty string`);
      }
      if (clampNumber(item.score, 0, 100) === null) {
        errors.push(`${prefix}.score must be a number in 0..100`);
      }
      if (clampNumber(item.confidence, 0, 1) === null) {
        errors.push(`${prefix}.confidence must be a number in 0..1`);
      }
      if (!["low", "medium", "high"].includes(item.risk_level)) {
        errors.push(`${prefix}.risk_level must be one of low|medium|high`);
      }
      if (typeof item.rationale !== "string") {
        errors.push(`${prefix}.rationale must be a string`);
      }
      if (!Array.isArray(item.tags)) {
        errors.push(`${prefix}.tags must be an array`);
      } else {
        for (let t = 0; t < item.tags.length; t += 1) {
          if (!ALLOWED_TAGS.includes(item.tags[t])) {
            errors.push(`${prefix}.tags[${t}] has an invalid value`);
          }
        }
      }
    }

    return {
      ok: errors.length === 0,
      errors: errors,
      value: errors.length === 0 ? payload : null
    };
  }

  function normalizeAiResults(response, aiTargets) {
    const targets = Array.isArray(aiTargets) ? aiTargets.slice() : [];
    const resultMap = {};

    if (isObject(response) && Array.isArray(response.results)) {
      for (let i = 0; i < response.results.length; i += 1) {
        const item = response.results[i];
        if (!item || typeof item.path !== "string") {
          continue;
        }
        const path = normalizePath(item.path);
        if (!targets.includes(path)) {
          continue;
        }
        resultMap[path] = {
          path: path,
          score: typeof item.score === "number" ? item.score : 0,
          tags: Array.isArray(item.tags) && item.tags.length > 0 ? item.tags.slice() : ["unknown"],
          risk_level: ["low", "medium", "high"].includes(item.risk_level) ? item.risk_level : "low",
          confidence: typeof item.confidence === "number" ? item.confidence : 0,
          rationale:
            typeof item.rationale === "string" && item.rationale.trim()
              ? item.rationale
              : "No rationale provided by the model."
        };
      }
    }

    for (let j = 0; j < targets.length; j += 1) {
      const path = targets[j];
      if (!Object.prototype.hasOwnProperty.call(resultMap, path)) {
        resultMap[path] = {
          path: path,
          score: 0,
          tags: ["unknown"],
          risk_level: "low",
          confidence: 0,
          rationale: "No AI result returned for this file."
        };
      }
    }

    return resultMap;
  }

  function buildAiOrder(params) {
    const aiTargets = Array.isArray(params && params.aiTargets) ? params.aiTargets.slice() : [];
    const originalOrder = Array.isArray(params && params.originalOrder) ? params.originalOrder.slice() : [];
    const ignoredPaths = Array.isArray(params && params.ignoredPaths) ? params.ignoredPaths.slice() : [];
    const resultsByPath = isObject(params && params.resultsByPath) ? params.resultsByPath : {};

    const originalIndex = new Map();
    for (let i = 0; i < originalOrder.length; i += 1) {
      if (!originalIndex.has(originalOrder[i])) {
        originalIndex.set(originalOrder[i], i);
      }
    }

    const sorted = aiTargets.slice().sort(function (a, b) {
      const scoreA = resultsByPath[a] && typeof resultsByPath[a].score === "number" ? resultsByPath[a].score : 0;
      const scoreB = resultsByPath[b] && typeof resultsByPath[b].score === "number" ? resultsByPath[b].score : 0;

      if (scoreA !== scoreB) {
        return scoreB - scoreA;
      }

      const idxA = originalIndex.has(a) ? originalIndex.get(a) : Number.MAX_SAFE_INTEGER;
      const idxB = originalIndex.has(b) ? originalIndex.get(b) : Number.MAX_SAFE_INTEGER;
      return idxA - idxB;
    });

    const ignoredSet = new Set(ignoredPaths);
    const ignoredInOriginalOrder = originalOrder.filter(function (path) {
      return ignoredSet.has(path);
    });

    const output = [];
    const seen = new Set();

    for (let i = 0; i < sorted.length; i += 1) {
      if (!seen.has(sorted[i])) {
        output.push(sorted[i]);
        seen.add(sorted[i]);
      }
    }

    for (let j = 0; j < ignoredInOriginalOrder.length; j += 1) {
      if (!seen.has(ignoredInOriginalOrder[j])) {
        output.push(ignoredInOriginalOrder[j]);
        seen.add(ignoredInOriginalOrder[j]);
      }
    }

    return output;
  }

  function pruneEmptyPatterns(patterns) {
    if (!Array.isArray(patterns)) {
      return [];
    }
    const dedup = new Set();
    for (let i = 0; i < patterns.length; i += 1) {
      const pattern = String(patterns[i] || "").trim();
      if (!pattern) {
        continue;
      }
      dedup.add(pattern);
    }
    return Array.from(dedup);
  }

  function normalizePromptProfiles(raw, now) {
    const defaults = [defaultPromptProfile(now)];
    if (!Array.isArray(raw) || raw.length === 0) {
      return defaults;
    }

    const out = [];
    for (let i = 0; i < raw.length; i += 1) {
      const item = raw[i];
      if (!isObject(item)) {
        continue;
      }
      const id = typeof item.id === "string" && item.id.trim() ? item.id.trim() : generateId("prompt");
      const name = typeof item.name === "string" && item.name.trim() ? item.name.trim() : id;
      const template = typeof item.template === "string" && item.template.trim() ? item.template : DEFAULT_PROMPT_TEMPLATE;
      const updatedAt = typeof item.updatedAt === "number" ? item.updatedAt : now;
      out.push({ id: id, name: name, template: template, updatedAt: updatedAt });
    }

    return out.length > 0 ? out : defaults;
  }

  function normalizeProviderProfiles(raw, now) {
    const fallback = [defaultProviderProfile(now)];
    if (!Array.isArray(raw) || raw.length === 0) {
      return fallback;
    }

    const out = [];
    for (let i = 0; i < raw.length; i += 1) {
      const item = raw[i];
      if (!isObject(item)) {
        continue;
      }

      const id = typeof item.id === "string" && item.id.trim() ? item.id.trim() : generateId("provider");
      const name = typeof item.name === "string" && item.name.trim() ? item.name.trim() : id;
      const format = item.format === "openai_compat" || item.format === "custom_http" || item.format === "gemini_native" ? item.format : "openai_compat";
      const endpoint = typeof item.endpoint === "string" ? item.endpoint : "";
      const model = typeof item.model === "string" ? item.model : "";
      const auth = isObject(item.auth) ? item.auth : {};
      const authType = auth.type === "none" || auth.type === "headerTemplate" || auth.type === "apiKey" ? auth.type : "apiKey";
      const normalizedAuth = {
        type: authType,
        apiKey: typeof auth.apiKey === "string" ? auth.apiKey : "",
        headerName: typeof auth.headerName === "string" && auth.headerName.trim() ? auth.headerName.trim() : "Authorization",
        headerTemplateJson: isObject(auth.headerTemplateJson) ? deepClone(auth.headerTemplateJson) : {}
      };
      const jsonResponseMode = item.jsonResponseMode === "object" ? "object" : "schema";
      const timeoutMs = typeof item.timeoutMs === "number" && item.timeoutMs > 0 ? item.timeoutMs : 30000;
      const updatedAt = typeof item.updatedAt === "number" ? item.updatedAt : now;

      out.push({
        id: id,
        name: name,
        format: format,
        endpoint: endpoint,
        model: model,
        auth: normalizedAuth,
        jsonResponseMode: jsonResponseMode,
        timeoutMs: timeoutMs,
        updatedAt: updatedAt
      });
    }

    return out.length > 0 ? out : fallback;
  }

  function pickActiveId(items, activeId) {
    if (!Array.isArray(items) || items.length === 0) {
      return null;
    }
    const ids = new Set(
      items
        .map(function (item) {
          return item && item.id;
        })
        .filter(Boolean)
    );
    if (typeof activeId === "string" && ids.has(activeId)) {
      return activeId;
    }
    return items[0].id;
  }

  function toProviderHashShape(provider) {
    const auth = isObject(provider && provider.auth) ? provider.auth : {};
    const headerTemplate = isObject(auth.headerTemplateJson) ? auth.headerTemplateJson : {};
    const headerTemplateKeys = Object.keys(headerTemplate).sort();

    return {
      endpoint: provider && provider.endpoint ? provider.endpoint : "",
      model: provider && provider.model ? provider.model : "",
      format: provider && provider.format ? provider.format : "openai_compat",
      jsonResponseMode: provider && provider.jsonResponseMode ? provider.jsonResponseMode : "schema",
      auth: {
        type: auth.type || "apiKey",
        headerName: auth.headerName || "Authorization",
        headerTemplateKeys: headerTemplateKeys,
        hasApiKey: Boolean(auth.apiKey)
      }
    };
  }

  function sanitizeAiResult(result) {
    const path = normalizePath(result && result.path ? result.path : "");
    return {
      path: path,
      score: typeof result.score === "number" ? Math.max(0, Math.min(100, result.score)) : 0,
      tags:
        Array.isArray(result.tags) && result.tags.length > 0
          ? result.tags.filter(function (tag) {
              return ALLOWED_TAGS.includes(tag);
            })
          : ["unknown"],
      risk_level: ["low", "medium", "high"].includes(result.risk_level) ? result.risk_level : "low",
      confidence: typeof result.confidence === "number" ? Math.max(0, Math.min(1, result.confidence)) : 0,
      rationale: typeof result.rationale === "string" ? result.rationale : ""
    };
  }

  return {
    SCHEMA_VERSION: SCHEMA_VERSION,
    STORAGE_KEYS: STORAGE_KEYS,
    DEFAULT_IGNORE_PATTERNS: DEFAULT_IGNORE_PATTERNS,
    DEFAULT_SYSTEM_MESSAGE: DEFAULT_SYSTEM_MESSAGE,
    DEFAULT_PROMPT_TEMPLATE: DEFAULT_PROMPT_TEMPLATE,
    RESPONSE_SCHEMA: RESPONSE_SCHEMA,
    ALLOWED_TAGS: ALLOWED_TAGS,
    defaultPromptProfile: defaultPromptProfile,
    defaultProviderProfile: defaultProviderProfile,
    getDefaultSettings: getDefaultSettings,
    deepClone: deepClone,
    generateId: generateId,
    isObject: isObject,
    stableStringify: stableStringify,
    sha256Hex: sha256Hex,
    normalizePath: normalizePath,
    globToRegExp: globToRegExp,
    matchesGlob: matchesGlob,
    isIgnoredPath: isIgnoredPath,
    renderTemplate: renderTemplate,
    extractJsonObjectFromText: extractJsonObjectFromText,
    validateAiResponse: validateAiResponse,
    normalizeAiResults: normalizeAiResults,
    buildAiOrder: buildAiOrder,
    pruneEmptyPatterns: pruneEmptyPatterns,
    normalizePromptProfiles: normalizePromptProfiles,
    normalizeProviderProfiles: normalizeProviderProfiles,
    pickActiveId: pickActiveId,
    toProviderHashShape: toProviderHashShape,
    sanitizeAiResult: sanitizeAiResult
  };
});
