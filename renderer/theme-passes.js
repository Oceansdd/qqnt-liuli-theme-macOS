import { isScrolling } from "./scroll-gate.js";
import { scheduleStick } from "./stick-avatars.js";
import { LL_REDUCED, llGroupKey, markSpeakersDirty, checkSideLists } from "./side-lists.js";
import { play as motionPlay } from "./motion.js";
import { readMessageRecord, readLoadedMessageSequence, classifyMessageRecord, timShapeOfRecord } from "./qq-bridge.js";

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
const transcriptVisibility = new WeakMap();
const pendingTranscripts = new Set();
const rowCache = new WeakMap();
let movingSender = false;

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

const MEDIA_SELECTOR = ".pic-element, .video-element, .file-element, .normal-file, .ptt-element, .market-face-element, .lottie-face-element";
const MEDIA_WRAPPERS = new Set([
    "message-content", "mix-message__inner", "markdown-message__inner",
    "message-content__wrapper", "file-message--content", "ptt-message__inner"
]);

function isVisibleTranscript(node, deferStyleReads = false) {
    if (!node || !node.textContent.trim()) {
        if (node) transcriptVisibility.delete(node);
        return false;
    }
    if (deferStyleReads) {
        if (transcriptVisibility.has(node)) return transcriptVisibility.get(node);
        const row = node.closest(".message-container");
        if (row) pendingTranscripts.add(row);
        return !node.closest("[hidden]") && node.style?.display !== "none" && node.style?.visibility !== "hidden";
    }
    try {
        let shown;
        if (typeof node.checkVisibility === "function") shown = node.checkVisibility({ checkVisibilityCSS: true });
        else {
            const style = getComputedStyle(node);
            shown = style.display !== "none" && style.visibility !== "hidden";
        }
        transcriptVisibility.set(node, shown);
        return shown;
    } catch (e) {
        return true;
    }
}

function isMediaOnlyContent(root, deferStyleReads = false) {
    if (!root) return false;
    let attachments = 0;
    function hasVisibleTranscript(node) {
        const texts = node.getElementsByClassName("ptt-element__bottom-area-text");
        for (let i = 0; i < texts.length; i++) {
            if (isVisibleTranscript(texts[i], deferStyleReads)) return true;
        }
        return false;
    }
    function visit(node) {
        if (node.nodeType === Node.COMMENT_NODE) return true;
        if (node.nodeType === Node.TEXT_NODE) return !node.textContent.trim();
        if (node.nodeType !== Node.ELEMENT_NODE) return false;
        if (node.matches(".reply-element, .ark-view-message, .forward-msg, .text-element, .text-normal")) return false;
        if (node.matches(MEDIA_SELECTOR)) {
            if (node.classList.contains("ptt-element") && hasVisibleTranscript(node)) return false;
            attachments++;
            return true;
        }
        return ["DIV", "SPAN"].includes(node.tagName) &&
            [...node.classList].every(name => MEDIA_WRAPPERS.has(name) || name === "msg-content-container" ||
                name.startsWith("container--") || name.includes("__container")) &&
            [...node.childNodes].every(visit);
    }
    return [...root.childNodes].every(visit) && attachments > 0;
}

function toggleAttr(el, name, enabled) {
    if (!el) return;
    if (el.hasAttribute(name) !== enabled) el.toggleAttribute(name, enabled);
}

function markTimestampOnly(containers) {
    const seen = new Set();
    for (let i = 0; i < containers.length; i++) {
        const mc = containers[i];
        const msg = mc?.closest?.(".message") || (mc?.classList?.contains("message") ? mc : null);
        if (!msg || seen.has(msg)) continue;
        seen.add(msg);
        const tsOnly = msg.children.length === 1 && msg.firstElementChild.classList.contains("message__timestamp");
        toggleAttr(msg, "data-liuli-ts-only", tsOnly);
    }
}

export function markAllTimestamps(scope = document) {
    const msgs = scope.querySelectorAll(".chat-msg-area .message");
    for (let i = 0; i < msgs.length; i++) {
        const msg = msgs[i];
        const tsOnly = msg.children.length === 1 && msg.firstElementChild.classList.contains("message__timestamp");
        toggleAttr(msg, "data-liuli-ts-only", tsOnly);
    }
}

export function syncRowMetadata(containers = document.querySelectorAll(".message-container"), deferStyleReads = false) {
    try {
        const hideMediaNames = document.body.hasAttribute("data-liuli-hide-image-names");
        const style = document.body.dataset.liuliChatStyle;
        for (let i = 0; i < containers.length; i++) {
            const mc = containers[i];
            const bubble = mc.querySelector(".msg-content-container");
            const content = bubble?.querySelector(":scope > .message-content");
            const fileBubble = mc.querySelector(".file-message--content");
            const wrapper = mc.querySelector(":scope > .message-content__wrapper");
            const mediaRoot = content || wrapper || bubble || fileBubble;
            const mediaOnly = hideMediaNames && isMediaOnlyContent(mediaRoot, deferStyleReads);
            toggleAttr(mc, "data-liuli-media-only", mediaOnly);
            if (content) {
                const hasText = content.getElementsByClassName("text-element").length > 0;
                toggleAttr(content, "data-liuli-has-text", hasText);
            }
            if (style === "tg" && bubble) {
                toggleAttr(bubble, "data-liuli-image-name-hidden", hideMediaNames &&
                    isImageOnlyContent(bubble.querySelector(":scope > .message-content")));
            }
        }
    } catch (e) { /* 静默 */ }
}

export function moveSenderIntoBubble(containers = document.querySelectorAll(".message-container")) {
    movingSender = true;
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
    } catch (e) { /* 静默 */ } finally {
        movingSender = false;
    }
}


/* ---------- 连续消息合并 ----------
 * TG 与 TIM 头像/昵称复用同一发送者分组（data-liuli-g），
 * TIM 的连续文字圆角（data-liuli-tim-text）、纯图片圆角（data-liuli-tim-pic）与头像分组解耦判断
 * 仅在虚拟窗口真实边缘（该方向无已挂载 .ml-item）读取只读 loadedMessageSequence 补全邻居
 */
const TIM_NON_TEXT_BUBBLE = ".container--personalization, .ptt-message__container, .mix-message__container--pic, .mix-message__container--image, .mix-message__container--market-face, .mix-message__container--lottie-face, .markdown-message__container--lottie-face, .ark-msg-content-container";
const TIM_INLINE_FACE = '.face-element img[data-role="qqFace"], .face-element img.face-element__icon';
const TIM_NON_TEXT_CONTENT = '.pic-element, .file-element, .video-element, .market-face-element, .ptt-element, .ark-view-message, .forward-msg, [class*="lottie"]';

function siblingItem(item, previous) {
    const step = previous ? "previousElementSibling" : "nextElementSibling";
    for (let sib = item?.[step]; sib; sib = sib[step]) {
        if (sib.classList?.contains("ml-item")) return sib;
    }
    return null;
}

function isSystemOrRecall(record) {
    if (!record) return false;
    return Number(record.msgType) === 5 || Number(record.recallTime) > 0;
}

function groupMessages(list = document.querySelectorAll(".message-container"), dirtySet = null) {
    const style = document.body.dataset.liuliChatStyle;
    if (style === "classic") {
        for (const mc of list) {
            if (mc.hasAttribute("data-liuli-g")) delete mc.dataset.liuliG;
            if (mc.hasAttribute("data-liuli-tim-text")) mc.removeAttribute("data-liuli-tim-text");
            if (mc.hasAttribute("data-liuli-tim-pic")) mc.removeAttribute("data-liuli-tim-pic");
            if (mc.hasAttribute("data-ll-avatar-host")) delete mc.dataset.llAvatarHost;
        }
        return;
    }
    try {
        const tim = style === "tim";
        const readRecord = typeof readMessageRecord === "function" ? readMessageRecord : () => null;
        const readSequence = typeof readLoadedMessageSequence === "function" ? readLoadedMessageSequence : () => null;
        const info = new Map();
        const sequences = new Map();

        function domKeyOf(mc) {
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

        function isTimTextRow(mc) {
            const bubble = mc.querySelector(".msg-content-container");
            if (!bubble || bubble.matches(TIM_NON_TEXT_BUBBLE)) return false;
            const content = bubble.querySelector(":scope > .message-content");
            if (!content) return false;
            let hasText = false;
            const texts = content.getElementsByClassName("text-element");
            for (let i = 0; i < texts.length; i++) {
                if (texts[i].textContent.trim()) { hasText = true; break; }
            }
            return (hasText || !!content.querySelector(TIM_INLINE_FACE)) &&
                !content.querySelector(TIM_NON_TEXT_CONTENT);
        }

        // TIM 纯图片：气泡本身是图片容器且正文只有图片，带文字、引用或其他附件的图片消息保持原样
        function isTimPicRow(mc) {
            const bubble = mc.querySelector(".msg-content-container");
            if (!bubble || !bubble.matches(".mix-message__container--pic, .mix-message__container--image") ||
                bubble.matches(".container--personalization")) return false;
            return isImageOnlyContent(bubble.querySelector(":scope > .message-content"));
        }

        function classifyRow(mc, area, wrapper) {
            let record = null;
            try { record = readRecord(mc) || null; } catch (e) {}
            const hasTypedRecord = !!(record && (record.msgType != null || Array.isArray(record.elements) || Number(record.recallTime) > 0));
            let recClass = null;
            let blocked = false;
            if (hasTypedRecord) {
                if (Array.isArray(record.elements)) {
                    recClass = classifyMessageRecord(record);
                    blocked = !recClass.groupable;
                } else {
                    blocked = isSystemOrRecall(record);
                }
            }
            let key = "";
            if (!blocked) {
                const sender = record && (record.senderUid || record.senderUin);
                if (sender && record.chatType != null && (record.peerUid || record.peerUin)) {
                    key = [record.chatType, record.peerUid || record.peerUin, sender].join(":");
                } else {
                    key = domKeyOf(mc);
                }
            }
            const allowText = !recClass || recClass.timText;
            const allowPic = !recClass || timShapeOfRecord(record) === "pic";
            return {
                key,
                record,
                text: tim && !blocked && allowText && isTimTextRow(mc),
                pic: tim && !blocked && allowPic && isTimPicRow(mc),
                area,
                wrapper,
                rowId: wrapper?.id || "",
                style
            };
        }

        function read(mc) {
            const existing = info.get(mc);
            if (existing) return existing;
            const area = mc.closest(".chat-msg-area");
            const wrapper = mc.closest(".ml-item");
            const rowId = wrapper?.id || "";
            let cached = rowCache.get(mc);
            const force = !dirtySet || dirtySet.has(mc);
            if (force || !cached || cached.style !== style || cached.area !== area ||
                cached.wrapper !== wrapper || cached.rowId !== rowId) {
                cached = classifyRow(mc, area, wrapper);
                rowCache.set(mc, cached);
            }
            info.set(mc, cached);
            return cached;
        }

        const adjacent = (a, b) => {
            if (!a.area || a.area !== b.area) return false;
            const ta = Number(a.record?.msgTime), tb = Number(b.record?.msgTime);
            if (ta > 0 && tb > 0 && tb < ta) return false;
            if (a.wrapper && b.wrapper && a.wrapper !== b.wrapper && a.wrapper.nextElementSibling !== b.wrapper) {
                return false;
            }
            return true;
        };

        // 仅在虚拟窗口真实边缘（该方向无任何已挂载 .ml-item）用已加载消息序列补全邻居
        function nativeBoundary(rowInfo, direction, textShape) {
            const { area, wrapper, record: current } = rowInfo;
            if (!current || !area || !wrapper) return false;
            if (siblingItem(wrapper, direction === "previous")) return false;
            if (!sequences.has(area)) {
                let seq = null;
                try { seq = readSequence(area) || null; } catch (e) {}
                sequences.set(area, seq);
            }
            const sequence = sequences.get(area);
            if (!sequence) return false;
            const neighbors = sequence.neighbors(current);
            const other = neighbors && neighbors[direction];
            const peer = current.peerUid || current.peerUin;
            const sender = current.senderUid || current.senderUin;
            if (!other || !peer || !sender ||
                String(other.chatType) !== String(current.chatType) ||
                String(other.peerUid || other.peerUin) !== String(peer) ||
                String(other.senderUid || other.senderUin) !== String(sender)) return false;
            const before = direction === "previous" ? other : current;
            const after = direction === "previous" ? current : other;
            if (Number(before.msgTime) > 0 && Number(after.msgTime) > 0 && Number(after.msgTime) < Number(before.msgTime)) {
                return false;
            }
            // 与 DOM 内 classifyRow 共用同一判定：媒体延续发送者/头像组，TIM 文字圆角仅允许文本与行内表情
            // TIM 连续圆角的邻居可以是文字或纯图片，二者相接处统一收成小圆角
            return textShape ? !!timShapeOfRecord(other) : classifyMessageRecord(other).groupable;
        }

        const updates = [];
        for (const mc of list) {
            const cur = read(mc);
            const prev = neighbor(mc, true);
            const next = neighbor(mc, false);
            const prevInfo = prev ? read(prev) : null;
            const nextInfo = next ? read(next) : null;
            const prevEdge = !prev;
            const nextEdge = !next;
            const prevDomSame = !!(cur.key && prevInfo && prevInfo.key === cur.key && adjacent(prevInfo, cur));
            const nextDomSame = !!(cur.key && nextInfo && nextInfo.key === cur.key && adjacent(cur, nextInfo));
            const prevSame = !!(cur.key && (prevDomSame || (prevEdge && nativeBoundary(cur, "previous", false))));
            const nextSame = !!(cur.key && (nextDomSame || (nextEdge && nativeBoundary(cur, "next", false))));
            let shape = null;
            if ((cur.text || cur.pic) && cur.key) {
                const prevShape = (prevDomSame && (prevInfo.text || prevInfo.pic)) || (prevEdge && nativeBoundary(cur, "previous", true));
                const nextShape = (nextDomSame && (nextInfo.text || nextInfo.pic)) || (nextEdge && nativeBoundary(cur, "next", true));
                shape = prevShape ? (nextShape ? "mid" : "last") : (nextShape ? "first" : "single");
            }
            const timCorners = cur.text ? shape : null;
            // 纯图片即使没有可用发送者键也要去掉衬边，按独立气泡处理
            const timPic = cur.pic ? (shape || "single") : null;
            const g = !cur.key ? "" : (!prevSame && !nextSame ? "single" : (!prevSame && nextSame ? "first" : (prevSame && nextSame ? "mid" : "last")));
            updates.push({ mc, g, timCorners, timPic });
        }
        for (const { mc, g, timCorners, timPic } of updates) {
            if (timCorners !== null) {
                if (mc.dataset.liuliTimText !== timCorners) mc.dataset.liuliTimText = timCorners;
            } else if (mc.hasAttribute("data-liuli-tim-text")) {
                mc.removeAttribute("data-liuli-tim-text");
            }
            if (timPic !== null) {
                if (mc.dataset.liuliTimPic !== timPic) mc.dataset.liuliTimPic = timPic;
            } else if (mc.hasAttribute("data-liuli-tim-pic")) {
                mc.removeAttribute("data-liuli-tim-pic");
            }
            if (!g) {
                if (mc.dataset.liuliG) delete mc.dataset.liuliG;
            } else if (mc.dataset.liuliG !== g) {
                mc.dataset.liuliG = g;
            }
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
        // 只有 .reply-element 才是真正的引用块根
        // 虚拟列表会复用节点：以前是根、现在不是的，改回 0
        var roots = scope.querySelectorAll(".reply-element");
        var stale = scope.querySelectorAll('[data-liuli-quote-root="1"]:not(.reply-element)');
        for (var s = 0; s < stale.length; s++) stale[s].dataset.liuliQuoteRoot = "0";
        for (var j = 0; j < roots.length; j++) {
            if (roots[j].dataset.liuliQuoteRoot !== "1") roots[j].dataset.liuliQuoteRoot = "1";
        }
    } catch (e) { /* 静默 */ }
}

export function liuliMessagePass() {
    moveSenderIntoBubble();
    syncRowMetadata();
    markAllTimestamps();
    groupMessages();
    markQuoteRoots();
    scheduleStick();
}


/* ---------- 动效：新消息出现 / 切换会话 ----------
 * 虚拟列表滚动时也会挂新节点，不能见节点就播动画
 * 用 .ml-item 的消息 id（递增的 64 位整数）判断：只有比当前会话已见过的
 * 最大 id 还新的，才是"刚收到/刚发出"的消息。换会话时只记基线、不播
 */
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
        const area = document.querySelector(".chat-msg-area");
        if (area?.hasAttribute("data-ll-switching")) return;
        const scrolling = performance.now() - (window.__llScrollT || 0) < 600;
        const animate = !LL_REDUCED && !scrolling && llAtLiveTail();
        added.forEach(function (it) {
            var v = llMsgId(it);
            if (v === null || llMsgSeen.max === null || v <= llMsgSeen.max) return;
            llMsgSeen.max = v;
            if (!animate) return;
            var mc = it.querySelector(".message-container");
            var w = it.querySelector(".message-content__wrapper");
            if (!mc || !w) return;
            var personalized = document.body.dataset.liuliChatStyle !== "tg" &&
                !!mc.querySelector(".msg-content-container.container--personalization");
            if (personalized) {
                w.style.removeProperty("transform-origin");
                motionPlay(w, [
                    { opacity: 0, transform: "translateY(10px)" },
                    { opacity: 1, transform: "none" }
                ], { duration: 280, easing: "cubic-bezier(0.22, 1, 0.36, 1)" });
            } else {
                var self = mc.classList.contains("message-container--self") || !!mc.querySelector(".container--self");
                w.style.transformOrigin = self ? "100% 100%" : "0% 100%";
                motionPlay(w, [
                    { opacity: 0, transform: "translateY(12px) scale(0.92)" },
                    { opacity: 1, transform: "translateY(-2px) scale(1.01)", offset: 0.7 },
                    { opacity: 1, transform: "none" }
                ], { duration: 360, easing: "cubic-bezier(0.22, 1, 0.36, 1)" });
            }
            var av = mc.querySelector(":scope > .avatar-span");
            if (av && getComputedStyle(av).display !== "none") {
                motionPlay(av, [{ opacity: 0, transform: "scale(0.6)" }, { opacity: 1, transform: "none" }],
                    { duration: 300, delay: 60, easing: "cubic-bezier(0.3, 1.35, 0.45, 1)" });
            }
        });
    } catch (e) { /* 静默 */ }
}

let messageRoots = [];
let themeDirty = true;

export function syncMessageRoots() {
    const body = document.body;
    const roots = body ? [...body.querySelectorAll(".chat-msg-area")] : [];
    const hasChat = roots.length > 0;
    if (body && body.hasAttribute("data-liuli-has-chat") !== hasChat) {
        body.toggleAttribute("data-liuli-has-chat", hasChat);
    }
    const obs = window.__liuliMsgObs;
    if (!obs || !body) return false;
    if (!hasChat) roots.push(body);
    if (roots.length === messageRoots.length && roots.every((el, i) => el === messageRoots[i])) return false;
    obs.disconnect();
    const previous = messageRoots;
    messageRoots = roots;
    if (previous.length) scheduleStick();
    const observedAncestors = new Set();
    for (const root of roots) {
        const options = { childList: true, subtree: true };
        if (root !== body) {
            options.characterData = true;
            options.attributeFilter = ["aria-label", "id", "src"];
        }
        obs.observe(root, options);
        if (root !== body) {
            for (let anc = root.parentElement; anc; anc = anc.parentElement) {
                if (observedAncestors.has(anc) || roots.includes(anc)) continue;
                observedAncestors.add(anc);
                obs.observe(anc, { childList: true });
            }
            if (previous.length && !previous.includes(root)) collectSubtree(root);
        }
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

// 只查当前消息两侧的边界，时间条等没有消息的 ml-item 仍然阻断合并
function edgeMessage(node, last) {
    if (!node || node.nodeType !== 1) return null;
    if (node.matches(".message-container")) return node;
    if (node.classList.contains("ml-item")) return node.querySelector(".message-container");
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
const deferredRows = new Set();
const deferredAffected = new Set();
const deferredAdded = new Set();
let frame = 0, deadline = 0;

function collectSubtree(node) {
    if (node.nodeType !== 1) return;
    if (node.matches(".message-container")) changedRows.add(node);
    else node.querySelectorAll(".message-container").forEach(row => changedRows.add(row));
    if (node.matches(".ml-item")) newItems.add(node);
    else node.querySelectorAll(".ml-item[id]").forEach(item => newItems.add(item));
}

function isSelfSenderMove(record) {
    if (!movingSender || record.type !== "childList") return false;
    const nodes = [...record.addedNodes, ...record.removedNodes];
    return nodes.length > 0 && nodes.every(node => node.nodeType === 1 && node.classList.contains("user-name"));
}

function collectChange(record) {
    if (isSelfSenderMove(record)) return;
    const el = record.target.nodeType === 1 ? record.target : record.target.parentElement;
    if (!el) return;
    const row = el.closest(".message-container");
    if (row) {
        if (record.type === "childList" && [...record.addedNodes, ...record.removedNodes].every(
            node => node.matches?.("[data-liuli-static-frame], .send-time"))) return;
        changedRows.add(row);
        return;
    }
    if (record.type === "attributes") {
        if (el.matches(".ml-item")) collectSubtree(el);
        return;
    }
    if (record.type !== "childList") return;
    for (const node of record.addedNodes) collectSubtree(node);
    if (record.removedNodes.length && !el.childElementCount && !el.closest(".ml-item")) scheduleStick();
    // 删除整行、时间条或行内的最后一条消息时，修正断点两侧仍存在的行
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

// 微任务同步段：在首帧布局与 QQ ResizeObserver 测高前完成搬昵称、元数据标记与局部合并
function prepareMessagesSync() {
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
    const dirtySet = new Set(rows);
    for (const row of affected) {
        const cached = rowCache.get(row);
        const wrapper = row.closest(".ml-item");
        if (cached && (cached.wrapper !== wrapper || cached.rowId !== (wrapper?.id || ""))) {
            dirtySet.add(row);
            const left = neighbor(row, true), right = neighbor(row, false);
            if (left) affected.add(left);
            if (right) affected.add(right);
        }
    }
    try {
        if (document.body.dataset.liuliChatStyle === "tg") moveSenderIntoBubble(rows);
        syncRowMetadata(rows, true);
        markTimestampOnly(rows);
        if (added.length) markTimestampOnly(added);
        groupMessages(affected, dirtySet);
    } finally {
        window.__liuliMsgObs?.takeRecords();
    }
    for (const row of rows) deferredRows.add(row);
    for (const row of affected) deferredAffected.add(row);
    for (const item of added) deferredAdded.add(item);
    scheduleDeferredMessages();
}

function runDeferredMessages() {
    cancelAnimationFrame(frame);
    clearTimeout(deadline);
    frame = deadline = 0;
    if (window.__liuliPause) return;
    if (changedRows.size || boundaryRows.size || newItems.size) prepareMessagesSync();
    const rows = [...deferredRows].filter(live);
    const affected = new Set([...deferredAffected].filter(live));
    const added = [...deferredAdded].filter(live);
    const transcripts = [...pendingTranscripts].filter(live);
    deferredRows.clear();
    deferredAffected.clear();
    deferredAdded.clear();
    pendingTranscripts.clear();
    if (!affected.size && !added.length && !transcripts.length) return;
    try {
        if (transcripts.length) syncRowMetadata(transcripts, false);
        for (const row of rows) markQuoteRoots(row);
        if (added.length) llMotionPass(added);
        markSpeakersDirty();
        scheduleStick(affected);
    } finally {
        window.__liuliMsgObs?.takeRecords();
    }
}

function scheduleDeferredMessages() {
    if (frame || window.__liuliPause || !(deferredRows.size || deferredAffected.size || deferredAdded.size || pendingTranscripts.size)) return;
    frame = requestAnimationFrame(runDeferredMessages);
    deadline = setTimeout(runDeferredMessages, 120);
}

// 兼容同步入口调用
function scheduleMessages() {
    prepareMessagesSync();
}

export function installMessageObserver() {
    if (window.__liuliMsgObs) return;
    window.__liuliMsgObs = new MutationObserver(records => {
        if (messageRoots[0] === document.body) {
            if (!records.some(touchesMessages)) return;
            syncMessageRoots();
        } else if (messageRoots.some(root => !root.isConnected)) {
            syncMessageRoots();
            if (messageRoots[0] === document.body) return;
        }
        let hasMessageRecord = false;
        let resynced = false;
        for (const record of records) {
            const target = record.target.nodeType === 1 ? record.target : record.target.parentElement;
            if (messageRoots[0] !== document.body && (!target || !target.closest(".chat-msg-area"))) {
                if (record.type === "childList" && touchesMessages(record)) {
                    if (!resynced) {
                        resynced = true;
                        syncMessageRoots();
                    }
                    hasMessageRecord = true;
                }
                continue;
            }
            hasMessageRecord = true;
            collectChange(record);
        }
        if (!hasMessageRecord) return;
        themeDirty = true;
        prepareMessagesSync();
    });
    syncMessageRoots();
}

// 复用现有结构通知，整块重新挂载时只初始化新根
export function markThemeDirty() {
    themeDirty = true;
    if (messageRoots.some(root => !root.isConnected)) syncMessageRoots();
}

export function installThemePasses({
    applyOverrides, fixContrast, normalizeColors, keepWindowControlsVisible,
    mountInputBar, ensureHoverEntries, llMarkdownPass, llLayoutPass
}) {
    let lastRoute, width, height;
    let hiddenSkipped = false;
    function runPass() {
        if (document.hidden) {
            hiddenSkipped = true;
            return;
        }
        if (window.__liuliPause || isScrolling()) return;
        hiddenSkipped = false;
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
        // 保留窗口控件、隐藏输入区切换和多选退出的恢复路径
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
    }
    setInterval(runPass, 1500);
    document.addEventListener("visibilitychange", () => {
        if (!document.hidden && hiddenSkipped) runPass();
    });
}
