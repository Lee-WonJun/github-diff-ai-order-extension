/* global importScripts, ReorderAICommon */
"use strict";

importScripts("common.js");

const C = self.ReorderAICommon;

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message && message.type === "reorderai:open-options") {
    chrome.runtime.openOptionsPage();
    return undefined;
  }

  if (!message || message.type !== "reorderai:invoke-provider") {
    return undefined;
  }

  handleProviderInvocation(message)
    .then((payload) => {
      sendResponse({ ok: true, payload: payload });
    })
    .catch((error) => {
      sendResponse({
        ok: false,
        error: error && error.message ? error.message : String(error)
      });
    });

  return true;
});

async function handleProviderInvocation(message) {
  const provider = message.provider;
  const renderedPrompt = typeof message.renderedPrompt === "string" ? message.renderedPrompt : "";
  const systemMessage = typeof message.systemMessage === "string" ? message.systemMessage : C.DEFAULT_SYSTEM_MESSAGE;

  if (!provider || typeof provider !== "object") {
    throw new Error("Provider profile is required");
  }
  if (!provider.endpoint || !provider.model) {
    throw new Error("Provider endpoint and model are required");
  }

  const payload = await invokeOpenAiCompat(provider, systemMessage, renderedPrompt);
  const validation = C.validateAiResponse(payload);
  if (!validation.ok) {
    throw new Error(`Provider response failed schema validation: ${validation.errors.join("; ")}`);
  }
  return validation.value;
}

async function invokeOpenAiCompat(provider, systemMessage, renderedPrompt) {
  const headers = {
    "Content-Type": "application/json"
  };

  applyProviderAuthHeaders(headers, provider.auth || {});

  const body = {
    model: provider.model,
    temperature: 0,
    messages: [
      {
        role: "system",
        content: systemMessage
      },
      {
        role: "user",
        content: renderedPrompt
      }
    ]
  };

  if (provider.jsonResponseMode === "schema") {
    body.response_format = {
      type: "json_schema",
      json_schema: C.RESPONSE_SCHEMA
    };
  } else {
    body.response_format = {
      type: "json_object"
    };
  }

  const timeoutMs = typeof provider.timeoutMs === "number" && provider.timeoutMs > 0 ? provider.timeoutMs : 30000;
  const response = await fetchWithTimeout(
    provider.endpoint,
    {
      method: "POST",
      headers: headers,
      body: JSON.stringify(body)
    },
    timeoutMs
  );

  const rawText = await response.text();
  if (!response.ok) {
    throw new Error(`Provider request failed (${response.status}): ${truncate(rawText, 400)}`);
  }

  return parseProviderPayload(rawText);
}

function applyProviderAuthHeaders(headers, auth) {
  if (!auth || typeof auth !== "object") {
    return;
  }

  if (auth.type === "apiKey") {
    const apiKey = typeof auth.apiKey === "string" ? auth.apiKey.trim() : "";
    if (!apiKey) {
      return;
    }

    const headerName = typeof auth.headerName === "string" && auth.headerName.trim() ? auth.headerName.trim() : "Authorization";
    if (headerName.toLowerCase() === "authorization" && !/^bearer\s/i.test(apiKey)) {
      headers[headerName] = `Bearer ${apiKey}`;
    } else {
      headers[headerName] = apiKey;
    }
  }

  if (auth.type === "headerTemplate" && auth.headerTemplateJson && typeof auth.headerTemplateJson === "object") {
    const entries = Object.entries(auth.headerTemplateJson);
    for (let i = 0; i < entries.length; i += 1) {
      const key = entries[i][0];
      const value = entries[i][1];
      if (!key) {
        continue;
      }
      headers[key] = typeof value === "string" ? value : JSON.stringify(value);
    }
  }
}

async function fetchWithTimeout(url, options, timeoutMs) {
  const controller = new AbortController();
  const timeoutHandle = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal
    });
  } catch (error) {
    if (error && error.name === "AbortError") {
      throw new Error(`Provider request timed out after ${timeoutMs}ms`);
    }
    throw error;
  } finally {
    clearTimeout(timeoutHandle);
  }
}

function parseProviderPayload(rawText) {
  const root = C.extractJsonObjectFromText(rawText);
  if (!root || typeof root !== "object") {
    throw new Error("Provider response is not parseable JSON");
  }

  if (Array.isArray(root.results)) {
    return root;
  }

  const openAiContent =
    root &&
    root.choices &&
    Array.isArray(root.choices) &&
    root.choices[0] &&
    root.choices[0].message &&
    root.choices[0].message.content;

  if (openAiContent !== undefined) {
    const contentText = normalizeMessageContent(openAiContent);
    const parsed = C.extractJsonObjectFromText(contentText);
    if (!parsed || typeof parsed !== "object") {
      throw new Error("Model message content is not valid JSON");
    }
    return parsed;
  }

  throw new Error("Provider response did not include a supported JSON payload");
}

function normalizeMessageContent(content) {
  if (typeof content === "string") {
    return content;
  }

  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") {
          return part;
        }
        if (part && typeof part === "object" && typeof part.text === "string") {
          return part.text;
        }
        return "";
      })
      .join("\n");
  }

  if (content && typeof content === "object") {
    if (typeof content.text === "string") {
      return content.text;
    }
    return JSON.stringify(content);
  }

  return String(content || "");
}

function truncate(value, max) {
  const text = String(value || "");
  if (text.length <= max) {
    return text;
  }
  return `${text.slice(0, max)}...`;
}
