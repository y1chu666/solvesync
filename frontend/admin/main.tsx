import React from "react";
import { useState, useEffect, useRef } from "react";
import { createRoot } from "react-dom/client";
import { motion, MotionConfig } from "motion/react";
import {
  Trophy,
  Plus,
  Search,
  CalendarDays,
  Ellipsis,
  ChevronRight,
  Users,
  Download,
  Pencil,
  Trash2,
  Monitor,
  Sun,
  Moon,
  Flag,
  CheckCheck,
  Timer,
} from "lucide-react";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { cva } from "class-variance-authority";
import {
  api,
  actions,
  detail,
  createGame,
  editGame,
  error,
  openPanel,
  panel,
  modal,
  form,
  password,
  username,
  ended,
  date,
} from "./forms.js";
import "./main.css";
const localeService = (window as any).i18n;
type MessageKey = keyof typeof import("../../web/locales/en.json");
const translate: (key: MessageKey, ...args: unknown[]) => string = localeService.t;
type Game = {
  ID: string;
  Title: string;
  Team: string;
  Owner: string;
  Start: number;
  End: number;
};
type Data = {
  actor?: string;
  setup?: boolean;
  games?: Game[];
  users?: Record<string, boolean>;
};
const labels = ["common.all", "contest.status.live", "contest.status.upcoming", "contest.status.finished"] as const;
const status = (g: Game) =>
  ended(g) ? 3 : g.Start > Date.now() / 1000 ? 2 : 1;
const badge = cva(
  "inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium",
  {
    variants: {
      tone: {
        1: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400",
        2: "bg-indigo-500/10 text-indigo-600 dark:text-indigo-300",
        3: "bg-zinc-500/10 text-muted",
      },
    },
  },
);
async function download(g: Game) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(await api("export", { id: g.ID }));
  link.download = g.ID + ".json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
function remove(g: Game, refresh: () => void) {
  openPanel(translate("contest.delete"));
  const hint = document.createElement("p");
  hint.textContent = translate("contest.deletePrompt", g.Title);
  panel.append(hint);
  const f = form(
    panel,
    [["confirm", translate("contest.name")]],
    translate("common.confirmDelete"),
    async (data) => {
      if (data.confirm !== g.Title) throw Error(translate("contest.nameMismatch"));
      await api("delete", { id: g.ID, confirm: data.confirm });
      modal.close();
      refresh();
    },
  );
  f.querySelector(".primary").classList.add("danger");
}
function Row({ g, refresh }: { g: Game; refresh: () => void }) {
  const phase = status(g) as 1 | 2 | 3;
  const Icon = [Flag, Flag, Timer, CheckCheck][phase];
  const show = () => detail(g).catch((e) => error(e.message));
  return (
    <motion.div
      initial={{ opacity: 0, y: 3 }}
      animate={{ opacity: 1, y: 0 }}
      className="flex items-center gap-2 px-3 sm:px-5 hover:bg-soft transition-colors"
    >
      <button
        onClick={show}
        className="flex flex-1 items-center text-left min-w-0 gap-4 py-5"
      >
        <span className="hidden sm:grid size-10 shrink-0 rounded-xl border bg-surface place-items-center text-muted">
          <Trophy size={19} />
        </span>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-3">
            <strong className="truncate text-base">{g.Title}</strong>
            <span className={badge({ tone: phase })}>
              <Icon size={13} />
              {translate(labels[phase])}
            </span>
          </div>
          <div className="mt-1.5 text-muted text-xs flex items-center gap-2">
            <Users size={14} />
            <span className="truncate">
              {g.Team || translate("team.nameNotSet")}
            </span>
            <span>·</span>
            <span className="truncate">{g.Owner}</span>
          </div>
          <div className="md:hidden text-muted text-xs mt-2">
            {g.Start ? date(g.Start) : translate("contest.original")}{" "}
            {g.End ? " – " + date(g.End) : ""}
          </div>
        </div>
        <div className="hidden md:flex w-55 gap-3 text-muted text-xs items-center tabular-nums">
          <CalendarDays size={16} />
          <div>
            {g.Start ? date(g.Start) : translate("contest.original")}
            {g.End > 0 && (
              <div className="mt-1">
                {translate("common.to")} {date(g.End)}
              </div>
            )}
          </div>
        </div>
        <span className="hidden sm:flex text-muted items-center gap-1 text-sm">
          {translate("contest.details")}
          <ChevronRight size={15} />
        </span>
      </button>
      <Menu.Root>
        <Menu.Trigger
          className="icon"
          aria-label={g.Title + " · " + translate("common.moreActions")}
        >
          <Ellipsis size={19} />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Content
            align="end"
            sideOffset={5}
            className="popup"
            onCloseAutoFocus={(e) => {
              if (modal.open) e.preventDefault();
            }}
          >
            {phase !== 3 && (
              <Menu.Item
                onSelect={() => editGame(g).catch((e) => error(e.message))}
              >
                <Pencil />
                {translate("contest.edit")}
              </Menu.Item>
            )}
            <Menu.Item
              onSelect={() => download(g).catch((e) => error(e.message))}
            >
              <Download />
              {translate("contest.export")}
            </Menu.Item>
            <Menu.Item className="danger" onSelect={() => remove(g, refresh)}>
              <Trash2 />
              {translate("contest.delete")}
            </Menu.Item>
          </Menu.Content>
        </Menu.Portal>
      </Menu.Root>
    </motion.div>
  );
}
function App() {
  const [locale, setLocale] = useState(localeService.locale);
  useEffect(() => {
    const update = () => setLocale(localeService.locale);
    addEventListener("localechange", update);
    return () => removeEventListener("localechange", update);
  }, []);
  const [data, set] = useState<Data>(null),
    [q, query] = useState(""),
    [tab, select] = useState(0);
  const [theme, change] = useState(
    localStorage.getItem("appearance") || "系统",
  );
  const themeKey = theme === "系统" ? "theme.system" : theme === "浅色" ? "theme.light" : "theme.dark";
  const Theme = theme === "系统" ? Monitor : theme === "浅色" ? Sun : Moon;
  const profile = useRef<HTMLDivElement>(null),
    tools = useRef<HTMLDivElement>(null),
    login = useRef<HTMLDivElement>(null);
  const refresh = async () => {
    try {
      set(await api("list"));
    } catch (e) {
      error(e.message);
    }
  };
  useEffect(() => {
    refresh();
  }, []);
  useEffect(() => {
    const mq = matchMedia("(prefers-color-scheme: dark)");
    const sync = () =>
      document.documentElement.classList.toggle(
        "dark",
        theme === "系统" ? mq.matches : theme === "深色",
      );
    sync();
    localStorage.setItem("appearance", theme);
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, [theme]);
  useEffect(() => {
    document.title = translate("contest.manager");
    if (!data) return;
    if (data.actor)
      actions(data.actor, data.users, profile.current, tools.current, refresh);
    else {
      const old = Array.from(login.current.querySelectorAll("input")).map(
        (input) => input.value,
      );
      login.current.replaceChildren();
      form(
        login.current,
        data.setup ? [password] : [username, password],
        data.setup ? translate("auth.createRoot") : translate("auth.login"),
        async (fields) => {
          await api(data.setup ? "setup" : "login", fields);
          await refresh();
        },
      );
      login.current.querySelectorAll("input").forEach((input, i) => {
        input.value = old[i] ?? "";
      });
    }
  }, [data, locale]);
  const games = (data?.games || [])
    .filter((g) =>
      [g.Title, g.Team, g.Owner]
        .join(" ")
        .toLowerCase()
        .includes(q.trim().toLowerCase()),
    )
    .sort((a, b) => status(a) - status(b));
  const visible = games.filter((g) => !tab || tab === status(g));
  return (
    <MotionConfig reducedMotion="user">
      <header className="bg-surface border-b">
        <nav className="max-w-6xl mx-auto px-5 flex h-16 items-center gap-3">
          <span className="grid size-8 rounded-lg bg-indigo-600 place-items-center text-white">
            <Trophy size={18} />
          </span>
          <strong className="text-base mr-auto truncate">
            {translate("contest.manager")}
          </strong>
          {React.createElement("language-picker")}
          <button
            className="icon"
            aria-label={
              translate("theme.label") +
              " · " +
              translate(themeKey)
            }
            title={
              translate("theme.label") +
              " · " +
              translate(themeKey)
            }
            onClick={() =>
              change(
                theme === "系统" ? "浅色" : theme === "浅色" ? "深色" : "系统",
              )
            }
          >
            <Theme size={18} />
          </button>
          <div ref={profile} />
        </nav>
      </header>
      {!data ? (
        <p className="text-center mt-20">{translate("common.loading")}</p>
      ) : !data.actor ? (
        <main className="flex flex-1 items-center justify-center px-4 py-12 auth">
          <motion.div
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            className="rounded-2xl border p-8 bg-surface shadow-lg shadow-black/5 w-full max-w-sm"
          >
            <div className="size-11 grid place-items-center bg-indigo-500/10 text-indigo-500 rounded-xl mb-6">
              <Trophy />
            </div>
            <h1>
              {data.setup
                ? translate("auth.setRootPassword")
                : translate("auth.managerLogin")}
            </h1>
            <p className="mt-2 mb-7">
              {data.setup
                ? translate("auth.setupHint")
                : translate("auth.loginHint")}
            </p>
            <div ref={login} />
          </motion.div>
        </main>
      ) : (
        <main className="w-full max-w-6xl mx-auto px-5 py-10 flex-1">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="mr-auto">{translate("contest.mine")}</h1>
            <div
              className="flex gap-2 max-sm:order-last max-sm:w-full"
              ref={tools}
            />
            <button className="primary" onClick={() => createGame()}>
              <Plus size={16} />
              {translate("contest.create")}
            </button>
          </div>
          <div className="flex items-center justify-between gap-3 flex-wrap mt-9 mb-4">
            <div className="flex rounded-xl bg-soft p-1 border max-w-full overflow-auto">
              {labels.map((label, i) => (
                <button
                  key={label}
                  aria-pressed={tab === i}
                  className="px-2 sm:px-4 py-2 rounded-lg text-muted text-[13px] aria-pressed:bg-surface aria-pressed:text-ink aria-pressed:shadow-sm whitespace-nowrap"
                  onClick={() => select(i)}
                >
                  {translate(label)}{" "}
                  <span className="text-xs opacity-70">
                    {i
                      ? games.filter((g) => status(g) === i).length
                      : games.length}
                  </span>
                </button>
              ))}
            </div>
            <label className="relative max-sm:w-full">
              <Search size={16} className="absolute left-3 top-3 text-muted" />
              <input
                className="pl-9!"
                type="search"
                placeholder={translate("contest.search")}
                value={q}
                onChange={(e) => query(e.target.value)}
              />
            </label>
          </div>
          <article className="divide-y bg-surface border rounded-2xl overflow-hidden shadow-sm shadow-black/3">
            {visible.map((g) => (
              <Row key={g.ID} g={g} refresh={refresh} />
            ))}
            {!visible.length && (
              <div className="text-center py-20 text-muted">
                <CalendarDays className="mx-auto mb-3" size={28} />
                {q ? translate("contest.noMatches") : translate("contest.empty")}
              </div>
            )}
          </article>
        </main>
      )}
    </MotionConfig>
  );
}
localeService.ready.then(() =>
  createRoot(document.getElementById("identity")).render(<App />),
);
