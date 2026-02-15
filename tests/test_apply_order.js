
const jsdom = require("jsdom");
const { JSDOM } = jsdom;

// Mock Common
const C = {
    normalizePath: (p) => p
};

// ── applyOrder function (mirrors content.js) ──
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

    const targetIndices = new Map();
    for (let i = 0; i < order.length; i++) {
        targetIndices.set(order[i], i);
    }

    // Case 1: All containers share the same parent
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

    // Case 2: Containers spread across multiple parent wrappers (naked divs)
    const parents = Array.from(parentGroups.keys());
    const grandparent = parents[0].parentElement;

    const allSameGrandparent = grandparent && parents.every(p => p.parentElement === grandparent);

    if (allSameGrandparent) {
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

// ── findDiffListParent (mirrors content.js) ──
function findDiffListParent() {
    const progressiveList = document.getElementById("progressive-diffs-list");
    if (progressiveList) {
        const flexChild = progressiveList.querySelector(".d-flex.flex-column.gap-3");
        if (flexChild) {
            return flexChild;
        }
        return progressiveList;
    }
    const diffContainer = document.querySelector("#files, .js-diff-progressive-container, .diff-view");
    return diffContainer || null;
}

// ── findWrapperDivForPath (mirrors content.js) ──
function findWrapperDivForPath(path, diffListParent) {
    const allCodes = diffListParent.querySelectorAll("code");
    for (let i = 0; i < allCodes.length; i += 1) {
        const codeText = allCodes[i].textContent.trim();
        if (C.normalizePath(codeText) !== path) {
            continue;
        }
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

// ── extractPathFromLink (mirrors content.js) ──
function extractPathFromLink(link) {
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
        if (!value) continue;
        const normalized = C.normalizePath(value.replace(/\s+/g, " "));
        if (normalized && normalized !== "files changed") return normalized;
    }
    return null;
}


// ═══════════════════════════════════════
// TEST 1: Same parent reorder (sidebar)
// ═══════════════════════════════════════
console.log("=== TEST 1: Same Parent ===");

const dom1 = new JSDOM(`<!DOCTYPE html>
<body>
  <div id="container">
    <div id="file1" data-path="a.txt">File A</div>
    <div id="file2" data-path="b.txt">File B</div>
    <div id="file3" data-path="c.txt">File C</div>
  </div>
</body>`);
global.document = dom1.window.document;

const container1 = document.getElementById("container");
const pathToElement1 = new Map();
pathToElement1.set("a.txt", document.getElementById("file1"));
pathToElement1.set("b.txt", document.getElementById("file2"));
pathToElement1.set("c.txt", document.getElementById("file3"));

applyOrder(["c.txt", "b.txt", "a.txt"], pathToElement1);

const c1 = container1.children;
if (c1[0].textContent === "File C" && c1[1].textContent === "File B" && c1[2].textContent === "File A") {
    console.log("SUCCESS: Test 1 passed.\n");
} else {
    console.error("FAILURE: Test 1 failed.");
    process.exit(1);
}


// ═══════════════════════════════════════
// TEST 2: Naked div wrappers (GitHub DOM)
// ═══════════════════════════════════════
console.log("=== TEST 2: Naked Div Wrappers ===");

const dom2 = new JSDOM(`<!DOCTYPE html>
<body>
  <div id="progressive-diffs-list">
    <div class="d-flex flex-column gap-3" id="gp">
      <div>
        <a href="#diff-aaa"><code>.changeset/smooth-adults-tease.md</code></a>
        <div class="diff-content">diff content 1</div>
      </div>
      <div>
        <a href="#diff-bbb"><code>packages/src/utils/create-use-external-events.ts</code></a>
        <div class="diff-content">diff content 2</div>
      </div>
      <svg>spinner</svg>
    </div>
  </div>
</body>`);
global.document = dom2.window.document;

// Find containers the new way
const diffListParent = findDiffListParent();
console.log("diffListParent found:", !!diffListParent, diffListParent ? diffListParent.className : "");

const pathToContainer2 = new Map();
const paths = [".changeset/smooth-adults-tease.md", "packages/src/utils/create-use-external-events.ts"];
for (const p of paths) {
    const wrapper = findWrapperDivForPath(p, diffListParent);
    if (wrapper) {
        pathToContainer2.set(p, wrapper);
    }
}

console.log("pathToContainer size:", pathToContainer2.size);

// Apply order: put the ts file first
const aiOrder = ["packages/src/utils/create-use-external-events.ts", ".changeset/smooth-adults-tease.md"];
applyOrder(aiOrder, pathToContainer2);

const gp = document.getElementById("gp");
const gpKids = Array.from(gp.children);

// First wrapper should contain the ts file
const firstHas = gpKids[0].textContent.includes("create-use-external-events.ts");
const secondHas = gpKids[1].textContent.includes("smooth-adults-tease.md");
const thirdIsSvg = gpKids[2].tagName.toLowerCase() === "svg";

if (firstHas && secondHas && thirdIsSvg) {
    console.log("SUCCESS: Test 2 passed.\n");
} else {
    console.error("FAILURE: Test 2 failed.");
    console.error("  First contains ts?:", firstHas, gpKids[0].textContent.substring(0, 80));
    console.error("  Second contains md?:", secondHas, gpKids[1].textContent.substring(0, 80));
    console.error("  Third is svg?:", thirdIsSvg);
    process.exit(1);
}


// ═══════════════════════════════════════
// TEST 3: extractPathFromLink dedup
// ═══════════════════════════════════════
console.log("=== TEST 3: Path Dedup ===");

const dom3 = new JSDOM(`<!DOCTYPE html>
<body>
  <div id="sidebar">
    <a href="#diff-abc" title="smooth-adults-tease.md">smooth-adults-tease.md</a>
    <a href="#diff-abc"><code>.changeset/smooth-adults-tease.md</code></a>
    <a href="#diff-def" title="create-use-external-events.ts">create-use-external-events.ts</a>
    <a href="#diff-def"><code>packages/src/utils/create-use-external-events.ts</code></a>
  </div>
</body>`);
global.document = dom3.window.document;

const links = Array.from(document.querySelectorAll('a[href^="#diff-"]'));
const hashToPath = new Map();
const pathToTreeLink = new Map();

for (const link of links) {
    const hash = (link.getAttribute("href") || "").slice(1);
    const path = extractPathFromLink(link);
    if (!path) continue;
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

console.log("Unique paths:", Array.from(pathToTreeLink.keys()));
if (pathToTreeLink.size === 2 &&
    pathToTreeLink.has(".changeset/smooth-adults-tease.md") &&
    pathToTreeLink.has("packages/src/utils/create-use-external-events.ts")) {
    console.log("SUCCESS: Test 3 passed - dedup works, 2 unique full paths.\n");
} else {
    console.error("FAILURE: Test 3 failed. Got", pathToTreeLink.size, "paths");
    process.exit(1);
}


console.log("All tests passed!");
