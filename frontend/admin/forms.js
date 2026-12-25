"use strict";

const translate = window.i18n.t;
const errors = new Map([
  ["密码校验失败或请求过于频繁", "登录错误"],
  ["当前密码错误或请求过于频繁", "登录错误"],
  ["账号或密码错误，或请求过于频繁", "登录错误"],
  ["请检查名称、密码长度、时间范围及成员是否重复", "检查设置"],
  ["新密码须与原密码不同，长度为 至少 8 个字符，最多 256 字节", "密码要求"],
  ["仅限 root", "没有权限执行该操作"],
  ["无比赛管理权限", "没有权限执行该操作"],
  ["账号已变更", "会话已过期"],
  ["请登录", "会话已过期"],
  ["请求格式错误", "请求内容无效，请检查输入"],
  ["比赛名称不匹配或删除失败", "比赛名称不匹配"],
  ["请求来源无效", "没有权限执行该操作"],
  ["会话创建失败", "登录失败，请稍后重试。"],
  ["比赛暂不可用", "操作失败"],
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
      translate(errors.get(value.error) ?? value.error ?? "操作失败"),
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
  button(bar, translate("关闭"), panelDismiss.dismiss);
  queueMicrotask(panelDismiss.capture);
  if (!modal.open) modal.showModal();
}
modal.onclose = () => panel.replaceChildren();
function form(parent, fields, submit, save) {
  const f = add(parent, "form");
  for (const [name, label, type = "text"] of fields) {
    if (name === "members") {
      const group = add(f, "div", translate("队员（可选）"));
      const rows = add(group, "div");
      f.addMember = (value = "") => {
        const row = add(rows, "div", "", "member-line");
        const item = add(row, "input");
        item.name = "player";
        item.placeholder = translate("队员名称");
        item.value = value;
        button(row, translate("移除"), () => row.remove());
        if (!value) item.focus();
      };
      button(group, translate("＋ 添加队员"), () => f.addMember());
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
    if (type === "password") {
      input.minLength = 8;
      const wrap = add(input.parentNode, "span", "", "secret");
      wrap.append(input);
      const eye = add(wrap, "button");
      eye.type = "button";
      eye.innerHTML =
        '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3"/><path class="slash" d="M3 3L21 21"/></svg>';
      eye.title = translate("显示密码");
      eye.setAttribute("aria-label", eye.title);
      eye.onmousedown = (event) => event.preventDefault();
      eye.onclick = () => {
        const start = input.selectionStart,
          end = input.selectionEnd;
        input.type = input.type === "password" ? "text" : "password";
        eye.title =
          input.type === "password"
            ? translate("显示密码")
            : translate("隐藏密码");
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
const password = ["password", "密码（至少 8 个字符）", "password"];
const username = ["name", "账号"];
function showLinks(links) {
  openPanel(translate("成员登录链接"));
  add(panel, "p", translate("可在比赛详情中再次查看和复制登录链接。"));
  for (const [name, path] of Object.entries(links)) {
    const row = add(panel, "div", "", "row");
    row.classList.add("link-row");
    const box = add(row, "div", name);
    const field = add(box, "input");
    field.readOnly = true;
    field.value = location.origin + path;
    field.onclick = () => field.select();
    button(row, translate("复制"), async (btn) => {
      await navigator.clipboard.writeText(field.value);
      btn.textContent = translate("已复制");
    });
  }
}
function createGame() {
  openPanel(translate("新建比赛"));
  form(
    panel,
    [
      ["title", translate("比赛名称")],
      ["team", translate("队名")],
      [
        "start",
        translate("开始时间") + " · " + translate("本地时间"),
        "datetime-local",
      ],
      [
        "end",
        translate("结束时间") + " · " + translate("本地时间"),
        "datetime-local",
      ],
      ["captain", translate("队长")],
      ["members", translate("队员（可选）"), "area"],
    ],
    translate("创建比赛并生成链接"),
    async (data) => {
      for (const k of ["start", "end"]) data[k] = Date.parse(data[k]) / 1000;
      data.members = data.members
        .split("\n")
        .map((v) => v.trim())
        .filter(Boolean);
      const links = await api("create", data);
      showLinks(links);
      await home();
    },
  );
}
function accounts(users) {
  openPanel(translate("管理账号"));
  const accountForm = form(
    panel,
    [username, password],
    translate("新增账号"),
    async (data) => {
      await api("add", data);
      openPanel(translate("账号已创建"));
      add(panel, "p", translate("一次密码", data.name));
      button(panel, translate("复制账号和密码"), async (btn) => {
        await navigator.clipboard.writeText(data.name + "\n" + data.password);
        btn.textContent = translate("已复制");
      });
      button(panel, translate("返回账号管理"), async () =>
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
  button(actions, translate("生成密码"), generate);
  button(actions, translate("复制密码"), async () =>
    navigator.clipboard.writeText(field.value),
  );
  accountForm.insertBefore(actions, accountForm.querySelector(".primary"));
  for (const [name, enabled] of Object.entries(users)) {
    const row = add(panel, "div", "", "row");
    add(row, "div", name);
    button(row, translate("重设密码"), () => {
      openPanel(translate("重设密码") + " · " + name);
      form(
        panel,
        [password],
        translate("保存并注销该账号的会话"),
        async (data) => {
          await api("password", { ...data, name });
          location.reload();
        },
      );
    });
    if (name !== "root")
      button(row, enabled ? translate("停用") : translate("启用"), async () => {
        await api(enabled ? "disable" : "enable", { name });
        accounts((await api("list")).users);
      });
  }
}
const date = (t) =>
  new Date(t * 1000).toLocaleString(window.i18n.locale, { hour12: false });
async function detail(g) {
  const id = g.ID;
  const s = await api("detail", { id });
  openPanel(s.contestName || g.Title);
  const tasks = s.challenges || [];
  add(
    panel,
    "p",
    (s.teamName || g.Team) +
      " · " +
      translate("已解出") +
      " " +
      tasks.filter((t) => t.status === "solved").length +
      " / " +
      tasks.length,
  );
  add(panel, "h3", translate("参赛成员"));
  for (const m of s.members || []) {
    const row = add(panel, "div", "", "row");
    add(
      row,
      "div",
      m.name + (m.role === "captain" ? " · " + translate("队长") : ""),
    );
    const path = s.links?.[m.name];
    if (m.active && path) {
      row.classList.add("detail-link");
      const url = add(row, "input", "", "member-url");
      url.readOnly = true;
      url.value = location.origin + path;
      url.setAttribute("aria-label", m.name + " · " + translate("登录链接"));
      button(row, translate("复制"), async (btn) => {
        await navigator.clipboard.writeText(url.value);
        btn.textContent = translate("已复制");
      });
    } else if (m.active) add(row, "small", translate("旧链接未保存"));
    if (m.active && !ended(g))
      button(row, translate("重置链接"), () => {
        openPanel(translate("重置链接") + " · " + m.name);
        add(
          panel,
          "p",
          translate("原链接及现有登录会话将失效。请输入当前管理账号密码。"),
        );
        form(panel, [password], translate("确认重置"), async (data) =>
          showLinks(await api("rotate", { ...data, id, name: m.name })),
        );
      });
  }
  add(panel, "h3", translate("题目与解题记录"));
  for (const t of tasks) {
    const row = add(panel, "div", "", "row");
    add(row, "div", t.category + " / " + t.title);
    add(
      row,
      t.solvedBy ? "b" : "small",
      t.solvedBy
        ? t.solvedBy + " · " + date(t.solvedAt)
        : (t.claims || []).join(", ") || translate("未开始"),
    );
  }
  add(panel, "h3", translate("最近动态"));
  for (const e of s.recent || [])
    add(
      panel,
      "p",
      date(e.at) +
        "　" +
        e.by +
        " " +
        (e.type === "solved" ? translate("解出了") : translate("还原了")) +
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
  const title = add(bar, "h2", translate("页脚帮助"));
  title.id = "footer-help-title";
  help.setAttribute("aria-labelledby", title.id);
  button(bar, translate("关闭"), () => help.close());
  add(section, "h3", translate("页脚标签"));
  add(
    section,
    "code",
    "div · p · span · small · br · b · strong · i · em · a[href] · img[src, alt]",
  );
  add(section, "p", translate("页脚说明"));
  add(section, "p", translate("页脚示例"));
  const example = '<a href="https://example.com">Example Team</a>';
  add(section, "pre", example);
  button(
    section,
    translate("复制"),
    async (btn) => {
      await navigator.clipboard.writeText(example);
      btn.textContent = translate("已复制");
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
    button(accountMenu, translate("修改账号名称"), () => {
      openPanel(translate("修改账号名称"));
      form(
        panel,
        [
          ["name", translate("新账号名称")],
          ["current", translate("当前密码"), "password"],
        ],
        translate("保存"),
        async (data) => {
          await api("rename", data);
          modal.close();
          await home();
        },
      );
    });
  button(accountMenu, translate("修改密码"), () => {
    openPanel(translate("修改密码"));
    form(
      panel,
      [
        ["current", translate("当前密码"), "password"],
        ["password", translate("新密码（至少 8 个字符）"), "password"],
        ["repeat", translate("确认新密码"), "password"],
      ],
      translate("保存并重新登录"),
      async (data) => {
        if (data.password !== data.repeat)
          throw Error(translate("两次输入的新密码不一致"));
        await api("selfPassword", {
          current: data.current,
          password: data.password,
        });
        location.reload();
      },
    );
  });
  button(accountMenu, translate("退出"), async () => {
    await api("logout");
    location.reload();
  });

  if (actor === "root")
    button(tools, translate("站点设置"), async () => {
      const html = await fetch("/site-footer").then((r) => r.json());
      openPanel(translate("站点设置"));

      const f = form(
        panel,
        [["title", translate("页脚 HTML"), "area"]],
        translate("保存"),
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
      const label = add(heading, "label", translate("页脚 HTML"));
      label.htmlFor = field.id;
      const help = add(heading, "button");
      help.type = "button";
      help.title = translate("页脚帮助");
      help.setAttribute("aria-label", help.title);
      help.setAttribute("aria-haspopup", "dialog");
      help.innerHTML =
        '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><path d="M9.1 9a3 3 0 1 1 4.6 2.5Q12 12.5 12 14M12 17h.01"/></svg>';
      help.onclick = footerHelp;
      heading.after(field);
      const warning = add(panel, "p", translate("页脚过滤"), "footer-warning");
      warning.setAttribute("role", "status");
      field.value = html;
      field.oninput = () => {
        warning.hidden = !renderFooter(preview, field.value);
      };
      field.oninput();
    });
  if (actor === "root")
    button(tools, translate("账号管理"), () => accounts(users));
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
  const upcoming = g.Start > Date.now() / 1000;
  openPanel(translate("编辑比赛"));
  add(panel, "p", translate("名单说明"));
  const fields = [
    ["title", translate("比赛名称")],
    ["team", translate("队名")],
  ];
  if (upcoming) fields.push(["start", translate("开始时间"), "datetime-local"]);
  fields.push(
    ["end", translate("结束时间"), "datetime-local"],
    ["captain", translate("队长")],
    ["members", translate("队员（可选）"), "area"],
  );
  const f = form(panel, fields, translate("保存修改"), async (data) => {
    data.start = upcoming ? Date.parse(data.start) / 1000 : g.Start;
    data.end = data.end ? Date.parse(data.end) / 1000 : 0;
    data.members = data.members
      .split("\n")
      .map((v) => v.trim())
      .filter(Boolean);
    const removed = members.filter(
      (m) => m.name !== data.captain.trim() && !data.members.includes(m.name),
    );
    if (
      removed.length &&
      !confirm(translate("确认移除", removed.map((m) => m.name).join(", ")))
    )
      return;
    const links = await api("edit", { ...data, id: g.ID });
    if (Object.keys(links).length) showLinks(links);
    else modal.close();
    await home();
  });
  const inputs = f.elements;
  inputs.title.value = state.contestName || g.Title;
  inputs.team.value = state.teamName || g.Team;
  if (upcoming) inputs.start.value = localTime(g.Start);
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
