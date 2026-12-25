// Antigravity Edit - Content Script for YouTube Podcast Terminology

(() => {
  if (window.__antigravityEditLoaded) return;
  window.__antigravityEditLoaded = true;

  let dictionary = [];
  let phraseEntries = [];
  let wordMap = new Map(); // normalized word -> entry
  let savedSet = new Set();
  let enabled = true;
  let panelVisible = true;
  let floatingMode = false;

  let currentVideoId = null;
  let captionCues = []; // { start, end, text }
  let lastCueIndex = -1;
  let recentTerms = new Map(); // term -> timestamp ms (cooldown)
  let detectedCards = []; // rendered card objects
  let domObserver = null;
  let lastDomCaption = "";
  let domLiveActive = false;
  let speechRecognition = null;
  let micActive = false;
  let ccAutoTriggeredForVideo = null;

  const COOLDOWN_MS = 45000;
  const lookedUpCache = new Map(); // word -> entry | null
  let lastAutoLookupAt = 0;

  const COMMON_WORDS = new Set([
    "something", "everything", "anything", "nothing", "everyone", "everybody",
    "someone", "somebody", "anyone", "anybody", "themselves", "ourselves",
    "yourself", "understand", "understanding", "different", "difference",
    "important", "actually", "basically", "probably", "definitely", "certainly",
    "especially", "because", "through", "between", "together", "continue",
    "considered", "considering", "remember", "question", "questions", "problems",
    "business", "companies", "community", "government", "information", "technology",
    "example", "million", "millions", "billion", "billions", "thousand", "thousands",
    "yesterday", "tomorrow", "sometimes", "always", "never", "really", "around",
    "before", "after", "should", "would", "could", "there", "their", "these",
    "those", "which", "while", "about", "other", "another", "people", "person",
    "talking", "saying", "telling", "making", "taking", "coming", "trying",
    "wanting", "needing", "feeling", "working", "watching", "listening", "happening"
  ]);

  function isCandidateToughWord(word) {
    if (!word || word.length < 7) return false;
    if (COMMON_WORDS.has(word)) return false;
    if (/^\d+$/.test(word) || word.includes("'")) return false;
    return true;
  }

  async function tryAutoLookup(text, currentTimeSec) {
    const now = Date.now();
    if (now - lastAutoLookupAt < 1000) return;

    const tokens = text.toLowerCase().split(/[^a-z]+/).filter(Boolean);
    // Prefer longer words first
    const candidates = tokens
      .filter((t) => isCandidateToughWord(t))
      .sort((a, b) => b.length - a.length);

    for (const tok of candidates) {
      if (lookedUpCache.has(tok) || wordMap.has(tok)) continue;

      lastAutoLookupAt = Date.now();
      lookedUpCache.set(tok, null); // mark in-flight

      try {
        const resp = await chrome.runtime.sendMessage({ type: "LOOKUP_WORD", word: tok });
        if (resp && resp.entry) {
          lookedUpCache.set(tok, resp.entry);
          wordMap.set(resp.entry.term.toLowerCase(), resp.entry);
          wordMap.set(tok, resp.entry);
          addDetectedEntry(resp.entry, currentTimeSec);
          break;
        }
      } catch (_) {}
    }
  }

  // ---------- Inject MAIN-World Page Bridge ----------

  function injectPageBridge() {
    if (document.getElementById("ag-edit-bridge-script")) return;
    const s = document.createElement("script");
    s.id = "ag-edit-bridge-script";
    s.src = chrome.runtime.getURL("content/page-bridge.js");
    (document.head || document.documentElement).appendChild(s);
  }

  // ---------- Dictionary Loading & Indexing ----------

  function normalizeWord(w) {
    return w.toLowerCase().replace(/[^a-z0-9'-]/g, "").trim();
  }

  function buildIndex(entries) {
    dictionary = entries;
    phraseEntries = [];
    wordMap.clear();

    for (const entry of entries) {
      const termLower = entry.term.toLowerCase().trim();
      if (termLower.includes(" ") || termLower.includes("-")) {
        phraseEntries.push({ pattern: termLower, entry });
      }
      const clean = normalizeWord(termLower);
      if (clean && !clean.includes(" ")) {
        wordMap.set(clean, entry);
      }
    }
    // Sort longer phrases first
    phraseEntries.sort((a, b) => b.pattern.length - a.pattern.length);
  }

  async function loadAllData() {
    const url = chrome.runtime.getURL("data/dictionary.json");
    const res = await fetch(url);
    const baseDict = await res.json();

    const stored = await chrome.storage.local.get([
      "enabled",
      "autoOpenPanel",
      "savedWords",
      "customDictionary"
    ]);

    enabled = stored.enabled !== false;
    panelVisible = stored.autoOpenPanel !== false;
    savedSet = new Set((stored.savedWords || []).map((w) => w.term.toLowerCase()));

    const custom = Array.isArray(stored.customDictionary) ? stored.customDictionary : [];
    buildIndex([...custom, ...baseDict]);
  }

  // ---------- Terminology Matching ----------

  function stemCandidates(word) {
    const candidates = [word];
    if (word.endsWith("ies") && word.length > 4) candidates.push(word.slice(0, -3) + "y");
    if (word.endsWith("es") && word.length > 3) candidates.push(word.slice(0, -2));
    if (word.endsWith("s") && word.length > 3) candidates.push(word.slice(0, -1));
    if (word.endsWith("ed") && word.length > 4) {
      candidates.push(word.slice(0, -2));
      candidates.push(word.slice(0, -1));
    }
    if (word.endsWith("ing") && word.length > 5) {
      candidates.push(word.slice(0, -3));
      candidates.push(word.slice(0, -3) + "e");
    }
    if (word.endsWith("ly") && word.length > 4) {
      candidates.push(word.slice(0, -2));
    }
    return candidates;
  }

  function findTermsInText(text) {
    if (!text) return [];
    const lower = text.toLowerCase();
    const found = [];
    const seenInLine = new Set();

    // 1. Multi-word phrases
    for (const { pattern, entry } of phraseEntries) {
      const regex = new RegExp(`\\b${pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
      if (regex.test(lower)) {
        const key = entry.term.toLowerCase();
        if (!seenInLine.has(key)) {
          seenInLine.add(key);
          found.push(entry);
        }
      }
    }

    // 2. Single words
    const tokens = lower.split(/[^a-z0-9'-]+/);
    for (const tok of tokens) {
      if (!tok || tok.length < 4) continue;
      for (const cand of stemCandidates(tok)) {
        const entry = wordMap.get(cand);
        if (entry) {
          const key = entry.term.toLowerCase();
          if (!seenInLine.has(key)) {
            seenInLine.add(key);
            found.push(entry);
          }
          break;
        }
      }
    }
    return found;
  }

  // ---------- UI Panel Creation ----------

  function formatTime(sec) {
    const s = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${m}:${rem.toString().padStart(2, "0")}`;
  }

  function createPanel() {
    if (document.getElementById("ag-edit-panel")) return;

    const panel = document.createElement("div");
    panel.id = "ag-edit-panel";
    panel.innerHTML = `
      <div class="ag-header">
        <div class="ag-brand">
          <span class="ag-logo-dot" id="ag-dot"></span>
          <span class="ag-title">Antigravity Edit</span>
          <span class="ag-status-pill" id="ag-status-pill">Listening</span>
        </div>
        <div class="ag-controls">
          <button class="ag-icon-btn" id="ag-mic-btn" title="Use Microphone fallback">Mic</button>
          <button class="ag-icon-btn" id="ag-float-btn" title="Toggle dock / float">Float</button>
          <button class="ag-icon-btn" id="ag-toggle-btn" title="Pause or resume">Pause</button>
          <button class="ag-icon-btn" id="ag-min-btn" title="Minimize panel">_</button>
        </div>
      </div>
      <div class="ag-ticker">
        <span class="ag-ticker-label">Live</span>
        <span class="ag-ticker-text" id="ag-ticker-text">Waiting for spoken podcast audio/captions...</span>
      </div>
      <div class="ag-search-row">
        <input type="text" class="ag-search-input" id="ag-quick-search" placeholder="Look up any word in dictionary..." />
      </div>
      <div class="ag-feed" id="ag-feed">
        <div class="ag-empty" id="ag-empty-state">
          <strong>Ready for your podcast</strong>
          Play the video and heavy terminology will appear here automatically with clear meanings.
        </div>
      </div>
    `;

    const fab = document.createElement("button");
    fab.id = "ag-edit-fab";
    fab.textContent = "Antigravity Edit";

    document.body.appendChild(fab);
    mountPanel(panel);
    wirePanelEvents(panel, fab);
    updatePanelStateUI();
  }

  function mountPanel(panel) {
    if (floatingMode) {
      panel.classList.add("ag-floating");
      document.body.appendChild(panel);
      return;
    }
    panel.classList.remove("ag-floating");
    const secondary = document.querySelector("#secondary-inner") || document.querySelector("#secondary");
    if (secondary) {
      secondary.prepend(panel);
    } else {
      panel.classList.add("ag-floating");
      document.body.appendChild(panel);
    }
  }

  function wirePanelEvents(panel, fab) {
    document.getElementById("ag-toggle-btn").addEventListener("click", () => {
      enabled = !enabled;
      chrome.storage.local.set({ enabled });
      updatePanelStateUI();
    });

    document.getElementById("ag-float-btn").addEventListener("click", () => {
      floatingMode = !floatingMode;
      mountPanel(panel);
      document.getElementById("ag-float-btn").textContent = floatingMode ? "Dock" : "Float";
    });

    document.getElementById("ag-min-btn").addEventListener("click", () => {
      panelVisible = false;
      updatePanelStateUI();
    });

    fab.addEventListener("click", () => {
      panelVisible = true;
      updatePanelStateUI();
    });

    document.getElementById("ag-mic-btn").addEventListener("click", toggleMicListening);

    const searchInput = document.getElementById("ag-quick-search");
    searchInput.addEventListener("input", (e) => {
      const q = e.target.value.trim().toLowerCase();
      if (!q) {
        renderCards();
        return;
      }
      const matches = dictionary
        .filter((d) => d.term.toLowerCase().includes(q) || d.meaning.toLowerCase().includes(q))
        .slice(0, 8);
      renderSearchResults(matches);
    });
  }

  function updatePanelStateUI() {
    const panel = document.getElementById("ag-edit-panel");
    const fab = document.getElementById("ag-edit-fab");
    const dot = document.getElementById("ag-dot");
    const pill = document.getElementById("ag-status-pill");
    const toggleBtn = document.getElementById("ag-toggle-btn");
    if (!panel || !fab) return;

    if (panelVisible) {
      panel.classList.remove("ag-hidden");
      fab.classList.remove("ag-visible");
    } else {
      panel.classList.add("ag-hidden");
      fab.classList.add("ag-visible");
    }

    if (enabled) {
      dot.classList.add("ag-listening");
      if (micActive) {
        pill.textContent = "Mic Live";
      } else if (captionCues.length > 0) {
        pill.textContent = `Synced (${captionCues.length})`;
      } else if (domLiveActive) {
        pill.textContent = "CC Live";
      } else {
        pill.textContent = "Listening";
      }
      pill.classList.remove("ag-paused");
      toggleBtn.textContent = "Pause";
    } else {
      dot.classList.remove("ag-listening");
      pill.textContent = "Paused";
      pill.classList.add("ag-paused");
      toggleBtn.textContent = "Resume";
    }
  }

  function createCardElement(item) {
    const card = document.createElement("div");
    card.className = "ag-card";
    const isSaved = savedSet.has(item.entry.term.toLowerCase());

    card.innerHTML = `
      <div class="ag-card-top">
        <div class="ag-word-group">
          <span class="ag-word">${escapeHtml(item.entry.term)}</span>
          <span class="ag-pos">${escapeHtml(item.entry.pos || "")}</span>
          <span class="ag-cat">${escapeHtml(item.entry.category || "General")}</span>
        </div>
        <div class="ag-card-actions">
          ${item.time !== null ? `<button class="ag-time-btn" title="Jump to timestamp">${formatTime(item.time)}</button>` : ""}
          <button class="ag-save-btn ${isSaved ? "ag-saved" : ""}">${isSaved ? "Saved" : "Save"}</button>
        </div>
      </div>
      <p class="ag-meaning">${escapeHtml(item.entry.meaning)}</p>
      ${item.entry.example ? `<p class="ag-example">"${escapeHtml(item.entry.example)}"</p>` : ""}
    `;

    const timeBtn = card.querySelector(".ag-time-btn");
    if (timeBtn) {
      timeBtn.addEventListener("click", () => {
        const video = document.querySelector("video");
        if (video) {
          video.currentTime = item.time;
          video.play();
        }
      });
    }

    const saveBtn = card.querySelector(".ag-save-btn");
    saveBtn.addEventListener("click", () => toggleSaveWord(item.entry, saveBtn));

    return card;
  }

  function renderCards() {
    const feed = document.getElementById("ag-feed");
    if (!feed) return;
    feed.innerHTML = "";
    if (detectedCards.length === 0) {
      feed.innerHTML = `
        <div class="ag-empty">
          <strong>Ready for your podcast</strong>
          Play the video and heavy terminology will appear here automatically with clear meanings.
        </div>`;
      return;
    }
    for (const item of detectedCards) {
      feed.appendChild(createCardElement(item));
    }
  }

  function renderSearchResults(matches) {
    const feed = document.getElementById("ag-feed");
    if (!feed) return;
    feed.innerHTML = "";
    if (matches.length === 0) {
      feed.innerHTML = `<div class="ag-empty">No matching terms found in dictionary.</div>`;
      return;
    }
    for (const entry of matches) {
      feed.appendChild(createCardElement({ entry, time: null }));
    }
  }

  async function toggleSaveWord(entry, btn) {
    const key = entry.term.toLowerCase();
    const stored = await chrome.storage.local.get(["savedWords"]);
    let savedWords = stored.savedWords || [];

    if (savedSet.has(key)) {
      savedSet.delete(key);
      savedWords = savedWords.filter((w) => w.term.toLowerCase() !== key);
      btn.classList.remove("ag-saved");
      btn.textContent = "Save";
    } else {
      savedSet.add(key);
      savedWords.unshift(entry);
      btn.classList.add("ag-saved");
      btn.textContent = "Saved";
    }
    await chrome.storage.local.set({ savedWords });
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function addDetectedEntry(entry, currentTimeSec) {
    const now = Date.now();
    const key = entry.term.toLowerCase();
    const prevTime = recentTerms.get(key) || 0;
    if (now - prevTime < COOLDOWN_MS) return false;

    recentTerms.set(key, now);
    detectedCards.unshift({ entry, time: currentTimeSec });
    if (detectedCards.length > 50) detectedCards.pop();

    const searchInput = document.getElementById("ag-quick-search");
    if (!searchInput || !searchInput.value.trim()) {
      renderCards();
    }
    chrome.storage.local.get(["sessionCount"], (d) => {
      chrome.storage.local.set({ sessionCount: (d.sessionCount || 0) + 1 });
    });
    return true;
  }

  function processSpokenText(text, currentTimeSec) {
    if (!enabled || !text) return;
    const ticker = document.getElementById("ag-ticker-text");
    if (ticker) ticker.textContent = text;

    const matches = findTermsInText(text);
    if (matches.length > 0) {
      for (const entry of matches) {
        addDetectedEntry(entry, currentTimeSec);
      }
    } else {
      tryAutoLookup(text, currentTimeSec);
    }
  }

  // ---------- YouTube Caption Track Sync (JSON3 + XML + Bridge) ----------

  function parseTimedTextPayload(text) {
    if (!text) return [];
    const trimmed = text.trim();

    // 1. JSON3 format
    if (trimmed.startsWith("{")) {
      try {
        const capJson = JSON.parse(trimmed);
        if (capJson && Array.isArray(capJson.events)) {
          return capJson.events
            .filter((ev) => Array.isArray(ev.segs) && typeof ev.tStartMs === "number")
            .map((ev) => ({
              start: ev.tStartMs / 1000,
              end: (ev.tStartMs + (ev.dDurationMs || 4000)) / 1000,
              text: ev.segs.map((s) => s.utf8).join("").replace(/\s+/g, " ").trim()
            }))
            .filter((c) => c.text.length > 0);
        }
      } catch (_) {}
    }

    // 2. XML / srv3 format
    try {
      const doc = new DOMParser().parseFromString(trimmed, "text/xml");
      const textNodes = doc.querySelectorAll("text");
      if (textNodes.length > 0) {
        return Array.from(textNodes)
          .map((n) => {
            const start = parseFloat(n.getAttribute("start") || "0");
            const dur = parseFloat(n.getAttribute("dur") || "4");
            const decoded = (n.textContent || "").replace(/\s+/g, " ").trim();
            return { start, end: start + dur, text: decoded };
          })
          .filter((c) => c.text.length > 0);
      }
      const pNodes = doc.querySelectorAll("p[t]");
      if (pNodes.length > 0) {
        return Array.from(pNodes)
          .map((n) => {
            const start = parseFloat(n.getAttribute("t") || "0") / 1000;
            const dur = parseFloat(n.getAttribute("d") || "4000") / 1000;
            const decoded = (n.textContent || "").replace(/\s+/g, " ").trim();
            return { start, end: start + dur, text: decoded };
          })
          .filter((c) => c.text.length > 0);
      }
    } catch (_) {}

    return [];
  }

  async function loadTracksList(tracks) {
    if (!Array.isArray(tracks) || tracks.length === 0 || captionCues.length > 0) return;

    const enTrack =
      tracks.find((t) => t.languageCode === "en" && t.kind !== "asr") ||
      tracks.find((t) => t.languageCode?.startsWith("en")) ||
      tracks[0];

    if (!enTrack || !enTrack.baseUrl) return;

    try {
      const sep = enTrack.baseUrl.includes("?") ? "&" : "?";
      const capRes = await fetch(`${enTrack.baseUrl}${sep}fmt=json3`);
      const body = await capRes.text();
      const parsed = parseTimedTextPayload(body);
      if (parsed.length > 0) {
        captionCues = parsed;
        updatePanelStateUI();
        return;
      }
    } catch (_) {}

    // If direct fetch returned empty (e.g., pot token required), trigger YouTube CC so bridge intercepts it
    triggerYouTubeCCIfNeeded();
  }

  function triggerYouTubeCCIfNeeded() {
    if (captionCues.length > 0 || !currentVideoId) return;
    if (ccAutoTriggeredForVideo === currentVideoId) return;
    ccAutoTriggeredForVideo = currentVideoId;
    window.postMessage({ source: "ag-edit-content", type: "TRIGGER_CC" }, "*");
  }

  async function fetchYouTubeCaptions(videoId) {
    captionCues = [];
    lastCueIndex = -1;
    domLiveActive = false;

    // Ask MAIN-world bridge for player tracks first
    window.postMessage({ source: "ag-edit-content", type: "REQUEST_TRACKS" }, "*");

    // Fallback: after 1.8s, if no cues yet, trigger YouTube CC so bridge captures /api/timedtext
    setTimeout(() => {
      if (currentVideoId === videoId && captionCues.length === 0) {
        triggerYouTubeCCIfNeeded();
      }
    }, 1800);
  }

  function attachVideoTimeListener() {
    const video = document.querySelector("video");
    if (!video || video.__agBound) return;
    video.__agBound = true;

    const syncAtCurrentTime = () => {
      if (!enabled || captionCues.length === 0) return;
      const t = video.currentTime;

      let idx = -1;
      for (let i = 0; i < captionCues.length; i++) {
        if (t >= captionCues[i].start && t <= captionCues[i].end) {
          idx = i;
          break;
        }
      }
      if (idx !== -1 && idx !== lastCueIndex) {
        lastCueIndex = idx;
        processSpokenText(captionCues[idx].text, t);
      }
    };

    video.addEventListener("timeupdate", syncAtCurrentTime);
    video.addEventListener("seeked", () => {
      lastCueIndex = -1;
      syncAtCurrentTime();
    });
  }

  // ---------- Live DOM Caption Observer (Fallback when CC is ON) ----------

  function startDomCaptionObserver() {
    if (domObserver) domObserver.disconnect();
    domObserver = new MutationObserver(() => {
      if (!enabled) return;
      const segments = document.querySelectorAll(".ytp-caption-segment");
      if (!segments || segments.length === 0) return;
      const text = Array.from(segments)
        .map((el) => el.textContent)
        .join(" ")
        .replace(/\s+/g, " ")
        .trim();
      if (text && text !== lastDomCaption) {
        lastDomCaption = text;
        if (!domLiveActive) {
          domLiveActive = true;
          updatePanelStateUI();
        }
        const video = document.querySelector("video");
        processSpokenText(text, video ? video.currentTime : 0);
      }
    });

    domObserver.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true
    });
  }

  // ---------- Optional Microphone Fallback ----------

  function toggleMicListening() {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    const micBtn = document.getElementById("ag-mic-btn");
    if (!SpeechRec) {
      alert("Speech recognition is not supported in this browser.");
      return;
    }

    if (micActive && speechRecognition) {
      micActive = false;
      speechRecognition.stop();
      micBtn.classList.remove("ag-active");
      updatePanelStateUI();
      return;
    }

    speechRecognition = new SpeechRec();
    speechRecognition.continuous = true;
    speechRecognition.interimResults = true;
    speechRecognition.lang = "en-US";

    speechRecognition.onresult = (event) => {
      let transcript = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        transcript += event.results[i][0].transcript + " ";
      }
      const video = document.querySelector("video");
      processSpokenText(transcript.trim(), video ? video.currentTime : 0);
    };

    speechRecognition.onend = () => {
      if (micActive) {
        try { speechRecognition.start(); } catch (_) {}
      }
    };

    micActive = true;
    speechRecognition.start();
    micBtn.classList.add("ag-active");
    updatePanelStateUI();
  }

  // ---------- Navigation & Lifecycle ----------

  function getYouTubeVideoId() {
    if (!location.pathname.startsWith("/watch")) return null;
    return new URLSearchParams(location.search).get("v");
  }

  function handleNavigation() {
    const vid = getYouTubeVideoId();
    const panel = document.getElementById("ag-edit-panel");
    const fab = document.getElementById("ag-edit-fab");

    if (!vid) {
      if (panel) panel.classList.add("ag-hidden");
      if (fab) fab.classList.remove("ag-visible");
      return;
    }

    createPanel();
    if (panel) mountPanel(panel);

    if (vid !== currentVideoId) {
      currentVideoId = vid;
      detectedCards = [];
      recentTerms.clear();
      renderCards();
      fetchYouTubeCaptions(vid);
    }
    attachVideoTimeListener();
    updatePanelStateUI();
  }

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg.type === "STATE_UPDATED") {
      if (typeof msg.enabled === "boolean") enabled = msg.enabled;
      if (typeof msg.panelVisible === "boolean") panelVisible = msg.panelVisible;
      updatePanelStateUI();
    } else if (msg.type === "DICTIONARY_UPDATED") {
      loadAllData();
    }
  });

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.data?.source !== "ag-edit-bridge") return;
    if (event.data.type === "TIMEDTEXT_DATA") {
      const parsed = parseTimedTextPayload(event.data.payload?.text);
      if (parsed.length > 0) {
        captionCues = parsed;
        lastCueIndex = -1;
        updatePanelStateUI();
      }
    } else if (event.data.type === "CAPTION_TRACKS") {
      loadTracksList(event.data.payload);
    }
  });

  async function init() {
    injectPageBridge();
    await loadAllData();
    startDomCaptionObserver();
    handleNavigation();

    window.addEventListener("yt-navigate-finish", () => {
      setTimeout(handleNavigation, 400);
    });

    // Ensure panel mounts if #secondary loads late
    setInterval(() => {
      if (getYouTubeVideoId()) {
        attachVideoTimeListener();
        const panel = document.getElementById("ag-edit-panel");
        if (!panel) handleNavigation();
      }
    }, 2500);
  }

  init();
})();
