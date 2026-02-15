# Reorder AI (GitHub PR /changes)

A Chrome extension (MV3) that reorders files on GitHub Pull Request diffs by AI-determined review priority, and lets you toggle back to the original order.

This extension is **only active for PRs you entered via `/changes`** (e.g. `https://github.com/<owner>/<repo>/pull/<num>/changes`).

## What it does

- Adds a small control UI on PR diff pages
- Generates an **AI Order** (review priority) for changed files
- Lets you toggle **Original ↔ AI Order** instantly
- **Caches** AI results locally so you don’t pay/latency-repeat when toggling
- Supports **ignore patterns**: ignored files are never sent to AI and are always ranked last
- Supports multiple **prompt profiles** (e.g. `nodejs`, `csharp`) selectable via dropdown
- Supports configurable **AI providers** (endpoint + model + auth), e.g. Groq, Gemini (via compatible endpoint/proxy), or any OpenAI-compatible API

## Install (development / unpacked)

1. Download or clone this repository.
2. Open Chrome → `chrome://extensions`
3. Enable **Developer mode**
4. Click **Load unpacked** and select the `extension/` folder.

## How to use

1. Open a PR using **`/changes`**:
   - `https://github.com/<owner>/<repo>/pull/<num>/changes`
2. After GitHub shows the diff (often on `/files`), the extension UI appears.
3. Choose a prompt profile (optional), then click:
   - **AI Order** to reorder by AI review priority
   - **Original** to revert

### Caching behavior

- With the same PR version + same prompt profile + same provider settings + same ignore rules:
  - AI is called **once**
  - toggling or reapplying AI Order uses the **local cache**
- Changing prompt/provider/ignore rules will produce a new cache key and may trigger a new AI call.

## Options

Open the extension’s **Options** page to configure:

### Prompt Profiles
- Create/edit/delete named prompts (e.g. `nodejs`, `csharp`, `kotlin`)
- Select the active profile from the in-page dropdown

### Ignore Patterns
- Add glob patterns like:
  - `**/*.lock`, `**/dist/**`, `**/build/**`
- Ignored files:
  - are **not** included in AI requests
  - are always placed **at the bottom**

### AI Providers
- Configure one or more providers:
  - **Endpoint URL**
  - **Model**
  - **API Key / Headers**
  - **JSON response mode** (response must be valid JSON for the extension to work)

**Storage note:** Provider secrets (API keys) are stored **locally in your browser** (`chrome.storage.local`), not synced.

## Privacy & safety

- The extension may send file paths and (optionally truncated) diff content to your configured AI endpoint.
- Use ignore patterns and/or provider choices appropriate to your repository sensitivity.

## Troubleshooting

- UI does not appear:
  - You likely opened `/files` directly. Open the PR via `/changes`.
- Only some files reorder:
  - GitHub may virtualize diffs; only currently-rendered blocks can be physically reordered.
- AI keeps being called:
  - Check if prompt/provider/ignore settings changed (cache key changes).
