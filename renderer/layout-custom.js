// 琉璃 · 界面布局自定义
//   1. 右键菜单：简洁模式（只显示图标）+ 自定义排序（消息右键菜单）
//   2. 输入框：左侧按钮的数量和顺序，「更多」宫格里的顺序
//   3. 左侧边栏：隐藏不想要的按钮（空间、更多等）
//   4. 标题栏控件：悬浮胶囊（默认）或 QQ 原版常驻标题栏（body[data-liuli-tb]）
// 设置存在 localStorage（设置窗口和主界面同源，storage 事件实时同步）。
// 菜单项、工具栏按钮、侧栏按钮都是运行时见到一个记一个（SEEN），设置页按这份名单列出来。

const KEY = "liuli-layout";
const SEEN_KEY = "liuli-layout-seen";
const DEFAULTS = { menuCompact: false, menuOrder: [], barOrder: [], barPinned: 1, barRight: "", navHidden: [], titlebar: "native", navPin: false };

const ICON_UP = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M7.41 15.41 12 10.83l4.59 4.58L18 14l-6-6-6 6z"/></svg>';
const ICON_DOWN = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M7.41 8.59 12 13.17l4.59-4.58L18 10l-6 6-6-6z"/></svg>';
const ICON_SHOW = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M12 4.5C7 4.5 2.73 7.61 1 12c1.73 4.39 6 7.5 11 7.5s9.27-3.11 11-7.5c-1.73-4.39-6-7.5-11-7.5zM12 17c-2.76 0-5-2.24-5-5s2.24-5 5-5 5 2.24 5 5-2.24 5-5 5zm0-8c-1.66 0-3 1.34-3 3s1.34 3 3 3 3-1.34 3-3-1.34-3-3-3z"/></svg>';
const ICON_HIDE = '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M12 7c2.76 0 5 2.24 5 5 0 .65-.13 1.26-.36 1.83l2.92 2.92c1.51-1.26 2.7-2.89 3.43-4.75-1.73-4.39-6-7.5-11-7.5-1.4 0-2.74.25-3.98.7l2.16 2.16C10.74 7.13 11.35 7 12 7zM2 4.27l2.28 2.28.46.46A11.804 11.804 0 0 0 1 12c1.73 4.39 6 7.5 11 7.5 1.55 0 3.03-.3 4.38-.84l.42.42L19.73 22 21 20.73 3.27 3 2 4.27zM7.53 9.8l1.55 1.55c-.05.21-.08.43-.08.65 0 1.66 1.34 3 3 3 .22 0 .44-.03.65-.08l1.55 1.55c-.67.33-1.41.53-2.2.53-2.76 0-5-2.24-5-5 0-.79.2-1.53.53-2.2zm4.31-.78 3.15 3.15.02-.16c0-1.66-1.34-3-3-3l-.17.01z"/></svg>';

/* macOS 上 QQ 会话中的 localStorage 可能在重启后丢失。
 * 文件是跨重启存档，localStorage 仍负责当场生效与窗口间同步。
 * 只在第一次初始化时从主进程恢复；不能让迟到的读操作覆盖用户刚点的设置。 */
let layoutCache = null;
let seenCache = null;
let layoutEditVersion = 0;
let seenEditVersion = 0;
let layoutHydration = null;
let layoutHydrated = false;
const layoutPending = new Set();

function readStorageObject(key) {
    try {
        const raw = localStorage.getItem(key);
        if (raw === null) return null;
        const obj = JSON.parse(raw);
        return obj && typeof obj === "object" && !Array.isArray(obj) ? obj : null;
    } catch (e) { return null; }
}
function persistLayout(kind, value) {
    const api = window.liuli_api;
    if (!api || typeof api.layoutSave !== "function") {
        console.warn("[liuli-layout] layoutSave unavailable, only localStorage was updated");
        return Promise.resolve(false);
    }
    const task = Promise.resolve().then(() => api.layoutSave(kind, value)).then(result => {
        if (!result || result.ok !== true) {
            console.warn("[liuli-layout] save " + kind + " failed:", result && result.error);
            return false;
        }
        return true;
    }).catch(e => {
        console.warn("[liuli-layout] save " + kind + " failed:", e);
        return false;
    });
    layoutPending.add(task);
    task.finally(() => layoutPending.delete(task));
    return task;
}
export async function flushLayoutPending() {
    await Promise.allSettled(Array.from(layoutPending));
}
export function resetLayoutCache() {
    layoutEditVersion++;
    seenEditVersion++;
    layoutCache = null;
    seenCache = null;
}
function restoreStorage(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); }
    catch (e) { console.warn("[liuli-layout] localStorage restore failed:", key, e); }
}
function hydrateLayout() {
    if (layoutHydration) return layoutHydration;
    const initialLayoutVersion = layoutEditVersion;
    const initialSeenVersion = seenEditVersion;
    layoutHydration = (async () => {
        const api = window.liuli_api;
        if (!api || typeof api.layoutLoad !== "function") return false;
        let result;
        try { result = await api.layoutLoad(); }
        catch (e) { console.warn("[liuli-layout] layoutLoad failed:", e); return false; }
        if (!result || result.ok !== true) return false;
        let restored = false;
        if (layoutEditVersion === initialLayoutVersion) {
            if (result.layout) {
                layoutCache = Object.assign({}, DEFAULTS, result.layout);
                restoreStorage(KEY, layoutCache);
                restored = true;
            } else {
                // 第一次升级时，沿用已存在的 localStorage 设置，顺便迁入文件。
                const old = readStorageObject(KEY);
                if (old) {
                    layoutCache = Object.assign({}, DEFAULTS, old);
                    void persistLayout("layout", layoutCache);
                }
            }
        }
        if (seenEditVersion === initialSeenVersion) {
            if (result.seen) {
                seenCache = result.seen;
                restoreStorage(SEEN_KEY, seenCache);
                restored = true;
            } else {
                const old = readStorageObject(SEEN_KEY);
                if (old) {
                    seenCache = old;
                    void persistLayout("seen", seenCache);
                }
            }
        }
        if (restored) applyAll();
        return restored;
    })().finally(() => { layoutHydrated = true; });
    return layoutHydration;
}

export function loadLayout() {
    const raw = readStorageObject(KEY) || layoutCache || {};
    const cfg = Object.assign({}, DEFAULTS, raw);
    const navHidden = Array.isArray(cfg.navHidden) ? cfg.navHidden : [];
    cfg.navHidden = [...new Set(navHidden.map(stableNavKey).filter(Boolean))];
    return cfg;
}
function saveLayout(cfg) {
    layoutEditVersion++;
    layoutCache = Object.assign({}, DEFAULTS, cfg);
    restoreStorage(KEY, layoutCache);
    void persistLayout("layout", layoutCache);
    applyAll();
}
function loadSeen() {
    const raw = readStorageObject(SEEN_KEY) || seenCache || {};
    const seen = Object.assign({ menu: [], bar: [], nav: [] }, raw);
    seen.menu = Array.isArray(seen.menu) ? seen.menu : [];
    seen.bar = Array.isArray(seen.bar) ? seen.bar : [];
    seen.nav = [...new Set((Array.isArray(seen.nav) ? seen.nav : []).map(stableNavKey).filter(Boolean))];
    return seen;
}
function remember(kind, labels) {
    const seen = loadSeen();
    const list = seen[kind];
    let changed = false;
    labels.forEach((l, i) => {
        if (!l || list.indexOf(l) >= 0) return;
        // 插在它在界面上前一个邻居的后面，名单顺序贴近原生顺序
        const prev = labels.slice(0, i).reverse().find(x => list.indexOf(x) >= 0);
        list.splice(prev ? list.indexOf(prev) + 1 : list.length, 0, l);
        changed = true;
    });
    if (changed) {
        seenEditVersion++;
        seenCache = seen;
        restoreStorage(SEEN_KEY, seen);
        void persistLayout("seen", seen);
    }
}

function syncNavSeen(labels) {
    if (document.body.dataset.liuliScope !== "main") return;
    const next = [...new Set(labels.map(stableNavKey).filter(Boolean))];
    if (!next.length) return;
    const seen = loadSeen();
    if (seen.nav.length === next.length && seen.nav.every((v, i) => v === next[i])) return;
    seen.nav = next;
    seenEditVersion++;
    seenCache = seen;
    restoreStorage(SEEN_KEY, seen);
    void persistLayout("seen", seen);
}

/* 把用户排序和见过的名单合成最终顺序：用户排过的在前（按用户的顺序），没排过的按原生顺序接在后面 */
export function mergedOrder(order, seen) {
    const out = order.filter(x => seen.indexOf(x) >= 0);
    seen.forEach(x => { if (out.indexOf(x) < 0) out.push(x); });
    return out;
}

const norm = s => (s || "").replace(/\s*(Ctrl|Alt|Shift|⌘)[\s\S]*$/, "").replace(/\s+/g, " ").trim();

/* ════════════════ 1. 右键菜单 ════════════════ */
function menuLabel(item) {
    const t = item.querySelector(".q-context-menu-item__text");
    return norm(t ? t.textContent : item.textContent);
}

export function applyMenu(menu) {
    if (!menu || !menu.classList.contains("aio-right-click-menu")) return;
    const cfg = loadLayout();
    const items = [...menu.querySelectorAll(":scope > .q-context-menu-item")];
    const labels = items.map(menuLabel);
    remember("menu", labels);
    const order = cfg.menuOrder || [];
    menu.classList.toggle("liuli-menu-sorted", order.length > 0);
    items.forEach((it, i) => {
        if (it.title !== labels[i]) it.title = labels[i];         // 简洁模式下靠悬停提示认图标
        const k = order.indexOf(labels[i]);
        it.style.setProperty("order", String(k >= 0 ? k : 500 + i));
    });
    // 复读等插件项撑高菜单或靠近底边右键时，直接微调 top/left 避免「删除」被窗口底边裁切；
    // 不用 transform/translate，避免破坏内部 position:fixed 子菜单的定位基准。
    const pad = 10;
    const r = menu.getBoundingClientRect();
    if (r.height > 0 && r.width > 0) {
        const stickers = menu.querySelector(":scope > .menu-stickers-wrapper");
        const sr = stickers ? stickers.getBoundingClientRect() : null;
        const visualTop = sr && sr.height > 0 ? Math.min(r.top, sr.top) : r.top;
        const visualBottom = Math.max(r.bottom, sr ? sr.bottom : r.bottom);
        let dy = 0;
        if (visualBottom > window.innerHeight - pad) {
            dy = (window.innerHeight - pad) - visualBottom;
            if (visualTop + dy < pad) dy = pad - visualTop;
        } else if (visualTop < pad) {
            dy = pad - visualTop;
        }
        if (Math.abs(dy) >= 1) {
            const curTop = parseFloat(getComputedStyle(menu).top);
            if (Number.isFinite(curTop)) {
                menu.style.setProperty("top", Math.round(curTop + dy) + "px", "important");
            }
        }
        const visualLeft = Math.min(r.left, sr && sr.width > 0 ? sr.left : r.left);
        const visualRight = Math.max(r.right, sr ? sr.right : r.right);
        let dx = 0;
        if (visualRight > window.innerWidth - pad) {
            dx = (window.innerWidth - pad) - visualRight;
            if (visualLeft + dx < pad) dx = pad - visualLeft;
        } else if (visualLeft < pad) {
            dx = pad - visualLeft;
        }
        if (Math.abs(dx) >= 1) {
            const curLeft = parseFloat(getComputedStyle(menu).left);
            if (Number.isFinite(curLeft)) {
                menu.style.setProperty("left", Math.round(curLeft + dx) + "px", "important");
            }
        }
    }
}

function watchMenus() {
    // 菜单在右键之后才挂进来，挂上后连追几帧（复读之类的插件项也是之后才插进去的）
    document.addEventListener("contextmenu", () => {
        let n = 0;
        const tick = () => {
            document.querySelectorAll(".q-context-menu.aio-right-click-menu").forEach(applyMenu);
            if (++n < 20) requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
    }, true);
}

/* ════════════════ 2. 输入框按钮 ════════════════ */
export function isInputRendered(el) {
    if (!el || !el.isConnected || !el.getClientRects().length) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    const style = getComputedStyle(el);
    if (style.visibility === "hidden" || style.visibility === "collapse") return false;
    for (let node = el; node; node = node.parentElement) {
        if (getComputedStyle(node).opacity === "0") return false;
    }
    return true;
}

export function getActiveInputArea() {
    return [...document.querySelectorAll(".chat-input-area")].find(isInputRendered) || null;
}

function barIcons() {
    const bar = getActiveInputArea()?.querySelector(".chat-func-bar");
    if (!bar) return [];
    return [...bar.querySelectorAll(".bar-icon")].map(b => {
        const it = b.querySelector(":scope > .icon-item[aria-label]");
        return it ? { el: b, item: it, label: norm(it.getAttribute("aria-label")) } : null;
    }).filter(x => x && x.label);
}

export function barLayout() {
    const cfg = loadLayout();
    const seen = loadSeen().bar;
    const order = mergedOrder(cfg.barOrder || [], seen.length ? seen : ["表情"]);
    if (!cfg.barOrder || !cfg.barOrder.length) {
        // 没排过：保持琉璃原来的样子，「表情」放在输入框里
        const i = order.indexOf("表情");
        if (i > 0) { order.splice(i, 1); order.unshift("表情"); }
    }
    const right = order.includes(cfg.barRight) ? cfg.barRight : "";
    const leftOrder = order.filter(label => label !== right);
    const pinned = Math.max(0, Math.min(leftOrder.length, Number(cfg.barPinned) || 0));
    return { order, right, leftOrder, pinned: leftOrder.slice(0, pinned) };
}

/* 按输入区宽度保留固定按钮，放不下的按钮归入「更多」。 */
export function applyBar(width = getActiveInputArea()?.querySelector(".msg-input")?.getBoundingClientRect().width ?? 0) {
    if (!getActiveInputArea()) return null;
    const icons = barIcons();
    if (!icons.length) return { left: [], right: "" };
    remember("bar", icons.map(x => x.label));
    if (document.body.dataset.liuliInputLayout === "native") {
        for (const { el } of icons) {
            if (!el.matches(".liuli-pinned, .liuli-in-menu")) continue;
            el.classList.remove("liuli-pinned", "liuli-in-menu");
            el.style.removeProperty("order");
        }
        return { left: [], right: "" };
    }
    // 多选或会话切换期间编辑区不可测量，保留现有按钮，恢复后再按实际宽度更新。
    if (width <= 0) return null;
    const lay = barLayout();
    const available = new Set(icons.map(({ label }) => label));
    const telegram = document.body.dataset.liuliInputLayout === "telegram";
    let right = "";
    let left = [];
    if (telegram) {
        // 左侧基础 65px（40px 回形针 + 10px 间距 + 15px 胶囊内边距），右侧无发送键留 15px，正文至少留 80px
        const buttonSpace = width - 65 - 15 - 80;
        right = buttonSpace >= 50 && available.has(lay.right) ? lay.right : "";
        let rem = buttonSpace - (right ? 50 : 0);
        let outerLeft = 0;
        for (const label of lay.pinned) {
            if (!available.has(label)) continue;
            // 表情放在胶囊内右侧（34px），其余左固定工具并入左侧药丸组（首项增量 38px，后续每项 36px）
            const cost = label === "表情" ? 34 : (outerLeft === 0 ? 38 : 36);
            if (rem < cost) continue;
            rem -= cost;
            if (label !== "表情") outerLeft++;
            left.push(label);
        }
    } else {
        // 左侧 52px 包含「更多」和留白，右侧 50px 留给发送键，正文至少留 80px。
        const buttonSpace = width - 52 - 50 - 80;
        right = buttonSpace >= 32 && available.has(lay.right) ? lay.right : "";
        const leftSlots = Math.max(0, Math.floor((buttonSpace - (right ? 32 : 0)) / 32));
        left = lay.pinned.filter(label => available.has(label)).slice(0, leftSlots);
    }
    icons.forEach((x, i) => {
        const pin = x.label === right || left.includes(x.label);
        x.el.classList.toggle("liuli-pinned", pin);
        x.el.classList.toggle("liuli-in-menu", !pin);
        const k = lay.order.indexOf(x.label);
        x.el.style.setProperty("order", String(k >= 0 ? k : 500 + i));
    });
    return { left, right };
}

export function nativeBarItem(label) {
    const x = barIcons().find(y => y.label === label);
    return x ? x.item : null;
}

/* ════════════════ 3. 左侧边栏 ════════════════ */
function stableNavKey(key) {
    if (typeof key !== "string") return "";
    return key
        .replace(/^([上下]:.+?)\s*\d+\+?\s*(?:条未读|个未读|条新消息|个通知|条通知|条消息)$/, "$1")
        .replace(/^([上下]:.+?)\s*(?:有新动态|有更新|新消息)$/, "$1")
        .trim();
}

function labelOf(n) {
    const own = n.getAttribute("aria-label");
    if (own) return own;
    const c = n.querySelector("[aria-label]");
    return c ? c.getAttribute("aria-label") : "";
}

function navEntries() {
    const out = [];
    document.querySelectorAll(".sidebar__nav > .nav-item").forEach(n => {
        const lab = norm(labelOf(n));
        if (lab) out.push({ el: n, key: stableNavKey("上:" + lab) });
    });
    document.querySelectorAll(".sidebar__menu .func-menu__item").forEach(n => {
        const lab = norm(labelOf(n));
        if (lab) out.push({ el: n, key: stableNavKey("下:" + lab) });
    });
    return out;
}

export function navName(key) {
    const [pos, lab] = [key.slice(0, 1), key.slice(2)];
    const dup = loadSeen().nav.filter(k => k.slice(2) === lab).length > 1;
    return dup ? lab + "（" + (pos === "上" ? "上方" : "底部") + "）" : lab;
}

export function applyNav() {
    const list = navEntries();
    if (!list.length) return;
    syncNavSeen(list.map(x => x.key));
    const hidden = loadLayout().navHidden || [];
    list.forEach(x => {
        const h = hidden.indexOf(x.key) >= 0;
        if (h) { if (x.el.dataset.liuliHide !== "1") x.el.dataset.liuliHide = "1"; }
        else if (x.el.dataset.liuliHide) delete x.el.dataset.liuliHide;
    });
}

/* ════════════════ 汇总 ════════════════ */
let onBarChange = null;
export function applyAll() {
    try {
        const cfg = loadLayout();
        document.body.toggleAttribute("data-liuli-menu-compact", !!cfg.menuCompact);
        if (document.body.dataset.liuliTb !== "native") document.body.dataset.liuliTb = "native";
        /* 左侧导航栏「固定」（需求 B）：body[data-liuli-nav-pin]，
         * 固定时的排版还原写在后加载的 layout-custom.css 里。
         * renderer/index.js 的 installRevealTracker 看到这个属性就不再展开 / 收起导航。
         * 顺手清掉「展开」标记：切到固定后鼠标不动时，残留下的 data-liuli-r-nav
         * 会让 CSS 继续按展开态算材质（唯一一处跨模块清理）。 */
        document.body.toggleAttribute("data-liuli-nav-pin", !!cfg.navPin);
        if (cfg.navPin) {
            if (document.body.dataset.liuliRNav) delete document.body.dataset.liuliRNav;
            document.getElementById("liuli-nav-handle")?.removeAttribute("data-liuli-sidebar-hover");
        }
        applyNav();
        const bar = applyBar();
        document.querySelectorAll(".q-context-menu.aio-right-click-menu").forEach(applyMenu);
        if (onBarChange) onBarChange(bar);
    } catch (e) { /* 静默 */ }
}

export function installLayout(barChanged) {
    onBarChange = barChanged;
    watchMenus();
    addEventListener("storage", e => {
        if (e.key === KEY || e.key === null) {
            layoutEditVersion++;
            layoutCache = readStorageObject(KEY);
            applyAll();
        }
        if (e.key === SEEN_KEY || e.key === null) {
            seenEditVersion++;
            seenCache = readStorageObject(SEEN_KEY);
        }
    });
    applyAll();
    void hydrateLayout();
}

/* ════════════════ 设置页 ════════════════ */
function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
}
function iconBtn(svg, title) {
    const b = el("button", "liuli-lo-btn");
    b.type = "button";
    b.title = title;
    b.innerHTML = svg;
    return b;
}
function seg(host, label, pairs, cur, onPick) {
    const row = el("div", "liuli-wp-fit liuli-mode-row");
    row.appendChild(el("span", "", label));
    const s = el("div", "liuli-seg");
    pairs.forEach(([v, t]) => {
        const b = el("button", "liuli-seg__item" + (v === cur ? " is-active" : ""), t);
        b.type = "button";
        b.addEventListener("click", () => { s.querySelectorAll(".liuli-seg__item").forEach(x => x.classList.toggle("is-active", x === b)); onPick(v); });
        s.appendChild(b);
    });
    row.appendChild(s);
    host.appendChild(row);
}

/* 可排序名单：每行 ↑ ↓；divider > 0 时在第 divider 行后画分界线 */
function sortList(host, items, opts) {
    const box = el("div", "liuli-lo-list");
    host.appendChild(box);
    function draw() {
        box.innerHTML = "";
        if (!items.length) { box.appendChild(el("div", "liuli-field__hint", opts.empty)); return; }
        items.forEach((name, i) => {
            if (opts.divider && i === opts.divider()) box.appendChild(el("div", "liuli-lo-divider", opts.dividerText));
            const row = el("div", "liuli-lo-row");
            if (opts.isOff && opts.isOff(name)) row.classList.add("is-off");
            row.appendChild(el("span", "liuli-lo-name", opts.nameOf ? opts.nameOf(name) : name));
            if (opts.sortable !== false) {
                const up = iconBtn(ICON_UP, "上移"), down = iconBtn(ICON_DOWN, "下移");
                up.disabled = i === 0;
                down.disabled = i === items.length - 1;
                up.addEventListener("click", () => { items.splice(i - 1, 0, items.splice(i, 1)[0]); opts.onChange(items); draw(); });
                down.addEventListener("click", () => { items.splice(i + 1, 0, items.splice(i, 1)[0]); opts.onChange(items); draw(); });
                row.appendChild(up);
                row.appendChild(down);
            }
            if (opts.toggle) {
                const off = opts.isOff(name);
                const t = iconBtn(off ? ICON_HIDE : ICON_SHOW, off ? "已隐藏，点击显示" : "点击隐藏");
                t.addEventListener("click", () => { opts.toggle(name); draw(); });
                row.appendChild(t);
            }
            box.appendChild(row);
        });
        if (opts.divider && opts.divider() >= items.length) box.appendChild(el("div", "liuli-lo-divider", opts.dividerText));
    }
    draw();
    return draw;
}

export function addSettingsGroup(host, title, description, open = false) {
    const card = el("details", "liuli-settings-group");
    card.open = open;
    const header = el("summary", "liuli-settings-group__header");
    header.append(el("span", "liuli-settings-group__title", title),
        el("span", "liuli-settings-group__description", description));
    const content = el("div", "liuli-settings-group__content");
    card.append(header, content);
    host.appendChild(card);
    return content;
}

export function buildLayoutControls(host, expanded = new Set()) {
    // 设置页若先于磁盘读取完成，恢复后自动重建控件，避免只更新 DOM 样式却显示默认按钮。
    const pending = !layoutHydrated;
    const initialVersion = layoutEditVersion;
    void hydrateLayout().then(restored => {
        if (pending && restored && layoutEditVersion === initialVersion && host.isConnected) {
            rebuild();
        }
    });
    const cfg = loadLayout();
    const seen = loadSeen();
    const save = () => saveLayout(cfg);

    /* 右键菜单 */
    const menuGroup = addSettingsGroup(host, "右键菜单", "显示方式与菜单排序", expanded.has("右键菜单"));
    seg(menuGroup, "显示方式", [["0", "图标 + 文字"], ["1", "只显示图标"]], cfg.menuCompact ? "1" : "0", v => { cfg.menuCompact = v === "1"; save(); });
    menuGroup.appendChild(el("div", "liuli-field__hint", "调整消息右键菜单里各项的顺序。名单来自你右键过的消息，右键过图片、文件等消息后，对应的菜单项也会出现在这里。"));
    const menuItems = mergedOrder(cfg.menuOrder || [], seen.menu);
    sortList(menuGroup, menuItems, { empty: "先在聊天里右键一条消息，菜单项就会出现在这里。", onChange: list => { cfg.menuOrder = list.slice(); save(); } });
    const resetMenu = el("div", "liuli-field__hint liuli-lo-reset", "恢复默认顺序");
    resetMenu.addEventListener("click", () => { cfg.menuOrder = []; save(); rebuild(); });
    menuGroup.appendChild(resetMenu);

    /* 输入框 */
    const inputGroup = addSettingsGroup(host, "输入框按钮", "按钮数量与排序", expanded.has("输入框按钮"));
    const inputCard = inputGroup.closest("details");
    if (inputCard) inputCard.dataset.liuliOnlyInput = "tg telegram";
    const lay = barLayout();
    const barItems = lay.leftOrder.slice();
    if (!cfg.barOrder || !cfg.barOrder.length) cfg.barOrder = lay.order.slice();
    const rightRow = el("label", "liuli-wp-fit liuli-mode-row liuli-bar-right-setting");
    rightRow.appendChild(el("span", "", "右侧固定按钮"));
    const rightSelect = el("select", "liuli-bar-right-select");
    for (const label of ["", ...lay.order]) {
        const option = el("option", "", label || "无");
        option.value = label;
        rightSelect.appendChild(option);
    }
    rightSelect.value = lay.right;
    rightSelect.addEventListener("change", () => {
        cfg.barRight = rightSelect.value;
        save();
        rebuild();
        host.querySelector(".liuli-bar-right-select")?.focus();
    });
    rightRow.appendChild(rightSelect);
    inputGroup.appendChild(rightRow);
    const pinRow = el("div", "liuli-wp-fit liuli-mode-row");
    pinRow.appendChild(el("span", "", "左侧固定按钮数"));
    const stepper = el("div", "liuli-seg");
    const minus = el("button", "liuli-seg__item", "−");
    const num = el("span", "liuli-lo-num", "");
    const plus = el("button", "liuli-seg__item", "+");
    [minus, plus].forEach(b => { b.type = "button"; });
    stepper.appendChild(minus); stepper.appendChild(num); stepper.appendChild(plus);
    pinRow.appendChild(stepper);
    inputGroup.appendChild(pinRow);
    inputGroup.appendChild(el("div", "liuli-field__hint", "分界线上面的按钮固定在左侧，下面的收进「更多」。用箭头调顺序，把按钮挪过分界线就换了位置。"));
    let pinned = lay.pinned.length;
    const drawBar = sortList(inputGroup, barItems, {
        empty: "先打开一个聊天，输入框的按钮就会出现在这里。",
        divider: () => pinned,
        dividerText: "以上固定在左侧 · 以下在「更多」",
        onChange: list => {
            cfg.barOrder = list.slice();
            if (lay.right) cfg.barOrder.splice(lay.order.indexOf(lay.right), 0, lay.right);
            save();
        },
    });
    const syncNum = () => {
        num.textContent = String(pinned);
        minus.disabled = pinned <= 0;
        plus.disabled = pinned >= Math.min(6, barItems.length);
    };
    minus.addEventListener("click", () => { if (pinned > 0) { pinned--; cfg.barPinned = pinned; save(); syncNum(); drawBar(); } });
    plus.addEventListener("click", () => { if (pinned < Math.min(6, barItems.length)) { pinned++; cfg.barPinned = pinned; save(); syncNum(); drawBar(); } });
    syncNum();
    const resetBar = el("div", "liuli-field__hint liuli-lo-reset", "恢复默认");
    resetBar.addEventListener("click", () => { cfg.barOrder = []; cfg.barPinned = 1; cfg.barRight = ""; save(); rebuild(); });
    inputGroup.appendChild(resetBar);
    if (inputCard) {
        const inputLayout = document.body.dataset.liuliInputLayout || "tg";
        inputCard.hidden = !inputCard.dataset.liuliOnlyInput.split(" ").includes(inputLayout);
    }

    /* 左侧边栏 */
    const navGroup = addSettingsGroup(host, "左侧边栏", "导航栏与按钮显隐", expanded.has("左侧边栏"));
    /* 需求 B：导航栏「自动隐藏 / 固定」。固定时导航栏回到正常排版，
     * 占自己的一列，会话列表和右边内容跟着右移（见 layout-custom.css）。 */
    seg(navGroup, "导航栏", [["0", "自动隐藏"], ["1", "固定"]], cfg.navPin ? "1" : "0", v => {
        cfg.navPin = v === "1";
        save();
    });
    navGroup.appendChild(el("div", "liuli-field__hint", "固定后导航栏一直显示，不再盖在会话列表上。自动隐藏：鼠标移到窗口左边缘时滑出，移开收起。"));
    navGroup.appendChild(el("div", "liuli-field__hint", "点眼睛图标隐藏或显示侧边栏上的按钮。"));
    sortList(navGroup, seen.nav.slice(), {
        sortable: false,
        empty: "主界面打开后，侧边栏按钮就会出现在这里。",
        nameOf: navName,
        isOff: k => (cfg.navHidden || []).indexOf(k) >= 0,
        toggle: k => {
            const h = cfg.navHidden || (cfg.navHidden = []);
            const i = h.indexOf(k);
            if (i >= 0) h.splice(i, 1); else h.push(k);
            save();
        },
    });

    function rebuild() {
        const openGroups = new Set(Array.from(host.querySelectorAll(":scope > details[open] .liuli-settings-group__title"),
            title => title.textContent));
        host.replaceChildren();
        buildLayoutControls(host, openGroups);
    }
}

export function buildLayoutSection(host) {
    const box = el("div", "liuli-lo");
    host.appendChild(box);
    buildLayoutControls(box);
    return () => {
        const openGroups = new Set(Array.from(box.querySelectorAll(":scope > details[open] .liuli-settings-group__title"),
            title => title.textContent));
        box.replaceChildren();
        buildLayoutControls(box, openGroups);
    };
}
