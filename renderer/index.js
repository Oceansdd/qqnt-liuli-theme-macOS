// 琉璃主题插件 · 渲染进程侧
// 1) 同步路由作用域（592 条规则依赖 data-hash）
// 2) 注入 CSS：壁纸 → QQ token 打透 → 静态色板兜底 → 外观
// 3) 从壁纸取源色，用 MCU 实时派生 M3 色板（跟随壁纸）
// 4) 顽固容器内联覆盖 + 对比度修复

const SLUG = "liuli-dsh-theme";
import "./pin-groups.js";
import { renderElement } from "./markdown.js";
import * as nameShadow from "./name-shadow.js";
import { FONT_SET_KEY, llApplyFont, buildFontControls } from "./font-picker.js";
import { installLayout, applyBar, nativeBarItem, getActiveInputArea, isInputRendered, applyAll as llLayoutPass, buildLayoutSection, addSettingsGroup, flushLayoutPending, resetLayoutCache } from "./layout-custom.js";
import { installArkExternal } from "./ark-external.js";
import { ROLE_KEY, loadRoles, roleVars, accentPalette, buildRoleControls } from "./color-roles.js";
// 诊断运行时（契约 installer/DIAG-COVERAGE.md 第三、3.2、3.3、3.5 节）：
// 尽早安装，后面整个模块体里任何 console.error / 未捕获异常 / Promise 拒绝
// 都会进环形缓冲并转发主进程 session.log。
import {
    installDiagRuntime, beginBoot, markBootReady, markBootFailed, auditWallpaper,
    collectDiagnostics, getErrors, getErrorCount, buildExportPayload, setImageRatioReader,
    noteThemeFailure, notePanelBuild
} from "./diag.js";
import { installAvatarStick, scheduleStick } from "./stick-avatars.js";
import { installBackgroundPerformance } from "./background-performance.js";
import { readMessageRecord, readContactType } from "./qq-bridge.js";
import { setScrollTimeEnabled } from "./scroll-time.js";
import { motion } from "./motion.js";
import { installSidePaneMotion } from "./side-pane-motion.js";
import { installSwitchMotion } from "./switch-motion.js";
import { initSideLists, installSideListObserver, llWatchContactList } from "./side-lists.js";
import {
    moveSenderIntoBubble, syncRowMetadata, liuliMessagePass, installMessageObserver, syncMessageRoots, markThemeDirty, installThemePasses
} from "./theme-passes.js";
beginBoot();
installDiagRuntime();
const ASSET_BASE = "local://profile/plugins/" + SLUG + "/assets/";
const FILES = ["wallpaper.css", "qq-tokens.css", "palette.css", "liuli.css", "typography.css", "panel.css", "settings-page.css", "details.css", "no-dividers.css", "input-bar.css", "bubbles.css", "scroll-time.css", "layout.css", "lists.css", "motion.css", "markdown.css", "layout-custom.css", "liquid-glass.css", "pin-groups.css"];
const STYLE_ID = "liuli-dsh-theme";
const WALLPAPER = ASSET_BASE + "wallpaper.jpg";
// 默认壁纸不随插件发布：assets/wallpaper.css（内联壁纸）和 assets/wallpaper.jpg（取色用）
// 都是可选的本地文件。没有时没有默认壁纸，取色回退 DEFAULT_SOURCE，在设置页选图即可。
const OPTIONAL_FILES = new Set(["wallpaper.css"]);
const DEFAULT_SOURCE = "#1d9bf0";

// QQ 的透明共享辅助窗口使用 about:blank，预加载窗口则使用 app:// 路由。
function shouldSkipTheme() {
    return location.href === "about:blank" || location.hash === "#/screenshareclosewindow";
}

// 只读聊天记录查看页（合并转发 / 历史记录）保持原生 QQ 气泡，避免无 .chat-msg-area 容器下套用 TG/TIM 气泡样式错位
function isNativeBubbleRoute(hash = location.hash || "") {
    return hash === "#/forward" || hash.startsWith("#/forward/") || hash.startsWith("#/forward?")
        || hash === "#/chat-history" || hash.startsWith("#/chat-history/") || hash.startsWith("#/chat-history?");
}

/* ---------- 路由作用域 ---------- */
function installRouteScope() {
    if (window.__liuliRouteScope) return;
    window.__liuliRouteScope = true;
    const body = document.body;
    const sync = () => {
        const hash = location.hash || "";
        const path = location.pathname || "";
        const routeChanged = body.dataset.hash !== hash || body.dataset.pathname !== path;
        if (body.dataset.hash !== hash) body.dataset.hash = hash;
        if (body.dataset.pathname !== path) body.dataset.pathname = path;
        // 值不变就不写：body 上的自定义属性一写，整页样式都要重算
        if (body.style.getPropertyValue("--hash") !== hash) body.style.setProperty("--hash", hash);
        if (body.style.getPropertyValue("--pathname") !== path) body.style.setProperty("--pathname", path);
        const scope = hash.indexOf("#/setting") === 0 ? "setting"
            : (hash === "#/main" || hash.indexOf("#/main/") === 0) ? "main"
            : (hash === "" || hash === "#/blank") ? "boot" : "aux";
        if (body.dataset.liuliScope !== scope) {
            body.dataset.liuliScope = scope;
            if (scope !== "main") {
                document.getElementById("liuli-nav-handle")?.removeAttribute("data-liuli-sidebar-hover");
            }
            // 预创建窗口从 #/blank 切入主窗时补装侧栏与切会话动效控制器
            if (scope === "main" && window.__liuliMainMotionBooted) {
                llInstallMainMotions();
            }
        }
        if (routeChanged) {
            syncMessageRoots();
            if (body.dataset.liuliChatStyle) llApplyChatStyle();
        }
        // 预创建窗口可以先恢复外观，再切到真正的会话页。
        if (llPinGroupsInContactRoute !== undefined && llPinGroupsInContactRoute !== llPinGroupsRoute()) {
            llApplyPinGroups();
        }
    };
    sync();
    addEventListener("hashchange", sync);
    addEventListener("popstate", sync);
    const syncWindowFocus = () => body.toggleAttribute("data-liuli-window-focused", document.hasFocus());
    syncWindowFocus();
    window.addEventListener("focus", syncWindowFocus);
    window.addEventListener("blur", syncWindowFocus);
    setInterval(sync, 400);
}

/* ---------- 壁纸取色（照搬 dsh liuli-runtime.ts） ----------
 * 缩到 64×64，挑"最鲜艳且不太暗/太亮"的像素作为源色。
 * 原项目还会再和 MCU 的 sourceColorFromImage 比对色度，取更鲜艳的那个；
 * 这里简化为只用 chromatics，效果等价且不依赖额外 API。
 */
function chromaticSourceFromCanvas(ctx, w, h) {
    let px;
    try { px = ctx.getImageData(0, 0, w, h).data; } catch (e) { return null; }
    let best = { r: 29, g: 155, b: 240, score: -1 };
    for (let i = 0; i < px.length; i += 4) {
        const r = px[i], g = px[i + 1], b = px[i + 2], a = px[i + 3];
        if (a < 128) continue;
        const max = Math.max(r, g, b), min = Math.min(r, g, b);
        const chroma = max - min;
        const l = (max + min) / 2;
        if (l < 35 || l > 220) continue;
        const score = chroma - Math.abs(l - 128) * 0.4;
        if (score > best.score) best = { r, g, b, score };
    }
    const hex = v => v.toString(16).padStart(2, "0");
    return "#" + hex(best.r) + hex(best.g) + hex(best.b);
}

function chromaOf(hex) {
    const h = hex.replace("#", "");
    const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
    return Math.max(r, g, b) - Math.min(r, g, b);
}

async function extractSource() {
    const img = new Image();
    // 用户选过壁纸就从那张取色；之前固定读插件自带的 wallpaper.jpg，
    // 换了壁纸主题色也不变（"没有自动取色"）。
    let src = WALLPAPER;
    try {
        const st = loadWallpaperState();
        if (st && st.src) src = st.src;
    } catch (e) {}
    img.src = src;
    if (img.decode) { await img.decode(); } else {
        await new Promise((res, rej) => { img.onload = res; img.onerror = rej; });
    }
    /* #37：取色这一步本来就要把壁纸解码一遍，顺手把真实宽高比记进比例缓存。
     * 启动流程是「await applyDynamicPalette() → renderWallpaper(...,"boot")」，
     * 有了这一步，首帧渲染就能直接拿到比例，不会因为 ratioKnown:false 画成拉伸。 */
    try {
        if (img.naturalWidth > 0 && img.naturalHeight > 0) {
            llImageRatioCache.set(src, img.naturalWidth / img.naturalHeight);
        }
    } catch (e) { /* 静默 */ }
    const size = 64;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) return DEFAULT_SOURCE;
    ctx.drawImage(img, 0, 0, size, size);
    const picked = chromaticSourceFromCanvas(ctx, size, size);
    if (!picked) return DEFAULT_SOURCE;
    // 太灰就回退默认蓝（与 liuli-palette 的 chromaOf >= 24 判据一致）
    return chromaOf(picked) >= 24 ? picked : DEFAULT_SOURCE;
}

/* ---------- MCU 派生 M3 色板（照搬 liuli-palette.ts） ---------- */
const SURFACE_TONES = {
    light: { appBg: 98, low: 96, mid: 94, high: 92, highest: 90 },
    dark: { appBg: 6, low: 10, mid: 12, high: 17, highest: 22 }
};
const SCRIM = { low: 0.05, mid: 0.08, high: 0.11, highest: 0.14 };

function rgbTriplet(hex) {
    const h = hex.replace("#", "");
    return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16)).join(", ");
}

function alphaComposite(fg, bg, a) {
    const ph = fg.replace("#", ""), bh = bg.replace("#", "");
    const out = [0, 2, 4].map(i => {
        const p = parseInt(ph.slice(i, i + 2), 16);
        const b = parseInt(bh.slice(i, i + 2), 16);
        return Math.round(a * p + (1 - a) * b).toString(16).padStart(2, "0");
    });
    return "#" + out.join("");
}

function deriveVars(mcu, sourceHex, isDark, roles) {
    const theme = mcu.themeFromSourceColor(mcu.argbFromHex(sourceHex));
    const s = isDark ? theme.schemes.dark : theme.schemes.light;
    // 强调色可以换成次色 / 第三色（配色设置，#12）：同一条色调上取同样的 tone
    const acc = roles && (roles.accent === "secondary" || roles.accent === "tertiary") ? roles.accent : "primary";
    const tp = accentPalette(theme, roles);
    const neutral = theme.palettes.neutral;
    const nv = theme.palettes.neutralVariant;
    const st = SURFACE_TONES[isDark ? "dark" : "light"];
    const sc = t => mcu.hexFromArgb(neutral.tone(t));
    const primary = mcu.hexFromArgb(s[acc]);
    const onPrimary = mcu.hexFromArgb(s["on" + acc.charAt(0).toUpperCase() + acc.slice(1)]);
    const cLow = sc(st.low), cMid = sc(st.mid), cHigh = sc(st.high), cHighest = sc(st.highest);
    const glass2 = mcu.hexFromArgb(s.onSurfaceVariant);

    return {
        "--ll-brand": primary,
        "--ll-brand-rgb": rgbTriplet(primary),
        "--ll-brand-hover": mcu.hexFromArgb(tp.tone(isDark ? 76 : 44)),
        "--ll-brand-pressed": mcu.hexFromArgb(tp.tone(isDark ? 84 : 36)),
        "--ll-brand-tint": mcu.hexFromArgb(tp.tone(isDark ? 24 : 90)),
        "--ll-brand-weak": mcu.hexFromArgb(tp.tone(isDark ? 32 : 88)),
        "--ll-brand-line": mcu.hexFromArgb(tp.tone(isDark ? 48 : 60)),
        "--ll-on-brand": onPrimary,
        // 实底强调色上的描边要带 alpha（壁纸选框四角手柄），另给一个三元组，值同 onPrimary。
        "--ll-on-brand-rgb": rgbTriplet(onPrimary),
        "--ll-secondary": mcu.hexFromArgb(s.secondary),
        "--ll-tertiary": mcu.hexFromArgb(s.tertiary),
        "--ll-tertiary-container": mcu.hexFromArgb(s.tertiaryContainer),
        "--ll-on-tertiary-container": mcu.hexFromArgb(s.onTertiaryContainer),
        "--ll-secondary-container": mcu.hexFromArgb(s.secondaryContainer),
        "--ll-on-secondary-container": mcu.hexFromArgb(s.onSecondaryContainer),
        "--ll-on-glass": mcu.hexFromArgb(s.onSurface),
        "--ll-on-glass-rgb": rgbTriplet(mcu.hexFromArgb(s.onSurface)),
        // 文字角色以「没有壁纸」为基准：亮色底纯白、暗色底纯黑（liuli.css #app 底色）。
        // 在这个基准上 M3 的 onSurface / onSurfaceVariant / tone 40(66) 三级都远高于 4.5:1，层级也清楚；
        // 壁纸太暗 / 太亮时靠用户调不透明度和遮罩（滑条提示里有推荐区间），不再把文字压深来硬扛。
        "--ll-on-glass-2": glass2,
        "--ll-on-glass-2-rgb": rgbTriplet(glass2),
        "--ll-on-glass-3": mcu.hexFromArgb(nv.tone(isDark ? 66 : 40)),
        // 气泡里的发送者名字（markdown.css）= tertiary；玻璃上的链接 / @别人 = 强调色
        "--ll-name": mcu.hexFromArgb(s.tertiary),
        "--ll-link": primary,
        "--ll-on-glass-4": mcu.hexFromArgb(s.outlineVariant),
        "--ll-app-bg": sc(st.appBg),
        "--ll-surface-low": cLow,
        "--ll-surface-mid": cMid,
        "--ll-surface-high": cHigh,
        "--ll-surface-highest": cHighest,
        "--ll-surface-1": alphaComposite(primary, cLow, SCRIM.low),
        "--ll-surface-2": alphaComposite(primary, cMid, SCRIM.mid),
        "--ll-surface-3": alphaComposite(primary, cHigh, SCRIM.high),
        "--ll-surface-4": alphaComposite(primary, cHighest, SCRIM.highest),
        // 与 DSH liuli-runtime 一致：亚克力底取壁纸派生的 bg2/bg1/bg4（带品牌色相），
        // 之前这里没写，--ll-acrylic 停在静态蓝灰 30,37,48，和粉色品牌色对不上。
        "--ll-acrylic": rgbTriplet(alphaComposite(primary, cMid, SCRIM.mid)),
        "--ll-acrylic-low": rgbTriplet(alphaComposite(primary, cLow, SCRIM.low)),
        "--ll-acrylic-high": rgbTriplet(alphaComposite(primary, cHighest, SCRIM.highest)),
        "--ll-stroke-1": mcu.hexFromArgb(s.outline),
        "--ll-stroke-2": mcu.hexFromArgb(s.outlineVariant),
        // DSH border-l1 = stroke3：卡片发丝线。
        // 亮色原来是 tone 90（近白），叠在同样近白的玻璃上等于没有；改 tone 80 才看得见。
        // 暗色仍是 tone 40，视觉与改前完全一致。
        "--ll-stroke-3": mcu.hexFromArgb(nv.tone(isDark ? 40 : 80)),
        // DSH 侧栏选中项 = primaryContainer + onPrimaryContainer 指示条
        "--ll-primary-container": mcu.hexFromArgb(s.primaryContainer),
        "--ll-on-primary-container": mcu.hexFromArgb(s.onPrimaryContainer),
        "--ll-popup-bg": isDark ? sc(st.high) : sc(st.highest),
        // 壁纸遮罩的两种候选颜色（需求 A）：亮色主题默认盖白、暗色主题默认盖黑，
        // 具体用哪一种由设置里的 veilLight / veilDark 决定，最终写进 --ll-veil-rgb
        // （见 llApplyModeSettings）。这里只提供两者，不再按当前明暗写死。
        // 白色遮罩固定取中性色 tone 98（不论当前明暗都是同一档"纸白"）；
        // 弹窗遮罩 --ll-scrim-rgb 仍是黑（M3 scrim 语义）。
        "--ll-veil-white-rgb": rgbTriplet(sc(98)),
        "--ll-veil-black-rgb": "0, 0, 0",
        // 亮色下压在壁纸文字后面的浅色光晕（CSS 侧引用 --ll-halo-rgb）
        "--ll-halo-rgb": rgbTriplet(sc(98)),
        // 阴影基色：亮色用墨色（neutral tone 10），暗色保持纯黑（与改前一致）
        "--ll-shadow-rgb": isDark ? "0, 0, 0" : rgbTriplet(sc(10)),
        "--ll-danger": mcu.hexFromArgb(s.error),
        "--ll-danger-rgb": rgbTriplet(mcu.hexFromArgb(s.error)),
        "--ll-danger-bg": mcu.hexFromArgb(s.errorContainer),
        // M3 onError：压在 error 实底上的文字 / 图标（标题栏关闭按钮悬停、未读角标）。
        // 亮色的 error 是深红、暗色的 error 是浅红，写死白字在暗色下根本读不清。
        "--ll-on-danger": mcu.hexFromArgb(s.onError),
        // M3 inverseSurface / inverseOnSurface：轻提示（snackbar，QQ 的 .q-toast-item）用。
        // 和当前明暗反着来，暗色下是浅底深字、亮色下是深底浅字，压在什么界面上都看得清。
        "--ll-inverse-surface": mcu.hexFromArgb(s.inverseSurface),
        "--ll-inverse-on-surface": mcu.hexFromArgb(s.inverseOnSurface),
        "--ll-success": mcu.hexFromArgb(s.tertiary),
        // 警告色：亮色的 tertiaryContainer 是 tone 90 近白，当成警告图标 / 文字色根本看不见，
        // 亮色改用 tertiary（tone 40）；暗色保持 tertiaryContainer，视觉不变。
        "--ll-warn": mcu.hexFromArgb(isDark ? s.tertiaryContainer : s.tertiary)
    };
}

let llPaletteRevision = 0;
let llColorPageRefresh;
let llRoleControlsRefresh;
function llColorSource() {
    const raw = localStorage.getItem(LL_COLOR_SOURCE_KEY);
    return raw ? JSON.parse(raw) : { mode: "wallpaper", hex: DEFAULT_SOURCE.toUpperCase() };
}

async function applyDynamicPalette() {
    if (shouldSkipTheme() || window.__liuliPaletteApplied) return;
    window.__liuliPaletteApplied = true;
    const revision = ++llPaletteRevision;
    const choice = llColorSource();
    const source = choice.mode === "custom" ? choice.hex : await extractSource().catch(() => DEFAULT_SOURCE);
    const mcu = await import(ASSET_BASE + "mcu.js");
    if (revision !== llPaletteRevision) return;
    const isDark = llIsDark();
    const roles = loadRoles();
    const vars = deriveVars(mcu, source, isDark, roles);
    // 选中项 / 气泡用哪个 M3 角色：见 color-roles.js（#7 #12）。
    // 旧版自己的气泡固定取「相反明暗」方案的 primaryContainer，现在默认同方案，「反相」保留旧样子。
    try {
        const theme = mcu.themeFromSourceColor(mcu.argbFromHex(source));
        Object.assign(vars, roleVars(mcu, theme, isDark, roles));
    } catch (e) {}
    const body = document.body;
    for (const k in vars) {
        if (vars[k] === null) body.style.removeProperty(k);
        else body.style.setProperty(k, vars[k]);
    }
    body.dataset.liuliSource = source;
    // 对方的气泡选了彩色（实底）配色：气泡尾巴可以压进气泡 1px 盖住缝（bubbles.css，#16）
    body.toggleAttribute("data-liuli-other-solid", vars["--ll-bubble-other"] != null);
    // 色板换了明暗，随模式变化的遮罩 / 阴影也要跟着重写（需求 A.2）
    llApplyModeSettings();
    llColorPageRefresh?.();
    llRoleControlsRefresh?.(roles);
    llApplyChatExtras();
    console.log("[liuli-dsh-theme] color source = " + source + " (brand " + vars["--ll-brand"] + ")");
}

/* ---------- 承载层：只这些允许挂玻璃 ---------- */
const GLASS = [
    [".container-sidebar", "var(--ll-liquid-panel-bg, var(--ll-noise), rgba(var(--ll-acrylic), var(--ll-material-opacity)))", "var(--ll-liquid-panel-blur, var(--ll-material-blur))"],
    [".recent-contact", "var(--ll-liquid-panel-bg, var(--ll-noise), rgba(var(--ll-acrylic), var(--ll-material-opacity)))", "var(--ll-liquid-panel-blur, var(--ll-material-blur))"],
    // .chat-header 不加材质（群聊标题栏保持通透）
    // .chat-input-area 也不加！它的 backdrop-filter 是内联写入的，
    // 会让内部的 .msg-input（ProseMirror 编辑器）完全不绘制 ——
    // 表现就是"输入框消失、点了没反应"。输入区背景改由 input-bar.css 提供。
    [".right-sidebar", "var(--ll-liquid-detail-bg, var(--ll-noise), rgba(var(--ll-acrylic), var(--ll-material-opacity)))", "var(--ll-liquid-detail-blur, var(--ll-material-blur))"],
    [".group-box", "var(--ll-liquid-detail-bg, var(--ll-noise), rgba(var(--ll-acrylic), var(--ll-material-opacity)))", "var(--ll-liquid-detail-blur, var(--ll-material-blur))"],
    // 左下角资料卡；必须排除 .topbar-profile（顶部同名元素宽 1797px）
    [".user-profile-card:not(.topbar-profile)", "var(--ll-noise), rgba(var(--ll-acrylic), var(--ll-material-opacity))"]
];
const CLEAR = [
    ".message-panel", ".container-content-view", ".two-col-layout",
    ".two-col-layout__aside", ".two-col-layout__main", ".aio", ".group-chat",
    ".chat-msg-area",
    ".sidebar-nav", ".sidebar-wrapper",
    ".group-panel", ".group-box__container", ".group-box__wrapper",
    ".group-notice", ".group-member", ".group-user", ".group-member-list"
];

/* ---------- 颜色归一化 ----------
 * QQ 有大量规则直接写死颜色（不走 token），实测高频：
 *   rgba(255,255,255,0.9)  ×240   主文字
 *   rgba(255,255,255,0.4)  ×46
 *   rgba(255,255,255,0.7)  ×28   图标
 *   rgb(128,128,128)       ×若干  次要文字
 *   rgb(0,102,204)         tab 遮罩 / 发送按钮
 *   rgb(247,76,48)         红点
 * 这些只能靠内联改写。只改 color（不改背景），且只处理叶子节点，
 * 纯白 rgb(255,255,255) 不动 —— 那通常是品牌色实底上的正确反色。
 */
const QQ_COLOR_MAP = {
    "rgba(255, 255, 255, 0.9)": "var(--ll-on-glass)",
    "rgba(255, 255, 255, 0.8)": "var(--ll-on-glass)",
    "rgba(255, 255, 255, 0.7)": "var(--ll-on-glass-2)",
    "rgba(255, 255, 255, 0.6)": "var(--ll-on-glass-2)",
    "rgba(255, 255, 255, 0.5)": "var(--ll-on-glass-3)",
    "rgba(255, 255, 255, 0.4)": "var(--ll-on-glass-3)",
    "rgba(255, 255, 255, 0.3)": "var(--ll-on-glass-3)",
    "rgb(128, 128, 128)": "var(--ll-on-glass-2)",
    "rgb(102, 102, 102)": "var(--ll-on-glass-2)",
    "rgb(153, 153, 153)": "var(--ll-on-glass-2)",
    "rgb(204, 204, 204)": "var(--ll-on-glass-3)",
    "rgb(0, 102, 204)": "var(--ll-brand)",
    "rgb(45, 119, 229)": "var(--ll-brand)",
    "rgb(0, 153, 255)": "var(--ll-brand)",
    "rgb(247, 76, 48)": "var(--ll-danger)",
    "rgb(255, 51, 82)": "var(--ll-danger)",
    "rgb(21, 209, 115)": "var(--ll-success)",
    "rgb(255, 179, 0)": "var(--ll-warn)"
};

/* 性能护栏（2026-10-29）：发起群聊的选人对话框一次挂上几千个节点，
 * 原来每 1.5 秒对全页每个叶子节点 getComputedStyle，主线程被拖死。
 * 现在：每个节点只检查一次（WeakSet），每轮最多花 8ms，剩下的下一轮接着做。 */
const llColorSeen = new WeakSet();
function normalizeColors() {
    try {
        const t0 = performance.now();
        const nodes = document.querySelectorAll("body *");
        for (let i = 0; i < nodes.length; i++) {
            const el = nodes[i];
            if (llColorSeen.has(el)) continue;
            llColorSeen.add(el);
            if (el.dataset.liuliColor) continue;
            if (el.children.length > 0) continue;
            if (el.closest(".msg-content-container")) continue;
            const text = (el.textContent || "").trim();
            if (!text) continue;
            const color = getComputedStyle(el).color.replace(/\s+/g, " ").trim();
            const mapped = QQ_COLOR_MAP[color];
            if (mapped) {
                el.dataset.liuliColor = "1";
                el.style.setProperty("color", mapped, "important");
            }
            if ((i & 63) === 0 && performance.now() - t0 > 8) return true; // 下轮继续处理尚未检查的节点
        }
    } catch (e) { /* 静默 */ }
}

const DIM_COLORS = new Set([
    "rgb(128, 128, 128)", "rgb(102, 102, 102)", "rgb(153, 153, 153)"
]);
const TEXT_SELECTORS = [
    ".text-ellipsis", ".secondary-info", ".group-user__name", ".group-member-name",
    ".group-member .user-name", ".recent-contact-item .text-ellipsis",
    ".contact-name", ".summary-main"
];

function fixContrast() {
    try {
        for (const sel of TEXT_SELECTORS) {
            document.querySelectorAll(sel).forEach(el => {
                if (el.dataset.liuliFg) return;
                const color = getComputedStyle(el).color.replace(/\s+/g, " ").trim();
                if (!DIM_COLORS.has(color)) return;
                el.dataset.liuliFg = "1";
                el.style.setProperty("color", "var(--ll-on-glass-2)", "important");
            });
        }
    } catch (e) { /* 静默 */ }
}

function applyOverrides() {
    try {
        for (const [sel, bg, blur = "var(--ll-material-blur)"] of GLASS) {
            document.querySelectorAll(sel).forEach(el => {
                if (el.dataset.liuliGlass) return;
                el.dataset.liuliGlass = "1";
                el.style.setProperty("background", bg, "important");
                el.style.setProperty("backdrop-filter", blur, "important");
                el.style.setProperty("-webkit-backdrop-filter", blur, "important");
                el.style.setProperty("border-radius", "var(--ll-radius)", "important");
            });
        }
        for (const sel of CLEAR) {
            document.querySelectorAll(sel).forEach(el => {
                if (el.dataset.liuliClear) return;
                el.dataset.liuliClear = "1";
                el.style.setProperty("background", "transparent", "important");
                el.style.setProperty("backdrop-filter", "none", "important");
                el.style.setProperty("-webkit-backdrop-filter", "none", "important");
            });
        }
    } catch (e) { /* 静默 */ }
}

async function loadText(name) {
    const response = await fetch(ASSET_BASE + name, { cache: "no-store" });
    if (!response.ok) throw new Error(name + " HTTP " + response.status);
    return await response.text();
}

async function llReloadStyles() {
    if (shouldSkipTheme()) return false;
    const chunks = [];
    for (const file of FILES) {
        try { chunks.push(await loadText(file)); }
        catch (error) { if (!OPTIONAL_FILES.has(file)) throw error; }
    }
    ensureStyle().textContent = chunks.join("\n");
    return true;
}
window.__liuliReloadStyles = llReloadStyles;

function ensureStyle() {
    let el = document.getElementById(STYLE_ID);
    if (!el) {
        el = document.createElement("style");
        el.id = STYLE_ID;
        (document.head || document.documentElement).appendChild(el);
    }
    return el;
}

const SETTINGS_KEY = SLUG;
const DEFAULT_SETTINGS = {
    blur: 18, opacity: 0.5, glow: 0.15, shadow: 0.6,
    // 壁纸遮罩（需求 A）：亮色 / 暗色主题各一份浓度，外加各自的遮罩颜色
    //   veilX = "light" → 盖一层白；veilX = "dark" → 盖一层黑
    dimLight: 0.18, dimDark: 0.18,
    veilLight: "light", veilDark: "dark"
};
const DIM_MAX = 0.8;
const DIM_FALLBACK = 0.18;

/* 旧配置迁移（纯函数，不碰 DOM / localStorage，方便单独测）：
 * 早期只有一个 dim，读到就亮色 / 暗色两头都取它；顺手丢掉 dim 本身，
 * 并把 veilLight / veilDark 收窄到合法取值（缺省分别是 light / dark）。 */
function llMigrateSettings(raw) {
    const out = Object.assign({}, raw || {});
    const legacy = out.dim;
    if (legacy !== undefined && legacy !== null && legacy !== "") {
        // 新代码保存时一定会删掉 dim，所以还带着 dim 就说明是旧版写的，以它为准。
        // 不能只在 dimLight 缺失时才迁移：LiteLoader 的 config.get 会先把默认值
        // （dimLight / dimDark = 0.18）合并进旧配置，dimLight 永远「存在」。
        out.dimLight = legacy;
        out.dimDark = legacy;
    }
    delete out.dim;
    if (out.veilLight !== "light" && out.veilLight !== "dark") out.veilLight = "light";
    if (out.veilDark !== "light" && out.veilDark !== "dark") out.veilDark = "dark";
    return out;
}

/* 迁移 + 补默认值：读配置、收到别的窗口发来的配置，都走这里 */
function llNormalizeSettings(raw) {
    return Object.assign({}, DEFAULT_SETTINGS, llMigrateSettings(raw));
}

async function loadSettings() {
    try {
        const cfg = await LiteLoader.api.config.get(SETTINGS_KEY, DEFAULT_SETTINGS);
        return llNormalizeSettings(cfg);
    } catch (e) {
        return Object.assign({}, DEFAULT_SETTINGS);
    }
}

function saveSettings(cfg) {
    try {
        LiteLoader.api.config.set(SETTINGS_KEY, cfg);
    } catch (e) {}
}

/* ---------- 彻底重置：清 localStorage + 配置回默认 ----------
 * 两处用到：1) 启动时发现数据目录被整个删了（主进程 resetPending 返回 wipe=true）；
 *           2) 设置页「恢复全部默认」按钮。
 * 只删 liuli- / liuli_ 开头的键（前缀匹配，不走硬编码列表，新加的键也能清掉），
 * 再显式删一遍已知键兜底；绝不碰 QQ 自己的 localStorage。
 * 返回是否成功（清 localStorage 或写配置任一失败即 false）。 */
const LL_RESET_KNOWN_KEYS = [
    "liuli-layout", "liuli-layout-seen", "liuli-dsh-mode", "liuli-dsh-wallpaper",
    "liuli-dsh-wallpaper-rev", "liuli-dsh-main-viewport", "liuli-settings-tab",
    "liuli-md-render", "liuli-font", FONT_SET_KEY, "liuli-dsh-settings", "liuli-color-roles",
    "liuli-wp-advice-dismissed", "liuli-material", "liuli-input-layout",
    "liuli-scroll-time", "liuli-self-text-align"
];

/* ---------- macOS 文字 + 配色设置文件持久化 ----------
 * 原有 localStorage 用于即时同步；appearance.json 负责重启持久化。
 * 写失败必须可见，不能再静默吞掉；独立于布局和壁纸两个已验证的存档。 */
const LL_COLOR_SOURCE_KEY = "liuli-color-source";
const LL_MATERIAL_KEY = "liuli-material";
const LL_HIDE_IMAGE_NAMES_KEY = "liuli-hide-image-names";
const LL_BUBBLE_SIZE_KEY = "liuli-bubble-size";
const LL_AVATAR_KEY = "liuli-avatar-position";
const LL_NAME_SHADOW_KEY = "liuli-name-shadow";
const LL_SCROLL_TIME_KEY = "liuli-scroll-time";
const LL_SELF_TEXT_ALIGN_KEY = "liuli-self-text-align";
const LL_CHAT_STYLE_KEY = "liuli-chat-style";
const LL_CHAT_STYLES = [["tg", "TG"], ["tim", "TIM"], ["classic", "QQ"]];
const LL_INPUT_LAYOUT_KEY = "liuli-input-layout";
const LL_INPUT_LAYOUTS = [["native", "QQ"], ["tg", "琉璃"], ["telegram", "TG"]];
const LL_HIDE_EMPTY_LOGO_KEY = "liuli-hide-empty-logo";
const LL_GROUP_COLORS = [
    { key: "liuli-group-title-color", role: "title", label: "群头衔", fallback: "--ll-acrylic" },
    { key: "liuli-group-admin-color", role: "admin", label: "管理员", fallback: "--ll-secondary-container" },
    { key: "liuli-group-owner-color", role: "owner", label: "群主", fallback: "--ll-tertiary-container" }
];
const LL_CHAT_FONT_FIELDS = [
    { key: "liuli-chat-body-size", role: "body", label: "消息正文", min: 12, max: 24, initial: 14 },
    { key: "liuli-chat-name-size", role: "name", label: "发送者昵称", min: 10, max: 14, initial: 12 },
    { key: "liuli-chat-tag-size", role: "tag", label: "群头衔与身份标签", min: 9, max: 14, initial: 11 }
];
const LL_SENDER_COLOR_KEY = "liuli-sender-color";
const LL_SELECTION_STRENGTH_KEY = "liuli-selection-strength";
const LL_PIN_GROUP_KEY = "liuli-pin-group";
const LL_PIN_COLOR_KEY = "liuli-pin-color";
const LL_PIN_COLLAPSED_KEY = "liuli-pin-collapsed";
const LL_PIN_KEYS = [LL_PIN_GROUP_KEY, LL_PIN_COLOR_KEY, LL_PIN_COLLAPSED_KEY];
const LL_CHAT_EXTRA_KEYS = [LL_NAME_SHADOW_KEY, LL_SCROLL_TIME_KEY, LL_SELF_TEXT_ALIGN_KEY, LL_SELECTION_STRENGTH_KEY, LL_SENDER_COLOR_KEY, LL_HIDE_EMPTY_LOGO_KEY, ...LL_CHAT_FONT_FIELDS.map(({ key }) => key), ...LL_GROUP_COLORS.flatMap(({ key }) => [key, key + "-text"])];
const LL_APPEARANCE_KEYS = ["liuli-color-roles", "liuli-md-render", "liuli-font", FONT_SET_KEY, "liuli-dsh-mode", LL_MATERIAL_KEY, "liuli-chat-backdrop", LL_AVATAR_KEY, LL_CHAT_STYLE_KEY, LL_BUBBLE_SIZE_KEY, LL_HIDE_IMAGE_NAMES_KEY, LL_COLOR_SOURCE_KEY, LL_INPUT_LAYOUT_KEY, ...LL_CHAT_EXTRA_KEYS, ...LL_PIN_KEYS];
let llAppearanceEditVersion = 0;
let llAppearanceSubscribed = false;
const llAppearancePending = new Set();
function llLocalAppearance(key, value) {
    if (value == null || (key === "liuli-dsh-mode" && value === "auto") ||
        (key === "liuli-font" && value === "")) {
        localStorage.removeItem(key);
    } else {
        localStorage.setItem(key, value);
    }
}
function llPersistAppearance(key, value) {
    llAppearanceEditVersion++;
    try { llLocalAppearance(key, value); }
    catch (e) { console.warn("[liuli] appearance localStorage 写入失败:", key, e); }
    const task = (async () => {
        const api = window.liuli_api;
        if (!api || typeof api.appearanceSave !== "function") {
            toast("设置文件保存接口不可用，请完全重启 QQ");
            return { ok: false };
        }
        try {
            const result = await api.appearanceSave(key, value);
            if (!result || result.ok !== true) {
                console.warn("[liuli] appearance 文件保存失败:", key, result && result.error);
                toast("设置保存失败：" + (result && result.error || "请查看 plugin.log"));
                return { ok: false };
            }
            return { ok: true };
        } catch (e) {
            console.warn("[liuli] appearance IPC 保存失败:", key, e);
            toast("设置保存失败：" + (e && e.message || e));
            return { ok: false };
        }
    })();
    llAppearancePending.add(task);
    task.finally(() => llAppearancePending.delete(task));
    return task;
}
async function llRestoreAppearance(boot) {
    const api = window.liuli_api;
    if (!api || typeof api.appearanceLoad !== "function") return;
    const before = llAppearanceEditVersion;
    let data;
    try { data = await api.appearanceLoad(); }
    catch (e) { console.warn("[liuli] appearance 文件读取失败:", e); return; }
    if (before !== llAppearanceEditVersion) return; // 防止慢读取覆盖刚刚的新编辑
    if (!data || !data.ok) {
        console.warn("[liuli] appearance 文件无效，保留当前设置:", data && data.error);
        return;
    }
    if (!data.exists && boot) {
        // 首次安装：一次性、原子地迁移旧浏览器存储；多个预创建窗口不会互相覆盖。
        const old = {};
        for (const key of LL_APPEARANCE_KEYS) {
            try {
                const value = localStorage.getItem(key);
                if (value != null) old[key] = value;
            } catch (e) {}
        }
        if (Object.keys(old).length && typeof api.appearanceImport === "function") {
            const result = await api.appearanceImport(old);
            if (!result || result.ok !== true)
                console.warn("[liuli] appearance 旧设置迁移失败:", result && result.error);
        }
        return;
    }
    const values = data.exists ? (data.values || {}) : {};
    for (const key of LL_APPEARANCE_KEYS) {
        try { llLocalAppearance(key, Object.prototype.hasOwnProperty.call(values, key) ? values[key] : null); }
        catch (e) { console.warn("[liuli] appearance 本地缓存恢复失败:", key, e); }
    }
    if (!boot) {
        llApplyMaterial();
        llApplyChatBackdrop();
        llApplyChatStyle();
        llApplyInputLayout();
        llApplyBubbleSize();
        llApplyChatExtras();
        llApplyPinGroups();
        // 其它 QQ 窗口在运行时修改配置时，立即重应用视觉效果。
        try { llApplyFont(); llApplyMode(); llRefreshMarkdownControls(); llMarkdownPass(); }
        catch (e) { console.warn("[liuli] appearance 重新应用失败:", e); }
        window.__liuliPaletteApplied = false;
        try { await applyDynamicPalette(); } catch (e) {}
    }
}
function llSubscribeAppearance() {
    const api = window.liuli_api;
    if (llAppearanceSubscribed || !api || typeof api.onAppearanceChanged !== "function") return;
    llAppearanceSubscribed = true;
    api.onAppearanceChanged(() => { void llRestoreAppearance(false); });
}

async function llResetAll() {
    let ok = true;
    // 避免旧窗口里尚未完成的保存请求在重置后把 appearance.json 或 layout.json 写回来
    await Promise.allSettled([...Array.from(llAppearancePending), flushLayoutPending()]);
    llAppearanceEditVersion++;
    /* 1) localStorage：先按前缀扫一遍 */
    try {
        const keys = [];
        for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k && /^liuli[-_]/i.test(k)) keys.push(k);
        }
        for (const k of keys) localStorage.removeItem(k);
    } catch (e) {
        ok = false;
        try { console.warn("[liuli-dsh-theme] reset localStorage failed:", e && e.message); } catch (err) {}
    }
    /* 2) 已知键再显式删一遍兜底
     * 用字面量而不是后面的 LL_* 常量：启动最早期调用时那些 const 还没初始化，引用会撞 TDZ */
    for (const k of LL_RESET_KNOWN_KEYS) {
        try { localStorage.removeItem(k); } catch (e) {}
    }
    /* 清空内存中的壁纸回退与布局缓存，防止 localStorage 清空后继续读回旧值 */
    llWallpaperEditVersion++;
    llWallpaperFallback = null;
    llWallpaperPreferFallback = false;
    llWpLast = null;
    llWpRevSeen = "";
    resetLayoutCache();
    /* 3) 文件存档同步重置；否则布局/壁纸会在下次启动时从 JSON 复活 */
    try {
        const api = window.liuli_api;
        for (const method of ["layoutReset", "wallpaperReset", "appearanceReset"]) {
            if (!api || typeof api[method] !== "function") {
                ok = false;
                console.warn("[liuli] 恢复默认缺少接口: " + method);
                continue;
            }
            const result = await api[method]();
            if (!result || result.ok !== true) {
                ok = false;
                console.warn("[liuli] 恢复默认文件清理失败: " + method, result && result.error);
            }
        }
    } catch (e) { ok = false; console.warn("[liuli] 恢复默认文件清理异常:", e); }
    /* 4) config.json 回到默认值（set 可能是异步的，失败不影响前面已清掉的结果） */
    try {
        await LiteLoader.api.config.set(SETTINGS_KEY, Object.assign({}, DEFAULT_SETTINGS));
    } catch (e) {
        ok = false;
        try { console.warn("[liuli-dsh-theme] reset config failed:", e && e.message); } catch (err) {}
    }
    return ok;
}

/* 设置页窗口和主界面是两个独立 webContents，
 * 面板滑条改的只是设置页那一个窗口的 body 变量，主界面看不到。
 * 所以每次应用都把配置写进 localStorage，
 * 其它窗口靠 storage 事件收到后自行应用（同源，实时）。 */
const LL_STORAGE_KEY = "liuli-dsh-settings";
let llSuppressBroadcast = false;
/* 最近一次应用的配置（已归一化）。切换明暗时 llApplyModeSettings() 靠它取当前模式的遮罩 / 阴影。 */
let llModeCfg = Object.assign({}, DEFAULT_SETTINGS);

/* 某个模式该用哪一份遮罩浓度 / 遮罩颜色 */
function llDimFor(cfg, dark) {
    const v = dark ? cfg.dimDark : cfg.dimLight;
    const n = Number(v);
    return isFinite(n) && v !== null && v !== undefined ? n : DIM_FALLBACK;
}
function llVeilFor(cfg, dark) {
    return (dark ? cfg.veilDark : cfg.veilLight) === "light" ? "light" : "dark";
}
const LL_VEIL_RGB = {
    light: "var(--ll-veil-white-rgb, 255, 255, 255)",
    dark: "var(--ll-veil-black-rgb, 0, 0, 0)"
};

/* 按当前明暗应用「随模式变化」的那几项（需求 A.2 / B.4）：
 *   --ll-wallpaper-dim  → 当前模式的遮罩浓度
 *   --ll-veil-rgb       → 当前模式的遮罩颜色（亮 = 盖白 / 暗 = 盖黑）
 *   --ll-shadow(-float) → 阴影浓度；亮色乘 0.6，暗色乘 1（暗色结果与改前完全一致）
 * applySettings() 和 applyDynamicPalette() 都会调它，所以切换明暗时会自动重新应用。 */
function llApplyModeSettings() {
    const b = document.body;
    const cfg = llModeCfg || DEFAULT_SETTINGS;
    const dark = llIsDark();
    const shadow = Number(cfg.shadow);
    const s = isFinite(shadow) ? shadow : DEFAULT_SETTINGS.shadow;
    const k = dark ? 1 : 0.6;
    b.style.setProperty("--ll-wallpaper-dim", String(llDimFor(cfg, dark)));
    b.style.setProperty("--ll-veil-rgb", LL_VEIL_RGB[llVeilFor(cfg, dark)]);
    b.style.setProperty("--ll-shadow-strength", String(s));
    b.style.setProperty("--ll-shadow", "0 2px 10px rgba(var(--ll-shadow-rgb), " + (s * 0.4 * k).toFixed(2) + ")");
    b.style.setProperty("--ll-shadow-float", "0 8px 28px rgba(var(--ll-shadow-rgb), " + (s * 0.47 * k).toFixed(2) + ")");
}

function applySettings(cfg, broadcast) {
    const b = document.body;
    llModeCfg = llNormalizeSettings(cfg);
    b.style.setProperty("--ll-material-blur", "blur(" + llModeCfg.blur + "px) saturate(1.2)");
    b.style.setProperty("--ll-material-opacity", String(llModeCfg.opacity));
    b.style.setProperty("--ll-glow-strength", String(llModeCfg.glow));
    b.style.setProperty("--ll-gloss-strength", String(llModeCfg.glow));
    llApplyModeSettings();

    if (broadcast !== false && !llSuppressBroadcast) {
        try { localStorage.setItem(LL_STORAGE_KEY, JSON.stringify(llModeCfg)); } catch (e) {}
    }
}

// 其它窗口的改动（含主界面自己收到设置页的改动）
try {
    window.addEventListener("storage", function (e) {
        if (e.key !== LL_STORAGE_KEY || !e.newValue) return;
        try {
            // 别的窗口可能还是旧版（只写 dim），进来先统一迁移一遍
            const incoming = llNormalizeSettings(JSON.parse(e.newValue));
            llSuppressBroadcast = true;
            window.__liuliSettingsCache = Object.assign({}, incoming);
            if (embeddedSettings) Object.assign(embeddedSettings, incoming);
            applySettings(incoming, false);
            // 「遮罩颜色」分段按钮先刷新，避免后续滑条 input 事件把旧遮罩色写回
            llRefreshVeilSegs(incoming);
            // 面板已构建但未挂载时也要同步 embeddedPanel 内的滑条，避免旧控件值回写
            const root = embeddedPanel || document;
            const sliders = root.querySelectorAll(".liuli-slider[data-liuli-material-field]");
            if (sliders.length === FIELDS.length) {
                FIELDS.forEach(function (f, i) {
                    const el = sliders[i];
                    if (el && Number(el.value) !== Number(incoming[f.key])) {
                        el.value = incoming[f.key];
                        el.dispatchEvent(new Event("input"));
                    }
                });
            }
        } catch (err) {
            console.warn("[liuli] 材质面板同步失败", err);
        } finally {
            llSuppressBroadcast = false;
        }
    });
} catch (e) { /* 静默 */ }

/* 「遮罩颜色」分段按钮的刷新登记表：亮色 / 暗色各一个。
 * 别的窗口改了配置要跟着刷新；面板重建时清空，免得旧节点越积越多。 */
let llVeilSegRefreshers = [];
function llRefreshVeilSegs(cfg) {
    const c = cfg || llModeCfg;
    for (const fn of llVeilSegRefreshers) {
        try { fn(c); } catch (e) {}
    }
}

const GLOW_FIELD = { key: "glow", label: "泛光强度", min: 0, max: 1, step: 0.01, unit: "", hint: "品牌色在边缘的发光量", pct: v => v * 100 };
const FIELDS = [
    { key: "blur", label: "材质模糊", min: 0, max: 40, step: 1, unit: "px", hint: "玻璃层的 backdrop-filter 半径" },
    { key: "opacity", label: "不透明度", min: 0.1, max: 0.9, step: 0.01, unit: "", hint: "玻璃底有多实。过低会影响可读性", pct: v => ((v - 0.1) / 0.8) * 100 },
    GLOW_FIELD,
    { key: "shadow", label: "阴影强度", min: 0, max: 1, step: 0.01, unit: "", hint: "玻璃卡片的投影浓度", pct: v => v * 100 },
    // 壁纸遮罩拆成亮色 / 暗色两条（需求 A.1），各自下面挂一个「遮罩颜色」分段按钮
    { key: "dimLight", veilKey: "veilLight", label: "亮色主题遮罩", min: 0, max: DIM_MAX, step: 0.01, unit: "", hint: "亮色主题下盖在壁纸上的遮罩。过低会影响可读性", pct: v => (v / DIM_MAX) * 100 },
    { key: "dimDark", veilKey: "veilDark", label: "暗色主题遮罩", min: 0, max: DIM_MAX, step: 0.01, unit: "", hint: "暗色主题下盖在壁纸上的遮罩。过低会影响可读性", pct: v => (v / DIM_MAX) * 100 }
];

function toast(text) {
    let el = document.getElementById("liuli-toast");
    if (!el) {
        el = document.createElement("div");
        el.id = "liuli-toast";
        document.body.appendChild(el);
    }
    el.textContent = text;
    el.classList.add("show");
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove("show"), 1600);
}

/* ---------- 窗口控制按钮 ----------
 * QQ 给 .window-control-area 写了内联 !important：
 *   opacity: 0 !important; pointer-events: none !important; transform: translateY(-4px) !important
 * CSS 的 !important 打不过内联的 !important，只能由 JS 直接改内联属性。
 * 每次 QQ 重新写回 0 都要再纠正一次，所以挂在 1.5s 的定时器上。
 */
/* 窗口按钮现在由 layout.css 做「常态隐藏、指向唤出」，
 * 这里不能再内联 opacity:1 !important（内联 !important 会压过样式表，胶囊永远不隐藏）。
 * 只负责清掉旧版本留下的内联值。 */
function keepWindowControlsVisible() {
    try {
        const wc = document.querySelector(".window-control-area");
        if (!wc) return;
        ["opacity", "pointer-events", "transform"].forEach(function (k) {
            if (wc.style.getPropertyPriority(k) === "important") wc.style.removeProperty(k);
        });
    } catch (e) { /* 静默 */ }
}

/* ---------- 左侧设置导航：运行时求共同祖先，整条一块卡片 ----------
 * QQ 把设置导航拆成了多个容器（原生项一组、LiteLoaderQQNT 一组），
 * 用 class 选择器命中就会得到"上下两块卡片"。
 * 这里不猜类名：先找出所有导航行，再求它们的最低共同祖先，
 * 只给那一层加材质，并把中间层的材质清掉。
 */
const NAV_LABELS = ["通用", "消息通知", "存储管理", "快捷键", "权限设置", "登录设置",
    "账号绑定与授权", "超级调色盘", "关于QQ", "琉璃", "LiteLoaderQQNT"];

function applyNavCard() {
    if (!location.hash || location.hash.indexOf("#/setting") !== 0) return;
    try {
        // 1) 收集导航行
        const rows = [];
        const nodes = document.querySelectorAll("*");
        for (let i = 0; i < nodes.length; i++) {
            const el = nodes[i];
            if (el.children.length > 1) continue;
            const t = (el.textContent || "").trim();
            if (NAV_LABELS.indexOf(t) < 0) continue;
            const r = el.getBoundingClientRect();
            if (r.width < 20 || r.height < 8 || r.x > 340) continue;
            let row = el;
            for (let d = 0; d < 5 && row; d++) {
                const rr = row.getBoundingClientRect();
                if (rr.width > 100 && rr.height >= 24 && rr.height <= 64) break;
                row = row.parentElement;
            }
            if (row && rows.indexOf(row) < 0) rows.push(row);
        }
        if (rows.length < 2) return;

        // 2) 求最低共同祖先
        const anc = [];
        let x = rows[0];
        while (x && x !== document.body && x !== document.documentElement) { anc.push(x); x = x.parentElement; }
        let common = null;
        for (const a of anc) {
            let all = true;
            for (const r of rows) { if (!a.contains(r)) { all = false; break; } }
            if (all) { common = a; break; }
        }
        if (!common) return;

        // 3) 只给共同祖先加材质（打标避免每轮重写）
        if (!common.dataset.liuliNavCard) {
            common.dataset.liuliNavCard = "1";
            common.style.setProperty("background", "rgba(var(--ll-acrylic), var(--ll-material-opacity))", "important");
            common.style.setProperty("backdrop-filter", "var(--ll-material-blur)", "important");
            common.style.setProperty("-webkit-backdrop-filter", "var(--ll-material-blur)", "important");
            common.style.setProperty("border-radius", "var(--ll-radius)", "important");
            common.style.setProperty("box-shadow", "var(--ll-shadow)", "important");
            common.style.setProperty("padding", "10px", "important");
            common.style.setProperty("margin", "44px 0 28px 24px", "important");
            common.style.setProperty("box-sizing", "border-box", "important");
            common.style.setProperty("overflow", "hidden auto", "important");
        }

        // 4) 清掉共同祖先与导航行之间的中间层材质（不然就是叠玻璃）
        for (const r of rows) {
            let n = r.parentElement;
            while (n && n !== common) {
                n.style.setProperty("background", "transparent", "important");
                n.style.setProperty("backdrop-filter", "none", "important");
                n.style.setProperty("-webkit-backdrop-filter", "none", "important");
                n.style.setProperty("box-shadow", "none", "important");
                n = n.parentElement;
            }
        }
    } catch (e) { /* 静默 */ }
}


/* ---------- 设置页：整层模糊（保守版） ----------
 * 教训：上一版把内部所有大块容器的 background 都清成 transparent，
 * 结果壁纸直接透上来，文字完全不可读（root 的 backdrop-filter 也没兜住）。
 *
 * 现在只做一件事：给设置页整层加一层半透明 + 模糊。
 * 内部容器一律不动 —— 保留 QQ 自己的深色卡片，保证文字可读。
 */
const SETTINGS_NAV_LABELS = ["通用", "消息通知", "存储管理", "快捷键", "权限设置",
    "登录设置", "账号绑定与授权", "超级调色盘", "关于QQ", "琉璃", "LiteLoaderQQNT"];

function settingsPageBlur() {
    if (!location.hash || location.hash.indexOf("#/setting") !== 0) return;
    try {
        let anchor = null;
        const nodes = document.querySelectorAll("*");
        for (let i = 0; i < nodes.length; i++) {
            const el = nodes[i];
            if (el.children.length > 1) continue;
            const t = (el.textContent || "").trim();
            if (SETTINGS_NAV_LABELS.indexOf(t) < 0) continue;
            const r = el.getBoundingClientRect();
            if (r.width < 20 || r.x > 340) continue;
            anchor = el;
            break;
        }
        if (!anchor) return;

        let root = anchor;
        while (root.parentElement && root.parentElement !== document.body) {
            root = root.parentElement;
        }
        if (!root || root === document.body) return;

        if (!root.dataset.liuliSettingsBlur) {
            const r = root.getBoundingClientRect();
            // 只有在根容器确实覆盖了窗口主体时才动手，避免命中一个局部容器
            if (r.width < innerWidth * 0.6 || r.height < innerHeight * 0.6) return;
            root.dataset.liuliSettingsBlur = "1";
            root.style.setProperty("background", "rgba(var(--ll-acrylic), 0.5)", "important");
            root.style.setProperty("backdrop-filter", "blur(24px) saturate(1.6)", "important");
            root.style.setProperty("-webkit-backdrop-filter", "blur(24px) saturate(1.6)", "important");
        }
    } catch (e) { /* 静默 */ }
}


/* ---------- 输入区：TG 式单行 ----------
 * ⚠️ 关键教训：按钮千万不能挂进 .chat-input-area。
 * 那是 Vue 管理的子树，每次重渲染都会把外部节点清掉，
 * 于是按钮"时隐时现、点不到"。
 *
 * 现在做一层独立覆盖：#liuli-input-overlay 挂在 body 下，
 * position:fixed，每次 tick 只同步坐标，按钮本身建一次就不再动。
 */
const ICON_EMOJI = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
    'stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"></circle>' +
    '<path d="M8 14s1.5 2 4 2 4-2 4-2"></path>' +
    '<line x1="9" y1="9" x2="9.01" y2="9"></line><line x1="15" y1="9" x2="15.01" y2="9"></line></svg>';
const ICON_PLUS = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" ' +
    'stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"></line>' +
    '<line x1="5" y1="12" x2="19" y2="12"></line></svg>';
const ICON_CLIP = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" ' +
    'stroke-linecap="round" stroke-linejoin="round"><path d="M20 11.4 11.7 20a5.6 5.6 0 0 1-8-8l9-9a4 4 0 0 1 5.7 5.7l-9 9a2.3 2.3 0 0 1-3.3-3.3L14 6.6"></path></svg>';
const ICON_STICKER = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" ' +
    'stroke-linecap="round" stroke-linejoin="round"><g transform="rotate(-16 12 12)">' +
    '<rect x="2.8" y="2.8" width="18.4" height="18.4" rx="5"></rect>' +
    '<path d="M8.5 9v1m7-1v1" stroke-width="2.6"></path>' +
    '<path d="M7.2 13.7q4.6 4.1 9.7-.1m-5 2.1c1.7 4.7 6 3 5.2-1.5"></path></g></svg>';
const ICON_SEND = '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' +
    '<path transform="rotate(-24 12 12)" d="M3.4 20.4 20.85 12.92a1 1 0 0 0 0-1.84L3.4 3.6a.993.993 0 0 0-1.39.91L2 9.12c0 .5.37.93.87.99L17 12 2.87 13.88c-.5.07-.87.5-.87 1l.01 4.61c0 .71.73 1.2 1.39.91z"></path></svg>';

function buildInputOverlay() {
    var overlay = document.getElementById("liuli-input-overlay");
    if (overlay) return overlay;

    overlay = document.createElement("div");
    overlay.id = "liuli-input-overlay";
    overlay.style.cssText = [
        "position:fixed", "z-index:130", "display:none", "align-items:center",
        "gap:4px", "pointer-events:none"
    ].join(";");

    // 输入框里的按钮（数量和顺序在设置页「输入框按钮」里调，见 layout-custom.js）
    var pins = document.createElement("div");
    pins.id = "liuli-bar-pins";
    pins.style.cssText = "display:flex;align-items:center;gap:4px";
    var emoji = pins;

    // 更多
    var more = document.createElement("button");
    more.id = "liuli-func-toggle";
    more.type = "button";
    more.title = "更多";
    more.setAttribute("aria-label", "更多");
    more.innerHTML = ICON_PLUS;
    more.addEventListener("click", function (e) {
        e.stopPropagation();
        e.preventDefault();
        // 若表情或机器人指令面板正开着，主动点击「更多」时先互斥关闭它们再展开小窗
        if (llHasInputPopupOpen()) llCloseOtherInputPopups();
        // 悬停已经展开，点击只负责保持展开，不再 toggle
        setExpanded(true);
    });

    // TG 输入内容时动态切换的纸飞机发送按钮（兼容 macOS 默认无 .operation 节点）
    var sendBtn = document.createElement("button");
    sendBtn.id = "liuli-tg-send-btn";
    sendBtn.className = "liuli-tg-send-btn";
    sendBtn.type = "button";
    sendBtn.title = "发送";
    sendBtn.setAttribute("aria-label", "发送");
    sendBtn.innerHTML = ICON_SEND;
    sendBtn.addEventListener("mousedown", function (e) {
        e.preventDefault();
        e.stopPropagation();
    });
    sendBtn.addEventListener("click", function (e) {
        e.preventDefault();
        e.stopPropagation();
        llCollapseExpandedFuncBars();
        llTriggerSend(getActiveInputArea());
        requestAnimationFrame(mountInputBar);
        setTimeout(mountInputBar, 80);
    });

    // 「更多」在左、「表情」在右（用户要求对调）
    overlay.appendChild(more);
    overlay.appendChild(pins);
    overlay.appendChild(sendBtn);
    document.body.appendChild(overlay);

    // 指向展开：悬停 + 打开工具栏，离开按钮和工具栏 250ms 后收起
    function setExpanded(open) {
        clearTimeout(llFuncHoverTimer);
        if (!open) {
            llCollapseExpandedFuncBars();
            return;
        }
        var area = getActiveInputArea();
        var bar = area?.querySelector(".chat-func-bar");
        if (!bar) return;
        llCollapseExpandedFuncBars(area);
        llClearExpressionPanelShift();
        // 按钮状态先同步：工具栏节点可能被 Vue 重建，下面提前 return 时按钮也不能停在 ×
        more.dataset.open = "1";
        more.title = "收起";
        llLabelFuncBar(bar);
        applyBar();
        if (bar.classList.contains("liuli-expanded")) return;
        bar.classList.add("liuli-expanded");
        if (area) area.style.setProperty("z-index", "40", "important");
    }
    function isHoverZone(t) {
        if (!t || !t.closest) return false;
        return !!(t.closest("#liuli-func-toggle") ||
            t.closest(".chat-func-bar.liuli-expanded") ||
            t.closest(".expression-panel-inner.recent-used"));
    }
    document.addEventListener("mouseover", function (e) {
        if (isHoverZone(e.target)) {
            clearTimeout(llFuncHoverTimer);
            // 表情或机器人指令面板开着时，鼠标划过「更多」不误触悬停展开
            if (e.target.closest("#liuli-func-toggle") && !llHasInputPopupOpen()) setExpanded(true);
            // 状态 1：「更多」宫格内悬停表情时，将 5×3 快捷面板定位到「更多」右侧（窄窗自动上移）
            var menuExpr = e.target.closest(".chat-func-bar.liuli-expanded #id-func-bar-expression, .chat-func-bar.liuli-expanded .bar-icon");
            if (menuExpr && (menuExpr.id === "id-func-bar-expression" || menuExpr.querySelector(":scope > .icon-item[aria-label='表情']"))) {
                var exprArea = menuExpr.closest(".chat-input-area");
                var exprBar = menuExpr.closest(".chat-func-bar.liuli-expanded");
                if (exprArea && exprBar) llTrackRecentEmoji(exprArea, exprBar, "menu");
            }
        }
    }, true);
    document.addEventListener("mouseout", function (e) {
        if (!isHoverZone(e.target)) return;
        if (isHoverZone(e.relatedTarget)) return;
        clearTimeout(llFuncHoverTimer);
        llFuncHoverTimer = setTimeout(function () { setExpanded(false); }, 250);
    }, true);

    // 点工具栏里的功能按钮（非下拉箭头与子菜单）后自动收起宫格，并同步语音录制等输入态
    document.addEventListener("click", function (e) {
        var t = e.target;
        if (!t || !t.closest) return;
        if (t.closest(".expression-panel-inner.recent-used .stickers-item")) {
            llClearRecentEmojiPos();
            setTimeout(function () { setExpanded(false); }, 0);
            requestAnimationFrame(function () { mountInputBar(); llSyncTgSend(); });
            setTimeout(function () { mountInputBar(); llSyncTgSend(); }, 60);
            return;
        }
        var barItem = t.closest(".chat-func-bar.liuli-expanded .icon-item");
        if (barItem && !t.closest(".arrow, .bar-more-menu")) {
            var isExpr = barItem.getAttribute("aria-label") === "表情" || !!barItem.closest("#id-func-bar-expression");
            var area = isExpr ? barItem.closest(".chat-input-area") : null;
            var hadRecent = isExpr && !!(area && area.querySelector(".expression-panel-inner.recent-used"));
            if (isExpr) {
                llClearRecentEmojiPos(area);
                llClearExpressionPanelShift();
            }
            setTimeout(function () { setExpanded(false); }, 0);
            if (isExpr && area) {
                setTimeout(function () { llEnsureFullExpressionPanel(area, hadRecent); }, 40);
            }
            requestAnimationFrame(mountInputBar);
            setTimeout(mountInputBar, 60);
            return;
        }
        if (t.closest(".audio-msg-input .link-btn")) {
            requestAnimationFrame(mountInputBar);
            setTimeout(mountInputBar, 60);
        }
    }, true);

    document.addEventListener("keydown", function (e) {
        if (e.key === "Escape" && document.querySelector(".chat-input-area[data-liuli-audio-input]")) {
            requestAnimationFrame(mountInputBar);
            setTimeout(mountInputBar, 60);
        }
    }, true);

    // 点别处或点表情／固定按钮时立即收起工具栏，避免小窗滞留被表情面板压住
    document.addEventListener("mousedown", function (e) {
        var bar = document.querySelector(".chat-func-bar.liuli-expanded");
        if (!bar) return;
        if (bar.contains(e.target) || more.contains(e.target) || e.target.closest?.(".expression-panel-inner.recent-used")) return;
        llCollapseExpandedFuncBars();
    }, true);

    // 委托同步 TG 动态发送按钮状态，避免新增全局观察器或轮询
    ["input", "compositionend", "paste", "cut", "drop"].forEach(function (type) {
        document.addEventListener(type, function (e) {
            if (document.body.dataset.liuliInputLayout !== "telegram") return;
            if (!e.target || !e.target.closest || !e.target.closest(".chat-input-area")) return;
            llSyncTgSend();
            requestAnimationFrame(function () { llSyncTgSend(); });
        }, true);
    });
    document.addEventListener("keydown", function (e) {
        if (document.body.dataset.liuliInputLayout !== "telegram") return;
        if (!e.target || !e.target.closest || !e.target.closest(".chat-input-area")) return;
        if (e.key === "Enter" || e.key === "Backspace" || e.key === "Delete") {
            requestAnimationFrame(function () { llSyncTgSend(); });
            if (e.key === "Enter") setTimeout(function () { llSyncTgSend(); }, 60);
        }
    }, true);
    document.addEventListener("click", function (e) {
        if (document.body.dataset.liuliInputLayout !== "telegram") return;
        if (!e.target || !e.target.closest || !e.target.closest(".expression-panel")) return;
        requestAnimationFrame(function () { llSyncTgSend(); });
        setTimeout(function () { llSyncTgSend(); }, 60);
    }, true);

    return overlay;
}

let llFuncHoverTimer = 0;
function llIsExpressionPanelOpen() {
    return [...document.querySelectorAll(".expression-panel")].some(p => {
        const inner = p.querySelector(".expression-panel-inner, .sticker-panel") || p;
        return inner.getBoundingClientRect().height > 10;
    });
}
function llHasInputPopupOpen() {
    if (llIsExpressionPanelOpen()) return true;
    return [...document.querySelectorAll(".bot-panel-wrapper")].some(p => p.getBoundingClientRect().height > 10);
}
function llCloseOtherInputPopups() {
    if (llIsExpressionPanelOpen()) {
        const n = nativeBarItem("表情");
        if (n) n.click();
    }
    if ([...document.querySelectorAll(".bot-panel-wrapper")].some(p => p.getBoundingClientRect().height > 10)) {
        document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    }
}
let llRecentTrackRaf = 0;
let llPinEmojiEnterTimer = 0;
let llPinEmojiLeaveTimer = 0;
let llRecentLastSize = { w: 256, h: 160 };
function llGetExpressionVue(area) {
    const inner = area?.querySelector(".expression-panel-inner");
    return (inner && (inner.__vueParentComponent || inner.__VUE__?.[0])) || null;
}
function llClearRecentEmojiPos(area, modeFilter) {
    if (llRecentTrackRaf && !modeFilter) {
        cancelAnimationFrame(llRecentTrackRaf);
        llRecentTrackRaf = 0;
    }
    const scope = area || document;
    const selector = modeFilter
        ? '.expression-panel-inner[data-liuli-recent-pos="' + modeFilter + '"]'
        : ".expression-panel-inner[data-liuli-recent-pos]";
    for (const inner of scope.querySelectorAll(selector)) {
        // 收起「更多」时若快捷面板仍在展示，保留定位避免回跳闪烁
        if (modeFilter && inner.classList.contains("recent-used") && inner.getBoundingClientRect().height > 10) {
            continue;
        }
        delete inner.dataset.liuliRecentPos;
        inner.style.removeProperty("--ll-recent-left");
        inner.style.removeProperty("--ll-recent-bottom");
    }
}
function llPositionRecentEmoji(area, anchorEl, mode, allowPreposition = false) {
    const inner = allowPreposition
        ? area?.querySelector(".expression-panel-inner")
        : area?.querySelector(".expression-panel-inner.recent-used");
    if (!inner || !anchorEl || !anchorEl.isConnected) return false;
    const pr = inner.getBoundingClientRect();
    const isVisibleRecent = inner.classList.contains("recent-used") && pr.height > 10;
    if (!allowPreposition && !isVisibleRecent) return false;
    if (isVisibleRecent && pr.width > 10) {
        llRecentLastSize = { w: Math.round(pr.width), h: Math.round(pr.height) };
    }
    const ar = anchorEl.getBoundingClientRect();
    const pw = isVisibleRecent && pr.width > 10 ? Math.round(pr.width) : llRecentLastSize.w;
    const ph = isVisibleRecent ? Math.round(pr.height) : llRecentLastSize.h;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pad = 8;
    let left, bottom;
    if (mode === "menu") {
        // 默认锚定在「更多」右侧 8px 且底边齐平；窄窗右侧放不下时自动上移到「更多」上方 8px
        left = Math.round(ar.right + 8);
        bottom = Math.round(vh - ar.bottom);
        if (left + pw > vw - pad) {
            left = Math.round(ar.left);
            bottom = Math.round(vh - ar.top + 8);
        }
    } else {
        // 固定按钮态：位于按钮正上方 8px，右侧按钮（如 TG 贴纸）右对齐避免溢出
        bottom = Math.round(vh - ar.top + 8);
        left = (ar.left + ar.width / 2 > vw / 2)
            ? Math.round(ar.right - pw)
            : Math.round(ar.left);
    }
    left = Math.max(pad, Math.min(left, Math.max(pad, vw - pw - pad)));
    bottom = Math.max(pad, Math.min(bottom, Math.max(pad, vh - ph - pad)));
    inner.dataset.liuliRecentPos = mode;
    inner.style.setProperty("--ll-recent-left", left + "px");
    inner.style.setProperty("--ll-recent-bottom", bottom + "px");
    return isVisibleRecent;
}
function llTrackRecentEmoji(area, anchorEl, mode) {
    if (llRecentTrackRaf) {
        cancelAnimationFrame(llRecentTrackRaf);
        llRecentTrackRaf = 0;
    }
    llClearExpressionPanelShift();
    // 悬停瞬间先预写入坐标，确保 QQ 挂上 .recent-used 的第 0 帧就在目标位置无闪烁
    llPositionRecentEmoji(area, anchorEl, mode, true);
    let frames = 0;
    let settled = 0;
    const tick = () => {
        llRecentTrackRaf = 0;
        if (!area || !area.isConnected || !anchorEl || !anchorEl.isConnected) return;
        if (llPositionRecentEmoji(area, anchorEl, mode, false)) {
            if (++settled >= 4) return;
        }
        if (++frames < 60) llRecentTrackRaf = requestAnimationFrame(tick);
    };
    llRecentTrackRaf = requestAnimationFrame(tick);
}
function llEnsureFullExpressionPanel(area, hadRecent, onOpened) {
    if (!area || !area.isConnected) return;
    llClearRecentEmojiPos(area);
    const inner = area.querySelector(".expression-panel-inner");
    if (!inner) return;
    const open = inner.getBoundingClientRect().height > 10;
    const isRecent = inner.classList.contains("recent-used");
    if (open && !isRecent) {
        if (onOpened) onOpened();
        return;
    }
    if (hadRecent || isRecent) {
        if (open && isRecent) {
            const comp = inner.__vueParentComponent || inner.__VUE__?.[0];
            if (comp && comp.ctx && typeof comp.ctx.hide === "function") comp.ctx.hide();
        }
        requestAnimationFrame(function () {
            const cur = area.querySelector(".expression-panel-inner");
            if (cur && cur.getBoundingClientRect().height > 10 && !cur.classList.contains("recent-used")) {
                if (onOpened) onOpened();
                return;
            }
            const btn = area.querySelector(".chat-func-bar .bar-icon > .icon-item[aria-label='表情']");
            if (btn) btn.click();
            if (onOpened) onOpened();
        });
    }
}
function llFindInputVue(area) {
    const list = area && area.__VUE__;
    if (!Array.isArray(list)) return null;
    return list.find(c => c && c.ctx && typeof c.ctx.onClickSend === "function") || null;
}

function llCanSend(area) {
    if (!area) return false;
    const comp = llFindInputVue(area);
    if (comp && typeof comp.ctx.opDisableStatus === "boolean") {
        return !comp.ctx.opDisableStatus;
    }
    if (area.querySelector(":scope > .operation .send.send--disabled")) return false;
    const ed = area.querySelector(".ProseMirror, .ExEditor-qq-msg-editor, [contenteditable='true']");
    if (!ed || ed.classList.contains("is-empty")) return false;
    if ((ed.textContent || "").replace(/[\u200B\uFEFF]/g, "").trim().length > 0) return true;
    return !!ed.querySelector("img:not(.ProseMirror-separator), video, canvas, [data-type], .msg-element");
}

function llTriggerSend(area) {
    const btn = area && area.querySelector(":scope > .operation .send:not(.send--disabled) .send-msg");
    if (btn) {
        btn.click();
        return;
    }
    const comp = llFindInputVue(area);
    if (comp) {
        comp.ctx.onClickSend();
        return;
    }
    const ed = area && area.querySelector(".ProseMirror, .ExEditor-qq-msg-editor, [contenteditable='true']");
    if (ed) {
        ed.focus();
        ed.dispatchEvent(new KeyboardEvent("keydown", {
            key: "Enter", code: "Enter", keyCode: 13, which: 13, bubbles: true, cancelable: true
        }));
    }
}

function llSyncTgSend(area, overlay) {
    overlay = overlay || document.getElementById("liuli-input-overlay");
    if (document.body.dataset.liuliInputLayout !== "telegram" || !overlay || overlay.style.display === "none") {
        if (overlay) {
            overlay.removeAttribute("data-liuli-tg-send");
            delete overlay.dataset.liuliTgSendPos;
        }
        document.body.style.removeProperty("--ll-tg-send-pad");
        return;
    }
    area = area || getActiveInputArea();
    if (!area) {
        overlay.removeAttribute("data-liuli-tg-send");
        delete overlay.dataset.liuliTgSendPos;
        document.body.style.removeProperty("--ll-tg-send-pad");
        return;
    }
    const canSend = llCanSend(area);
    const hasRight = !!overlay.querySelector("#liuli-bar-pins .liuli-bar-btn--right");
    const pos = hasRight ? "outer" : "inside";
    overlay.toggleAttribute("data-liuli-tg-send", canSend);
    if (canSend) {
        overlay.dataset.liuliTgSendPos = pos;
        document.body.style.setProperty("--ll-tg-send-pad", pos === "inside" ? "34px" : "0px");
    } else {
        delete overlay.dataset.liuliTgSendPos;
        document.body.style.removeProperty("--ll-tg-send-pad");
    }
}

function llCollapseExpandedFuncBars(exceptArea) {
    clearTimeout(llFuncHoverTimer);
    llFuncHoverTimer = 0;
    if (!exceptArea) llClearRecentEmojiPos(null, "menu");
    for (const bar of document.querySelectorAll(".chat-func-bar.liuli-expanded")) {
        const owner = bar.closest(".chat-input-area");
        if (exceptArea && owner === exceptArea) continue;
        bar.classList.remove("liuli-expanded");
        owner?.style.removeProperty("z-index");
    }
    if (!exceptArea) {
        const more = document.getElementById("liuli-func-toggle");
        if (more) {
            more.dataset.open = "0";
            more.title = "更多";
        }
    }
}

/* 工具栏改成竖排菜单后每行要显示文字：取 aria-label，去掉快捷键后缀
 * （"截图 Ctrl + Alt + A" → "截图"）。CSS 用 attr(data-liuli-label) 画出来。 */
function llLabelFuncBar(bar) {
    try {
        bar = bar || getActiveInputArea()?.querySelector(".chat-func-bar");
        if (!bar) return;
        bar.querySelectorAll(".icon-item[aria-label]").forEach(function (it) {
            var t = (it.getAttribute("aria-label") || "").replace(/\s*(Ctrl|Alt|Shift|⌘)[\s\S]*$/, "").trim();
            if (it.dataset.liuliLabel !== t) it.dataset.liuliLabel = t;
        });
    } catch (e) { /* 静默 */ }
}

let llInputBarTarget = null;
let llInputBarObserved = new Set();
const llInputBarResize = new ResizeObserver(mountInputBar);

/* 随输入区缩放同步位置，只在可见按钮变化时重建。 */
function mountInputBar() {
    const native = document.body.dataset.liuliInputLayout === "native";
    const areas = [...document.querySelectorAll(".chat-input-area")];
    // 退出多选或语音录制后先解除旧标记，编辑区才能重新参与布局
    for (const candidate of areas) {
        if (candidate.hasAttribute("data-liuli-multiselect") &&
            !isInputRendered(candidate.querySelector(":scope > ul.forward-ops"))) {
            candidate.removeAttribute("data-liuli-multiselect");
        }
        if (candidate.hasAttribute("data-liuli-audio-input") &&
            !isInputRendered(candidate.querySelector(":scope > .audio-msg-input"))) {
            candidate.removeAttribute("data-liuli-audio-input");
        }
    }
    const area = native ? null : getActiveInputArea();
    const box = area?.querySelector(".msg-input") || area;
    const multiselect = !!area && isInputRendered(area.querySelector(":scope > ul.forward-ops"));
    const audioInput = !!area && !multiselect && isInputRendered(area.querySelector(":scope > .audio-msg-input"));
    for (const candidate of areas) {
        candidate.toggleAttribute("data-liuli-multiselect", candidate === area && multiselect);
        candidate.toggleAttribute("data-liuli-audio-input", candidate === area && audioInput);
    }
    // 同时观察可切换输入区、编辑区与语音面板，状态切换自动触发现有定位生命周期
    const observed = new Set(native ? [] : areas.flatMap(candidate =>
        [candidate, candidate.querySelector(".msg-input"), candidate.querySelector(":scope > .audio-msg-input")].filter(Boolean)));
    for (const previous of llInputBarObserved) {
        if (!observed.has(previous)) llInputBarResize.unobserve(previous);
    }
    for (const current of observed) {
        if (!llInputBarObserved.has(current)) llInputBarResize.observe(current, { box: "border-box" });
    }
    llInputBarObserved = observed;
    llInputBarTarget = box;
    if (native) {
        llCollapseExpandedFuncBars();
        const existing = document.getElementById("liuli-input-overlay");
        if (existing) {
            existing.removeAttribute("data-liuli-multiselect");
            existing.removeAttribute("data-liuli-audio-input");
            existing.removeAttribute("data-liuli-tg-group");
            existing.removeAttribute("data-liuli-tg-send");
            delete existing.dataset.liuliTgSendPos;
            document.body.style.removeProperty("--ll-tg-dock-w");
            document.body.style.removeProperty("--ll-tg-send-pad");
            existing.style.display = "none";
        }
        return;
    }
    try {
        var overlay = buildInputOverlay();
        overlay.toggleAttribute("data-liuli-multiselect", multiselect);
        overlay.toggleAttribute("data-liuli-audio-input", audioInput);
        if (!area || multiselect || audioInput) {
            llCollapseExpandedFuncBars();
            llSyncTgSend(null, overlay);
            overlay.style.display = "none";
            return;
        }
        llCollapseExpandedFuncBars(area);
        var r = area.getBoundingClientRect();
        if (r.width < 100 || r.height < 20 || r.bottom < 0 || r.top > window.innerHeight) {
            llSyncTgSend(null, overlay);
            overlay.style.display = "none";
            return;
        }
        // 多选时编辑区 display:none，不用零尺寸重建按钮或覆盖有效坐标。
        var br = box === area ? r : box.getBoundingClientRect();
        if (br.width <= 0 || br.height <= 0) {
            llSyncTgSend(null, overlay);
            overlay.style.display = "none";
            return;
        }
        overlay.style.display = "flex";
        var telegram = document.body.dataset.liuliInputLayout === "telegram";
        if (telegram) {
            // TG 桌面：40px 等高贴底行，左右独立圆钮与输入框齐平
            overlay.style.left = Math.round(br.left) + "px";
            overlay.style.width = Math.max(0, Math.round(br.width)) + "px";
            overlay.style.top = Math.round(br.bottom - 40) + "px";
        } else {
            // 贴输入框左下角：多行时按钮留在底行（琉璃布局）
            overlay.style.left = Math.round(br.left + 6) + "px";
            overlay.style.width = Math.max(0, Math.round(br.width - 12)) + "px";
            overlay.style.top = Math.round(br.bottom - 6 - 28) + "px";
        }

        // 状态跟随实际，而不是相信本地记录：
        // 工具栏可能被"点别处收起"或 QQ 自己移除，local 的 data-open 会失真，
        // 表现就是按钮显示成 × 但工具栏其实没开。
        var bar = area.querySelector(".chat-func-bar");
        var expanded = !!(bar && bar.classList.contains("liuli-expanded"));
        var moreBtn = overlay.querySelector("#liuli-func-toggle");
        if (moreBtn) {
            var wantIcon = telegram ? "clip" : "plus";
            if (moreBtn.dataset.liuliIcon !== wantIcon) {
                moreBtn.dataset.liuliIcon = wantIcon;
                moreBtn.innerHTML = telegram ? ICON_CLIP : ICON_PLUS;
            }
            if (moreBtn.dataset.open !== (expanded ? "1" : "0")) {
                moreBtn.dataset.open = expanded ? "1" : "0";
                moreBtn.title = expanded ? "收起" : "更多";
            }
        }
        var panelOpen = llIsExpressionPanelOpen();
        llSyncPins(overlay, applyBar(br.width));
        llSyncTgSend(area, overlay);
        var emojiBtn = overlay.querySelector("#liuli-emoji-btn");
        if (emojiBtn && emojiBtn.dataset.open !== (panelOpen ? "1" : "0")) {
            emojiBtn.dataset.open = panelOpen ? "1" : "0";
        }
        if (telegram && panelOpen && emojiBtn) llSnapExpressionPanel(emojiBtn);
        else if (!telegram) llClearExpressionPanelShift();
    } catch (e) { /* 静默 */ }
}

function llClearExpressionPanelShift() {
    for (const panel of document.querySelectorAll(".expression-panel[data-liuli-shift-x], .expression-panel[data-liuli-shift-y]")) {
        panel.style.removeProperty("translate");
        delete panel.dataset.liuliShiftX;
        delete panel.dataset.liuliShiftY;
    }
}
function llSnapExpressionPanel(anchor) {
    if (!anchor || !anchor.isConnected || document.body.dataset.liuliInputLayout !== "telegram") return false;
    const ar = anchor.getBoundingClientRect();
    if (ar.width <= 0) return false;
    const panel = [...document.querySelectorAll(".expression-panel")].find(p => {
        const box = p.querySelector(".expression-panel-inner, .sticker-panel") || p;
        const r = box.getBoundingClientRect();
        return r.width > 20 && r.height > 20;
    });
    if (!panel) return false;
    const box = panel.querySelector(".expression-panel-inner, .sticker-panel") || panel;
    const br = box.getBoundingClientRect();
    const curX = Number(panel.dataset.liuliShiftX) || 0;
    const curY = Number(panel.dataset.liuliShiftY) || 0;
    const baseRight = br.right - curX;
    const baseLeft = br.left - curX;
    const desiredRight = Math.min(window.innerWidth - 12, Math.max(br.width + 12, ar.right + 6));
    let dx = Math.round(desiredRight - baseRight);
    if (baseLeft + dx < 12) dx = Math.round(12 - baseLeft);

    const area = getActiveInputArea();
    const capsuleTop = area ? area.getBoundingClientRect().top : ar.top - 5;
    const baseBottom = br.bottom - curY;
    const baseTop = br.top - curY;
    const desiredBottom = capsuleTop - 8;
    let dy = Math.round(desiredBottom - baseBottom);
    if (baseTop + dy < 12) dy = Math.round(12 - baseTop);

    if (dx !== curX || dy !== curY) {
        panel.dataset.liuliShiftX = String(dx);
        panel.dataset.liuliShiftY = String(dy);
        panel.style.setProperty("translate", dx + "px " + dy + "px", "important");
    }
    return true;
}
let llAlignRaf = 0;
function llAlignExpressionPanel(anchor) {
    if (llAlignRaf) {
        cancelAnimationFrame(llAlignRaf);
        llAlignRaf = 0;
    }
    if (!anchor || document.body.dataset.liuliInputLayout !== "telegram") {
        llClearExpressionPanelShift();
        return;
    }
    let frames = 0;
    const tick = () => {
        llAlignRaf = 0;
        if (document.body.dataset.liuliInputLayout !== "telegram" || !anchor.isConnected) {
            llClearExpressionPanelShift();
            return;
        }
        llSnapExpressionPanel(anchor);
        if (++frames < 24) llAlignRaf = requestAnimationFrame(tick);
    };
    llAlignRaf = requestAnimationFrame(tick);
}

/* 输入框里的按钮：按布局设置建代理按钮，点了转给 QQ 原生的工具栏按钮。
 * 名单没变就不重建（图标第一次没拿到时会补）。 */
function llSyncPins(overlay, layout) {
    if (!layout) return;
    const { left: labels, right } = layout;
    const telegram = document.body.dataset.liuliInputLayout === "telegram";
    overlay = overlay || document.getElementById("liuli-input-overlay");
    var pins = overlay && overlay.querySelector("#liuli-bar-pins");
    if (!pins) return;
    const key = JSON.stringify([labels, right, telegram]);
    var complete = !pins.querySelector("[data-noicon]");
    if (pins.dataset.key === key && complete) return;
    pins.dataset.key = key;
    pins.innerHTML = "";
    for (const label of right ? [...labels, right] : labels) {
        const isRight = label === right;
        const insideEmoji = telegram && !isRight && label === "表情";
        var b = document.createElement("button");
        b.type = "button";
        b.className = "liuli-bar-btn";
        b.classList.toggle("liuli-bar-btn--right", isRight);
        b.classList.toggle("liuli-bar-btn--inside-emoji", insideEmoji);
        if (label === "表情") b.id = "liuli-emoji-btn";
        b.title = label;
        b.setAttribute("aria-label", label);
        var native = nativeBarItem(label);
        var svg = native && native.querySelector("svg");
        if (insideEmoji) b.innerHTML = ICON_STICKER;
        else if (label === "表情") b.innerHTML = ICON_EMOJI;
        else if (svg) b.innerHTML = svg.outerHTML;
        else { b.innerHTML = ICON_PLUS; b.dataset.noicon = "1"; }
        if (label === "表情") {
            b.addEventListener("mouseenter", function () {
                clearTimeout(llPinEmojiLeaveTimer);
                clearTimeout(llPinEmojiEnterTimer);
                const btn = this;
                const area = getActiveInputArea();
                const cur = area?.querySelector(".expression-panel-inner");
                if (cur && cur.getBoundingClientRect().height > 10 && !cur.classList.contains("recent-used")) return;
                // 状态 2：轻防抖后对 #id-func-bar-expression 派发原生 mouseenter 触发 5×3 快捷面板
                llPinEmojiEnterTimer = setTimeout(function () {
                    llPinEmojiEnterTimer = 0;
                    if (!btn.isConnected || !btn.matches(":hover")) return;
                    const activeArea = getActiveInputArea();
                    if (!activeArea) return;
                    const inner = activeArea.querySelector(".expression-panel-inner");
                    if (inner && inner.getBoundingClientRect().height > 10 && !inner.classList.contains("recent-used")) return;
                    llCollapseExpandedFuncBars();
                    llClearExpressionPanelShift();
                    llPositionRecentEmoji(activeArea, btn, "pin", true);
                    const nativeExpr = activeArea.querySelector("#id-func-bar-expression");
                    if (nativeExpr) nativeExpr.dispatchEvent(new MouseEvent("mouseenter", { bubbles: false }));
                    llTrackRecentEmoji(activeArea, btn, "pin");
                }, 40);
            });
            b.addEventListener("mouseleave", function () {
                clearTimeout(llPinEmojiEnterTimer);
                clearTimeout(llPinEmojiLeaveTimer);
                const btn = this;
                llPinEmojiLeaveTimer = setTimeout(function () {
                    llPinEmojiLeaveTimer = 0;
                    if (btn.isConnected && btn.matches(":hover")) return;
                    const activeArea = getActiveInputArea();
                    const inner = activeArea?.querySelector(".expression-panel-inner.recent-used");
                    if (inner && inner.matches(":hover")) return;
                    const nativeExpr = activeArea?.querySelector("#id-func-bar-expression");
                    if (nativeExpr) nativeExpr.dispatchEvent(new MouseEvent("mouseleave", { bubbles: false }));
                }, 180);
            });
        }
        b.addEventListener("click", function (e) {
            e.stopPropagation();
            e.preventDefault();
            clearTimeout(llPinEmojiEnterTimer);
            clearTimeout(llPinEmojiLeaveTimer);
            llCollapseExpandedFuncBars();
            const btn = e.currentTarget;
            const area = label === "表情" ? getActiveInputArea() : null;
            const hadRecent = label === "表情" && !!(area && area.querySelector(".expression-panel-inner.recent-used")?.getBoundingClientRect().height > 10);
            if (label === "表情") {
                if (!hadRecent) {
                    const nativeExpr = area?.querySelector("#id-func-bar-expression");
                    if (nativeExpr) nativeExpr.dispatchEvent(new MouseEvent("mouseleave", { bubbles: false }));
                }
                llClearRecentEmojiPos(area);
            }
            var n = nativeBarItem(label);
            if (n) n.click();
            if (label === "表情") {
                const align = function () {
                    if (document.body.dataset.liuliInputLayout === "telegram") llAlignExpressionPanel(btn);
                    else llClearExpressionPanelShift();
                };
                align();
                if (hadRecent && area) {
                    setTimeout(function () { llEnsureFullExpressionPanel(area, true, align); }, 40);
                }
            }
            requestAnimationFrame(mountInputBar);
        });
        pins.appendChild(b);
    }
    if (telegram) {
        const outerLeftCount = labels.filter(label => label !== "表情").length;
        const grouped = outerLeftCount >= 1;
        const hasInsideEmoji = labels.includes("表情");
        // 单颗保持 40px 正圆，2 个及以上合并为连续 40px 药丸胶囊（左右各 4px，单钮 34px，钮间 2px）
        const dockWidth = grouped ? (6 + (1 + outerLeftCount) * 36) : 40;
        const leftInset = dockWidth + 10;
        const rightInset = right ? 50 : 0;
        const innerRight = hasInsideEmoji ? 43 : 15;
        overlay.toggleAttribute("data-liuli-tg-group", grouped);
        document.body.style.setProperty("--ll-tg-dock-w", dockWidth + "px");
        document.body.style.setProperty("--liuli-tg-left-inset", leftInset + "px");
        document.body.style.setProperty("--ll-composer-right-inset", rightInset + "px");
        document.body.style.setProperty("--liuli-bar-pad", (leftInset + 4) + "px");
        document.body.style.setProperty("--liuli-bar-right-pad", (rightInset + innerRight) + "px");
        llSyncTgSend(null, overlay);
    } else {
        overlay.removeAttribute("data-liuli-tg-group");
        overlay.removeAttribute("data-liuli-tg-send");
        delete overlay.dataset.liuliTgSendPos;
        document.body.style.removeProperty("--ll-tg-dock-w");
        document.body.style.removeProperty("--ll-tg-send-pad");
        document.body.style.removeProperty("--liuli-tg-left-inset");
        document.body.style.removeProperty("--ll-composer-right-inset");
        document.body.style.setProperty("--liuli-bar-right-pad", right ? "82px" : "50px");
        // 输入框左边留出按钮的位置：每个按钮 28 + 间距 4，外加左右边距
        document.body.style.setProperty("--liuli-bar-pad", (12 + (labels.length + 1) * 32) + "px");
    }
}


initSideLists(llApplyPinGroups);

/* 指向唤出的状态机：不用 :has(:hover)（这版 Chromium 里 :has + :hover 失效很慢，
 * 实测把手已 hover、侧栏仍不展开）。进入入口或控件本身 → body 打标记；
 * 离开两者 250ms 后清掉。控件节点会被 Vue 重建，所以用 closest 判断。 */
var LIULI_REVEAL = [
    ["show-nav", "#liuli-nav-handle, .container-sidebar"]
];
function installRevealTracker() {
    if (window.__liuliReveal2) return;
    window.__liuliReveal2 = true;
    /* 按坐标判断左侧导航栏自动隐藏，macOS 统一使用原生常驻顶栏 */
    var EDGE = 8, PAD = 18;
    var HOLD = { nav: 250 };
    var state = {}, timers = {};
    var sidebarHovered = false;
    delete document.body.dataset.liuliRL;
    delete document.body.dataset.liuliRR;
    function inSidebar(node) {
        var el = node && (node.nodeType === 1 ? node : node.parentElement);
        return !!(el && el.closest && el.closest(".container-sidebar"));
    }
    /* 需求 B：导航栏切成「固定」（body[data-liuli-nav-pin]）后常驻显示，
     * 不再跟鼠标展开 / 收起，也不释放焦点（releaseNavFocus 只在收起时调）。 */
    function navPinned() { return document.body.hasAttribute("data-liuli-nav-pin"); }
    function setSidebarHover(on) {
        var next = !!on && !navPinned();
        if (!next && !sidebarHovered) return;
        var handle = document.getElementById("liuli-nav-handle");
        if (sidebarHovered === next && (!handle || handle.hasAttribute("data-liuli-sidebar-hover") === next)) return;
        sidebarHovered = next;
        if (handle) handle.toggleAttribute("data-liuli-sidebar-hover", next);
    }
    function dropNav() {
        setSidebarHover(false);
        if (timers.nav) { clearTimeout(timers.nav); timers.nav = 0; }
        if (!state.nav && !document.body.dataset.liuliRNav) return;
        state.nav = false;
        delete document.body.dataset.liuliRNav;
    }
    function set(k, on, hold) {
        if (k === "nav" && navPinned()) { dropNav(); return; }
        if (on) {
            if (timers[k]) { clearTimeout(timers[k]); timers[k] = 0; }
            if (!state[k]) { state[k] = true; document.body.dataset.liuliRNav = "1"; }
        } else if (state[k] && !timers[k]) {
            timers[k] = setTimeout(function () {
                timers[k] = 0; state[k] = false;
                delete document.body.dataset.liuliRNav;
                if (k === "nav") releaseNavFocus();
            }, hold || HOLD[k]);
        }
    }
    /* #5：点了导航按钮后焦点留在按钮上，旧版 CSS 用 :focus-within 保持展开，
     * 鼠标移开导航也不收（而且没有展开态的材质）。现在 CSS 只认 :focus-visible，
     * 这里再把鼠标点出来的焦点还给页面，双保险。 */
    function releaseNavFocus() {
        try {
            var sb = document.querySelector(".container-sidebar");
            var a = document.activeElement;
            if (sb && a && a !== document.body && sb.contains(a) && !a.matches(":focus-visible")) a.blur();
        } catch (e) { /* 静默 */ }
    }
    function over(sel, x, y) {
        var el = document.querySelector(sel);
        if (!el) return false;
        var r = el.getBoundingClientRect();
        return r.width > 0 && x >= r.left - PAD && x <= r.right + PAD && y >= r.top - PAD && y <= r.bottom + PAD;
    }
    function onMove(e) {
        var x = e.clientX, y = e.clientY;
        setSidebarHover(inSidebar(e.target));
        set("nav", x <= EDGE || (state.nav && over(".container-sidebar", x, y)));
    }
    function onMouseOver(e) {
        setSidebarHover(inSidebar(e.target));
    }
    function onMouseOut(e) {
        if (inSidebar(e.target) && !inSidebar(e.relatedTarget)) setSidebarHover(false);
    }
    function onLeave() {
        setSidebarHover(false);
        set("nav", false);
    }
    function onBlur() { setSidebarHover(false); set("nav", false); }
    document.addEventListener("mousemove", onMove, true);
    document.addEventListener("mouseover", onMouseOver, true);
    document.addEventListener("mouseout", onMouseOut, true);
    document.documentElement.addEventListener("mouseleave", onLeave);
    window.addEventListener("blur", onBlur);
}

/* ---------- 侧栏的指向入口 ----------
 * macOS 统一使用原生常驻顶栏，此处仅保留左边缘展开把手 */
function ensureHoverEntries() {
    try {
        installRevealTracker();
        document.querySelectorAll(".liuli-top-hint").forEach(function (el) { el.remove(); });
        if (!document.getElementById("liuli-nav-handle")) {
            var h = document.createElement("div");
            h.id = "liuli-nav-handle";
            h.title = "展开导航";
            h.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" ' +
                'stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"></path></svg>';
            document.body.appendChild(h);
        }
    } catch (e) { /* 静默 */ }
}


/* 把面板的控件构建到任意容器里（内嵌与浮层共用同一套逻辑） */

/* ---------- 壁纸（参考 dsh liuli-runtime 的做法） ----------
 * dsh 用 localStorage 存壁纸 dataURL；这里同样：
 *   - 用户选图 → FileReader → dataURL → localStorage
 *   - 用一条独立 <style> 覆盖 #app::before 的 background-image
 *   - 遮罩浓度走 --ll-wallpaper-dim、遮罩颜色走 --ll-veil-rgb，
 *     两个值都由 llApplyModeSettings() 按当前明暗写入（亮色 / 暗色各一份设置）
 */
const LL_WALLPAPER_KEY = "liuli-dsh-wallpaper";
// 跨窗口同步兜底（契约第四节第 3 条）：每次保存壁纸写一个毫秒字符串的小键，
// 主窗口只读它判断"是否变了"，避免每 1.5 秒解析 783KB 的壁纸 dataURL。
const LL_WALLPAPER_REV_KEY = "liuli-dsh-wallpaper-rev";

/* 文件存档跨重启、localStorage 即时同步；不改原壁纸选择/裁剪算法。 */
let llWallpaperFallback = null;
let llWallpaperPreferFallback = false;
let llWallpaperEditVersion = 0;
let llWallpaperSubscribed = false;

async function llWallpaperPersistDisk(state) {
    const api = window.liuli_api;
    if (!api || typeof api.wallpaperSave !== "function")
        return { ok: false, error: "壁纸文件保存接口不可用，请确认 main/preload 已更新" };
    try {
        const result = await api.wallpaperSave(state);
        return result && result.ok === true ? { ok: true } :
            { ok: false, error: result && result.error || "未知文件写入错误" };
    } catch (e) {
        return { ok: false, error: String(e && e.message || e) };
    }
}
function llWallpaperRestoreLocal(state) {
    llWallpaperFallback = Object.assign({}, LL_WP_DEFAULTS, state || {});
    llWallpaperPreferFallback = false;
    try {
        if (llWallpaperFallback.src)
            localStorage.setItem(LL_WALLPAPER_KEY, JSON.stringify(llWallpaperFallback));
        else localStorage.removeItem(LL_WALLPAPER_KEY);
        localStorage.setItem(LL_WALLPAPER_REV_KEY, String(Date.now()));
    } catch (e) {
        llWallpaperPreferFallback = true;
        console.warn("[liuli] 壁纸缓存恢复失败（磁盘副本仍在）:", e);
    }
}
async function llWallpaperLoadDisk(boot) {
    const api = window.liuli_api;
    if (!api || typeof api.wallpaperLoad !== "function") return;
    const before = llWallpaperEditVersion;
    let result;
    try { result = await api.wallpaperLoad(); }
    catch (e) { console.warn("[liuli] 读取壁纸文件失败:", e); return; }
    if (llWallpaperEditVersion !== before) return; // 不覆盖等待期间用户刚选的图
    if (!result || result.ok !== true) {
        console.warn("[liuli] 壁纸存档损坏或不可读:", result && result.error);
        return;
    }
    if (result.exists) {
        llWallpaperRestoreLocal(result.state);
    } else if (boot) {
        // 首次升级：原来的浏览器存储若还在，迁移一次，不删旧数据。
        const old = loadWallpaperState();
        if (old && old.src) {
            const migrated = await llWallpaperPersistDisk(old);
            if (!migrated.ok) console.warn("[liuli] 旧壁纸迁移失败:", migrated.error);
        }
        return;
    } else {
        // "恢复全部默认" 在另一窗口触发。
        llWallpaperRestoreLocal(LL_WP_DEFAULTS);
    }
    if (!boot) {
        const st = loadWallpaperState();
        renderWallpaper(st, "file-sync");
        if (st.src && !getImageRatio(st.src)) {
            primeImageRatio(st.src).then(() => renderWallpaper(loadWallpaperState(), "file-ratio"));
        }
        refreshWallpaperPreview();
        window.__liuliPaletteApplied = false;
        applyDynamicPalette();
    }
}
function llWallpaperSubscribeFile() {
    const api = window.liuli_api;
    if (llWallpaperSubscribed || !api || typeof api.onWallpaperChanged !== "function") return;
    llWallpaperSubscribed = true;
    api.onWallpaperChanged(() => { void llWallpaperLoadDisk(false); });
}

function llErrText(e) {
    if (!e) return "";
    try {
        const name = e.name ? String(e.name) : "";
        const msg = e.message != null ? String(e.message) : String(e);
        // 普通 Error 不显示 "Error: " 前缀；QuotaExceededError 之类保留异常名
        return name && name !== "Error" && msg.indexOf(name) !== 0 ? name + ": " + msg : msg;
    } catch (err) {
        return "[unprintable error]";
    }
}

function llScopeName() {
    try {
        return (document.body && document.body.dataset && document.body.dataset.liuliScope) || "unknown";
    } catch (e) {
        return "unknown";
    }
}

function llWallpaperRev() {
    try { return localStorage.getItem(LL_WALLPAPER_REV_KEY) || ""; } catch (e) { return ""; }
}

function llFmtBytes(n) {
    const v = Number(n) || 0;
    if (v >= 1024 * 1024) return (v / 1024 / 1024).toFixed(2) + "MB";
    if (v >= 1024) return (v / 1024).toFixed(1) + "KB";
    return v + "B";
}

/* ════════════════════════════════════════════════════════════
 * 壁纸：选区模型 + 框选编辑（照搬 dsh liuli-theme）
 * ------------------------------------------------------------
 * dsh 的做法不是"缩放 + 位置"滑条，而是归一化选区 {x,y,w,h}：
 *   - 预览按窗口比例渲染，所见即所得
 *   - 框选时显示完整图片，鼠标拖拽创建/移动/拖角缩放
 *   - 选区恒定保持窗口宽高比，所以画面永不拉伸
 *   - 写进 CSS 时用 bgGeometry 推导 background-size / position
 * ════════════════════════════════════════════════════════════ */

const LL_WP_DEFAULTS = { src: null, area: null, fit: "cover" };

function loadWallpaperState() {
    try {
        if (llWallpaperPreferFallback && llWallpaperFallback)
            return Object.assign({}, LL_WP_DEFAULTS, llWallpaperFallback);
        const raw = localStorage.getItem(LL_WALLPAPER_KEY);
        if (!raw) return Object.assign({}, LL_WP_DEFAULTS, llWallpaperFallback || {});
        const parsed = raw.charAt(0) === "{" ? JSON.parse(raw) : { src: raw };
        const st = Object.assign({}, LL_WP_DEFAULTS, parsed);
        // 兼容早期滑条版存下的字段（scale/posX/posY）——直接丢掉，回落到 cover
        if (!st.area || typeof st.area.w !== "number") st.area = null;
        return st;
    } catch (e) {
        return Object.assign({}, LL_WP_DEFAULTS, llWallpaperFallback || {});
    }
}

/* 保存壁纸：不再吞异常（契约第四节第 1 条）。
 * 返回 { ok, error }，失败时由调用方 toast + 审计；同时写 revision 小键供主窗口轮询。 */
function saveWallpaperState(state, broadcast) {
    let ok = false;
    let error = "";
    let valueLen = 0;
    let revOk = false;
    let revError = "";
    try {
        const raw = JSON.stringify(state);
        valueLen = raw.length;
        localStorage.setItem(LL_WALLPAPER_KEY, raw);
        ok = true;
    } catch (e) {
        error = llErrText(e);
    }
    if (ok) {
        try {
            localStorage.setItem(LL_WALLPAPER_REV_KEY, String(Date.now()));
            revOk = true;
        } catch (e) {
            revError = llErrText(e);
        }
    }
    auditWallpaper("persist", {
        ok: ok, error: error, key: LL_WALLPAPER_KEY, valueLen: valueLen,
        revOk: revOk, revError: revError
    });
    if (broadcast !== false) {
        window.__liuliPaletteApplied = false;
        applyDynamicPalette();
    }
    return { ok: ok, error: error };
}

/* 图片宽高比缓存：按 src 存，避免异步竞态拿到旧图的比例 */
const llImageRatioCache = new Map();
function getImageRatio(src) {
    return llImageRatioCache.get(src) || null;
}
// 让诊断快照能读到 imageRatioCached（diag.js 不直接依赖本模块）
setImageRatioReader(getImageRatio);
function primeImageRatio(src) {
    return new Promise(function (resolve) {
        const img = new Image();
        img.onload = function () {
            const r = img.naturalWidth > 0 && img.naturalHeight > 0
                ? img.naturalWidth / img.naturalHeight : null;
            if (r) llImageRatioCache.set(src, r);
            resolve(r);
        };
        img.onerror = function () { resolve(null); };
        img.src = src;
    });
}

/* #37：启动路径补算比例用。同一个 src 只解码一次（复用同一个 Promise，
 * 失败结果也记住），避免 onerror 的坏图在「启动 → 600ms 兜底 → 轮询」之间
 * 被反复重试，也避免并发调用各拿到一份不一致的结果。 */
const llWpRatioTried = new Map();     // src -> Promise<ratio|null>（已发起/已完成的解码）
const llWpRatioFailed = new Set();    // 解码失败（onerror）的 src：渲染时只能退回 cover
function primeWallpaperRatioOnce(src) {
    const known = getImageRatio(src);
    if (known) return Promise.resolve(known);
    const hit = llWpRatioTried.get(src);
    if (hit) return hit;
    if (llWpRatioTried.size > 8) { llWpRatioTried.clear(); llWpRatioFailed.clear(); }
    const p = primeImageRatio(src).then(function (r) {
        if (r) llWpRatioFailed.delete(src); else llWpRatioFailed.add(src);
        return r;
    });
    llWpRatioTried.set(src, p);
    return p;
}

/* ── 把选区按指定比例归一化：保留面积与中心，两维恒 ≤ 0.998 ── */
function normalizeAreaToRatio(area, ratio) {
    const safeRatio = Math.max(0.05, Math.min(20, ratio));
    const areaSize = Math.max(area.w * area.h, 0.04 * 0.04);
    let w = Math.sqrt(areaSize * safeRatio);
    let h = Math.sqrt(areaSize / safeRatio);
    const scale = Math.min(1, 1 / w, 1 / h);
    w *= scale;
    h *= scale;
    const maxDim = Math.max(w, h);
    if (maxDim > 0.998) {
        const shrink = 0.998 / maxDim;
        w *= shrink;
        h *= shrink;
    }
    const cx = area.x + area.w / 2;
    const cy = area.y + area.h / 2;
    return {
        x: Math.min(1 - w, Math.max(0, cx - w / 2)),
        y: Math.min(1 - h, Math.max(0, cy - h / 2)),
        w: w,
        h: h
    };
}

/* ── 由选区推导 background-size / position ──
 * cover 选区放大公式：size = 100%/w 100%/h；position = x/(1-w) y/(1-h)
 * 返回 null 表示「这一帧算不出可信的几何」，调用方自己决定跳过还是退回 cover。 */
function bgGeometry(area, imageRatio, viewportRatio) {
    if (arguments[3] === "contain") return { size: "contain", position: "center" };
    if (arguments[3] === "stretch") return { size: "100% 100%", position: "center" };
    if (!area || area.w <= 0.04 || area.h <= 0.04) {
        return { size: "cover", position: "center" };
    }
    const vRatio = viewportRatio && viewportRatio > 0 ? viewportRatio : window.innerWidth / window.innerHeight;
    /* #37：有选区、但图片比例还没解码出来时，**不能**拿视口比例顶替。
     * 顶替后 vRatio / iRatio 恒为 1，normalizeAreaToRatio() 会把选区按 1:1 归一化成
     * 正方形，算出来的 background-size 就是用户看到的「重启 QQ 后壁纸变拉伸」。
     * 这里返回 null，让调用方等比例就绪后再画（宁可白一帧也不画错）。 */
    if (!(imageRatio && imageRatio > 0)) return null;
    const n = normalizeAreaToRatio(area, vRatio / imageRatio);
    if (n.w >= 0.999 || n.h >= 0.999) {
        return { size: "cover", position: "center" };
    }
    const px = Math.min(1, Math.max(0, n.x / (1 - n.w)));
    const py = Math.min(1, Math.max(0, n.y / (1 - n.h)));
    return {
        size: "calc(100% / " + n.w + ") calc(100% / " + n.h + ")",
        position: (px * 100).toFixed(2) + "% " + (py * 100).toFixed(2) + "%"
    };
}

function ensureWallpaperStyle() {
    let el = document.getElementById("liuli-wallpaper-style");
    if (!el) {
        el = document.createElement("style");
        el.id = "liuli-wallpaper-style";
        document.head.appendChild(el);
    }
    return el;
}

function renderWallpaper(state, reason) {
    if (shouldSkipTheme()) return;
    const el = ensureWallpaperStyle();
    llWpLast = state;
    if (!state || !state.src) {
        el.textContent = "";
        // 只有明确"为什么渲染"时才写审计（resize 之类的重绘不刷屏）
        if (reason) {
            auditWallpaper("apply", {
                scope: llScopeName(), styleLen: 0, ratioKnown: false,
                fit: (state && state.fit) || "cover", area: null,
                cleared: true, reason: reason, rev: llWallpaperRev()
            });
        }
        return;
    }
    const ir = getImageRatio(state.src);
    let g = bgGeometry(state.area, ir, window.innerWidth / window.innerHeight, state.fit || "cover");
    if (!g) {
        /* #37：有选区、比例未就绪（启动那一帧必然如此）。这一帧先不落笔，
         * 由 primeWallpaperRatioOnce() 就绪后的那次渲染补上——宁可白一帧也不画成拉伸。
         * 只有确定解码失败（onerror）的图才退回整块 cover：铺满、但不变形。 */
        if (!llWpRatioFailed.has(state.src)) {
            if (reason) {
                auditWallpaper("apply", {
                    scope: llScopeName(), styleLen: el.textContent.length, ratioKnown: false,
                    fit: state.fit || "cover", area: state.area || null,
                    skipped: "area-ratio-unknown", reason: reason, rev: llWallpaperRev()
                });
            }
            return;
        }
        g = { size: "cover", position: "center" };
    }
    el.textContent =
        // 伪元素的骨架也写在这里：以前只在默认壁纸 wallpaper.css 里，
        // 默认壁纸不再发布后，没有 content 的 ::before 不会画出来。
        "body[data-liuli-scope] #app::before {" +
        "  content: \"\" !important; position: absolute !important; inset: 0 !important;" +
        "  z-index: 0 !important; pointer-events: none !important;" +
        "  background-image: linear-gradient(rgba(var(--ll-veil-rgb, var(--ll-scrim-rgb)), var(--ll-wallpaper-dim, 0.18))," +
        "    rgba(var(--ll-veil-rgb, var(--ll-scrim-rgb)), var(--ll-wallpaper-dim, 0.18))),\n" +
        "    url(\"" + state.src + "\") !important;" +
        "  background-position: " + g.position + " !important;" +
        "  background-size: " + g.size + " !important;" +
        "  background-repeat: no-repeat !important;" +
        "}";
    if (reason) {
        auditWallpaper("apply", {
            scope: llScopeName(), styleLen: el.textContent.length,
            ratioKnown: !!getImageRatio(state.src), fit: state.fit || "cover",
            area: state.area || null, reason: reason, rev: llWallpaperRev()
        });
    }
}

/* 启动兜底（契约第四节第 4 条）：localStorage 里明明有壁纸，但 #app::before
 * 没有背景图（样式注入过早/被覆盖），600ms 后再渲染一次。 */
function llWallpaperPseudoApplied() {
    try {
        const app = document.getElementById("app");
        if (!app) return false;
        const cs = getComputedStyle(app, "::before");
        return !!cs && (cs.backgroundImage || "").indexOf("url(") >= 0;
    } catch (e) {
        return false;
    }
}

function scheduleWallpaperBootRetry() {
    setTimeout(function () {
        try {
            const st = loadWallpaperState();
            if (!st || !st.src) return;
            const ir = getImageRatio(st.src);
            /* #37：旧判据只看「#app::before 有没有 url(」。可启动时背景图早就画上去了
             * （只是有选区、比例未知，background-size 算歪了），于是这里提前 return，
             * 永远不会补救。有选区而比例仍未知，也必须重算一次。 */
            const needRatio = !!(st.area && !ir);
            if (llWallpaperPseudoApplied() && !needRatio) return;
            console.warn("[liuli-dsh-theme] 壁纸启动渲染不完整（#37），重渲染一次");
            renderWallpaper(st, "boot-retry");
            if (needRatio) {
                primeWallpaperRatioOnce(st.src).then(function (r) {
                    if (r) renderWallpaper(loadWallpaperState(), "ratio-primed");
                });
            }
            window.__liuliPaletteApplied = false;
            applyDynamicPalette();
        } catch (e) { /* 静默 */ }
    }, 600);
}

/* 窗口拉伸：选区算出的 background-size 是按当时的窗口比例定的，比例一变图就被拉歪。
 * 每次尺寸变化按新比例重算一遍（每帧最多一次，用内存里的状态，不重复解析 localStorage 里的大图）。 */
let llWpLast = null;
let llWpResizeRaf = 0;
try {
    window.addEventListener("resize", function () {
        if (llWpResizeRaf || !llWpLast || !llWpLast.src) return;
        llWpResizeRaf = requestAnimationFrame(function () {
            llWpResizeRaf = 0;
            renderWallpaper(llWpLast);
        });
    });
} catch (e) {}

/* 跨窗口同步（设置页改 → 主界面跟着换） */
try {
    window.addEventListener("storage", function (e) {
        if (shouldSkipTheme() || e.key !== LL_WALLPAPER_KEY) return;
        const st = loadWallpaperState();
        auditWallpaper("storage", {
            scope: llScopeName(), key: LL_WALLPAPER_KEY, hasSrc: !!(st && st.src)
        });
        // storage 事件已经到了，就把 revision 记成最新：1500ms 轮询不用再重复渲染一次大图
        try {
            const rev = localStorage.getItem(LL_WALLPAPER_REV_KEY);
            if (rev) llWpRevSeen = rev;
        } catch (err) {}
        if (st.src && !getImageRatio(st.src)) {
            primeImageRatio(st.src).then(function () {
                renderWallpaper(loadWallpaperState(), "storage");
                refreshWallpaperPreview();
            });
        }
        renderWallpaper(st, "storage");
        window.__liuliPaletteApplied = false;
        applyDynamicPalette();
        if (typeof refreshWallpaperPreview === "function") refreshWallpaperPreview();
    });
} catch (e) {}

/* revision 轮询兜底（契约第四节第 3 条）：
 * 设置窗口和主窗口可能不在同一个 session，storage 事件根本到不了。
 * 主窗口只读这个小键（毫秒字符串），变了才 loadWallpaperState + renderWallpaper，
 * 大图 dataURL 只在真正需要时才解析。 */
let llWpRevSeen = "";
try { llWpRevSeen = localStorage.getItem(LL_WALLPAPER_REV_KEY) || ""; } catch (e) {}
setInterval(function () {
    try {
        if (!document.body || document.body.dataset.liuliScope !== "main") return;
        const rev = localStorage.getItem(LL_WALLPAPER_REV_KEY) || "";
        if (rev === llWpRevSeen) return;
        const fromRev = llWpRevSeen;
        llWpRevSeen = rev;
        if (!rev) return;
        auditWallpaper("poll", { fromRev: fromRev, toRev: rev, scope: llScopeName() });
        const st = loadWallpaperState();
        if (st.src && !getImageRatio(st.src)) {
            primeImageRatio(st.src).then(function () {
                renderWallpaper(loadWallpaperState(), "poll");
                refreshWallpaperPreview();
            });
        }
        renderWallpaper(st, "poll");
        refreshWallpaperPreview();
        window.__liuliPaletteApplied = false;
        applyDynamicPalette();
    } catch (e) { /* 静默 */ }
}, 1500);

/* 选图压缩：自适应宽度与质量（契约第四节第 2 条）。
 * 目标 dataURL ≤3.5MB：2560 → 1920 → 1440 → 1080 宽、质量 0.86 → 0.8；
 * 全部档位都超限时仍返回最小结果（over=true），由调用方提示并允许保存。 */
const LL_WP_DATAURL_BUDGET = 3.5 * 1024 * 1024;
const LL_WP_ENCODE_WIDTHS = [2560, 1920, 1440, 1080];
const LL_WP_ENCODE_QUALITIES = [0.86, 0.8];

function llReadFileAsDataUrl(file) {
    return new Promise(function (resolve, reject) {
        const reader = new FileReader();
        reader.onerror = function () { reject(new Error("读取文件失败")); };
        reader.onload = function () { resolve(String(reader.result || "")); };
        reader.readAsDataURL(file);
    });
}

function llDecodeImage(src) {
    return new Promise(function (resolve, reject) {
        const img = new Image();
        img.onerror = function () { reject(new Error("图片解码失败")); };
        img.onload = function () { resolve(img); };
        img.src = src;
    });
}

async function readImageFile(file, maxW) {
    const started = Date.now();
    try {
        const raw = await llReadFileAsDataUrl(file);
        const img = await llDecodeImage(raw);
        const cap = Number(maxW) > 0 ? Number(maxW) : LL_WP_ENCODE_WIDTHS[0];
        // 候选宽度：原图（不超过上限）优先，再按 2560→1080 逐档压缩。
        // 之前直接取 <=2560 的档位，小图（如 1200 宽）会被无谓缩到 1080，白白损失清晰度。
        const widths = [];
        if (img.naturalWidth > 0 && img.naturalWidth <= cap) widths.push(img.naturalWidth);
        for (const w of LL_WP_ENCODE_WIDTHS) {
            if (w <= cap && widths.indexOf(w) < 0) widths.push(w);
        }
        if (!widths.length) widths.push(cap);
        const tries = [];
        let last = null;
        let prevDims = "";
        for (const targetW of widths) {
            const sc = Math.min(1, targetW / img.naturalWidth);
            const w = Math.max(1, Math.round(img.naturalWidth * sc));
            const h = Math.max(1, Math.round(img.naturalHeight * sc));
            const dims = w + "x" + h;
            if (dims === prevDims) continue;   // 原图比目标宽还小：同一尺寸没必要重复编码
            prevDims = dims;
            const cvs = document.createElement("canvas");
            cvs.width = w;
            cvs.height = h;
            const ctx = cvs.getContext("2d");
            if (!ctx) throw new Error("canvas 2d 不可用");
            ctx.drawImage(img, 0, 0, w, h);
            for (const q of LL_WP_ENCODE_QUALITIES) {
                const dataUrl = cvs.toDataURL("image/jpeg", q);
                tries.push({ w: w, q: q, len: dataUrl.length });
                last = { dataUrl: dataUrl, ratio: w / h, width: w, height: h, quality: q };
                if (dataUrl.length <= LL_WP_DATAURL_BUDGET) {
                    auditWallpaper("encode", {
                        ok: true, dataUrlLen: dataUrl.length, width: w, height: h,
                        quality: q, ms: Date.now() - started, tries: tries
                    });
                    return last;
                }
            }
        }
        if (!last) throw new Error("没有可用的编码结果");
        const over = last.dataUrl.length > LL_WP_DATAURL_BUDGET;
        auditWallpaper("encode", {
            ok: true, dataUrlLen: last.dataUrl.length, width: last.width, height: last.height,
            quality: last.quality, ms: Date.now() - started, over: over, tries: tries
        });
        return Object.assign({ over: over }, last);
    } catch (e) {
        auditWallpaper("encode", { ok: false, error: llErrText(e), ms: Date.now() - started });
        throw e;
    }
}

/* ════════════════════════════════════════════════════════════
 * 壁纸预览（非选择态）+ 框选编辑（选择态）
 * ════════════════════════════════════════════════════════════ */
/* ════════════════════════════════════════════════════════════
 * 壁纸设置（照搬 DSH LiuliAppearance.tsx 的 WallpaperPreview）
 * ------------------------------------------------------------
 *   - 卡片内：选择图片 / 移除 · 适应模式（Cover/Contain/Stretch）· 预览
 *   - 预览按实际窗口比例渲染，所见即所得
 *   - Cover 下可「编辑选区」：容器按完整壁纸比例显示，选框恒定窗口比例，
 *     拖空白新建、拖框内移动、拖四角缩放，点「完成选区」保存
 *   - 换图后立刻按新壁纸重新取色（extractSource 读的就是当前壁纸）
 * ════════════════════════════════════════════════════════════ */
let wpPreviewEl = null;
let llWpRefresh = null;
function refreshWallpaperPreview() { if (llWpRefresh) llWpRefresh(); }

const LL_WP_FITS = [["cover", "填充（Cover）"], ["contain", "适应（Contain）"], ["stretch", "拉伸（Stretch）"]];

function llBtn(text, variant) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "liuli-btn liuli-btn--" + (variant || "ghost");
    b.textContent = text;
    return b;
}

async function llApplyWallpaper(st) {
    llWallpaperEditVersion++;
    llWallpaperFallback = Object.assign({}, LL_WP_DEFAULTS, st || {});
    const saved = saveWallpaperState(st, true);
    llWallpaperPreferFallback = !saved.ok;
    if (st && st.src && !getImageRatio(st.src)) {
        primeImageRatio(st.src).then(function () { renderWallpaper(loadWallpaperState(), "user"); refreshWallpaperPreview(); });
    }
    renderWallpaper(st, "user");
    refreshWallpaperPreview();
    const disk = await llWallpaperPersistDisk(st);
    if (!disk.ok) {
        toast("壁纸文件保存失败：" + disk.error + "（仅本次会话生效）");
    } else if (!saved.ok) {
        toast("壁纸已写入文件，下次启动会恢复；localStorage 缓存失败：" + saved.error);
    }
    return disk;
}

/* 主界面视口比例：壁纸铺在主聊天界面上，预览/框选必须按主界面的实时宽高比算，
 * 不能用设置窗口自己的 innerWidth/innerHeight（之前就是这个错）。
 * 主界面在加载和 resize 时把尺寸写进 localStorage，其它窗口读它并监听 storage 事件。 */
const LL_MAIN_VP_KEY = "liuli-dsh-main-viewport";
function llMainViewportRatio() {
    if (document.body && document.body.dataset.liuliScope === "main") return window.innerWidth / window.innerHeight;
    try {
        const v = JSON.parse(localStorage.getItem(LL_MAIN_VP_KEY) || "null");
        if (v && v.w > 0 && v.h > 0) return v.w / v.h;
    } catch (e) {}
    return window.innerWidth / window.innerHeight;
}
(function publishMainViewport() {
    let t = 0;
    function pub() {
        if (!document.body || document.body.dataset.liuliScope !== "main") return;
        try {
            const cur = JSON.parse(localStorage.getItem(LL_MAIN_VP_KEY) || "null");
            if (cur && cur.w === innerWidth && cur.h === innerHeight) return;
            localStorage.setItem(LL_MAIN_VP_KEY, JSON.stringify({ w: innerWidth, h: innerHeight }));
        } catch (e) {}
    }
    try {
        window.addEventListener("resize", function () { clearTimeout(t); t = setTimeout(pub, 80); });
        setTimeout(pub, 500);
        setInterval(pub, 3000);
        window.addEventListener("storage", function (e) {
            if (e.key === LL_MAIN_VP_KEY && typeof refreshWallpaperPreview === "function") refreshWallpaperPreview();
        });
    } catch (e) {}
})();

function buildWallpaperControls(host) {
    const block = document.createElement("div");
    block.className = "liuli-wp-block";
    host.appendChild(block);

    const title = document.createElement("div");
    title.className = "liuli-wp-title";
    title.textContent = "壁纸设置";
    block.appendChild(title);

    /* ── 选择 / 移除 ── */
    const row = document.createElement("div");
    row.className = "liuli-wp-actions";
    const pick = document.createElement("input");
    pick.type = "file";
    pick.accept = "image/*";
    pick.style.display = "none";
    const chooseBtn = llBtn("选择图片", "primary");
    chooseBtn.addEventListener("click", function () { pick.click(); });
    const fileName = document.createElement("span");
    fileName.className = "liuli-wp-filename";
    const removeBtn = llBtn("移除", "ghost");
    removeBtn.addEventListener("click", async function () {
        llWallpaperEditVersion++;
        llWallpaperFallback = Object.assign({}, LL_WP_DEFAULTS);
        let ok = true;
        let error = "";
        try {
            localStorage.removeItem(LL_WALLPAPER_KEY);
            // 写 revision 让主窗口的轮询也能收到"移除"（只删大键的话轮询会以为没变化）
            localStorage.setItem(LL_WALLPAPER_REV_KEY, String(Date.now()));
        } catch (e) {
            ok = false;
            error = llErrText(e);
        }
        llWallpaperPreferFallback = !ok;
        auditWallpaper("remove", { ok: ok, error: error });
        renderWallpaper(null, "remove");
        window.__liuliPaletteApplied = false;
        applyDynamicPalette();
        fileName.textContent = "";
        refreshWallpaperPreview();
        const disk = await llWallpaperPersistDisk(LL_WP_DEFAULTS);
        toast(disk.ok ? "已恢复默认壁纸" : "移除壁纸文件失败：" + disk.error);
    });
    pick.addEventListener("change", function () {
        const f = pick.files && pick.files[0];
        if (!f) return;
        auditWallpaper("pick", {
            file: { name: String(f.name || ""), size: Number(f.size) || 0, type: String(f.type || "") },
            maxW: 2560
        });
        chooseBtn.disabled = true;
        chooseBtn.textContent = "读取中…";
        readImageFile(f, 2560).then(async function (r) {
            llImageRatioCache.set(r.dataUrl, r.ratio);
            const prev = loadWallpaperState();
            const result = await llApplyWallpaper({ src: r.dataUrl, area: null, fit: prev.fit || "cover" });
            fileName.textContent = f.name;
            if (result.ok && r.over) {
                toast("壁纸已存档，但压到最小仍约 " + llFmtBytes(r.dataUrl.length) + "，若显示异常请换一张更小的图");
            } else if (result.ok) {
                toast("壁纸已保存到文件，重启后会自动恢复");
            }
            if (llModeAdviceRefresh) llModeAdviceRefresh();
        }).catch(function (e) {
            toast("读取失败：" + llErrText(e));
        }).finally(function () {
            chooseBtn.disabled = false;
            chooseBtn.textContent = "选择图片";
            pick.value = "";
        });
    });
    row.appendChild(chooseBtn);
    row.appendChild(removeBtn);
    row.appendChild(fileName);
    row.appendChild(pick);
    block.appendChild(row);

    /* 壁纸亮度和明暗主题不搭时给一句提示（#7） */
    const advice = document.createElement("div");
    advice.className = "liuli-wp-advice";
    advice.hidden = true;
    block.appendChild(advice);
    llModeAdviceRefresh = function () { return llCheckModeAdvice(advice); };
    llModeAdviceRefresh();

    /* ── 适应模式 ── */
    const fitRow = document.createElement("div");
    fitRow.className = "liuli-wp-fit";
    const fitLabel = document.createElement("span");
    fitLabel.textContent = "适应模式";
    const fitSeg = document.createElement("div");
    fitSeg.className = "liuli-seg";
    fitRow.appendChild(fitLabel);
    fitRow.appendChild(fitSeg);
    block.appendChild(fitRow);
    const fitBtns = {};
    LL_WP_FITS.forEach(function (p) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "liuli-seg__item";
        b.textContent = p[1];
        b.addEventListener("click", function () {
            const st = loadWallpaperState();
            st.fit = p[0];
            llApplyWallpaper(st);
        });
        fitSeg.appendChild(b);
        fitBtns[p[0]] = b;
    });

    /* ── 预览 ── */
    const previewActions = document.createElement("div");
    previewActions.className = "liuli-wp-actions";
    const previewHost = document.createElement("div");
    previewHost.className = "liuli-wp-preview-host";
    const note = document.createElement("div");
    note.className = "liuli-wp-note";
    note.textContent = "选区仅 Cover 模式生效";
    block.appendChild(previewActions);
    block.appendChild(previewHost);
    block.appendChild(note);

    let selectMode = false;
    let selBox = null;
    let drag = null;
    let stage = null;

    const winRatio = llMainViewportRatio;
    const clamp = function (v, a, b) { return Math.min(b, Math.max(a, v)); };
    const cropRatioOf = function (ir) { return ir && ir > 0 ? winRatio() / ir : 1; };

    function windowArea(ir) {
        if (!ir || ir <= 0) return null;
        const wr = winRatio();
        const maxW = Math.min(0.998, ir > wr ? wr / ir : 1);
        const maxH = Math.min(0.998, ir > wr ? 1 : ir / wr);
        return { x: (1 - maxW) / 2, y: (1 - maxH) / 2, w: maxW, h: maxH };
    }
    function createArea(start, p, ratio) {
        const r = Math.max(0.05, Math.min(20, ratio));
        const dx = p.x - start.x, dy = p.y - start.y;
        const dirX = dx >= 0 ? 1 : -1, dirY = dy >= 0 ? 1 : -1;
        const maxW = dirX > 0 ? 1 - start.x : start.x;
        const maxH = dirY > 0 ? 1 - start.y : start.y;
        const w = Math.min(Math.max(Math.abs(dx), Math.abs(dy) * r), maxW, maxH * r);
        const h = w / r;
        return { x: dirX > 0 ? start.x : start.x - w, y: dirY > 0 ? start.y : start.y - h, w: w, h: h };
    }
    function resizeArea(box, corner, p, ratio) {
        const r = Math.max(0.05, Math.min(20, ratio));
        const fx = (corner === "tl" || corner === "bl") ? box.x + box.w : box.x;
        const fy = (corner === "tl" || corner === "tr") ? box.y + box.h : box.y;
        const dirX = (corner === "tr" || corner === "br") ? 1 : -1;
        const dirY = (corner === "bl" || corner === "br") ? 1 : -1;
        const maxW = dirX > 0 ? 1 - fx : fx;
        const maxH = dirY > 0 ? 1 - fy : fy;
        const w = Math.min(Math.max(Math.abs(p.x - fx), Math.abs(p.y - fy) * r), maxW, maxH * r);
        const h = w / r;
        return { x: dirX > 0 ? fx : fx - w, y: dirY > 0 ? fy : fy - h, w: w, h: h };
    }
    function norm(e) {
        if (!stage) return null;
        const r = stage.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) return null;
        return { x: clamp((e.clientX - r.left) / r.width, 0, 1), y: clamp((e.clientY - r.top) / r.height, 0, 1) };
    }

    function cropBoxEl(box, interactive) {
        const el = document.createElement("div");
        el.className = "liuli-wp-crop" + (interactive ? "" : " liuli-wp-crop--static");
        el.style.left = box.x * 100 + "%";
        el.style.top = box.y * 100 + "%";
        el.style.width = box.w * 100 + "%";
        el.style.height = box.h * 100 + "%";
        if (interactive) {
            ["tl", "tr", "bl", "br"].forEach(function (c) {
                const h = document.createElement("span");
                h.className = "liuli-wp-handle liuli-wp-handle--" + c;
                el.appendChild(h);
            });
        }
        return el;
    }

    function paintSelection() {
        if (!stage) return;
        const old = stage.querySelector(".liuli-wp-crop");
        if (old) old.remove();
        if (selBox && selBox.w > 0) stage.appendChild(cropBoxEl(selBox, true));
    }

    function render() {
        const st = loadWallpaperState();
        const fit = st.fit || "cover";
        Object.keys(fitBtns).forEach(function (k) { fitBtns[k].classList.toggle("is-active", k === fit); });
        removeBtn.disabled = !st.src;
        previewActions.innerHTML = "";
        previewHost.innerHTML = "";
        stage = null;
        note.style.display = st.src && fit !== "cover" ? "" : "none";
        if (!st.src) {
            fileName.textContent = "";
            selectMode = false;
            selBox = null;
            drag = null;
            previewHost.style.display = "none";
            previewActions.style.display = "none";
            return;
        }
        previewHost.style.display = "";
        previewActions.style.display = "";
        const ir = getImageRatio(st.src);
        if (!ir) { primeImageRatio(st.src).then(render); }
        const wr = winRatio();
        const width = "min(100%, calc(220px * " + wr + "))";
        const cr = cropRatioOf(ir);

        if (selectMode) {
            const reselect = llBtn("重新选择", "ghost");
            reselect.addEventListener("click", function () { selBox = windowArea(ir); paintSelection(); });
            const done = llBtn("完成选区", "primary");
            done.addEventListener("click", function () {
                if (selBox && selBox.w > 0.04 && selBox.h > 0.04) {
                    const cur = loadWallpaperState();
                    cur.area = normalizeAreaToRatio(selBox, cr);
                    llApplyWallpaper(cur);
                }
                selectMode = false;
                selBox = null;
                render();
            });
            previewActions.appendChild(reselect);
            previewActions.appendChild(done);
        } else {
            const edit = llBtn(st.area ? "编辑选区" : "重新选择", "ghost");
            edit.disabled = fit !== "cover" || !ir;
            edit.addEventListener("click", function () {
                const saved = st.area && st.area.w > 0.04 && st.area.h > 0.04 ? normalizeAreaToRatio(st.area, cr) : null;
                selBox = saved || windowArea(ir);
                selectMode = true;
                render();
            });
            previewActions.appendChild(edit);
            if (st.area) {
                const clear = llBtn("清除选区", "ghost");
                clear.addEventListener("click", function () {
                    const cur = loadWallpaperState();
                    cur.area = null;
                    llApplyWallpaper(cur);
                });
                previewActions.appendChild(clear);
            }
        }

        const full = document.createElement("div");
        full.className = "liuli-wp-full";
        full.style.backgroundImage = "url(\"" + st.src + "\")";

        if (selectMode && ir) {
            stage = document.createElement("div");
            stage.className = "liuli-wp-context is-selecting";
            stage.style.width = width;
            stage.style.aspectRatio = String(ir);
            stage.appendChild(full);
            previewHost.appendChild(stage);
            paintSelection();
            stage.addEventListener("pointerdown", function (e) {
                e.preventDefault();
                const r = stage.getBoundingClientRect();
                const p0 = norm(e);
                if (!p0) return;
                const box = selBox;
                if (box && box.w > 0) {
                    const L = box.x * r.width, T = box.y * r.height;
                    const R = (box.x + box.w) * r.width, B = (box.y + box.h) * r.height;
                    const lx = e.clientX - r.left, ly = e.clientY - r.top;
                    const dL = Math.abs(lx - L), dR = Math.abs(lx - R), dT = Math.abs(ly - T), dB = Math.abs(ly - B);
                    const nearCorner = (dL < 12 || dR < 12) && (dT < 12 || dB < 12);
                    const nearBox = lx >= L - 6 && lx <= R + 6 && ly >= T - 6 && ly <= B + 6;
                    if (nearCorner) {
                        drag = { mode: "resize", box: box, corner: (dT <= dB ? "t" : "b") + (dL <= dR ? "l" : "r") };
                    } else if (nearBox) {
                        drag = { mode: "move", box: box, ox: clamp(p0.x - box.x, 0, box.w), oy: clamp(p0.y - box.y, 0, box.h) };
                    } else {
                        drag = { mode: "create", start: p0, prev: box };
                        selBox = { x: p0.x, y: p0.y, w: 0, h: 0 };
                    }
                } else {
                    drag = { mode: "create", start: p0, prev: box };
                    selBox = { x: p0.x, y: p0.y, w: 0, h: 0 };
                }
                stage.setPointerCapture(e.pointerId);
                paintSelection();
            });
            stage.addEventListener("pointermove", function (e) {
                if (!drag) return;
                const p = norm(e);
                if (!p) return;
                if (drag.mode === "create") selBox = createArea(drag.start, p, cr);
                else if (drag.mode === "resize") selBox = resizeArea(drag.box, drag.corner, p, cr);
                else selBox = { x: clamp(p.x - drag.ox, 0, 1 - drag.box.w), y: clamp(p.y - drag.oy, 0, 1 - drag.box.h), w: drag.box.w, h: drag.box.h };
                paintSelection();
            });
            const up = function () {
                const d = drag;
                drag = null;
                if (d && d.mode === "create" && !(selBox && selBox.w > 0.04 && selBox.h > 0.04)) {
                    selBox = d.prev;
                    paintSelection();
                }
            };
            stage.addEventListener("pointerup", up);
            stage.addEventListener("pointercancel", up);
        } else if (st.area && fit === "cover" && ir) {
            /* 有选区：完整壁纸 + 静态选框（选区外暗化） */
            stage = document.createElement("div");
            stage.className = "liuli-wp-context";
            stage.style.width = width;
            stage.style.aspectRatio = String(ir);
            stage.appendChild(full);
            stage.appendChild(cropBoxEl(normalizeAreaToRatio(st.area, cr), false));
            previewHost.appendChild(stage);
        } else {
            /* 无选区：按窗口比例渲染真实效果 */
            stage = document.createElement("div");
            stage.className = "liuli-wp-stage2";
            stage.style.width = width;
            stage.style.aspectRatio = String(wr);
            const fx = document.createElement("div");
            fx.className = "liuli-wp-effect";
            // #37：比例还没就绪时 bgGeometry() 返回 null，预览这一帧先按 cover 画，
            // 等 primeImageRatio() 回来重渲染，绝不能按 1:1 归一化（那就是拉伸预览）
            const g = bgGeometry(st.area, ir, wr, fit) || { size: "cover", position: "center" };
            fx.style.backgroundImage = "url(\"" + st.src + "\")";
            fx.style.backgroundSize = g.size;
            fx.style.backgroundPosition = g.position;
            stage.appendChild(fx);
            previewHost.appendChild(stage);
        }
    }

    llWpRefresh = render;
    render();
}

/* ════════════════════════════════════════════════════════════
 * 明暗主题（DSH 的日/夜切换）
 *   跟随 QQ / 亮色 / 暗色，存在 localStorage，所有窗口同步。
 *   色板全部由 MCU 按明暗重新派生（同一套壁纸取色）。
 * ════════════════════════════════════════════════════════════ */
function llThemeMode() {
    return "auto";
}
function llIsDark() {
    return document.body.classList.contains("q-theme-tokens-dark")
        || document.body.getAttribute("q-theme") === "dark";
}
function llApplyMode() {
    delete document.body.dataset.liuliMode;
    document.body.dataset.liuliDark = llIsDark() ? "1" : "0";
    llApplyNameShadow();
    window.__liuliPaletteApplied = false;
    return applyDynamicPalette();
}
try {
    window.addEventListener("storage", function (e) {
        if (shouldSkipTheme()) return;
        if (e.key === LL_MATERIAL_KEY || e.key === null) llApplyMaterial();
        if (LL_PIN_KEYS.includes(e.key) || e.key === null) llApplyPinGroups();
        if (e.key === LL_INPUT_LAYOUT_KEY || e.key === null) llApplyInputLayout();
        if (LL_CHAT_EXTRA_KEYS.includes(e.key) || e.key === null) llApplyChatExtras();
        if (e.key === LL_BUBBLE_SIZE_KEY || e.key === null) llApplyBubbleSize();
        if (e.key === LL_AVATAR_KEY || e.key === LL_CHAT_STYLE_KEY || e.key === LL_HIDE_IMAGE_NAMES_KEY || e.key === LL_SCROLL_TIME_KEY || e.key === LL_SELF_TEXT_ALIGN_KEY || e.key === null) llApplyChatStyle();
        if (e.key === "liuli-chat-backdrop" || e.key === null) llApplyChatBackdrop();
        // 配色（颜色角色）在别的窗口改了：重新派生一次色板
        if (e.key === ROLE_KEY || e.key === LL_COLOR_SOURCE_KEY) { window.__liuliPaletteApplied = false; applyDynamicPalette(); }
    });
} catch (e) {}
try {
    new MutationObserver(function () {
        if (shouldSkipTheme()) return;
        const d = llIsDark() ? "1" : "0";
        if (document.body.dataset.liuliDark !== d) llApplyMode();
    }).observe(document.body, { attributes: true, attributeFilter: ["q-theme", "class"] });
} catch (e) {}

/* ---------- 壁纸亮度 → 明暗主题建议（#7） ----------
 * 会话列表、侧栏这些玻璃层是「亚克力 × 不透明度 + 压暗后的壁纸 × (1 - 不透明度)」，
 * 文字就压在这层混合色上。亮色主题配暗壁纸时混出来是灰的，深色字看不清；反过来同理。
 * 这里按壁纸平均亮度、两种模式各自的「壁纸遮罩浓度 + 遮罩颜色」和「不透明度」
 * 估算两种主题下的文字对比度，
 * 当前主题低于 4.5:1、另一种明显更好（≥1.5 倍）时提示切换。只提示，不自动改。 */
const LL_WP_ADVICE_KEY = "liuli-wp-advice-dismissed";
let llModeAdviceRefresh = null;
const llSrgbToY = s => (s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4));
const llYToSrgb = y => (y <= 0.0031308 ? y * 12.92 : 1.055 * Math.pow(y, 1 / 2.4) - 0.055);
const llLstarToY = l => (l > 8 ? Math.pow((l + 16) / 116, 3) : l / 903.3);

function llWallpaperFingerprint(src) {
    return src ? src.length + ":" + src.slice(-48) : "";
}

/* 壁纸平均相对亮度（0~1），缩到 48×48 采样 */
async function llWallpaperLuma(src) {
    const img = await llDecodeImage(src);
    const n = 48;
    const c = document.createElement("canvas");
    c.width = n; c.height = n;
    const ctx = c.getContext("2d");
    ctx.drawImage(img, 0, 0, n, n);
    const px = ctx.getImageData(0, 0, n, n).data;
    let sum = 0, cnt = 0;
    for (let i = 0; i < px.length; i += 4) {
        if (px[i + 3] < 128) continue;
        sum += 0.2126 * llSrgbToY(px[i] / 255) + 0.7152 * llSrgbToY(px[i + 1] / 255) + 0.0722 * llSrgbToY(px[i + 2] / 255);
        cnt++;
    }
    return cnt ? sum / cnt : 0.5;
}

/* 估算某种主题下玻璃层上正文的对比度。混合按 sRGB 做（和浏览器合成一致）；
 * 玻璃 / 正文的明度取 M3 的 surface（亮 94 / 暗 12）和 onSurface（亮 10 / 暗 90）。
 * dim / veil 是「目标模式」自己的那一份（需求 A.5）：
 *   veil = "light" → 遮罩取 L*98 的纸白；veil = "dark" → 遮罩取黑。 */
function llModeContrast(wallY, dim, opacity, dark, veil) {
    const veilSrgb = veil === "light" ? llYToSrgb(llLstarToY(98)) : 0;
    const wall = llYToSrgb(wallY) * (1 - dim) + veilSrgb * dim;
    const glass = llYToSrgb(llLstarToY(dark ? 12 : 94));
    const bgY = llSrgbToY(glass * opacity + wall * (1 - opacity));
    const textY = llLstarToY(dark ? 90 : 10);
    return (Math.max(bgY, textY) + 0.05) / (Math.min(bgY, textY) + 0.05);
}

async function llCheckModeAdvice(box) {
    box.hidden = true;
    box.textContent = "";
    let src = null;
    try { const st = loadWallpaperState(); src = st && st.src; } catch (e) {}
    if (!src) return null;
    const fp = llWallpaperFingerprint(src);
    const dark = llIsDark();
    try { if (localStorage.getItem(LL_WP_ADVICE_KEY) === fp + "|" + (dark ? "dark" : "light")) return null; } catch (e) {}
    let y;
    try { y = await llWallpaperLuma(src); } catch (e) { return null; }
    // 两种模式各按自己的遮罩浓度 / 遮罩颜色估（body 上只有当前模式那一份，所以取配置）
    const cfg = llModeCfg || DEFAULT_SETTINGS;
    const op = Number(cfg.opacity);
    const o = isFinite(op) ? op : 0.5;
    const cur = llModeContrast(y, llDimFor(cfg, dark), o, dark, llVeilFor(cfg, dark));
    const alt = llModeContrast(y, llDimFor(cfg, !dark), o, !dark, llVeilFor(cfg, !dark));
    const result = { luma: y, current: cur, other: alt, advise: cur < 4.5 && alt >= cur * 1.5 };
    if (!result.advise) return result;

    const msg = document.createElement("div");
    msg.className = "liuli-wp-advice__text";
    msg.textContent = (dark ? "这张壁纸偏亮，暗色主题下的浅色文字不够清楚" : "这张壁纸偏暗，亮色主题下的深色文字不够清楚")
        + "（估算对比度 " + cur.toFixed(1) + ":1），可在 QQ 外观设置切换明暗或调高壁纸遮罩";
    const acts = document.createElement("div");
    acts.className = "liuli-wp-actions";
    const keep = llBtn("知道了", "ghost");
    keep.addEventListener("click", function () {
        try { localStorage.setItem(LL_WP_ADVICE_KEY, fp + "|" + (dark ? "dark" : "light")); } catch (err) {}
        box.hidden = true;
    });
    acts.appendChild(keep);
    box.appendChild(msg);
    box.appendChild(acts);
    box.hidden = false;
    return result;
}
window.__liuliModeAdvice = function () {
    // 调试入口：返回当前壁纸在两种主题下的估算对比度
    const box = document.createElement("div");
    return llCheckModeAdvice(box).then(function (r) { return r && { luma: +r.luma.toFixed(3), current: +r.current.toFixed(2), other: +r.other.toFixed(2), advise: r.advise }; });
};

function llMaterialMode() {
    try {
        return localStorage.getItem(LL_MATERIAL_KEY) === "liquid-glass" ? "liquid-glass" : "classic";
    } catch (e) { return "classic"; }
}

function llApplyMaterial(root = embeddedPanel || document) {
    const mode = llMaterialMode();
    const liquid = mode === "liquid-glass";
    document.body.toggleAttribute("data-liuli-liquid-glass", liquid);
    llApplySelectionStrength(root);
    for (const button of root.querySelectorAll("[data-liuli-material-option]")) {
        const selected = button.dataset.liuliMaterialOption === mode;
        button.classList.toggle("is-active", selected);
        button.setAttribute("aria-pressed", String(selected));
    }
    const glow = root.querySelector("[data-liuli-glow-field]");
    if (glow) {
        const label = liquid ? "光泽强弱" : GLOW_FIELD.label;
        glow.querySelector(".liuli-field__label").textContent = label;
        glow.querySelector("input").setAttribute("aria-label", label);
        glow.querySelector(".liuli-field__hint").textContent = liquid ? "玻璃表面的反光与边缘高光" : GLOW_FIELD.hint;
    }
}

function llSetHidden(el, hidden) {
    if (hidden && el.contains(document.activeElement)) {
        try { document.activeElement.blur(); } catch (e) {}
    }
    if (el.hidden !== hidden) el.hidden = hidden;
}

function llApplyChatStyle(root = embeddedPanel || document) {
    const body = document.body;
    const saved = localStorage.getItem(LL_CHAT_STYLE_KEY);
    const savedStyle = LL_CHAT_STYLES.some(([value]) => value === saved) ? saved : "tg";
    const style = isNativeBubbleRoute() ? "classic" : savedStyle;
    if (body.dataset.liuliChatStyle !== style) {
        const previous = body.dataset.liuliChatStyle;
        body.dataset.liuliChatStyle = style;
        if (previous) {
            liuliMessagePass();
            window.__liuliMsgObs?.takeRecords();
        }
    }
    const position = localStorage.getItem(LL_AVATAR_KEY) === "top" ? "top" : "bottom";
    if (body.dataset.liuliAvatarPosition !== position) {
        body.dataset.liuliAvatarPosition = position;
        if (window.__liuliStickInstalled) scheduleStick();
    }
    for (const button of root.querySelectorAll("[data-liuli-avatar-option]")) {
        const active = button.dataset.liuliAvatarOption === position;
        button.classList.toggle("is-active", active);
        button.setAttribute("aria-pressed", String(active));
    }
    llApplyNameShadow(root);
    llApplyScrollTime(root);
    llApplySelfTextAlign(root);
    const hideImageNames = localStorage.getItem(LL_HIDE_IMAGE_NAMES_KEY) === "1";
    if (body.hasAttribute("data-liuli-hide-image-names") !== hideImageNames) {
        body.toggleAttribute("data-liuli-hide-image-names", hideImageNames);
        liuliMessagePass();
    }
    for (const button of root.querySelectorAll("[data-liuli-hide-image-names-option]")) {
        const selected = (button.dataset.liuliHideImageNamesOption === "1") === hideImageNames;
        button.classList.toggle("is-active", selected);
        button.setAttribute("aria-pressed", String(selected));
    }
    for (const button of root.querySelectorAll("[data-liuli-chat-style-option]")) {
        const selected = button.dataset.liuliChatStyleOption === savedStyle;
        button.classList.toggle("is-active", selected);
        button.setAttribute("aria-pressed", String(selected));
    }
    for (const el of root.querySelectorAll("[data-liuli-only-chat]")) {
        llSetHidden(el, !el.dataset.liuliOnlyChat.split(" ").includes(savedStyle));
    }
}

function llChatBackdrop() {
    try {
        const raw = localStorage.getItem("liuli-chat-backdrop");
        if (raw) return JSON.parse(raw);
    } catch (error) { console.warn("[liuli] 独立聊天背景配置读取失败", error); }
    return { opacity: 0.10, blur: 0 };
}

function buildSliderField({ label, min, max, step, hint }) {
    const field = document.createElement("div");
    field.className = "liuli-field";
    const row = document.createElement("div");
    row.className = "liuli-field__row";
    const name = document.createElement("div");
    name.className = "liuli-field__label";
    name.textContent = label;
    const value = document.createElement("div");
    value.className = "liuli-field__value";
    row.append(name, value);

    const slider = document.createElement("input");
    slider.type = "range";
    slider.className = "liuli-slider";
    slider.min = min;
    slider.max = max;
    slider.step = step;
    slider.setAttribute("aria-label", label);
    field.append(row, slider);

    if (hint) {
        const description = document.createElement("div");
        description.className = "liuli-field__hint";
        description.textContent = hint;
        field.appendChild(description);
    }
    return { field, slider, value };
}

function llApplyChatBackdrop(root = embeddedPanel || document) {
    const value = llChatBackdrop();
    document.body.style.setProperty("--ll-chat-overlay-opacity", String(value.opacity));
    document.body.style.setProperty("--ll-chat-overlay-blur", value.blur ? "blur(" + value.blur + "px)" : "none");
    for (const input of root.querySelectorAll("[data-liuli-chat-backdrop]")) {
        const key = input.dataset.liuliChatBackdrop;
        input.value = value[key];
        input.style.setProperty("--liuli-pct", (Number(input.value) / Number(input.max)) * 100 + "%");
        const output = input.closest(".liuli-field").querySelector(".liuli-field__value");
        output.textContent = key === "blur" ? value[key] + "px" : Math.round(value[key] * 100) + "%";
    }
}

function buildChatBackdropControls(host) {
    const title = document.createElement("div");
    title.className = "liuli-panel__group";
    title.textContent = "独立聊天背景";
    host.appendChild(title);
    for (const [key, label, max, step] of [
        ["opacity", "亚克力遮罩浓度", 1, 0.01], ["blur", "背景模糊", 40, 1]
    ]) {
        const { field, slider: input } = buildSliderField({ label, min: 0, max, step });
        input.dataset.liuliChatBackdrop = key;
        input.addEventListener("input", () => {
            const value = llChatBackdrop();
            value[key] = Number(input.value);
            llLocalAppearance("liuli-chat-backdrop", JSON.stringify(value));
            llApplyChatBackdrop(host);
        });
        input.addEventListener("change", () => {
            void llPersistAppearance("liuli-chat-backdrop", JSON.stringify(llChatBackdrop()));
        });
        host.appendChild(field);
    }
    llApplyChatBackdrop(host);
}

const LL_BUBBLE_SIZE_FIELDS = [
    { key: "scale", label: "气泡大小", min: 80, max: 140, hint: "调整 TG 普通气泡留白。" },
    { key: "width", label: "气泡最大宽度", min: 40, max: 100, hint: "限制 TG 纯文字气泡宽度。100% 使用原有宽度上限。" }
];

function llBubbleSize() {
    try {
        const raw = localStorage.getItem(LL_BUBBLE_SIZE_KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
        }
    } catch (e) {}
    return { scale: 100, width: 100 };
}

function llApplyBubbleSize(root = embeddedPanel || document) {
    const { scale, width } = llBubbleSize();
    const body = document.body;
    body.style.setProperty("--ll-bubble-scale", String(scale / 100));
    body.style.setProperty("--ll-bubble-width-limit", width + "cqi");
    body.toggleAttribute("data-liuli-limit-bubble-width", width < 100);
    for (const slider of root.querySelectorAll("[data-liuli-bubble-size]")) {
        const value = slider.dataset.liuliBubbleSize === "scale" ? scale : width;
        slider.value = value;
        slider.style.setProperty("--liuli-pct", (value - slider.min) / (slider.max - slider.min) * 100 + "%");
        slider.closest(".liuli-field").querySelector(".liuli-field__value").textContent = value + "%";
    }
}

function buildBubbleSizeControls(host) {
    for (const options of LL_BUBBLE_SIZE_FIELDS) {
        const { field, slider } = buildSliderField({ ...options, step: 1 });
        field.dataset.liuliOnlyChat = "tg";
        slider.dataset.liuliBubbleSize = options.key;
        slider.addEventListener("input", () => {
            const sizes = llBubbleSize();
            sizes[options.key] = Number(slider.value);
            llLocalAppearance(LL_BUBBLE_SIZE_KEY, JSON.stringify(sizes));
            llApplyBubbleSize(host);
        });
        slider.addEventListener("change", () => {
            void llPersistAppearance(LL_BUBBLE_SIZE_KEY, JSON.stringify(llBubbleSize()));
        });
        host.appendChild(field);
    }
    llApplyBubbleSize(host);
}

function buildAppearanceChoice(host, title, options, attribute, key, apply) {
    const row = document.createElement("div");
    row.className = "liuli-wp-fit";
    const label = document.createElement("span");
    label.textContent = title;
    const controls = document.createElement("div");
    controls.className = "liuli-seg";
    controls.setAttribute("role", "group");
    controls.setAttribute("aria-label", label.textContent);
    for (const [mode, text] of options) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "liuli-seg__item";
        button.textContent = text;
        button.dataset[attribute] = mode;
        button.addEventListener("click", () => {
            void llPersistAppearance(key, mode);
            apply();
        });
        controls.appendChild(button);
    }
    row.append(label, controls);
    host.appendChild(row);
}

/* ════════════════════════════════════════════════════════════
 * 诊断（契约 3.5）：设置页「诊断」小节
 * ------------------------------------------------------------
 * 放在「恢复默认」之前。导出流程：
 *   collectDiagnostics(opts) → window.liuli_api.diagExport(payload)
 *   → 展示主进程返回的最终路径；失败 toast + 审计，不静默。
 * preload / main 侧的 diagExport 由另一位同事实现（契约 3.1），
 * 这里在接口不存在时给明确提示，方便判断是不是装到了旧版。
 * ════════════════════════════════════════════════════════════ */
function buildDiagSection(host) {
    const block = document.createElement("div");
    block.className = "liuli-wp-block liuli-diag";
    host.appendChild(block);

    const title = document.createElement("div");
    title.className = "liuli-wp-title";
    title.textContent = "诊断";
    block.appendChild(title);

    const desc = document.createElement("div");
    desc.className = "liuli-diag-desc";
    desc.textContent = "把环境、插件状态、日志、UI/壁纸状态打成 zip（不含聊天记录；设置页截图默认包含）。遇到「启动报错」「换了壁纸不显示」「设置页像原生控件」时，导出这个包发给开发者即可。";
    block.appendChild(desc);

    const reloadButton = llBtn("重新加载主题样式", "ghost");
    const reloadStatus = document.createElement("div");
    reloadStatus.className = "liuli-diag-hint";
    reloadStatus.textContent = "重新读取所有已打开窗口的主题 CSS。主进程、preload 和脚本改动需重启 QQ。";
    reloadButton.addEventListener("click", async () => {
        const api = window.liuli_api;
        if (!api || typeof api.reloadStyles !== "function") {
            reloadStatus.textContent = "请完全重启 QQ 一次以启用样式重载接口。";
            return;
        }
        reloadButton.disabled = true;
        reloadStatus.textContent = "正在重新加载主题样式…";
        try {
            const result = await api.reloadStyles();
            reloadStatus.textContent = result.failed
                ? "已更新 " + result.loaded + " 个窗口，" + result.failed + " 个窗口失败，请查看日志。"
                : "已重新加载 " + result.loaded + " 个窗口的主题样式。";
        } catch (error) {
            reloadStatus.textContent = "加载失败：" + error.message;
        } finally {
            reloadButton.disabled = false;
        }
    });
    block.append(reloadButton, reloadStatus);

    const checkRow = document.createElement("label");
    checkRow.className = "liuli-diag-check";
    const shots = document.createElement("input");
    shots.type = "checkbox";
    shots.checked = false;                       // 默认不勾：可能含当前聊天画面
    const shotsText = document.createElement("span");
    shotsText.textContent = "包含聊天窗口截图（可能包含当前聊天画面）";
    checkRow.appendChild(shots);
    checkRow.appendChild(shotsText);
    block.appendChild(checkRow);

    const shotsHint = document.createElement("div");
    shotsHint.className = "liuli-diag-hint";
    shotsHint.textContent = "设置页截图默认包含（不含聊天内容）；聊天窗口与壁纸缩略图只在勾选后采集。";
    block.appendChild(shotsHint);

    const actions = document.createElement("div");
    actions.className = "liuli-wp-actions";
    const exportBtn = llBtn("导出诊断包", "primary");
    const openBtn = llBtn("打开文件夹", "ghost");
    openBtn.disabled = true;
    actions.appendChild(exportBtn);
    actions.appendChild(openBtn);
    block.appendChild(actions);

    const status = document.createElement("div");
    status.className = "liuli-diag-status";
    status.textContent = "状态：就绪";
    block.appendChild(status);

    const errRow = document.createElement("div");
    errRow.className = "liuli-diag-errors";
    const errCount = document.createElement("span");
    errCount.textContent = "最近错误：0 条";
    const errToggle = document.createElement("button");
    errToggle.type = "button";
    errToggle.className = "liuli-diag-link";
    errToggle.textContent = "查看";
    errRow.appendChild(errCount);
    errRow.appendChild(errToggle);
    block.appendChild(errRow);

    const errList = document.createElement("div");
    errList.className = "liuli-diag-errlist";
    block.appendChild(errList);

    let lastPath = "";
    let busy = false;

    const setStatus = function (text, level) {
        status.textContent = "状态：" + text;
        status.classList.toggle("is-ok", level === "ok");
        status.classList.toggle("is-bad", level === "bad");
    };

    const renderErrorList = function () {
        errList.innerHTML = "";
        const list = getErrors().slice(-10).reverse();
        if (!list.length) {
            const empty = document.createElement("div");
            empty.className = "liuli-diag-err";
            empty.textContent = "本次启动没有捕获到错误。";
            errList.appendChild(empty);
            return;
        }
        list.forEach(function (e) {
            const item = document.createElement("div");
            item.className = "liuli-diag-err";
            const head = document.createElement("div");
            head.className = "liuli-diag-err__head";
            head.textContent = (e.t || "") + " · " + (e.level || "error") + " · " + (e.scope || "");
            const msg = document.createElement("div");
            msg.className = "liuli-diag-err__msg";
            msg.textContent = String(e.msg || "");
            item.appendChild(head);
            item.appendChild(msg);
            errList.appendChild(item);
        });
    };

    const refreshErrors = function () {
        errCount.textContent = "最近错误：" + getErrorCount() + " 条";
        if (errList.classList.contains("is-open")) renderErrorList();
    };
    refreshErrors();
    setInterval(refreshErrors, 3000);

    errToggle.addEventListener("click", function () {
        const open = errList.classList.toggle("is-open");
        errToggle.textContent = open ? "收起" : "查看";
        if (open) renderErrorList();
    });

    exportBtn.addEventListener("click", async function () {
        if (busy) return;
        busy = true;
        exportBtn.disabled = true;
        openBtn.disabled = true;
        const oldLabel = exportBtn.textContent;
        exportBtn.textContent = "正在收集…";
        setStatus("正在收集…");
        const started = Date.now();
        const opts = { screenshots: !!shots.checked };
        try {
            const snap = await collectDiagnostics({
                files: true, quota: true, wallpaperDecode: true, defaultWallpaper: true
            });
            const payload = buildExportPayload(opts, snap);
            const api = window.liuli_api;
            if (!api || typeof api.diagExport !== "function") {
                throw new Error("主进程接口不可用：window.liuli_api.diagExport 不存在（preload 未更新到 1.3.0）");
            }
            const res = await api.diagExport(payload);
            if (!res || !res.ok) throw new Error((res && res.error) || "主进程返回失败");
            lastPath = res.path || "";
            setStatus("已导出到 " + (lastPath || "(未返回路径)")
                + (res.copiedTo ? "，已复制到 " + res.copiedTo : "")
                + (res.size ? "（" + llFmtBytes(res.size) + "）" : ""), "ok");
            openBtn.disabled = !lastPath;
            toast("诊断包已导出：" + (lastPath || ""));
            auditWallpaper("diag-export", {
                ok: true, path: lastPath, copiedTo: res.copiedTo || "",
                size: Number(res.size) || 0, ms: Date.now() - started, screenshots: opts.screenshots
            });
        } catch (e) {
            const msg = llErrText(e);
            setStatus("失败：" + msg, "bad");
            toast("导出失败：" + msg);
            auditWallpaper("diag-export", {
                ok: false, error: msg, ms: Date.now() - started, screenshots: opts.screenshots
            });
        } finally {
            busy = false;
            exportBtn.disabled = false;
            exportBtn.textContent = oldLabel;
        }
    });

    openBtn.addEventListener("click", async function () {
        if (!lastPath) return;
        try {
            const api = window.liuli_api;
            if (!api || typeof api.diagOpenPath !== "function") {
                throw new Error("主进程接口不可用：window.liuli_api.diagOpenPath 不存在（preload 未更新到 1.3.0）");
            }
            const ok = await api.diagOpenPath(lastPath);
            if (!ok) throw new Error("系统没有打开该路径");
        } catch (e) {
            toast("打开文件夹失败：" + llErrText(e));
        }
    });
}

/* 「遮罩颜色」分段按钮（需求 A.4）：亮 | 暗，写进 veilLight / veilDark。
 * 值存在面板的 settings 对象上，和滑条一样走 saveSettings + applySettings 广播。 */
function buildVeilRow(veilKey, settings) {
    const row = document.createElement("div");
    row.className = "liuli-wp-fit liuli-mode-row liuli-veil-row";
    const label = document.createElement("span");
    label.textContent = "遮罩颜色";
    const seg = document.createElement("div");
    seg.className = "liuli-seg";
    row.appendChild(label);
    row.appendChild(seg);
    const btns = {};
    [["light", "亮"], ["dark", "暗"]].forEach(function (p) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "liuli-seg__item";
        b.textContent = p[1];
        b.addEventListener("click", function () {
            settings[veilKey] = p[0];
            saveSettings(settings);
            applySettings(settings);
            refresh();
        });
        seg.appendChild(b);
        btns[p[0]] = b;
    });
    function refresh() {
        const v = settings[veilKey] === "dark" ? "dark" : "light";
        Object.keys(btns).forEach(function (k) { btns[k].classList.toggle("is-active", k === v); });
    }
    refresh();
    // 别的窗口改了配置：跟随刷新选中项，并让面板的 settings 跟配置一致
    llVeilSegRefreshers.push(function (cfg) {
        const v = cfg && cfg[veilKey] === "dark" ? "dark" : "light";
        settings[veilKey] = v;
        refresh();
    });
    return row;
}

/* ════════════════════════════════════════════════════════════
 * 设置页顶部页签（需求 A）
 * ------------------------------------------------------------
 * 每个页签一个 div.liuli-tabpage，原有分组原样移进对应页；
 * 不显示的页只加 hidden（display: none），**不销毁 DOM**，原因：
 *   1. 材质与遮罩滑条按 FIELDS 的顺序同步，独立聊天背景另用自己的配置；
 *   2. 「遮罩颜色」分段按钮的刷新登记表 llVeilSegRefreshers 拿的是节点引用，
 *      节点一旦被移出文档就再也刷不到。
 * 选中的页签存 localStorage("liuli-settings-tab")，无效值回到第一页（外观）。
 * ════════════════════════════════════════════════════════════ */
const LL_TAB_KEY = "liuli-settings-tab";
const LL_TABS = [
    { key: "look", label: "外观" },
    { key: "wallpaper", label: "壁纸" },
    { key: "color", label: "配色" },
    { key: "layout", label: "布局" },
    { key: "text", label: "文字" },
    { key: "diag", label: "诊断" }
];

/* 上次打开的页签；不认识的值回到第一页（外观） */
function llSavedTab() {
    try {
        const v = localStorage.getItem(LL_TAB_KEY);
        return LL_TABS.some(function (t) { return t.key === v; }) ? v : LL_TABS[0].key;
    } catch (e) { return LL_TABS[0].key; }
}

/* 建页签栏 + 页容器，返回 { bar, pages, show }。
 * 嵌入页（#liuli-embedded）和任何另一个宿主（浮动面板）都走这一个函数：
 * container 是挂载点，groups 默认用 LL_TABS；pages 是 key → 容器，
 * 调用方把原有分组 append 进去即可。 */
function llBuildTabs(container, groups) {
    const list = (Array.isArray(groups) && groups.length) ? groups : LL_TABS;
    const bar = document.createElement("div");
    bar.className = "liuli-seg liuli-tabs";       // 复用 .liuli-seg / .liuli-seg__item 的分段按钮样式
    bar.setAttribute("role", "tablist");
    bar.setAttribute("aria-label", "琉璃设置分区");
    container.appendChild(bar);
    const btns = {};
    const pages = {};
    function show(key) {
        if (!pages[key]) key = list[0].key;
        Object.keys(pages).forEach(function (k) {
            const on = k === key;
            pages[k].classList.toggle("is-active", on);
            pages[k].hidden = !on;                 // 只隐藏，不销毁（见上面的原因）
        });
        Object.keys(btns).forEach(function (k) {
            const on = k === key;
            btns[k].classList.toggle("is-active", on);
            btns[k].setAttribute("aria-selected", on ? "true" : "false");
            btns[k].tabIndex = on ? 0 : -1;
        });
        try { localStorage.setItem(LL_TAB_KEY, key); } catch (e) {}
    }
    list.forEach(function (t) {
        const b = document.createElement("button");
        b.type = "button";
        b.className = "liuli-seg__item";
        b.textContent = t.label;
        b.dataset.tab = t.key;
        b.setAttribute("role", "tab");
        b.addEventListener("click", function () { show(t.key); });
        bar.appendChild(b);
        btns[t.key] = b;
    });
    list.forEach(function (t) {
        const p = document.createElement("div");
        p.className = "liuli-tabpage";
        p.dataset.tab = t.key;
        p.setAttribute("role", "tabpanel");
        p.hidden = true;
        container.appendChild(p);
        pages[t.key] = p;
    });
    show(llSavedTab());
    return { bar: bar, pages: pages, show: show };
}

function llApplyInputLayout(root = embeddedPanel || document) {
    const body = document.body;
    const savedLayout = localStorage.getItem(LL_INPUT_LAYOUT_KEY);
    const inputLayout = LL_INPUT_LAYOUTS.some(([value]) => value === savedLayout) ? savedLayout : "tg";
    const native = inputLayout === "native";
    const changed = body.dataset.liuliInputLayout !== inputLayout;
    body.dataset.liuliInputLayout = inputLayout;
    if (changed) {
        if (inputLayout !== "telegram") llClearExpressionPanelShift();
        if (native) {
            mountInputBar();
            applyBar();
        } else if (document.getElementById("liuli-input-overlay") || document.querySelector(".chat-input-area")) {
            mountInputBar();
        }
    }
    for (const button of root.querySelectorAll("[data-liuli-input-layout-option]")) {
        const active = button.dataset.liuliInputLayoutOption === inputLayout;
        button.classList.toggle("is-active", active);
        button.setAttribute("aria-pressed", String(active));
    }
    for (const el of root.querySelectorAll("[data-liuli-only-input]")) {
        llSetHidden(el, !el.dataset.liuliOnlyInput.split(" ").includes(inputLayout));
    }
}

let llPinGroupsInContactRoute;
function llPinGroupsRoute() {
    return document.body.dataset.liuliScope === "main" || location.hash === "#/chat";
}

function llApplyPinGroups(root = embeddedPanel || document) {
    const group = localStorage.getItem(LL_PIN_GROUP_KEY) === "1";
    const color = localStorage.getItem(LL_PIN_COLOR_KEY) === "1";
    const collapsed = localStorage.getItem(LL_PIN_COLLAPSED_KEY) === "1";
    llPinGroupsInContactRoute = llPinGroupsRoute();
    window.__liuliPinGroups.apply({
        group: group && llPinGroupsInContactRoute,
        color,
        collapsed,
        onToggleCollapsed(next) {
            void llPersistAppearance(LL_PIN_COLLAPSED_KEY, next ? "1" : "0");
            llApplyPinGroups();
        }
    });
    for (const button of root.querySelectorAll("[data-liuli-pin-group-option], [data-liuli-pin-color-option]")) {
        const isGroup = button.hasAttribute("data-liuli-pin-group-option");
        const value = isGroup ? button.dataset.liuliPinGroupOption : button.dataset.liuliPinColorOption;
        const active = (value === "1") === (isGroup ? group : color);
        button.disabled = !isGroup && !group;
        button.classList.toggle("is-active", active);
        button.setAttribute("aria-pressed", String(active));
    }
    for (const el of root.querySelectorAll("[data-liuli-only-pin-group]")) {
        llSetHidden(el, !group);
    }
}

function llApplySelectionStrength(root = embeddedPanel || document) {
    const value = Number(localStorage.getItem(LL_SELECTION_STRENGTH_KEY) ?? 100);
    const body = document.body;
    const alpha = value / 100;
    body.style.setProperty("--ll-selection-alpha", alpha);
    let softened = false;
    if (value < 100) {
        const style = getComputedStyle(body);
        const base = style.getPropertyValue("--ll-selection-role-bg").trim() ||
            style.getPropertyValue("--ll-primary-container").trim();
        const ink = style.getPropertyValue("--ll-selection-role-ink").trim() ||
            style.getPropertyValue("--ll-on-primary-container").trim();
        if (/^#[0-9a-f]{6}$/i.test(base) && /^#[0-9a-f]{6}$/i.test(ink)) {
            // 仅用预览底面估算字色。选中伪元素仍用原色，由透明度露出各自的列表背景。
            const acrylic = style.getPropertyValue("--ll-acrylic").split(",").map(Number);
            const luminance = channels => {
                const [r, g, b] = channels.map(channel => llSrgbToY(channel / 255));
                return 0.2126 * r + 0.7152 * g + 0.0722 * b;
            };
            const bgY = luminance(rgbTriplet(base).split(", ").map((channel, i) =>
                Number(channel) * alpha + acrylic[i] * (1 - alpha)));
            const inkY = luminance(rgbTriplet(ink).split(", ").map(Number));
            const contrast = (Math.max(inkY, bgY) + 0.05) / (Math.min(inkY, bgY) + 0.05);
            const useRoleInk = contrast >= 4.5;
            const darkInk = useRoleInk ? inkY < bgY : bgY > 0.179;
            body.style.setProperty("--ll-selection-ink", useRoleInk ? ink : (darkInk ? "#000000" : "#FFFFFF"));
            body.style.setProperty("--ll-selection-halo", darkInk ? "#FFFFFF" : "#000000");
            softened = true;
        }
    }
    body.toggleAttribute("data-liuli-soft-selection", softened);
    const slider = root.querySelector("[data-liuli-selection-slider]");
    if (slider) {
        slider.value = value;
        slider.style.setProperty("--liuli-pct", ((value - 15) / 85) * 100 + "%");
        slider.closest(".liuli-field").querySelector(".liuli-field__value").textContent = value + "%";
    }
}

function buildSelectionStrengthControl(host) {
    const { field, slider } = buildSliderField({
        label: "选中底色不透明度", min: 15, max: 100, step: 1,
        hint: "降低不透明度会透出列表背景，文字与头像保持清晰。"
    });
    slider.dataset.liuliSelectionSlider = "";
    slider.addEventListener("input", () => {
        llLocalAppearance(LL_SELECTION_STRENGTH_KEY, slider.value);
        llApplySelectionStrength(host);
    });
    slider.addEventListener("change", () => {
        void llPersistAppearance(LL_SELECTION_STRENGTH_KEY, slider.value);
    });
    host.appendChild(field);
}

function llApplyScrollTime(root = embeddedPanel || document) {
    const enabled = localStorage.getItem(LL_SCROLL_TIME_KEY) === "1";
    if (!shouldSkipTheme()) setScrollTimeEnabled(enabled, llMsgRecordOf);
    for (const button of root.querySelectorAll("[data-liuli-scroll-time-option]")) {
        const active = (button.dataset.liuliScrollTimeOption === "1") === enabled;
        button.classList.toggle("is-active", active);
        button.setAttribute("aria-pressed", String(active));
    }
}

function llApplySelfTextAlign(root = embeddedPanel || document) {
    const align = localStorage.getItem(LL_SELF_TEXT_ALIGN_KEY) === "right" ? "right" : "left";
    const body = document.body;
    if (body.dataset.liuliSelfTextAlign !== align) body.dataset.liuliSelfTextAlign = align;
    for (const button of root.querySelectorAll("[data-liuli-self-text-align-option]")) {
        const active = button.dataset.liuliSelfTextAlignOption === align;
        button.classList.toggle("is-active", active);
        button.setAttribute("aria-pressed", String(active));
    }
}

let llSidePaneMotion = null;
function llInstallMainMotions() {
    if (shouldSkipTheme() || document.body.dataset.liuliScope !== "main") return;
    if (!window.__liuliSidePaneMotion) {
        llSidePaneMotion = installSidePaneMotion({ readContactType });
    }
    if (!window.__liuliSwitchMotion) {
        installSwitchMotion({
            motion,
            readMessageRecord: llMsgRecordOf,
            sidePaneMotion: llSidePaneMotion || window.__liuliSidePaneMotion
        });
    }
}

function llApplyChatExtras(root = embeddedPanel || document) {
    llApplySelectionStrength(root);
    llApplyChatFonts(root);
    llApplyNameShadow(root);
    llApplyScrollTime(root);
    llApplySelfTextAlign(root);
    const body = document.body;
    const senderColor = localStorage.getItem(LL_SENDER_COLOR_KEY);
    body.toggleAttribute("data-liuli-custom-sender-color", !!senderColor);
    if (senderColor) body.style.setProperty("--ll-sender-color", senderColor);
    else body.style.removeProperty("--ll-sender-color");
    const senderPicker = root.querySelector("[data-liuli-sender-color]");
    if (senderPicker) {
        const fallback = getComputedStyle(body).getPropertyValue("--ll-name").trim();
        senderPicker.value = senderColor || (/^#[0-9a-f]{6}$/i.test(fallback) ? fallback : DEFAULT_SOURCE);
        senderPicker.nextElementSibling.disabled = !senderColor;
    }
    for (const { key, role, fallback } of LL_GROUP_COLORS) {
        const color = localStorage.getItem(key);
        const customText = localStorage.getItem(key + "-text");
        let automaticText;
        if (color) {
            const [r, g, b] = rgbTriplet(color).split(", ").map(channel => llSrgbToY(Number(channel) / 255));
            automaticText = 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.179 ? "#000000" : "#FFFFFF";
            body.style.setProperty("--ll-group-" + role + "-bg", color);
        } else {
            body.style.removeProperty("--ll-group-" + role + "-bg");
        }
        const foreground = customText || automaticText;
        if (foreground) body.style.setProperty("--ll-group-" + role + "-fg", foreground);
        else body.style.removeProperty("--ll-group-" + role + "-fg");
        if (role === "title") {
            body.toggleAttribute("data-liuli-custom-title-color", !!color);
            body.toggleAttribute("data-liuli-custom-title-text", !!foreground);
        }
        const style = getComputedStyle(body);
        for (const picker of root.querySelectorAll('[data-liuli-group-color="' + role + '"]')) {
            const isText = picker.dataset.liuliGroupColorPart === "text";
            let defaultColor = style.getPropertyValue(isText
                ? (role === "title" ? "--ll-on-glass-2" : fallback.replace("--ll-", "--ll-on-"))
                : fallback).trim();
            if (!isText && role === "title" && defaultColor.includes(",")) {
                defaultColor = "#" + defaultColor.split(",").map(channel => Number(channel.trim()).toString(16).padStart(2, "0")).join("");
            }
            const saved = isText ? customText : color;
            picker.value = saved || (isText && automaticText) || (/^#[0-9a-f]{6}$/i.test(defaultColor) ? defaultColor : "#808080");
            picker.parentElement.nextElementSibling.disabled = !saved;
        }
    }
}

function llApplyChatFonts(root = embeddedPanel || document) {
    const style = document.body.style;
    for (const { key, role, initial, min, max } of LL_CHAT_FONT_FIELDS) {
        const saved = localStorage.getItem(key);
        const size = saved === null ? initial : Number(saved);
        const property = "--ll-chat-" + role + "-size";
        if (saved === null || size === initial) style.removeProperty(property);
        else style.setProperty(property, size + "px");
        const slider = root.querySelector('[data-liuli-chat-font="' + role + '"]');
        if (!slider) continue;
        slider.value = size;
        slider.style.setProperty("--liuli-pct", ((size - min) / (max - min)) * 100 + "%");
        slider.closest(".liuli-field").querySelector(".liuli-field__value").textContent = size + "px";
    }
}

function buildChatFontControls(host) {
    const group = addSettingsGroup(host, "消息文字层级", "调整聊天正文、昵称和群标签", true);
    for (const { key, role, label, min, max } of LL_CHAT_FONT_FIELDS) {
        const hint = role === "body" ? "适用于 TG 和 TIM 的普通消息。" : undefined;
        const { field, slider } = buildSliderField({ label, min, max, step: 1, hint });
        if (role === "body") field.dataset.liuliOnlyChat = "tg tim";
        slider.dataset.liuliChatFont = role;
        slider.addEventListener("input", () => {
            llLocalAppearance(key, slider.value);
            llApplyChatFonts(host);
        });
        slider.addEventListener("change", () => {
            void llPersistAppearance(key, slider.value);
        });
        group.appendChild(field);
    }
    llApplyChatFonts(host);
}

function llReadNameShadow() {
    const raw = localStorage.getItem(LL_NAME_SHADOW_KEY);
    if (!raw) return nameShadow.normalize();
    try { return nameShadow.normalize(JSON.parse(raw) || {}); }
    catch (error) {
        console.warn("[liuli] 昵称阴影配置无效，使用默认值", error);
        return nameShadow.normalize();
    }
}

function llApplyNameShadow(root = embeddedPanel || document, shadow = llReadNameShadow()) {
    const body = document.body;
    const css = nameShadow.toCss(shadow, { chatStyle: body.dataset.liuliChatStyle, dark: body.dataset.liuliDark === "1" });
    body.toggleAttribute("data-liuli-name-shadow", !!css);
    if (css) body.style.setProperty("--ll-name-shadow", css);
    else body.style.removeProperty("--ll-name-shadow");
    for (const group of root.querySelectorAll("[data-liuli-shadow-controls]")) {
        llSetHidden(group.querySelector("[data-shadow-details]"), shadow.mode !== "custom");
        const picker = group.querySelector('input[type="color"]');
        picker.value = shadow.color;
        llSetHidden(picker, shadow.colorMode !== "custom");
        for (const button of group.querySelectorAll("button[data-shadow-key]")) {
            const active = shadow[button.dataset.shadowKey] === button.value;
            button.classList.toggle("is-active", active);
            button.setAttribute("aria-pressed", String(active));
        }
        for (const input of group.querySelectorAll('input[type="range"]')) {
            input.value = shadow[input.dataset.shadowKey];
            input.style.setProperty("--liuli-pct", (100 * input.valueAsNumber / Number(input.max)) + "%");
            input.closest(".liuli-field").querySelector(".liuli-field__value").textContent = input.value + input.dataset.unit;
        }
    }
}

function buildNameShadowControls(host) {
    const group = addSettingsGroup(host, "昵称阴影", "仅调整发送者昵称，不改变头衔和正文");
    group.dataset.liuliShadowControls = "";
    function update(input, save) {
        if (!input.dataset.shadowKey) return;
        const value = input.type === "range" ? input.valueAsNumber : input.value;
        const next = nameShadow.normalize({ ...llReadNameShadow(), [input.dataset.shadowKey]: value });
        if (save) void llPersistAppearance(LL_NAME_SHADOW_KEY, JSON.stringify(next));
        llApplyNameShadow(host, next);
    }
    function choice(parent, key, label, options) {
        const row = document.createElement("div");
        row.className = "liuli-wp-fit";
        const buttons = document.createElement("div");
        buttons.className = "liuli-seg";
        buttons.setAttribute("role", "group");
        buttons.setAttribute("aria-label", label);
        for (const [value, text] of options) {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "liuli-seg__item";
            button.dataset.shadowKey = key;
            button.value = value;
            button.textContent = text;
            button.addEventListener("click", () => update(button, true));
            buttons.append(button);
        }
        row.append(label, buttons);
        parent.append(row);
        return row;
    }
    choice(group, "mode", "阴影模式", [["default", "默认"], ["off", "关闭"], ["custom", "自定义"]]);
    const details = document.createElement("div");
    details.dataset.shadowDetails = "";
    group.append(details);
    const colorRow = choice(details, "colorMode", "阴影颜色", [["auto", "自动"], ["custom", "自定义"]]);
    const picker = document.createElement("input");
    picker.type = "color";
    picker.dataset.shadowKey = "color";
    picker.setAttribute("aria-label", "自定义昵称阴影颜色");
    colorRow.append(picker);
    for (const [key, label, unit] of [["opacity", "不透明度", "%"], ["blur", "模糊", "px"],
        ["angle", "角度", "°"], ["distance", "距离", "px"]]) {
        const { field, slider } = buildSliderField({ label, ...nameShadow.ranges[key] });
        slider.dataset.shadowKey = key;
        slider.dataset.unit = unit;
        details.append(field);
    }
    details.addEventListener("input", e => update(e.target, false));
    details.addEventListener("change", e => update(e.target, true));
    llApplyNameShadow(host);
}

function buildSenderColorControls(host) {
    const group = addSettingsGroup(host, "昵称颜色", "聊天消息中的发送者昵称");
    const row = document.createElement("div");
    row.className = "liuli-wp-fit";
    const label = document.createElement("span");
    label.textContent = "发送者昵称";
    const controls = document.createElement("div");
    controls.className = "liuli-color-source__inputs";
    const picker = document.createElement("input");
    picker.type = "color";
    picker.dataset.liuliSenderColor = "";
    picker.setAttribute("aria-label", "发送者昵称颜色");
    const reset = document.createElement("button");
    reset.type = "button";
    reset.className = "liuli-seg__item";
    reset.textContent = "恢复默认";
    picker.addEventListener("change", () => {
        void llPersistAppearance(LL_SENDER_COLOR_KEY, picker.value);
        llApplyChatExtras(host);
    });
    reset.addEventListener("click", () => {
        void llPersistAppearance(LL_SENDER_COLOR_KEY, null);
        llApplyChatExtras(host);
    });
    controls.append(picker, reset);
    row.append(label, controls);
    group.appendChild(row);
}

function buildGroupColorControls(host) {
    const group = addSettingsGroup(host, "群标签颜色", "分别调整群头衔、管理员和群主");
    for (const { key, role, label } of LL_GROUP_COLORS) {
        const row = document.createElement("div");
        row.className = "liuli-wp-fit";
        const name = document.createElement("span");
        name.textContent = label;
        const controls = document.createElement("div");
        controls.className = "liuli-color-source__inputs";
        for (const [part, caption] of [["background", "底色"], ["text", "文字"]]) {
            const storageKey = part === "text" ? key + "-text" : key;
            const field = document.createElement("label");
            field.textContent = caption + " ";
            const picker = document.createElement("input");
            picker.type = "color";
            picker.dataset.liuliGroupColor = role;
            picker.dataset.liuliGroupColorPart = part;
            picker.setAttribute("aria-label", label + caption);
            field.appendChild(picker);
            const reset = document.createElement("button");
            reset.type = "button";
            reset.className = "liuli-seg__item";
            reset.textContent = part === "text" ? "自动" : "默认";
            reset.setAttribute("aria-label", label + caption + (part === "text" ? "恢复自动" : "恢复默认"));
            picker.addEventListener("change", () => {
                void llPersistAppearance(storageKey, picker.value);
                llApplyChatExtras(host);
            });
            reset.addEventListener("click", () => {
                void llPersistAppearance(storageKey, null);
                llApplyChatExtras(host);
            });
            controls.append(field, reset);
        }
        row.append(name, controls);
        group.appendChild(row);
    }
}

function buildColorSourceControls(host) {
    const group = addSettingsGroup(host, "颜色来源", "壁纸取色与自定义主题色", true);
    const choices = document.createElement("div");
    choices.className = "liuli-seg";
    choices.setAttribute("role", "group");
    choices.setAttribute("aria-label", "颜色来源");
    const inputs = document.createElement("div");
    inputs.className = "liuli-color-source__inputs";
    const picker = document.createElement("input");
    picker.type = "color";
    picker.setAttribute("aria-label", "选择基础颜色");
    const hex = document.createElement("input");
    hex.type = "text";
    hex.maxLength = 7;
    hex.setAttribute("aria-label", "基础颜色 HEX");
    const status = document.createElement("span");
    status.setAttribute("role", "status");
    inputs.append(picker, hex, status);
    const buttons = new Map();

    function save(choice) {
        void llPersistAppearance(LL_COLOR_SOURCE_KEY, JSON.stringify(choice));
        llColorPageRefresh();
        window.__liuliPaletteApplied = false;
        void applyDynamicPalette();
    }

    for (const [mode, label] of [["wallpaper", "壁纸取色"], ["custom", "自定义颜色"]]) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "liuli-seg__item";
        button.textContent = label;
        button.addEventListener("click", () => {
            const choice = llColorSource();
            if (choice.mode !== mode) save({ ...choice, mode });
        });
        choices.appendChild(button);
        buttons.set(mode, button);
    }
    function commitHex(raw) {
        const value = "#" + raw.trim().replace(/^#/, "").toUpperCase();
        if (!/^#[0-9A-F]{6}$/.test(value)) {
            hex.setAttribute("aria-invalid", "true");
            status.textContent = "请输入六位 HEX 色值";
            return;
        }
        const choice = llColorSource();
        if (choice.hex !== value) save({ ...choice, hex: value });
        else llColorPageRefresh();
    }
    hex.addEventListener("change", () => commitHex(hex.value));
    hex.addEventListener("keydown", event => {
        if (event.key === "Enter") commitHex(hex.value);
    });
    picker.addEventListener("change", () => commitHex(picker.value));

    const preview = document.createElement("div");
    preview.className = "liuli-color-preview";
    const source = document.createElement("div");
    source.className = "liuli-field__hint";
    for (const [label, background, foreground] of [
        ["强调色", "var(--ll-brand)", "--ll-on-brand"],
        ["选中底色", null, "--ll-contact-selected-ink"],
        ["次色底色", "var(--ll-secondary-container)", "--ll-on-secondary-container"],
        ["第三色底色", "var(--ll-tertiary-container)", "--ll-on-tertiary-container"],
        ["页面背景", "var(--ll-app-bg)", "--ll-on-glass"],
        ["中性表面", "rgb(var(--ll-acrylic))", "--ll-on-glass"],
        ["自己的气泡", "var(--ll-bubble-self)", "--ll-bubble-self-fg"],
        ["对方的气泡", "var(--ll-bubble-other, rgba(var(--ll-acrylic), 0.86))", "--ll-bubble-other-fg, var(--ll-on-glass)"]
    ]) {
        const item = document.createElement("div");
        const sample = document.createElement("div");
        sample.className = "liuli-color-preview__sample";
        sample.textContent = "Aa";
        if (background) sample.style.background = background;
        else sample.classList.add("liuli-color-preview__sample--selection");
        sample.style.color = "var(" + foreground + ")";
        const caption = document.createElement("span");
        caption.textContent = label;
        item.append(sample, caption);
        preview.appendChild(item);
    }
    group.append(choices, inputs, source, preview);
    llColorPageRefresh = () => {
        const choice = llColorSource();
        for (const [mode, button] of buttons) {
            const active = choice.mode === mode;
            button.classList.toggle("is-active", active);
            button.setAttribute("aria-pressed", String(active));
        }
        inputs.hidden = choice.mode !== "custom";
        picker.value = choice.hex;
        if (document.activeElement !== hex || hex.value.toUpperCase().replace(/^#/, "") === choice.hex.slice(1)) {
            hex.value = choice.hex;
            hex.removeAttribute("aria-invalid");
            status.textContent = "";
        }
        source.textContent = "基础色 " + (document.body.dataset.liuliSource || DEFAULT_SOURCE).toUpperCase();
    };
    llColorPageRefresh();
}

function buildPanelContent(host, settings) {
    host.innerHTML = "";
    llVeilSegRefreshers = [];

    const head = document.createElement("div");
    head.className = "liuli-panel__head";
    head.innerHTML = '<div class="liuli-panel__title">琉璃</div>';
    host.appendChild(head);

    const sub = document.createElement("div");
    sub.className = "liuli-panel__sub";
    sub.textContent = "材质与外观 · 实时生效";
    host.appendChild(sub);

    /* 顶部页签（需求 A）：页签栏吸在设置区顶部，六个页各是一个 .liuli-tabpage 容器 */
    const tabs = llBuildTabs(host, LL_TABS);
    const pageLook = tabs.pages.look;
    const pageWp = tabs.pages.wallpaper;
    const pageColor = tabs.pages.color;
    const pageLayout = tabs.pages.layout;
    const pageText = tabs.pages.text;
    const pageDiag = tabs.pages.diag;

    buildColorSourceControls(pageColor);
    /* 材质分组：明暗统一跟随 QQ 外观设置 */
    const group = document.createElement("div");
    group.className = "liuli-panel__group";
    group.textContent = "材质";
    pageLook.appendChild(group);
    buildAppearanceChoice(pageLook, "材质模式", [["classic", "经典琉璃"], ["liquid-glass", "Liquid Glass 风格"]],
        "liuliMaterialOption", LL_MATERIAL_KEY, () => llApplyMaterial(host));

    const inputs = {};
    for (const f of FIELDS) {
        const { field: wrap, slider, value } = buildSliderField(f);
        slider.dataset.liuliMaterialField = f.key;
        if (f === GLOW_FIELD) wrap.dataset.liuliGlowField = "";
        slider.value = settings[f.key];

        const sync = () => {
            const v = Number(slider.value);
            settings[f.key] = v;
            const pct = f.pct ? f.pct(v) : ((v - f.min) / (f.max - f.min)) * 100;
            slider.style.setProperty("--liuli-pct", Math.max(0, Math.min(100, pct)) + "%");
            value.textContent = f.key === "opacity" ? v.toFixed(2) : (f.unit ? v + f.unit : v.toFixed(2));
            if (!llSuppressBroadcast) applySettings(settings);
        };
        slider.addEventListener("input", sync);
        slider.addEventListener("change", () => saveSettings(settings));
        sync();
        inputs[f.key] = slider;
        // 「壁纸遮罩」两条各自带一个「遮罩颜色：亮 | 暗」分段按钮
        if (f.veilKey) wrap.appendChild(buildVeilRow(f.veilKey, settings));
        pageLook.appendChild(wrap);
    }

    llApplyMaterial(host);

    // 两条遮罩共用的说明（需求 A.4 要求的提示文字）
    const veilNote = document.createElement("div");
    veilNote.className = "liuli-field__hint liuli-veil__note";
    veilNote.textContent = "遮罩颜色：「亮」盖一层白，「暗」盖一层黑。";
    pageLook.appendChild(veilNote);
    buildChatBackdropControls(pageLook);

    /* ── 其余各页：原有分组函数原样调用，只是容器从 host 换成对应页 ── */
    const roleGroup = addSettingsGroup(pageColor, "配色", "颜色都从壁纸取色派生，决定每个位置用哪一种颜色", true);
    llRoleControlsRefresh = buildRoleControls(roleGroup, function (roles) {
        void llPersistAppearance(ROLE_KEY, JSON.stringify(roles));
        window.__liuliPaletteApplied = false;
        applyDynamicPalette();
    });
    buildSenderColorControls(pageColor);
    buildNameShadowControls(pageColor);
    buildGroupColorControls(pageColor);
    buildWallpaperControls(pageWp);      // 壁纸选择 / 裁剪适应 / 壁纸亮度提示
    const chatGroup = addSettingsGroup(pageLayout, "聊天消息", "气泡样式、头像、滚动时间与消息排版", true);
    buildAppearanceChoice(chatGroup, "聊天气泡", LL_CHAT_STYLES, "liuliChatStyleOption", LL_CHAT_STYLE_KEY, llApplyChatStyle);
    buildAppearanceChoice(chatGroup, "头像位置", [["top", "消息开头"], ["bottom", "消息末尾"]],
        "liuliAvatarOption", LL_AVATAR_KEY, llApplyChatStyle);
    chatGroup.lastElementChild.dataset.liuliOnlyChat = "tg tim";
    buildBubbleSizeControls(chatGroup);
    buildAppearanceChoice(chatGroup, "滚动时间提示", [["0", "关闭"], ["1", "开启"]],
        "liuliScrollTimeOption", LL_SCROLL_TIME_KEY, llApplyScrollTime);
    const scrollTimeHint = document.createElement("div");
    scrollTimeHint.className = "liuli-field__hint";
    scrollTimeHint.textContent = "隐藏消息间时间戳，滚动或悬停消息时在顶部胶囊实时显示时间";
    chatGroup.appendChild(scrollTimeHint);
    buildAppearanceChoice(chatGroup, "自己消息文字对齐", [["left", "左对齐"], ["right", "右对齐"]],
        "liuliSelfTextAlignOption", LL_SELF_TEXT_ALIGN_KEY, llApplySelfTextAlign);
    buildAppearanceChoice(chatGroup, "纯媒体隐藏昵称与头衔", [["0", "关闭"], ["1", "开启"]],
        "liuliHideImageNamesOption", LL_HIDE_IMAGE_NAMES_KEY, llApplyChatStyle);
    const mediaNameHint = document.createElement("div");
    mediaNameHint.className = "liuli-field__hint";
    mediaNameHint.textContent = "适用于图片、视频、文件、贴纸和未转文字语音，图文混排与引用保留昵称";
    chatGroup.appendChild(mediaNameHint);
    llApplyChatStyle(host);
    const inputGroup = addSettingsGroup(pageLayout, "输入框", "切换 QQ、琉璃与 TG 桌面输入布局");
    buildAppearanceChoice(inputGroup, "输入框布局", LL_INPUT_LAYOUTS,
        "liuliInputLayoutOption", LL_INPUT_LAYOUT_KEY, llApplyInputLayout);
    const inputHint = document.createElement("div");
    inputHint.className = "liuli-field__hint";
    inputHint.textContent = "QQ 为原版布局；琉璃沿用单行胶囊；TG 为 40px 等高三段式，输入内容时右侧切换为发送按钮，表情面板移至右侧";
    inputGroup.appendChild(inputHint);
    const rebuildLayoutSection = buildLayoutSection(pageLayout);
    llApplyInputLayout(host);
    const listGroup = addSettingsGroup(pageLayout, "会话列表", "置顶分组与选中底色");
    buildAppearanceChoice(listGroup, "置顶会话单独成组", [["0", "关闭"], ["1", "开启"]],
        "liuliPinGroupOption", LL_PIN_GROUP_KEY, llApplyPinGroups);
    buildAppearanceChoice(listGroup, "置顶分组使用强调色", [["0", "关闭"], ["1", "开启"]],
        "liuliPinColorOption", LL_PIN_COLOR_KEY, llApplyPinGroups);
    listGroup.lastElementChild.dataset.liuliOnlyPinGroup = "1";
    llApplyPinGroups(host);
    buildSelectionStrengthControl(listGroup);
    llApplyChatExtras(host);
    const textGroup = document.createElement("div");
    textGroup.className = "liuli-panel__group";
    textGroup.textContent = "文字";
    pageText.appendChild(textGroup);
    buildMarkdownControls(pageText);
    buildFontControls(pageText, llPersistAppearance);
    buildChatFontControls(pageText);
    const rebuildFontControls = () => {
        const oldFonts = pageText.querySelector(":scope > .liuli-fonts");
        const nextSibling = oldFonts ? oldFonts.nextSibling : null;
        if (oldFonts) oldFonts.remove();
        buildFontControls(pageText, llPersistAppearance);
        const freshFonts = pageText.querySelector(":scope > .liuli-fonts");
        if (freshFonts && nextSibling && nextSibling.parentNode === pageText) {
            pageText.insertBefore(freshFonts, nextSibling);
        }
    };
    llApplyChatStyle(host);
    buildDiagSection(pageDiag);   // 契约 3.5：诊断小节放在「恢复默认」之前

    /* 「恢复默认」只把材质 / 遮罩打回默认值，放在外观页末尾 */
    const reset = document.createElement("div");
    reset.className = "liuli-field__hint";
    reset.style.cssText = "cursor:pointer;color:var(--ll-brand);margin-top:14px;";
    reset.textContent = "恢复默认";
    reset.addEventListener("click", async () => {
        const materialSaved = Promise.all([
            llPersistAppearance(LL_MATERIAL_KEY, "classic"),
            llPersistAppearance("liuli-chat-backdrop", null)
        ]).then(results => ({ok: results.every(result => result.ok)}));
        llApplyChatBackdrop(host);
        llApplyMaterial(host);
        Object.assign(settings, DEFAULT_SETTINGS);
        for (const f of FIELDS) {
            inputs[f.key].value = settings[f.key];
            inputs[f.key].dispatchEvent(new Event("input"));
        }
        llRefreshVeilSegs(settings);   // 遮罩颜色也回到「亮 / 暗」
        saveSettings(settings);
        if ((await materialSaved).ok) toast("已恢复默认");
    });
    pageLook.appendChild(reset);

    /* 「恢复全部默认」：连 localStorage 里的布局 / 明暗 / 壁纸 / 字体一起清，
     * 和上面只打回材质 / 遮罩的「恢复默认」区分开。不自动 reload，只提示重启 */
    const resetAll = document.createElement("div");
    resetAll.className = "liuli-field__hint";
    resetAll.style.cssText = "cursor:pointer;color:var(--ll-brand);margin-top:8px;";
    resetAll.textContent = "恢复全部默认";
    let resettingAll = false;
    resetAll.addEventListener("click", async () => {
        if (resettingAll) return;
        if (!confirm("恢复全部默认设置？包括布局、壁纸、字体等，需要重启 QQ 生效。")) return;
        resettingAll = true;
        try {
            const ok = await llResetAll();
            Object.assign(settings, DEFAULT_SETTINGS);
            window.__liuliSettingsCache = Object.assign({}, DEFAULT_SETTINGS);
            for (const f of FIELDS) {
                inputs[f.key].value = settings[f.key];
                inputs[f.key].dispatchEvent(new Event("input"));
            }
            llRefreshVeilSegs(settings);   // 遮罩颜色也回到「亮 / 暗」
            llApplyMaterial(host);
            llApplyChatStyle(host);
            llApplyInputLayout(host);
            llApplyBubbleSize(host);
            llApplyChatExtras(host);
            llRefreshMarkdownControls(host);
            llMarkdownPass();
            llApplyPinGroups(host);
            llApplyChatBackdrop(host);
            llApplyFont();
            rebuildFontControls();
            llLayoutPass();
            rebuildLayoutSection();
            renderWallpaper(loadWallpaperState(), "reset");
            refreshWallpaperPreview();
            llModeAdviceRefresh?.();
            window.__liuliPaletteApplied = false;
            try { await applyDynamicPalette(); }
            catch (e) {
                console.warn("[liuli-dsh-theme] reset dynamic palette failed:", e);
                llColorPageRefresh?.();
                llRoleControlsRefresh?.(loadRoles());
                toast(ok ? "已恢复默认，配色刷新失败，请重启 QQ" : "恢复失败，详见 plugin.log");
                return;
            }
            toast(ok ? "已恢复全部默认，重启 QQ 生效" : "恢复失败，详见 plugin.log");
        } catch (error) {
            console.warn("[liuli] 恢复默认或刷新设置面板失败", error);
            toast("恢复或刷新失败，请重启 QQ 后检查设置");
        } finally {
            resettingAll = false;
        }
    });
    pageLook.appendChild(resetAll);
}

let embeddedSettings = null;
// LiteLoader 在打开插件设置之前会把视图留在 document 之外。
let embeddedPanel = null;
// 暴露重建入口：设置页窗口里的面板是加载时构建的，改了代码需要能热重建
window.__liuliRebuildPanel = function () {
    const box = document.getElementById("liuli-embedded");
    if (!box) return "no embedded panel";
    if (!embeddedSettings) embeddedSettings = loadSettingsSync();
    buildPanelContent(box, embeddedSettings);
    return "rebuilt";
};

/* 同步版：面板构建需要立即拿到配置（loadSettings 是 async） */
function loadSettingsSync() {
    const s = Object.assign({}, DEFAULT_SETTINGS);
    const raw = (window.__liuliSettingsCache || null);
    if (raw) Object.assign(s, raw);
    return s;
}
async function initPanel() {
    const settings = await loadSettings();
    window.__liuliSettingsCache = settings;
    applySettings(settings, true);
}

(async () => {
    if (shouldSkipTheme()) return;

    /* 数据目录被整个删掉时（主进程 resetPending 返回 wipe=true）：
     * 先把 localStorage 里的 liuli 设置清干净、配置回默认，再走正常启动流程，
     * 这样这次启动呈现的就是默认样子。任何失败都只 warn，绝不挡启动。 */
    try {
        const api = window.liuli_api;
        if (api && typeof api.resetPending === "function") {
            const pending = await api.resetPending();
            if (pending && pending.wipe === true) {
                const ok = await llResetAll();
                /* 壁纸 revision 在模块顶部已经读过一次，先清掉这个内存值，免得被当成"没变化" */
                try { llWpRevSeen = ""; } catch (e) {}
                try { console.warn("[liuli-dsh-theme] data dir removed, local settings reset:", ok); } catch (e) {}
            }
        }
    } catch (e) {
        try { console.warn("[liuli-dsh-theme] reset check failed:", e && e.message); } catch (err) {}
    }

    const started = Date.now();
    installRouteScope();
    // 在取色、应用字体、Markdown 和绘制配色控件之前先恢复轻量设置。
    try { await llRestoreAppearance(true); }
    catch (e) { console.warn("[liuli] 外观设置恢复失败:", e); }
    llApplyMaterial();
    llApplyChatBackdrop();
    llApplyChatStyle();
    llApplyInputLayout();
    llApplyBubbleSize();
    llApplyChatExtras();
    llApplyPinGroups();
    llSubscribeAppearance();
    // 先恢复壁纸文件，再取色/绘制/读取界面状态，避免启动时拿到空 localStorage。
    try { await llWallpaperLoadDisk(true); }
    catch (e) { console.warn("[liuli] 壁纸文件恢复失败:", e); }
    llWallpaperSubscribeFile();
    try {
        await llReloadStyles();
        document.body.dataset.liuliTheme = "dsh";
        llApplyFont();

        // 静态色板先兜底，再按壁纸动态覆盖（失败时保持静态值）
        try {
            delete document.body.dataset.liuliMode;
            document.body.dataset.liuliDark = llIsDark() ? "1" : "0";
            llApplyNameShadow();
        } catch (e) {}
        try { await applyDynamicPalette(); }
        catch (e) { console.warn("[liuli-dsh-theme] dynamic palette failed:", e && e.message); }

        const bootWallpaper = loadWallpaperState();
        /* #37：启动时图片比例必然还没解码（用户日志 ratioKnown:false）。有选区时同步落笔
         * 会被 bgGeometry() 判成「算不出」而跳过；这里先发起解码，就绪后补一次渲染。
         * 坏图由 primeWallpaperRatioOnce() 记住只试一次，不会反复重试。 */
        if (bootWallpaper && bootWallpaper.src && bootWallpaper.area && !getImageRatio(bootWallpaper.src)) {
            primeWallpaperRatioOnce(bootWallpaper.src).then(function (r) {
                if (!r) return;
                renderWallpaper(loadWallpaperState(), "ratio-primed");
            });
        }
        renderWallpaper(bootWallpaper, "boot");
        // 启动兜底：有壁纸但 #app::before 没画出来 / 选区比例没就绪时再渲染一次（契约第四节第 4 条）
        if (bootWallpaper && bootWallpaper.src) scheduleWallpaperBootRetry();
        applyOverrides();
        fixContrast();
        normalizeColors();
        installThemePasses({
            applyOverrides, fixContrast, normalizeColors, keepWindowControlsVisible,
            mountInputBar, ensureHoverEntries, llMarkdownPass, llLayoutPass
        });
        try { installLayout(function (bar) { llSyncPins(null, bar); }); } catch (e) { console.warn("[liuli-dsh-theme] layout failed:", e && e.message); }
        try { installArkExternal(window.liuli_api); } catch (e) { console.warn("[liuli-dsh-theme] ark external failed:", e && e.message); }
        installMarkdownObserver();
        installAvatarStick();
        installBackgroundPerformance(llMsgRecordOf);
        llApplyScrollTime();
        llApplySelfTextAlign();
        window.__liuliMainMotionBooted = true;
        llInstallMainMotions();
        ensureHoverEntries();
        installMessageObserver();
        installSideListObserver();
        llWatchContactList();
        liuliMessagePass();
        try { await initPanel(); } catch (e) { console.warn("[liuli-dsh-theme] panel failed:", e && e.message); }
        console.log("[liuli-dsh-theme] ready in " + (Date.now() - started) + "ms");
        markBootReady();
    } catch (error) {
        const reason = (error && error.message) || String(error || "未知异常");
        console.error("[liuli-dsh-theme] inject failed:", reason);
        // 契约 S3：保留 failed 标记，并把异常消息交给 diag，快照 theme.failedReason 会带上
        try { document.body.dataset.liuliTheme = "failed"; } catch (e) {}
        try { noteThemeFailure(reason); } catch (e) {}
        markBootFailed(error);
    }
})();


/* ---------- 设置入口（LiteLoader 官方） ----------
 * LiteLoader 会在设置页左栏为每个插件加一项，点进去就是这个 view。
 */
export const onSettingWindowCreated = async view => {
    let cfg;
    try { cfg = await loadSettings(); } catch (e) { cfg = Object.assign({}, DEFAULT_SETTINGS); }
    window.__liuliSettingsCache = cfg;
    embeddedSettings = cfg;
    const box = document.createElement("div");
    box.id = "liuli-embedded";
    box.className = "liuli-embedded";
    try {
        view.appendChild(box);
        embeddedPanel = box;
        buildPanelContent(box, embeddedSettings);
        // 契约 S3：诊断快照要能证明"面板构建了但样式没生效"还是"面板压根没构建"
        try { notePanelBuild(true); } catch (e) {}
    } catch (error) {
        const reason = (error && error.message) || String(error || "未知异常");
        try { notePanelBuild(false, reason); } catch (e) {}
        try { console.error("[liuli-dsh-theme] settings panel build failed:", reason); } catch (e) {}
        throw error;
    }
};


/* ---------- 消息 Markdown 与离线 MathML ---------- */
const LL_MD_KEY = "liuli-md-render";

function llMdEnabled() {
    try { return localStorage.getItem(LL_MD_KEY) !== "0"; } catch (e) { return true; }
}

let llMdDirty = false;

function llMarkdownPass() {
    const on = llMdEnabled();
    if (on) {
        llMdDirty = true;
        for (const el of document.querySelectorAll(".ml-item .text-normal")) renderElement(el, true);
        return;
    }
    const selector = llMdDirty ? ".ml-item .text-normal" : ".ml-item .text-normal.ll-md-rendered";
    llMdDirty = false;
    for (const el of document.querySelectorAll(selector)) renderElement(el, false);
}

function llRefreshMarkdownControls(root = embeddedPanel || document) {
    const on = llMdEnabled();
    for (const button of root.querySelectorAll("[data-liuli-markdown-option]")) {
        const active = (button.dataset.liuliMarkdownOption === "1") === on;
        button.classList.toggle("is-active", active);
        button.setAttribute("aria-pressed", String(active));
    }
}

function installMarkdownObserver() {
    if (window.__llMdObserver) return;
    // 性能：DOM 变动后 150ms 合并跑一次；仅在触及消息区时扫描 Markdown 与 @ 提及
    let timer = 0;
    let hiddenPending = false;
    const isStaticFrameOnly = rec => {
        if (rec.type !== "childList") return false;
        const nodes = [...rec.addedNodes, ...rec.removedNodes];
        return nodes.length > 0 && nodes.every(n => n.nodeType === 1 && n.matches?.("[data-liuli-static-frame]"));
    };
    const touchesChatMessages = rec => {
        const target = rec.target && (rec.target.nodeType === 1 ? rec.target : rec.target.parentElement);
        if (target?.closest?.(".chat-msg-area")) return true;
        if (rec.type !== "childList") return false;
        for (const node of rec.addedNodes) {
            if (node.nodeType !== 1) continue;
            if (node.matches?.(".chat-msg-area, .ml-item") || node.querySelector?.(".chat-msg-area, .ml-item")) return true;
        }
        return false;
    };
    const run = () => {
        timer = 0;
        if (document.hidden) {
            hiddenPending = true;
            return;
        }
        hiddenPending = false;
        llMarkdownPass();
        llAtPass();
    };
    window.__llMdObserver = new MutationObserver(records => {
        const real = records.filter(rec => !isStaticFrameOnly(rec));
        if (!real.length) return;
        markThemeDirty();
        if (!real.some(touchesChatMessages)) return;
        if (document.hidden) {
            hiddenPending = true;
            return;
        }
        if (!timer) timer = setTimeout(run, 150);
    });
    window.__llMdObserver.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("storage", e => { if (e.key === LL_MD_KEY) { llRefreshMarkdownControls(); llMarkdownPass(); } });
    document.addEventListener("visibilitychange", () => {
        if (!document.hidden && hiddenPending && !timer) timer = setTimeout(run, 0);
    });
    run();
}

function buildMarkdownControls(host) {
    buildAppearanceChoice(host, "Markdown 与离线公式", [["1", "开启"], ["0", "关闭"]],
        "liuliMarkdownOption", LL_MD_KEY, () => {
            llRefreshMarkdownControls(host);
            llMarkdownPass();
        });
    const hint = document.createElement("div");
    hint.className = "liuli-field__hint";
    hint.textContent = "支持标题、列表、引用、代码块和常用 LaTeX 公式。关闭后显示原文";
    host.appendChild(hint);
    llRefreshMarkdownControls(host);
}


/* ---------- 读消息数据 ----------
 * QQ 9.9.36 在 .message 元素上挂了 __VUE__（组件实例数组），props.msgRecord 就是这条消息。
 * 实测见 probe/ll-probe。 */
function llMsgRecordOf(el) {
    return readMessageRecord(el);
}

/* ---------- @ 高亮：@我 与 @别人 分两种颜色 ----------
 * 每个 @ 是 .text-element[data-element-id] > .text-element--at，
 * 用 elementId 在 msgRecord.elements 里找到对应元素，比对 atNtUid 与自己的 uid。
 * atType 1 是 @全体成员，算作 @我。 */
let llSelfUid = "";
function llLoadSelfUid() {
    if (llSelfUid || !window.liuli_api) return;
    window.liuli_api.selfUid().then(uid => { if (uid) { llSelfUid = String(uid); llAtPass(); } }).catch(() => {});
}

function llAtPass() {
    try {
        if (!llSelfUid) { llLoadSelfUid(); return; }
        const ats = document.querySelectorAll(".ml-item .text-element--at");
        for (let i = 0; i < ats.length; i++) {
            const at = ats[i];
            const holder = at.closest("[data-element-id]");
            if (!holder) continue;
            const id = holder.getAttribute("data-element-id");
            if (at.dataset.llAtId === id) continue;   // 已判过（节点被复用时 id 会变）
            const rec = llMsgRecordOf(at);
            if (!rec || !Array.isArray(rec.elements)) continue;
            const el = rec.elements.find(e => String(e.elementId) === id);
            const te = el && el.textElement;
            if (!te) continue;
            const me = te.atType === 1 || (te.atNtUid && String(te.atNtUid) === llSelfUid);
            at.dataset.llAt = me ? "me" : "other";
            at.dataset.llAtId = id;
        }
    } catch (e) { /* 静默 */ }
}
