let builtInTerms = {};
let customTerms = {};

document.addEventListener("DOMContentLoaded", async () => {
  await loadBuiltInDictionary();
  await loadStateAndRender();
  setupTabs();
  setupListeners();
  checkActiveTab();
});

async function loadBuiltInDictionary() {
  try {
    const url = chrome.runtime.getURL("dictionary.json");
    const resp = await fetch(url);
    const data = await resp.json();
    builtInTerms = data.terms || {};
  } catch (err) {
    console.error("PodHelp: Failed to load dictionary.json", err);
  }
}

async function loadStateAndRender() {
  const state = await chrome.storage.local.get([
    "enabled",
    "autoCC",
    "onlineLookup",
    "overlayPosition",
    "customDictionary",
    "capturedHistory"
  ]);

  document.getElementById("toggleEnabled").checked = state.enabled !== false;
  document.getElementById("toggleAutoCC").checked = state.autoCC !== false;
  document.getElementById("toggleOnlineLookup").checked = state.onlineLookup !== false;
  document.getElementById("overlayPosition").value = state.overlayPosition || "top-right";

  customTerms = state.customDictionary || {};
  updateDictCount();
  renderRecent(state.capturedHistory || []);
  renderDictionary("");
}

function getMergedDictionary() {
  return { ...builtInTerms, ...customTerms };
}

function updateDictCount() {
  const merged = getMergedDictionary();
  document.getElementById("dictCount").textContent = Object.keys(merged).length;
}

function renderRecent(history) {
  const container = document.getElementById("recentList");
  if (!history || history.length === 0) {
    container.innerHTML = `<div class="empty-state">Play a YouTube podcast with PodHelp ON. Tough words &amp; meanings will appear here and pop up on your video!</div>`;
    return;
  }

  container.innerHTML = history
    .map(
      (item) => `
      <div class="word-card">
        <div class="word-card-top">
          <span class="word-title">${escapeHtml(item.word)}</span>
          <div class="word-meta">
            <span class="pos">${escapeHtml(item.pos || "term")}</span>
            <span class="badge">${escapeHtml(item.category || "Podcast")}</span>
          </div>
        </div>
        <div class="word-meaning">${escapeHtml(item.meaning)}</div>
      </div>`
    )
    .join("");
}

function renderDictionary(query) {
  const container = document.getElementById("dictList");
  const merged = getMergedDictionary();
  const q = query.trim().toLowerCase();

  const entries = Object.values(merged)
    .filter((item) => {
      if (!q) return true;
      return (
        item.word.toLowerCase().includes(q) ||
        item.meaning.toLowerCase().includes(q) ||
        (item.category || "").toLowerCase().includes(q)
      );
    })
    .sort((a, b) => a.word.localeCompare(b.word))
    .slice(0, 80);

  if (entries.length === 0) {
    container.innerHTML = `<div class="empty-state">No matching terms found. Add it above!</div>`;
    return;
  }

  container.innerHTML = entries
    .map(
      (item) => `
      <div class="word-card">
        <div class="word-card-top">
          <span class="word-title">${escapeHtml(item.word)}</span>
          <div class="word-meta">
            <span class="pos">${escapeHtml(item.pos || "")}</span>
            <span class="badge">${escapeHtml(item.category || "General")}</span>
          </div>
        </div>
        <div class="word-meaning">${escapeHtml(item.meaning)}</div>
      </div>`
    )
    .join("");
}

function setupTabs() {
  const tabs = document.querySelectorAll(".tab");
  tabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      tabs.forEach((t) => t.classList.remove("active"));
      document.querySelectorAll(".tab-content").forEach((c) => c.classList.remove("active"));
      tab.classList.add("active");
      document.getElementById(`tab-${tab.dataset.tab}`).classList.add("active");
    });
  });
}

function setupListeners() {
  document.getElementById("toggleEnabled").addEventListener("change", async (e) => {
    await chrome.storage.local.set({ enabled: e.target.checked });
    notifyActiveTab({ type: "SETTINGS_UPDATED" });
    checkActiveTab();
  });

  document.getElementById("toggleAutoCC").addEventListener("change", async (e) => {
    await chrome.storage.local.set({ autoCC: e.target.checked });
    notifyActiveTab({ type: "SETTINGS_UPDATED" });
  });

  document.getElementById("toggleOnlineLookup").addEventListener("change", async (e) => {
    await chrome.storage.local.set({ onlineLookup: e.target.checked });
  });

  document.getElementById("overlayPosition").addEventListener("change", async (e) => {
    await chrome.storage.local.set({ overlayPosition: e.target.value });
    notifyActiveTab({ type: "SETTINGS_UPDATED" });
  });

  document.getElementById("dictSearch").addEventListener("input", (e) => {
    renderDictionary(e.target.value);
  });

  document.getElementById("clearHistoryBtn").addEventListener("click", async () => {
    await chrome.storage.local.set({ capturedHistory: [] });
    renderRecent([]);
  });

  document.getElementById("addWordForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const word = document.getElementById("newWord").value.trim();
    const category = document.getElementById("newCategory").value.trim() || "Custom";
    const pos = document.getElementById("newPos").value.trim() || "term";
    const meaning = document.getElementById("newMeaning").value.trim();
    if (!word || !meaning) return;

    const key = word.toLowerCase();
    customTerms[key] = {
      word: word.charAt(0).toUpperCase() + word.slice(1),
      category,
      pos,
      meaning
    };

    await chrome.storage.local.set({ customDictionary: customTerms });
    updateDictCount();
    renderDictionary(document.getElementById("dictSearch").value);
    notifyActiveTab({ type: "SETTINGS_UPDATED" });
    e.target.reset();
    document.getElementById("newCategory").value = "Custom";
    document.getElementById("newPos").value = "noun";
  });

  document.getElementById("testDemoBtn").addEventListener("click", () => {
    notifyActiveTab({ type: "TRIGGER_DEMO" });
  });

  document.getElementById("exportDictBtn").addEventListener("click", () => {
    const merged = getMergedDictionary();
    const blob = new Blob([JSON.stringify({ terms: merged }, null, 2)], {
      type: "application/json"
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "podhelp-dictionary.json";
    a.click();
    URL.revokeObjectURL(url);
  });
}

async function checkActiveTab() {
  const indicator = document.getElementById("statusIndicator");
  const statusText = document.getElementById("statusText");
  const enabled = document.getElementById("toggleEnabled").checked;

  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.url?.includes("youtube.com/watch")) {
      if (enabled) {
        indicator.classList.add("active");
        statusText.textContent = "Listening on YouTube video";
      } else {
        indicator.classList.remove("active");
        statusText.textContent = "Paused on YouTube";
      }
    } else {
      indicator.classList.remove("active");
      statusText.textContent = "Open a YouTube video to listen";
    }
  } catch {
    statusText.textContent = "Ready";
  }
}

async function notifyActiveTab(message) {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id) {
      chrome.tabs.sendMessage(tab.id, message).catch(() => {});
    }
  } catch {
    // Ignore if tab has no listener
  }
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
