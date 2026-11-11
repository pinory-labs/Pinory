import {
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
  type ReactNode,
} from "react";
import { createRoot } from "react-dom/client";
import { AppsLauncher } from "./AppsLauncher";
import { SettingsPageFrame, type SettingsPageKey } from "./SettingsPageFrame";
import {
  ArrowDown,
  ArrowRight,
  Bot,
  Check,
  CheckCheck,
  ChevronDown,
  CircleHelp,
  Clipboard,
  Clock3,
  Copy,
  File,
  FileText,
  Folder,
  FolderOpen,
  GitBranch,
  Headphones,
  Image,
  LayoutGrid,
  ListChecks,
  LoaderCircle,
  LockKeyhole,
  LogOut,
  Menu,
  Mic,
  Moon,
  MoreHorizontal,
  Paperclip,
  PanelLeft,
  PanelRight,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Sun,
  ThumbsUp,
  Trash2,
  Volume2,
  WandSparkles,
  Wrench,
  X,
} from "lucide-react";
import "../styles.css";
import "./preview.css";
type Page = "workspace" | "app" | "settings";
type SettingsPage = SettingsPageKey;
type RightPanel = "chat" | "review" | "browser" | "plugin";
type Attachment = { id: number; name: string; image: boolean };
type SessionRow = {
  title: string;
  time: string;
  branch: string;
  depth?: number;
  hasChildren?: boolean;
};
type AppRow = {
  key: string;
  label: string;
  packageId: string;
  packageName: string;
  icon: "folder" | "code" | "chart";
};
const baseButton =
  "inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md px-2.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 disabled:pointer-events-none disabled:opacity-45";
const button = `${baseButton} border border-[#d9e0e5] bg-white text-[#35424c] hover:bg-[#f2f6f8]`;
const quietButton = `${baseButton} text-[#586873] hover:bg-[#edf2f5]`;
const field =
  "h-9 rounded-md border border-[#d9e0e5] bg-white px-3 text-sm text-[#293740] outline-none focus:border-sky-600 focus:ring-2 focus:ring-sky-600/15";
function IconButton({
  label,
  children,
  onClick,
  className = "",
  disabled = false,
}: {
  label: string;
  children: ReactNode;
  onClick?: () => void;
  className?: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className={`inline-flex size-8 shrink-0 items-center justify-center rounded-md text-[#60717d] transition hover:bg-[#edf2f5] hover:text-[#293740] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-500 ${className}`}
    >
      {children}
    </button>
  );
}
function App() {
  const [page, setPage] = useState<Page>("workspace");
  const [settingsPage, setSettingsPage] = useState<SettingsPage>("account");
  const [settingsReturnPage, setSettingsReturnPage] = useState<"workspace" | "app">("workspace");
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [themeSkin, setThemeSkin] = useState<"default" | "ember">("default");
  const [mobileNav, setMobileNav] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(() => window.innerWidth >= 1280);
  const [rightPanel, setRightPanel] = useState<RightPanel>("review");
  const [projectOpen, setProjectOpen] = useState(false);
  const [allApps, setAllApps] = useState(false);
  const [appsExpanded, setAppsExpanded] = useState(true);
  const [appView, setAppView] = useState<"list" | "icons">("list");
  const [pinnedApps, setPinnedApps] = useState(["文件", "早安收银"]);
  const [appOrder, setAppOrder] = useState(["文件", "早安收银", "任务"]);
  const [session, setSession] = useState("本周订单整理");
  const [activeApp, setActiveApp] = useState("文件");
  const [openApps, setOpenApps] = useState<string[]>([]);
  const [openMenu, setOpenMenu] = useState("");
  const settingsNavigation = useRef<HTMLDetailsElement>(null);
  const [composer, setComposer] = useState("");
  const [messages, setMessages] = useState([
    {
      role: "user",
      text: "帮我整理一下本周订单处理情况，并找出还没完成的事项。",
      time: "10:41",
    },
    {
      role: "assistant",
      text: "本周共有 18 笔订单，其中 15 笔已完成，3 笔仍待处理。",
      time: "10:42",
    },
  ]);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [selectedSkills, setSelectedSkills] = useState<string[]>([]);
  const streaming = false;
  const [contextPruning, setContextPruning] = useState(false);
  const [toolOpen, setToolOpen] = useState(true);
  const [planOpen, setPlanOpen] = useState(false);
  const [saved, setSaved] = useState(false);
  const [promptScope, setPromptScope] = useState<"project" | "global">(
    "project",
  );
  const [appearanceScope, setAppearanceScope] = useState<"project" | "global">("project");
  const [projectSkin, setProjectSkin] = useState<string | null>(null);
  const [promptKind, setPromptKind] = useState("agents");
  const [extensionTab, setExtensionTab] = useState<
    "apps" | "plugins" | "skills"
  >("apps");
  const [selectedExtension, setSelectedExtension] = useState("早安收银");
  const [extensionAddOpen, setExtensionAddOpen] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const appCatalog: AppRow[] = [
    { key: "files", label: "文件", packageId: "pinory-files", packageName: "Pinory Files", icon: "folder" },
    { key: "cashier", label: "早安收银", packageId: "zao-an-cashier", packageName: "Zaoan Cashier", icon: "code" },
    { key: "tasks", label: "任务", packageId: "pinory-tasks", packageName: "Pinory Tasks", icon: "chart" },
  ];
  const appByName = new Map(appCatalog.map((app) => [app.label, app]));
  const displayedApps = appOrder
    .map((name) => appByName.get(name))
    .filter((app): app is AppRow => Boolean(app))
    .filter((app) => allApps || pinnedApps.includes(app.label));
  const sessions: SessionRow[] = [
    { title: "本周订单整理", time: "今天 10:42", branch: "主会话", hasChildren: true },
    { title: "商品上架检查", time: "昨天 16:08", branch: "主会话" },
    { title: "周报初稿", time: "周一 09:24", branch: "主会话" },
  ];
  const dark = theme === "dark";
  const addFiles = (files: FileList | null) => {
    if (!files?.length) return;
    setAttachments((current) => [
      ...current,
      ...Array.from(files).map((file, index) => ({
        id: Date.now() + index,
        name: file.name,
        image: file.type.startsWith("image/"),
      })),
    ]);
  };
  const submitMessage = (event: FormEvent) => {
    event.preventDefault();
    const text = composer.trim();
    if (!text && attachments.length === 0) return;
    setMessages((current) => [
      ...current,
      { role: "user", text: text || "已添加附件", time: "现在" },
    ]);
    setComposer("");
    setAttachments([]);
  };
  const openSettings = (target: SettingsPage) => {
    if (page !== "settings") setSettingsReturnPage(page);
    setSettingsPage(target);
    setPage("settings");
    setMobileNav(false);
    setOpenMenu("");
    settingsNavigation.current?.removeAttribute("open");
  };
  const openApp = (name: string) => {
    setOpenApps((current) => current.includes(name) ? current : [...current, name]);
    setActiveApp(name);
    setRightPanel("chat");
    setRightOpen(window.innerWidth >= 1280);
    setPage("app");
    setMobileNav(false);
    setOpenMenu("");
  };
  const closeApp = (name: string) => {
    const remaining = openApps.filter((app) => app !== name);
    setOpenApps(remaining);
    if (activeApp === name) {
      if (remaining.length > 0) setActiveApp(remaining[remaining.length - 1]);
      else {
        setRightPanel("review");
        setRightOpen(true);
        setPage("workspace");
      }
    }
  };
  const reorderApp = (source: string, target: string) => {
    if (!source || source === target) return;
    setAppOrder((current) => {
      const next = [...current];
      const sourceIndex = next.indexOf(source);
      const targetIndex = next.indexOf(target);
      if (sourceIndex < 0 || targetIndex < 0) return current;
      next.splice(sourceIndex, 1);
      next.splice(next.indexOf(target), 0, source);
      return next;
    });
  };
  return (
    <div className={dark ? "dark min-h-screen" : "min-h-screen"}>
      <div className="canvas pinory-design skin-graphite flex h-screen min-h-[620px] overflow-hidden bg-[#f2f5f7] text-primary">
        {mobileNav && (
          <button
            aria-label="关闭导航"
            onClick={() => setMobileNav(false)}
            className="fixed inset-0 z-30 bg-black/35 lg:hidden"
          />
        )}
        {(sidebarOpen || mobileNav) && (
          <aside
            className={`sidebar pinory-sidebar z-40 flex w-[258px] shrink-0 flex-col border-r border-[#dce3e8] bg-white transition-transform max-lg:fixed max-lg:inset-y-0 max-lg:left-0 ${mobileNav ? "is-mobile-open" : ""}`}
          >
            <div className="sidebar-top">
              <button
                className="brand-button"
                type="button"
                title="Pinory｜元栖"
                onClick={() => openSettings("account")}
              >
                <span className="brand-mark">π</span>
                <span className="brand-title">Pinory｜元栖</span>
              </button>
              <button
                className="new-button"
                type="button"
                title="新建会话"
                onClick={() => {
                  setSession("新会话");
                  setPage("workspace");
                }}
              >
                新建
              </button>
              <button
                className="refresh-button"
                type="button"
                title="刷新"
                aria-label="刷新"
                onClick={() => setOpenMenu("refresh")}
              >
                <RefreshCw size={14} />
              </button>
              <IconButton
                label="隐藏导航"
                className="sidebar-close-button lg:hidden"
                onClick={() => {
                  setSidebarOpen(false);
                  setMobileNav(false);
                }}
              >
                <X size={16} />
              </IconButton>
            </div>
            <section className="sidebar-section project-picker-section">
              <button
                onClick={() => setProjectOpen(!projectOpen)}
                className="project-select"
              >
                <strong>电商运营</strong>
                <span>项目根目录</span>
              </button>
              {projectOpen && (
                <div className="project-menu">
                  {["电商运营", "产品研发", "个人空间"].map((name) => (
                    <div key={name} className="project-menu-row">
                      <button
                        onClick={() => {
                          setProjectOpen(false);
                        }}
                        className={`project-menu-item ${name === "电商运营" ? "active" : ""}`}
                      >
                        <strong>{name}</strong>
                        <span>项目根目录</span>
                      </button>
                      <IconButton
                        label={`改名 ${name}`}
                        className="project-icon-action"
                      >
                        <Pencil size={12} />
                      </IconButton>
                      <IconButton
                        label={`删除项目 ${name}`}
                        className="project-icon-action danger"
                      >
                        <Trash2 size={12} />
                      </IconButton>
                    </div>
                  ))}
                  <button className="project-menu-action with-divider">
                    <Plus size={14} />
                    添加助手
                  </button>
                  <button className="project-menu-action">
                    <Folder size={14} />
                    使用指定目录添加助手
                  </button>
                </div>
              )}
            </section>
            <div className="sidebar-lists min-h-0 flex-1 overflow-y-auto">
              <section className="sidebar-section sessions-section">
                <div className="sessions-list pinory-session-list">
                  {sessions.map((item) => (
                    <div
                      key={item.title}
                      className={`session-item pinory-session-row group ${session === item.title ? "active is-active" : ""} ${item.depth ? "branch" : ""}`}
                      style={{ paddingLeft: `${10 + (item.depth ?? 0) * 12}px` }}
                    >
                      <button
                        type="button"
                        onClick={() => {
                          setSession(item.title);
                          setPage("workspace");
                        }}
                        className="session-main pinory-session-button min-w-0 flex-1 text-left"
                      >
                        <span className="session-title-line">
                          {item.depth ? <span className="tree-mark">↳</span> : null}
                          <strong>{item.title}</strong>
                        </span>
                        <span>{item.time} · {item.branch}</span>
                      </button>
                      {item.hasChildren ? (
                        <IconButton label="收起子会话" className="session-tree-toggle size-6">
                          <ChevronDown size={12} />
                        </IconButton>
                      ) : null}
                      <span className="session-hover-actions">
                        <IconButton label={`改名 ${item.title}`} className="session-icon-action size-6">
                          <Pencil size={11} />
                        </IconButton>
                        <IconButton label={`删除 ${item.title}`} className="session-icon-action danger size-6">
                          <Trash2 size={11} />
                        </IconButton>
                      </span>
                    </div>
                  ))}
                  <button
                    type="button"
                    className="pinory-branch-row session-branch-row"
                    onClick={() => setSession("订单核对分支")}
                  >
                    <GitBranch size={12} />
                    <span>订单核对分支</span>
                  </button>
                </div>
              </section>
              <AppsLauncher
                apps={displayedApps}
                pinnedKeys={new Set(displayedApps.filter((app) => pinnedApps.includes(app.label)).map((app) => app.key))}
                activeKey={page === "app" ? appByName.get(activeApp)?.key ?? "" : ""}
                view={appView}
                expanded={appsExpanded}
                all={allApps}
                onOpen={(app) => openApp(app.label)}
                onTogglePin={(app) => setPinnedApps((items) => items.includes(app.label) ? items.filter((item) => item !== app.label) : [...items, app.label])}
                onReorder={(key, targetKey) => {
                  const source = appCatalog.find((app) => app.key === key);
                  const target = appCatalog.find((app) => app.key === targetKey);
                  if (source && target) reorderApp(source.label, target.label);
                }}
                onToggleExpanded={() => setAppsExpanded((expanded) => !expanded)}
                onExpand={() => setAppsExpanded(true)}
                onToggleView={() => setAppView((view) => view === "list" ? "icons" : "list")}
                onToggleAll={() => { setAllApps((all) => !all); setAppsExpanded(true); }}
                onDetails={() => {}}
              />
            </div>
            <div className="pinory-sidebar-footer shrink-0">
              <details ref={settingsNavigation} className="pinory-settings-nav">
                <summary>设置</summary>
                <nav aria-label="设置分类">
                  <button type="button" onClick={() => openSettings("account")}>账户</button>
                  <button type="button" onClick={() => openSettings("appearance")}>外观</button>
                  <button type="button" onClick={() => openSettings("agent")}>Agent</button>
                  <button type="button" onClick={() => openSettings("applications")}>打开方式</button>
                  <button type="button" onClick={() => openSettings("permissions")}>
                    权限
                  </button>
                </nav>
              </details>
              <button type="button" onClick={() => openSettings("models")}>
                模型
              </button>
              <button type="button" onClick={() => openSettings("extensions")}>
                扩展
              </button>
            </div>
          </aside>
        )}
        <main className={["pinory-main min-w-0 flex-1", page === "settings" ? "flex flex-col" : "grid", rightOpen && (page === "workspace" || page === "app" && rightPanel !== "chat") ? "has-inspector" : "", page === "app" ? "has-app-chat" : "", page === "app" && rightOpen && rightPanel === "chat" ? "is-chat-open" : ""].filter(Boolean).join(" ")}>
          {page === "workspace" && <header className="pinory-toolbar surface flex h-9 shrink-0 items-center gap-0 border-b border-[#dce3e8] bg-white px-0">
            <IconButton
              label={sidebarOpen ? "隐藏侧边栏" : "显示侧边栏"}
              className="max-lg:hidden"
              onClick={() => setSidebarOpen(!sidebarOpen)}
            >
              <PanelLeft size={17} />
            </IconButton>
            <IconButton
              label="打开导航"
              className="lg:hidden"
              onClick={() => setMobileNav(true)}
            >
              <Menu size={17} />
            </IconButton>
            {page === "workspace" && (
              <>
                <IconButton
                  label="切换主题"
                  onClick={() => setTheme(dark ? "light" : "dark")}
                >
                  {dark ? <Sun size={16} /> : <Moon size={16} />}
                </IconButton>
                <div className="pinory-toolbar-actions flex min-w-0 items-center gap-0.5">
                  <IconButton
                    label="导入或导出会话"
                    onClick={() =>
                      setOpenMenu(openMenu === "session" ? "" : "session")
                    }
                  >
                    <ArrowRight size={15} />
                  </IconButton>
                  <button
                    className={`${quietButton} max-sm:px-1.5`}
                    onClick={() =>
                      setOpenMenu(openMenu === "branches" ? "" : "branches")
                    }
                  >
                    <GitBranch size={14} />
                    <span className="hidden sm:inline">分支</span>
                  </button>
                  <button
                    className={`${quietButton} max-sm:px-1.5`}
                    onClick={() =>
                      setOpenMenu(openMenu === "prompt" ? "" : "prompt")
                    }
                  >
                    <ShieldCheck size={14} />
                    <span className="hidden sm:inline">提示词</span>
                  </button>
                </div>
                <button
                  onClick={() =>
                    setOpenMenu(openMenu === "tokens" ? "" : "tokens")
                  }
                  className="pinory-toolbar-metrics hidden items-center gap-2 px-3 text-[10px] text-[#687781] hover:bg-[#f2f6f8] md:flex"
                >
                  <span>
                    输入 <b className="font-medium text-[#37454e]">8.2k</b>
                  </span>
                  <span>
                    输出 <b className="font-medium text-[#37454e]">1.4k</b>
                  </span>
                </button>
                <IconButton
                  label={rightOpen ? "隐藏右侧栏" : "显示右侧栏"}
                  onClick={() => setRightOpen(!rightOpen)}
                >
                  <PanelRight size={17} />
                </IconButton>
              </>
            )}

          </header>}
          {(page === "workspace" || page === "app") && (
            <div className="pinory-workspace-content flex min-h-0 flex-1">
              {page === "app" && (
                <section className="pinory-app-view min-h-0 min-w-0" aria-label="应用工作区">
                  <nav className="pinory-app-toolbar surface flex h-9 shrink-0 items-center gap-0 border-b border-[#dce3e8] bg-white" aria-label="打开的应用">
                    <IconButton
                      label={sidebarOpen ? "隐藏侧边栏" : "显示侧边栏"}
                      className="app-nav-action"
                      onClick={() => setSidebarOpen(!sidebarOpen)}
                    >
                      <PanelLeft size={17} />
                    </IconButton>
                    <div className="pinory-toolbar-app-tabs app-tab-list">
                  {openApps.map((name) => (
                    <div
                      key={name}
                      className={`flex h-8 shrink-0 items-center gap-1 rounded-md px-2 text-xs ${activeApp === name ? "bg-[#edf4f8] font-medium text-[#286d92]" : "text-[#71808a] hover:bg-[#f4f7f9]"}`}
                    >
                      <button type="button" onClick={() => setActiveApp(name)}>{name}</button>
                      <IconButton
                        label={`关闭 ${name}`}
                        className="size-6"
                        onClick={() => closeApp(name)}
                      >
                        <X size={12} />
                      </IconButton>
                    </div>
                  ))}
                </div>
                <div className="pinory-toolbar-utilities app-toolbar-utilities">
                  <button
                    className="app-nav-action app-actions-trigger"
                    type="button"
                    title="应用操作"
                    aria-label="应用操作"
                    onClick={() =>
                      setOpenMenu(openMenu === "app-actions" ? "" : "app-actions")
                    }
                  >
                    <MoreHorizontal size={17} />
                  </button>
                  <IconButton
                    label="切换主题"
                    className="app-nav-action"
                    onClick={() => setTheme(dark ? "light" : "dark")}
                  >
                    {dark ? <Sun size={16} /> : <Moon size={16} />}
                  </IconButton>
                  <IconButton
                    label={rightOpen ? "隐藏右侧栏" : "显示右侧栏"}
                    className="app-nav-action right-panel-toggle"
                    onClick={() => setRightOpen(!rightOpen)}
                  >
                    <PanelRight size={17} />
                  </IconButton>
                </div>
                  </nav>
                  <div className="pinory-app-surface" aria-label={activeApp + " 应用视图"} />
                </section>
              )}
              <section className="pinory-chat flex min-w-0 flex-1 flex-col">
                {page === "app" && (
                  <div className="pinory-app-chat-tabs" role="tablist" aria-label="右侧视图">
                    {(["chat", "review", "browser", "plugin"] as RightPanel[]).map((tab) => (
                      <button key={tab} type="button" role="tab" aria-selected={rightPanel === tab} onClick={() => setRightPanel(tab)}>
                        {tab === "chat" ? "会话" : tab === "review" ? "审核" : tab === "browser" ? "Browser" : "扩展"}
                      </button>
                    ))}
                    <IconButton label="隐藏右侧栏" className="ml-auto" onClick={() => setRightOpen(false)}><X size={15} /></IconButton>
                  </div>
                )}
                {page === "app" && <div className="pinory-app-chat-topbar">
                <div className="pinory-toolbar-actions flex min-w-0 items-center gap-0.5">
                  <IconButton
                    label="导入或导出会话"
                    onClick={() =>
                      setOpenMenu(openMenu === "session" ? "" : "session")
                    }
                  >
                    <ArrowRight size={15} />
                  </IconButton>
                  <button
                    className={`${quietButton} max-sm:px-1.5`}
                    onClick={() =>
                      setOpenMenu(openMenu === "branches" ? "" : "branches")
                    }
                  >
                    <GitBranch size={14} />
                    <span className="hidden sm:inline">分支</span>
                  </button>
                  <button
                    className={`${quietButton} max-sm:px-1.5`}
                    onClick={() =>
                      setOpenMenu(openMenu === "prompt" ? "" : "prompt")
                    }
                  >
                    <ShieldCheck size={14} />
                    <span className="hidden sm:inline">提示词</span>
                  </button>
                </div>
                <IconButton label="会话统计" onClick={() => setOpenMenu(openMenu === "tokens" ? "" : "tokens")}><Clock3 size={14} /></IconButton>
                </div>}
                <div className="relative flex min-h-0 flex-1 flex-col">
                  {openMenu && (
                    <Popover menu={openMenu} onClose={() => setOpenMenu("")} />
                  )}
                  <div className="pinory-thread min-h-0 flex-1 overflow-y-auto px-3 pb-4 pt-3 sm:px-[8%]">
                    <div className="mx-auto w-full space-y-4">
                      <div className="flex items-center gap-2 text-[10px] text-[#89969e]">
                        <span>今天</span>
                        <span>·</span>
                        <span>电商运营</span>
                        <button className="ml-auto flex items-center gap-1 rounded px-1.5 py-1 hover:bg-[#eef3f6]">
                          <Clock3 size={12} />
                          会话统计
                        </button>
                      </div>
                      {messages.map((message, index) =>
                        message.role === "user" ? (
                          <div
                            key={`${message.time}-${index}`}
                            className="pinory-user-turn flex flex-col items-end gap-1.5"
                          >
                            <div className="pinory-user-bubble max-w-[85%] rounded-xl rounded-br-sm bg-[#e8f1f6] px-3.5 py-2.5 text-[14px] leading-[1.6] text-[#2e3b44]">
                              {message.text}
                              {index === 0 && (
                                <div className="mt-2 flex items-center gap-1.5 border-t border-[#d4e3ec] pt-2 text-[11px] text-[#586a75]">
                                  <Paperclip size={13} />
                                  订单列表.xlsx
                                </div>
                              )}
                            </div>
                            <div className="flex items-center gap-1 text-[10px] text-[#85939c]">
                              <span>{message.time}</span>
                              <IconButton label="复制消息" className="size-6">
                                <Copy size={12} />
                              </IconButton>
                              <button
                                onClick={() => {
                                  setComposer(message.text);
                                }}
                                className="rounded px-1.5 py-1 hover:bg-[#edf2f5]"
                              >
                                从这里编辑
                              </button>
                              <button
                                onClick={() => setSession(`${session} · 分支`)}
                                className="rounded px-1.5 py-1 hover:bg-[#edf2f5]"
                              >
                                分叉
                              </button>
                            </div>
                          </div>
                        ) : (
                          <div key={`${message.time}-${index}`} className="pinory-assistant-turn">
                            <div className="min-w-0">
                              <div className="pinory-assistant-meta mb-1 text-[11px] text-[#89969e]">
                                Pinory · {message.time}
                              </div>
                              <p className="text-[14px] leading-[1.6] text-[#35434c]">
                                {message.text}
                              </p>
                              <div className="pinory-tool-card mt-3 max-w-[540px] overflow-hidden rounded-lg border border-[#dce3e8] bg-white">
                                <button
                                  onClick={() => openApp("文件")}
                                  className="flex w-full items-center gap-2.5 px-3 py-2.5 text-left hover:bg-[#f8fafb]"
                                >
                                  <span className="flex size-8 items-center justify-center rounded-md bg-[#eef4f7] text-[#317796]">
                                    <FileText size={16} />
                                  </span>
                                  <span className="min-w-0 flex-1">
                                    <strong className="block truncate text-xs font-medium text-[#3b4a53]">
                                      订单处理说明.md
                                    </strong>
                                    <small className="text-[10px] text-[#87949c]">
                                      项目文件
                                    </small>
                                  </span>
                                  <ArrowRight
                                    size={14}
                                    className="text-[#80909a]"
                                  />
                                </button>
                                <div className="border-t border-[#e5eaee] px-3 py-2">
                                  <button
                                    onClick={() => setToolOpen(!toolOpen)}
                                    className="flex w-full items-center gap-2 text-left text-[11px] text-[#5c6c76]"
                                  >
                                    <CheckCheck
                                      size={13}
                                      className="text-[#42805b]"
                                    />
                                    <span className="flex-1">
                                      工具过程 · 3 项
                                    </span>
                                    <ChevronDown
                                      size={13}
                                      className={toolOpen ? "rotate-180" : ""}
                                    />
                                  </button>
                                  {toolOpen && (
                                    <div className="ml-1.5 mt-2 space-y-2 border-l border-[#dce5e9] pl-3 text-[10px] text-[#74838c]">
                                      <div className="flex items-center gap-2">
                                        <Check
                                          size={11}
                                          className="text-[#43815a]"
                                        />
                                        读取订单列表
                                      </div>
                                      <div className="flex items-center gap-2">
                                        <Check
                                          size={11}
                                          className="text-[#43815a]"
                                        />
                                        整理待处理事项
                                      </div>
                                      <div className="flex items-center gap-2">
                                        <Check
                                          size={11}
                                          className="text-[#43815a]"
                                        />
                                        生成摘要
                                      </div>
                                    </div>
                                  )}
                                </div>
                              </div>
                              <div className="mt-1 flex items-center gap-0.5">
                                <IconButton label="复制回复" className="size-7">
                                  <Copy size={13} />
                                </IconButton>
                                <IconButton label="有帮助" className="size-7">
                                  <ThumbsUp size={13} />
                                </IconButton>
                                <IconButton label="朗读回复" className="size-7">
                                  <Volume2 size={14} />
                                </IconButton>
                              </div>
                            </div>
                          </div>
                        ),
                      )}
                      {streaming && (
                        <div className="flex items-center gap-2 text-[11px] text-[#657783]">
                          <LoaderCircle
                            size={14}
                            className="animate-spin text-[#287ba7]"
                          />
                          正在生成{" "}
                          <span className="text-[#87969e]">· 12 tokens/s</span>
                        </div>
                      )}
                    </div>
                  </div>
                  <button
                    title="回到底部"
                    className="absolute bottom-[205px] right-6 inline-flex size-8 items-center justify-center rounded-full border border-[#dce3e8] bg-white text-[#60717d] shadow-sm"
                  >
                    <ArrowDown size={15} />
                  </button>
                  <div className="pinory-composer-shell shrink-0 pb-3">
                     <div className="mx-auto w-full">
                      {(streaming || planOpen) && (
                        <div className="mb-2 rounded-lg border border-[#dce3e8] bg-white px-3 py-2 text-[11px] text-[#60717d]">
                          {streaming ? (
                            <div className="flex items-center gap-2">
                              <LoaderCircle
                                size={13}
                                className="animate-spin text-[#287ba7]"
                              />
                              <strong className="font-medium">正在生成</strong>
                              <span>3s</span>
                              <span>约 42 tokens</span>
                              <button className="ml-auto rounded px-2 py-1 hover:bg-[#eef3f6]">
                                停止
                              </button>
                              <button className="rounded px-2 py-1 hover:bg-[#eef3f6]">
                                引导
                              </button>
                              <button className="rounded px-2 py-1 hover:bg-[#eef3f6]">
                                跟进
                              </button>
                            </div>
                          ) : (
                            <button
                              onClick={() => setPlanOpen(!planOpen)}
                              className="flex w-full items-center gap-2 text-left"
                            >
                              <ListChecks size={14} />
                              <strong className="font-medium">
                                本轮计划 2/3
                              </strong>
                              <span className="text-[#89969e]">
                                整理订单和待办
                              </span>
                              <ChevronDown size={13} className="ml-auto" />
                            </button>
                          )}
                        </div>
                      )}
                      {planOpen && (
                        <div className="mb-2 flex gap-2 rounded-lg border border-[#dce3e8] bg-white px-3 py-2 text-[10px] text-[#687983]">
                          <span className="text-[#42805b]">✓</span>读取订单{" "}
                          <span className="text-[#42805b]">✓</span>整理状态{" "}
                          <span className="text-[#287ba7]">●</span>输出摘要
                        </div>
                      )}
                      <form
                        onSubmit={submitMessage}
                        onDragOver={(event) => event.preventDefault()}
                        onDrop={(event) => {
                          event.preventDefault();
                          addFiles(event.dataTransfer.files);
                        }}
                        className="pinory-composer composer"
                      >
                        {!!selectedSkills.length && (
                          <div className="mb-2 flex flex-wrap gap-1.5">
                            {selectedSkills.map((skill) => (
                              <span
                                key={skill}
                                className="flex items-center gap-1.5 rounded-md bg-[#eff4f7] px-2 py-1 text-[10px] text-[#4d6572]"
                              >
                                {skill}
                                <button
                                  type="button"
                                  onClick={() =>
                                    setSelectedSkills((list) =>
                                      list.filter((item) => item !== skill),
                                    )
                                  }
                                  aria-label={`移除 ${skill}`}
                                >
                                  <X size={11} />
                                </button>
                              </span>
                            ))}
                          </div>
                        )}
                        {!!attachments.length && (
                          <div className="mb-2 flex flex-wrap gap-1.5">
                            {attachments.map((item) => (
                              <span
                                key={item.id}
                                className="flex max-w-full items-center gap-1.5 rounded-md border border-[#dce3e8] px-2 py-1 text-[10px] text-[#52636e]"
                              >
                                {item.image ? (
                                  <Image size={12} />
                                ) : (
                                  <File size={12} />
                                )}
                                <span className="max-w-[150px] truncate">
                                  {item.name}
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setAttachments((list) =>
                                      list.filter(
                                        (file) => file.id !== item.id,
                                      ),
                                    )
                                  }
                                  aria-label={`移除 ${item.name}`}
                                >
                                  <X size={11} />
                                </button>
                              </span>
                            ))}
                          </div>
                        )}
                        <input
                          ref={fileInput}
                          type="file"
                          multiple
                          hidden
                          onChange={(event: ChangeEvent<HTMLInputElement>) =>
                            addFiles(event.target.files)
                          }
                        />
                        <div className="composer-input-row">
                          <div className="composer-body">
                            <textarea
                              value={composer}
                              onChange={(event) => setComposer(event.target.value)}
                              onKeyDown={(event) => {
                                if (
                                  event.key === "Enter" &&
                                  !event.shiftKey &&
                                  !event.nativeEvent.isComposing
                                ) {
                                  event.preventDefault();
                                  event.currentTarget.form?.requestSubmit();
                                }
                              }}
                              rows={1}
                              placeholder="输入你的问题或任务..."
                              className="resize-none"
                            />
                          </div>
                          <div className="composer-submit-column">
                            <div className="voice-controls">
                              <button type="button" title="语音输入" className="voice-control-button">
                                <Mic size={15} />
                              </button>
                              <button type="button" title="语音设置" className="voice-control-button">
                                <Headphones size={15} />
                              </button>
                            </div>
                            <button
                              type="submit"
                              disabled={!composer.trim() && attachments.length === 0}
                              className="send-button"
                            >
                              发送
                            </button>
                          </div>
                        </div>
                        <div className="composer-footer">
                          <div className="composer-tools flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto">
                            {streaming && (
                              <>
                                <button type="button" className={quietButton}>
                                  引导
                                </button>
                                <button type="button" className={quietButton}>
                                  跟进
                                </button>
                              </>
                            )}
                            <IconButton
                              label="添加图片"
                              onClick={() => {
                                if (fileInput.current)
                                  fileInput.current.accept = "image/*";
                                fileInput.current?.click();
                              }}
                            >
                              <Image size={16} />
                            </IconButton>
                            <IconButton
                              label="添加文件"
                              onClick={() => {
                                if (fileInput.current)
                                  fileInput.current.accept = "";
                                fileInput.current?.click();
                              }}
                            >
                              <Paperclip size={16} />
                            </IconButton>
                            <button
                              type="button"
                              className={`${quietButton} max-sm:px-1.5`}
                              onClick={() =>
                                setOpenMenu(
                                  openMenu === "skills" ? "" : "skills",
                                )
                              }
                              title="选择 Skill 或能力"
                            >
                              <WandSparkles size={14} />
                              <span>{selectedSkills.length === 0 ? "Skill" : selectedSkills.length === 1 ? selectedSkills[0] : selectedSkills.length + " 个能力"}</span>
                            </button>
                            <button
                              type="button"
                              className={`${quietButton} max-sm:px-1.5`}
                              onClick={() =>
                                setOpenMenu(openMenu === "model" ? "" : "model")
                              }
                            >
                              <Sparkles size={14} />
                              <span>GPT-6.1</span>
                              <ChevronDown size={12} />
                            </button>
                            <button
                              type="button"
                              className={`${quietButton} max-sm:px-1.5`}
                              onClick={() =>
                                setOpenMenu(
                                  openMenu === "thinking" ? "" : "thinking",
                                )
                              }
                            >
                              <CircleHelp size={14} />
                              <span>思考等级</span>
                            </button>
                            <button
                              type="button"
                              className={`${quietButton} max-sm:px-1.5`}
                              onClick={() =>
                                setOpenMenu(
                                  openMenu === "capability-models"
                                    ? ""
                                    : "capability-models",
                                )
                              }
                            >
                              <SlidersHorizontal size={14} />
                              <span>功能模型</span>
                            </button>
                            <button
                              type="button"
                              aria-pressed={contextPruning}
                              title="压缩旧结果"
                              onClick={() => setContextPruning(!contextPruning)}
                              className={`${quietButton} max-sm:px-1.5 ${contextPruning ? "bg-[#eaf3f8] text-[#286d92]" : ""}`}
                            >
                              <Wrench size={14} />
                              <span>压缩旧结果</span>
                            </button>
                            <button
                              type="button"
                              className={`${quietButton} max-sm:px-1.5`}
                              onClick={() =>
                                setOpenMenu(
                                  openMenu === "compact" ? "" : "compact",
                                )
                              }
                            >
                              <ArrowRight size={14} />
                              <span>总结</span>
                            </button>
                          </div>
                        </div>
                        {openMenu &&
                          [
                            "skills",
                            "model",
                            "thinking",
                            "capability-models",
                            "compact",
                          ].includes(openMenu) && (
                            <Popover
                              menu={openMenu}
                              onClose={() => setOpenMenu("")}
                              onSelect={(value) => {
                                if (openMenu === "skills")
                                  setSelectedSkills((current) =>
                                    current.includes(value)
                                      ? current.filter((item) => item !== value)
                                      : [...current, value],
                                  );
                                setOpenMenu("");
                              }}
                            />
                          )}
                      </form>
                    </div>
                  </div>
                </div>
              </section>
              {rightOpen && (page === "workspace" || page === "app" && rightPanel !== "chat") && (
                <aside className="pinory-inspector hidden w-[300px] shrink-0 border-l border-[#dce3e8] bg-[#f8fafb] xl:flex xl:flex-col">
                   <div className="flex h-10 items-center gap-1 border-b border-[#e2e8ec] px-1">
                    {page === "app" && <button type="button" onClick={() => setRightPanel("chat")} className="flex h-8 items-center gap-1.5 rounded-md px-2 text-[11px] text-[#75838c] hover:bg-white">
                      <Bot size={13} />会话
                    </button>}
                    <button
                      onClick={() => setRightPanel("review")}
                      className={`flex h-8 items-center gap-1.5 rounded-md px-2 text-[11px] ${rightPanel === "review" ? "bg-white font-medium text-[#35434c] shadow-sm" : "text-[#75838c] hover:bg-white"}`}
                    >
                      <GitBranch size={13} />
                      审核
                    </button>
                    <button
                      onClick={() => setRightPanel("browser")}
                      className={`flex h-8 items-center gap-1.5 rounded-md px-2 text-[11px] ${rightPanel === "browser" ? "bg-white font-medium text-[#35434c] shadow-sm" : "text-[#75838c] hover:bg-white"}`}
                    >
                      <LayoutGrid size={13} />
                      Browser
                    </button>
                    <button
                      onClick={() => setRightPanel("plugin")}
                      className={`flex h-8 items-center gap-1.5 rounded-md px-2 text-[11px] ${rightPanel === "plugin" ? "bg-white font-medium text-[#35434c] shadow-sm" : "text-[#75838c] hover:bg-white"}`}
                    >
                      <PanelRight size={13} />
                      扩展
                    </button>
                    <IconButton
                      label="隐藏右侧栏"
                      className="ml-auto"
                      onClick={() => setRightOpen(false)}
                    >
                      <PanelRight size={15} />
                    </IconButton>
                  </div>
                  {rightPanel === "review" ? (
                    <div className="p-3">
                      <div className="mb-3 flex items-center justify-between">
                        <strong className="text-xs">工作区改动</strong>
                        <button className="text-[10px] text-[#28749e]">
                          刷新
                        </button>
                      </div>
                      <p className="text-[11px] text-[#7b8991]">
                        当前没有待审核的文件改动
                      </p>
                    </div>
                  ) : (
                    <div className="p-3">
                      <strong className="text-xs">
                        {rightPanel === "browser" ? "Browser" : "扩展面板"}
                      </strong>
                      <p className="mt-2 text-[11px] text-[#7b8991]">
                        当前面板由扩展提供
                      </p>
                    </div>
                  )}
                </aside>
              )}
            </div>
          )}
          {page === "settings" && (
            <SettingsWorkspace
              page={settingsPage}
              setPage={setSettingsPage}
              returnLabel={settingsReturnPage === "app" ? "返回" + activeApp : "返回聊天"}
              onClose={() => setPage(settingsReturnPage)}
              onToggleSidebar={() => setSidebarOpen((open) => !open)}
              saved={saved}
              theme={theme}
              setTheme={setTheme}
              themeSkin={themeSkin}
              setThemeSkin={setThemeSkin}
              appearanceScope={appearanceScope}
              setAppearanceScope={setAppearanceScope}
              projectSkin={projectSkin}
              setProjectSkin={setProjectSkin}
              onSave={() => {
                setSaved(true);
                window.setTimeout(() => setSaved(false), 1800);
              }}
              promptScope={promptScope}
              setPromptScope={setPromptScope}
              promptKind={promptKind}
              setPromptKind={setPromptKind}
              extensionTab={extensionTab}
              setExtensionTab={setExtensionTab}
              selectedExtension={selectedExtension}
              setSelectedExtension={setSelectedExtension}
              extensionAddOpen={extensionAddOpen}
              setExtensionAddOpen={setExtensionAddOpen}
            />
          )}
        </main>
      </div>
    </div>
  );
}
function Popover({
  menu,
  onClose,
  onSelect,
}: {
  menu: string;
  onClose: () => void;
  onSelect?: (value: string) => void;
}) {
  const labels: Record<string, string[]> = {
    skills: ["订单处理", "Browser", "文件操作", "代码执行"],
    model: ["GPT-6.1 · OpenAI", "DeepSeek · DeepSeek V3"],
    thinking: ["默认", "低", "中", "高"],
    "capability-models": ["聊天模型", "图片模型", "语音模型", "嵌入模型"],
    compact: ["总结当前会话上下文", "取消"],
    session: ["导出会话", "导入会话"],
    branches: ["当前分支", "显示分支历史"],
    prompt: ["查看系统提示词"],
    tokens: ["输入 8.2k", "输出 1.4k", "缓存 6.3k"],
    "app-actions": ["刷新界面", "重载应用", "应用信息", "添加到主屏幕"],
    refresh: ["工作区已刷新"],
  };
  const title: Record<string, string> = {
    skills: "选择 Skill 或能力",
    model: "切换模型",
    thinking: "思考等级",
    "capability-models": "功能模型",
    compact: "总结",
    session: "会话",
    branches: "分支",
    prompt: "系统提示词",
    tokens: "会话统计",
    "app-actions": "应用操作",
    refresh: "刷新",
  };
  return (
    <div className="absolute bottom-[150px] left-4 z-20 w-[220px] rounded-lg border border-[#dce3e8] bg-white p-2 shadow-xl sm:left-auto sm:right-[360px]">
      <div className="flex items-center px-2 py-1.5">
        <strong className="text-[11px] font-semibold text-[#3d4b54]">
          {title[menu] ?? "选项"}
        </strong>
        <button
          onClick={onClose}
          className="ml-auto text-[#829099]"
          aria-label="关闭"
        >
          <X size={13} />
        </button>
      </div>
      {menu === "skills" && (
        <div className="mb-1 flex items-center gap-1 rounded-md border border-[#dce3e8] px-2">
          <Search size={12} className="text-[#89969e]" />
          <input
            className="h-7 w-full text-[10px] outline-none"
            placeholder="搜索 Skill 或能力"
          />
        </div>
      )}
      {(labels[menu] ?? []).map((item) => (
        <button
          key={item}
          onClick={() => onSelect?.(item)}
          className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[11px] text-[#586872] hover:bg-[#f1f5f7]"
        >
          <span className="flex-1">{item}</span>
          {menu === "model" && item.startsWith("GPT") ? (
            <Check size={13} className="text-[#28749e]" />
          ) : null}
        </button>
      ))}
    </div>
  );
}
function SettingsWorkspace({
  page,
  setPage,
  returnLabel,
  onClose,
  onToggleSidebar,
  saved,
  theme,
  setTheme,
  themeSkin,
  setThemeSkin,
  appearanceScope,
  setAppearanceScope,
  projectSkin,
  setProjectSkin,
  onSave,
  promptScope,
  setPromptScope,
  promptKind,
  setPromptKind,
  extensionTab,
  setExtensionTab,
  selectedExtension,
  setSelectedExtension,
  extensionAddOpen,
  setExtensionAddOpen,
}: {
  page: SettingsPage;
  setPage: (page: SettingsPage) => void;
  returnLabel: string;
  onClose: () => void;
  onToggleSidebar: () => void;
  saved: boolean;
  theme: "light" | "dark";
  setTheme: (theme: "light" | "dark") => void;
  themeSkin: "default" | "ember";
  setThemeSkin: (theme: "default" | "ember") => void;
  appearanceScope: "project" | "global";
  setAppearanceScope: (scope: "project" | "global") => void;
  projectSkin: string | null;
  setProjectSkin: (theme: string | null) => void;
  onSave: () => void;
  promptScope: "project" | "global";
  setPromptScope: (scope: "project" | "global") => void;
  promptKind: string;
  setPromptKind: (kind: string) => void;
  extensionTab: "apps" | "plugins" | "skills";
  setExtensionTab: (tab: "apps" | "plugins" | "skills") => void;
  selectedExtension: string;
  setSelectedExtension: (extension: string) => void;
  extensionAddOpen: boolean;
  setExtensionAddOpen: (open: boolean) => void;
}) {
  const labels: Record<SettingsPage, string> = {
    account: "账户",
    appearance: "外观",
    agent: "Agent",
    applications: "打开方式",
    permissions: "权限",
    models: "模型",
    extensions: "扩展",
  };
  const themeOptions = [
    { id: "default" as const, name: "Pinory", light: ["#f5f7fa", "#ffffff", "#3568c6"], dark: ["#151e28", "#1b2733", "#78a9ed"] },
    { id: "ember" as const, name: "余烬", light: ["#eee9e4", "#fffdfa", "#b84c3a"], dark: ["#191718", "#2a2728", "#ee8a70"] },
  ];
  const extensionItems =
    extensionTab === "apps"
      ? ["文件", "早安收银", "任务"]
      : extensionTab === "plugins"
        ? ["Browser", "通道", "知识库"]
        : ["订单处理", "文件整理", "商品改价"];
  const showSaveActions = page === "agent" || page === "applications" || page === "permissions" || page === "models" || page === "extensions" && extensionTab !== "skills";
  const [extensionDetailTab, setExtensionDetailTab] = useState<
    "settings" | "permissions"
  >("settings");
  const [skillAddSource, setSkillAddSource] = useState<"search" | "local">(
    "search",
  );
  return (
    <SettingsPageFrame
      title={labels[page]}
      subtitle="电商运营"
      returnLabel={returnLabel}
      activePage={page}
      onClose={onClose}
      onNavigate={setPage}
      sidebar={
        <button type="button" className="topbar-icon-button" aria-label="切换侧边栏" title="切换侧边栏" onClick={onToggleSidebar}>
          <PanelLeft size={18} />
        </button>
      }
      footer={!showSaveActions ? null :
        <>
          <span className="dialog-status" aria-live="polite">{saved ? "更改已保存" : ""}</span>
          <button type="button" className="primary dialog-save-button" onClick={onSave}>
            {saved ? "已保存" : page === "extensions" ? "保存并重载" : "保存设置"}
          </button>
        </>
      }
    >
      <main className="pinory-settings-content min-w-0 flex-1 overflow-y-auto px-4 py-5 sm:px-8 lg:px-10">
        <div className="mx-auto max-w-[780px]">
          {(page === "account" || page === "agent" || page === "applications") && (
            <>
              {page === "account" && <>
                <SettingsGroup title="账户信息" description="本机登录账号，与云端账号分开">
                  <div className="grid grid-cols-[120px_minmax(0,1fr)_auto] items-center gap-3 border-t border-[#e3e9ed] py-3 text-xs">
                    <span className="text-[#71808a]">用户名</span><strong className="font-medium">本机所有者</strong>
                    <button className={quietButton}><LogOut size={12} />退出登录</button>
                  </div>
                </SettingsGroup>
                <SettingsGroup title="登录设备" description="结束不再使用的登录会话">
                  <div className="flex items-center justify-between gap-3 border-t border-[#e3e9ed] py-3 text-xs">
                    <span>当前设备 <small className="ml-2 text-[#84929b]">今天 09:42</small></span>
                    <button className={quietButton}>退出当前登录</button>
                  </div>
                  <div className="flex items-center justify-end border-t border-[#e3e9ed] pt-2"><button className={quietButton}><RefreshCw size={12} />刷新记录</button></div>
                </SettingsGroup>
                <SettingsGroup title="修改密码" description="修改后，所有设备都会退出登录">
                  <div className="grid gap-2 sm:grid-cols-2">
                    <input className={field} type="password" placeholder="当前密码" />
                    <input className={field} type="password" placeholder="新密码" />
                    <input className={field} type="password" placeholder="再次输入新密码" />
                    <div className="flex items-center justify-end"><button className={button}>修改密码并退出</button></div>
                  </div>
                </SettingsGroup>
              </>}
              {page === "agent" && <SettingsGroup
                title="Agent 规则"
                description="按项目或全局范围编辑 agents.md、system.md 和 append.md"
              >
                <div className="mb-2 flex items-center gap-2">
                  <select
                    aria-label="规则适用范围"
                    className={field}
                    value={promptScope}
                    onChange={(event) =>
                      setPromptScope(event.target.value as "project" | "global")
                    }
                  >
                    <option value="project">当前项目</option>
                    <option value="global">全局</option>
                  </select>
                  <span className="text-[10px] text-[#84929b]">
                    修改后保存设置生效
                  </span>
                </div>
                <div className="flex border-b border-[#e3e9ed]">
                  {[
                    ["agents", "AGENTS.md"],
                    ["system", "system.md"],
                    ["append", "append.md"],
                  ].map(([key, label]) => (
                    <button
                      key={key}
                      onClick={() => setPromptKind(key)}
                      className={`px-3 py-2 text-[10px] ${promptKind === key ? "border-b-2 border-[#28749e] font-medium text-[#286d92]" : "text-[#71808a]"}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <textarea
                  rows={5}
                  spellCheck={false}
                  aria-label="Agent 规则内容"
                  placeholder="填写当前范围的 Agent 规则；留空时继承上级规则。"
                  className="mt-2 min-h-[128px] w-full resize-y rounded-md border border-[#dce3e8] bg-white p-3 text-xs leading-5 outline-none focus:border-sky-600 focus:ring-2 focus:ring-sky-600/15"
                />
                <p className="mt-1 text-[10px] text-[#84929b]">
                  文件位置随当前项目或全局范围显示。
                </p>
              </SettingsGroup>}
              {page === "applications" && <SettingsGroup
                title="默认打开方式"
                description="为文件类型指定默认打开应用；打开文件时仍可临时选择其他应用。"
              >
                <div className="grid grid-cols-[minmax(80px,1fr)_minmax(120px,2fr)_auto] items-center gap-2 border-b border-[#edf0f2] py-2 text-[11px]">
                  <code>.md</code>
                  <select className={field}>
                    <option>文件</option>
                    <option>早安收银</option>
                  </select>
                  <button className={quietButton}>取消关联</button>
                </div>
                <div className="grid grid-cols-[minmax(80px,1fr)_minmax(120px,2fr)_auto] items-center gap-2 py-2 text-[11px]">
                  <code>文件夹</code>
                  <select className={field}>
                    <option>文件</option>
                    <option>未设置</option>
                  </select>
                  <button className={quietButton}>取消关联</button>
                </div>
              </SettingsGroup>}
            </>
          )}
          {page === "appearance" && (
            <>
              <SettingsGroup title="界面模式" description="当前选择的主题同时包含日间和夜间配色。">
                <div className="flex w-fit items-center gap-1 rounded-md border border-[#d9e0e5] bg-[#f2f5f7] p-1">
                  {(["light", "dark"] as const).map(mode => <button key={mode} type="button" aria-pressed={theme === mode}
                    onClick={() => setTheme(mode)} className={`${quietButton} ${theme === mode ? "bg-white text-[#293740] shadow-sm" : ""}`}>
                    {mode === "light" ? "日间" : "夜间"}
                  </button>)}
                </div>
              </SettingsGroup>
              <SettingsGroup title="主题" description={appearanceScope === "global" ? "设置新项目和未单独选择主题的项目默认使用的主题。" : "设置电商运营项目使用的主题；也可跟随全局默认。"}>
                <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex w-fit items-center gap-1 rounded-md border border-[#d9e0e5] bg-[#f2f5f7] p-1">
                    {(["global", "project"] as const).map(scope => <button key={scope} type="button" aria-pressed={appearanceScope === scope}
                      onClick={() => setAppearanceScope(scope)} className={`${quietButton} ${appearanceScope === scope ? "bg-white text-[#293740] shadow-sm" : ""}`}>
                      {scope === "global" ? "全局" : "当前项目"}
                    </button>)}
                  </div>
                  {appearanceScope === "project" && <button type="button" aria-pressed={projectSkin === null} onClick={() => setProjectSkin(null)} className={quietButton}>跟随全局</button>}
                </div>
                <div className="grid gap-2 sm:grid-cols-2" data-theme-catalog>
                  {themeOptions.map(option => {
                    const selected = appearanceScope === "global" ? themeSkin === option.id : projectSkin === option.id;
                    return <button key={option.id} type="button" aria-pressed={selected}
                      onClick={() => appearanceScope === "global" ? setThemeSkin(option.id) : setProjectSkin(option.id)}
                      className={`flex items-center justify-between gap-4 rounded-md border p-3 text-left ${selected ? "border-[#3568c6] bg-[#f5f8ff]" : "border-[#d9e0e5] bg-white"}`}>
                      <span className="grid gap-1"><strong className="text-xs">{option.name}</strong><small className="text-[10px] text-[#84929b]">系统内置</small></span>
                      <span className="flex gap-2">
                        {([["浅", option.light], ["深", option.dark]] as const).map(([mode, colors]) => <span key={mode} className="grid h-10 w-11 grid-cols-[8px_1fr] grid-rows-[8px_1fr] gap-1 rounded border p-1" style={{ background: colors[0], borderColor: `${colors[2]}55` }}>
                          <small className="col-span-2 text-[7px] leading-[8px]" style={{ color: colors[1] }}>{mode}</small><i className="rounded-sm" style={{ background: colors[1] }} /><b className="h-1.5 w-4 rounded-sm" style={{ background: colors[2] }} />
                        </span>)}
                      </span>
                    </button>;
                  })}
                </div>
              </SettingsGroup>
            </>
          )}
          {page === "permissions" && (
            <>
              <SettingsGroup title="当前项目" description="电商运营 · 项目隔离">
                <div className="flex items-center gap-2 rounded-md border border-[#dce3e8] bg-white p-3">
                  <LockKeyhole size={16} className="text-[#28749e]" />
                  <div className="flex-1">
                    <strong className="text-xs">执行模式</strong>
                    <p className="mt-1 text-[10px] text-[#84929b]">
                      Agent、App 和插件遵循同一项目边界。
                    </p>
                  </div>
                  <select className={`${field} w-[150px]`}>
                    <option>项目隔离</option>
                    <option>本机完整访问</option>
                  </select>
                </div>
              </SettingsGroup>
              <SettingsGroup
                title="操作确认"
                description="选择何时要求用户批准"
              >
                <div className="grid gap-3 sm:grid-cols-2">
                  <label className="text-[10px] text-[#75838c]">
                    审批策略
                    <select className={`${field} mt-1 w-full`}>
                      <option>日常操作自动通过（推荐）</option>
                      <option>涉及修改或外部操作时确认</option>
                      <option>没有授权就停止</option>
                      <option>完全信任，不确认</option>
                    </select>
                  </label>
                  <label className="text-[10px] text-[#75838c]">
                    审批等待时间
                    <select className={`${field} mt-1 w-full`}>
                      <option>1 分钟（推荐）</option>
                      <option>30 秒</option>
                      <option>2 分钟</option>
                      <option>5 分钟</option>
                    </select>
                  </label>
                </div>
              </SettingsGroup>
              <SettingsGroup
                title="项目访问与共享"
                description="配置文件、扩展权限及其他项目共享"
              >
                <div className="mb-2 flex items-center justify-between rounded-md border border-[#e2e8ec] px-3 py-2 text-[11px]">
                  <span>项目配置权限</span>
                  <button className="rounded-full bg-[#dce8ee] px-2 py-1 text-[10px] text-[#36596b]">
                    已授权
                  </button>
                </div>
                <div className="flex items-center gap-2 rounded-md border border-[#e2e8ec] px-3 py-2 text-[11px]">
                  <FolderOpen size={13} className="text-[#71808a]" />
                  <span className="min-w-0 flex-1">共享文件与文件夹</span>
                  <span className="text-[10px] text-[#84929b]">4 个来源</span>
                  <button className={button}>添加共享</button>
                </div>
                <p className="mt-2 text-[10px] text-[#84929b]">
                  选择文件或文件夹后可设置参与项目及查看/协作编辑权限。
                </p>
              </SettingsGroup>
              <SettingsGroup
                title="隔离环境"
                description="同一项目任务复用容器环境"
              >
                <details className="rounded-md border border-[#e2e8ec] bg-white p-3">
                  <summary className="cursor-pointer text-xs font-medium">
                    环境准备与高级选项
                  </summary>
                  <p className="my-2 text-[10px] text-[#84929b]">
                    Windows、Linux 和 macOS 的项目隔离统一使用
                    Docker；不可用时停止执行，不回退到本机。
                  </p>
                  <button className={button}>
                    <RefreshCw size={12} />
                    自动准备并检查
                  </button>
                  <div className="mt-3 grid gap-2 sm:grid-cols-2">
                    <label className="text-[10px] text-[#75838c]">
                      容器程序
                      <select className={`${field} mt-1 w-full`}>
                        <option>自动选择</option>
                        <option>Docker</option>
                        <option>Podman</option>
                      </select>
                    </label>
                    <label className="text-[10px] text-[#75838c]">
                      容器网络
                      <input
                        className={`${field} mt-1 w-full`}
                        defaultValue="bridge"
                      />
                    </label>
                    <label className="text-[10px] text-[#75838c]">
                      DNS 服务器
                      <input
                        className={`${field} mt-1 w-full`}
                        placeholder="留空使用引擎默认值"
                      />
                    </label>
                    <label className="text-[10px] text-[#75838c]">
                      网络连通测试地址
                      <input
                        className={`${field} mt-1 w-full`}
                        placeholder="可选"
                      />
                    </label>
                  </div>
                  <div className="mt-3 flex items-center justify-between border-t border-[#edf0f2] pt-2 text-[10px]">
                    <span>CPU 配额</span>
                    <span className="text-[#84929b]">不限制</span>
                  </div>
                  <div className="mt-2 flex items-center justify-between text-[10px]">
                    <span>内存上限</span>
                    <span className="text-[#84929b]">不限制</span>
                  </div>
                </details>
              </SettingsGroup>
              <SettingsGroup
                title="待处理审批"
                description="查看当前项目需要确认的操作"
              >
                <div className="flex items-center gap-2 rounded-md bg-[#f3f6f8] px-3 py-3 text-[11px] text-[#71808a]">
                  <Check size={14} className="text-[#47805b]" />
                  当前没有待处理审批
                </div>
              </SettingsGroup>
            </>
          )}
          {page === "models" && (
            <>
              <div className="mb-3 flex gap-1 border-b border-[#dce3e8]">
                <button className="border-b-2 border-[#28749e] px-3 py-2 text-xs font-medium text-[#286d92]">
                  聊天模型
                </button>
                <button className="px-3 py-2 text-xs text-[#71808a]">
                  功能模型
                </button>
                <button className={`${button} ml-auto mb-1`}>
                  <Plus size={13} />
                  新增供应商
                </button>
              </div>
              <div className="flex min-h-[340px] overflow-hidden rounded-md border border-[#dce3e8] bg-white">
                <div className="w-[210px] shrink-0 border-r border-[#e3e9ed] p-2 max-sm:w-[145px]">
                  <div className="mb-2 flex items-center gap-1">
                    <Search size={12} className="text-[#8a979f]" />
                    <input
                      placeholder="搜索供应商或模型"
                      className="min-w-0 text-[10px] outline-none"
                    />
                  </div>
                  {["OpenAI · 4", "DeepSeek · 2"].map((item, index) => (
                    <button
                      key={item}
                      className={`mb-1 flex h-8 w-full items-center rounded px-2 text-left text-[10px] ${index === 0 ? "bg-[#edf4f8] text-[#286d92]" : "text-[#63727c] hover:bg-[#f3f6f8]"}`}
                    >
                      {item}
                    </button>
                  ))}
                </div>
                <div className="min-w-0 flex-1 p-3 sm:p-4">
                  <div className="mb-3 flex items-center gap-2">
                    <strong className="text-xs">OpenAI</strong>
                    <span className="rounded bg-[#edf4f8] px-1.5 py-0.5 text-[9px] text-[#42718a]">
                      已连接
                    </span>
                    <button className={`${button} ml-auto`}>
                      <Plus size={12} />
                      新增模型
                    </button>
                  </div>
                  {["GPT-6.1", "GPT-6.1-mini", "GPT-5.6"].map((item, index) => (
                    <div
                      key={item}
                      className="flex h-10 items-center gap-2 border-t border-[#edf0f2] text-[11px]"
                    >
                      <Sparkles size={13} className="text-[#708590]" />
                      <span className="flex-1">{item}</span>
                      <span className="text-[9px] text-[#84929b]">
                        {index === 0 ? "默认" : ""}
                      </span>
                      <MoreHorizontal size={15} className="text-[#87959e]" />
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
          {page === "extensions" && (
            <>
              <div className="mb-3 flex flex-wrap items-center gap-1 border-b border-[#dce3e8]">
                {(
                  [
                    ["apps", "应用"],
                    ["plugins", "插件"],
                    ["skills", "Skill"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    onClick={() => {
                      setExtensionTab(key);
                      setSelectedExtension(
                        key === "apps"
                          ? "文件"
                          : key === "plugins"
                            ? "Browser"
                            : "订单处理",
                      );
                      setExtensionDetailTab("settings");
                    }}
                    className={`px-3 py-2 text-xs ${extensionTab === key ? "border-b-2 border-[#28749e] font-medium text-[#286d92]" : "text-[#71808a]"}`}
                  >
                    {label}
                  </button>
                ))}
                <button
                  onClick={() => setExtensionAddOpen(!extensionAddOpen)}
                  className={`${button} ml-auto mb-1`}
                >
                  <Plus size={13} />
                  添加
                </button>
              </div>
              {extensionAddOpen && (
                <ExtensionImportPanel
                  tab={extensionTab}
                  skillAddSource={skillAddSource}
                  setSkillAddSource={setSkillAddSource}
                />
              )}
              <ExtensionDetails
                tab={extensionTab}
                items={extensionItems}
                selected={selectedExtension}
                setSelected={setSelectedExtension}
                detailTab={extensionDetailTab}
                setDetailTab={setExtensionDetailTab}
              />
            </>
          )}
        </div>
      </main>
    </SettingsPageFrame>
  );
}

function SettingsGroup({
  title,
  description,
  children,
}: {
  title: string;
  description: string;
  children: ReactNode;
}) {
  return (
    <section className="settings-group border-t border-[#dce3e8] py-4">
      <div className="mb-3">
        <h2 className="text-xs font-semibold">{title}</h2>
        <p className="mt-1 text-[10px] text-[#84929b]">{description}</p>
      </div>
      {children}
    </section>
  );
}

type ExtensionTab = "apps" | "plugins" | "skills";
function ExtensionImportPanel({
  tab,
  skillAddSource,
  setSkillAddSource,
}: {
  tab: ExtensionTab;
  skillAddSource: "search" | "local";
  setSkillAddSource: (source: "search" | "local") => void;
}) {
  const isSkill = tab === "skills";
  return (
    <section className="mb-3 rounded-md border border-[#dce4eb] bg-white p-3">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <strong className="mr-auto text-[11px]">
          {isSkill
            ? "添加 Skill"
            : tab === "apps"
              ? "导入应用包"
              : "导入插件包"}
        </strong>
        {isSkill && (
          <>
            <div className="flex rounded-md border border-[#d9e0e5] p-0.5">
              <button
                onClick={() => setSkillAddSource("search")}
                className={`${baseButton} ${skillAddSource === "search" ? "bg-[#eaf2fb] text-[#286d92]" : "text-[#71808a]"}`}
              >
                在线搜索
              </button>
              <button
                onClick={() => setSkillAddSource("local")}
                className={`${baseButton} ${skillAddSource === "local" ? "bg-[#eaf2fb] text-[#286d92]" : "text-[#71808a]"}`}
              >
                本地导入
              </button>
            </div>
            <select
              aria-label="Skill 安装范围"
              className={`${field} w-[130px]`}
            >
              <option>当前项目</option>
              <option>全局</option>
            </select>
          </>
        )}
      </div>
      {isSkill && skillAddSource === "search" ? (
        <div className="flex gap-2">
          <input
            className={`${field} min-w-0 flex-1`}
            placeholder="搜索 Skill"
          />
          <button className={button}>
            <Search size={13} />
            搜索
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <input
            className={`${field} min-w-[180px] flex-1`}
            placeholder={
              isSkill ? "SKILL.md 文件或目录路径" : "扩展目录或文件路径"
            }
          />
          <button className={button}>浏览</button>
          <button className={button}>预览</button>
        </div>
      )}
      <p className="mt-2 text-[10px] text-[#84929b]">
        {isSkill && skillAddSource === "search"
          ? "搜索结果可安装到当前项目或全局。"
          : "使用运行 Pinory 的电脑上的路径。确认内容后再安装。"}
      </p>
    </section>
  );
}
function ExtensionDetails({
  tab,
  items,
  selected,
  setSelected,
  detailTab,
  setDetailTab,
}: {
  tab: ExtensionTab;
  items: string[];
  selected: string;
  setSelected: (value: string) => void;
  detailTab: "settings" | "permissions";
  setDetailTab: (value: "settings" | "permissions") => void;
}) {
  const isSkill = tab === "skills";
  const isPlugin = tab === "plugins";
  const [enabledById, setEnabledById] = useState<Record<string, boolean>>({});
  const [backgroundById, setBackgroundById] = useState<Record<string, boolean>>(
    {},
  );
  const [modelEnabledById, setModelEnabledById] = useState<
    Record<string, boolean>
  >({});
  const [pinnedById, setPinnedById] = useState<Record<string, boolean>>({});
  const enabled = enabledById[selected] ?? true;
  const backgroundEnabled = backgroundById[selected] ?? true;
  const modelEnabled = modelEnabledById[selected] ?? true;
  const pinned =
    pinnedById[selected] ?? ["文件", "早安收银"].includes(selected);
  const hasBackground = isPlugin || ["早安收银", "任务"].includes(selected);
  const canUninstall = isSkill || isPlugin || selected !== "文件";
  const extensionKind = isSkill ? "Skill" : isPlugin ? "插件" : "应用";
  const extensionPath = isSkill
    ? `.pi/skills/${selected}/SKILL.md`
    : `.pi/${isPlugin ? "plugins" : "apps"}/${selected.toLowerCase()}`;
  return (
    <div className="extension-layout flex min-h-[340px] overflow-hidden rounded-md border border-[#dce4eb] bg-white">
      <div className="extension-list w-[230px] shrink-0 border-r border-[#e3e9ed] p-2 max-sm:w-[140px]">
        {items.map((item) => (
          <button
            key={item}
            onClick={() => setSelected(item)}
            className={`mb-1 flex h-9 w-full items-center gap-2 rounded px-2 text-left text-[10px] ${selected === item ? "bg-[#eaf2fb] text-[#225f9b]" : "text-[#5d6c75] hover:bg-[#f3f6f8]"}`}
          >
            <span className="flex size-5 shrink-0 items-center justify-center rounded bg-[#eef3f8]">
              {isSkill ? (
                <WandSparkles size={12} />
              ) : isPlugin ? (
                <Wrench size={12} />
              ) : (
                <File size={12} />
              )}
            </span>
            <span className="truncate">{item}</span>
          </button>
        ))}
      </div>
      <div className="min-w-0 flex-1 p-3 sm:p-4">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <div className="flex size-8 shrink-0 items-center justify-center rounded-md bg-[#eef3f8] text-[#356f9f]">
            {isSkill ? (
              <WandSparkles size={16} />
            ) : isPlugin ? (
              <Wrench size={16} />
            ) : (
              <Clipboard size={16} />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <strong className="block text-xs">{selected}</strong>
            <span className="text-[10px] text-[#84929b]">
              {isSkill ? "项目 Skill" : `${extensionKind} · 项目安装 · v1.0.0`}
            </span>
          </div>
          {isSkill ? (
            <button
              type="button"
              aria-pressed={modelEnabled}
              onClick={() =>
                setModelEnabledById((current) => ({
                  ...current,
                  [selected]: !modelEnabled,
                }))
              }
              className={quietButton}
              title="控制 Skill 是否出现在模型提示词中"
            >
              <span
                className={`status-dot ${modelEnabled ? "status-on" : "status-off"}`}
              />
              模型调用 {modelEnabled ? "开启" : "关闭"}
            </button>
          ) : (
            <>
              <button
                type="button"
                aria-pressed={enabled}
                onClick={() =>
                  setEnabledById((current) => ({
                    ...current,
                    [selected]: !enabled,
                  }))
                }
                className={quietButton}
              >
                <span
                  className={`status-dot ${enabled ? "status-on" : "status-off"}`}
                />
                启用
              </button>
              {hasBackground && (
                <button
                  type="button"
                  aria-pressed={backgroundEnabled}
                  onClick={() =>
                    setBackgroundById((current) => ({
                      ...current,
                      [selected]: !backgroundEnabled,
                    }))
                  }
                  className={quietButton}
                  title="关闭后仍可手动使用"
                >
                  <span
                    className={`status-dot ${backgroundEnabled ? "status-on" : "status-off"}`}
                  />
                  后台运行
                </button>
              )}
            </>
          )}
          {canUninstall && (
            <button className={`${quietButton} text-[#a54444]`}>卸载</button>
          )}
        </div>
        {!isSkill && (
          <div
            className="mb-3 flex border-b border-[#e3e9ed]"
            role="tablist"
            aria-label={`${extensionKind}详情`}
          >
            {(["settings", "permissions"] as const).map((value, index) => (
              <button
                key={value}
                role="tab"
                aria-selected={detailTab === value}
                onClick={() => setDetailTab(value)}
                className={`px-3 py-2 text-[10px] ${detailTab === value ? "border-b-2 border-[#28749e] font-medium text-[#225f9b]" : "text-[#71808a]"}`}
              >
                {index === 0 ? "设置" : "权限"}
              </button>
            ))}
          </div>
        )}
        {isSkill ? (
          <div className="space-y-3 text-[10px] text-[#71808a]">
            <DetailRow label="路径">
              <code className="break-all text-[#53636d]">{extensionPath}</code>
            </DetailRow>
            <DetailRow label="描述">
              按订单信息更新商品零售价和分销利润。
            </DetailRow>
            <DetailRow label="模型可见性">
              <span>
                {modelEnabled
                  ? "会出现在模型提示词中，模型可以自动选择调用。"
                  : "不会放入模型提示词，只能手动调用。"}
              </span>
            </DetailRow>
            <p className="text-[#84929b]">
              关闭模型调用后，仍可通过 <code>/skill:{selected}</code> 手动调用。
            </p>
          </div>
        ) : detailTab === "permissions" ? (
          <section className="rounded-md border border-[#e5eaee] p-3">
            <strong className="text-[11px]">{extensionKind}权限</strong>
            <p className="mt-1 text-[10px] text-[#84929b]">
              按当前项目查看和调整此{extensionKind}的文件、网络与工具访问权限。
            </p>
            <button className={`${quietButton} mt-2`}>
              <ShieldCheck size={13} />
              管理权限
            </button>
          </section>
        ) : (
          <>
            <div className="grid gap-x-4 gap-y-2 border-b border-[#edf0f2] pb-3 text-[10px] sm:grid-cols-2">
              <DetailRow label="说明">
                {selected === "文件"
                  ? "浏览和管理当前项目中的文件。"
                  : selected === "早安收银"
                    ? "订单和收银业务管理。"
                    : `项目内的${extensionKind}。`}
              </DetailRow>
              <DetailRow label="路径">
                <code className="break-all text-[#53636d]">
                  {extensionPath}
                </code>
              </DetailRow>
              <DetailRow label="随附 Skill">
                {isPlugin ? "浏览器自动化" : "文件整理 · 订单处理"}
              </DetailRow>
              <DetailRow label="运行状态">
                {enabled ? "可用 · 当前项目已启用" : "已停用"}
              </DetailRow>
            </div>
            {isPlugin && (
              <section className="border-b border-[#edf0f2] py-3">
                <div className="mb-2 flex items-center justify-between">
                  <strong className="text-[11px]">MCP 服务</strong>
                  <span className="text-[10px] text-[#84929b]">随插件启停</span>
                </div>
                <div className="flex items-center gap-2 text-[10px]">
                  <span className="status-dot status-on" />
                  <span className="font-medium">browser</span>
                  <code className="ml-auto text-[#71808a]">stdio · 已连接</code>
                </div>
              </section>
            )}
            <section className="py-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <div>
                  <strong className="text-[11px]">
                    {isPlugin ? "插件配置" : "应用配置"}
                  </strong>
                  <p className="mt-1 text-[10px] text-[#84929b]">
                    当前项目的有效配置；保存时仅写入项目差异。
                  </p>
                </div>
                <button className={quietButton}>显示高级配置</button>
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="text-[10px] text-[#71808a]">
                  工作目录
                  <input
                    className={`${field} mt-1 w-full`}
                    defaultValue="."
                  />
                </label>
                <label className="text-[10px] text-[#71808a]">
                  默认行为
                  <select className={`${field} mt-1 w-full`}>
                    <option>自动</option>
                    <option>手动确认</option>
                  </select>
                </label>
              </div>
            </section>
            {!isPlugin && (
              <div className="flex flex-wrap gap-2 border-t border-[#edf0f2] pt-3">
                <button
                  className={`${baseButton} bg-[#176b9a] text-white hover:bg-[#115b84]`}
                >
                  <ArrowRight size={13} />
                  打开
                </button>
                <button
                  onClick={() =>
                    setPinnedById((current) => ({
                      ...current,
                      [selected]: !pinned,
                    }))
                  }
                  className={button}
                >
                  {pinned ? <PinOff size={13} /> : <Pin size={13} />}
                  {pinned ? "取消固定" : "固定到常用"}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
function DetailRow({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="detail-row min-w-0">
      <div className="detail-row-label mb-1 text-[10px] font-medium uppercase">
        {label}
      </div>
      <div className="min-w-0 text-[11px] leading-5">{children}</div>
    </div>
  );
}
const root = document.getElementById("root");
if (!root) throw new Error("React preview root missing");
createRoot(root).render(<App />);
