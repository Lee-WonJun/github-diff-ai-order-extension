# AGENTS.md — Reorder AI (GitHub PR /changes)

This document defines the implementation requirements, architecture constraints, caching rules, default prompts, and the **required JSON response schema** used by the extension.

## 1) Hard requirements (must pass)

1. The extension must **only run for PRs entered via `/changes`**.
2. Must support toggling between:
   - **Original Order**
   - **AI Order**
3. Must **cache** AI results so the same conditions only trigger **one AI request**.
4. Must support **ignore patterns**:
   - ignored files are never sent to AI (token waste prevention)
   - ignored files are always ranked last
5. Must support multiple **prompt profiles**:
   - create/edit/delete named prompts
   - select active profile via dropdown in the page UI
6. Must support user-configurable **AI providers**:
   - endpoint + model + auth configuration
   - works with Groq / Gemini Flash / others via user-provided endpoints
   - the extension requires the provider to return a **JSON response** matching the schema

Additional policy:
- Provider secrets (API keys) are stored **locally** in the user’s browser (`chrome.storage.local`). Do not use `chrome.storage.sync` for secrets.

## 2) URL gating: only when entered via `/changes`

### Problem
GitHub often redirects or SPA-navigates `/changes` to `/files`, where the diffs actually render. If we only match `/changes`, the code won’t run on `/files`. If we match `/files` unconditionally, we’d run even when users never opted in.

### Required solution
- Inject content scripts on both:
  - `/pull/*/changes*`
  - `/pull/*/files*`
- But **only activate features on `/files`** if a gate flag indicates the tab started at `/changes`.

### Gate flag storage (tab-scoped)
Use `sessionStorage` (tab-only) to store an opt-in flag.

On `/changes`:
- `sessionStorage.reorderai_enabled = "1"`
- `sessionStorage.reorderai_prKey = "{owner}/{repo}#pr{number}"`
- `sessionStorage.reorderai_enabledAt = "{epochMs}"`

On `/files`:
- if `reorderai_enabled !== "1"` → return immediately
- recompute current `prKey`; if mismatch → return immediately

SPA navigation support:
- Listen for `turbo:load` / `turbo:visit` if available
- Also maintain a lightweight URL change watcher (MutationObserver + pathname check) to re-evaluate gating.

Avoid duplicate injection:
- `window.__reorderAiInstalled = true` guard

## 3) State model: original vs AI order

Maintain runtime state in the content script:

- `originalOrder: string[]` (paths)
- `aiOrder: string[] | null`
- `lastApplied: "original" | "ai" | null`
- `lastCacheKey: string | null`
- `aiResultsByPath: Record<string, AiResult> | null`
- `ignoredPaths: string[]`

Rules:
- Capture `originalOrder` once, at the first moment a meaningful file-container map is available.
- Toggling **must never** re-call AI if `aiOrder` is already available (from cache or previous call).
- If `aiOrder` is missing:
  - compute cache key
  - if cached → load and apply
  - else → call provider once, validate JSON, cache, apply

## 4) DOM scanning (GitHub diff virtualization-safe)

Do not rely on a single selector. Implement multi-strategy mapping:

### Required outputs
- `pathToContainer: Map<string, HTMLElement>` (diff block containers currently in DOM)
- `pathToTreeLink: Map<string, HTMLAnchorElement>` (file tree links, if present)

### Strategies
1. File tree links:
   - `a[href^="#diff-"]` → extract path from link text
2. Diff targets:
   - `[id^="diff-"]` (if present)
3. From a target element, walk up parents to find a “file container”:
   - contains diff-like content (table/code/diff markers)
   - non-trivial height (e.g. > 200px) as a heuristic
   - contains “view file” / header-like controls if detectable

### “No file selected” state
In GitHub’s tree mode, there may be no diff blocks until a file is selected.
If `autoSelectFirstFile === true`:
- click the first `a[href^="#diff-"]`
- delay (e.g. 400–800ms)
- rescan

### Reordering limitation
DOM reordering can only affect currently-rendered containers. This is expected. A panel-based navigator can complement it, but the core requirement is reorder toggle.

## 5) Reorder implementation

Reorder is performed by physically moving DOM nodes:

- Determine a shared parent container for the file blocks.
- For a desired path order, append the mapped container elements in that sequence:
  - `parent.appendChild(container)`

Functions:
- `applyOrder(paths: string[], map: Map<string, HTMLElement>)`
- `applyOriginal()`
- `applyAi()`

Ignore handling:
- Always compute final order as:
  - `aiTargetsSorted` + `ignoredInOriginalOrder`

## 6) Observer for dynamic updates

GitHub may load additional diffs or change DOM structure.

Use a `MutationObserver` with debounce (200–400ms):
- Rebuild mapping
- Reapply `lastApplied` order (original or ai)

Ensure:
- observer is installed only once per page
- disconnect on navigation / unload if needed

## 7) Ignore patterns

### Minimum support
- Glob patterns (recommended) via a small matcher:
  - `**` (multi-segment), `*` (single-segment), `?`

Ignore policy:
- Ignored files:
  - excluded from provider request payload
  - always placed last
  - internal order uses `originalOrder` (stable)

Default ignore patterns (recommended):
- `**/*.lock`
- `package-lock.json`
- `pnpm-lock.yaml`
- `yarn.lock`
- `**/dist/**`
- `**/build/**`
- `**/vendor/**`
- `**/.next/**`
- `**/coverage/**`

## 8) Caching: “same conditions → one AI call”

### Storage location
- Cache and secrets in `chrome.storage.local`

### Cache key composition (required)
Include:
- PR identity:
  - `owner`, `repo`, `prNumber`
  - `headSha` if obtainable; otherwise fallback fingerprint
- Prompt profile:
  - profile id
  - **rendered prompt hash** (after variable substitution)
- Provider profile:
  - provider id
  - provider config hash (endpoint, model, format, json mode, header template shape)
- Ignore patterns hash
- Schema version (so schema changes invalidate cache)

Recommended cache key string:
- `github:{owner}/{repo}#pr{n}@{headShaOrFp}|prompt:{promptId}:{promptHash}|provider:{provId}:{provHash}|ignore:{ignoreHash}|schema:v{schemaVersion}`
Hash the string (sha256) for final key.

### PR version / head SHA
Try to detect head SHA via meta tags or DOM data attributes. If unavailable:
- fallback fingerprint:
  - PR URL + current file path list hash + timestamp-bounded TTL

TTL policy (recommended):
- with headSha: 7 days
- without headSha: 1 day

### Cache entry shape (recommended)
```ts
type CacheEntry = {
  key: string;
  createdAt: number;
  updatedAt: number;
  schemaVersion: number;
  pr: { owner: string; repo: string; number: number; headSha?: string; fingerprint?: string };
  prompt: { profileId: string; promptHash: string };
  provider: { providerId: string; providerHash: string };
  ignoredPaths: string[];
  resultsByPath: Record<string, AiResult>;
  aiOrder: string[];
};

type AiResult = {
  path: string;
  score: number; // 0..100
  tags: string[];
  risk_level: "low" | "medium" | "high";
  confidence: number; // 0..1
  rationale: string; // 1-3 sentences
};
````

Do not re-request AI when:

* toggling Original ↔ AI
* reapplying AI order
* rescanning DOM after dynamic load (reuse cached results/order)

## 9) Prompt profiles

### Data model

```ts
type PromptProfile = {
  id: string;
  name: string;      // e.g. "nodejs", "csharp"
  template: string;  // prompt template
  updatedAt: number;
};
```

### Variables available in templates

* `{{repo}}` → `owner/repo`
* `{{prNumber}}`
* `{{title}}` (optional)
* `{{body}}` (optional)
* `{{files}}` → AI target file list payload (stringified JSON or concise text)

Template rendering must produce:

* renderedPrompt string
* `promptHash = sha256(renderedPrompt)`

The hash must be part of the cache key.

## 10) Provider profiles (user-configurable AI endpoints)

### Data model (recommended)

```ts
type ProviderProfile = {
  id: string;
  name: string;
  format: "openai_compat" | "custom_http" | "gemini_native"; // gemini_native optional
  endpoint: string; // full URL
  model: string;
  auth: {
    type: "apiKey" | "none" | "headerTemplate";
    apiKey?: string;
    headerName?: string;        // e.g. "Authorization"
    headerTemplateJson?: object; // merged into request headers
  };
  jsonResponseMode: "schema" | "object"; // response must be JSON; schema preferred
  timeoutMs: number;
  updatedAt: number;
};
```

### Key storage

* Store `apiKey` only in `chrome.storage.local`.

### Response must be JSON

“JSON mode” in this project means:

* The provider response body must contain a JSON object matching the schema below.
* The request payload can be any JSON the provider expects; the critical part is **JSON output**.

## 11) Default prompt (must ship as initial profile)

Create a default prompt profile named `general`:

### System message (fixed)

You are a senior code reviewer. Your job is to prioritize which files to review first in this pull request. Output must be valid JSON only. Do not include any extra text.

### User message template (default)

```
You will receive a pull request context and a list of changed files with optional truncated patches.
Score each file by REVIEW PRIORITY from 0 to 100 (higher means review earlier).

Rubric examples:
- 90-100: auth/security/permissions/secrets, data migration, API contract changes, CI/deploy, payment
- 60-89 : core logic changes, high-impact bug fixes, performance-sensitive paths
- 30-59 : regular feature work, refactors with behavior-change risk
- 0-29  : docs/tests/formatting-only changes

Rules:
- Return JSON only and conform to the provided schema.
- Only score paths provided in FILES.
- Provide rationale in 1–3 sentences.
- If patch is missing/empty, infer only from path and metadata and lower confidence.

PR:
repo={{repo}}
prNumber={{prNumber}}
title={{title}}
body={{body}}

FILES (AI targets only; ignored files were excluded already):
{{files}}
```

## 12) Required JSON response schema (must validate)

Schema name: `reorder_ai_scores`
Schema version: increment when changed (cache invalidation).

```json
{
  "name": "reorder_ai_scores",
  "schema": {
    "type": "object",
    "additionalProperties": false,
    "properties": {
      "results": {
        "type": "array",
        "items": {
          "type": "object",
          "additionalProperties": false,
          "properties": {
            "path": { "type": "string" },
            "score": { "type": "number", "minimum": 0, "maximum": 100 },
            "tags": {
              "type": "array",
              "items": {
                "type": "string",
                "enum": [
                  "security",
                  "auth",
                  "permissions",
                  "secrets",
                  "data-migration",
                  "api-contract",
                  "infra-ci",
                  "performance",
                  "core-logic",
                  "bugfix",
                  "refactor",
                  "tests",
                  "docs",
                  "deps",
                  "generated",
                  "unknown"
                ]
              }
            },
            "risk_level": { "type": "string", "enum": ["low", "medium", "high"] },
            "confidence": { "type": "number", "minimum": 0, "maximum": 1 },
            "rationale": { "type": "string" }
          },
          "required": ["path", "score", "tags", "risk_level", "confidence", "rationale"]
        }
      }
    },
    "required": ["results"]
  },
  "strict": true
}
```

Validation rules:

* Reject responses that are not parseable JSON.
* Reject responses that do not match the schema.
* If some items are missing, treat missing paths as score=0, confidence=0 (optional) but do not crash.

## 13) Building AI Order from results

Process:

1. Build a map `{path -> score}` from `results`.
2. For `aiTargets`:

   * sort descending by score
   * tie-breaker: original order index (stable)
3. Append ignored paths at the end in original order.

Persist:

* `resultsByPath`
* `aiOrder`

## 14) Provider adapter: minimum viable

Implement at least one adapter:

* `openai_compat`

### openai_compat (guidelines)

* POST `provider.endpoint`
* Use messages:

  * system: fixed system message
  * user: rendered prompt
* Enforce JSON output:

  * If provider supports schema-enforced responses, pass the schema accordingly.
  * Otherwise, rely on the prompt to force JSON-only output and validate strictly on receipt.

Headers:

* If `auth.type === "apiKey"`:

  * set `{ [headerName]: apiKey }` (e.g. `Authorization: Bearer <key>`)
* If `auth.type === "headerTemplate"`:

  * merge `headerTemplateJson`

Timeout:

* AbortController with `timeoutMs`

## 15) Options UI: required CRUD

Options must allow:

* Prompt Profiles:

  * create/edit/delete
  * select default
* Ignore patterns:

  * add/remove (and optionally reorder)
* Provider profiles:

  * create/edit/delete
  * select active provider
  * endpoint/model/auth/jsonResponseMode fields

Store:

* settings + profiles in `chrome.storage.local`

## 16) Mandatory test checklist

* Enter PR via `/changes` → UI appears
* Enter PR via `/files` directly → UI does not appear
* First AI Order click → one network call + cache stored
* Toggle Original ↔ AI repeatedly → no additional AI calls
* Change prompt profile → new cache key, AI called once
* Change provider settings → new cache key, AI called once
* Ignore patterns:

  * ignored files excluded from request payload
  * ignored files always last in final order
* Dynamic DOM loads → observer reapplies `lastApplied` without new AI calls

## 17) Prohibited behaviors

* Running on `/files` without `/changes` opt-in flag
* Sending ignored files to AI
* Re-calling AI on every toggle
* Relying on a single fragile selector for diff containers
* Storing secrets in sync storage
