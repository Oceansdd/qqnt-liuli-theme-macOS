import { isScrolling } from "./scroll-gate.js";
import { scheduleStick } from "./stick-avatars.js";
import { LL_REDUCED, llGroupKey, markSpeakersDirty, checkSideLists } from "./side-lists.js";

/* ---------- 气泡：把发送者名字/身份搬进气泡内部 ----------
 * TG 的样式（参考图）：
 *   ┌─────────────────────┐
 *   │ 群主 名字            │  ← 气泡内部顶部
 *   │ 消息内容             │
 *   │               18:57 │  ← 气泡内部右下
 *   └─────────────────────┘
 * QQ 的 .user-name 是气泡的兄弟节点，在气泡外面。
 * 消息变动后把它挪进 .msg-content-container，
 * 挪完打个标记，避免反复搬动。
 */
const llSenderHomes = new WeakMap();
function isImageOnlyContent(content) {
    let images = 0;
    function visit(node) {
        if (node.nodeType === Node.COMMENT_NODE) return true;
        if (node.nodeType === Node.TEXT_NODE) return !node.textContent.trim();
        if (node.nodeType !== Node.ELEMENT_NODE) return false;
        if (node.classList.contains("pic-element")) {
            images++;
            return true;
        }
        return ["DIV", "SPAN"].includes(node.tagName) &&
            [...node.classList].every(name => ["message-content", "mix-message__inner"].includes(name)) &&
            [...node.childNodes].every(visit);
    }
    return !!content && [...content.childNodes].every(visit) && images > 0;
}

export function moveSenderIntoBubble(containers = document.querySelectorAll(".message-container")) {
    try {
        const hideImageNames = document.body.hasAttribute("data-liuli-hide-image-names");
        for (var i = 0; i < containers.length; i++) {
            var mc = containers[i];
            var bubble = mc.querySelector(".msg-content-container");
            if (!bubble) continue;
            var name = mc.querySelector(":scope > .user-name") || bubble.querySelector(":scope > .user-name");
            if (!name) continue;
            if (document.body.dataset.liuliChatStyle !== "tg") {
                const home = llSenderHomes.get(name);
                if (home && bubble.contains(name)) {
                    const parent = mc.contains(home.parent) ? home.parent : mc;
                    parent.insertBefore(name, home.next?.parentNode === parent ? home.next : null);
                    delete bubble.dataset.liuliNamed;
                }
                llSenderHomes.delete(name);
                continue;
            }
            bubble.toggleAttribute("data-liuli-image-name-hidden", hideImageNames &&
                isImageOnlyContent(bubble.querySelector(":scope > .message-content")));
            if (bubble.contains(name)) continue;
            // 把姓名节点搬到气泡最前面
            llSenderHomes.set(name, { parent: name.parentNode, next: name.nextSibling });
            bubble.insertBefore(name, bubble.firstChild);
            bubble.dataset.liuliNamed = "1";
        }
    } catch (e) { /* 静默 */ }
}


/* ---------- 连续消息合并 ----------
 * TG 的规则：
 *   组内第一条 → 显示名字，隐藏头像
 *   组内中间   → 名字和头像都隐藏
 *   组内最后一条 → 隐藏名字，显示头像
 *   单条       → 名字 + 头像都显示
 * 发送者身份用「名字文本」判定（名字被搬进气泡后仍然可读），
 * 取不到名字时退回头像 src。
 */
function groupMessages(list = document.querySelectorAll(".message-container")) {
    const style = document.body.dataset.liuliChatStyle;
    if (style === "classic") return;
    try {


        // ⚠️ 不能用整个 .user-name 的文本：指针悬停时 QQ 会往里插 .send-time 时间戳，
        // key 一变这条就被判成 single，名字/头像跳出来、和上下条分开。
        // 优先用头像的 aria-label（发送者昵称，悬停不变），再退到昵称本身的 span。
        function keyOf(mc) {
            var av = mc.querySelector(":scope > .avatar-span");
            var lbl = av && av.getAttribute("aria-label");
            if (lbl) return lbl;
            var nick = mc.querySelector(".user-name > .text-ellipsis");
            if (nick) {
                var t = (nick.textContent || "").trim();
                if (t) return t;
            }
            var img = mc.querySelector('[class*="avatar"] img');
            if (img && img.src) return img.src;
            return "";
        }

        const tim = style === "tim";
        function textRow(row) {
            const bubble = row.querySelector(".msg-content-container");
            const content = bubble?.querySelector(":scope > .message-content");
            return !!content &&
                !bubble.matches(".container--personalization, .ark-msg-content-container, .ptt-message__container") &&
                !!content.querySelector('.text-element, .face-element img[data-role="qqFace"], .face-element img.face-element__icon') &&
                !content.querySelector('.pic-element, .file-element, .video-element, .market-face-element, .ptt-element, .ark-view-message, .forward-msg, [class*="lottie"]');
        }
        const info = new Map();
        function read(row) {
            if (!info.has(row)) info.set(row, { key: keyOf(row), text: tim && textRow(row) });
            return info.get(row);
        }
        const adjacent = (a, b) => {
            const first = a.closest(".ml-item");
            const second = b.closest(".ml-item");
            return a.closest(".chat-msg-area") === b.closest(".chat-msg-area") &&
                (!first || !second || first === second || first.nextElementSibling === second);
        };

        for (const mc of list) {
            const { key, text } = read(mc);
            const prev = neighbor(mc, true);
            const next = neighbor(mc, false);
            const prevSame = key && prev && adjacent(prev, mc) && read(prev).key === key;
            const nextSame = key && next && adjacent(mc, next) && read(next).key === key;
            if (text) {
                const prevText = prevSame && read(prev).text;
                const nextText = nextSame && read(next).text;
                const corners = prevText ? (nextText ? "mid" : "last") : (nextText ? "first" : "single");
                if (mc.dataset.liuliTimText !== corners) mc.dataset.liuliTimText = corners;
            } else if (mc.hasAttribute("data-liuli-tim-text")) mc.removeAttribute("data-liuli-tim-text");
            if (!key) { if (mc.dataset.liuliG) delete mc.dataset.liuliG; continue; }
            var g;
            if (!prevSame && !nextSame) g = "single";
            else if (!prevSame && nextSame) g = "first";
            else if (prevSame && nextSame) g = "mid";
            else g = "last";
            if (mc.dataset.liuliG !== g) mc.dataset.liuliG = g;
        }
    } catch (e) { /* 静默 */ }
}


/* ---------- 引用块：只保留最外层那一条竖线 ----------
 * QQ 的引用结构是嵌套的（reply 里还有 reply），
 * 所以 [class*="reply"] 会给每一层都加一条 border-left，
 * 视觉上就是引用块左边好几条竖线。
 * 这里给最外层打 data-liuli-quote-root="1"，内层打 "0"，
 * CSS 只对 1 画线，0 全部清空。
 */
function markQuoteRoots(scope = document) {
    try {
        // 全部先归零（只看消息区、只看还没标过的：以前每次 DOM 变动都扫全页的 [class*=…]，滚动时很重）
        var all = scope.querySelectorAll('.chat-msg-area :is([class*="reply"], [class*="quote"]):not([data-liuli-quote-root])');
        for (var i = 0; i < all.length; i++) {
            if (all[i].dataset.liuliQuoteRoot !== "0") all[i].dataset.liuliQuoteRoot = "0";
        }
        // 只有 .reply-element 才是真正的引用块根。
        // ⚠️ 不要用"父级链里有没有 reply"判断：
        //   气泡根本身就叫 reply-message__container，
        //   那样会把每一层都判成嵌套，结果一条线都不画。
        var roots = scope.querySelectorAll(".reply-element");
        // 虚拟列表会复用节点：以前是根、现在不是的，改回 0
        var stale = scope.querySelectorAll('[data-liuli-quote-root="1"]:not(.reply-element)');
        for (var s = 0; s < stale.length; s++) stale[s].dataset.liuliQuoteRoot = "0";
        for (var j = 0; j < roots.length; j++) {
            if (roots[j].dataset.liuliQuoteRoot !== "1") roots[j].dataset.liuliQuoteRoot = "1";
        }
    } catch (e) { /* 静默 */ }
}

export function liuliMessagePass() {
    if (document.body.dataset.liuliChatStyle === "tg") moveSenderIntoBubble();
    groupMessages();
    markQuoteRoots();
    scheduleStick();          // 读位置的活放到下一帧，不在 DOM 变动回调里强制排版
}


/* ---------- 动效：新消息出现 / 切换会话 ----------
 * 虚拟列表滚动时也会挂新节点，不能见节点就播动画。
 * 用 .ml-item 的消息 id（递增的 64 位整数）判断：只有比当前会话已见过的
 * 最大 id 还新的，才是"刚收到/刚发出"的消息。换会话时只记基线、不播。 */
var llMsgSeen = { chat: null, max: null };
function llChatKey() {
    return llGroupKey();
}
function llMsgId(el) {
    try { return el && /^\d+$/.test(el.id) ? BigInt(el.id) : null; } catch (e) { return null; }
}
function llAtLiveTail() {
    const area = document.querySelector(".chat-msg-area");
    const scroller = area?.querySelector(".ml-root, #ml-root, .chat-msg-area__vlist") || area;
    if (!scroller) return false;
    const reversed = scroller.scrollTop < 0 || getComputedStyle(scroller).flexDirection === "column-reverse";
    return reversed ? Math.abs(scroller.scrollTop) <= 4
        : scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop <= 4;
}
function llMotionPass(added) {
    try {
        var key = llChatKey();
        if (!key) return;
        if (key !== llMsgSeen.chat || added === null) {
            const items = document.querySelectorAll(".chat-msg-area .ml-item[id]");
            if (!items.length) return;
            var m = key === llMsgSeen.chat ? llMsgSeen.max : null;
            llMsgSeen.chat = key;
            items.forEach(function (it) { var v = llMsgId(it); if (v !== null && (m === null || v > m)) m = v; });
            llMsgSeen.max = m;
            return;
        }
        if (!added || !added.length) return;
        const scrolling = performance.now() - (window.__llScrollT || 0) < 600;
        const animate = !LL_REDUCED && !scrolling && llAtLiveTail();
        added.forEach(function (it) {
            var v = llMsgId(it);
            if (v === null || llMsgSeen.max === null || v <= llMsgSeen.max) return;
            llMsgSeen.max = v;
            if (!animate) return;
            var mc = it.querySelector(".message-container");
            var w = it.querySelector(".message-content__wrapper");
            if (!mc || !w || !w.animate) return;
            var self = mc.classList.contains("message-container--self") || !!mc.querySelector(".container--self");
            w.style.transformOrigin = self ? "100% 100%" : "0% 100%";
            w.animate([
                { opacity: 0, transform: "translateY(12px) scale(0.92)" },
                { opacity: 1, transform: "translateY(-2px) scale(1.01)", offset: 0.7 },
                { opacity: 1, transform: "none" }
            ], { duration: 360, easing: "cubic-bezier(0.22, 1, 0.36, 1)" });
            var av = mc.querySelector(":scope > .avatar-span");
            if (av && av.animate && getComputedStyle(av).display !== "none") {
                av.animate([{ opacity: 0, transform: "scale(0.6)" }, { opacity: 1, transform: "none" }],
                    { duration: 300, delay: 60, easing: "cubic-bezier(0.3, 1.35, 0.45, 1)", fill: "backwards" });
            }
        });
    } catch (e) { /* 静默 */ }
}

let messageRoots = [];
let themeDirty = true;

function syncMessageRoots() {
    const roots = [...document.querySelectorAll(".chat-msg-area")];
    if (!roots.length) roots.push(document.body);
    if (roots.length === messageRoots.length && roots.every((el, i) => el === messageRoots[i])) return false;
    const obs = window.__liuliMsgObs;
    obs.disconnect();
    const previous = messageRoots;
    messageRoots = roots;
    for (const root of roots) {
        const options = { childList: true, subtree: true };
        if (root !== document.body) {
            options.characterData = true;
            options.attributeFilter = ["aria-label", "id", "src"];
        }
        obs.observe(root, options);
        if (previous.length && root !== document.body && !previous.includes(root)) collectSubtree(root);
    }
    scheduleMessages();
    return true;
}

function touchesMessages(rec) {
    if (rec.target.closest?.(".chat-msg-area")) return true;
    for (const node of rec.addedNodes) {
        if (node.nodeType !== 1) continue;
        if (node.matches(".message-container, .chat-msg-area") ||
            node.querySelector(".chat-msg-area, .message-container")) return true;
    }
    return false;
}

// 只查当前消息两侧的边界。时间条等没有消息的 ml-item 仍然阻断合并。
function edgeMessage(node, last) {
    if (!node || node.nodeType !== 1) return null;
    if (node.matches(".message-container")) return node;
    if (!last) return node.querySelector(".message-container");
    const rows = node.querySelectorAll(".message-container");
    return rows[rows.length - 1] || null;
}

function neighbor(row, previous) {
    const step = previous ? "previousElementSibling" : "nextElementSibling";
    const area = row.closest(".chat-msg-area");
    const item = row.closest(".ml-item");
    for (let el = row; el && el !== area; el = el.parentElement) {
        if (el === item) return edgeMessage(el[step], previous);
        for (let sib = el[step]; sib; sib = sib[step]) {
            const other = edgeMessage(sib, previous);
            if (other) return other;
        }
    }
    return null;
}

const changedRows = new Set();
const boundaryRows = new Set();
const newItems = new Set();
let frame = 0, deadline = 0;

function collectSubtree(node) {
    if (node.nodeType !== 1) return;
    if (node.matches(".message-container")) changedRows.add(node);
    else node.querySelectorAll(".message-container").forEach(row => changedRows.add(row));
    if (node.matches(".ml-item")) newItems.add(node);
    else node.querySelectorAll(".ml-item[id]").forEach(item => newItems.add(item));
}

function collectChange(record) {
    const el = record.target.nodeType === 1 ? record.target : record.target.parentElement;
    if (!el) return;
    const row = el.closest(".message-container");
    if (row) {
        changedRows.add(row);
        return;
    }
    if (record.type === "attributes") {
        if (el.matches(".ml-item")) collectSubtree(el);
        return;
    }
    if (record.type !== "childList") return;
    for (const node of record.addedNodes) collectSubtree(node);
    // 删除整行、时间条或行内的最后一条消息时，修正断点两侧仍存在的行。
    const item = el.closest(".ml-item");
    let before = record.previousSibling;
    let after = record.nextSibling;
    while (before && before.nodeType !== 1) before = before.previousSibling;
    while (after && after.nodeType !== 1) after = after.nextSibling;
    const left = edgeMessage(before, true) || edgeMessage(item?.previousElementSibling, true);
    const right = edgeMessage(after, false) || edgeMessage(item?.nextElementSibling, false);
    if (left) boundaryRows.add(left);
    if (right) boundaryRows.add(right);
}

function live(row) {
    return row.isConnected && (messageRoots[0] === document.body || row.closest(".chat-msg-area"));
}

function runMessages() {
    cancelAnimationFrame(frame);
    clearTimeout(deadline);
    frame = deadline = 0;
    if (window.__liuliPause) return;
    const rows = [...changedRows].filter(live);
    const affected = new Set([...boundaryRows].filter(live));
    const added = [...newItems].filter(live);
    changedRows.clear();
    boundaryRows.clear();
    newItems.clear();
    for (const row of rows) {
        affected.add(row);
        const left = neighbor(row, true), right = neighbor(row, false);
        if (left) affected.add(left);
        if (right) affected.add(right);
    }
    if (!affected.size && !added.length) return;
    try {
        if (document.body.dataset.liuliChatStyle === "tg") moveSenderIntoBubble(rows);
        groupMessages(affected);
        for (const row of rows) markQuoteRoots(row);
        if (added.length) llMotionPass(added);
        markSpeakersDirty();
        scheduleStick();
    } finally {
        window.__liuliMsgObs.takeRecords();
    }
}

// 从第一条变更开始合并到下一帧，后续滚动不会重置截止时间。
function scheduleMessages() {
    if (frame || window.__liuliPause || !(changedRows.size || boundaryRows.size || newItems.size)) return;
    frame = requestAnimationFrame(runMessages);
    deadline = setTimeout(runMessages, 120);
}

export function installMessageObserver() {
    if (window.__liuliMsgObs) return;
    window.__liuliMsgObs = new MutationObserver(records => {
        if (messageRoots[0] === document.body) {
            if (!records.some(touchesMessages)) return;
            syncMessageRoots();
        }
        themeDirty = true;
        for (const record of records) collectChange(record);
        scheduleMessages();
    });
    syncMessageRoots();
}

// 复用现有结构通知，整块重新挂载时只初始化新根。
export function markThemeDirty() {
    themeDirty = true;
    if (messageRoots.some(root => !root.isConnected)) syncMessageRoots();
}

export function installThemePasses({
    applyOverrides, fixContrast, normalizeColors, keepWindowControlsVisible,
    mountInputBar, ensureHoverEntries, llMarkdownPass, llLayoutPass
}) {
    let lastRoute, width, height;
    setInterval(() => {
        if (window.__liuliPause || isScrolling()) return;
        if (document.querySelector(".q-dialog-modal")) {
            mountInputBar();
            return;
        }
        const changed = lastRoute !== location.href || width !== innerWidth || height !== innerHeight;
        lastRoute = location.href;
        width = innerWidth;
        height = innerHeight;
        const refresh = themeDirty || changed;
        if (refresh) {
            themeDirty = false;
            applyOverrides();
            fixContrast();
            if (normalizeColors()) themeDirty = true;
        }
        // 保留窗口控件、隐藏输入区切换和多选退出的恢复路径。
        keepWindowControlsVisible();
        mountInputBar();
        syncMessageRoots();
        scheduleMessages();
        if (refresh) ensureHoverEntries();
        checkSideLists();
        if (refresh) {
            llMarkdownPass();
            llLayoutPass();
        }
    }, 1500);
}
