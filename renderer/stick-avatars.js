import { noteScroll } from "./scroll-gate.js";

// TG 与 TIM 复用现有分组。正文行负责纵向定位，虚拟窗口截断时将已挂载边缘行晋升为临时头像宿主
const pending = new Set();
const observed = new Set();
const tracks = new Map();
const fallback = new Map();
let resize, frame = 0, full = false;

function content(row) {
    return row.querySelector(".msg-content-container") || row.querySelector(":scope > .message-content__wrapper");
}

function sibling(row, previous) {
    const item = row.closest(".ml-item");
    return (previous ? item?.previousElementSibling : item?.nextElementSibling)?.querySelector(".message-container");
}

function sameSide(a, b) {
    const selfA = a.classList.contains("message-container--self") || !!a.querySelector(".container--self");
    const selfB = b.classList.contains("message-container--self") || !!b.querySelector(".container--self");
    return selfA === selfB;
}

function groupLink(upper, lower) {
    if (!upper || !lower) return false;
    const upperItem = upper.closest(".ml-item");
    const lowerItem = lower.closest(".ml-item");
    if (upperItem && lowerItem && upperItem.nextElementSibling !== lowerItem) return false;
    if (upper.closest(".chat-msg-area") !== lower.closest(".chat-msg-area")) return false;
    const ug = upper.dataset.liuliG;
    const lg = lower.dataset.liuliG;
    return (ug === "first" || ug === "mid") && (lg === "mid" || lg === "last") && sameSide(upper, lower);
}

function setHostFlag(row, enabled) {
    if (!row) return;
    if (enabled) {
        if (row.dataset.llAvatarHost !== "1") row.dataset.llAvatarHost = "1";
    } else if (row.hasAttribute("data-ll-avatar-host")) {
        delete row.dataset.llAvatarHost;
    }
}

function clear(avatar, host) {
    avatar.style.removeProperty("--ll-avatar-start");
    avatar.style.removeProperty("--ll-avatar-end");
    if (avatar.hasAttribute("data-liuli-ty")) {
        avatar.style.removeProperty("transform");
        delete avatar.dataset.liuliTy;
    }
    const owner = host || tracks.get(avatar);
    if (owner) setHostFlag(owner, false);
    tracks.delete(avatar);
    fallback.delete(avatar);
}

function refresh(rows) {
    const position = document.body.dataset.liuliAvatarPosition === "top" ? "top" : "bottom";
    const isTop = position === "top";
    const active = ["tg", "tim"].includes(document.body.dataset.liuliChatStyle);
    const groups = new Map();
    const visited = new Set();

    if (active) {
        for (const row of rows) {
            if (!row.isConnected || !row.closest(".chat-msg-area")) continue;
            if (visited.has(row)) continue;
            const g = row.dataset.liuliG;
            if (!g) {
                visited.add(row);
                setHostFlag(row, false);
                continue;
            }
            // 沿已挂载且同向连续的分组链寻找当前可见首尾
            let head = row;
            while (head.dataset.liuliG === "mid" || head.dataset.liuliG === "last") {
                const prev = sibling(head, true);
                if (!groupLink(prev, head)) break;
                head = prev;
            }
            let tail = head;
            const members = [head];
            visited.add(head);
            while (tail.dataset.liuliG === "first" || tail.dataset.liuliG === "mid") {
                const next = sibling(tail, false);
                if (!groupLink(tail, next)) break;
                tail = next;
                members.push(tail);
                visited.add(tail);
            }
            if (!groups.has(head)) groups.set(head, { head, tail, members });
        }
    }

    const updates = new Map();
    const promotedHosts = new Set();
    for (const { head, tail, members } of groups.values()) {
        const host = isTop ? head : tail;
        const truncated = isTop ? host.dataset.liuliG !== "first" && host.dataset.liuliG !== "single"
            : host.dataset.liuliG !== "last" && host.dataset.liuliG !== "single";
        // 同组内非宿主行移除临时晋升标记并清理旧偏移
        for (const member of members) {
            if (member === host) continue;
            setHostFlag(member, false);
            const av = member.querySelector(":scope > .avatar-span");
            if (av && tracks.has(av)) clear(av, member);
        }
        const avatar = host.querySelector(":scope > .avatar-span");
        if (!avatar) {
            setHostFlag(host, false);
            continue;
        }
        const native = avatar.querySelector(":scope > .message-container__avatar") &&
            host.querySelector(".msg-content-container:is(.container--others, .container--self)");
        if (native && head === tail && host.dataset.liuliG === "single") {
            setHostFlag(host, false);
            continue;
        }
        if (truncated) {
            setHostFlag(host, true);
            promotedHosts.add(host);
        } else {
            setHostFlag(host, false);
        }
        const hostContent = content(host);
        if (!hostContent) continue;
        if (head === tail) {
            // 截断后仅剩单行挂载时，保留在当前正文行内且清零负偏移，不越过 tips
            updates.set(avatar, {
                host, start: hostContent, end: hostContent,
                prop: isTop ? "--ll-avatar-end" : "--ll-avatar-start",
                offset: native ? 0 : null, isTop
            });
        } else if (isTop) {
            const end = content(tail) || hostContent;
            const offset = native ? Math.min(0, hostContent.getBoundingClientRect().bottom - end.getBoundingClientRect().bottom) : null;
            updates.set(avatar, { host, start: hostContent, end, prop: "--ll-avatar-end", offset, isTop: true });
        } else {
            const start = content(head) || hostContent;
            const offset = native ? Math.min(0, start.getBoundingClientRect().top - hostContent.getBoundingClientRect().top) : null;
            updates.set(avatar, { host, start, end: hostContent, prop: "--ll-avatar-start", offset, isTop: false });
        }
    }

    for (const [avatar, host] of tracks) {
        if (!active || !host.isConnected || !host.contains(avatar) ||
            ((full || visited.has(host)) && !updates.has(avatar))) clear(avatar, host);
    }
    if (!active) {
        for (const el of document.querySelectorAll("[data-ll-avatar-host]")) setHostFlag(el, false);
    } else {
        for (const row of visited) {
            if (!promotedHosts.has(row) && row.hasAttribute("data-ll-avatar-host")) setHostFlag(row, false);
        }
    }
    for (const [avatar, { host, start, end, prop, offset, isTop: topMode }] of updates) {
        if (fallback.has(avatar) !== (offset === null)) clear(avatar, host);
        tracks.set(avatar, host);
        if (promotedHosts.has(host)) setHostFlag(host, true);
        if (offset === null) {
            avatar.style.removeProperty("--ll-avatar-start");
            avatar.style.removeProperty("--ll-avatar-end");
            fallback.set(avatar, { start, end, isTop: topMode });
        } else {
            const otherProp = prop === "--ll-avatar-end" ? "--ll-avatar-start" : "--ll-avatar-end";
            avatar.style.removeProperty(otherProp);
            if (avatar.style.getPropertyValue(prop) !== offset + "px") {
                avatar.style.setProperty(prop, offset + "px");
            }
        }
    }
    for (const row of observed) {
        if (active && row.isConnected && ["first", "mid", "last"].includes(row.dataset.liuliG)) continue;
        resize.unobserve(row);
        observed.delete(row);
    }
    for (const row of visited) {
        if (!resize || observed.has(row) || !["first", "mid", "last"].includes(row.dataset.liuliG)) continue;
        resize.observe(row, { box: "border-box" });
        observed.add(row);
    }
}

// 转发卡片或缺少原生头像子节点时，保留旧版位移路径，仅测量这些头像
function positionFallback() {
    const writes = [];
    for (const [avatar, { start, end, isTop }] of fallback) {
        const area = avatar.closest(".chat-msg-area");
        if (!area || !start.isConnected || !end.isConnected) { clear(avatar); continue; }
        const viewport = area.querySelector("#ml-root, .ml-root, .chat-msg-area__vlist") || area;
        const vr = viewport.getBoundingClientRect();
        const startRect = start.getBoundingClientRect();
        const endRect = end.getBoundingClientRect();
        let y;
        if (isTop) {
            const maxShift = Math.max(0, endRect.bottom - startRect.top - (avatar.offsetHeight || 32));
            y = endRect.bottom <= vr.top ? 0 : Math.max(0, Math.min(maxShift, Math.round(vr.top + 6 - startRect.top)));
        } else {
            const limit = Math.max(startRect.top + (avatar.offsetHeight || 32), vr.bottom - 4);
            y = startRect.top >= vr.bottom ? 0 : Math.min(0, Math.round(limit - endRect.bottom));
        }
        if (avatar.dataset.liuliTy !== String(y)) writes.push([avatar, y]);
    }
    for (const [avatar, y] of writes) {
        avatar.dataset.liuliTy = String(y);
        avatar.style.transform = y ? "translateY(" + y + "px)" : "";
    }
}

function queue() {
    if (frame || document.hidden) return;
    frame = requestAnimationFrame(() => {
        frame = 0;
        if (full || pending.size) refresh(full ? document.querySelectorAll(".chat-msg-area .message-container") : pending);
        full = false;
        pending.clear();
        if (fallback.size) positionFallback();
    });
}

export function scheduleStick(rows) {
    if (document.hidden) { pending.clear(); full = true; return; }
    if (!rows) full = true;
    else if (!full) for (const row of rows) pending.add(row);
    queue();
}

export function installAvatarStick() {
    if (window.__liuliStickInstalled) return;
    window.__liuliStickInstalled = true;
    resize = new ResizeObserver(entries => scheduleStick(entries.map(e => e.target)));
    document.addEventListener("scroll", e => {
        if (!e.target.closest?.(".chat-msg-area") || e.target.closest(".ll-md-pre, .ll-math")) return;
        noteScroll();
        if (fallback.size) queue();
    }, { capture: true, passive: true });
    document.addEventListener("visibilitychange", () => { if (!document.hidden) scheduleStick(); });
    window.addEventListener("resize", () => scheduleStick());
}
