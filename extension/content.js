/* global chrome, ReorderAICommon */
(function () {
  "use strict";

  if (window.__reorderAiInstalled) {
    return;
  }
  window.__reorderAiInstalled = true;

  const C = window.ReorderAICommon;

  const CACHE_PREFIX = "reorderai_cache_";

  const DOM_OBSERVER_DEBOUNCE_MS = 300;
  const AUTO_SELECT_FIRST_FILE_DELAY_MS = 600;
  const PATCH_CHAR_LIMIT = 1800;

  const state = {
    activePr: null,
    activePrKey: null,
    originalOrder: [],
    aiOrder: null,
    lastApplied: null,
    lastCacheKey: null,
    aiResultsByPath: null,
    ignoredPaths: [],
    pathToContainer: new Map(),
    pathToTreeLink: new Map(),
    settings: null,
    debugMode: false,
    panel: null,
    statusEl: null,
    promptSelectEl: null,
    providerSelectEl: null,
    aiButtonEl: null,
    originalButtonEl: null,
    observer: null,
    observerDebounce: null,
    aiInFlight: null,
    isApplyingOrder: false,
    routeWatchObserver: null,
    routeHref: location.href,
    routePathname: location.pathname
  };

  installRouteWatchers();
  evaluateRoute().catch((error) => {
    setStatus(`Route setup failed: ${error.message || String(error)}`, true);
  });

  function dbg() {
    if (state.debugMode) console.log.apply(console, arguments);
  }
  function dbgWarn() {
    if (state.debugMode) console.warn.apply(console, arguments);
  }

  function installRouteWatchers() {
    document.addEventListener("turbo:load", () => {
      evaluateRoute().catch((error) => setStatus(error.message || String(error), true));
    });

    document.addEventListener("turbo:visit", () => {
      setTimeout(() => {
        evaluateRoute().catch((error) => setStatus(error.message || String(error), true));
      }, 0);
    });

    window.addEventListener("popstate", () => {
      evaluateRoute().catch((error) => setStatus(error.message || String(error), true));
    });

    state.routeWatchObserver = new MutationObserver(() => {
      if (state.isApplyingOrder) {
        return;
      }
      if (location.href === state.routeHref && location.pathname === state.routePathname) {
        return;
      }
      state.routeHref = location.href;
      state.routePathname = location.pathname;
      evaluateRoute().catch((error) => setStatus(error.message || String(error), true));
    });

    state.routeWatchObserver.observe(document.documentElement, {
      childList: true,
      subtree: true
    });
  }

  function parsePrContext(pathname) {
    const match = String(pathname || "").match(/^\/([^/]+)\/([^/]+)\/pull\/(\d+)\/(changes|files)(?:\/.*)?$/);
    if (!match) {
      return null;
    }

    return {
      owner: match[1],
      repo: match[2],
      number: Number(match[3]),
      view: match[4]
    };
  }

  function buildPrKey(context) {
    return `${context.owner}/${context.repo}#pr${context.number}`;
  }

  async function evaluateRoute() {
    const context = parsePrContext(location.pathname);
    if (!context) {
      teardownFeatureRuntime();
      return;
    }

    if (context.view === "files" || context.view === "changes") {
      await activateForPr(context);
      return;
    }

    // specific handling for commits or other views can be added here
    teardownFeatureRuntime();
  }

  async function activateForPr(prContext) {
    const prKey = buildPrKey(prContext);
    if (state.activePrKey !== prKey) {
      resetRuntimeState();
      state.activePr = prContext;
      state.activePrKey = prKey;
    }

    await loadSettings();
    ensurePanel();
    renderPanelSettings();

    await refreshMappings({ autoSelectFirstFile: true });
    installDiffObserver();

    if (!state.lastApplied) {
      state.lastApplied = "original";
    }
  }

  function resetRuntimeState() {
    if (state.observer) {
      state.observer.disconnect();
      state.observer = null;
    }
    if (state.observerDebounce) {
      clearTimeout(state.observerDebounce);
      state.observerDebounce = null;
    }

    state.originalOrder = [];
    state.aiOrder = null;
    state.lastApplied = null;
    state.lastCacheKey = null;
    state.aiResultsByPath = null;
    state.ignoredPaths = [];
    state.pathToContainer = new Map();
    state.pathToTreeLink = new Map();
    state.aiInFlight = null;
  }

  function teardownFeatureRuntime() {
    resetRuntimeState();
    state.activePr = null;
    state.activePrKey = null;
    if (state.panel && state.panel.parentElement) {
      state.panel.parentElement.removeChild(state.panel);
    }
    state.panel = null;
    state.statusEl = null;
    state.promptSelectEl = null;
    state.providerSelectEl = null;
    state.aiButtonEl = null;
    state.originalButtonEl = null;
  }

  function ensurePanelStyle() {
    if (document.getElementById("reorder-ai-panel-style")) {
      return;
    }

    const style = document.createElement("style");
    style.id = "reorder-ai-panel-style";
    style.textContent = `
      #reorder-ai-panel {
        position: fixed;
        top: 72px;
        right: 16px;
        z-index: 9999;
        width: min(300px, calc(100vw - 24px));
        background: rgba(22, 27, 34, 0.25);
        backdrop-filter: blur(12px);
        -webkit-backdrop-filter: blur(12px);
        border: 1px solid rgba(240, 246, 252, 0.06);
        border-radius: 12px;
        box-shadow: 0 4px 16px rgba(0, 0, 0, 0.15);
        font-size: 12px;
        color: rgba(230, 237, 243, 0.6);
        padding: 12px;
        transition: background 0.25s, color 0.25s, box-shadow 0.25s, border-color 0.25s;
      }
      #reorder-ai-panel:hover {
        background: rgba(22, 27, 34, 0.82);
        border-color: rgba(240, 246, 252, 0.1);
        box-shadow: 0 8px 32px rgba(0, 0, 0, 0.4);
        color: #e6edf3;
      }
      #reorder-ai-panel * {
        box-sizing: border-box;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Noto Sans", Helvetica, Arial, sans-serif;
      }
      #reorder-ai-panel .reorder-ai-header {
        display: flex;
        align-items: center;
        gap: 8px;
        margin-bottom: 10px;
        padding-bottom: 8px;
        border-bottom: 1px solid rgba(240, 246, 252, 0.06);
      }
      #reorder-ai-panel .reorder-ai-logo {
        width: 16px; height: 16px;
        border-radius: 3px;
        background: rgba(139, 92, 246, 0.5);
        display: flex; align-items: center; justify-content: center;
        font-size: 10px; font-weight: 700; color: #fff; line-height: 1;
        flex-shrink: 0;
        transition: background 0.25s;
      }
      #reorder-ai-panel:hover .reorder-ai-logo {
        background: #8b5cf6;
      }
      #reorder-ai-panel .reorder-ai-title {
        font-weight: 600;
        font-size: 13px;
        flex: 1;
        color: inherit;
      }
      #reorder-ai-panel .reorder-ai-row {
        display: flex;
        gap: 6px;
        align-items: center;
        margin-bottom: 8px;
      }
      #reorder-ai-panel .reorder-ai-row:last-child {
        margin-bottom: 0;
      }
      #reorder-ai-panel label {
        display: block;
        margin-bottom: 8px;
      }
      #reorder-ai-panel label span {
        display: block;
        margin-bottom: 4px;
        color: #8b949e;
        font-size: 11px;
      }
      #reorder-ai-panel select {
        width: 100%;
        border-radius: 6px;
        border: 1px solid rgba(240, 246, 252, 0.1);
        padding: 5px 8px;
        background: rgba(110, 118, 129, 0.15);
        color: #e6edf3;
        font-size: 12px;
        outline: none;
        appearance: auto;
      }
      #reorder-ai-panel select:focus {
        border-color: #58a6ff;
        box-shadow: 0 0 0 2px rgba(88, 166, 255, 0.3);
      }
      #reorder-ai-panel .reorder-ai-actions {
        display: flex;
        gap: 6px;
        margin-top: 2px;
      }
      #reorder-ai-panel .reorder-ai-btn {
        flex: 1;
        border-radius: 6px;
        border: 1px solid rgba(240, 246, 252, 0.06);
        padding: 6px 10px;
        background: rgba(110, 118, 129, 0.08);
        color: inherit;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        transition: background 0.15s, border-color 0.15s, color 0.25s, opacity 0.25s;
      }
      #reorder-ai-panel:hover .reorder-ai-btn {
        border-color: rgba(240, 246, 252, 0.1);
        background: rgba(110, 118, 129, 0.15);
      }
      #reorder-ai-panel .reorder-ai-btn:hover {
        background: rgba(110, 118, 129, 0.3);
        border-color: rgba(240, 246, 252, 0.2);
      }
      #reorder-ai-panel .reorder-ai-btn-primary {
        background: rgba(88, 166, 255, 0.1);
        border-color: rgba(88, 166, 255, 0.2);
        color: rgba(88, 166, 255, 0.6);
      }
      #reorder-ai-panel:hover .reorder-ai-btn-primary {
        background: rgba(88, 166, 255, 0.2);
        border-color: rgba(88, 166, 255, 0.4);
        color: #58a6ff;
      }
      #reorder-ai-panel .reorder-ai-btn-primary:hover {
        background: rgba(88, 166, 255, 0.3);
      }
      #reorder-ai-panel .reorder-ai-btn-danger {
        flex: 0 0 32px;
        background: rgba(248, 81, 73, 0.05);
        border-color: rgba(248, 81, 73, 0.15);
        color: rgba(248, 81, 73, 0.5);
        font-size: 13px;
      }
      #reorder-ai-panel:hover .reorder-ai-btn-danger {
        background: rgba(248, 81, 73, 0.1);
        border-color: rgba(248, 81, 73, 0.3);
        color: #f85149;
      }
      #reorder-ai-panel .reorder-ai-btn-danger:hover {
        background: rgba(248, 81, 73, 0.25);
      }
      #reorder-ai-panel .reorder-ai-link {
        border: none;
        background: transparent;
        padding: 0;
        width: auto;
        color: inherit;
        cursor: pointer;
        font-size: 11px;
        transition: color 0.15s;
      }
      #reorder-ai-panel .reorder-ai-link:hover {
        color: #58a6ff;
      }
      #reorder-ai-panel .reorder-ai-status {
        min-height: 16px;
        color: #8b949e;
        font-size: 11px;
        margin-top: 8px;
        padding-top: 8px;
        border-top: 1px solid rgba(240, 246, 252, 0.06);
      }
      #reorder-ai-panel .reorder-ai-details-toggle {
        width: 100%;
        border: none;
        background: transparent;
        color: #8b949e;
        font-size: 11px;
        cursor: pointer;
        padding: 4px 0 0;
        text-align: left;
        transition: color 0.15s;
      }
      #reorder-ai-panel .reorder-ai-details-toggle:hover {
        color: #58a6ff;
      }
      #reorder-ai-panel .reorder-ai-collapsible {
        display: none;
        margin-top: 8px;
      }
      #reorder-ai-panel .reorder-ai-collapsible.open {
        display: block;
      }
      @media (max-width: 920px) {
        #reorder-ai-panel {
          top: auto;
          bottom: 16px;
        }
      }
    `;
    document.documentElement.appendChild(style);
  }

  function ensurePanel() {
    if (state.panel && state.panel.parentElement) {
      return;
    }

    ensurePanelStyle();

    const panel = document.createElement("section");
    panel.id = "reorder-ai-panel";
    panel.innerHTML = `
      <div class="reorder-ai-header">
        <div class="reorder-ai-logo">R</div>
        <div class="reorder-ai-title">Reorder AI</div>
        <button id="reorder-ai-open-options" type="button" class="reorder-ai-link">⚙</button>
      </div>
      <div class="reorder-ai-actions">
        <button id="reorder-ai-original" type="button" class="reorder-ai-btn">Original</button>
        <button id="reorder-ai-ai" type="button" class="reorder-ai-btn reorder-ai-btn-primary">AI Order</button>
      </div>
      <button id="reorder-ai-details-toggle" type="button" class="reorder-ai-details-toggle">▸ More options</button>
      <div id="reorder-ai-collapsible" class="reorder-ai-collapsible">
        <label>
          <span>Prompt</span>
          <select id="reorder-ai-prompt-select"></select>
        </label>
        <label>
          <span>Provider</span>
          <select id="reorder-ai-provider-select"></select>
        </label>
        <div class="reorder-ai-actions" style="margin-top:8px">
          <button id="reorder-ai-clear-cache" type="button" class="reorder-ai-btn reorder-ai-btn-danger" title="Clear cached AI results for this PR" style="flex:1">↻ Clear cache</button>
        </div>
        <div id="reorder-ai-status" class="reorder-ai-status"></div>
      </div>
    `;

    document.body.appendChild(panel);

    state.panel = panel;
    state.statusEl = panel.querySelector("#reorder-ai-status");
    state.promptSelectEl = panel.querySelector("#reorder-ai-prompt-select");
    state.providerSelectEl = panel.querySelector("#reorder-ai-provider-select");
    state.aiButtonEl = panel.querySelector("#reorder-ai-ai");
    state.originalButtonEl = panel.querySelector("#reorder-ai-original");

    const optionsButton = panel.querySelector("#reorder-ai-open-options");
    optionsButton.addEventListener("click", () => {
      chrome.runtime.sendMessage({ type: "reorderai:open-options" });
    });

    const detailsToggle = panel.querySelector("#reorder-ai-details-toggle");
    const collapsible = panel.querySelector("#reorder-ai-collapsible");
    detailsToggle.addEventListener("click", () => {
      const isOpen = collapsible.classList.toggle("open");
      detailsToggle.textContent = isOpen ? "▾ Less options" : "▸ More options";
    });

    state.promptSelectEl.addEventListener("change", async () => {
      state.settings.activePromptProfileId = state.promptSelectEl.value;
      const payload = {};
      payload[C.STORAGE_KEYS.activePromptProfileId] = state.settings.activePromptProfileId;
      await storageSet(payload);
      invalidateAiState();
      setStatus("Prompt profile updated. Click AI Order to recalculate.");
    });

    state.providerSelectEl.addEventListener("change", async () => {
      state.settings.activeProviderProfileId = state.providerSelectEl.value;
      const payload = {};
      payload[C.STORAGE_KEYS.activeProviderProfileId] = state.settings.activeProviderProfileId;
      await storageSet(payload);
      invalidateAiState();
      setStatus("Provider profile updated. Click AI Order to recalculate.");
    });

    state.originalButtonEl.addEventListener("click", async () => {
      await refreshMappings({ autoSelectFirstFile: false });
      applyOriginal();
    });

    state.aiButtonEl.addEventListener("click", async () => {
      try {
        await ensureAiOrder();
        applyAi();
      } catch (error) {
        setStatus(error.message || String(error), true);
      }
    });

    panel.querySelector("#reorder-ai-clear-cache").addEventListener("click", async () => {
      const all = await storageGet(null);
      const cacheKeys = Object.keys(all).filter((k) => k.startsWith(CACHE_PREFIX));
      if (cacheKeys.length > 0) {
        await storageRemove(cacheKeys);
      }
      invalidateAiState();
      applyOriginal();
      setStatus("Cache cleared. Click AI Order to re-request.");
    });

    // Make Draggable
    const header = panel.querySelector(".reorder-ai-header");
    header.style.cursor = "move";
    header.style.userSelect = "none";

    let isDragging = false;
    let startX = 0;
    let startY = 0;
    let initialLeft = 0;
    let initialTop = 0;

    header.addEventListener("mousedown", (e) => {
      if (e.target.tagName === "BUTTON") return; // Don't drag if clicking options button
      isDragging = true;
      startX = e.clientX;
      startY = e.clientY;
      const rect = panel.getBoundingClientRect();
      initialLeft = rect.left;
      initialTop = rect.top;

      // Ensure we switch to fixed positioning logic if not already explicit
      panel.style.right = "auto";
      panel.style.bottom = "auto";
      panel.style.left = initialLeft + "px";
      panel.style.top = initialTop + "px";

      document.body.style.userSelect = "none"; // Prevent text selection while dragging
    });

    document.addEventListener("mousemove", (e) => {
      if (!isDragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;

      let newLeft = initialLeft + dx;
      let newTop = initialTop + dy;

      // Bound check
      const maxLeft = window.innerWidth - panel.offsetWidth;
      const maxTop = window.innerHeight - panel.offsetHeight;

      if (newLeft < 0) newLeft = 0;
      if (newTop < 0) newTop = 0;
      if (newLeft > maxLeft) newLeft = maxLeft;
      if (newTop > maxTop) newTop = maxTop;

      panel.style.left = newLeft + "px";
      panel.style.top = newTop + "px";
    });

    document.addEventListener("mouseup", () => {
      if (isDragging) {
        isDragging = false;
        document.body.style.userSelect = "";
      }
    });
  }

  function setStatus(message, isError) {
    if (isError) {
      console.error("[ReorderAI Error]", message);
    } else {
      dbg("[ReorderAI]", message);
    }
    if (!state.statusEl) {
      return;
    }
    state.statusEl.textContent = message || "";
    state.statusEl.style.color = isError ? "#f85149" : "#8b949e";
  }

  function invalidateAiState() {
    state.aiOrder = null;
    state.lastCacheKey = null;
    state.aiResultsByPath = null;
    if (state.lastApplied === "ai") {
      state.lastApplied = "original";
    }
  }

  async function loadSettings() {
    const keys = Object.values(C.STORAGE_KEYS);
    const raw = await storageGet(keys);
    const defaults = C.getDefaultSettings(Date.now());

    const promptProfiles = C.normalizePromptProfiles(raw[C.STORAGE_KEYS.promptProfiles], Date.now());
    const providerProfiles = C.normalizeProviderProfiles(raw[C.STORAGE_KEYS.providerProfiles], Date.now());
    const ignorePatterns = C.pruneEmptyPatterns(
      Array.isArray(raw[C.STORAGE_KEYS.ignorePatterns]) ? raw[C.STORAGE_KEYS.ignorePatterns] : defaults.ignorePatterns
    );

    state.settings = {
      promptProfiles: promptProfiles,
      activePromptProfileId: C.pickActiveId(promptProfiles, raw[C.STORAGE_KEYS.activePromptProfileId]),
      providerProfiles: providerProfiles,
      activeProviderProfileId: C.pickActiveId(providerProfiles, raw[C.STORAGE_KEYS.activeProviderProfileId]),
      ignorePatterns: ignorePatterns.length > 0 ? ignorePatterns : defaults.ignorePatterns
    };

    state.debugMode = Boolean(raw[C.STORAGE_KEYS.debugMode]);

    const payload = {};
    payload[C.STORAGE_KEYS.promptProfiles] = state.settings.promptProfiles;
    payload[C.STORAGE_KEYS.activePromptProfileId] = state.settings.activePromptProfileId;
    payload[C.STORAGE_KEYS.providerProfiles] = state.settings.providerProfiles;
    payload[C.STORAGE_KEYS.activeProviderProfileId] = state.settings.activeProviderProfileId;
    payload[C.STORAGE_KEYS.ignorePatterns] = state.settings.ignorePatterns;
    await storageSet(payload);
  }

  function renderPanelSettings() {
    if (!state.panel || !state.settings) {
      return;
    }

    renderProfileSelect(
      state.promptSelectEl,
      state.settings.promptProfiles,
      state.settings.activePromptProfileId
    );
    renderProfileSelect(
      state.providerSelectEl,
      state.settings.providerProfiles,
      state.settings.activeProviderProfileId
    );
  }

  function renderProfileSelect(selectEl, items, selectedId) {
    if (!selectEl) {
      return;
    }
    selectEl.innerHTML = "";

    for (let i = 0; i < items.length; i += 1) {
      const option = document.createElement("option");
      option.value = items[i].id;
      option.textContent = items[i].name;
      if (items[i].id === selectedId) {
        option.selected = true;
      }
      selectEl.appendChild(option);
    }
  }

  async function refreshMappings(options) {
    const opts = options || {};
    const result = await scanDomMappings(Boolean(opts.autoSelectFirstFile));

    state.pathToContainer = result.pathToContainer;
    state.pathToTreeLink = result.pathToTreeLink;

    if (state.originalOrder.length === 0) {
      const treeOrder = Array.from(result.pathToTreeLink.keys());
      const containerOrder = Array.from(result.pathToContainer.keys());
      const captured = treeOrder.length > 0 ? treeOrder : containerOrder;
      state.originalOrder = captured;
    }

    state.ignoredPaths = state.originalOrder.filter((path) =>
      C.isIgnoredPath(path, state.settings ? state.settings.ignorePatterns : [])
    );

    return result;
  }

  async function scanDomMappings(autoSelectFirstFile) {
    dbg("[ReorderAI] Starting scanDomMappings...");
    const pathToTreeLink = new Map();
    const pathToContainer = new Map();
    const hashToPath = new Map();

    // Step 1: Find all links pointing to diffs (both sidebar tree and diff headers)
    const diffLinks = Array.from(document.querySelectorAll('a[href^="#diff-"]'));
    dbg(`[ReorderAI] Found ${diffLinks.length} diff links.`);

    for (let i = 0; i < diffLinks.length; i += 1) {
      const link = diffLinks[i];
      const hash = (link.getAttribute("href") || "").slice(1);
      const path = extractPathFromLink(link);
      if (!path) {
        continue;
      }
      // Always prefer the longer (full) path for each hash
      if (hash) {
        const existing = hashToPath.get(hash);
        if (!existing || path.length > existing.length) {
          if (existing && existing !== path && pathToTreeLink.has(existing)) {
            pathToTreeLink.delete(existing);
          }
          hashToPath.set(hash, path);
        }
      }
      const bestPath = (hash && hashToPath.get(hash)) || path;
      if (!pathToTreeLink.has(bestPath)) {
        pathToTreeLink.set(bestPath, link);
      }
    }

    // Step 2: Find the diff list container
    const diffListParent = findDiffListParent();

    if (diffListParent) {
      dbg("[ReorderAI] Found diff list parent:", diffListParent.className || "(no class)", "children:", diffListParent.children.length);

      // Step 3: For each known path, find the <code> containing that path text,
      // then walk up to the naked <div> wrapper that is a direct child of diffListParent
      for (const [path] of pathToTreeLink.entries()) {
        if (pathToContainer.has(path)) {
          continue;
        }
        const wrapper = findWrapperDivForPath(path, diffListParent);
        if (wrapper) {
          pathToContainer.set(path, wrapper);
          dbg("[ReorderAI] Mapped wrapper for:", path);
        } else {
          dbgWarn("[ReorderAI] Could not find wrapper for path:", path);
        }
      }
    } else {
      dbgWarn("[ReorderAI] Could not find diff list parent!");
    }

    dbg(`[ReorderAI] Final pathToContainer size: ${pathToContainer.size}`);

    if (pathToContainer.size === 0 && autoSelectFirstFile && pathToTreeLink.size > 0) {
      dbg("[ReorderAI] No containers found but tree links exist. Attempting trigger click.");
      const firstLink = pathToTreeLink.values().next().value;
      if (firstLink && typeof firstLink.click === "function") {
        firstLink.click();
        await delay(AUTO_SELECT_FIRST_FILE_DELAY_MS);
        return scanDomMappings(false);
      }
    }

    return {
      pathToContainer: pathToContainer,
      pathToTreeLink: pathToTreeLink
    };
  }

  /**
   * Extract file path from a link element.
   * Checks code child textContent, title, data-path, aria-label, then textContent.
   */
  function extractPathFromLink(link) {
    // Prefer <code> child text (new GitHub UI puts full path in <code>)
    const codeEl = link.querySelector("code");
    if (codeEl) {
      const codeText = codeEl.textContent.trim();
      if (codeText) {
        return C.normalizePath(codeText);
      }
    }

    const candidates = [
      link.getAttribute("title"),
      link.getAttribute("data-path"),
      link.getAttribute("aria-label"),
      link.textContent
    ];

    for (let i = 0; i < candidates.length; i += 1) {
      const value = String(candidates[i] || "").trim();
      if (!value) {
        continue;
      }
      const normalized = C.normalizePath(value.replace(/\s+/g, " "));
      if (normalized && normalized !== "files changed") {
        return normalized;
      }
    }

    return null;
  }

  /**
   * Find the parent container that holds all diff wrapper divs.
   * Tries multiple strategies to accommodate different GitHub UI versions.
   */
  function findDiffListParent() {
    // Strategy 1: Known ID
    const progressiveList = document.getElementById("progressive-diffs-list");
    if (progressiveList) {
      const flexChild = progressiveList.querySelector(".d-flex.flex-column.gap-3");
      if (flexChild) {
        return flexChild;
      }
      return progressiveList;
    }

    // Strategy 2: Find the flex column container directly
    // Look for a div with gap-3 class that contains diff links
    const flexCandidates = document.querySelectorAll(".d-flex.flex-column.gap-3");
    for (let i = 0; i < flexCandidates.length; i += 1) {
      const candidate = flexCandidates[i];
      if (candidate.querySelector('a[href^="#diff-"]')) {
        return candidate;
      }
    }

    // Strategy 3: Walk up from a diff link's <code> element to find the common parent
    const diffLink = document.querySelector('a[href^="#diff-"] code');
    if (diffLink) {
      let node = diffLink;
      while (node && node !== document.body) {
        // The parent we want has multiple direct child divs (the naked wrappers)
        const childDivs = node.children ? Array.from(node.children).filter(c => c.tagName === "DIV") : [];
        if (childDivs.length >= 2) {
          // Check if at least one child contains a diff link
          const hasDiffContent = childDivs.some(d => d.querySelector('a[href^="#diff-"]'));
          if (hasDiffContent) {
            return node;
          }
        }
        node = node.parentElement;
      }
    }

    // Strategy 4: Fallback to legacy selectors
    const diffContainer = document.querySelector("#files, .js-diff-progressive-container, .diff-view");
    return diffContainer || null;
  }

  /**
   * Given a file path and the diff list parent, find the naked <div> wrapper
   * that is a direct child of diffListParent and contains a <code> with this path.
   */
  function findWrapperDivForPath(path, diffListParent) {
    // Find all <code> elements that contain the path text
    const allCodes = diffListParent.querySelectorAll("code");
    for (let i = 0; i < allCodes.length; i += 1) {
      const codeText = allCodes[i].textContent.trim();
      if (C.normalizePath(codeText) !== path) {
        continue;
      }

      // Walk up from this <code> to find the direct child of diffListParent
      let node = allCodes[i];
      while (node && node.parentElement !== diffListParent) {
        node = node.parentElement;
      }

      if (node && node.parentElement === diffListParent) {
        return node;
      }
    }

    return null;
  }




  function applyOriginal() {
    dbg("[ReorderAI] Applying Original Order...");
    if (state.isApplyingOrder) return;

    if (!state.originalOrder || state.originalOrder.length === 0) {
      setStatus("Original order is not ready yet.", true);
      return;
    }

    state.isApplyingOrder = true;
    try {
      const diffsChanged = applyOrder(state.originalOrder, state.pathToContainer);
      const treeChanged = applyOrder(state.originalOrder, state.pathToTreeLink);

      state.lastApplied = "original";
      if (diffsChanged || treeChanged) {
        setStatus("Applied Original Order.");
      } else {
        setStatus("Original order remembered. No visible items moved.");
      }
    } finally {
      // Delay to let observer fire and be ignored
      setTimeout(() => {
        state.isApplyingOrder = false;
      }, 500);
    }
  }

  function applyAi() {
    dbg("[ReorderAI] Applying AI Order...");
    if (state.isApplyingOrder) return;

    if (!state.aiOrder || state.aiOrder.length === 0) {
      setStatus("AI order is not available. Click AI Order first.", true);
      return;
    }

    if (state.debugMode) console.group("[ReorderAI] AI Result Debug");
    if (state.aiResultsByPath) {
      dbg("Scores by Path:");
      // Create a nice table for the user
      const tableData = Object.values(state.aiResultsByPath).map(r => ({
        path: r.path,
        score: r.score,
        rationale: r.rationale || ""
      })).sort((a, b) => b.score - a.score);
      if (state.debugMode) console.table(tableData);
    }
    dbg("Final Order Sequence:", state.aiOrder);
    if (state.debugMode) console.groupEnd();

    dbg("[ReorderAI] Sorting Main Diff View...");
    state.isApplyingOrder = true;
    try {
      const diffsChanged = applyOrder(state.aiOrder, state.pathToContainer);

      dbg("[ReorderAI] Sorting Sidebar File Tree...");
      const treeChanged = applyOrder(state.aiOrder, state.pathToTreeLink);

      state.lastApplied = "ai";
      if (diffsChanged || treeChanged) {
        setStatus("Applied AI Order (Diffs + Tree).");
      } else {
        setStatus("Result remembered. No visible items moved.");
      }
    } finally {
      setTimeout(() => {
        state.isApplyingOrder = false;
      }, 500);
    }
  }

  function installDiffObserver() {
    if (state.observer) {
      return;
    }

    state.observer = new MutationObserver(() => {
      if (state.isApplyingOrder) {
        return;
      }
      if (state.observerDebounce) {
        clearTimeout(state.observerDebounce);
      }

      state.observerDebounce = setTimeout(async () => {
        await refreshMappings({ autoSelectFirstFile: false });
        if (state.lastApplied === "ai" && state.aiOrder) {
          applyAi();
          return;
        }
        if (state.lastApplied === "original") {
          applyOriginal();
        }
      }, DOM_OBSERVER_DEBOUNCE_MS);
    });

    state.observer.observe(document.body, {
      childList: true,
      subtree: true
    });
  }

  async function ensureAiOrder() {
    if (state.aiInFlight) {
      return state.aiInFlight;
    }

    state.aiInFlight = (async () => {
      setLoading(true);
      await loadSettings();
      renderPanelSettings();
      await refreshMappings({ autoSelectFirstFile: true });

      if (!state.originalOrder || state.originalOrder.length === 0) {
        throw new Error("No changed files were discovered yet.");
      }

      const promptProfile = getActivePromptProfile();
      const providerProfile = getActiveProviderProfile();
      if (!providerProfile.endpoint || !providerProfile.model) {
        throw new Error("Active provider profile requires endpoint and model. Open Options to configure it.");
      }

      const ignoredPaths = state.originalOrder.filter((path) =>
        C.isIgnoredPath(path, state.settings.ignorePatterns)
      );
      state.ignoredPaths = ignoredPaths;

      const ignoredSet = new Set(ignoredPaths);
      const aiTargets = state.originalOrder.filter((path) => !ignoredSet.has(path));

      if (aiTargets.length === 0) {
        state.aiResultsByPath = {};
        state.aiOrder = state.originalOrder.slice();
        state.lastCacheKey = "no-targets";
        setStatus("All files matched ignore patterns. Applied original order.");
        return;
      }

      const filesPayload = collectFilePayload(aiTargets, state.pathToContainer);
      const prMeta = collectPrMetadata();
      const renderedPrompt = C.renderTemplate(promptProfile.template, {
        repo: `${state.activePr.owner}/${state.activePr.repo}`,
        prNumber: String(state.activePr.number),
        title: prMeta.title,
        body: prMeta.body,
        files: JSON.stringify(filesPayload, null, 2)
      });

      const cacheInfo = await buildCacheInfo({
        pr: state.activePr,
        promptProfile: promptProfile,
        providerProfile: providerProfile,
        ignorePatterns: state.settings.ignorePatterns,
        renderedPrompt: renderedPrompt,
        originalOrder: state.originalOrder
      });

      if (state.aiOrder && state.lastCacheKey === cacheInfo.key) {
        setStatus("Using in-memory AI order.");
        return;
      }

      const cached = await getCacheEntry(cacheInfo.key, cacheInfo.ttlMs);
      if (cached) {
        state.lastCacheKey = cacheInfo.key;
        state.aiResultsByPath = cached.resultsByPath;
        state.aiOrder = cached.aiOrder;
        setStatus("Loaded AI order from cache.");
        return;
      }

      setStatus("Requesting AI ranking...");
      dbg("[ReorderAI] Sent prompt:", renderedPrompt);
      const providerResponse = await sendRuntimeMessage({
        type: "reorderai:invoke-provider",
        provider: providerProfile,
        systemMessage: C.DEFAULT_SYSTEM_MESSAGE,
        renderedPrompt: renderedPrompt
      });

      dbg("[ReorderAI] Raw response:", JSON.stringify(providerResponse, null, 2));

      if (!providerResponse || !providerResponse.ok) {
        throw new Error(
          (providerResponse && providerResponse.error) ||
          "AI provider call failed without an error payload"
        );
      }

      const validation = C.validateAiResponse(providerResponse.payload);
      if (!validation.ok) {
        throw new Error(`Provider returned invalid schema: ${validation.errors.join("; ")}`);
      }

      dbg("[ReorderAI] AI paths:", validation.value.results.map(r => r.path));
      dbg("[ReorderAI] DOM paths:", aiTargets);
      dbg("[ReorderAI] validation.value:", JSON.stringify(validation.value));
      dbg("[ReorderAI] normalizeAiResults fn:", C.normalizeAiResults.toString().slice(0, 200));

      const resultsByPath = C.normalizeAiResults(validation.value, aiTargets);
      dbg("[ReorderAI] resultsByPath:", JSON.stringify(resultsByPath, null, 2));
      const aiOrder = C.buildAiOrder({
        aiTargets: aiTargets,
        originalOrder: state.originalOrder,
        ignoredPaths: ignoredPaths,
        resultsByPath: resultsByPath
      });

      const cacheEntry = {
        key: cacheInfo.key,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        schemaVersion: C.SCHEMA_VERSION,
        pr: {
          owner: state.activePr.owner,
          repo: state.activePr.repo,
          number: state.activePr.number,
          headSha: cacheInfo.headSha || undefined,
          fingerprint: cacheInfo.fingerprint || undefined
        },
        prompt: {
          profileId: promptProfile.id,
          promptHash: cacheInfo.promptHash
        },
        provider: {
          providerId: providerProfile.id,
          providerHash: cacheInfo.providerHash
        },
        ignoredPaths: ignoredPaths,
        resultsByPath: resultsByPath,
        aiOrder: aiOrder
      };

      await setCacheEntry(cacheInfo.key, cacheEntry);

      state.lastCacheKey = cacheInfo.key;
      state.aiResultsByPath = resultsByPath;
      state.aiOrder = aiOrder;

      setStatus("AI order generated and cached.");
    })();

    try {
      await state.aiInFlight;
    } finally {
      state.aiInFlight = null;
      setLoading(false);
    }
  }

  function getActivePromptProfile() {
    const found = state.settings.promptProfiles.find(
      (item) => item.id === state.settings.activePromptProfileId
    );
    return found || state.settings.promptProfiles[0];
  }

  function getActiveProviderProfile() {
    const found = state.settings.providerProfiles.find(
      (item) => item.id === state.settings.activeProviderProfileId
    );
    return found || state.settings.providerProfiles[0];
  }

  function collectPrMetadata() {
    const title =
      firstText([
        "span.js-issue-title",
        "bdi.js-issue-title",
        "[data-test-selector='issue-title']"
      ]) || "";

    const body =
      firstText([
        "#pullrequest-body .comment-body",
        ".js-discussion .comment-body",
        ".timeline-comment .comment-body"
      ]) || "";

    return {
      title: truncate(title, 300),
      body: truncate(body, 2000)
    };
  }

  function collectFilePayload(aiTargets, pathToContainer) {
    const files = [];

    for (let i = 0; i < aiTargets.length; i += 1) {
      const path = aiTargets[i];
      const container = pathToContainer.get(path);
      files.push({
        path: path,
        patch: container ? extractPatchPreview(container, PATCH_CHAR_LIMIT) : ""
      });
    }

    return files;
  }

  function extractPatchPreview(container, limit) {
    const lineNodes = Array.from(
      container.querySelectorAll(
        ".blob-code-inner, td.blob-code, td.blob-code-addition, td.blob-code-deletion"
      )
    );

    const lines = [];
    for (let i = 0; i < lineNodes.length; i += 1) {
      const text = lineNodes[i].innerText;
      if (text) {
        lines.push(text.trim());
      }
      if (lines.length >= 80) {
        break;
      }
    }

    const joined = lines.join("\n");
    return truncate(joined, limit);
  }

  async function buildCacheInfo(params) {
    const promptHash = await C.sha256Hex(params.renderedPrompt);
    const providerHashShape = C.toProviderHashShape(params.providerProfile);
    const providerHash = await C.sha256Hex(C.stableStringify(providerHashShape));
    const ignoreHash = await C.sha256Hex(C.stableStringify(params.ignorePatterns));

    const headSha = detectHeadSha();
    let fingerprint = null;
    let headShaOrFp = headSha;

    if (!headShaOrFp) {
      const filesHash = await C.sha256Hex(params.originalOrder.join("\n"));
      fingerprint = await C.sha256Hex(
        `${location.origin}${location.pathname}|${params.pr.owner}/${params.pr.repo}#${params.pr.number}|${filesHash}`
      );
      headShaOrFp = `fp:${fingerprint}`;
    }

    const rawKey =
      `github:${params.pr.owner}/${params.pr.repo}#pr${params.pr.number}@${headShaOrFp}` +
      `|prompt:${params.promptProfile.id}:${promptHash}` +
      `|provider:${params.providerProfile.id}:${providerHash}` +
      `|ignore:${ignoreHash}` +
      `|schema:v${C.SCHEMA_VERSION}`;

    return {
      key: await C.sha256Hex(rawKey),
      rawKey: rawKey,
      promptHash: promptHash,
      providerHash: providerHash,
      ignoreHash: ignoreHash,
      headSha: headSha,
      fingerprint: fingerprint,
      ttlMs: headSha ? 7 * 24 * 60 * 60 * 1000 : 24 * 60 * 60 * 1000
    };
  }

  function detectHeadSha() {
    const patterns = [];

    const metaSelectors = [
      'meta[name="octolytics-dimension-pull_request_head_sha"]',
      'meta[name="pull-request-head-sha"]',
      'meta[property="og:pull_request:head_sha"]'
    ];

    for (let i = 0; i < metaSelectors.length; i += 1) {
      const node = document.querySelector(metaSelectors[i]);
      if (node && node.content) {
        patterns.push(node.content);
      }
    }

    const attrSelectors = ["[data-head-ref-oid]", "[data-current-sha]"];
    for (let i = 0; i < attrSelectors.length; i += 1) {
      const nodes = Array.from(document.querySelectorAll(attrSelectors[i]));
      for (let j = 0; j < nodes.length; j += 1) {
        const values = [
          nodes[j].getAttribute("data-head-ref-oid"),
          nodes[j].getAttribute("data-current-sha")
        ];
        for (let k = 0; k < values.length; k += 1) {
          if (values[k]) {
            patterns.push(values[k]);
          }
        }
      }
    }

    const links = Array.from(document.querySelectorAll("a[href*='/commits/']"));
    for (let i = 0; i < links.length; i += 1) {
      patterns.push(links[i].getAttribute("href") || "");
    }

    let best = "";
    for (let i = 0; i < patterns.length; i += 1) {
      const match = String(patterns[i]).match(/([0-9a-f]{7,40})/i);
      if (!match) {
        continue;
      }
      const candidate = match[1].toLowerCase();
      if (candidate.length > best.length) {
        best = candidate;
      }
    }

    return best || null;
  }

  async function getCacheEntry(cacheKey, ttlMs) {
    const storageKey = `${CACHE_PREFIX}${cacheKey}`;
    const data = await storageGet([storageKey]);
    const entry = data[storageKey];

    if (!entry || typeof entry !== "object") {
      return null;
    }
    if (entry.schemaVersion !== C.SCHEMA_VERSION) {
      await storageRemove([storageKey]);
      return null;
    }

    const ageMs = Date.now() - (entry.updatedAt || entry.createdAt || 0);
    if (ageMs > ttlMs) {
      await storageRemove([storageKey]);
      return null;
    }

    return entry;
  }

  async function setCacheEntry(cacheKey, entry) {
    const storageKey = `${CACHE_PREFIX}${cacheKey}`;
    const payload = {};
    payload[storageKey] = entry;
    await storageSet(payload);
  }

  function setLoading(isLoading) {
    if (!state.aiButtonEl || !state.originalButtonEl) {
      return;
    }

    state.aiButtonEl.disabled = isLoading;
    state.originalButtonEl.disabled = isLoading;
    state.aiButtonEl.textContent = isLoading ? "AI..." : "AI Order";
  }

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function truncate(text, max) {
    const raw = String(text || "");
    if (raw.length <= max) {
      return raw;
    }
    return `${raw.slice(0, max)}...`;
  }

  function firstText(selectors) {
    for (let i = 0; i < selectors.length; i += 1) {
      const node = document.querySelector(selectors[i]);
      if (!node) {
        continue;
      }
      const text = node.innerText || node.textContent;
      if (text && text.trim()) {
        return text.trim();
      }
    }
    return "";
  }

  function sendRuntimeMessage(payload) {
    return new Promise((resolve, reject) => {
      chrome.runtime.sendMessage(payload, (response) => {
        const err = chrome.runtime.lastError;
        if (err) {
          reject(new Error(err.message));
          return;
        }
        resolve(response);
      });
    });
  }

  function storageGet(keys) {
    return new Promise((resolve, reject) => {
      chrome.storage.local.get(keys, (result) => {
        const err = chrome.runtime.lastError;
        if (err) {
          reject(new Error(err.message));
          return;
        }
        resolve(result || {});
      });
    });
  }

  function storageSet(value) {
    return new Promise((resolve, reject) => {
      chrome.storage.local.set(value, () => {
        const err = chrome.runtime.lastError;
        if (err) {
          reject(new Error(err.message));
          return;
        }
        resolve();
      });
    });
  }

  function storageRemove(keys) {
    return new Promise((resolve, reject) => {
      chrome.storage.local.remove(keys, () => {
        const err = chrome.runtime.lastError;
        if (err) {
          reject(new Error(err.message));
          return;
        }
        resolve();
      });
    });
  }

  function applyOrder(order, pathToElement) {
    if (!order || !pathToElement || pathToElement.size === 0) {
      return false;
    }

    const parentGroups = new Map();

    for (const [path, element] of pathToElement.entries()) {
      if (!element || !element.parentElement) {
        continue;
      }

      const parent = element.parentElement;
      if (!parentGroups.has(parent)) {
        parentGroups.set(parent, []);
      }
      parentGroups.get(parent).push({ path, element });
    }

    let changed = false;

    dbg(`[ReorderAI] applyOrder: ${pathToElement.size} elements, ${parentGroups.size} parent group(s)`);

    // Build target index map once
    const targetIndices = new Map();
    for (let i = 0; i < order.length; i++) {
      targetIndices.set(order[i], i);
    }

    // Case 1: All containers share the same parent → reorder containers directly
    if (parentGroups.size === 1) {
      for (const [parent, items] of parentGroups.entries()) {
        items.sort((a, b) => {
          const idxA = targetIndices.has(a.path) ? targetIndices.get(a.path) : Number.MAX_SAFE_INTEGER;
          const idxB = targetIndices.has(b.path) ? targetIndices.get(b.path) : Number.MAX_SAFE_INTEGER;
          return idxA - idxB;
        });

        const mappedSet = new Set(items.map(it => it.element));
        const allChildren = Array.from(parent.children);
        const nonMapped = allChildren.filter(c => !mappedSet.has(c));

        const fragment = document.createDocumentFragment();
        for (const item of items) {
          fragment.appendChild(item.element);
        }
        for (const nm of nonMapped) {
          fragment.appendChild(nm);
        }

        parent.appendChild(fragment);
        changed = true;
      }
      return changed;
    }

    // Case 2: Containers are spread across multiple parent wrappers (naked divs).
    // We need to reorder the PARENT wrapper divs within THEIR shared grandparent.
    const parents = Array.from(parentGroups.keys());
    const grandparent = parents[0].parentElement;

    // Verify all parents share the same grandparent
    const allSameGrandparent = grandparent && parents.every(p => p.parentElement === grandparent);

    if (allSameGrandparent) {
      // Build a map: parent wrapper → best (lowest) target index among its children
      const parentBestIndex = new Map();
      for (const [parent, items] of parentGroups.entries()) {
        let best = Number.MAX_SAFE_INTEGER;
        for (const item of items) {
          const idx = targetIndices.has(item.path) ? targetIndices.get(item.path) : Number.MAX_SAFE_INTEGER;
          if (idx < best) {
            best = idx;
          }
        }
        parentBestIndex.set(parent, best);
      }

      // Also reorder containers within each parent wrapper
      for (const [parent, items] of parentGroups.entries()) {
        if (items.length > 1) {
          items.sort((a, b) => {
            const idxA = targetIndices.has(a.path) ? targetIndices.get(a.path) : Number.MAX_SAFE_INTEGER;
            const idxB = targetIndices.has(b.path) ? targetIndices.get(b.path) : Number.MAX_SAFE_INTEGER;
            return idxA - idxB;
          });

          const fragment = document.createDocumentFragment();
          for (const item of items) {
            fragment.appendChild(item.element);
          }
          parent.appendChild(fragment);
        }
      }

      // Now reorder the parent wrappers within the grandparent
      // Collect all grandparent children, sort the wrapper parents by best index,
      // and keep non-wrapper children (like <svg>) in place at the end.
      const gpChildren = Array.from(grandparent.children);
      const wrapperSet = new Set(parents);

      const wrappers = gpChildren.filter(c => wrapperSet.has(c));
      const nonWrappers = gpChildren.filter(c => !wrapperSet.has(c));

      wrappers.sort((a, b) => {
        const idxA = parentBestIndex.get(a) !== undefined ? parentBestIndex.get(a) : Number.MAX_SAFE_INTEGER;
        const idxB = parentBestIndex.get(b) !== undefined ? parentBestIndex.get(b) : Number.MAX_SAFE_INTEGER;
        return idxA - idxB;
      });

      const fragment = document.createDocumentFragment();
      for (const w of wrappers) {
        fragment.appendChild(w);
      }
      for (const nw of nonWrappers) {
        fragment.appendChild(nw);
      }
      grandparent.appendChild(fragment);
      changed = true;
    } else {
      // Fallback: different grandparents, just reorder within each parent group
      for (const [parent, items] of parentGroups.entries()) {
        items.sort((a, b) => {
          const idxA = targetIndices.has(a.path) ? targetIndices.get(a.path) : Number.MAX_SAFE_INTEGER;
          const idxB = targetIndices.has(b.path) ? targetIndices.get(b.path) : Number.MAX_SAFE_INTEGER;
          return idxA - idxB;
        });

        const fragment = document.createDocumentFragment();
        for (const item of items) {
          fragment.appendChild(item.element);
        }

        parent.appendChild(fragment);
        changed = true;
      }
    }

    return changed;
  }
})();
