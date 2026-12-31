(() => {
  let dictionary = {};
  let multiWordKeys = [];
  let settings = {
    enabled: true,
    autoCC: true,
    onlineLookup: true,
    overlayPosition: "top-right"
  };

  let overlayRoot = null;
  let cardsContainer = null;
  let tickerEl = null;
  let captionObserver = null;
  let pollTimer = null;
  let lastCaptionText = "";
  let lastTranscriptIdx = -1;
  let transcriptEvents = []; // [{ startSec, endSec, text }]
  let currentVideoId = "";
  let recentlyShown = new Map(); // wordKey -> timestamp
  let activeCards = []; // up to 3 cards
  let noCaptionTicks = 0;

  const COMMON_WORDS = new Set([
    "about", "actually", "after", "again", "against", "already", "always", "another",
    "anything", "around", "because", "before", "being", "believe", "between", "billion",
    "brother", "business", "called", "cannot", "change", "channel", "children", "coming",
    "company", "completely", "continued", "could", "country", "course", "different",
    "doing", "during", "episode", "especially", "everybody", "everyone", "everything",
    "example", "experience", "feeling", "finally", "first", "follow", "friends", "general",
    "getting", "going", "government", "great", "happened", "happening", "having", "helpful",
    "however", "hundred", "important", "including", "information", "inside", "instead",
    "interesting", "internet", "issues", "keeping", "knowing", "large", "later", "learn",
    "learning", "literally", "little", "looking", "making", "maybe", "meaning", "million",
    "minutes", "moment", "money", "morning", "mostly", "mother", "moving", "natural",
    "needed", "never", "nothing", "number", "numbers", "obviously", "often", "online",
    "opinion", "other", "others", "outside", "people", "percent", "perfect", "person",
    "personal", "playing", "podcast", "podcasts", "point", "possible", "power", "present",
    "president", "pretty", "probably", "problem", "problems", "process", "program",
    "project", "public", "question", "questions", "really", "reason", "reasons", "remember",
    "right", "running", "saying", "second", "seconds", "seeing", "several", "should",
    "showing", "simple", "simply", "since", "situation", "small", "social", "someone",
    "something", "sometimes", "somewhere", "speaking", "special", "started", "starting",
    "still", "story", "stuff", "support", "system", "taking", "talking", "technology",
    "telling", "thank", "thanks", "their", "there", "these", "thing", "things", "think",
    "thinking", "those", "though", "thought", "through", "today", "together", "tomorrow",
    "tonight", "trying", "understand", "understanding", "using", "usually", "video",
    "videos", "wanted", "wanting", "watching", "water", "welcome", "where", "whether",
    "which", "while", "whole", "without", "woman", "women", "wonderful", "working",
    "world", "would", "writing", "years", "yesterday", "young", "youtube", "yourself"
  ]);

  init();

  async function init() {
    await loadAllDictionaries();
    await loadSettings();
    createOrUpdateOverlay();
    setupNavigationListener();
    startWatchingPlayer();
    loadTranscriptForCurrentVideo();

    chrome.runtime.onMessage.addListener((msg) => {
      if (msg.type === "SETTINGS_UPDATED") {
        loadAllDictionaries()
          .then(() => loadSettings())
          .then(() => {
            createOrUpdateOverlay();
            if (settings.enabled) {
              ensureCaptionsEnabled();
            }
          });
      } else if (msg.type === "TRIGGER_DEMO") {
        showDemoCard();
      }
    });
  }

  async function loadAllDictionaries() {
    try {
      const url = chrome.runtime.getURL("dictionary.json");
      const resp = await fetch(url);
      const data = await resp.json();
      const builtIn = data.terms || {};
      const { customDictionary = {} } = await chrome.storage.local.get(["customDictionary"]);
      dictionary = { ...builtIn, ...customDictionary };
      multiWordKeys = Object.keys(dictionary).filter((k) => k.includes(" "));
    } catch (err) {
      console.error("PodHelp: Failed to load dictionary", err);
    }
  }

  async function loadSettings() {
    const stored = await chrome.storage.local.get([
      "enabled",
      "autoCC",
      "onlineLookup",
      "overlayPosition"
    ]);
    settings.enabled = stored.enabled !== false;
    settings.autoCC = stored.autoCC !== false;
    settings.onlineLookup = stored.onlineLookup !== false;
    settings.overlayPosition = stored.overlayPosition || "top-right";
  }

  function getVideoId() {
    return new URLSearchParams(location.search).get("v") || "";
  }

  function setupNavigationListener() {
    window.addEventListener("yt-navigate-finish", () => {
      lastCaptionText = "";
      lastTranscriptIdx = -1;
      transcriptEvents = [];
      noCaptionTicks = 0;
      recentlyShown.clear();
      if (settings.enabled) {
        setTimeout(() => {
          ensureCaptionsEnabled();
          attachCaptionObserver();
          loadTranscriptForCurrentVideo();
        }, 1200);
      }
    });
  }

  function startWatchingPlayer() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(() => {
      if (!location.pathname.startsWith("/watch") || !settings.enabled) {
        if (overlayRoot) overlayRoot.style.display = "none";
        return;
      }

      const vid = getVideoId();
      if (vid && vid !== currentVideoId) {
        currentVideoId = vid;
        lastCaptionText = "";
        lastTranscriptIdx = -1;
        transcriptEvents = [];
        noCaptionTicks = 0;
        loadTranscriptForCurrentVideo();
      }

      if (overlayRoot) overlayRoot.style.display = "flex";
      ensureCaptionsEnabled();
      attachCaptionObserver();

      const liveText = readDomCaptions();
      if (liveText && liveText !== lastCaptionText) {
        lastCaptionText = liveText;
        noCaptionTicks = 0;
        updateTicker(`CC: "${liveText.slice(-52)}"`);
        analyzeCaptionText(liveText);
      } else if (!liveText && transcriptEvents.length > 0) {
        syncFromTranscript();
      } else if (!liveText) {
        noCaptionTicks++;
        if (noCaptionTicks >= 6) {
          updateTicker("Turn on CC (Subtitles) on YouTube player to listen", true);
        }
      }
    }, 800);
  }

  function readDomCaptions() {
    const segments = document.querySelectorAll(
      ".ytp-caption-window-container .ytp-caption-segment"
    );
    if (!segments.length) return "";
    return Array.from(segments)
      .map((s) => s.textContent.trim())
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function ensureCaptionsEnabled() {
    if (!settings.enabled || !settings.autoCC) return;
    if (!location.pathname.startsWith("/watch")) return;
    const ccBtn = document.querySelector(".ytp-subtitles-button");
    if (ccBtn && ccBtn.getAttribute("aria-pressed") === "false") {
      ccBtn.click();
    }
  }

  function attachCaptionObserver() {
    const container = document.querySelector(".ytp-caption-window-container");
    if (!container) return;
    if (container.dataset.podhelpObserved === "true") return;

    container.dataset.podhelpObserved = "true";
    if (captionObserver) captionObserver.disconnect();

    captionObserver = new MutationObserver(() => {
      if (!settings.enabled) return;
      const text = readDomCaptions();
      if (text && text !== lastCaptionText) {
        lastCaptionText = text;
        noCaptionTicks = 0;
        updateTicker(`CC: "${text.slice(-52)}"`);
        analyzeCaptionText(text);
      }
    });

    captionObserver.observe(container, {
      childList: true,
      subtree: true,
      characterData: true
    });
  }

  async function loadTranscriptForCurrentVideo() {
    const vid = getVideoId();
    if (!vid) return;
    try {
      const resp = await fetch(`https://www.youtube.com/watch?v=${encodeURIComponent(vid)}`);
      if (!resp.ok) return;
      const html = await resp.text();
      const match = html.match(/"captionTracks":(\[.*?\])/);
      if (!match) return;

      const tracks = JSON.parse(match[1]);
      if (!Array.isArray(tracks) || tracks.length === 0) return;

      const enTrack =
        tracks.find((t) => t.languageCode === "en" && !t.kind) ||
        tracks.find((t) => t.languageCode?.startsWith("en")) ||
        tracks[0];

      if (!enTrack?.baseUrl) return;
      const tResp = await fetch(`${enTrack.baseUrl}&fmt=json3`);
      if (!tResp.ok) return;
      const tJson = await tResp.json();
      if (!Array.isArray(tJson.events)) return;

      transcriptEvents = tJson.events
        .filter((ev) => Array.isArray(ev.segs))
        .map((ev) => ({
          startSec: (ev.tStartMs || 0) / 1000,
          endSec: ((ev.tStartMs || 0) + (ev.dDurationMs || 4000)) / 1000,
          text: ev.segs.map((s) => s.utf8 || "").join("").replace(/\s+/g, " ").trim()
        }))
        .filter((ev) => ev.text.length > 0);
    } catch {
      // Silently rely on DOM captions if transcript fetch is unavailable
    }
  }

  function syncFromTranscript() {
    const video = document.querySelector("video");
    if (!video || video.paused) return;
    const t = video.currentTime;
    const idx = transcriptEvents.findIndex((ev) => t >= ev.startSec && t <= ev.endSec);
    if (idx !== -1 && idx !== lastTranscriptIdx) {
      lastTranscriptIdx = idx;
      const text = transcriptEvents[idx].text;
      noCaptionTicks = 0;
      updateTicker(`Transcript: "${text.slice(-46)}"`);
      analyzeCaptionText(text);
    }
  }

  async function analyzeCaptionText(text) {
    const lower = text.toLowerCase();

    for (const phrase of multiWordKeys) {
      if (lower.includes(phrase)) {
        triggerTerm(phrase, dictionary[phrase]);
      }
    }

    const words = lower.match(/[a-z]{4,}/g) || [];
    for (const rawWord of words) {
      if (COMMON_WORDS.has(rawWord)) continue;

      const matchedKey = findDictionaryMatch(rawWord);
      if (matchedKey) {
        triggerTerm(matchedKey, dictionary[matchedKey]);
        continue;
      }

      if (
        settings.onlineLookup &&
        rawWord.length >= 7 &&
        !wasRecentlyShown(rawWord)
      ) {
        recentlyShown.set(rawWord, Date.now());
        chrome.runtime.sendMessage({ type: "LOOKUP_WORD", word: rawWord }, (res) => {
          if (res?.ok && res.entry) {
            dictionary[rawWord] = res.entry;
            triggerTerm(rawWord, res.entry, true);
          }
        });
      }
    }
  }

  function findDictionaryMatch(word) {
    if (dictionary[word]) return word;
    const suffixes = ["s", "es", "ed", "d", "ing", "ly", "ies", "ied", "ical"];
    for (const suf of suffixes) {
      if (word.endsWith(suf) && word.length > suf.length + 3) {
        let stem = word.slice(0, -suf.length);
        if (suf === "ies" || suf === "ied") stem += "y";
        if (suf === "ical") stem += "y";
        if (dictionary[stem]) return stem;
      }
    }
    return null;
  }

  function wasRecentlyShown(key) {
    const last = recentlyShown.get(key);
    if (!last) return false;
    return Date.now() - last < 45000;
  }

  function triggerTerm(key, entry, skipCooldown = false) {
    if (!entry) return;
    if (!skipCooldown && wasRecentlyShown(key)) return;
    recentlyShown.set(key, Date.now());
    displayTermCard(key, entry);

    const videoId = getVideoId() || "unknown";
    chrome.runtime.sendMessage({
      type: "SAVE_CAPTURED_WORD",
      payload: {
        key,
        word: entry.word,
        category: entry.category,
        pos: entry.pos,
        meaning: entry.meaning,
        videoId
      }
    });
  }

  function createOrUpdateOverlay() {
    if (!overlayRoot) {
      overlayRoot = document.createElement("div");
      overlayRoot.id = "podhelp-overlay-root";
      overlayRoot.innerHTML = `
        <div class="podhelp-header">
          <div class="podhelp-brand">
            <span class="podhelp-pulse"></span>
            <span class="podhelp-title">PodHelp</span>
            <span class="podhelp-sub">Listening</span>
          </div>
          <button class="podhelp-close" title="Minimize / Expand PodHelp">&times;</button>
        </div>
        <div class="podhelp-cards" id="podhelp-cards">
          <div class="podhelp-idle">Listening to podcast captions for tough words...</div>
        </div>
        <div class="podhelp-ticker" id="podhelp-ticker">Waiting for captions...</div>
      `;
      document.body.appendChild(overlayRoot);
      cardsContainer = overlayRoot.querySelector("#podhelp-cards");
      tickerEl = overlayRoot.querySelector("#podhelp-ticker");

      overlayRoot.querySelector(".podhelp-close").addEventListener("click", () => {
        overlayRoot.classList.toggle("podhelp-minimized");
      });
    }

    overlayRoot.classList.remove("pos-top-right", "pos-side-panel");
    overlayRoot.classList.add(
      settings.overlayPosition === "side-panel" ? "pos-side-panel" : "pos-top-right"
    );

    if (!settings.enabled || !location.pathname.startsWith("/watch")) {
      overlayRoot.style.display = "none";
    } else {
      overlayRoot.style.display = "flex";
    }
  }

  function updateTicker(text, isWarn = false) {
    if (!tickerEl) return;
    tickerEl.textContent = text;
    tickerEl.classList.toggle("is-warn", isWarn);
  }

  function displayTermCard(key, entry) {
    if (!overlayRoot) createOrUpdateOverlay();
    overlayRoot.style.display = "flex";
    overlayRoot.classList.remove("podhelp-minimized");

    activeCards = activeCards.filter((c) => c.key !== key);
    activeCards.unshift({ key, entry });
    activeCards = activeCards.slice(0, 3);

    renderOverlayCards();
  }

  function renderOverlayCards() {
    if (!cardsContainer) return;
    if (activeCards.length === 0) {
      cardsContainer.innerHTML = `<div class="podhelp-idle">Listening to podcast captions for tough words...</div>`;
      return;
    }

    cardsContainer.innerHTML = activeCards
      .map(
        ({ entry }, idx) => `
        <div class="podhelp-card ${idx === 0 ? "is-latest" : ""}">
          <div class="podhelp-card-top">
            <span class="podhelp-word">${escapeHtml(entry.word)}</span>
            <span class="podhelp-badge">${escapeHtml(entry.category || "Term")}</span>
          </div>
          <div class="podhelp-pos">${escapeHtml(entry.pos || "")}</div>
          <div class="podhelp-meaning">${escapeHtml(entry.meaning)}</div>
        </div>`
      )
      .join("");
  }

  function showDemoCard() {
    const sampleKeys = ["epistemology", "cognitive dissonance", "stochastic"];
    const pick = sampleKeys[Math.floor(Math.random() * sampleKeys.length)];
    const entry = dictionary[pick] || {
      word: "Epistemology",
      category: "Philosophy",
      pos: "noun",
      meaning: "The branch of philosophy studying the nature, origin, and limits of human knowledge."
    };
    displayTermCard(pick, entry);
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
})();
