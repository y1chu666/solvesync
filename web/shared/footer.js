"use strict";
const repository = "https://github.com/y1chu666/solvesync";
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
const project = document.createElement("a");
project.href = repository;
project.target = "_blank";
project.rel = "noopener noreferrer";
project.setAttribute("aria-label", "GitHub · y1chu666/solvesync");
const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
icon.setAttribute("viewBox", "0 0 16 16");
icon.setAttribute("width", "15");
icon.setAttribute("height", "15");
icon.setAttribute("aria-hidden", "true");
const mark = document.createElementNS(icon.namespaceURI, "path");
mark.setAttribute("fill", "currentColor");
mark.setAttribute("d", "M8 0a8 8 0 0 0-2.53 15.59c.4.07.55-.17.55-.38v-1.49c-2.23.49-2.7-.95-2.7-.95-.36-.92-.89-1.17-.89-1.17-.73-.5.05-.49.05-.49.8.06 1.23.83 1.23.83.71 1.22 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.65-.89-3.65-3.96 0-.88.31-1.59.82-2.15-.08-.2-.35-1.02.08-2.12 0 0 .67-.22 2.2.82a7.64 7.64 0 0 1 4 0c1.53-1.04 2.2-.82 2.2-.82.43 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.08-1.88 3.75-3.66 3.95.29.25.54.74.54 1.49v2.2c0 .21.15.46.55.38A8 8 0 0 0 8 0Z");
icon.append(mark);
project.title = repository;
project.append(icon, "SolveSync");
const author = document.createElement("a");
author.href = "https://github.com/y1chu666";
author.target = "_blank";
author.rel = "noopener noreferrer";
author.textContent = "y1chu666";
const credit = document.createElement("div");
credit.className = "site-credit";
credit.append(project, " by ", author);
const extra = document.createElement("div");
siteFooter.append(credit,extra);
document.body.append(siteFooter);
fetch("/site-footer").then(r=>r.json()).then(html=>renderFooter(extra,html)).catch(()=>{});
if (!document.querySelector("#identity")) {
  new ResizeObserver(()=>{
    document.documentElement.style.setProperty("--footer-height",siteFooter.offsetHeight+"px");
    window.dispatchEvent(new Event("resize"));
  }).observe(siteFooter);
}
