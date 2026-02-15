# Reorder AI (GitHub PR /changes)

A Chrome extension (MV3) that reorders files on GitHub Pull Request diff pages by AI-determined review priority. Toggle between the original file order and an AI-optimized order designed for human cognitive flow.



https://github.com/user-attachments/assets/58b5adbe-d890-4a29-8337-3fae8bf096eb




> **Disclaimer**: This is a just-for-fun project. In a world where AI already reviews code, I wondered if AI could at least help human reviewers by sorting files in a better order. Most of the code was written by AI; I just directed and gave orders. I have no professional experience with JS frontend or Chrome extension development. There are also several critical issues (see below). For all these reasons, I have no plans to publish this on the Chrome Web Store, nor do I intend to develop this project any further.

## How it works

1. You open a PR via `/changes` (e.g. `https://github.com/owner/repo/pull/123/changes`).
2. GitHub redirects to `/files` where diffs render. The extension detects this SPA transition and activates.
3. A floating panel appears with **Original** and **AI Order** buttons.
4. Clicking **AI Order** sends file paths and truncated patches to your configured AI provider.
5. The AI scores each file 0-100 by review priority, groups related files, and returns structured JSON.
6. The extension physically reorders the DOM diff blocks by score (descending). Ignored files are always placed last.

The AI prompt uses a three-step approach: group files by logical coupling first, order groups by risk, then order files within each group for comprehension (interface -> implementation -> callers -> tests).

## Known Issues

- **Cannot write reviews after reordering**: This is the most critical issue. Existing review comments display correctly after reordering, but you cannot create new reviews. GitHub's diff UI is built with React, so physically moving DOM nodes likely causes a mismatch between React's internal state (virtual DOM, event handler bindings) and the actual DOM, breaking interactions. Switching back to Original order restores review functionality.
- **Fragile GitHub DOM manipulation**: GitHub uses a React-based SPA with diff virtualization, making it very tricky to locate and manipulate diff containers. The extension uses multiple heuristics and fallback strategies, but any GitHub UI update could break things.
- **Limited AI provider testing**: Only tested with Groq (llama-3.3-70b-versatile). Other OpenAI-compatible providers may work but are unverified.

## Behind the scenes

The hardest part was manipulating GitHub's DOM. Even after telling the AI to connect to the browser and verify directly, it just couldn't get it right. I ended up spending hours inspecting the DOM structure in DevTools myself and going back and forth with the AI — "try this selector, use that approach." Everything else was mostly written by the AI.

## Install

1. Clone this repository.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select the `extension/` folder.

## Usage

Open any PR via `/changes`. The panel appears automatically once diffs load.

- **AI Order** — reorder files by AI review priority.
- **Original** — revert to GitHub's default order. You must switch back to Original before writing reviews.
- **More options** — expand to access prompt/provider selection and cache controls.

The panel is draggable, semi-transparent by default, and becomes opaque on hover.

### Caching

AI is called once per unique combination of: PR version (head SHA or fingerprint), prompt profile, provider config, and ignore patterns. Toggling between Original and AI Order after the first call uses the local cache. Changing any of those inputs produces a new cache key and triggers a fresh AI call.

- With head SHA detected: cache TTL is 7 days.
- Without head SHA (fallback fingerprint): cache TTL is 1 day.

## Configuration

Open the extension's **Options** page (click the gear icon in the panel).

### Prompt profiles

Create named prompt profiles for different review contexts (e.g. `nodejs`, `csharp`). Each profile has a template with variables: `{{repo}}`, `{{prNumber}}`, `{{title}}`, `{{body}}`, `{{files}}`.

The default `general` profile ships with a cognitive-flow-optimized prompt that instructs the AI to:
1. Group logically coupled files.
2. Order groups by risk tier (security > core-logic > data-migration > performance > refactor > tests).
3. Order within groups for comprehension (contract first, tests last).

### Ignore patterns

Glob patterns for files that should never be sent to AI and always ranked last. Defaults include lock files, `dist/`, `build/`, `vendor/`, `.next/`, and `coverage/`.

### Provider profiles

Configure AI endpoints compatible with the OpenAI chat completions API format. Currently tested with Groq only.

| Field | Description |
|-------|-------------|
| Endpoint | Full URL (e.g. `https://api.groq.com/openai/v1/chat/completions`) |
| Model | Model identifier (e.g. `llama-3.3-70b-versatile`) |
| Auth Type | `apiKey` (sent as Bearer token), `headerTemplate` (custom headers), or `none` |
| JSON Response Mode | `schema` (sends full JSON schema to provider) or `object` (sends `json_object` type only) |
| Timeout | Request timeout in milliseconds (default: 30000) |

API keys are stored in `chrome.storage.local` only. Never synced.

## Troubleshooting

- **Panel does not appear**: Make sure you navigated to the PR via `/changes`, not `/files` directly. Hard-refresh the GitHub page after installing/updating the extension.
- **Only some files reorder**: GitHub virtualizes diffs. Only currently-rendered blocks can be reordered.
- **Can't write reviews after reordering**: This is a known issue. Switch back to Original order first, then write your review.
- **AI keeps being called**: Check if prompt, provider, or ignore settings changed — each change produces a new cache key.
- **Options page won't open**: Click the gear icon in the panel. It sends a message to the background service worker to open the options page.
