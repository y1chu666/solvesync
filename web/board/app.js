"use strict";

const DEFAULT_TITLE = "SolveSync";
const ICON_NORMAL = "/favicon.svg";
// 未读红点图标内联为 data URI，标题状态切换时不产生额外资源请求。
const ICON_UNREAD = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%232563eb'/%3E%3Cpath d='M20 14v38' stroke='%23fff' stroke-width='5' stroke-linecap='round'/%3E%3Cpath d='M24 17h22l-5 8 5 8H24z' fill='%23fff'/%3E%3Ccircle cx='50' cy='14' r='12' fill='%23ef4444' stroke='%23fff' stroke-width='3'/%3E%3C/svg%3E";

const ACTIVITY_PAGE = 20;
const ACTIVITY_WINDOW = ACTIVITY_PAGE * 5;
let olderAvailable = false;
let newerAvailable = false;
let activityRequest;
let activityFrame;
let activityRetry = false;
const tr = window.i18n.t;
const hasNotify = "Notification" in window;

const $ = (id) => document.getElementById(id);

let state = null;
let etag = "";
let es = null;
let sseRetryTimer = 0;
let busy = false;
let sessionActive = false;
let refreshBusy = false;
let refreshAgain = false;

// 未读解出按题目 id 去重，同一题重新打开后再次解出仍只计一条。
const unreadIds = new Set();
let unreadInfo = null;
let tempTitle = "";
let tempTimer = 0;
let seenEventId = 0;
let editingId = 0;
let toastTimer = 0;
let focusWatching = false;
const events = [];
// 记录用户手动折叠的分类，状态刷新重建列表时保持折叠状态。
const collapsedCats = new Set();

/* ---------- 通用工具 ---------- */

function el(tag, props, ...children) {
  const node = document.createElement(tag);
  if (props) {
    for (const key of Object.keys(props)) {
      const value = props[key];
      if (key === "class") node.className = value;
      else if (key === "text") node.textContent = value;
      else if (value === true) node.setAttribute(key, "");
      else if (value !== false && value != null) node.setAttribute(key, value);
    }
  }
  for (const child of children) {
    if (child != null && child !== false) node.append(child);
  }
  return node;
}

let timeFmt, dateFmt;

function formatTime(unixSec) {
  if (!unixSec) return "";
  const date = new Date(unixSec * 1000);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const sameDay = date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate();
  return (sameDay ? timeFmt : dateFmt).format(date);
}

function toast(message) {
  const node = $("toast");
  node.textContent = message;
  node.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove("show"), 3200);
  // 模态对话框位于顶层，全局轻提示会被遮罩盖住，因此在当前打开的对话框内同步显示一份。
  const statusNode = document.querySelector("dialog[open] .set-status");
  if (statusNode) statusNode.textContent = message;
}

/* ---------- 网络请求 ---------- */

const legacyEntry = location.hash.startsWith("#t=") || location.pathname.startsWith("/g/");
if (legacyEntry) history.replaceState(null, "", "/");
let sessionMarker = "";
const sessionChannel = typeof BroadcastChannel === "function" ? new BroadcastChannel("solvesync-member") : null;
if (sessionChannel) sessionChannel.onmessage = () => location.reload();

async function api(method, path, body) {
  const init = { method, credentials: "same-origin", headers: {} };
  if (sessionMarker) init.headers["X-Board-Session"] = sessionMarker;
  if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  try {
    const res = await fetch(path, init);
    if (res.ok && (path === "/api/login" || path === "/api/me")) {
      sessionMarker = res.headers.get("X-Board-Session") || "";
    }
    let data = null;
    if (res.status !== 204) {
      try { data = await res.json(); } catch { /* 非 JSON 响应由状态码分支处理 */ }
    }
    return { status: res.status, data };
  } catch {
    // 网络层失败统一以状态码 0 表示，与 HTTP 错误走同一套提示。
    return { status: 0, data: null };
  }
}

/* ---------- 会话入口 ---------- */

function bindLogin() {
  const input = $("member-token");
  const eye = $("token-eye");
  function reveal(show) {
    input.type = show ? "text" : "password";
    eye.setAttribute("aria-pressed", String(show));
  }
  eye.onpointerdown = event => event.preventDefault();
  eye.onclick = () => {
    input.focus({ preventScroll: true });
    reveal(input.type === "password");
  };
  input.onblur = () => reveal(false);
  addEventListener("blur", () => reveal(false));
  $("member-login").onsubmit = async event => {
    event.preventDefault();
    reveal(false);
    const submit = $("member-submit");
    if (submit.disabled) return;
    submit.disabled = true;
    const result = await api("POST", "/api/login", { token: input.value.trim() });
    submit.disabled = false;
    input.value = "";
    if (result.status === 200 && result.data?.user) {
      sessionChannel?.postMessage("changed");
      enterApp(result.data.user);
      return;
    }
    showGate(result.status === 401 ? "auth.invalidLink" : result.status ? "auth.loginFailed" : "error.network", false);
    input.focus();
  };
}

async function boot() {
  const r = await api("GET", "/api/me");
  const user = r.data && (r.data.user || r.data);
  if (r.status === 200 && user && user.name) {
    enterApp(user);
    return;
  }
  if (r.status === 401) {
    showGate(legacyEntry ? "auth.legacyEntry" : "auth.linkRequired", false);
    return;
  }
  showGate("auth.loginFailed", true);
}

let gateKeys = [];
function showGate(message, retryable) {
  sessionMarker = "";
  gateKeys = [message];
  $("boot").hidden = true;
  $("app").hidden = true;
  $("gate").hidden = false;
  if (["auth.signedOut","auth.expired"].includes(message)) gateKeys.push("auth.linkRequired");
  $("gate-msg").textContent = gateKeys.map(key => tr(key)).join(" · ");
  $("gate-retry").hidden = !retryable;
}

function enterApp(user) {
  $("boot").hidden = true;
  $("gate").hidden = true;
  $("app").hidden = false;
  sessionActive = true;
  applyUser(user);
  renderPerm();
  renderEvents();
  renderTitle();
  watchFocus();
  refreshState();
  connectSSE();
}

function resetSession() {
  sessionActive = false;
  clearTimeout(phaseTimer);
  phase = "";
  state = null;
  etag = "";
  pulses.clear();
  clearTimeout(pulseTimer);
  unreadIds.clear();
  unreadInfo = null;
  seenEventId = 0;
  tempTitle = "";
  clearTimeout(tempTimer);
  events.length = 0;
  olderAvailable = newerAvailable = activityRetry = false;
  activityRequest = null;
  cancelAnimationFrame(activityFrame);
  activityFrame = 0;
  collapsedCats.clear();
  $("progress-count").textContent = "";
  categoryPage = 0;
  $("board").replaceChildren();
  $("member-list").replaceChildren();
  $("activity").replaceChildren();
  $("pending-dialog").close();
  $("pending-btn").hidden = true;
  $("personal-list").replaceChildren();
  $("sort-time").setAttribute("aria-pressed", "true");
  $("sort-category").setAttribute("aria-pressed", "false");
  renderTitle();
}

function sessionLost(message) {
  if (!sessionActive) return;
  closeSSE();
  resetSession();
  const editDialog = $("edit-dialog");
  if (editDialog.open) editDialog.close();
  closeSettings();
  showGate(message || "auth.expired", false);
}

async function onLogout() {
  const result = await api("POST", "/api/logout");
  if (![204, 401].includes(result.status)) return toast(tr("error.network"));
  sessionChannel?.postMessage("changed");
  closeSSE();
  resetSession();
  closeSettings();
  showGate("auth.signedOut", false);
}

function applyUser(user) {
  if (!user) return;
  $("user-name").textContent = user.name || "";
  const captain = user.role === "captain";
  $("user-role").textContent = captain ? tr("team.captain") : tr("team.member");
  $("user-role").className = "role " + (captain ? "role-captain" : "role-member");
}

function isCaptain() {
  return !!(state && state.me && state.me.role === "captain");
}

/* ---------- 状态快照 ---------- */

let pendingRefresh;

function refreshState() {
  if (!pendingRefresh) {
    pendingRefresh = new Promise((resolve, reject) => {
      setTimeout(() => {
        pendingRefresh = null;
        loadState().then(resolve, reject);
      }, 40);
    });
  }
  return pendingRefresh;
}

async function loadState() {
  if (!sessionActive) return;
  if (refreshBusy) {
    refreshAgain = true;
    return;
  }
  refreshBusy = true;
  try {
    do {
      refreshAgain = false;
      await fetchState();
    } while (refreshAgain && sessionActive);
  } finally {
    refreshBusy = false;
  }
}

let phase = "";
let phaseTimer;

function setSchedule(start, end, now) {
  clearTimeout(phaseTimer);
  phase = now < start ? "upcoming" : end && now >= end ? "finished" : "";
  const boundary = now < start ? start : end;
  if (boundary <= now) return;
  const delay = Math.min((boundary - now) * 1000, 2147483647);
  phaseTimer = setTimeout(() => {
    setSchedule(start, end, now + delay / 1000);
    if (state) applyState(state);
    refreshState();
  }, delay);
}

async function fetchState() {
  const marker = sessionMarker;
  const headers = { "X-Board-Session": marker };
  if (etag) headers["If-None-Match"] = etag;
  let res;
  try {
    res = await fetch("/api/state", { credentials: "same-origin", headers });
  } catch {
    toast(tr("error.refresh"));
    return;
  }
  if (!sessionActive || marker !== sessionMarker) return;
  if (res.ok || res.status === 304) {
    const previous = phase;
    setSchedule(...["Start", "End", "Now"].map(key => Number(res.headers.get("X-Contest-" + key))));
    if (state && previous !== phase && res.status === 304) applyState(state);
  }
  if (res.status === 304) return;
  if (res.status === 401) {
    sessionLost();
    return;
  }
  if (!res.ok) {
    toast(tr("error.refresh"));
    return;
  }
  const tag = res.headers.get("ETag");
  if (tag) etag = tag;
  let data;
  try { data = await res.json(); } catch { toast(tr("error.invalidState")); return; }
  if (data && typeof data.version === "number") applyState(data);
}

function applyState(next) {
  if (Array.isArray(next.recent) && (!state || next.recent[0]?.id !== state.recent?.[0]?.id)) {
    const page = next.recent.map(msg => activityEntry(msg, msg.id));
    const first = events.find(item => item.id);
    // 断线期间可能新增整页以上的记录，直接拼接会留下无法滚动补齐的缺口。
    if (first && page.length === ACTIVITY_PAGE && activityOrder(page.at(-1), first) < 0) {
      if ($("activity").scrollTop > 1 || newerAvailable) {
        newerAvailable = true;
        scheduleActivity();
      } else {
        events.length = 0;
        olderAvailable = true;
        mergeActivity(page);
      }
    } else {
      if (!state) olderAvailable = page.length === ACTIVITY_PAGE;
      mergeActivity(page);
    }
  }
  const prior = state;
  state = next;
  updatePending(prior);
  if (state.me) applyUser(state.me);
  renderBoard();
  renderAdmin();
  renderTitle();
}

function updatePending(prior) {
  const items = state.pending || [];
  $("pending-btn").hidden = !items.length;
  $("pending-count").textContent = String(items.length);
  if (!items.length) {
    $("pending-dialog").close();
    return;
  }
  if (prior) {
    const seen = new Map((prior.pending || []).map(item => [item.id, item.solvedAt]));
    for (const item of items) {
      if (seen.get(item.id) === item.solvedAt) continue;
      const status = tr(item.solvedAt ? "challenge.solved" : "pending.working");
      const text = [item.by, item.category, item.title, status].filter(Boolean).join(" · ");
      toast(tr("pending.title") + " · " + text);
      sysNotify(tr("pending.title"), text, "pending-" + item.id);
    }
  }
  if ($("pending-dialog").open) renderPending();
}

function renderPending() {
  const list = $("pending-list");
  const active = list.querySelector("select");
  const previous = active?.value;
  const activeId = active?.dataset.id;
  list.replaceChildren();
  for (const item of state.pending || []) {
    const label = [item.category, item.title].filter(Boolean).join(" / ");
    const badge = el("small", {
      class: item.solvedAt ? "pending-solved" : "pending-working",
      text: tr(item.solvedAt ? "challenge.solved" : "pending.working"),
    });
    const row = el("article", { class: "pending-item" },
      el("div", { class: "settings-head" }, el("strong", { text: label }), badge),
      el("p", { class: "hint", text: item.by + " · " + formatTime(item.solvedAt || item.started) }));
    const actions = el("div", { class: "set-row" });
    const choose = el("button", { class: "btn btn-sm", text: tr("pending.choose") });
    choose.disabled = !state.challenges?.length;
    actions.append(choose);
    const expand = (selected) => {
      const existing = list.querySelector(".pending-picker");
      if (existing) {
        existing.previousElementSibling.hidden = false;
        existing.remove();
      }
      const select = el("select", { "aria-label": tr("pending.choose") + " · " + label, "data-id": item.id });
      select.append(new Option(tr("pending.choose"), ""));
      for (const task of state.challenges || []) {
        const suffix = task.solvedBy ? " · " + tr("challenge.solved") + " · " + task.solvedBy : "";
        select.append(new Option(task.category + " / " + task.title + suffix, task.id));
      }
      select.value = selected || "";
      const link = el("button", { class: "btn btn-sm btn-primary", text: tr("pending.link") });
      link.disabled = !select.value;
      select.onchange = () => { link.disabled = !select.value; };
      link.onclick = () => {
        if (select.value) mutate("POST", "/api/pending", { id: item.id, challengeId: Number(select.value) });
      };
      choose.hidden = true;
      choose.after(el("div", { class: "pending-picker" }, select, link));
    };
    choose.onclick = () => {
      expand("");
      actions.querySelector("select").focus();
    };
    if (String(item.id) === activeId && !choose.disabled) expand(previous);
    if (isCaptain()) {
      const remove = el("button", { class: "btn btn-sm btn-danger", text: tr("common.delete") });
      remove.onclick = () => {
        if (window.confirm(tr("pending.delete", label))) mutate("DELETE", "/api/pending", { id: item.id });
      };
      actions.append(remove);
    }
    if (!phase) row.append(actions);
    list.append(row);
  }
}

function handleError(r) {
  const code = r.data && r.data.error;
  if (r.status === 401) {
    sessionLost();
    return;
  }
  if (r.status === 409 && code === "version_conflict") {
    if (r.data && r.data.state) {
      applyState(r.data.state);
    } else {
      refreshState();
    }
    toast(tr("connection.updated"));
    return;
  }
  if (r.status === 409 && code === "duplicate") {
    toast(tr("challenge.duplicate"));
    refreshState();
    return;
  }
  if (r.status === 400 && code === "solved") {
    toast(tr("challenge.alreadySolved"));
    refreshState();
    return;
  }
  if (r.status === 400 && code === "imported") {
    toast(tr("challenge.readOnly"));
    refreshState();
    return;
  }
  if (r.status === 400) {
    toast(tr("error.invalidInput"));
    refreshState();
    return;
  }
  if (r.status === 403) {
    toast(tr("error.forbidden"));
    refreshState();
    return;
  }
  if (r.status === 404) {
    toast(tr("challenge.notFound"));
    refreshState();
    return;
  }
  if (r.status === 0) {
    toast(tr("error.network"));
    return;
  }
  toast(tr("error.failed") + " (" + r.status + ")");
  refreshState();
}

async function mutate(method, path, extra) {
  if (busy || !state) return false;
  busy = true;
  document.body.classList.add("busy");
  try {
    const body = Object.assign({ baseVersion: state.version }, extra || {});
    const r = await api(method, path, body);
    if (r.status === 200 || r.status === 201) {
      await refreshState();
      return true;
    }
    handleError(r);
    return false;
  } finally {
    busy = false;
    document.body.classList.remove("busy");
  }
}

/* ---------- 实时通道 ---------- */

function setConn(kind) {
  $("conn").dataset.state = kind;
  $("conn-text").textContent = kind === "ok"
    ? tr("connection.connected")
    : kind === "retry"
      ? tr("connection.reconnecting")
      : tr("connection.disconnected");
}

let onlineMembers = null;
let reportedPermission = "";

function notificationAccess() {
  if (!hasNotify) return "off";
  return Notification.permission === "granted" ? "on" : "off";
}

function syncPermission() {
  if (!es || reportedPermission === notificationAccess()) return;
  closeSSE();
  connectSSE();
}

window.addEventListener("focus", syncPermission);
document.addEventListener("visibilitychange", syncPermission);
navigator.permissions?.query({ name: "notifications" }).then(status => {
  status.onchange = syncPermission;
}).catch(() => {});

function connectSSE() {
  if (es || !sessionActive) return;
  reportedPermission = notificationAccess();
  es = new EventSource("/api/events?notify=" + reportedPermission);
  es.addEventListener("expired", event => {
    if (event.target === es) sessionLost();
  });
  es.addEventListener("presence", event => {
    if (event.target !== es) return;
    onlineMembers = new Map(Object.entries(JSON.parse(event.data)));
    if (isCaptain()) renderMembers();
  });
  es.onopen = () => {
    clearTimeout(sseRetryTimer);
    setConn("ok");
    refreshState();
  };
  es.onerror = event => {
    if (event.target !== es) return;
    onlineMembers = null;
    if (isCaptain()) renderMembers();
    if (!es) return;
    if (es.readyState === EventSource.CLOSED) {
      // 服务端短暂不可用会令 EventSource 进入 CLOSED 且不再自动重连，延时重建以恢复实时通道。
      setConn("closed");
      closeSSE();
      refreshState();
      clearTimeout(sseRetryTimer);
      sseRetryTimer = setTimeout(() => {
        if (sessionActive) connectSSE();
      }, 5000);
    } else {
      setConn("retry");
    }
  };
  es.onmessage = onServerEvent;
}

function closeSSE() {
  clearTimeout(sseRetryTimer);
  if (!es) return;
  es.onopen = null;
  es.onerror = null;
  es.onmessage = null;
  onlineMembers = null;
  es.close();
  es = null;
}

function onServerEvent(e) {
  let msg;
  try { msg = JSON.parse(e.data); } catch { return; }
  if (!msg || typeof msg !== "object") return;
  const id = Number(e.lastEventId) || Number(msg.id) || 0;
  const type = msg.type;

  if (type === "solved") {
    // 测试推送复用 solved 类型，id 固定为 0，不参与去重与未读计数。
    const isTest = msg.test === true;
    if (!isTest) {
      const lastSeen = seenEventId;
      if (id <= lastSeen) return;
      seenEventId = id;
    }
    if (!isTest) queuePulse(msg);
    pushEvent(msg, isTest ? 0 : id);
    sysNotify((isTest ? "[" + tr("common.test") + "] " : "") + tr("challenge.solved"),
      isTest ? tr("notification.test") : [msg.by, msg.category, msg.title].filter(Boolean).join(" · "), "challenge-" + msg.challengeId);
    if (isTest) {
      clearTimeout(tempTimer);
      tempTitle = tr("notification.test") + " · " + DEFAULT_TITLE;
      renderTitle();
      return;
    }
    if (!state || !state.me || msg.by !== state.me.name) {
      unreadIds.add(msg.challengeId);
      unreadInfo = { type, category: msg.category || "", title: msg.title || "" };
      renderTitle();
    }
    refreshState();
    return;
  }

  if (type === "reopened") {
    if (id <= seenEventId) return;
    seenEventId = id;
    queuePulse(msg);
    pushEvent(msg, id);
    sysNotify(tr("challenge.reopened"), [msg.by, msg.category, msg.title].join(" · "), "challenge-" + msg.challengeId);
    if (document.hidden || !document.hasFocus()) {
      unreadIds.add(msg.challengeId);
      unreadInfo = { type, category: msg.category || "", title: msg.title || "" };
      renderTitle();
    }
    refreshState();
  } else if (type === "update") {
    refreshState();
  }
}

const PULSE_DURATION = 5000;
const pulses = new Map();
let pulseTimer;

function queuePulse(msg) {
  const key = String(msg.challengeId);
  pulses.delete(key);
  pulses.set(key, { id: String(msg.id), type: msg.type, start: null });
  if (pulses.size > 100) pulses.delete(pulses.keys().next().value);
  paintPulses();
}

function paintPulses() {
  if (!pulses.size || document.hidden || !document.hasFocus()) return;
  const now = performance.now();
  let delay = PULSE_DURATION;
  const targets = new Map();
  for (const [key, pulse] of pulses) {
    pulse.start ??= now;
    const remaining = PULSE_DURATION - (now - pulse.start);
    if (remaining <= 0) {
      pulses.delete(key);
      continue;
    }
    delay = Math.min(delay, remaining);
    const card = document.querySelector(`[data-pulse-card="${key}"]`);
    const activity = document.querySelector(`[data-pulse-event="${pulse.id}"]`);
    if (activity) targets.set(activity, pulse);
    if (card && card.classList.contains("is-solved") === (pulse.type === "solved")) {
      targets.set(card, pulse);
    }
  }
  for (const node of document.querySelectorAll("[data-pulsing]")) {
    if (targets.get(node)?.id !== node.dataset.pulsing) {
      delete node.dataset.pulsing;
      delete node.dataset.pulseType;
      node.style.removeProperty("--pulse-delay");
    }
  }
  for (const [node, pulse] of targets) {
    if (node.dataset.pulsing === pulse.id) continue;
    node.style.setProperty("--pulse-delay", (pulse.start - now) + "ms");
    node.dataset.pulseType = pulse.type;
    node.dataset.pulsing = pulse.id;
  }
  clearTimeout(pulseTimer);
  if (pulses.size) pulseTimer = setTimeout(paintPulses, Math.ceil(delay));
}

window.addEventListener("focus", paintPulses);
document.addEventListener("visibilitychange", paintPulses);

function activityEntry(msg, id) {
  return {
    id,
    at: msg.at ?? Math.floor(Date.now() / 1000),
    actor: msg.by, test: msg.test,
    pulseId: msg.id,
    solved: msg.type === "solved",
    challenge: [msg.category, msg.title].filter(Boolean).join(" / "),
  };
}

function activityOrder(a, b) {
  return b.at - a.at || b.id - a.id;
}

function activityAnchor() {
  const list = $("activity");
  const top = list.getBoundingClientRect().top;
  for (const row of list.querySelectorAll(".activity-item")) {
    const rect = row.getBoundingClientRect();
    if (rect.bottom > top) return { id: row.dataset.eventId, offset: rect.top - top };
  }
}

// 保留当前可见行的位置，支持题名换行导致的不同记录高度。
function mergeActivity(incoming, direction = "live") {
  const list = $("activity");
  const anchor = list.scrollTop > 1 || direction === "newer" ? activityAnchor() : null;
  const ids = new Set(events.map(item => item.id));
  const first = events.find(item => item.id);
  const last = events.findLast(item => item.id);
  let changed = false;
  for (const item of incoming) {
    if (ids.has(item.id)) continue;
    if (direction === "live" && first && last) {
      if (newerAvailable && activityOrder(item, first) < 0) continue;
      if (olderAvailable && activityOrder(item, last) > 0) continue;
    }
    ids.add(item.id);
    events.push(item);
    changed = true;
  }
  if (!changed) return;
  events.sort(activityOrder);
  if (events.length > ACTIVITY_WINDOW) {
    const index = anchor ? events.findIndex(item => String(item.id) === anchor.id) : 0;
    if (direction === "older" || (direction === "live" && index > ACTIVITY_WINDOW / 2)) {
      events.splice(0, events.length - ACTIVITY_WINDOW);
      newerAvailable = true;
    } else {
      events.length = ACTIVITY_WINDOW;
      olderAvailable = true;
    }
  }
  renderEvents(anchor);
  scheduleActivity();
}

function pushEvent(msg, id) {
  if (!id) {
    const index = events.findIndex(item => item.test);
    if (index >= 0) events.splice(index, 1);
  }
  mergeActivity([activityEntry(msg, id)]);
}

function scheduleActivity() {
  if (activityFrame || activityRequest || activityRetry || !sessionActive) return;
  activityFrame = requestAnimationFrame(() => {
    activityFrame = 0;
    const list = $("activity");
    if (!list.clientHeight || !sessionActive) return;
    if (newerAvailable && list.scrollTop < 100) loadActivity("newer");
    else if (olderAvailable && list.scrollHeight - list.scrollTop - list.clientHeight < 100) loadActivity("older");
  });
}

async function loadActivity(direction) {
  const older = direction === "older";
  const edge = older ? events.findLast(item => item.id) : events.find(item => item.id);
  if (!edge || activityRequest) return;
  const request = {};
  activityRequest = request;
  const result = await api("GET", "/api/activity?" + new URLSearchParams({ direction, at: edge.at, id: edge.id }));
  if (activityRequest !== request) return;
  activityRequest = null;
  if (result.status === 401) return sessionLost();
  if (result.status !== 200 || !Array.isArray(result.data)) {
    activityRetry = true;
    const retry = el("button", { class: "btn btn-sm", text: tr("common.retry") });
    retry.onclick = () => {
      activityRetry = false;
      retry.remove();
      loadActivity(direction);
    };
    $("activity")[older ? "append" : "prepend"](retry);
    return;
  }
  const current = older ? events.findLast(item => item.id) : events.find(item => item.id);
  if (current !== edge) return scheduleActivity();
  if (older) olderAvailable = result.data.length === ACTIVITY_PAGE;
  else newerAvailable = result.data.length === ACTIVITY_PAGE;
  mergeActivity(result.data.map(msg => activityEntry(msg, msg.id)), direction);
  scheduleActivity();
}

$("activity").addEventListener("scroll", scheduleActivity, { passive: true });
new ResizeObserver(scheduleActivity).observe($("activity"));

function eventRow(ev) {
  return el("li", { "data-event-id": ev.id, "data-pulse-event": ev.pulseId, class: "activity-item" },
    el("time", { class: "activity-time", text: formatTime(ev.at) }),
    el("span", { class: "activity-text" },
      el("strong", { text: ev.test ? tr("common.test") : ev.actor || tr("team.unknownMember") }), " ",
      el("b", { class: ev.solved ? "action-solve" : "action-restore",
        text: ev.solved ? tr("activity.solved") : tr("activity.reopened") }), " ",
      el("span", { class: "event-title", text: ev.test ? tr("notification.test") : ev.challenge })));
}

function renderEvents(anchor = activityAnchor()) {
  activityRetry = false;
  if (pulses.size) requestAnimationFrame(paintPulses);
  const list = $("activity");
  list.replaceChildren();
  if (!events.length) {
    list.append(el("li", { class: "activity-empty", text: tr("activity.empty") }));
    return;
  }
  for (const ev of events) list.append(eventRow(ev));
  if (anchor) {
    const row = list.querySelector('[data-event-id="' + anchor.id + '"]');
    if (row) list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top - anchor.offset;
  } else list.scrollTop = 0;
}

/* ---------- 系统通知与标题 ---------- */

function sysNotify(title, body, tag) {
  if (!hasNotify || Notification.permission !== "granted") return;
  try {
    new Notification(title, { body, tag });
  } catch {
    // 部分移动端浏览器禁止页面直接构造 Notification，此处按无系统通知处理。
  }
}

function renderPerm() {
  const text = $("perm-text");
  const btn = $("perm-btn");
  if (!hasNotify) {
    text.className = "perm-text perm-denied";
    text.textContent = tr("notification.unsupported");
    btn.hidden = true;
    return;
  }
  const permission = Notification.permission;
  text.className = "perm-text perm-" + permission;
  if (permission === "granted") {
    text.textContent = tr("notification.enabled");
    btn.hidden = true;
  } else if (permission === "denied") {
    text.textContent = tr("notification.allowHint");
    btn.textContent = tr("notification.retry");
    btn.hidden = false;
  } else {
    text.textContent = tr("notification.off");
    btn.textContent = tr("notification.enable");
    btn.hidden = false;
  }
}

async function requestPerm() {
  if (!hasNotify) return;
  const btn = $("perm-btn");
  if (btn.disabled) return;
  if (Notification.permission === "granted") {
    renderPerm();
    return;
  }
  btn.disabled = true;
  try {
    const result = await Notification.requestPermission();
    if (result === "granted") toast(tr("notification.granted"));
    if (result === "denied") toast(tr("notification.allowHint"));
  } catch {
    toast(tr("notification.failed"));
  } finally {
    syncPermission();
    btn.disabled = false;
    renderPerm();
  }
}

function renderTitle() {
  let title = DEFAULT_TITLE;
  if (tempTitle) {
    title = tempTitle;
  } else if (unreadIds.size === 1 && unreadInfo) {
    title = unreadInfo.type === "reopened"
      ? [tr("challenge.reopened"), unreadInfo.category, unreadInfo.title, DEFAULT_TITLE].join(" · ")
      : [tr("challenge.solved"), unreadInfo.category, unreadInfo.title, DEFAULT_TITLE].join(" · ");
  } else if (unreadIds.size >= 2) {
    title = tr("challenge.updatedCount", unreadIds.size) + " · " + DEFAULT_TITLE;
  }
  document.title = title;
  const icon = unreadIds.size > 0 ? ICON_UNREAD : ICON_NORMAL;
  const link = document.querySelector('link[rel="icon"]');
  if (link && link.getAttribute("href") !== icon) link.setAttribute("href", icon);
}

function watchFocus() {
  if (focusWatching) return;
  focusWatching = true;
  window.addEventListener("focus", () => onPageVisible(false));
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") onPageVisible(true);
  });
}

function onPageVisible(fromVisibility) {
  let changed = false;
  if (unreadIds.size > 0) {
    unreadIds.clear();
    unreadInfo = null;
    changed = true;
  }
  if (tempTitle) {
    tempTitle = "";
    clearTimeout(tempTimer);
    changed = true;
  }
  if (changed) renderTitle();
  if (fromVisibility) refreshState();
}

function onSelfTest() {
  sysNotify(tr("common.test"), tr("notification.test"), "local-test");
  clearTimeout(tempTimer);
  tempTitle = tr("notification.test") + " · " + DEFAULT_TITLE;
  tempTimer = setTimeout(() => {
    tempTitle = "";
    renderTitle();
  }, 4000);
  renderTitle();
}

/* ---------- 设置面板 ---------- */

const settingsDismiss = bindDismiss($("settings-dialog"));
const editDismiss = bindDismiss($("edit-dialog"));

let linkRequest = 0;

async function loadPersonalLink() {
  const request = ++linkRequest;
  const result = await api("POST", "/api/mcp-link", {});
  if (request !== linkRequest || !$("settings-dialog").open || !result.data?.path) return;
  $("personal-url").value = location.origin + result.data.path;
  $("personal-mcp").hidden = false;
}

async function copyPersonalLink(json) {
  const url = $("personal-url").value;
  if (!url) return;
  try {
    await navigator.clipboard.writeText(json ? JSON.stringify({ type: "http", url }, null, 2) : url);
    toast(tr("common.copied"));
  } catch {
    $("personal-url").select();
    toast(tr("error.failed"));
  }
}

function openSettings() {
  const captain = isCaptain();
  $("broadcast-block").hidden = !captain || !!phase;
  $("admin-block").hidden = !captain;
  $("set-status").textContent = "";
  renderPerm();
  const dialog = $("settings-dialog");
  if (!dialog.open) {
    settingsDismiss.capture();
    dialog.showModal();
    if (phase !== "finished") loadPersonalLink();
  }
}

function closeSettings() {
  const dialog = $("settings-dialog");
  if (dialog.open) dialog.close();
}

async function onBroadcastTest() {
  if (busy || !state) return;
  busy = true;
  document.body.classList.add("busy");
  try {
    const r = await api("POST", "/api/test/broadcast", {});
    if (r.status === 200 && r.data) {
      toast(tr("notification.deliveryCount", r.data.delivered));
    } else {
      handleError(r);
    }
  } finally {
    busy = false;
    document.body.classList.remove("busy");
  }
}

/* ---------- 题目列表渲染 ---------- */

function renderPersonal() {
  if (!state?.me) return;
  const list = $("personal-list");
  const grouped = $("sort-category").getAttribute("aria-pressed") === "true";
  const order = new Map();
  const rows = [];
  for (const ch of state.challenges || []) {
    if (!order.has(ch.category)) order.set(ch.category, order.size);
    if (ch.status === "solved" && ch.solvedBy === state.me.name) rows.push(ch);
  }
  rows.sort((a, b) => (grouped && order.get(a.category) - order.get(b.category))
    || b.solvedAt - a.solvedAt || b.id - a.id);
  $("personal-count").textContent = tr("challenge.count", rows.length);
  const content = document.createDocumentFragment();
  for (const ch of rows) {
    const tag = el("span", { text: ch.category, title: ch.category });
    tag.style.setProperty("--hue", (order.get(ch.category) * 137 + 215) % 360);
    content.append(el("li", {}, tag, el("span", { text: ch.title, title: ch.title }),
      el("time", { text: formatTime(ch.solvedAt).slice(0, 5), title: formatTime(ch.solvedAt) })));
  }
  if (!rows.length) content.append(el("li", { class: "activity-empty", text: tr("results.empty") }));
  list.replaceChildren(content);
}

function renderBoard() {
  renderPersonal();
  if (!state) return;
  const brand = document.querySelector(".brand-name");
  brand.textContent = [state.contestName, state.teamName, phase && (phase === "finished" ? tr("contest.status.finished") : tr("contest.status.upcoming"))].filter(Boolean).join(" · ") || "SolveSync";
  brand.title = brand.textContent;
  if (pulses.size) requestAnimationFrame(paintPulses);
  const board = $("board");
  const list = [...(state.challenges || [])].sort((a, b) => a.id - b.id);
  const groups = new Map();
  let total = 0;
  for (const ch of list) {
    const name = ch.category || tr("challenge.other");
    if (!groups.has(name)) groups.set(name, { pending: [], solved: [] });
    const group = groups.get(name);
    if (ch.status === "solved") {
      group.solved.push(ch);
      total++;
    } else {
      group.pending.push(ch);
    }
  }
  $("progress-count").textContent = total + " / " + list.length;
  if (!list.length) {
    board.replaceChildren(el("p", { class: "block-empty",
      text: isCaptain() && !phase ? tr("challenge.emptyHint") : tr("challenge.empty") }));
    return;
  }

  const old = new Map(Array.from(board.children, row => [row.dataset.category, row]));
  let index = 0;
  for (const [name, { pending, solved }] of groups) {
    let row = old.get(name);
    old.delete(name);
    if (!row) {
      row = el("section", { class: "lane", "data-category": name },
        el("h2", { class: "category", title: name },
          el("span", { text: name }), el("small")),
        el("div", { class: "deck", "aria-label": tr("challenge.unsolved") }),
        el("div", { class: "deck finished", "aria-label": tr("challenge.solved") }));
    }
    if (board.children[index] !== row) board.insertBefore(row, board.children[index] || null);
    index++;
    row.querySelector("small").textContent = solved.length + " / " + (pending.length + solved.length);
    solved.sort((a, b) => b.solvedAt - a.solvedAt || b.id - a.id);
    pending.reverse();
    const left = row.children[1];
    if (left.items?.[0]?.id !== pending[0]?.id) left.offset = 0;
    left.items = pending;
    const right = row.children[2];
    if (right.items?.[0]?.id !== solved[0]?.id) right.offset = 0;
    right.items = solved;
  }
  for (const row of old.values()) row.remove();
  layoutBoard();
}

let categoryPage = 0;

function layoutBoard() {
  const board = $("board");
  const lanes = board.querySelectorAll(".lane");
  const height = board.clientHeight;
  if (!height || !lanes.length) return;
  let pager = board.querySelector(".category-pages");
  if (!pager) {
    pager = el("nav", { class: "category-pages", "aria-label": tr("challenge.pages") },
      el("button", { type: "button", class: "btn btn-xs", text: tr("common.previous") }),
      el("span", { "aria-live": "polite" }),
      el("button", { type: "button", class: "btn btn-xs", text: tr("common.next") }));
    pager.firstChild.onclick = () => changePage(-1);
    pager.lastChild.onclick = () => changePage(1);
    board.append(pager);
  }
  const narrow = board.clientWidth < 580;
  const size = 7;
  const available = height - (lanes.length > size ? 36 : 0);
  board.style.paddingBottom = lanes.length > size ? "36px" : "0";
  const pages = Math.ceil(lanes.length / size);
  categoryPage = Math.min(categoryPage, pages - 1);
  pager.hidden = pages === 1;
  pager.firstChild.disabled = categoryPage === 0;
  pager.lastChild.disabled = categoryPage === pages - 1;
  pager.children[1].textContent = (categoryPage + 1) + " / " + pages;
  board.style.setProperty("--lane-height", Math.min(128, Math.floor(available / Math.min(size, lanes.length))) + "px");
  const width = board.clientWidth - (narrow ? 0 : 78);
  const slots = Math.max(2, Math.ceil((width + 6) / 202));
  board.style.setProperty("--slots", slots);
  lanes.forEach((lane, index) => {
    lane.hidden = Math.floor(index / size) !== categoryPage;
    if (lane.hidden) return;
    const left = lane.children[1];
    const right = lane.children[2];
    const count = Math.min(right.items.length, Math.max(Math.floor(slots / 2), slots - left.items.length));
    const occupied = Math.min(left.items.length, slots - count);
    paintDeck(left, occupied, 2);
    paintDeck(right, count, 2 + occupied);
  });
}

function changePage(delta) {
  categoryPage = Math.max(0, categoryPage + delta);
  layoutBoard();
}

function paintDeck(deck, capacity, column) {
  const items = deck.items;
  deck.hidden = !items.length;
  if (!items.length) {
    deck.replaceChildren();
    return;
  }
  deck.style.gridColumn = column + " / span " + capacity;
  deck.style.setProperty("--visible", capacity);
  if (!deck.firstChild) {
    const arrow = () => el("button", { type: "button", class: "deck-arrow" });
    deck.append(arrow(), el("div", { class: "cards" }), arrow());
  }
  const [before, cards, after] = deck.children;
  const step = () => (cards.clientWidth + 6) / capacity;
  function syncArrows() {
    const limit = items.length - capacity;
    const start = Math.max(0, Math.min(limit, Math.round(cards.scrollLeft / step())));
    for (const [button, count, left] of [[before, start, true], [after, limit - start, false]]) {
      if (button.count === count) continue;
      button.count = count;
      button.hidden = !count;
      button.textContent = (left ? "‹ " : "› ") + count;
      button.setAttribute("aria-label", tr(left ? "challenge.moreLeft" : "challenge.moreRight", count));
    }
  }
  function move(direction) {
    cards.scrollBy({
      left: direction * Math.max(1, Math.round(capacity * 0.8)) * step(),
      behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth",
    });
  }
  before.onclick = () => move(-1);
  after.onclick = () => move(1);
  cards.onscroll = syncArrows;
  const old = new Map(Array.from(cards.children, card => [card.dataset.id, card]));
  items.forEach((ch, index) => {
    const id = String(ch.id);
    let card = old.get(id);
    old.delete(id);
    const signature = JSON.stringify([phase, i18n.locale, state.me?.role, state.me?.name, ch]);
    if (card?.signature !== signature) {
      const next = renderRow(ch);
      next.signature = signature;
      if (card) card.replaceWith(next);
      card = next;
    }
    if (cards.children[index] !== card) cards.insertBefore(card, cards.children[index] || null);
  });
  for (const card of old.values()) card.remove();
  if (deck.offset === 0) cards.scrollLeft = 0;
  deck.offset = null;
  requestAnimationFrame(syncArrows);
}

new ResizeObserver(layoutBoard).observe($("board"));

function renderRow(ch) {
  const me = (state && state.me) || {};
  const captain = me.role === "captain";
  const claims = Array.isArray(ch.claims) ? ch.claims : [];
  const solvingByMe = claims.includes(me.name);
  const solved = ch.status === "solved";
  const cls = "item" + (solved ? " is-solved" : ch.status === "solving" ? " is-solving" : "");
  const row = el("article", { class: cls, "data-id": ch.id });
  const titleText = ch.title || tr("challenge.untitled");

  row.append(el("div", { class: "item-top", text: titleText, title: titleText }));
  const meta = el("div", { class: "item-meta" });
  if (solved) {
    meta.textContent = tr("challenge.solved");
    meta.title = (ch.solvedBy || tr("team.unknownMember")) + " · " + formatTime(ch.solvedAt);
  } else if (claims.length) {
    for (const name of claims) {
      meta.append(el("span", { class: name === me.name ? "me-name" : "member-name",
        text: name, title: name }));
    }
  } else {
    meta.textContent = tr("challenge.open");
  }
  row.append(meta);

  const actions = el("span", { class: "item-actions" });
  const button = (action, label, extra) =>
    el("button", { type: "button", class: "btn btn-xs " + (extra || ""), "data-action": action, "data-id": ch.id, text: label });

  if (solved) {
    if (captain || ch.solvedBy === me.name) actions.append(button("reopen", tr("challenge.reopen")));
  } else if (solvingByMe) {
    actions.append(button("release", tr("challenge.release")));
    actions.append(button("solve", tr("challenge.markSolved"), "btn-ok"));
  } else {
    actions.append(button("claim", tr("challenge.claim"), "btn-primary"));
    if (captain) actions.append(button("solve", tr("challenge.markSolved"), "btn-ok"));
  }
  if (!phase) row.append(actions);
  row.dataset.pulseCard = ch.id;
  if (pulses.has(String(ch.id))) requestAnimationFrame(paintPulses);
  return row;
}

const expandedCategories = new Set();

function renderManager() {
  const manager = $("manager");
  const list = $("managed-list");
  if (!isCaptain() || !manager.open) {
    list.replaceChildren();
    return;
  }
  const query = $("challenge-search").value.trim().toLowerCase();
  const groups = new Map();
  let count = 0;
  for (const ch of state.challenges || []) {
    const category = ch.category || tr("challenge.other");
    if (!(category + " " + ch.title).toLowerCase().includes(query)) continue;
    if (!groups.has(category)) groups.set(category, []);
    groups.get(category).push(ch);
    count++;
  }
  $("managed-count").textContent = tr("challenge.count", count);
  const content = document.createDocumentFragment();
  if (!count) {
    content.append(el("p", { class: "muted", text: query ? tr("challenge.noMatches") : tr("challenge.empty") }));
  }
  for (const [category, items] of groups) {
    const group = el("details", { class: "managed-category" },
      el("summary", {}, el("span", { text: category }), el("small", { text: tr("challenge.count", items.length) })));
    content.append(group);
    group.open = Boolean(query) || expandedCategories.has(category);
    group.ontoggle = () => {
      if (!group.isConnected) return;
      if (!query) {
        if (group.open) expandedCategories.add(category);
        else expandedCategories.delete(category);
      }
      if (group.open && group.childElementCount === 1) renderManagedRows(group, items);
      if (!group.open) group.replaceChildren(group.firstElementChild);
    };
    if (group.open) renderManagedRows(group, items);
  }
  list.replaceChildren(content);
}

function renderManagedRows(group, items) {
  for (const ch of items) {
    const row = el("div", { class: "managed-row" }, el("span", { text: ch.title }));
    const solved = ch.status === "solved";
    const select = el("select", { "aria-label": ch.title + " · " + tr("challenge.solver") });
    if (!solved) select.add(new Option(tr("team.selectMember"), ""));
    for (const member of state.members) {
      if (!member.active && member.name !== ch.solvedBy) continue;
      const option = new Option(member.name, member.name);
      option.disabled = !member.active;
      select.add(option);
    }
    select.value = solved ? ch.solvedBy : "";
    const save = el("button", {
      type: "button", class: "btn btn-xs btn-ok", "data-action": "assign",
      "data-id": ch.id, text: solved ? tr("challenge.correct") : tr("challenge.markSolved"), disabled: true,
    });
    select.onchange = () => {
      save.disabled = !select.value || select.value === ch.solvedBy;
    };
    row.append(select, save);
    if (solved) {
      row.append(el("button", {
        type: "button", class: "btn btn-xs", "data-action": "reopen",
        "data-id": ch.id, text: tr("challenge.reopen"),
      }));
    } else if (ch.source === "manual") {
      for (const [action, label] of [["edit", tr("common.edit")], ["delete", tr("common.delete")]]) {
        row.append(el("button", {
          type: "button", class: "btn btn-xs" + (action === "delete" ? " btn-danger" : ""),
          "data-action": action, "data-id": ch.id, "aria-label": label + " " + ch.title, text: label,
        }));
      }
    } else {
      row.append(el("small", { text: tr("challenge.imported") }));
    }
    group.append(row);
  }
}

function renderAdmin() {
  $("managed-count").textContent = tr("challenge.count", (state?.challenges?.length || 0));
  $("manager").hidden = !!phase;
  if (phase) $("manager").open = false;
  $("broadcast-block").hidden = !isCaptain() || !!phase;
  if (phase === "finished") {
    linkRequest++;
    $("personal-mcp").hidden = true;
    $("personal-url").value = "";
  }
  renderManager();
  const captain = isCaptain();
  $("admin-block").hidden = !captain;
  renderMembers();
}

function renderMembers() {
  const captain = isCaptain();
  const list = $("member-list");
  list.replaceChildren();
  if (!captain) return;
  const members = Array.isArray(state.members) ? state.members : [];
  if (!members.length) {
    list.append(el("li", { class: "activity-empty", text: tr("team.empty") }));
    return;
  }
  for (const m of members) {
    const status = !m.active ? "inactive" : !onlineMembers ? "pending"
      : onlineMembers.has(m.name) ? "online" : "offline";
    const labels = { inactive: tr("account.disabled"), pending: tr("connection.connecting"), online: tr("team.online"), offline: tr("team.offline") };
    const badge = el("span", { class: "member-state is-" + status, text: labels[status] });
    const row = el("li", { class: "member" },
      el("span", { class: "member-name", text: m.name }),
      el("span", { class: "role " + (m.role === "captain" ? "role-captain" : "role-member"), text: m.role === "captain" ? tr("team.captain") : tr("team.member") }),
      badge);
    if (status === "online" && onlineMembers.get(m.name)) {
      row.insertBefore(el("span", { class: "member-warning", text: tr("notification.disabled") }), badge);
    }
    list.append(row);
  }
}

/* ---------- 交互事件 ---------- */

function findChallenge(id) {
  if (!state || !Array.isArray(state.challenges)) return null;
  return state.challenges.find((ch) => ch.id === id) || null;
}

function onBoardClick(e) {
  const btn = e.target.closest("button[data-action]");
  if (!btn) return;
  const id = Number(btn.dataset.id);
  const ch = findChallenge(id);
  if (!ch) return;
  const action = btn.dataset.action;
  const path = `/api/challenges/${encodeURIComponent(id)}`;
  if (action === "claim") mutate("POST", `${path}/claim`);
  else if (action === "release") mutate("POST", `${path}/release`);
  else if (action === "solve") mutate("POST", `${path}/solve`);
  else if (action === "reopen") mutate("POST", `${path}/reopen`);
  else if (action === "edit") openEdit(ch);
  else if (action === "delete") deleteChallenge(ch);
}

function openEdit(ch) {
  editingId = ch.id;
  $("edit-category").value = ch.category || "";
  $("edit-title").value = ch.title || "";
  const dialog = $("edit-dialog");
  if (dialog.open) dialog.close();
  editDismiss.capture();
  dialog.showModal();
  $("edit-title").focus();
}

function closeEdit() {
  const dialog = $("edit-dialog");
  if (dialog.open) dialog.close();
}

function deleteChallenge(ch) {
  if (!window.confirm(tr("challenge.deletePrompt", ch.title))) return;
  mutate("DELETE", `/api/challenges/${encodeURIComponent(ch.id)}`);
}

async function onEditSubmit(e) {
  e.preventDefault();
  const category = $("edit-category").value.trim();
  const title = $("edit-title").value.trim();
  if (!category || !title) {
    toast(tr("challenge.required"));
    return;
  }
  const id = editingId;
  const saved = await mutate("PATCH", `/api/challenges/${encodeURIComponent(id)}`, { category, title });
  if (saved && editingId === id) closeEdit();
}

async function onAddSubmit(e) {
  e.preventDefault();
  const category = $("add-category").value.trim();
  const title = $("add-title").value.trim();
  if (!category || !title) {
    toast(tr("challenge.required"));
    return;
  }
  const ok = await mutate("POST", "/api/challenges", { category, title });
  if (ok) {
    $("add-title").value = "";
    settingsDismiss.capture();
    $("add-title").focus();
  }
}

function bindEvents() {
  $("manager").addEventListener("toggle", renderManager);
  $("challenge-search").addEventListener("input", () => {
    $("managed-list").scrollTop = 0;
    renderManager();
  });
  for (const button of [$("sort-time"), $("sort-category")]) {
    button.onclick = () => {
      if (button.getAttribute("aria-pressed") === "true") return;
      $("sort-time").setAttribute("aria-pressed", String(button.id === "sort-time"));
      $("sort-category").setAttribute("aria-pressed", String(button.id === "sort-category"));
      $("personal-list").scrollTop = 0;
      renderPersonal();
    };
  }
  $("managed-list").addEventListener("click", event => {
    const button = event.target.closest("button[data-action]");
    if (!button || !isCaptain()) return;
    const ch = findChallenge(Number(button.dataset.id));
    if (!ch) return;
    const path = "/api/challenges/" + encodeURIComponent(ch.id);
    if (button.dataset.action === "assign") {
      const solver = button.closest(".managed-row").querySelector("select").value;
      if (solver && solver !== ch.solvedBy) mutate("POST", path + "/solve", { solver });
      return;
    }
    if (button.dataset.action === "reopen" && ch.status === "solved") {
      mutate("POST", path + "/reopen");
      return;
    }
    if (ch.source !== "manual" || ch.status === "solved") return;
    if (button.dataset.action === "edit") openEdit(ch);
    if (button.dataset.action === "delete") deleteChallenge(ch);
  });
  $("settings-dialog").addEventListener("close", () => {
    $("add-form").reset();
    expandedCategories.clear();
    $("manager").open = false;
    $("challenge-search").value = "";
    $("managed-list").replaceChildren();
    $("managed-count").textContent = tr("challenge.count", (state?.challenges?.length || 0));
  });
  $("gate-retry").addEventListener("click", () => location.reload());
  $("copy-mcp").addEventListener("click", () => copyPersonalLink(false));
  $("copy-mcp-json").addEventListener("click", () => copyPersonalLink(true));
  $("settings-dialog").addEventListener("close", () => {
    linkRequest++;
    $("personal-url").value = "";
    $("personal-mcp").hidden = true;
  });
  const pendingDialog = $("pending-dialog");
  const dismissPending = bindDismiss(pendingDialog);
  $("pending-btn").onclick = () => {
    renderPending();
    pendingDialog.querySelector(".set-status").textContent = "";
    pendingDialog.showModal();
  };
  $("pending-close").onclick = dismissPending.dismiss;
  pendingDialog.onclose = () => $("pending-list").replaceChildren();
  $("settings-btn").addEventListener("click", openSettings);
  $("settings-close").addEventListener("click", settingsDismiss.dismiss);
  $("settings-dialog").addEventListener("close", () => {
    if (sessionActive) $("settings-btn").focus();
  });
  $("logout").addEventListener("click", onLogout);
  $("perm-btn").addEventListener("click", requestPerm);
  $("test-self").addEventListener("click", onSelfTest);
  $("test-broadcast").addEventListener("click", onBroadcastTest);
  $("board").addEventListener("click", onBoardClick);
  $("add-form").addEventListener("submit", onAddSubmit);
  $("edit-form").addEventListener("submit", onEditSubmit);
  $("edit-cancel").addEventListener("click", editDismiss.dismiss);
}



function bindBoardTheme() {
  const button = document.getElementById("board-theme");
  const system = matchMedia("(prefers-color-scheme: dark)");
  const modes = ["auto", "light", "dark"];
  const names = ["theme.system", "theme.light", "theme.dark"];
  let index = 0;
  try {
    index = Math.max(0, modes.indexOf(localStorage.getItem("board-theme")));
  } catch {}
  function apply() {
    document.documentElement.dataset.boardTheme = index ? modes[index] : (system.matches ? "dark" : "light");
    button.dataset.mode = modes[index];
    button.title = tr("theme.label") + " · " + tr(names[index]);
    button.setAttribute("aria-label", button.title);
  }
  button.addEventListener("click", () => {
    index = (index + 1) % modes.length;
    apply();
    try { localStorage.setItem("board-theme", modes[index]); } catch {}
  });
  system.addEventListener("change", apply);
  addEventListener("localechange", apply);
  apply();
}
const staticMessages = document.querySelectorAll("[data-message], [data-aria-label], [data-placeholder]");
function applyLanguage() {
  const locale = i18n.locale;
  const clock = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" };
  timeFmt = new Intl.DateTimeFormat(locale, clock);
  dateFmt = new Intl.DateTimeFormat(locale, { ...clock, month: "2-digit", day: "2-digit" });
  for (const node of staticMessages) {
    if (node.dataset.message) node.textContent = tr(node.dataset.message);
    if (node.dataset.ariaLabel) node.setAttribute("aria-label", tr(node.dataset.ariaLabel));
    if (node.dataset.placeholder) node.placeholder = tr(node.dataset.placeholder);
  }
  if (!$("gate").hidden) $("gate-msg").textContent = gateKeys.map(key => tr(key)).join(" · ");
  if (!sessionActive) return;
  if ($("conn").dataset.state !== "connecting") setConn($("conn").dataset.state);
  renderPerm();
  renderEvents();
  renderTitle();
  $("board").querySelector(".category-pages")?.remove();
  for (const deck of $("board").querySelectorAll(".deck")) {
    deck.setAttribute("aria-label", tr(deck.classList.contains("finished") ? "challenge.solved" : "challenge.unsolved"));
  }
  if (state) applyState(state);
}
i18n.ready.then(() => {
  applyLanguage();
  addEventListener("localechange", applyLanguage);
  bindBoardTheme();
  bindEvents();
  bindLogin();
  boot();
});
