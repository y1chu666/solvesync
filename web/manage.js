"use strict";
const main = document.querySelector("main");
const modal = document.querySelector("dialog");
const panel = modal.querySelector("section");
const identity = document.querySelector("#identity");
const notice = document.querySelector("output");
let timer;
function error(message) {
  clearTimeout(timer);
  (modal.open ? panel : document.body).append(notice);
  notice.hidden = false;
  notice.textContent = message;
  timer = setTimeout(() => notice.hidden = true, 4500);
}
async function api(action, data = {}) {
  const response = await fetch("/manage/api", {
    method: "POST", headers: {"X-Manager":"1","Content-Type":"application/json"},
    body: JSON.stringify({...data, action})
  });
  if (response.status === 401 && action === "list") return {};
  if (response.status === 401 && action !== "login") location.reload();
  if (response.ok && action === "export") return response.blob();
  const value = await response.json();
  if (!response.ok) throw Error(value.error);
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
    try { await handler(btn); } catch (e) { error(e.message); }
    finally { btn.disabled = false; }
  };
}
function openPanel(title) {
  panel.replaceChildren();
  const bar = add(panel,"div","","tools");
  add(bar,"h2",title);
  button(bar,"关闭",()=>modal.close());
  if (!modal.open) modal.showModal();
}
modal.onclose = () => panel.replaceChildren();
function form(parent, fields, submit, save) {
  const f = add(parent,"form");
  for (const [name,label,type = "text"] of fields) {
    if (name === "members") {
      const group = add(f,"div","队员（可选）");
      const rows = add(group,"div");
      f.addMember = (value = "") => {
        const row = add(rows,"div","","member-line");
        const item = add(row,"input");
        item.name = "player";
        item.placeholder = "队员名称";
        item.value = value;
        button(row,"移除",()=>row.remove());
        if (!value) item.focus();
      };
      button(group,"＋ 添加队员",()=>f.addMember());
      continue;
    }
    const input = add(add(f,"label",label),type === "area" ? "textarea" : "input");
    input.name = name;
    if (type !== "area") input.type = type;
    input.required = type !== "area";
    if (type === "password") {
      input.minLength = 8;
      const wrap = add(input.parentNode,"span","","secret");
      wrap.append(input);
      const eye = add(wrap,"button");
      eye.type = "button";
      eye.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3"/><path class="slash" d="M3 3L21 21"/></svg>';
      eye.title = "显示密码";
      eye.setAttribute("aria-label",eye.title);
      eye.onmousedown = event => event.preventDefault();
      eye.onclick = () => {
        const start = input.selectionStart, end = input.selectionEnd;
        input.type = input.type === "password" ? "text" : "password";
        eye.title = input.type === "password" ? "显示密码" : "隐藏密码";
        eye.setAttribute("aria-label",eye.title);
        input.focus();
        input.setSelectionRange(start,end);
      };
    }
    if (type === "area") input.rows = 4;
  }
  const btn = add(f,"button",submit,"primary");
  f.onsubmit = async event => {
    event.preventDefault();
    btn.disabled = true;
    try {
      const values = new FormData(f);
      if (f.addMember) values.set("members",values.getAll("player").join("\n"));
      values.delete("player");
      await save(Object.fromEntries(values));
    }
    catch (e) { error(e.message); }
    finally { btn.disabled = false; }
  };
  return f;
}
const password = ["password","密码（至少 8 个字符）","password"];
const username = ["name","账号"];
function showLinks(links) {
  openPanel("成员登录链接");
  add(panel,"p","链接仅在本次操作后显示。请分别发送给对应成员。");
  for (const [name,path] of Object.entries(links)) {
    const row = add(panel,"div","","row");
    const box = add(row,"div",name);
    const field = add(box,"input");
    field.readOnly = true;
    field.value = location.origin + path;
    field.onclick = () => field.select();
    button(row,"复制链接",async btn => {
      await navigator.clipboard.writeText(field.value);
      btn.textContent = "已复制";
    });
  }
}
function createGame() {
  openPanel("新建比赛");
  form(panel,[["title","比赛名称"],["team","队名"],["start","开始时间（本地）","datetime-local"],
    ["end","结束时间（本地）","datetime-local"],["captain","队长"],["members","队员（每行一名，可留空）","area"]],
    "创建比赛并生成链接",async data => {
      for (const k of ["start","end"]) data[k] = Date.parse(data[k])/1000;
      data.members = data.members.split("\n").map(v=>v.trim()).filter(Boolean);
      const links = await api("create",data);
      showLinks(links);
      await home();
    });
}
function accounts(users) {
  openPanel("管理账号");
  const accountForm = form(panel,[username,password],"新增账号",async data=>{
    await api("add",data);
    openPanel("账号已创建");
    add(panel,"p","账号 "+data.name+" 的密码仅在此处提供一次。");
    button(panel,"复制账号和密码",async btn=>{
      await navigator.clipboard.writeText(data.name+"\n"+data.password);
      btn.textContent="已复制";
    });
    button(panel,"返回账号管理",async()=>accounts((await api("list")).users));
    await home();
  });
  const field = accountForm.elements.password;
  field.autocomplete = "new-password";
  function generate() {
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    field.value = Array.from(crypto.getRandomValues(new Uint8Array(24)),n=>alphabet[n%64]).join("");
  }
  field.value = "";
  const actions = add(accountForm,"div","","row");
  button(actions,"生成密码",generate);
  button(actions,"复制密码",async()=>navigator.clipboard.writeText(field.value));
  accountForm.insertBefore(actions,accountForm.querySelector(".primary"));
  for (const [name,enabled] of Object.entries(users)) {
    const row = add(panel,"div","","row");
    add(row,"div",name);
    button(row,"重设密码",()=>{
      openPanel("重设密码 · "+name);
      form(panel,[password],"保存并注销该账号的会话",async data=>{
        await api("password",{...data,name});
        location.reload();
      });
    });
    if (name !== "root") button(row,enabled?"停用":"启用",async()=>{
      await api(enabled?"disable":"enable",{name});
      accounts((await api("list")).users);
    });
  }
}
const date = t => new Date(t*1000).toLocaleString("zh-CN",{hour12:false});
async function detail(g) {
  const id = g.ID;
  const s = await api("detail",{id});
  openPanel(s.contestName || g.Title);
  const tasks = s.challenges || [];
  add(panel,"p",(s.teamName || g.Team)+" · 已解出 "+tasks.filter(t=>t.status==="solved").length+" / "+tasks.length);
  add(panel,"h3","参赛成员");
  for (const m of s.members || []) {
    const row = add(panel,"div","","row");
    add(row,"div",m.name+(m.role==="captain"?" · 队长":""));
    const path = s.links?.[m.name];
    if (m.active && path) {
      const url = add(row,"input","","member-url");
      url.readOnly = true;
      url.value = location.origin + path;
      url.setAttribute("aria-label",m.name+" 登录链接");
      button(row,"复制",async btn=>{
        await navigator.clipboard.writeText(url.value);
        btn.textContent = "已复制";
      });
    } else if (m.active) add(row,"small","旧链接未保存");
    if (m.active && !ended(g)) button(row,"重置链接",()=>{
      openPanel("重置登录链接 · "+m.name);
      add(panel,"p","原链接及现有登录会话将失效。请输入当前管理账号密码。");
      form(panel,[password],"确认重置",async data=>showLinks(await api("rotate",{...data,id,name:m.name})));
    });
  }
  add(panel,"h3","题目与解题记录");
  for (const t of tasks) {
    const row = add(panel,"div","","row");
    add(row,"div",t.category+" / "+t.title);
    add(row,t.solvedBy?"b":"small",t.solvedBy?t.solvedBy+" · "+date(t.solvedAt):(t.claims||[]).join("、")||"未开始");
  }
  add(panel,"h3","最近动态");
  for (const e of s.recent || []) add(panel,"p",date(e.at)+"　"+e.by+(e.type==="solved"?" 解出了 ":" 还原了 ")+e.title);
}
async function home() {
  const {actor,setup,games,users} = await api("list");
  main.replaceChildren();
  identity.replaceChildren();
  if (!actor) {
    const box = add(main,"div","","login");
    add(box,"h1",setup?"设置 root 密码":"登录比赛管理");
    add(box,"p",setup?"首次使用，请为系统管理员设置密码。":"使用管理账号安排比赛并查看战绩。");
    form(box,setup?[password]:[username,password],setup?"创建 root 账号":"登录",async data=>{
      await api(setup?"setup":"login",data);
      await home();
    });
    return;
  }
  const accountMenu = menu(identity,actor+" ▾");
  if (actor !== "root") button(accountMenu,"修改账号名称",()=>{
    openPanel("修改账号名称");
    form(panel,[["name","新账号名称"],["current","当前密码","password"]],"保存",async data=>{
      await api("rename",data);
      modal.close();
      await home();
    });
  });
  button(accountMenu,"修改密码",()=>{
    openPanel("修改密码");
    form(panel,[["current","当前密码","password"],["password","新密码（至少 8 个字符）","password"],["repeat","确认新密码","password"]],"保存并重新登录",async data=>{
      if (data.password !== data.repeat) throw Error("两次输入的新密码不一致");
      await api("selfPassword",{current:data.current,password:data.password});
      location.reload();
    });
  });
  button(accountMenu,"退出",async()=>{await api("logout");location.reload();});
  const tools = add(main,"div","","tools");
  add(tools,"h1","我的比赛");
  if (actor==="root") button(tools,"站点设置",async()=>{
    const html = await fetch("/site-footer").then(r=>r.json());
    openPanel("站点设置");
    add(panel,"p","自定义内容显示在 GitHub 项目地址下方。支持文字、链接、图片、加粗和斜体。链接与图片请使用完整的 HTTP 或 HTTPS 地址。");
    const f = form(panel,[["title","页脚 HTML","area"]],"保存",async data=>{
      await api("footer",data);
      location.reload();
    });
    const preview = add(panel,"div","","footer-preview");
    const field = f.elements.title;
    field.value = html;
    field.oninput = ()=>renderFooter(preview,field.value);
    field.oninput();
  });
  if (actor==="root") button(tools,"账号管理",()=>accounts(users));
  button(tools,"＋ 新建比赛",createGame,true);
  const now = Date.now()/1000;
  const groups = {"进行中":[],"即将开始":[],"历史比赛":[]};
  for (const g of games) groups[g.Start>now?"即将开始":g.End && g.End<=now?"历史比赛":"进行中"].push(g);
  for (const [label,items] of Object.entries(groups)) {
    add(main,"h3",label+"　"+items.length);
    const list = add(main,"article");
    if (!items.length) add(list,"div","暂无比赛","row");
    for (const g of items) {
      const row = add(list,"div","","row");
      const info = add(row,"div");
      add(info,"strong",g.Title);
      add(info,"small",[g.Team,g.Owner,g.End?date(g.Start)+" — "+date(g.End):"原看板"].filter(Boolean).join("　·　"));
      button(row,"查看详情",()=>detail(g));
      const more = menu(row,"···");
      if (!ended(g)) button(more,"编辑比赛",()=>editGame(g));
      button(more,"导出配置",async()=>{
        const url = URL.createObjectURL(await api("export",{id:g.ID}));
        const link = document.createElement("a");
        link.href = url;
        link.download = g.ID+".json";
        link.click();
        setTimeout(()=>URL.revokeObjectURL(url),30000);
      });
      button(more,"删除比赛",()=>{
        openPanel("删除比赛");
        add(panel,"p","删除后比赛入口与成员链接将失效。请输入比赛名称「"+g.Title+"」确认。");
        form(panel,[["confirm","比赛名称"]],"确认删除",async data=>{
          if(data.confirm!==g.Title) throw Error("比赛名称不匹配");
          await api("delete",{id:g.ID,confirm:data.confirm});
          modal.close();
          await home();
        });
        panel.querySelector(".primary").classList.add("danger");
      });
      more.lastElementChild.classList.add("danger");
    }
  }
}
home().catch(e=>error(e.message));

function menu(parent,label) {
  const box = add(parent,"details");
  add(box,"summary",label);
  const items = add(box,"aside");
  items.onclick = () => box.open = false;
  return items;
}
document.addEventListener("click",event=>{
  for (const box of document.querySelectorAll("details[open]")) {
    if (!box.contains(event.target)) box.open = false;
  }
});
function ended(g) {
  return g.End > 0 && g.End <= Date.now()/1000;
}
function localTime(seconds) {
  const d = new Date(seconds*1000);
  return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16);
}
async function editGame(g) {
  const state = await api("detail",{id:g.ID});
  const members = state.members.filter(m=>m.active);
  const upcoming = g.Start>Date.now()/1000;
  openPanel("编辑比赛");
  add(panel,"p","从名单中移除成员会使其链接和会话失效，历史解题记录保留。更换队长时，请将原队长加入队员名单以保留其资格。");
  const fields = [["title","比赛名称"],["team","队名"]];
  if (upcoming) fields.push(["start","开始时间","datetime-local"]);
  fields.push(["end","结束时间","datetime-local"],["captain","队长"],["members","队员（每行一名）","area"]);
  const f = form(panel,fields,"保存修改",async data=>{
    data.start = upcoming ? Date.parse(data.start)/1000 : g.Start;
    data.end = data.end ? Date.parse(data.end)/1000 : 0;
    data.members = data.members.split("\n").map(v=>v.trim()).filter(Boolean);
    const removed = members.filter(m=>m.name!==data.captain.trim()&&!data.members.includes(m.name));
    if (removed.length && !confirm("确认移除 "+removed.map(m=>m.name).join("、")+"？")) return;
    const links = await api("edit",{...data,id:g.ID});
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
  inputs.captain.value = members.find(m=>m.role==="captain")?.name || "";
  members.filter(m=>m.name!==inputs.captain.value).forEach(m=>f.addMember(m.name));
}
