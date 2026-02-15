# AGENTS.md — Reorder AI (GitHub PR /changes)

This document defines the architecture, constraints, and behavioral rules for the extension. It serves as the authoritative reference for AI-assisted development on this codebase.

---

## Architecture overview

```
extension/
  manifest.json        MV3 manifest (content scripts on all github.com pages)
  common.js            Shared constants, schema, utilities (UMD, used by all scripts)
  content.js           Content script: URL gating, DOM scanning, reorder logic, floating panel
  background.js        Service worker: AI provider invocation, response validation, options page opener
  options.html/js/css  Options page: CRUD for prompt profiles, provider profiles, ignore patterns
tests/
  common.test.js       Unit tests for common.js
  test_apply_order.js  Tests for DOM reorder logic
  test_dom_simulation.js  Tests for DOM scanning strategies
```

All scripts share `common.js` via UMD. Content script and background communicate through `chrome.runtime.sendMessage`. Settings and cache live in `chrome.storage.local`.

---

## 1. URL gating

The content script is injected on **all** `github.com` pages (`matches: ["https://github.com/*"]`) because GitHub uses SPA (Turbo) navigation. A narrow match pattern would miss SPA transitions into PR pages.

Guards:
- `window.__reorderAiInstalled = true` prevents duplicate execution.
- `parsePrContext(pathname)` extracts `{owner, repo, number, view}` from the URL. Returns `null` for non-PR pages.
- Features only activate when `view` is `"changes"` or `"files"`.

Route change detection:
- `turbo:load`, `turbo:visit`, `popstate` events.
- `MutationObserver` on `document.documentElement` watching `location.href` / `location.pathname` changes.
- `state.isApplyingOrder` flag suppresses false positives during DOM reorder.

---

## 2. Runtime state

```js
state = {
  activePr,            // {owner, repo, number, view}
  activePrKey,         // "owner/repo#prN"
  originalOrder,       // string[] — captured once per PR activation
  aiOrder,             // string[] | null
  lastApplied,         // "original" | "ai" | null
  lastCacheKey,        // string | null
  aiResultsByPath,     // Record<string, AiResult> | null
  ignoredPaths,        // string[]
  pathToContainer,     // Map<string, HTMLElement>
  pathToTreeLink,      // Map<string, HTMLAnchorElement>
  settings,            // loaded from chrome.storage.local
  // ... UI element refs, observer refs, flags
}
```

Rules:
- `originalOrder` is captured once at first meaningful DOM scan.
- Toggling Original/AI never re-calls AI if `aiOrder` exists.
- If `aiOrder` is missing: compute cache key → check cache → call provider if miss → validate → cache → apply.

---

## 3. DOM scanning

Multi-strategy mapping to handle GitHub's diff virtualization:

1. File tree links: `a[href^="#diff-"]` → extract path from link text.
2. Diff targets: `[id^="diff-"]` → walk up to find container.
3. Container heuristics: parent must contain diff content (table/code/diff markers) and have non-trivial height (>200px).

Outputs:
- `pathToContainer: Map<string, HTMLElement>`
- `pathToTreeLink: Map<string, HTMLAnchorElement>`

Auto-select: if no diff blocks are visible (tree mode), click the first tree link and rescan after 600ms delay.

---

## 4. Reorder implementation

DOM reorder is performed by physically moving nodes:

```js
function applyOrder(paths, pathToElement) {
  // find shared parent, appendChild in desired sequence
}
```

Final order composition:
- AI targets sorted by score descending (tie-break: original order index).
- Ignored paths appended at the end in original order.

`state.isApplyingOrder` flag is set during reorder to suppress the MutationObserver.

---

## 5. MutationObserver

A `MutationObserver` (debounced 300ms) watches the diff container for dynamic loads:
- Rebuilds `pathToContainer` / `pathToTreeLink`.
- Reapplies `lastApplied` order without new AI calls.
- Installed once per PR activation. Disconnected on teardown.

---

## 6. Floating panel UI

The panel is a fixed-position `<section>` injected into `document.body`.

Default state:
- Semi-transparent (`background: rgba(22,27,34,0.25)`), becomes opaque on hover.
- Shows only: header (logo + title + gear icon) and two buttons (Original, AI Order).
- "More options" toggle expands: prompt select, provider select, clear cache button, status message.

Draggable via mousedown on the header. Bounded to viewport.

---

## 7. Ignore patterns

Glob matching with `**` (multi-segment), `*` (single-segment), `?` support. Implemented in `common.js` via `globToRegExp`.

Ignored files:
- Excluded from the AI request payload.
- Always placed last in AI order (in original order among themselves).

Default patterns:
```
**/*.lock, package-lock.json, pnpm-lock.yaml, yarn.lock,
**/dist/**, **/build/**, **/vendor/**, **/.next/**, **/coverage/**
```

---

## 8. Caching

Storage: `chrome.storage.local` with key prefix `reorderai_cache_`.

Cache key composition (SHA-256 of concatenated string):
- PR identity: `owner/repo#prN@{headSha|fingerprint}`
- Prompt: `profileId:sha256(renderedPrompt)`
- Provider: `providerId:sha256(providerConfigShape)`
- Ignore patterns hash
- Schema version (`SCHEMA_VERSION = 2`)

TTL:
- With head SHA: 7 days.
- Without head SHA (fallback fingerprint from file list hash): 1 day.

Cache is **not** invalidated by:
- Toggling Original/AI.
- DOM rescan after dynamic load.

Cache **is** invalidated by:
- Changing prompt profile or template content.
- Changing provider settings.
- Changing ignore patterns.
- Schema version bump.

---

## 9. Prompt profiles

```ts
type PromptProfile = {
  id: string;
  name: string;
  template: string;
  updatedAt: number;
};
```

Template variables: `{{repo}}`, `{{prNumber}}`, `{{title}}`, `{{body}}`, `{{files}}`.

The default `general` profile uses a three-step prompt:

1. **Group** files by logical coupling (service+caller, type+consumer, module+test).
2. **Order groups** by risk tier:
   - 90-100: security, auth, permissions, secrets, payment
   - 75-89: core-logic, bugfix
   - 60-74: data-migration, api-contract
   - 45-59: performance, infra-ci
   - 25-44: refactor, deps
   - 0-24: tests, docs, generated
3. **Order within groups** for comprehension: contract/interface → implementation → callers → tests.

System message (fixed): instructs the model to act as a senior code reviewer optimizing for human cognition, JSON-only output.

---

## 10. Provider profiles

```ts
type ProviderProfile = {
  id: string;
  name: string;
  format: "openai_compat" | "custom_http" | "gemini_native";
  endpoint: string;
  model: string;
  auth: {
    type: "apiKey" | "none" | "headerTemplate";
    apiKey?: string;
    headerName?: string;
    headerTemplateJson?: object;
  };
  jsonResponseMode: "schema" | "object";
  timeoutMs: number;
  updatedAt: number;
};
```

- `schema` mode: sends `response_format: { type: "json_schema", json_schema: RESPONSE_SCHEMA }`.
- `object` mode: sends `response_format: { type: "json_object" }`.

API keys stored in `chrome.storage.local` only. Never in sync storage.

The `openai_compat` adapter (in `background.js`) handles:
- Auth header injection (Bearer token or custom header template).
- AbortController timeout.
- OpenAI-style response parsing (`choices[0].message.content`).
- Schema validation via `C.validateAiResponse`.

---

## 11. AI response schema

Schema version: `2`. Name: `reorder_ai_scores`.

```json
{
  "results": [
    {
      "path": "string",
      "score": 0-100,
      "tags": ["security", "auth", ...],
      "risk_level": "low" | "medium" | "high",
      "confidence": 0-1,
      "rationale": "string"
    }
  ]
}
```

Allowed tags (in priority order):
`security`, `auth`, `permissions`, `secrets`, `payment`, `core-logic`, `bugfix`, `data-migration`, `api-contract`, `performance`, `infra-ci`, `refactor`, `deps`, `tests`, `docs`, `generated`, `unknown`.

Validation:
- Reject non-parseable JSON.
- Reject schema mismatches (strict: all 6 fields required per result, no extra properties).
- Missing paths are filled with score=0, confidence=0 (no crash).

---

## 12. Background service worker

Handles two message types:
- `reorderai:open-options` → calls `chrome.runtime.openOptionsPage()`.
- `reorderai:invoke-provider` → invokes the AI provider, validates response, returns results.

The content script cannot call `chrome.runtime.openOptionsPage()` directly.

---

## 13. Options page

CRUD for:
- **Prompt profiles**: create, edit, delete, select active. New → fill fields → Save.
- **Provider profiles**: create, edit, delete, select active. All fields editable.
- **Ignore patterns**: add (text input + Enter/button), remove (per-item button).

All settings persisted to `chrome.storage.local` on every change.

---

## 14. Prohibited behaviors

- Running features on non-PR pages.
- Sending ignored files to AI.
- Re-calling AI on toggle (must use cache).
- Relying on a single fragile selector for diff containers.
- Storing secrets in `chrome.storage.sync`.
- Duplicate content script execution (must check `__reorderAiInstalled`).

---

## 15. Test checklist

- Enter PR via `/changes` → panel appears.
- Enter PR via `/files` directly → panel appears (content script is on all github.com pages, gating is by URL pattern).
- SPA navigate from another GitHub page to PR → panel appears.
- First AI Order click → one network call + cache stored.
- Toggle Original/AI repeatedly → no additional AI calls.
- Change prompt profile → new cache key, AI called once.
- Change provider settings → new cache key, AI called once.
- Ignored files excluded from request payload and always last in final order.
- Dynamic DOM loads → observer reapplies `lastApplied` without new AI calls.
- Options gear icon → options page opens (via background message).
