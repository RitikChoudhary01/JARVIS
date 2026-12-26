const WS_URL = "ws://127.0.0.1:8844/ws/chrome-ext";
let socket = null;
let reconnectTimer = null;
let heartbeatTimer = null;

function connectBridge() {
  if (socket && (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)) {
    return;
  }
  try {
    socket = new WebSocket(WS_URL);
    socket.onopen = () => {
      socket.send(JSON.stringify({ type: "hello", client: "jarvis_chrome_extension", version: "1.2.0" }));
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      // 15s keepalive keeps the MV3 service worker awake while WebSocket is active
      heartbeatTimer = setInterval(() => {
        if (socket && socket.readyState === WebSocket.OPEN) {
          socket.send(JSON.stringify({ type: "ping", ts: Date.now() }));
        }
      }, 15000);
    };
    socket.onmessage = async (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (!msg || !msg.id || !msg.action) return;
      try {
        const result = await handleAction(msg.action, msg.params || {});
        socket.send(JSON.stringify({ id: msg.id, ok: true, result }));
      } catch (err) {
        socket.send(JSON.stringify({ id: msg.id, ok: false, error: String(err && err.message ? err.message : err) }));
      }
    };
    socket.onclose = () => {
      socket = null;
      if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
      scheduleReconnect();
    };
    socket.onerror = () => {
      try { socket && socket.close(); } catch {}
    };
  } catch {
    scheduleReconnect();
  }
}

function scheduleReconnect() {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(connectBridge, 2000);
}

async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (tabs && tabs.length) return tabs[0];
  const anyTabs = await chrome.tabs.query({ active: true });
  if (anyTabs && anyTabs.length) return anyTabs[0];
  throw new Error("No active Chrome tab found.");
}

async function getTargetTab(params) {
  if (params && typeof params.tab_id === "number" && params.tab_id > 0) {
    const tab = await chrome.tabs.get(params.tab_id);
    if (tab) return tab;
    throw new Error(`Target tab ${params.tab_id} not found.`);
  }
  return await getActiveTab();
}

async function execInTab(tabId, func, args = []) {
  const results = await chrome.scripting.executeScript({
    target: { tabId },
    func,
    args,
  });
  return results && results[0] ? results[0].result : null;
}

async function handleAction(action, params) {
  if (action === "get_tabs") {
    const tabs = await chrome.tabs.query({});
    return {
      tabs: tabs.map((t, index) => ({
        index,
        id: t.id,
        title: t.title || "",
        url: t.url || "",
        active: Boolean(t.active),
      })),
    };
  }
  if (action === "new_tab") {
    const isBg = Boolean(params.background);
    const tab = await chrome.tabs.create({ url: params.url || "about:blank", active: !isBg });
    return { id: tab.id, tab_id: tab.id, url: tab.url || params.url || "", background: isBg };
  }
  if (action === "switch_tab") {
    const tabs = await chrome.tabs.query({});
    const target = params.tab_id
      ? tabs.find((t) => t.id === params.tab_id)
      : typeof params.index === "number"
        ? tabs[params.index]
        : tabs.find((t) => (t.title || "").toLowerCase().includes(String(params.query || "").toLowerCase()) || (t.url || "").toLowerCase().includes(String(params.query || "").toLowerCase()));
    if (!target) throw new Error("Matching tab not found.");
    await chrome.tabs.update(target.id, { active: true });
    if (target.windowId && !params.background) await chrome.windows.update(target.windowId, { focused: true });
    return { id: target.id, tab_id: target.id, title: target.title, url: target.url };
  }
  if (action === "close_tab") {
    const tab = params.tab_id ? { id: params.tab_id } : await getActiveTab();
    await chrome.tabs.remove(tab.id);
    return { closed: tab.id, tab_id: tab.id };
  }
  if (action === "navigate") {
    const tab = await getTargetTab(params);
    await chrome.tabs.update(tab.id, { url: params.url });
    return { id: tab.id, tab_id: tab.id, url: params.url };
  }
  if (action === "reload_tab") {
    const tab = await getTargetTab(params);
    await chrome.tabs.reload(tab.id);
    return { id: tab.id, tab_id: tab.id, reloaded: true };
  }
  if (action === "go_back") {
    const tab = await getTargetTab(params);
    await chrome.tabs.goBack(tab.id);
    return { id: tab.id, tab_id: tab.id, back: true };
  }
  if (action === "go_forward") {
    const tab = await getTargetTab(params);
    await chrome.tabs.goForward(tab.id);
    return { id: tab.id, tab_id: tab.id, forward: true };
  }
  if (action === "yt_control") {
    const ytTabs = await chrome.tabs.query({ url: "*://*.youtube.com/*" });
    let ytTab = ytTabs.find((t) => t.active) || ytTabs[0];
    if (!ytTab && params.open_if_missing) {
      ytTab = await chrome.tabs.create({ url: params.url || "https://www.youtube.com", active: true });
      return { ok: true, opened: true, id: ytTab.id, url: ytTab.url };
    }
    if (!ytTab) throw new Error("No open YouTube tab found.");
    if (params.focus !== false) {
      await chrome.tabs.update(ytTab.id, { active: true });
      if (ytTab.windowId) await chrome.windows.update(ytTab.windowId, { focused: true });
    }
    return await execInTab(ytTab.id, (cmd, val) => {
      const video = document.querySelector("video");
      const snap = () => video ? {
        title: document.title,
        url: location.href,
        paused: video.paused,
        muted: video.muted,
        volume: Math.round((video.volume || 0) * 100),
        current_time_s: Math.round(video.currentTime || 0),
        duration_s: Math.round(video.duration || 0),
        playback_rate: video.playbackRate || 1,
      } : { title: document.title, url: location.href, has_video: false };

      if (cmd === "get_state") return { ok: true, ...snap() };
      if (cmd === "click_result") {
        const idx = Math.max(0, Number(val || 1) - 1);
        const items = Array.from(document.querySelectorAll("ytd-video-renderer a#video-title, ytd-rich-item-renderer a#video-title-link"));
        const target = items[idx];
        if (!target) return { ok: false, error: "No YouTube video card found on page." };
        target.scrollIntoView({ block: "center", behavior: "instant" });
        target.click();
        return { ok: true, clicked_title: (target.innerText || target.title || "").trim(), href: target.href };
      }
      if (!video) return { ok: false, error: "No HTML5 video element active on YouTube tab." };
      if (cmd === "play") { video.play(); }
      else if (cmd === "pause") { video.pause(); }
      else if (cmd === "play_pause") { video.paused ? video.play() : video.pause(); }
      else if (cmd === "mute") { video.muted = true; }
      else if (cmd === "unmute") { video.muted = false; }
      else if (cmd === "mute_toggle") { video.muted = !video.muted; }
      else if (cmd === "seek_delta") { video.currentTime = Math.max(0, (video.currentTime || 0) + Number(val || 10)); }
      else if (cmd === "seek_to") { video.currentTime = Math.max(0, Number(val || 0)); }
      else if (cmd === "set_volume") { video.volume = Math.max(0, Math.min(1, Number(val || 50) / 100)); }
      else if (cmd === "set_speed") { video.playbackRate = Math.max(0.25, Math.min(4, Number(val || 1))); }
      else if (cmd === "next") { document.querySelector(".ytp-next-button")?.click(); }
      else if (cmd === "previous") { history.back(); }
      else if (cmd === "fullscreen") { document.querySelector(".ytp-fullscreen-button")?.click(); }
      else if (cmd === "captions") { document.querySelector(".ytp-subtitles-button")?.click(); }
      else if (cmd === "theater") { document.querySelector(".ytp-size-button")?.click(); }
      else return { ok: false, error: `Unknown yt_control command: ${cmd}` };
      return { ok: true, command: cmd, ...snap() };
    }, [String(params.command || "get_state"), params.value ?? ""]);
  }

  const tab = await getTargetTab(params);
  if (!tab.url || tab.url.startsWith("chrome://") || tab.url.startsWith("edge://")) {
    return { tab_id: tab.id, url: tab.url || "", title: tab.title || "", loading_state: tab.status || "complete", elements: [] };
  }

  if (action === "get_dom_elements") {
    const data = await execInTab(tab.id, (maxEls) => {
      const els = [];
      const nodes = document.querySelectorAll("a, button, input, textarea, select, [role='button'], [role='link'], [role='textbox'], [contenteditable='true']");
      let idx = 1;
      for (const el of nodes) {
        if (els.length >= maxEls) break;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        if (rect.bottom < 0 || rect.top > window.innerHeight + 200) continue;
        const jid = `j${idx++}`;
        el.setAttribute("data-jarvis-id", jid);
        const label = (
          el.getAttribute("aria-label") ||
          el.getAttribute("placeholder") ||
          el.innerText ||
          el.value ||
          el.getAttribute("title") ||
          ""
        ).trim().replace(/\s+/g, " ").slice(0, 80);
        els.push({
          element_id: jid,
          tag: el.tagName.toLowerCase(),
          role: el.getAttribute("role") || el.tagName.toLowerCase(),
          label,
          value: typeof el.value === "string" ? el.value.slice(0, 60) : "",
          rect: { x: Math.round(rect.left), y: Math.round(rect.top), w: Math.round(rect.width), h: Math.round(rect.height) },
        });
      }
      return {
        url: location.href,
        title: document.title,
        loading_state: document.readyState,
        elements: els,
      };
    }, [Number(params.max_elements || 45)]);
    return data;
  }

  if (action === "click_element") {
    return await execInTab(tab.id, (eid) => {
      const el = document.querySelector(`[data-jarvis-id="${eid}"]`);
      if (!el) return { ok: false, error: `Element ${eid} not found (stale DOM)` };
      el.scrollIntoView({ block: "center", behavior: "instant" });
      el.focus();
      el.click();
      return { ok: true, clicked: eid, tag: el.tagName.toLowerCase() };
    }, [String(params.element_id || "")]);
  }

  if (action === "type_element") {
    return await execInTab(tab.id, (eid, text, pressEnter) => {
      const el = document.querySelector(`[data-jarvis-id="${eid}"]`);
      if (!el) return { ok: false, error: `Element ${eid} not found (stale DOM)` };
      el.scrollIntoView({ block: "center", behavior: "instant" });
      el.focus();
      if (el.isContentEditable) {
        el.textContent = text;
        el.dispatchEvent(new InputEvent("input", { bubbles: true, data: text }));
      } else {
        const proto = Object.getPrototypeOf(el);
        const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
        if (setter) setter.call(el, text);
        else el.value = text;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      }
      if (pressEnter) {
        el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
        el.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true }));
        if (el.form) el.form.requestSubmit ? el.form.requestSubmit() : el.form.submit();
      }
      return { ok: true, typed: text.length, element_id: eid };
    }, [String(params.element_id || ""), String(params.text || ""), Boolean(params.press_enter)]);
  }

  if (action === "scroll") {
    return await execInTab(tab.id, (dir, amount) => {
      const dy = dir === "up" ? -Math.abs(amount) : Math.abs(amount);
      window.scrollBy({ top: dy, behavior: "instant" });
      return { ok: true, scrollY: window.scrollY };
    }, [String(params.direction || "down"), Number(params.amount || 500)]);
  }

  if (action === "extract_text") {
    return await execInTab(tab.id, (maxChars) => ({
      ok: true,
      url: location.href,
      title: document.title,
      text: (document.body ? document.body.innerText : "").trim().slice(0, maxChars),
    }), [Number(params.max_chars || 6000)]);
  }

  if (action === "click_selector_or_text") {
    return await execInTab(tab.id, (selector, text) => {
      let el = selector ? document.querySelector(selector) : null;
      if (!el && text) {
        const q = text.toLowerCase();
        const nodes = Array.from(document.querySelectorAll("a, button, [role='button'], ytd-video-renderer a#video-title"));
        el = nodes.find((n) => (n.innerText || n.getAttribute("aria-label") || n.getAttribute("title") || "").toLowerCase().includes(q)) || null;
      }
      if (!el) return { ok: false, error: "Matching element not found in page DOM." };
      el.scrollIntoView({ block: "center", behavior: "instant" });
      el.click();
      return { ok: true, label: (el.innerText || el.getAttribute("aria-label") || el.tagName).trim().slice(0, 80) };
    }, [String(params.selector || ""), String(params.text || "")]);
  }

  throw new Error(`Unsupported Chrome bridge action: ${action}`);
}

connectBridge();
chrome.alarms?.create("jarvis_keepalive", { periodInMinutes: 0.5 });
chrome.alarms?.onAlarm?.addListener(() => connectBridge());
chrome.tabs?.onActivated?.addListener(() => connectBridge());
chrome.tabs?.onUpdated?.addListener((_tabId, info) => { if (info.status === "complete") connectBridge(); });
chrome.windows?.onFocusChanged?.addListener(() => connectBridge());
chrome.runtime.onStartup?.addListener(connectBridge);
chrome.runtime.onInstalled?.addListener(connectBridge);
