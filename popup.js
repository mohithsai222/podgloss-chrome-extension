// Antigravity Edit - Popup Script

let allDictionary = [];
let savedWords = [];

async function initPopup() {
  const url = chrome.runtime.getURL("data/dictionary.json");
  const res = await fetch(url);
  const baseDict = await res.json();

  const stored = await chrome.storage.local.get([
    "enabled",
    "savedWords",
    "customDictionary",
    "sessionCount"
  ]);

  const custom = Array.isArray(stored.customDictionary) ? stored.customDictionary : [];
  allDictionary = [...custom, ...baseDict];
  savedWords = Array.isArray(stored.savedWords) ? stored.savedWords : [];

  document.getElementById("enableToggle").checked = stored.enabled !== false;
  document.getElementById("dictCount").textContent = allDictionary.length;
  document.getElementById("sessionCount").textContent = stored.sessionCount || 0;
  document.getElementById("savedCount").textContent = savedWords.length;

  populateCategories();
  renderDictionary();
  renderSaved();
  wireEvents();
}

function populateCategories() {
  const select = document.getElementById("categoryFilter");
  const cats = Array.from(new Set(allDictionary.map((d) => d.category || "General"))).sort();
  for (const cat of cats) {
    const opt = document.createElement("option");
    opt.value = cat;
    opt.textContent = cat;
    select.appendChild(opt);
  }
}

function renderDictionary() {
  const q = document.getElementById("searchInput").value.trim().toLowerCase();
  const cat = document.getElementById("categoryFilter").value;
  const list = document.getElementById("dictionaryList");

  const filtered = allDictionary.filter((d) => {
    const matchCat = cat === "all" || (d.category || "General") === cat;
    const matchQ =
      !q ||
      d.term.toLowerCase().includes(q) ||
      d.meaning.toLowerCase().includes(q);
    return matchCat && matchQ;
  });

  list.innerHTML = "";
  if (filtered.length === 0) {
    list.innerHTML = `<div class="hint" style="text-align:center;padding:20px;">No matching terms found.</div>`;
    return;
  }

  for (const entry of filtered.slice(0, 60)) {
    const div = document.createElement("div");
    div.className = "item";
    div.innerHTML = `
      <div class="item-top">
        <span class="item-term">${escapeHtml(entry.term)}</span>
        <span class="item-cat">${escapeHtml(entry.category || "General")}</span>
      </div>
      <p class="item-meaning">${escapeHtml(entry.meaning)}</p>
    `;
    list.appendChild(div);
  }
}

function renderSaved() {
  const list = document.getElementById("savedList");
  list.innerHTML = "";
  if (savedWords.length === 0) {
    list.innerHTML = `<div class="hint" style="text-align:center;padding:20px;">No saved words yet. Click "Save" on any word card while watching YouTube!</div>`;
    return;
  }

  for (const entry of savedWords) {
    const div = document.createElement("div");
    div.className = "item";
    div.innerHTML = `
      <div class="item-top">
        <span class="item-term">${escapeHtml(entry.term)}</span>
        <span class="item-cat">${escapeHtml(entry.category || "General")}</span>
      </div>
      <p class="item-meaning">${escapeHtml(entry.meaning)}</p>
    `;
    list.appendChild(div);
  }
}

function wireEvents() {
  // Tabs
  document.querySelectorAll(".tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab").forEach((t) => t.classList.remove("active"));
      document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
      btn.classList.add("active");
      document.getElementById(`tab-${btn.dataset.tab}`).classList.add("active");
    });
  });

  // Enable toggle
  document.getElementById("enableToggle").addEventListener("change", async (e) => {
    const enabled = e.target.checked;
    await chrome.storage.local.set({ enabled });
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab && tab.id) {
      chrome.tabs.sendMessage(tab.id, { type: "STATE_UPDATED", enabled }).catch(() => {});
    }
  });

  // Search & Filter
  document.getElementById("searchInput").addEventListener("input", renderDictionary);
  document.getElementById("categoryFilter").addEventListener("change", renderDictionary);

  // Export saved words
  document.getElementById("exportBtn").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(savedWords, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "antigravity-edit-saved-words.json";
    a.click();
    URL.revokeObjectURL(url);
  });

  // Add custom term
  document.getElementById("addTermForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const term = document.getElementById("newTerm").value.trim();
    const pos = document.getElementById("newPos").value.trim() || "noun";
    const category = document.getElementById("newCat").value.trim() || "Custom";
    const meaning = document.getElementById("newMeaning").value.trim();
    const example = document.getElementById("newExample").value.trim();

    if (!term || !meaning) return;

    const newEntry = { term, pos, category, meaning, example };
    const stored = await chrome.storage.local.get(["customDictionary"]);
    const custom = Array.isArray(stored.customDictionary) ? stored.customDictionary : [];
    custom.unshift(newEntry);

    await chrome.storage.local.set({ customDictionary: custom });
    allDictionary.unshift(newEntry);
    document.getElementById("dictCount").textContent = allDictionary.length;
    renderDictionary();

    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab && tab.id) {
      chrome.tabs.sendMessage(tab.id, { type: "DICTIONARY_UPDATED" }).catch(() => {});
    }

    document.getElementById("addTermForm").reset();
    const fb = document.getElementById("addFeedback");
    fb.textContent = `Added "${term}" to your dictionary!`;
    setTimeout(() => { fb.textContent = ""; }, 2500);
  });
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

initPopup();
