"use strict";

const DEFAULT_TITLE = "CTF 进度板";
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
}

/* ---------- 网络请求 ---------- */

async function api(method, path, body) {
  const init = { method, credentials: "same-origin", headers: {} };
  if (body !== undefined) {
    init.headers["Content-Type"] = "application/json";
    init.body = JSON.stringify(body);
  }
  try {
    const res = await fetch(path, init);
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
  unreadIds.clear();
  unreadInfo = null;
  seenEventId = 0;
  tempTitle = "";
  clearTimeout(tempTimer);
  events.length = 0;
  $("board").replaceChildren();
  $("member-list").replaceChildren();
  $("activity").replaceChildren();
  renderTitle();
}

function sessionLost(message) {
  if (!sessionActive) return;
  closeSSE();
  resetSession();
  const dialog = $("edit-dialog");
  if (dialog.open) dialog.close();
  showGate(message || "登录状态已失效，请使用队长分发的专属链接重新访问。", false);
}

async function onLogout() {
  await api("POST", "/api/logout");
  closeSSE();
  resetSession();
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

async function refreshState() {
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
    res = await fetch("/api/state", { credentials: "same-origin", headers });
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

function connectSSE() {
  if (es || !sessionActive) return;
  es = new EventSource("/api/events");
  es.onopen = () => {
    clearTimeout(sseRetryTimer);
    setConn("ok");
    refreshState();
  };
  es.onerror = () => {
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
      const lastSeen = Math.max(state ? state.lastEventId || 0 : 0, seenEventId);
      if (id <= lastSeen) return;
      seenEventId = id;
    }
    pushEvent(msg, isTest ? 0 : id);
    sysNotify((isTest ? "[测试] " : "") + "题目已解出",
      `${msg.category} 类型 · ${msg.title} 已完成`, "solved-" + msg.challengeId);
    if (isTest) {
      clearTimeout(tempTimer);
      tempTitle = `[测试] [已解出] ${msg.title} · CTF 进度板`;
      renderTitle();
      return;
    }
    if (!state || !state.me || msg.by !== state.me.name) {
      unreadIds.add(msg.challengeId);
      unreadInfo = { category: msg.category || "", title: msg.title || "" };
      renderTitle();
    }
    refreshState();
    return;
  }

  if (type === "update") {
    pushEvent(msg, id);
    refreshState();
  }
}

function eventText(msg) {
  if (msg.type === "solved") {
    return `${msg.test ? "[测试] " : ""}${msg.category} / ${msg.title} 已完成`;
  }
  return msg.by ? `${msg.by} 更新了 ${msg.category} / ${msg.title}` : "题目状态有更新";
}

function pushEvent(msg, id) {
  events.unshift({
    id,
    at: msg.at || Math.floor(Date.now() / 1000),
    text: eventText(msg),
  });
  if (events.length > MAX_EVENTS) events.length = MAX_EVENTS;
  renderEvents();
}

function renderEvents() {
  const list = $("activity");
  list.replaceChildren();
  if (!events.length) {
    list.append(el("li", { class: "activity-empty", text: "暂无动态" }));
    return;
  }
  for (const ev of events) {
    list.append(el("li", { class: "activity-item" },
      el("time", { class: "activity-time", text: formatTime(ev.at) }),
      el("span", { class: "activity-text", text: ev.text })));
  }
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
    text.textContent = "已被拒绝，请在浏览器站点设置中允许通知后刷新页面。";
    btn.hidden = true;
  } else {
    text.textContent = "未开启";
    btn.hidden = false;
  }
}

async function requestPerm() {
  if (!hasNotify) return;
  const result = await Notification.requestPermission();
  renderPerm();
  if (result === "granted") toast("系统通知已开启");
}

function renderTitle() {
  let title = DEFAULT_TITLE;
  if (tempTitle) {
    title = tempTitle;
  } else if (unreadIds.size === 1 && unreadInfo) {
    title = `[已解出] ${unreadInfo.category} 类型 · ${unreadInfo.title} 已完成 · ${DEFAULT_TITLE}`;
  } else if (unreadIds.size >= 2) {
    title = `有 ${unreadIds.size} 题已完成 · ${DEFAULT_TITLE}`;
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
  tempTitle = "[测试] [已解出] 通知测试 · CTF 进度板";
  tempTimer = setTimeout(() => {
    tempTitle = "";
    renderTitle();
  }, 4000);
  renderTitle();
}

async function broadcastTest(challengeId) {
  if (busy) return;
  busy = true;
  document.body.classList.add("busy");
  try {
    const r = await api("POST", "/api/test/broadcast", { challengeId });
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

/* ---------- 看板渲染 ---------- */

function renderBoard() {
  const board = $("board");
  board.replaceChildren();
  if (!state) return;
  const list = Array.isArray(state.challenges) ? state.challenges : [];
  if (!list.length) {
    board.append(el("div", { class: "empty", text: isCaptain() ? "暂无题目，可在下方「队长管理」中添加。" : "暂无题目。" }));
    return;
  }
  const groups = new Map();
  for (const ch of list) {
    const key = ch.category || "未分类";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(ch);
  }
  for (const [category, items] of groups) {
    const solvedCount = items.filter((ch) => ch.status === "solved").length;
    const grid = el("div", { class: "cards" });
    for (const ch of items) grid.append(renderCard(ch));
    board.append(el("section", { class: "group" },
      el("h2", { class: "group-title" },
        el("span", { class: "group-name", text: category }),
        el("span", { class: "group-count", text: `${solvedCount} / ${items.length} 已解` })),
      grid));
  }
}

function renderCard(ch) {
  const me = (state && state.me) || {};
  const captain = me.role === "captain";
  const claims = Array.isArray(ch.claims) ? ch.claims : [];
  const claimedByMe = claims.includes(me.name);
  const solved = ch.status === "solved";
  const cls = "card" + (solved ? " is-solved" : ch.status === "solving" ? " is-solving" : "");
  const card = el("article", { class: cls, "data-id": ch.id });

  card.append(el("div", { class: "card-head" },
    el("h3", { class: "card-title", text: ch.title || "（无标题）" }),
    el("div", { class: "badges" },
      el("span", { class: "badge badge-cat", text: ch.category || "未分类" }),
      el("span", { class: "badge status-" + ch.status, text: STATUS_TEXT[ch.status] || ch.status }))));

  if (solved) {
    card.append(el("p", { class: "card-solved", text: `解出：${ch.solvedBy || "未知"} · ${formatTime(ch.solvedAt)}` }));
  } else if (claims.length) {
    card.append(el("p", { class: "card-claims", text: `认领人：${claims.join("、")}` }));
  } else {
    card.append(el("p", { class: "card-claims muted", text: "尚未有人认领" }));
  }

  const actions = el("div", { class: "card-actions" });
  const button = (action, label, extra) =>
    el("button", { type: "button", class: "btn btn-sm " + (extra || ""), "data-action": action, "data-id": ch.id, text: label });

  if (solved) {
    if (captain || ch.solvedBy === me.name) actions.append(button("reopen", "重新打开"));
  } else {
    if (!claimedByMe) actions.append(button("claim", "认领", "btn-primary"));
    if (claimedByMe || captain) actions.append(button("solve", "标记已解", "btn-ok"));
    if (claimedByMe) actions.append(button("release", "释放"));
    if (captain && ch.source === "manual") {
      actions.append(button("edit", "编辑"));
      actions.append(button("delete", "删除", "btn-danger"));
    }
  }
  if (captain) actions.append(button("test", "测试通知"));
  if (actions.childNodes.length) card.append(actions);
  return card;
}

function renderAdmin() {
  const captain = isCaptain();
  $("admin").hidden = !captain;
  const list = $("member-list");
  list.replaceChildren();
  if (!captain) return;
  const members = Array.isArray(state.members) ? state.members : [];
  if (!members.length) {
    list.append(el("li", { class: "activity-empty", text: "暂无成员信息" }));
    return;
  }
  for (const m of members) {
    list.append(el("li", { class: "member" },
      el("span", { class: "member-name", text: m.name }),
      el("span", { class: "role " + (m.role === "captain" ? "role-captain" : "role-member"), text: m.role === "captain" ? "队长" : "队员" }),
      el("span", { class: "member-state " + (m.active ? "is-active" : "is-inactive"), text: m.active ? "已启用" : "已停用" })));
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
  else if (action === "test") broadcastTest(ch.id);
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
  $("gate-retry").addEventListener("click", () => location.reload());
  $("logout").addEventListener("click", onLogout);
  $("perm-btn").addEventListener("click", requestPerm);
  $("test-self").addEventListener("click", onSelfTest);
  $("board").addEventListener("click", onBoardClick);
  $("add-form").addEventListener("submit", onAddSubmit);
  $("edit-form").addEventListener("submit", onEditSubmit);
  $("edit-cancel").addEventListener("click", closeEdit);
}

bindEvents();
boot();
