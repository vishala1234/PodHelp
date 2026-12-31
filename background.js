const DEFAULT_SETTINGS = {
  enabled: true,
  autoCC: true,
  onlineLookup: true,
  overlayPosition: "top-right",
  customDictionary: {},
  capturedHistory: []
};

chrome.runtime.onInstalled.addListener(async () => {
  const existing = await chrome.storage.local.get(Object.keys(DEFAULT_SETTINGS));
  const toSet = {};
  for (const [key, val] of Object.entries(DEFAULT_SETTINGS)) {
    if (existing[key] === undefined) {
      toSet[key] = val;
    }
  }
  if (Object.keys(toSet).length > 0) {
    await chrome.storage.local.set(toSet);
  }
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "LOOKUP_WORD") {
    handleOnlineLookup(message.word)
      .then((entry) => sendResponse({ ok: true, entry }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (message.type === "SAVE_CAPTURED_WORD") {
    saveCapturedWord(message.payload)
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
});

async function fetchDictionaryEntry(word) {
  const resp = await fetch(
    `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`
  );
  if (!resp.ok) return null;
  const data = await resp.json();
  if (!Array.isArray(data) || data.length === 0) return null;

  const first = data[0];
  const meaningObj = first.meanings?.[0];
  const defObj = meaningObj?.definitions?.[0];
  if (!defObj?.definition) return null;

  return {
    word: first.word ? first.word.charAt(0).toUpperCase() + first.word.slice(1) : word,
    category: "Auto-Learned",
    pos: meaningObj.partOfSpeech || "term",
    meaning: defObj.definition
  };
}

async function handleOnlineLookup(rawWord) {
  const key = rawWord.toLowerCase().trim();
  if (!key || key.length < 7) return null;

  const { onlineLookup, customDictionary = {} } = await chrome.storage.local.get([
    "onlineLookup",
    "customDictionary"
  ]);

  if (customDictionary[key]) {
    return customDictionary[key];
  }
  if (!onlineLookup) return null;

  let entry = await fetchDictionaryEntry(key);
  if (!entry) {
    const candidates = [];
    if (key.endsWith("ies")) candidates.push(key.slice(0, -3) + "y");
    if (key.endsWith("es")) candidates.push(key.slice(0, -2));
    if (key.endsWith("s")) candidates.push(key.slice(0, -1));
    if (key.endsWith("ed")) candidates.push(key.slice(0, -2), key.slice(0, -1));
    if (key.endsWith("ing")) candidates.push(key.slice(0, -3), key.slice(0, -3) + "e");
    if (key.endsWith("ly")) candidates.push(key.slice(0, -2));

    for (const stem of candidates) {
      if (stem.length >= 5) {
        entry = await fetchDictionaryEntry(stem);
        if (entry) break;
      }
    }
  }

  if (!entry) return null;

  customDictionary[key] = entry;
  await chrome.storage.local.set({ customDictionary });
  return entry;
}

async function saveCapturedWord(payload) {
  const { capturedHistory = [] } = await chrome.storage.local.get(["capturedHistory"]);
  const filtered = capturedHistory.filter(
    (item) => !(item.key === payload.key && item.videoId === payload.videoId)
  );
  filtered.unshift({
    ...payload,
    timestamp: Date.now()
  });
  await chrome.storage.local.set({
    capturedHistory: filtered.slice(0, 100)
  });
}
