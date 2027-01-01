"use strict";

const translate = window.i18n.t;
const errors = new Map([
  ["账号名称已被使用", "account.nameTaken"],
  ["页脚超过 8192 字节", "footer.tooLong"],
  ["链接保存失败", "team.saveLinksFailed"],
  ["比赛已创建，链接保存失败", "contest.linksFailed"],

  ["密码校验失败或请求过于频繁", "auth.invalidCredentials"],
  ["当前密码错误或请求过于频繁", "auth.invalidCredentials"],
  ["账号或密码错误，或请求过于频繁", "auth.invalidCredentials"],
  ["请检查名称、密码长度、时间范围及成员是否重复", "error.checkSettings"],
  ["新密码须与原密码不同，长度为 至少 8 个字符，最多 256 字节", "auth.passwordRequirements"],
  ["仅限 root", "error.forbidden"],
  ["无比赛管理权限", "error.forbidden"],
  ["账号已变更", "auth.expired"],
  ["请登录", "auth.expired"],
  ["请求格式错误", "error.invalidInput"],
  ["比赛名称不匹配或删除失败", "contest.nameMismatch"],
  ["请求来源无效", "error.forbidden"],
  ["会话创建失败", "auth.loginFailed"],
  ["比赛暂不可用", "error.failed"],
]);
const modal = document.querySelector("dialog");
const panelDismiss = bindDismiss(modal);
const panel = modal.querySelector("section");

const notice = document.querySelector("output");
let timer;
function error(message) {
  clearTimeout(timer);
  (modal.open ? panel : document.body).append(notice);
  notice.hidden = false;
  notice.textContent = message;
  timer = setTimeout(() => (notice.hidden = true), 4500);
}
async function api(action, data = {}) {
  const response = await fetch("/manage/api", {
    method: "POST",
    headers: { "X-Manager": "1", "Content-Type": "application/json" },
    body: JSON.stringify({ ...data, action }),
  });
  if (response.status === 401 && action === "list") return {};
  if (response.status === 401 && action !== "login") location.reload();
  if (response.ok && action === "export") return response.blob();
  const value = await response.json();
  if (!response.ok)
    throw Error(
      translate(errors.get(value.error) ?? value.error ?? "error.failed"),
    );
  return value;
}
function add(parent, tag, text = "", cls = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = cls;
  parent.append(node);
  return node;
}
function button(parent, text, handler, primary = false) {
  const btn = add(parent, "button", text, primary ? "primary" : "");
  btn.type = "button";
  btn.onclick = async () => {
    btn.disabled = true;
    try {
      await handler(btn);
    } catch (e) {
      error(e.message);
    } finally {
      btn.disabled = false;
    }
  };
}
function openPanel(title) {
  panel.replaceChildren();
  const bar = add(panel, "div", "", "tools");
  add(bar, "h2", title);
  button(bar, translate("common.close"), panelDismiss.dismiss);
  queueMicrotask(panelDismiss.capture);
  if (!modal.open) modal.showModal();
}
modal.onclose = () => panel.replaceChildren();
function form(parent, fields, submit, save) {
  const f = add(parent, "form");
  for (const [name, label, type = "text"] of fields) {
    if (name === "members") {
      const group = add(f, "div", translate("team.optionalMembers"));
      const rows = add(group, "div");
      f.addMember = (value = "") => {
        const row = add(rows, "div", "", "member-line");
        const item = add(row, "input");
        item.name = "player";
        item.placeholder = translate("team.memberName");
        item.value = value;
        button(row, translate("common.remove"), () => row.remove());
        if (!value) item.focus();
      };
      button(group, translate("team.addMember"), () => f.addMember());
      continue;
    }
    const input = add(
      add(
        f,
        "label",
        (name === "password" && label === password[1]) || label === username[1]
          ? translate(label)
          : label,
      ),
      type === "area" ? "textarea" : "input",
    );
    input.name = name;
    if (type !== "area") input.type = type;
    input.required = type !== "area";
    if (type === "datetime-local") {
      input.min = localTime(0) < "1970-01-01T00:00" ? "1970-01-01T00:00" : localTime(0);
      input.max = "9999-12-31T23:59";
    }
    if (type === "password") {
      input.minLength = 8;
      const wrap = add(input.parentNode, "span", "", "secret");
      wrap.append(input);
      const eye = add(wrap, "button");
      eye.type = "button";
      eye.innerHTML =
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3"/><path class="slash" d="M3 3L21 21"/></svg>';
      eye.title = translate("auth.showPassword");
      eye.setAttribute("aria-label", eye.title);
      eye.onmousedown = (event) => event.preventDefault();
      eye.onclick = () => {
        const start = input.selectionStart,
          end = input.selectionEnd;
        input.type = input.type === "password" ? "text" : "password";
        eye.title =
          input.type === "password"
            ? translate("auth.showPassword")
            : translate("auth.hidePassword");
        eye.setAttribute("aria-label", eye.title);
        input.focus();
        input.setSelectionRange(start, end);
      };
    }
    if (type === "area") input.rows = 4;
  }
  const btn = add(f, "button", submit, "primary");
  f.onsubmit = async (event) => {
    event.preventDefault();
    btn.disabled = true;
    try {
      const values = new FormData(f);
      if (f.addMember)
        values.set("members", values.getAll("player").join("\n"));
      values.delete("player");
      await save(Object.fromEntries(values));
    } catch (e) {
      error(e.message);
    } finally {
      btn.disabled = false;
    }
  };
  return f;
}
const password = ["password", "auth.passwordHint", "password"];
const username = ["name", "account.label"];
function showLinks(links, roster = Object.keys(links)) {
  openPanel(translate("team.links"));
  add(panel, "p", translate("team.linksHint"));
  for (const name of roster) {
    if (!Object.hasOwn(links, name)) continue;
    const path = links[name];
    const row = add(panel, "div", "", "row");
    row.classList.add("link-row");
    const box = add(row, "div", name);
    const field = add(box, "input");
    field.readOnly = true;
    field.type = "password";
    field.value = path;
    field.onclick = () => field.select();
    button(row, translate("common.copy"), async (btn) => {
      await navigator.clipboard.writeText(field.value);
      btn.textContent = translate("common.copied");
    });
  }
}
function prepareContest(data, timeless = false) {
  for (const [field, label] of [["title", "contest.name"], ["team", "team.name"], ["captain", "team.captain"]]) {
    data[field] = data[field].trim();
    if (!data[field]) throw new Error(translate(label) + " · " + translate("error.invalidInput"));
  }
  data.start = Date.parse(data.start) / 1000;
  data.end = data.end ? Date.parse(data.end) / 1000 : 0;
  if (!(timeless && data.start === 0 && data.end === 0) &&
      !(data.start >= 0 && data.start < data.end && data.end <= 253402300799))
    throw new Error(translate("contest.invalidTimes"));
  data.members = data.members.split("\n").map((v) => v.trim()).filter(Boolean);
  const roster = [data.captain, ...data.members];
  const encoder = new TextEncoder();
  if (roster.length > 201 || roster.some(name => encoder.encode(name).length > 200))
    throw new Error(translate("team.rosterLimit"));
  const duplicate = roster.find((name, i) => roster.indexOf(name) !== i);
  if (duplicate) throw new Error(translate("team.duplicate") + " · " + duplicate);
}

function createGame() {
  openPanel(translate("contest.create"));
  form(
    panel,
    [
      ["title", translate("contest.name")],
      ["team", translate("team.name")],
      [
        "start",
        translate("contest.start") + " · " + translate("contest.localTime"),
        "datetime-local",
      ],
      [
        "end",
        translate("contest.end") + " · " + translate("contest.localTime"),
        "datetime-local",
      ],
      ["captain", translate("team.captain")],
      ["members", translate("team.optionalMembers"), "area"],
    ],
    translate("contest.createWithLinks"),
    async (data) => {
      prepareContest(data);
      const links = await api("create", data);
      showLinks(links, [data.captain.trim(), ...data.members]);
      await home();
    },
  );
}
function accounts(users) {
  openPanel(translate("account.manage"));
  const accountForm = form(
    panel,
    [username, password],
    translate("account.add"),
    async (data) => {
      await api("add", data);
      openPanel(translate("account.created"));
      add(panel, "p", translate("account.oneTimePassword", data.name));
      button(panel, translate("account.copyCredentials"), async (btn) => {
        await navigator.clipboard.writeText(data.name + "\n" + data.password);
        btn.textContent = translate("common.copied");
      });
      button(panel, translate("account.back"), async () =>
        accounts((await api("list")).users),
      );
      await home();
    },
  );
  const field = accountForm.elements.password;
  field.autocomplete = "new-password";
  function generate() {
    const alphabet =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    field.value = Array.from(
      crypto.getRandomValues(new Uint8Array(24)),
      (n) => alphabet[n % 64],
    ).join("");
  }
  field.value = "";
  const actions = add(accountForm, "div", "", "row");
  button(actions, translate("auth.generatePassword"), generate);
  button(actions, translate("auth.copyPassword"), async () =>
    navigator.clipboard.writeText(field.value),
  );
  accountForm.insertBefore(actions, accountForm.querySelector(".primary"));
  for (const [name, enabled] of Object.entries(users)) {
    const row = add(panel, "div", "", "row");
    add(row, "div", name);
    button(row, translate("auth.resetPassword"), () => {
      openPanel(translate("auth.resetPassword") + " · " + name);
      form(
        panel,
        [password],
        translate("auth.revokeSessions"),
        async (data) => {
          await api("password", { ...data, name });
          location.reload();
        },
      );
    });
    if (name !== "root")
      button(row, enabled ? translate("account.disable") : translate("account.enable"), async () => {
        await api(enabled ? "disable" : "enable", { name });
        accounts((await api("list")).users);
      });
  }
}
const date = (t) =>
  new Date(t * 1000).toLocaleString(window.i18n.locale, { hour12: false });
function renderMcpLink(container, g, name, path) {
  const url = location.origin + path;
  const caption = add(container, "strong", "MCP");
  caption.insertAdjacentHTML(
    "afterbegin",
    '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7L12 5M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7L12 19"/></svg>',
  );
  caption.setAttribute("aria-label", translate("mcp.access"));
  const input = add(container, "input", "", "member-url");
  input.readOnly = true;
  input.value = url;
  input.setAttribute("aria-label", name + " · MCP");
  const actions = add(container, "div", "", "mcp-actions");
  for (const [key, value] of [
    ["common.copy", url],
    ["mcp.copyJson", JSON.stringify({ type: "http", url }, null, 2)],
  ]) {
    button(actions, translate(key), async (btn) => {
      await navigator.clipboard.writeText(value);
      btn.textContent = translate("common.copied");
      setTimeout(() => { btn.textContent = translate(key); }, 1600);
    });
  }
  button(actions, translate("team.resetLink"), () => {
    openPanel(translate("mcp.reset") + " · " + name);
    add(panel, "p", translate("mcp.resetHint"));
    form(panel, [password], translate("common.confirmReset"), async (data) => {
      await api("resetMCP", { ...data, id: g.ID, name });
      await detail(g, true);
    });
  });
}

async function detail(g, expanded = false) {
  const id = g.ID;
  const s = await api("detail", { id });
  openPanel(s.contestName || g.Title);
  const tasks = s.challenges || [];
  add(
    panel,
    "p",
    (s.teamName || g.Team) +
      " · " +
      translate("challenge.solved") +
      " " +
      tasks.filter((t) => t.status === "solved").length +
      " / " +
      tasks.length,
  );
  const members = add(panel, "div", "", "tools mcp-heading");
  add(members, "h3", translate("team.participants"));
  const slots = new Map();
  if (!ended(g)) {
    button(members, translate("mcp.show"), async (btn) => {
      const show = btn.getAttribute("aria-expanded") !== "true";
      const links = show ? await api("mcpLinks", { id }) : {};
      if (!members.isConnected) return;
      for (const [name, slot] of slots) {
        slot.replaceChildren();
        slot.hidden = !show || !links[name];
        if (!slot.hidden) renderMcpLink(slot, g, name, links[name]);
      }
      btn.setAttribute("aria-expanded", String(show));
      btn.textContent = translate(show ? "mcp.hide" : "mcp.show");
    });
    members.lastElementChild.setAttribute("aria-expanded", "false");
  }
  for (const m of s.members || []) {
    const row = add(panel, "div", "", "row");
    add(
      row,
      "div",
      m.name + (m.role === "captain" ? " · " + translate("team.captain") : ""),
    );
    const path = s.links?.[m.name];
    if (m.active && path) {
      row.classList.add("detail-link");
      const url = add(row, "input", "", "member-url");
      url.readOnly = true;
      url.type = "password";
      url.value = path;
      url.setAttribute("aria-label", m.name + " · " + translate("team.loginLink"));
      button(row, translate("common.copy"), async (btn) => {
        await navigator.clipboard.writeText(url.value);
        btn.textContent = translate("common.copied");
      });
    } else if (m.active) add(row, "small", translate("team.legacyLink"));
    if (m.active)
      button(row, translate("team.resetLink"), () => {
        openPanel(translate("team.resetLink") + " · " + m.name);
        add(
          panel,
          "p",
          translate("team.resetHint"),
        );
        form(panel, [password], translate("common.confirmReset"), async (data) =>
          showLinks(await api("rotate", { ...data, id, name: m.name })),
        );
      });
    if (m.active && !ended(g)) {
      const slot = add(row, "section", "", "mcp-strip");
      slot.hidden = true;
      slots.set(m.name, slot);
    }
  }
  if (expanded) members.querySelector("button")?.click();
  add(panel, "h3", translate("contest.results"));
  for (const t of tasks) {
    const row = add(panel, "div", "", "row");
    add(row, "div", t.category + " / " + t.title);
    add(
      row,
      t.solvedBy ? "b" : "small",
      t.solvedBy
        ? t.solvedBy + " · " + date(t.solvedAt)
        : (t.claims || []).join(", ") || translate("challenge.open"),
    );
  }
  add(panel, "h3", translate("activity.recent"));
  for (const e of s.recent || [])
    add(
      panel,
      "p",
      date(e.at) +
        "　" +
        e.by +
        " " +
        (e.type === "solved" ? translate("activity.solved") : translate("activity.reopened")) +
        " " +
        e.title,
    );
}
let refresh;
function home() {
  return refresh();
}
function footerHelp() {
  const help = add(document.body, "dialog", "", "footer-help");
  const section = add(help, "section");
  const bar = add(section, "div", "", "tools");
  const title = add(bar, "h2", translate("footer.help"));
  title.id = "footer-help-title";
  help.setAttribute("aria-labelledby", title.id);
  button(bar, translate("common.close"), () => help.close());
  add(section, "h3", translate("footer.tags"));
  add(
    section,
    "code",
    "div · p · span · small · br · b · strong · i · em · a[href] · img[src, alt]",
  );
  add(section, "p", translate("footer.description"));
  add(section, "p", translate("footer.example"));
  const example = '<a href="https://example.com">Example Team</a>';
  add(section, "pre", example);
  button(
    section,
    translate("common.copy"),
    async (btn) => {
      await navigator.clipboard.writeText(example);
      btn.textContent = translate("common.copied");
    },
    true,
  );
  bindDismiss(help);
  help.onclose = () => help.remove();
  help.showModal();
}

function actions(actor, users, identity, tools, update) {
  refresh = update;
  identity.replaceChildren();
  tools.replaceChildren();
  const accountMenu = menu(identity, actor + " ▾");
  if (actor !== "root")
    button(accountMenu, translate("account.rename"), () => {
      openPanel(translate("account.rename"));
      form(
        panel,
        [
          ["name", translate("account.newName")],
          ["current", translate("auth.currentPassword"), "password"],
        ],
        translate("common.save"),
        async (data) => {
          await api("rename", data);
          modal.close();
          await home();
        },
      );
    });
  button(accountMenu, translate("auth.changePassword"), () => {
    openPanel(translate("auth.changePassword"));
    form(
      panel,
      [
        ["current", translate("auth.currentPassword"), "password"],
        ["password", translate("auth.newPassword"), "password"],
        ["repeat", translate("auth.confirmPassword"), "password"],
      ],
      translate("auth.saveAndLogin"),
      async (data) => {
        if (data.password !== data.repeat)
          throw Error(translate("auth.passwordMismatch"));
        await api("selfPassword", {
          current: data.current,
          password: data.password,
        });
        location.reload();
      },
    );
  });
  button(accountMenu, translate("auth.logout"), async () => {
    await api("logout");
    location.reload();
  });

  if (actor === "root")
    button(tools, translate("site.settings"), async () => {
      const html = await fetch("/site-footer").then((r) => r.json());
      openPanel(translate("site.settings"));

      const f = form(
        panel,
        [["title", translate("footer.html"), "area"]],
        translate("common.save"),
        async (data) => {
          await api("footer", data);
          location.reload();
        },
      );
      const preview = add(panel, "div", "", "footer-preview");
      const field = f.elements.title;
      const heading = add(f, "div", "", "footer-heading");
      field.id = "footer-html";
      field.parentElement.replaceWith(heading);
      const label = add(heading, "label", translate("footer.html"));
      label.htmlFor = field.id;
      const help = add(heading, "button");
      help.type = "button";
      help.title = translate("footer.help");
      help.setAttribute("aria-label", help.title);
      help.setAttribute("aria-haspopup", "dialog");
      help.innerHTML =
        '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M9.1 9a3 3 0 1 1 4.6 2.5Q12 12.5 12 14M12 17h.01"/></svg>';
      help.onclick = footerHelp;
      heading.after(field);
      const warning = add(panel, "p", translate("footer.filtered"), "footer-warning");
      warning.setAttribute("role", "status");
      field.value = html;
      field.oninput = () => {
        warning.hidden = !renderFooter(preview, field.value);
      };
      field.oninput();
    });
  if (actor === "root")
    button(tools, translate("account.list"), () => accounts(users));
}
function menu(parent, label) {
  const box = add(parent, "details");
  add(box, "summary", label);
  const items = add(box, "aside");
  items.onclick = () => (box.open = false);
  return items;
}
document.addEventListener("keydown", (event) => {
  if (event.key !== "Escape" || document.querySelector("dialog[open]")) return;
  const box = document.querySelector("header details[open]");
  if (box) {
    box.open = false;
    box.querySelector("summary").focus();
  }
});
document.addEventListener("click", (event) => {
  for (const box of document.querySelectorAll("details[open]")) {
    if (!box.contains(event.target)) box.open = false;
  }
});
function ended(g) {
  return g.End > 0 && g.End <= Date.now() / 1000;
}
function localTime(seconds) {
  const d = new Date(seconds * 1000);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}
async function editGame(g) {
  const state = await api("detail", { id: g.ID });
  const members = state.members.filter((m) => m.active);
  openPanel(translate("contest.edit"));
  add(panel, "p", translate("team.rosterHint"));
  const fields = [
    ["title", translate("contest.name")],
    ["team", translate("team.name")],
  ];
  fields.push(["start", translate("contest.start"), "datetime-local"]);
  fields.push(
    ["end", translate("contest.end"), "datetime-local"],
    ["captain", translate("team.captain")],
    ["members", translate("team.optionalMembers"), "area"],
  );
  const f = form(panel, fields, translate("common.saveChanges"), async (data) => {
    prepareContest(data, g.ID === "original" && !g.End);
    const removed = members.filter(
      (m) => m.name !== data.captain.trim() && !data.members.includes(m.name),
    );
    if (
      removed.length &&
      !confirm(translate("team.confirmRemove", removed.map((m) => m.name).join(", ")))
    )
      return;
    const links = await api("edit", { ...data, id: g.ID });
    if (Object.keys(links).length) showLinks(links, [data.captain.trim(), ...data.members]);
    else modal.close();
    await home();
  });
  const inputs = f.elements;
  inputs.title.value = state.contestName || g.Title;
  inputs.team.value = state.teamName || g.Team;
  inputs.start.value = localTime(g.Start);
  if (g.End) inputs.end.value = localTime(g.End);
  else inputs.end.required = false;
  inputs.captain.value = members.find((m) => m.role === "captain")?.name || "";
  members
    .filter((m) => m.name !== inputs.captain.value)
    .forEach((m) => f.addMember(m.name));
}

export {
  actions,
  detail,
  api,
  form,
  password,
  username,
  createGame,
  editGame,
  error,
  openPanel,
  panel,
  modal,
  ended,
  date,
};
