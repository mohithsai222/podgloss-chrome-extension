// Antigravity Edit - Background Service Worker

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === "install") {
    chrome.storage.local.set({
      enabled: true,
      autoOpenPanel: true,
      savedWords: [],
      customDictionary: [],
      sessionCount: 0
    });
  }
});

function getStemCandidates(word) {
  const list = [word];
  if (word.endsWith("ies") && word.length > 4) list.push(word.slice(0, -3) + "y");
  if (word.endsWith("es") && word.length > 3) list.push(word.slice(0, -2));
  if (word.endsWith("s") && word.length > 3) list.push(word.slice(0, -1));
  if (word.endsWith("ed") && word.length > 4) {
    list.push(word.slice(0, -2));
    list.push(word.slice(0, -1));
  }
  if (word.endsWith("ing") && word.length > 5) {
    list.push(word.slice(0, -3));
    list.push(word.slice(0, -3) + "e");
  }
  if (word.endsWith("ly") && word.length > 4) list.push(word.slice(0, -2));
  return Array.from(new Set(list));
}

async function fetchFromDictionaryApi(candidate) {
  const res = await fetch(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(candidate)}`);
  if (!res.ok) return null;
  const data = await res.json();
  if (!Array.isArray(data) || data.length === 0) return null;
  const first = data[0];
  const meaningObj = first.meanings?.[0];
  const defObj = meaningObj?.definitions?.[0];
  if (!defObj || !defObj.definition) return null;
  return {
    term: first.word || candidate,
    pos: meaningObj.partOfSpeech || "noun",
    category: "Auto-Learned",
    meaning: defObj.definition,
    example: defObj.example || ""
  };
}

async function lookupAndCacheWord(word) {
  const clean = String(word || "").toLowerCase().trim();
  if (!clean) return null;

  try {
    let entry = null;
    for (const cand of getStemCandidates(clean)) {
      entry = await fetchFromDictionaryApi(cand);
      if (entry) break;
    }
    if (!entry) return null;

    // Save into customDictionary in local storage so it persists in the project
    const stored = await chrome.storage.local.get(["customDictionary"]);
    const custom = Array.isArray(stored.customDictionary) ? stored.customDictionary : [];
    const exists = custom.some((c) => c.term.toLowerCase() === entry.term.toLowerCase());
    if (!exists) {
      custom.unshift(entry);
      if (custom.length > 500) custom.pop();
      await chrome.storage.local.set({ customDictionary: custom });
    }

    return entry;
  } catch (_) {
    return null;
  }
}

// Relay messages between popup, content scripts, and dictionary API
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "GET_STATE") {
    chrome.storage.local.get(
      ["enabled", "autoOpenPanel", "savedWords", "customDictionary", "sessionCount"],
      (data) => {
        sendResponse(data);
      }
    );
    return true;
  }

  if (message.type === "LOOKUP_WORD") {
    lookupAndCacheWord(message.word).then((entry) => {
      sendResponse({ entry });
    });
    return true;
  }
});
