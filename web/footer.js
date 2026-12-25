"use strict";
const repository = "";
function renderFooter(target, html) {
  const template = document.createElement("template");
  template.innerHTML = html;
  target.replaceChildren();
  let filtered = false;
  function append(parent, source, depth) {
    if (depth > 12) { filtered = true; return; }
    for (const child of source.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        parent.append(child.data);
        continue;
      }
      if (child.nodeType !== Node.ELEMENT_NODE) continue;
      if (!["A","B","STRONG","I","EM","SPAN","SMALL","BR","IMG","DIV","P"].includes(child.tagName)) {
        filtered = true;
        if (["SECTION","ARTICLE","FOOTER","HEADER","MAIN","CENTER","LABEL","FIGURE","FIGCAPTION"].includes(child.tagName)) {
          append(parent,child,depth+1);
        }
        continue;
      }
      const allowed = child.tagName === "A" ? ["href","target","rel"] : child.tagName === "IMG" ? ["src","alt"] : [];
      if (child.getAttributeNames().some(name => !allowed.includes(name))) filtered = true;
      const node = document.createElement(child.tagName.toLowerCase());
      if (child.tagName === "A" || child.tagName === "IMG") {
        const attr = child.tagName === "A" ? "href" : "src";
        const value = child.getAttribute(attr) || "";
        const protocol = attr === "href" ? /^https?:\/\//i : /^https:\/\//i;
        if (!protocol.test(value) || !URL.canParse(value)) {
          filtered = true;
          if (attr === "href") append(parent,child,depth+1);
          continue;
        }
        node.referrerPolicy = "no-referrer";
        node.setAttribute(attr,value);
        if (attr === "href") {
          node.target = "_blank";
          node.rel = "noopener noreferrer";
        } else node.alt = child.alt || "";
      }
      parent.append(node);
      append(node,child,depth+1);
    }
  }
  append(target,template.content,0);
  return filtered;
}
const siteFooter = document.createElement("footer");
siteFooter.className = "site-footer";
const project = document.createElement(repository ? "a" : "span");
project.textContent = repository || "GitHub 项目地址（待发布）";
if (repository) project.href = repository;
const extra = document.createElement("div");
siteFooter.append(project,extra);
document.body.append(siteFooter);
fetch("/site-footer").then(r=>r.json()).then(html=>renderFooter(extra,html)).catch(()=>{});
if (!document.querySelector("#identity")) {
  new ResizeObserver(()=>{
    document.documentElement.style.setProperty("--footer-height",siteFooter.offsetHeight+"px");
    window.dispatchEvent(new Event("resize"));
  }).observe(siteFooter);
}
