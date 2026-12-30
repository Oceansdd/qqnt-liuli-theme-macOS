import { deferDuringScroll } from "./scroll-gate.js";

/* ════════════════════════════════════════════════════════════
 * 侧栏列表：会话列表 / 群成员（2026-10-29）
 * ------------------------------------------------------------
 * 两个列表都是 QQ 的虚拟列表（Vue 管理），这里只做三类安全操作：
 *   1. 在 QQ 节点上写 data-liuli-* 标记，样式交给 lists.css；
 *   2. 用 Web Animations API 播动画（不改 style，Vue 无感）；
 *   3. 不插入、不移动任何节点。
 * ════════════════════════════════════════════════════════════ */
let llApplyPinGroups;
export let LL_REDUCED;
export function initSideLists(applyPinGroups) {
    llApplyPinGroups = applyPinGroups;
    LL_REDUCED = (function () { try { return matchMedia("(prefers-reduced-motion: reduce)").matches; } catch (e) { return false; } })();
}
var LL_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";

function llNorm(s) { return (s || "").replace(/\s+/g, " ").trim(); }

/* 容器可视范围内的元素，按屏幕位置从上到下（排除虚拟列表的测量副本） */
function llVisibleIn(container, sel) {
    var cr = container.getBoundingClientRect();
    var out = [];
    container.querySelectorAll(sel).forEach(function (el) {
        if (el.closest(".viewport-list__measure")) return;
        var r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2 || r.bottom < cr.top || r.top > cr.bottom) return;
        out.push({ el: el, top: r.top });
    });
    out.sort(function (a, b) { return a.top - b.top; });
    return out.map(function (o) { return o.el; });
}

/* 逐行上浮入场（DSH 会话列表 liuli-treeitem-rise 同款） */
function llRiseIn(els, step) {
    if (LL_REDUCED || !els.length || typeof els[0].animate !== "function") return;
    els.slice(0, 18).forEach(function (el, i) {
        try {
            el.animate([{ opacity: 0, transform: "translateY(14px)" }, { opacity: 1, transform: "none" }],
                { duration: 460, delay: i * (step || 26), easing: LL_EASE, fill: "backwards" });
        } catch (e) {}
    });
}

/* ── 会话列表：选中底色从旧位置滑到新位置 ──
 * 选中底色画在 .recent-contact-item--selected::before 上（lists.css），
 * 切换时对新选中项的 ::before 做 FLIP：从旧项的位置平移回来。
 * 用 data-contact-id 判断是否真的换了会话：虚拟列表滚动时会复用节点、
 * 重挂 --selected 类，id 不变就不动。 */
var llSel = { id: null, root: null, obs: null };
export function llWatchContactList() {
    var root = document.querySelector(".recent-contact");
    if (!root) {
        llSel.obs?.disconnect();
        llSel.root = llSel.obs = llSel.id = null;
        return;
    }
    if (llSel.root === root) {
        // 同一个列表从隐藏变为可见时，置顶模块可能还未挂载。
        window.__liuliPinGroups.refresh();
        return;
    }
    if (llSel.obs) llSel.obs.disconnect();
    llSel.root = root;
    llApplyPinGroups();
    var cur = llVisibleIn(root, ".recent-contact-item.recent-contact-item--selected")[0];
    llSel.id = cur ? cur.getAttribute("data-contact-id") : null;
    llSel.obs = new MutationObserver(function (recs) {
        var gained = null, lost = null;
        for (var i = 0; i < recs.length; i++) {
            var t = recs[i].target;
            if (!t.classList || !t.classList.contains("recent-contact-item")) continue;
            if (t.closest(".viewport-list__measure")) continue;
            var was = (recs[i].oldValue || "").indexOf("recent-contact-item--selected") >= 0;
            var now = t.classList.contains("recent-contact-item--selected");
            if (now && !was) gained = t;
            if (was && !now) lost = t;
        }
        if (!gained) return;
        var id = gained.getAttribute("data-contact-id");
        if (id === llSel.id) return;
        llSel.id = id;
        markSpeakersDirty();
        if (LL_REDUCED || typeof gained.animate !== "function") return;
        var nr = gained.getBoundingClientRect();
        var lr = lost && lost.isConnected ? lost.getBoundingClientRect() : null;
        try {
            if (lr && lr.height > 0) {
                var dy = Math.round(lr.top - nr.top);
                gained.animate([{ transform: "translateY(" + dy + "px)" }, { transform: "translateY(0)" }], {
                    duration: Math.min(460, 240 + Math.abs(dy) * 0.22),
                    easing: "cubic-bezier(0.3, 1.25, 0.45, 1)",
                    pseudoElement: "::before"
                });
            } else {
                gained.animate([{ opacity: 0, transform: "scale(0.94)" }, { opacity: "var(--ll-selection-alpha, 1)", transform: "none" }],
                    { duration: 260, easing: LL_EASE, pseudoElement: "::before" });
            }
        } catch (e) {}
    });
    llSel.obs.observe(root, { attributes: true, attributeFilter: ["class"], attributeOldValue: true, subtree: true });
    requestAnimationFrame(function () { llRiseIn(llVisibleIn(root, ".recent-contact-item"), 26); });
}

/* ── 群成员 ── */
/* 当前聊天里最近说话的人：名字 → 名次（0 = 最近一位，不含自己） */
function llRecentSpeakers() {
    var list = document.querySelectorAll(".chat-msg-area .message-container");
    var out = {}, rank = 0;
    for (var i = list.length - 1; i >= 0 && rank < 12 && i >= list.length - 60; i--) {
        var mc = list[i];
        if (mc.classList.contains("message-container--self") || mc.querySelector(".container--self")) continue;
        var av = mc.querySelector(":scope > .avatar-span");
        var n = llNorm(av && av.getAttribute("aria-label"));
        if (!n || Object.prototype.hasOwnProperty.call(out, n)) continue;
        out[n] = rank++;
    }
    return out;
}

/* #32.1b：当前群的稳定标识，给「管理人数」缓存当桶名。
 * 旧版直接取 `.chat-header .panel-header__title` 的整段文本，两个问题：
 *   1) 取不到时 llNorm() 返回 ""，所有群共用 llGM.staff[""] 同一个桶 → 人数串号；
 *   2) 标题里带着成员数「(260)」，有人进群 key 就变，缓存白丢。
 * 现在优先用会话列表选中项的 data-contact-id（切群才变）；
 * 但选中项可能比聊天标题晚一拍更新，名字对不上就不用，免得把人数写进别的群。
 * 退一级用标题里的群名（.chat-header__contact-name，不含成员数）。
 * 都取不到返回 ""——调用方据此跳过缓存（只按本次渲染结果展示）。 */
export function llGroupKey() {
    var name = "";
    try {
        var h = document.querySelector(".chat-header .chat-header__contact-name");
        name = llNorm((h && (h.getAttribute("aria-label") || h.textContent)) || "")
            .replace(/\(\s*\d+\s*\)\s*$/, "");
    } catch (e) { /* 静默 */ }
    try {
        var items = document.querySelectorAll(".recent-contact-item--selected[data-contact-id]");
        for (var i = 0; i < items.length; i++) {
            var el = items[i];
            if (el.closest && el.closest(".viewport-list__measure")) continue;
            var id = el.getAttribute("data-contact-id");
            if (!id) continue;
            if (name && llNorm(el.textContent).indexOf(name) < 0) continue;   // 名字对不上：多半还没切过去
            return "c:" + id;
        }
    } catch (e) { /* 静默 */ }
    return name ? "n:" + name : "";
}

var llGM = { key: null, staff: {} };   // staff: key -> { n: 人数, exact: 是否确定完整 }
function llGroupMembersPass() {
    try {
        var gm = document.querySelector(".group-member");
        if (!gm) { llGM.key = null; return true; }
        // 页面隐藏或群成员栏折叠不可见时跳过扫描，保留脏标记待展开或恢复可见后补刷
        if (document.hidden || gm.offsetWidth < 2 || gm.offsetHeight < 2) return false;
        var rows = gm.querySelectorAll(".group-user");
        if (!rows.length) return true;

        // 换群 → 成员行入场。
        // 标题先变，成员列表要等 QQ 拉完数据才换（2026-11-01 用户反馈：先给上一个群的成员播一遍入场动画，再突然刷新成新群）。
        // 所以换群时先记下当前（旧）成员的签名，等签名变了、也就是新成员真的到了，再播动画；
        // 1.5 秒内没变（两个群前几位成员恰好一样）就不播了，免得晚一拍突然动一下。
        // #32.1b：换群判据换成稳定 key（会话 id / 群名）。以前用整段标题文本，
        // 标题里带着成员数「(260)」——人数一变化就被误判成"换群"。
        var key = llGroupKey();
        var host = gm.querySelector(".group-member-list") || gm;
        var sig = function () {
            return Array.prototype.slice.call(host.querySelectorAll(".group-user__name"), 0, 6)
                .map(function (n) { return n.textContent; }).join("|");
        };
        if (key && key !== llGM.key) {
            // 只有这次启动后第一次看到群成员栏才直接播；之后（包括中间切去私聊再回来）都等新成员到了再播
            var first = !llGM.seen;
            llGM.seen = true;
            llGM.key = key;
            if (first) {
                requestAnimationFrame(function () { llRiseIn(llVisibleIn(host, ".group-user"), 16); });
            } else {
                llGM.pendingSig = sig();
                llGM.pendingAt = Date.now();
            }
        } else if (llGM.pendingSig != null) {
            var now = sig();
            if (now !== llGM.pendingSig) {
                llGM.pendingSig = null;
                requestAnimationFrame(function () { llRiseIn(llVisibleIn(host, ".group-user"), 16); });
            } else if (Date.now() - llGM.pendingAt > 1500) {
                llGM.pendingSig = null;
            }
        }

        // 管理团队：群主 + 管理员排在最前面且连续，画成一整块
        var byIdx = {};
        rows.forEach(function (r) {
            var i = Number(r.getAttribute("data-index"));
            if (!isNaN(i)) byIdx[i] = r;
        });
        var isStaff = function (r) { return !!(r && r.querySelector(".group-member-label")); };
        // #22：QQ 会把「Q群管家」这类机器人管理排在管理员中间，它没有管理员标签。
        // 以前遇到它就当作管理团队结束：下面的管理员既不算进人数，也被画成另一块卡片。
        // 现在夹在两个管理之间的非管理行（往后 3 行内还有管理）算进这一块，但不计人数。
        var inBlock = {};
        var blockEnd = -1;   // 管理团队之后第一个普通成员的 index；-1 表示还没渲染到
        var started = !!byIdx[0];   // 第 0 行在不在：在才谈得上"从头数管理块"
        var j = 0;
        if (started) {
            while (byIdx[j]) {
                if (isStaff(byIdx[j])) { inBlock[j] = true; j++; continue; }
                var more = false;
                for (var k = 1; k <= 3 && byIdx[j + k]; k++) if (isStaff(byIdx[j + k])) { more = true; break; }
                if (j > 0 && more) { inBlock[j] = true; j++; continue; }
                break;
            }
            if (byIdx[j]) blockEnd = j;
        }
        // 第 0 行没渲染（列表滚下去了）时没法确定整块范围，退回只看自己有没有管理员标签
        var staffAt = function (i) { return started ? !!inBlock[i] : isStaff(byIdx[i]); };
        Object.keys(byIdx).forEach(function (key2) {
            var i = Number(key2), r = byIdx[i];
            var g = "";
            if (staffAt(i)) {
                var prev = i > 0 && (byIdx[i - 1] ? staffAt(i - 1) : true);
                var next = byIdx[i + 1] ? staffAt(i + 1) : true;
                g = !prev && !next ? "single" : !prev ? "first" : !next ? "last" : "mid";
            }
            if ((r.dataset.liuliStaff || "") !== g) {
                if (g) r.dataset.liuliStaff = g; else delete r.dataset.liuliStaff;
            }
        });
        /* 管理人数（#32.1b）：只数带管理员标签的行。
         *  - blockEnd >= 0：管理块整块都渲染出来了 → 精确值，写缓存；
         *  - 只渲染到块中间（大群分批/虚拟渲染）：这只能算「至少 N」，显示成 "N+"，
         *    绝不写死成精确值——v1.3.2 对 #22 的修补就回归在这里：首屏只看到一个
         *    管理员就把 1 缓存下来，之后很难再被覆盖，于是「22 人只显示 1 人」；
         *  - 第 0 行都没渲染（列表滚下去了）→ 什么都别猜：有缓存用缓存，没有就空着。
         * key 为空（拿不到会话 id / 群名）时既不读也不写缓存，避免所有群共用
         * llGM.staff[""] 一个桶导致人数串号。 */
        var exact = blockEnd >= 0;
        var counted = 0;
        for (var m = 0; m < (exact ? blockEnd : j); m++) if (byIdx[m] && isStaff(byIdx[m])) counted++;
        var rec = key ? llGM.staff[key] : null;
        if (key && started) {
            if (exact) {
                rec = { n: counted, exact: true };
                llGM.staff[key] = rec;
            } else if (counted > 0 && (!rec || (!rec.exact && counted > rec.n))) {
                rec = { n: counted, exact: false };   // 只是"至少 N"，不能盖掉已知的精确值
                llGM.staff[key] = rec;
            }
        }
        var span = gm.querySelector(".group-member-title > span");
        var showN = 0, showExact = false;
        if (started && exact) { showN = counted; showExact = true; }
        else if (rec && rec.n > 0) { showN = rec.n; showExact = !!rec.exact; }
        else if (started && counted > 0) { showN = counted; showExact = false; }
        if (span) {
            var want = showN > 0 ? (showExact ? String(showN) : showN + "+") : "";
            if ((span.dataset.liuliStaff || "") !== want) {
                if (want) span.dataset.liuliStaff = want; else delete span.dataset.liuliStaff;
            }
        }

        // 最近发言：头像亮一圈，最近 3 位呼吸
        var recent = llRecentSpeakers();
        rows.forEach(function (r) {
            var nm = r.querySelector(".group-user__name");
            var name = llNorm(nm && nm.textContent);
            var rank = Object.prototype.hasOwnProperty.call(recent, name) ? recent[name] : -1;
            var v = rank < 0 ? "" : rank < 3 ? "hot" : "1";
            if ((r.dataset.liuliActive || "") !== v) {
                if (v) r.dataset.liuliActive = v; else delete r.dataset.liuliActive;
            }
        });
        return true;
    } catch (e) { /* 静默 */ return true; }
}

// 监听列表自身，避免把消息区的每批虚拟行变动都送到侧栏。
const sideSelector = ".recent-contact, .group-member, .two-col-layout__aside, .chat-header";
let roots = [];
let sideDirty = true;
let speakersDirty = true;
let sideFrame = 0;

export function markSpeakersDirty() {
    speakersDirty = true;
}

function syncRoots() {
    const next = [...document.querySelectorAll(sideSelector)]
        .filter(el => !el.parentElement?.closest(sideSelector));
    if (next.length === roots.length && next.every((el, i) => el === roots[i])) return;
    const obs = window.__liuliSideObs;
    obs.disconnect();
    roots = next;
    for (const el of roots) {
        obs.observe(el, {
            subtree: true, childList: true, characterData: true,
            attributes: true, attributeFilter: ["data-index", "data-contact-id", "aria-label"]
        });
    }
    sideDirty = true;
}

function runSideLists() {
    if (document.hidden || window.__liuliPause || deferDuringScroll(runSideLists)) return;
    if (sideDirty) {
        llWatchContactList();
        sideDirty = false;
        speakersDirty = true;
    }
    if (speakersDirty || llGM.pendingSig != null) {
        if (llGroupMembersPass() !== false) speakersDirty = false;
    }
}

function scheduleSideLists() {
    sideDirty = true;
    if (sideFrame || deferDuringScroll(runSideLists)) return;
    sideFrame = requestAnimationFrame(() => {
        sideFrame = 0;
        runSideLists();
    });
}

export function installSideListObserver() {
    if (window.__liuliSideObs) return;
    window.__liuliSideObs = new MutationObserver(scheduleSideLists);
    document.addEventListener("visibilitychange", () => {
        if (!document.hidden && (sideDirty || speakersDirty)) scheduleSideLists();
    });
    syncRoots();
}

// 新挂的侧栏不在旧观察范围内，由既有定时器兜底发现。
export function checkSideLists() {
    syncRoots();
    // 同一节点从隐藏转为可见时未必会有子树变动。
    if (!sideDirty && llSel.root) window.__liuliPinGroups.refresh();
    runSideLists();
}
