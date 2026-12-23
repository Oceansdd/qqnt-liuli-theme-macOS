import { noteScroll } from "./scroll-gate.js";

/* ---------- 头像吸附（TG 行为） ----------
 * 头像只在组内最后一条上渲染，自然位置在组底。
 * 组底滚出视口下沿时，用 transform 把头像往上推到视口下沿，
 * 但不超过组内第一条气泡的顶 —— 头像始终贴着这一组消息。
 * 原位置用气泡计算（transform 不影响气泡的 rect）。
 */
function stickAvatars() {
    if (document.body.dataset.liuliChatStyle === "classic") return;
    try {
        var vp = document.querySelector(".chat-msg-area__vlist") || document.querySelector(".chat-msg-area");
        if (!vp) return;
        var viewportBottom = vp.getBoundingClientRect().bottom;
        var limit = viewportBottom - 4;
        var list = vp.querySelectorAll(".message-container");
        var groupTop = null;
        // 先读完所有位置，再统一写入发生变化的位移。
        var writes = [];
        for (var i = 0; i < list.length; i++) {
            var mc = list[i];
            var g = mc.dataset.liuliG;
            // 虚拟列表可能从组中间开始，找到首个有效气泡后才可跳过中间行。
            if (g === "mid" && groupTop !== null) continue;
            // 用 wrapper 而不是 .msg-content-container：转发记录等卡片没有后者，
            // 而 wrapper 在普通消息里与气泡同框。
            var bubble = mc.querySelector(":scope > .message-content__wrapper") || mc.querySelector(".msg-content-container");
            if (!bubble) continue;
            var br = bubble.getBoundingClientRect();
            if (br.height < 1) continue;
            if (g === "first" || g === "single" || groupTop === null) groupTop = br.top;
            if (g !== "last" && g !== "single") continue;
            var av = mc.querySelector(":scope > .avatar-span");
            if (!av) continue;
            // 整组还在视口下方时无需吸附，只清除复用头像残留的位移。
            if (groupTop >= viewportBottom) {
                var previous = av.dataset.liuliTy;
                if (previous && previous !== "0") writes.push([av, "0"]);
                groupTop = null;
                continue;
            }
            // 组底回到视口内时直接归零，仍需清除上一次吸附的位移。
            var ty = 0;
            if (br.bottom > limit) {
                var natTop = br.bottom - (av.offsetHeight || 32);
                ty = Math.min(0, Math.max(groupTop - natTop, limit - br.bottom));
            }
            var offset = String(Math.round(ty));
            if (av.dataset.liuliTy !== offset) writes.push([av, offset]);
            groupTop = null;
        }
        for (var w = 0; w < writes.length; w++) {
            var a = writes[w][0], t = writes[w][1];
            a.dataset.liuliTy = t;
            a.style.transform = t === "0" ? "" : "translateY(" + t + "px)";
        }
    } catch (e) { /* 静默 */ }
}

var liuliStickRaf = 0;
export function scheduleStick() {
    if (liuliStickRaf) return;
    liuliStickRaf = requestAnimationFrame(function () {
        liuliStickRaf = 0;
        stickAvatars();
    });
}
export function installAvatarStick() {
    if (window.__liuliStickInstalled) return;
    window.__liuliStickInstalled = true;
    // scroll 不冒泡，用捕获阶段监听；只管消息区的滚动，rAF 合并
    document.addEventListener("scroll", function (e) {
        var t = e.target;
        noteScroll();
        if (t && t.closest && !t.closest(".chat-msg-area")) return;
        scheduleStick();
    }, { capture: true, passive: true });
    window.addEventListener("resize", scheduleStick);
}
