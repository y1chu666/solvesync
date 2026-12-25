import { readFileSync, readdirSync } from "node:fs";
import assert from "node:assert/strict";
import vm from "node:vm";
const read = (path) =>
  readFileSync(new URL("../web/" + path, import.meta.url), "utf8");
const base = JSON.parse(read("locales/en.json"));
for (const key of Object.keys(base)) {
  assert.match(key, /^[a-z][a-zA-Z0-9]*(?:\.[a-z][a-zA-Z0-9]*)+$/);
}
const params = (value) => value.match(/\{\d+\}/g)?.sort() ?? [];
for (const file of readdirSync(new URL("../web/locales/", import.meta.url))) {
  const data = JSON.parse(read("locales/" + file));
  assert.deepEqual(Object.keys(data).sort(), Object.keys(base).sort(), file);
  for (const [id, value] of Object.entries(data)) {
    assert.ok(value.trim(), file + id);
    assert.deepEqual(params(value), params(base[id]), file + id);
  }
}
const window = { dispatchEvent() {} };
const requests = [];
vm.runInNewContext(read("shared/i18n.js"), {
  window,
  document: { documentElement: {} },
  navigator: { languages: ["pt-BR", "zh-HK"] },
  Event,
  HTMLElement: class {},
  customElements: { define() {} },
  addEventListener() {},
  fetch: async (path) => {
    requests.push(path);
    return { ok: true, json: () => JSON.parse(read(path.slice(1))) };
  },
});
await window.i18n.ready;
assert.deepEqual(requests, ["/locales/zh-tw.json"]);
assert.equal(window.i18n.detect(["it", "de-AT"]), "de");
assert.equal(window.i18n.detect(["it"]), "en");
assert.equal(window.i18n.detect(["zh-Hans-HK"]), "zh-CN");
assert.ok(window.i18n.t("contest.deletePrompt", "$&{0}").includes("$&{0}"));
console.log(Object.keys(base).length, "messages per locale");

for (const path of [
  "board/app.js",
  "board/index.html",
  "../frontend/admin/main.tsx",
  "../frontend/admin/forms.js",
  "shared/i18n.js",
  "shared/dialog.js",
]) {
  const source = read(path);
  const pattern =
    /(?:\b(?:tr|translate|t)\(\s*|data-(?:message|aria-label|placeholder)=)"([^"]+)"/g;
  for (const [, id] of source.matchAll(pattern))
    assert.ok(Object.hasOwn(base, id), path + " " + id);
  assert.doesNotMatch(source, /translate\(\s*translate\(/);
}
