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
    const input = add(add(f,"label",label),type === "area" ? "textarea" : "input");
    input.name = name;
    if (type !== "area") input.type = type;
    input.required = type !== "area";
    if (type === "password") input.minLength = 12;
    if (type === "area") input.rows = 4;
  }
  const btn = add(f,"button",submit,"primary");
  f.onsubmit = async event => {
    event.preventDefault();
    btn.disabled = true;
    try { await save(Object.fromEntries(new FormData(f))); }
    catch (e) { error(e.message); }
    finally { btn.disabled = false; }
  };
}
const password = ["password","密码（至少 12 个字符）","password"];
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
  form(panel,[username,password],"新增账号",async data=>{
    await api("add",data);
    accounts((await api("list")).users);
  });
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
    if (m.active) button(row,"重置链接",()=>{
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
  identity.textContent = actor;
  button(identity,"退出",async()=>{await api("logout");location.reload();});
  const tools = add(main,"div","","tools");
  add(tools,"h1","我的比赛");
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
      button(row,"导出配置",async()=>{
        const url = URL.createObjectURL(await api("export",{id:g.ID}));
        const link = document.createElement("a");
        link.href = url;
        link.download = g.ID+".json";
        link.click();
        setTimeout(()=>URL.revokeObjectURL(url),30000);
      });
      button(row,"查看详情",()=>detail(g));
    }
  }
}
home().catch(e=>error(e.message));
