/* global chrome, ReorderAICommon */
(function () {
  "use strict";

  const C = window.ReorderAICommon;

  const state = {
    settings: null,
    editingPromptId: null,
    editingProviderId: null
  };

  const el = {};

  document.addEventListener("DOMContentLoaded", () => {
    cacheElements();
    bindEvents();
    init().catch((error) => {
      setStatus(`Failed to initialize options: ${error.message || String(error)}`, true);
    });
  });

  async function init() {
    await loadSettings();
    renderAll();
    setStatus("Options loaded");
  }

  function cacheElements() {
    el.activePromptSelect = document.getElementById("activePromptSelect");
    el.promptList = document.getElementById("promptList");
    el.promptName = document.getElementById("promptName");
    el.promptTemplate = document.getElementById("promptTemplate");
    el.promptNew = document.getElementById("promptNew");
    el.promptSave = document.getElementById("promptSave");
    el.promptDelete = document.getElementById("promptDelete");

    el.ignoreInput = document.getElementById("ignoreInput");
    el.ignoreAdd = document.getElementById("ignoreAdd");
    el.ignoreList = document.getElementById("ignoreList");

    el.activeProviderSelect = document.getElementById("activeProviderSelect");
    el.providerList = document.getElementById("providerList");
    el.providerName = document.getElementById("providerName");
    el.providerFormat = document.getElementById("providerFormat");
    el.providerEndpoint = document.getElementById("providerEndpoint");
    el.providerModel = document.getElementById("providerModel");
    el.providerAuthType = document.getElementById("providerAuthType");
    el.providerApiKey = document.getElementById("providerApiKey");
    el.providerHeaderName = document.getElementById("providerHeaderName");
    el.providerHeaderTemplate = document.getElementById("providerHeaderTemplate");
    el.providerJsonMode = document.getElementById("providerJsonMode");
    el.providerTimeout = document.getElementById("providerTimeout");
    el.providerNew = document.getElementById("providerNew");
    el.providerSave = document.getElementById("providerSave");
    el.providerDelete = document.getElementById("providerDelete");

    el.status = document.getElementById("status");
    el.debugMode = document.getElementById("debugMode");
  }

  function bindEvents() {
    el.promptList.addEventListener("change", onPromptListChange);
    el.activePromptSelect.addEventListener("change", onActivePromptChange);
    el.promptNew.addEventListener("click", onPromptNew);
    el.promptSave.addEventListener("click", onPromptSave);
    el.promptDelete.addEventListener("click", onPromptDelete);

    el.debugMode.addEventListener("change", async () => {
      const payload = {};
      payload[C.STORAGE_KEYS.debugMode] = el.debugMode.checked;
      await storageSet(payload);
      setStatus(el.debugMode.checked ? "Debug mode enabled" : "Debug mode disabled");
    });

    el.ignoreAdd.addEventListener("click", onIgnoreAdd);
    el.ignoreInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        onIgnoreAdd();
      }
    });
    el.ignoreList.addEventListener("click", onIgnoreListClick);

    el.providerList.addEventListener("change", onProviderListChange);
    el.activeProviderSelect.addEventListener("change", onActiveProviderChange);
    el.providerNew.addEventListener("click", onProviderNew);
    el.providerSave.addEventListener("click", onProviderSave);
    el.providerDelete.addEventListener("click", onProviderDelete);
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

    const activePromptProfileId = C.pickActiveId(promptProfiles, raw[C.STORAGE_KEYS.activePromptProfileId]);
    const activeProviderProfileId = C.pickActiveId(providerProfiles, raw[C.STORAGE_KEYS.activeProviderProfileId]);

    state.settings = {
      promptProfiles: promptProfiles,
      activePromptProfileId: activePromptProfileId,
      providerProfiles: providerProfiles,
      activeProviderProfileId: activeProviderProfileId,
      ignorePatterns: ignorePatterns.length > 0 ? ignorePatterns : defaults.ignorePatterns
    };

    state.debugMode = Boolean(raw[C.STORAGE_KEYS.debugMode]);

    await persistSettings();
  }

  async function persistSettings() {
    const payload = {};
    payload[C.STORAGE_KEYS.promptProfiles] = state.settings.promptProfiles;
    payload[C.STORAGE_KEYS.activePromptProfileId] = state.settings.activePromptProfileId;
    payload[C.STORAGE_KEYS.providerProfiles] = state.settings.providerProfiles;
    payload[C.STORAGE_KEYS.activeProviderProfileId] = state.settings.activeProviderProfileId;
    payload[C.STORAGE_KEYS.ignorePatterns] = state.settings.ignorePatterns;
    await storageSet(payload);
  }

  function renderAll() {
    renderPrompts();
    renderIgnorePatterns();
    renderProviders();
    el.debugMode.checked = Boolean(state.debugMode);
  }

  function renderPrompts() {
    const profiles = state.settings.promptProfiles;

    setSelectOptions(el.promptList, profiles, state.editingPromptId || profiles[0].id);
    setSelectOptions(el.activePromptSelect, profiles, state.settings.activePromptProfileId);

    const selectedId = el.promptList.value || profiles[0].id;
    state.editingPromptId = selectedId;
    const selected = profiles.find((item) => item.id === selectedId) || profiles[0];
    el.promptName.value = selected.name;
    el.promptTemplate.value = selected.template;
  }

  function renderIgnorePatterns() {
    el.ignoreList.innerHTML = "";
    for (let i = 0; i < state.settings.ignorePatterns.length; i += 1) {
      const pattern = state.settings.ignorePatterns[i];
      const li = document.createElement("li");
      li.innerHTML = `<span>${escapeHtml(pattern)}</span><button type="button" data-pattern="${encodeURIComponent(
        pattern
      )}">Remove</button>`;
      el.ignoreList.appendChild(li);
    }
  }

  function renderProviders() {
    const profiles = state.settings.providerProfiles;

    setSelectOptions(el.providerList, profiles, state.editingProviderId || profiles[0].id);
    setSelectOptions(el.activeProviderSelect, profiles, state.settings.activeProviderProfileId);

    const selectedId = el.providerList.value || profiles[0].id;
    state.editingProviderId = selectedId;
    const selected = profiles.find((item) => item.id === selectedId) || profiles[0];

    el.providerName.value = selected.name;
    el.providerFormat.value = selected.format;
    el.providerEndpoint.value = selected.endpoint;
    el.providerModel.value = selected.model;
    el.providerAuthType.value = selected.auth.type;
    el.providerApiKey.value = selected.auth.apiKey || "";
    el.providerHeaderName.value = selected.auth.headerName || "Authorization";
    el.providerHeaderTemplate.value = JSON.stringify(selected.auth.headerTemplateJson || {}, null, 2);
    el.providerJsonMode.value = selected.jsonResponseMode;
    el.providerTimeout.value = String(selected.timeoutMs || 30000);
  }

  function setSelectOptions(selectEl, items, selectedId) {
    selectEl.innerHTML = "";
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      const option = document.createElement("option");
      option.value = item.id;
      option.textContent = item.name;
      if (item.id === selectedId) {
        option.selected = true;
      }
      selectEl.appendChild(option);
    }
  }

  async function onPromptListChange() {
    state.editingPromptId = el.promptList.value;
    renderPrompts();
  }

  async function onActivePromptChange() {
    state.settings.activePromptProfileId = el.activePromptSelect.value;
    await persistSettings();
    setStatus("Active prompt profile updated");
  }

  function onPromptNew() {
    state.editingPromptId = null;
    el.promptList.value = "";
    el.promptName.value = "";
    el.promptTemplate.value = C.DEFAULT_PROMPT_TEMPLATE;
    setStatus("Creating new prompt profile");
  }

  async function onPromptSave() {
    const name = el.promptName.value.trim();
    const template = el.promptTemplate.value.trim();

    if (!name) {
      setStatus("Prompt name is required", true);
      return;
    }
    if (!template) {
      setStatus("Prompt template is required", true);
      return;
    }

    const now = Date.now();
    if (state.editingPromptId) {
      state.settings.promptProfiles = state.settings.promptProfiles.map((item) => {
        if (item.id !== state.editingPromptId) {
          return item;
        }
        return {
          ...item,
          name: name,
          template: template,
          updatedAt: now
        };
      });
    } else {
      const id = C.generateId("prompt");
      state.settings.promptProfiles.push({
        id: id,
        name: name,
        template: template,
        updatedAt: now
      });
      state.editingPromptId = id;
    }

    state.settings.activePromptProfileId = C.pickActiveId(
      state.settings.promptProfiles,
      state.settings.activePromptProfileId
    );

    await persistSettings();
    renderPrompts();
    setStatus("Prompt profile saved");
  }

  async function onPromptDelete() {
    if (!state.editingPromptId) {
      setStatus("No prompt profile selected", true);
      return;
    }

    if (state.settings.promptProfiles.length <= 1) {
      setStatus("At least one prompt profile is required", true);
      return;
    }

    state.settings.promptProfiles = state.settings.promptProfiles.filter(
      (item) => item.id !== state.editingPromptId
    );
    state.settings.activePromptProfileId = C.pickActiveId(
      state.settings.promptProfiles,
      state.settings.activePromptProfileId
    );

    state.editingPromptId = state.settings.promptProfiles[0].id;

    await persistSettings();
    renderPrompts();
    setStatus("Prompt profile deleted");
  }

  async function onIgnoreAdd() {
    const value = el.ignoreInput.value.trim();
    if (!value) {
      return;
    }

    state.settings.ignorePatterns.push(value);
    state.settings.ignorePatterns = C.pruneEmptyPatterns(state.settings.ignorePatterns);

    el.ignoreInput.value = "";
    await persistSettings();
    renderIgnorePatterns();
    setStatus("Ignore pattern added");
  }

  async function onIgnoreListClick(event) {
    const target = event.target;
    if (!(target instanceof HTMLButtonElement)) {
      return;
    }

    const encoded = target.getAttribute("data-pattern");
    if (!encoded) {
      return;
    }

    const pattern = decodeURIComponent(encoded);
    state.settings.ignorePatterns = state.settings.ignorePatterns.filter((item) => item !== pattern);

    await persistSettings();
    renderIgnorePatterns();
    setStatus("Ignore pattern removed");
  }

  async function onProviderListChange() {
    state.editingProviderId = el.providerList.value;
    renderProviders();
  }

  async function onActiveProviderChange() {
    state.settings.activeProviderProfileId = el.activeProviderSelect.value;
    await persistSettings();
    setStatus("Active provider profile updated");
  }

  function onProviderNew() {
    state.editingProviderId = null;
    el.providerList.value = "";

    const defaultProvider = C.defaultProviderProfile(Date.now());
    el.providerName.value = "";
    el.providerFormat.value = defaultProvider.format;
    el.providerEndpoint.value = "";
    el.providerModel.value = "";
    el.providerAuthType.value = defaultProvider.auth.type;
    el.providerApiKey.value = "";
    el.providerHeaderName.value = defaultProvider.auth.headerName;
    el.providerHeaderTemplate.value = JSON.stringify(defaultProvider.auth.headerTemplateJson, null, 2);
    el.providerJsonMode.value = defaultProvider.jsonResponseMode;
    el.providerTimeout.value = String(defaultProvider.timeoutMs);

    setStatus("Creating new provider profile");
  }

  async function onProviderSave() {
    let headerTemplate = {};
    const headerTemplateRaw = el.providerHeaderTemplate.value.trim();
    if (headerTemplateRaw) {
      try {
        headerTemplate = JSON.parse(headerTemplateRaw);
      } catch (_error) {
        setStatus("Header Template JSON is invalid", true);
        return;
      }
      if (!headerTemplate || typeof headerTemplate !== "object" || Array.isArray(headerTemplate)) {
        setStatus("Header Template JSON must be an object", true);
        return;
      }
    }

    const name = el.providerName.value.trim();
    const endpoint = el.providerEndpoint.value.trim();
    const model = el.providerModel.value.trim();
    const format = el.providerFormat.value;
    const authType = el.providerAuthType.value;
    const apiKey = el.providerApiKey.value;
    const headerName = el.providerHeaderName.value.trim() || "Authorization";
    const jsonResponseMode = el.providerJsonMode.value;
    const timeoutMs = Number(el.providerTimeout.value) > 0 ? Number(el.providerTimeout.value) : 30000;

    if (!name) {
      setStatus("Provider name is required", true);
      return;
    }

    const profile = {
      id: state.editingProviderId || C.generateId("provider"),
      name: name,
      format: format,
      endpoint: endpoint,
      model: model,
      auth: {
        type: authType,
        apiKey: apiKey,
        headerName: headerName,
        headerTemplateJson: headerTemplate
      },
      jsonResponseMode: jsonResponseMode,
      timeoutMs: timeoutMs,
      updatedAt: Date.now()
    };

    const index = state.settings.providerProfiles.findIndex((item) => item.id === profile.id);
    if (index >= 0) {
      state.settings.providerProfiles[index] = profile;
    } else {
      state.settings.providerProfiles.push(profile);
    }

    state.editingProviderId = profile.id;
    state.settings.activeProviderProfileId = C.pickActiveId(
      state.settings.providerProfiles,
      state.settings.activeProviderProfileId
    );

    await persistSettings();
    renderProviders();
    setStatus("Provider profile saved");
  }

  async function onProviderDelete() {
    if (!state.editingProviderId) {
      setStatus("No provider profile selected", true);
      return;
    }

    if (state.settings.providerProfiles.length <= 1) {
      setStatus("At least one provider profile is required", true);
      return;
    }

    state.settings.providerProfiles = state.settings.providerProfiles.filter(
      (item) => item.id !== state.editingProviderId
    );
    state.settings.activeProviderProfileId = C.pickActiveId(
      state.settings.providerProfiles,
      state.settings.activeProviderProfileId
    );
    state.editingProviderId = state.settings.providerProfiles[0].id;

    await persistSettings();
    renderProviders();
    setStatus("Provider profile deleted");
  }

  function setStatus(message, isError) {
    el.status.textContent = message;
    el.status.style.color = isError ? "#c53030" : "#0f6fda";
  }

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function storageGet(keys) {
    return new Promise((resolve) => {
      chrome.storage.local.get(keys, (result) => {
        resolve(result || {});
      });
    });
  }

  function storageSet(value) {
    return new Promise((resolve, reject) => {
      chrome.storage.local.set(value, () => {
        const lastError = chrome.runtime.lastError;
        if (lastError) {
          reject(new Error(lastError.message));
          return;
        }
        resolve();
      });
    });
  }
})();
