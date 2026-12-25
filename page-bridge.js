// Antigravity Edit - Page Bridge (runs in YouTube MAIN world)
// Captures YouTube's authenticated /api/timedtext responses and player caption tracks

(() => {
  if (window.__agBridgeInstalled) return;
  window.__agBridgeInstalled = true;

  function postToContent(type, payload) {
    window.postMessage({ source: "ag-edit-bridge", type, payload }, "*");
  }

  // 1. Intercept fetch() for /api/timedtext
  const origFetch = window.fetch;
  window.fetch = async function (...args) {
    const response = await origFetch.apply(this, args);
    try {
      const url = typeof args[0] === "string" ? args[0] : args[0]?.url || "";
      if (url.includes("/api/timedtext")) {
        const clone = response.clone();
        const text = await clone.text();
        if (text && text.length > 0) {
          postToContent("TIMEDTEXT_DATA", { url, text });
        }
      }
    } catch (_) {}
    return response;
  };

  // 2. Intercept XMLHttpRequest for /api/timedtext
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.__agUrl = typeof url === "string" ? url : "";
    return origOpen.apply(this, [method, url, ...rest]);
  };

  XMLHttpRequest.prototype.send = function (...args) {
    if (this.__agUrl && this.__agUrl.includes("/api/timedtext")) {
      this.addEventListener("load", function () {
        try {
          if (this.responseText && this.responseText.length > 0) {
            postToContent("TIMEDTEXT_DATA", {
              url: this.__agUrl,
              text: this.responseText
            });
          }
        } catch (_) {}
      });
    }
    return origSend.apply(this, args);
  };

  // 3. Read captionTracks from live #movie_player or ytInitialPlayerResponse
  function sendPlayerTracks() {
    try {
      const player = document.getElementById("movie_player");
      const resp =
        (player && typeof player.getPlayerResponse === "function"
          ? player.getPlayerResponse()
          : null) || window.ytInitialPlayerResponse;

      const tracks = resp?.captions?.playerCaptionsTracklistRenderer?.captionTracks;
      if (Array.isArray(tracks) && tracks.length > 0) {
        postToContent("CAPTION_TRACKS", tracks);
      }
    } catch (_) {}
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window || event.data?.source !== "ag-edit-content") return;
    if (event.data.type === "REQUEST_TRACKS") {
      sendPlayerTracks();
    } else if (event.data.type === "TRIGGER_CC") {
      try {
        const ccBtn = document.querySelector(".ytp-subtitles-button");
        if (ccBtn && ccBtn.getAttribute("aria-pressed") === "false") {
          ccBtn.click();
        }
      } catch (_) {}
    }
  });

  setTimeout(sendPlayerTracks, 1000);
})();
