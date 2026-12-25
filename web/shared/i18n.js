window.i18n = (() => {
  const names = {
    "zh-CN": "简体中文",
    "zh-TW": "繁體中文",
    en: "English",
    ja: "日本語",
    ko: "한국어",
    ru: "Русский",
    fr: "Français",
    de: "Deutsch",
    es: "Español",
  };
  const key = "solvesync.language";
  let mode = "auto",
    generation = 0,
    language,
    messages = {};
  function detect(preferences) {
    for (const tag of preferences) {
      try {
        const locale = new Intl.Locale(tag);
        if (locale.language === "zh")
          return locale.maximize().script === "Hant" ? "zh-TW" : "zh-CN";
        if (Object.hasOwn(names, locale.language)) return locale.language;
      } catch {}
    }
    return "en";
  }
  function t(id, ...args) {
    return (messages[id] ?? id).replace(/\{(\d+)\}/g, (_, n) => args[n] ?? "");
  }
  async function change(choice, save = false) {
    const version = ++generation;
    const next = Object.hasOwn(names, choice) ? choice : "auto";
    const code =
      next === "auto"
        ? detect(
            navigator.languages?.length
              ? navigator.languages
              : [navigator.language],
          )
        : next;
    if (code !== language) {
      try {
        const response = await fetch(
          "/locales/" + code.toLowerCase() + ".json",
        );
        if (!response.ok) throw Error();
        const data = await response.json();
        if (version !== generation) return;
        messages = data;
        language = code;
      } catch {
        if (version !== generation || language) return;
        if (code !== "en") return change("en");
        language = "zh-CN";
      }
    }
    mode = next;
    if (save) {
      try {
        localStorage.setItem(key, mode);
      } catch {}
    }
    document.documentElement.lang = language;
    window.dispatchEvent(new Event("localechange"));
  }
  class LanguagePicker extends HTMLElement {
    connectedCallback() {
      this.innerHTML =
        '<button type="button" aria-expanded="false"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 8 6 6M4 14l6-6 2-3M2 5h12M7 2h1m14 20-5-10-5 10m2-4h6"/></svg></button><div hidden></div>';
      const [trigger, list] = this.children;
      const close = () => {
        list.hidden = true;
        trigger.setAttribute("aria-expanded", "false");
      };
      const update = () => {
        trigger.title = t("language.label") + " · " + names[language];
        trigger.setAttribute("aria-label", trigger.title);
        list.replaceChildren();
        for (const [code, name] of Object.entries({
          auto: t("language.browser"),
          ...names,
        })) {
          const option = document.createElement("button");
          option.type = "button";
          option.lang = code === "auto" ? language : code;
          option.textContent = name;
          option.setAttribute("aria-pressed", String(mode === code));
          option.onmousedown = (event) => event.preventDefault();
          option.onclick = () => {
            close();
            trigger.focus();
            change(code, true);
          };
          list.append(option);
        }
      };
      trigger.onclick = () => {
        if (!list.hidden) return close();
        list.hidden = false;
        trigger.setAttribute("aria-expanded", "true");
        list.querySelector('[aria-pressed="true"]').focus();
      };
      this.onkeydown = (e) => {
        if (e.key === "Escape") {
          close();
          trigger.focus();
        }
        if (!list.hidden && ["ArrowDown", "ArrowUp"].includes(e.key)) {
          e.preventDefault();
          const options = [...list.children];
          options[
            (options.indexOf(e.target) +
              (e.key === "ArrowDown" ? 1 : -1) +
              options.length) %
              options.length
          ].focus();
        }
      };
      this.onfocusout = (e) => {
        if (!this.contains(e.relatedTarget)) close();
      };
      this.controller = new AbortController();
      const opts = { signal: this.controller.signal };
      document.addEventListener(
        "pointerdown",
        (e) => {
          if (!this.contains(e.target)) close();
        },
        opts,
      );
      window.addEventListener("localechange", update, opts);
      update();
    }
    disconnectedCallback() {
      this.controller?.abort();
    }
  }
  customElements.define("language-picker", LanguagePicker);
  addEventListener("storage", (e) => {
    if (e.key === key || !e.key) change(e.newValue);
  });
  addEventListener("languagechange", () => {
    if (mode === "auto") change(mode);
  });
  try {
    mode = localStorage.getItem(key) || mode;
  } catch {}
  return {
    t,
    detect,
    ready: change(mode),
    get locale() {
      return language;
    },
  };
})();
