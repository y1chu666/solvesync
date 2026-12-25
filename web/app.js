"use strict";

const DEFAULT_TITLE = "SolveSync";
const ICON_NORMAL = "/favicon.svg";
// 未读红点图标内联为 data URI，标题状态切换时不产生额外资源请求。
const ICON_UNREAD = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 64 64'%3E%3Crect width='64' height='64' rx='14' fill='%232563eb'/%3E%3Cpath d='M20 14v38' stroke='%23fff' stroke-width='5' stroke-linecap='round'/%3E%3Cpath d='M24 17h22l-5 8 5 8H24z' fill='%23fff'/%3E%3Ccircle cx='50' cy='14' r='12' fill='%23ef4444' stroke='%23fff' stroke-width='3'/%3E%3C/svg%3E";

const MAX_EVENTS = 20;
const STATUS_TEXT = { open: "未开始", solving: "正在解", solved: "已解" };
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

const timeFmt = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const dateFmt = new Intl.DateTimeFormat("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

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

const boardPrefix = location.pathname.match(/^\/g\/[\w-]+(?=\/)/)?.[0] || "";

async function api(method, path, body) {
  const init = { method, credentials: "same-origin", headers: {} };
  if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  try {
    const res = await fetch(boardPrefix + path, init);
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

async function boot() {
  const match = /^#t=(.+)$/.exec(location.hash);
  if (match) {
    let token = match[1];
    try { token = decodeURIComponent(token); } catch { /* 保留原始片段作为令牌 */ }
    const r = await api("POST", "/api/login", { token });
    if (r.status === 200 && r.data && r.data.user) {
      history.replaceState(null, "", location.pathname + location.search);
      enterApp(r.data.user);
      return;
    }
    if (r.status === 401) {
      showGate("令牌无效或已失效。", false);
      return;
    }
    showGate(r.status === 0 ? "网络异常，无法连接服务器，请稍后重试。" : "登录失败，请稍后重试。", true);
    return;
  }

  const r = await api("GET", "/api/me");
  const user = r.data && (r.data.user || r.data);
  if (r.status === 200 && user && user.name) {
    enterApp(user);
    return;
  }
  if (r.status === 401) {
    showGate("请使用队长分发的专属链接访问。", false);
    return;
  }
  showGate("无法获取登录状态，请稍后重试。", true);
}

function showGate(message, retryable) {
  $("boot").hidden = true;
  $("app").hidden = true;
  $("gate").hidden = false;
  $("gate-msg").textContent = message;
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
  collapsedCats.clear();
  $("progress-count").textContent = "";
  categoryPage = 0;
  $("board").replaceChildren();
  $("member-list").replaceChildren();
  $("activity").replaceChildren();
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
  showGate(message || "登录状态已失效，请使用队长分发的专属链接重新访问。", false);
}

async function onLogout() {
  await api("POST", "/api/logout");
  closeSSE();
  resetSession();
  closeSettings();
  showGate("已退出登录，请使用队长分发的专属链接访问。", false);
}

function applyUser(user) {
  if (!user) return;
  $("user-name").textContent = user.name || "";
  const captain = user.role === "captain";
  $("user-role").textContent = captain ? "队长" : "队员";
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

async function fetchState() {
  const headers = {};
  if (etag) headers["If-None-Match"] = etag;
  let res;
  try {
    res = await fetch(boardPrefix + "/api/state", { credentials: "same-origin", headers });
  } catch {
    toast("网络异常，状态刷新失败");
    return;
  }
  if (res.status === 304) return;
  if (res.status === 401) {
    sessionLost();
    return;
  }
  if (!res.ok) {
    toast("状态刷新失败，请稍后重试");
    return;
  }
  const tag = res.headers.get("ETag");
  if (tag) etag = tag;
  let data;
  try { data = await res.json(); } catch { toast("状态数据解析失败"); return; }
  if (data && typeof data.version === "number") applyState(data);
}

function applyState(next) {
  if (!state && Array.isArray(next.recent)) {
    for (const event of [...next.recent].reverse()) pushEvent(event, event.id);
  }
  state = next;
  if (state.me) applyUser(state.me);
  renderBoard();
  renderAdmin();
  renderTitle();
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
    toast("状态已更新，已同步最新数据");
    return;
  }
  if (r.status === 409 && code === "duplicate") {
    toast("已存在同名题目，请更换题目名称");
    refreshState();
    return;
  }
  if (r.status === 400 && code === "solved") {
    toast("该题目已被标记为已解");
    refreshState();
    return;
  }
  if (r.status === 400 && code === "imported") {
    toast("导入的题目不可修改或删除");
    refreshState();
    return;
  }
  if (r.status === 400) {
    toast("请求内容无效，请检查输入");
    refreshState();
    return;
  }
  if (r.status === 403) {
    toast("没有权限执行该操作");
    refreshState();
    return;
  }
  if (r.status === 404) {
    toast("题目不存在，可能已被删除");
    refreshState();
    return;
  }
  if (r.status === 0) {
    toast("网络异常，请检查连接后重试");
    return;
  }
  toast(`操作失败（${r.status}）`);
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
    ? "实时连接正常"
    : kind === "retry"
      ? "连接中断，正在重连…"
      : "连接已断开，请刷新页面重试";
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
  es = new EventSource(boardPrefix + "/api/events?notify=" + reportedPermission);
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
  es.onerror = () => {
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
    sysNotify((isTest ? "[测试] " : "") + "题目已解出",
      `${msg.category} 类型 · ${msg.title} 已完成`, "challenge-" + msg.challengeId);
    if (isTest) {
      clearTimeout(tempTimer);
      tempTitle = `[测试] [已解出] ${msg.title} · ${DEFAULT_TITLE}`;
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
    sysNotify("[已还原] 题目恢复为未解出",
      `${msg.by} 将 ${msg.category} · ${msg.title} 恢复为未解出`, "challenge-" + msg.challengeId);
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

function pushEvent(msg, id) {
  if (id && events.some(event => event.id === id)) return;
  events.unshift({
    id,
    at: msg.at || Math.floor(Date.now() / 1000),
    actor: (msg.test ? "[测试] " : "") + (msg.by || "未知成员"),
    pulseId: msg.id,
    solved: msg.type === "solved",
    challenge: [msg.category, msg.title].filter(Boolean).join(" / "),
  });
  if (events.length > MAX_EVENTS) events.length = MAX_EVENTS;
  const list = $("activity");
  list.querySelector(".activity-empty")?.remove();
  list.prepend(eventRow(events[0]));
  if (pulses.size) paintPulses();
  if (list.childElementCount > MAX_EVENTS) list.lastElementChild.remove();
}

function eventRow(ev) {
  return el("li", { "data-pulse-event": ev.pulseId, class: "activity-item" },
    el("time", { class: "activity-time", text: formatTime(ev.at) }),
    el("span", { class: "activity-text" },
      el("strong", { text: ev.actor }), " ",
      el("b", { class: ev.solved ? "action-solve" : "action-restore",
        text: ev.solved ? "解出了" : "还原了" }), " ",
      el("span", { class: "event-title", text: ev.challenge })));
}

function renderEvents() {
  if (pulses.size) requestAnimationFrame(paintPulses);
  const list = $("activity");
  list.replaceChildren();
  if (!events.length) {
    list.append(el("li", { class: "activity-empty", text: "暂无动态" }));
    return;
  }
  for (const ev of events) list.append(eventRow(ev));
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
    text.textContent = "当前浏览器不支持系统通知，页面标题提示仍可使用。";
    btn.hidden = true;
    return;
  }
  const permission = Notification.permission;
  text.className = "perm-text perm-" + permission;
  if (permission === "granted") {
    text.textContent = "已开启";
    btn.hidden = true;
  } else if (permission === "denied") {
    text.textContent = "通知已被阻止。若未出现授权提示，请在浏览器的站点设置中允许通知。";
    btn.textContent = "重新申请通知";
    btn.hidden = false;
  } else {
    text.textContent = "未开启";
    btn.textContent = "开启通知";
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
    if (result === "granted") toast("系统通知已开启");
    if (result === "denied") toast("请在浏览器的站点设置中允许通知");
  } catch {
    toast("通知权限申请失败，请重试");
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
      ? `[已还原] ${unreadInfo.category} · ${unreadInfo.title} 恢复为未解出 · ${DEFAULT_TITLE}`
      : `[已解出] ${unreadInfo.category} 类型 · ${unreadInfo.title} 已完成 · ${DEFAULT_TITLE}`;
  } else if (unreadIds.size >= 2) {
    title = `有 ${unreadIds.size} 道题状态更新 · ${DEFAULT_TITLE}`;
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
  sysNotify("[测试] 题目已解出", "测试类型 · 通知测试 已完成", "local-test");
  clearTimeout(tempTimer);
  tempTitle = `[测试] [已解出] 通知测试 · ${DEFAULT_TITLE}`;
  tempTimer = setTimeout(() => {
    tempTitle = "";
    renderTitle();
  }, 4000);
  renderTitle();
}

/* ---------- 设置面板 ---------- */

function openSettings() {
  const captain = isCaptain();
  $("broadcast-block").hidden = !captain;
  $("admin-block").hidden = !captain;
  $("set-status").textContent = "";
  renderPerm();
  const dialog = $("settings-dialog");
  if (!dialog.open) dialog.showModal();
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
      toast(`已向 ${r.data.delivered} 个在线连接发送测试通知`);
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
  $("personal-count").textContent = rows.length + " 题";
  const content = document.createDocumentFragment();
  for (const ch of rows) {
    const tag = el("span", { text: ch.category, title: ch.category });
    tag.style.setProperty("--hue", (order.get(ch.category) * 137 + 215) % 360);
    content.append(el("li", {}, tag, el("span", { text: ch.title, title: ch.title }),
      el("time", { text: formatTime(ch.solvedAt).slice(0, 5), title: formatTime(ch.solvedAt) })));
  }
  if (!rows.length) content.append(el("li", { class: "activity-empty", text: "暂无已解出的题目" }));
  list.replaceChildren(content);
}

function renderBoard() {
  renderPersonal();
  if (!state) return;
  const brand = document.querySelector(".brand-name");
  brand.textContent = [state.contestName, state.teamName].filter(Boolean).join(" · ") || "SolveSync";
  brand.title = brand.textContent;
  if (pulses.size) requestAnimationFrame(paintPulses);
  const board = $("board");
  const list = [...(state.challenges || [])].sort((a, b) => a.id - b.id);
  const groups = new Map();
  let total = 0;
  for (const ch of list) {
    const name = ch.category || "未分类";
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
      text: isCaptain() ? "暂无题目，可在设置中添加。" : "暂无题目。" }));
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
        el("div", { class: "deck", "aria-label": "未解出" }),
        el("div", { class: "deck finished", "aria-label": "已解出" }));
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
    pager = el("nav", { class: "category-pages", "aria-label": "分类分页" },
      el("button", { type: "button", class: "btn btn-xs", text: "‹ 上一页" }),
      el("span", { "aria-live": "polite" }),
      el("button", { type: "button", class: "btn btn-xs", text: "下一页 ›" }));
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
      button.setAttribute("aria-label", (left ? "左" : "右") + "侧还有 " + count + " 道题");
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
    const signature = JSON.stringify([state.me?.role, state.me?.name, ch]);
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
  const titleText = ch.title || "（无标题）";

  row.append(el("div", { class: "item-top", text: titleText, title: titleText }));
  const meta = el("div", { class: "item-meta" });
  if (solved) {
    meta.textContent = "已解出";
    meta.title = (ch.solvedBy || "未知") + " · " + formatTime(ch.solvedAt);
  } else if (claims.length) {
    for (const name of claims) {
      meta.append(el("span", { class: name === me.name ? "me-name" : "member-name",
        text: name, title: name }));
    }
  } else {
    meta.textContent = "未开始";
  }
  row.append(meta);

  const actions = el("span", { class: "item-actions" });
  const button = (action, label, extra) =>
    el("button", { type: "button", class: "btn btn-xs " + (extra || ""), "data-action": action, "data-id": ch.id, text: label });

  if (solved) {
    if (captain || ch.solvedBy === me.name) actions.append(button("reopen", "还原"));
  } else if (solvingByMe) {
    actions.append(button("release", "退出解题"));
    actions.append(button("solve", "标记已解", "btn-ok"));
  } else {
    actions.append(button("claim", "开始解题", "btn-primary"));
    if (captain) actions.append(button("solve", "标记已解", "btn-ok"));
  }
  row.append(actions);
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
    const category = ch.category || "未分类";
    if (!(category + " " + ch.title).toLowerCase().includes(query)) continue;
    if (!groups.has(category)) groups.set(category, []);
    groups.get(category).push(ch);
    count++;
  }
  $("managed-count").textContent = count + " 题";
  const content = document.createDocumentFragment();
  if (!count) {
    content.append(el("p", { class: "muted", text: query ? "没有匹配的题目" : "暂无题目" }));
  }
  for (const [category, items] of groups) {
    const group = el("details", { class: "managed-category" },
      el("summary", {}, el("span", { text: category }), el("small", { text: items.length + " 题" })));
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
    const select = el("select", { "aria-label": ch.title + " 的解题人" });
    if (!solved) select.add(new Option("选择成员", ""));
    for (const member of state.members) {
      if (!member.active && member.name !== ch.solvedBy) continue;
      const option = new Option(member.name, member.name);
      option.disabled = !member.active;
      select.add(option);
    }
    select.value = solved ? ch.solvedBy : "";
    const save = el("button", {
      type: "button", class: "btn btn-xs btn-ok", "data-action": "assign",
      "data-id": ch.id, text: solved ? "更正" : "标记已解", disabled: true,
    });
    select.onchange = () => {
      save.disabled = !select.value || select.value === ch.solvedBy;
    };
    row.append(select, save);
    if (solved) {
      row.append(el("button", {
        type: "button", class: "btn btn-xs", "data-action": "reopen",
        "data-id": ch.id, text: "还原",
      }));
    } else if (ch.source === "manual") {
      for (const [action, label] of [["edit", "编辑"], ["delete", "删除"]]) {
        row.append(el("button", {
          type: "button", class: "btn btn-xs" + (action === "delete" ? " btn-danger" : ""),
          "data-action": action, "data-id": ch.id, "aria-label": label + " " + ch.title, text: label,
        }));
      }
    } else {
      row.append(el("small", { text: "外部导入" }));
    }
    group.append(row);
  }
}

function renderAdmin() {
  $("managed-count").textContent = (state?.challenges?.length || 0) + " 题";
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
    list.append(el("li", { class: "activity-empty", text: "暂无成员信息" }));
    return;
  }
  for (const m of members) {
    const status = !m.active ? "inactive" : !onlineMembers ? "pending"
      : onlineMembers.has(m.name) ? "online" : "offline";
    const labels = { inactive: "已停用", pending: "连接中", online: "在线", offline: "离线" };
    const badge = el("span", { class: "member-state is-" + status, text: labels[status] });
    const row = el("li", { class: "member" },
      el("span", { class: "member-name", text: m.name }),
      el("span", { class: "role " + (m.role === "captain" ? "role-captain" : "role-member"), text: m.role === "captain" ? "队长" : "队员" }),
      badge);
    if (status === "online" && onlineMembers.get(m.name)) {
      row.insertBefore(el("span", { class: "member-warning", text: "通知未开启" }), badge);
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
  dialog.showModal();
  $("edit-title").focus();
}

function closeEdit() {
  const dialog = $("edit-dialog");
  if (dialog.open) dialog.close();
}

function deleteChallenge(ch) {
  if (!window.confirm(`确定删除题目「${ch.title}」？该操作不可撤销。`)) return;
  mutate("DELETE", `/api/challenges/${encodeURIComponent(ch.id)}`);
}

async function onEditSubmit(e) {
  e.preventDefault();
  const category = $("edit-category").value.trim();
  const title = $("edit-title").value.trim();
  if (!category || !title) {
    toast("请填写分类和题目名称");
    return;
  }
  const id = editingId;
  closeEdit();
  await mutate("PATCH", `/api/challenges/${encodeURIComponent(id)}`, { category, title });
}

async function onAddSubmit(e) {
  e.preventDefault();
  const category = $("add-category").value.trim();
  const title = $("add-title").value.trim();
  if (!category || !title) {
    toast("请填写分类和题目名称");
    return;
  }
  const ok = await mutate("POST", "/api/challenges", { category, title });
  if (ok) {
    $("add-title").value = "";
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
    expandedCategories.clear();
    $("manager").open = false;
    $("challenge-search").value = "";
    $("managed-list").replaceChildren();
    $("managed-count").textContent = (state?.challenges?.length || 0) + " 题";
  });
  $("gate-retry").addEventListener("click", () => location.reload());
  $("settings-btn").addEventListener("click", openSettings);
  $("settings-close").addEventListener("click", closeSettings);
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
  $("edit-cancel").addEventListener("click", closeEdit);
}

bindEvents();
boot();

function bindBoardTheme() {
  const button = document.getElementById("board-theme");
  const system = matchMedia("(prefers-color-scheme: dark)");
  const modes = ["auto", "light", "dark"];
  const names = ["跟随系统", "浅色", "深色"];
  let index = 0;
  try {
    index = Math.max(0, modes.indexOf(localStorage.getItem("board-theme")));
  } catch {}
  function apply() {
    document.documentElement.dataset.boardTheme = index ? modes[index] : (system.matches ? "dark" : "light");
    button.dataset.mode = modes[index];
    button.title = "当前为" + names[index] + "，切换至" + names[(index + 1) % 3];
    button.setAttribute("aria-label", button.title);
  }
  button.addEventListener("click", () => {
    index = (index + 1) % modes.length;
    apply();
    try { localStorage.setItem("board-theme", modes[index]); } catch {}
  });
  system.addEventListener("change", apply);
  apply();
}
bindBoardTheme();
