const jsdom = require("jsdom");
const { JSDOM } = jsdom;

// Mock Common Utils
const ReorderAICommon = {
    normalizePath: function (path) {
        return String(path || "").replace(/\\+/g, "/").replace(/^\.\//, "");
    }
};
global.ReorderAICommon = ReorderAICommon;

// --- Mock DOM Structure ---
const html = `
<!DOCTYPE html>
<html>
<body>
  <!-- File Tree -->
  <div class="file-tree">
    <a href="#diff-123" title="src/App.js">src/App.js</a>
    <a href="#diff-456" aria-label="src/components/Button.js">src/components/Button.js</a>
  </div>

  <!-- Diff Containers -->
  <div id="diff-123" class="file js-file" data-path="src/App.js">
    <div class="file-header">App.js</div>
    <div class="blob-wrapper">
      <table class="diff-table">...</table>
    </div>
  </div>

  <div id="diff-456" class="file js-file">
    <div class="file-header" data-path="src/components/Button.js">Button.js</div>
    <div class="blob-wrapper">
       <div class="blob-code">...</div>
    </div>
  </div>

  <!-- Legacy container (no direct data-path on container, but on header) -->
  <div id="diff-789">
     <div class="file-header" data-path="legacy.js">Legacy</div>
     <!-- Missing diff markers, should be ignored by isLikelyFileContainer unless rigid -->
  </div>
</body>
</html>
`;

const dom = new JSDOM(html);
global.document = dom.window.document;
global.HTMLElement = dom.window.HTMLElement;
global.Node = dom.window.Node;

// --- Logic from content.js (Simulated) ---

function extractPathFromTreeLink(link) {
    const C = ReorderAICommon;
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

function extractPathFromDiffTarget(target) {
    const C = ReorderAICommon;
    const direct = target.getAttribute("data-path");
    if (direct && direct.trim()) {
        return C.normalizePath(direct.trim());
    }

    const ownPathNode = target.querySelector("[data-path]");
    if (ownPathNode && ownPathNode.getAttribute("data-path")) {
        return C.normalizePath(ownPathNode.getAttribute("data-path").trim());
    }

    // Simulating parent lookup is hard without full browser behavior, but we can try simple
    // In this mock, target is the container often, or a child.
    return null;
}

function isLikelyFileContainer(node) {
    if (!(node instanceof HTMLElement)) {
        return false;
    }

    const hasDiffMarkers = Boolean(
        node.querySelector("table.diff-table, table.js-file-content, pre, code, .blob-wrapper, .blob-code")
    );
    const hasFileSignals =
        node.hasAttribute("data-path") ||
        Boolean(node.querySelector(".file-header, .js-file-header, a[title='View file'], [data-path]"));

    // JSDOM layout is 0, so we skip height check or mock it
    // const height = node.getBoundingClientRect().height;
    // const nonTrivialHeight = height > 200 || Boolean(node.querySelector("[id^='diff-']"));

    // For test, assume height check passes if structure matches
    return hasDiffMarkers && hasFileSignals;
}

function findFileContainer(target) {
    // In real ext, we traverse up. Here we just check target or parent
    if (isLikelyFileContainer(target)) return target;
    return null;
}

async function run() {
    console.log("Starting scan...");

    const pathToContainer = new Map();
    const diffTargets = Array.from(document.querySelectorAll('[id^="diff-"]'));

    for (const target of diffTargets) {
        let path = extractPathFromDiffTarget(target);

        // If not found in target, maybe tree link mapping (skipped here for brevity)
        // In the mock, 123 has data-path on itself. 456 has it on child header.
        if (!path) {
            // 456 case
            const header = target.querySelector(".file-header");
            if (header && header.getAttribute("data-path")) {
                path = header.getAttribute("data-path");
            }
        }

        if (path) {
            const container = findFileContainer(target);
            if (container) {
                pathToContainer.set(path, "FOUND_CONTAINER");
                console.log(`Found container for: ${path}`);
            } else {
                console.log(`No container for: ${path}`);
            }
        }
    }

    console.log(`Total containers found: ${pathToContainer.size}`);
}

run();
