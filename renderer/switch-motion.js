// 适配自 LilycleHeart/qqnt-liuli-theme @ 46561c9 (MIT)
// 合并会话切换控制器与 switch-motion-guard，统一负责离场、入场与防卡死兜底
const SW_TITLE = ".aio .chat-header .panel-header__title";
const SW_AREA = ".chat-msg-area";
const SW_NOTICE = ".group-notice";
const SW_MEMBER = ".group-member";
const SW_OUT_FRAMES = [
    { opacity: 1, transform: "none" },
    { opacity: 0, transform: "translateY(-6px)" }
];
const SW_IN_FRAMES = [
    { opacity: 0, transform: "translateY(10px)" },
    { opacity: 1, transform: "none" }
];
const SW_MAX = 1500;
const LL_EASE = "cubic-bezier(0.22, 1, 0.36, 1)";

function isPinHeaderClick(event, item) {
    if (event.target?.closest?.(".liuli-pin-heading")) return true;
    if (item.closest?.(".recent-contact")?.getAttribute("data-liuli-pin-collapsed") === "1" &&
        item.hasAttribute?.("data-liuli-pin")) return true;
    const heading = item.querySelector(":scope > .liuli-pin-heading");
    if (!heading) return false;
    return event.clientY < Math.max(item.getBoundingClientRect().top, heading.getBoundingClientRect().bottom);
}

function isMainScope() {
    return document.body?.dataset?.liuliScope === "main";
}

function swText(el) {
    return el ? (el.textContent || "").replace(/\s+/g, " ").trim() : "";
}

function swMemberSig() {
    try {
        const gm = document.querySelector(SW_MEMBER);
        const host = gm ? gm.querySelector(".group-member-list") || gm : null;
        if (!host) return "";
        return Array.prototype.slice
            .call(host.querySelectorAll(".group-user__name"), 0, 6)
            .map(node => node.textContent || "")
            .join("|");
    } catch (e) {
        return "";
    }
}

function swVisibleItems(area) {
    const out = [];
    try {
        if (!area) return out;
        const cr = area.getBoundingClientRect();
        area.querySelectorAll(".ml-item").forEach(el => {
            if (el.closest(".viewport-list__measure")) return;
            const rect = el.getBoundingClientRect();
            if (rect.width < 2 || rect.height < 2) return;
            if (rect.bottom < cr.top || rect.top > cr.bottom) return;
            out.push(el);
        });
    } catch (e) {}
    return out;
}

export function installSwitchMotion({ motion, readMessageRecord, sidePaneMotion, onAreaReady } = {}) {
    window.__liuliSwitchMotion?.dispose?.();
    if (!isMainScope()) return { dispose() {}, peerKey: () => "" };

    let round = null;
    let raf = 0;
    let guardPending = null;
    let guardTimer = 0;
    let disposed = false;

    function peerKey(area = document.querySelector(SW_AREA)) {
        let key = "";
        for (const message of area?.querySelectorAll(".message") || []) {
            if (message.closest(".viewport-list__measure")) continue;
            const record = typeof readMessageRecord === "function" ? readMessageRecord(message) : null;
            const peer = record && (record.peerUid || record.peerUin);
            if (!peer || record.chatType == null) continue;
            const next = String(record.chatType) + ":" + String(peer);
            if (key && next !== key) return "";
            key = next;
        }
        return key;
    }

    function clearGuard() {
        guardPending = null;
        clearTimeout(guardTimer);
        guardTimer = 0;
        guardObserver.disconnect();
    }

    function finishHeldExit(area) {
        if (!area?.hasAttribute("data-ll-switching")) return;
        for (const animation of area.getAnimations()) {
            const effect = animation.effect;
            const timing = effect?.getTiming();
            const frames = effect?.getKeyframes();
            if (timing?.duration !== 120 || timing.fill !== "forwards" || frames?.length !== 2 ||
                Number(frames[0].opacity) !== 1 || Number(frames[1].opacity) !== 0 ||
                frames[1].transform !== "translateY(-6px)") continue;
            try { animation.finish(); } catch (e) {}
        }
    }

    const guardObserver = new MutationObserver(() => {
        if (!guardPending) return;
        const peer = peerKey();
        const title = swText(document.querySelector(SW_TITLE));
        if (title === guardPending.title && (!peer || peer === guardPending.peer)) return;
        const oldArea = guardPending.area;
        const area = document.querySelector(SW_AREA);
        finishHeldExit(oldArea);
        if (area && area !== oldArea && oldArea?.hasAttribute("data-ll-switching")) {
            area.setAttribute("data-ll-switching", "");
            holdArea(area);
        }
        if (area && area !== oldArea) finishHeldExit(area);
        clearGuard();
    });

    function swExit(exits, el) {
        if (!el || !el.isConnected || typeof el.animate !== "function") return;
        try {
            const animation = el.animate(SW_OUT_FRAMES, {
                duration: 120,
                easing: "cubic-bezier(0.4, 0, 1, 1)",
                fill: "forwards"
            });
            animation.startTime = document.timeline.currentTime;
            animation.finished.catch(() => {});
            exits.set(el, animation);
        } catch (e) {}
    }

    function holdArea(area) {
        if (!round || !area || round.exits.has(area)) return;
        swExit(round.exits, area);
        round.areaEl = area;
    }

    function swDropExit(exits, el) {
        if (!el) return;
        try {
            const animation = exits.get(el);
            if (animation) {
                animation.cancel();
                exits.delete(el);
            }
        } catch (e) {}
    }

    function swEnter(el) {
        if (!el || !el.isConnected || !motion?.play) return;
        try { motion.play(el, SW_IN_FRAMES, { duration: 220, easing: LL_EASE }); } catch (e) {}
    }

    function swAreaReady() {
        try {
            if (round?.areaEl) round.areaEl.removeAttribute("data-ll-switching");
            document.querySelectorAll(SW_AREA).forEach(el => el.removeAttribute("data-ll-switching"));
            if (typeof onAreaReady === "function") onAreaReady();
        } catch (e) {}
    }

    function swStopLoop() {
        if (raf) {
            cancelAnimationFrame(raf);
            raf = 0;
        }
    }

    function swDropAll(st) {
        st.exits.forEach(animation => { try { animation.cancel(); } catch (e) {} });
        st.exits.clear();
    }

    function swFinish(st) {
        swStopLoop();
        swDropAll(st);
        swAreaReady();
        if (round === st) round = null;
    }

    function swAbort() {
        clearGuard();
        if (round) swFinish(round);
    }

    function swStart() {
        swAbort();
        const titleEl = document.querySelector(SW_TITLE);
        const area = document.querySelector(SW_AREA);
        const notice = document.querySelector(SW_NOTICE);
        const st = {
            at: performance.now(),
            oldTitle: swText(titleEl),
            oldPeer: peerKey(area),
            oldMemberSig: swMemberSig(),
            exits: new Map(),
            titleEl,
            noticeEl: notice,
            noticeText: swText(notice),
            memberEl: document.querySelector(SW_MEMBER),
            areaEl: area,
            titleDone: false,
            noticeDone: false,
            membersDone: false,
            messagesDone: false,
            titleChanged: false,
            sampleId: "",
            sampleTop: 0,
            stable: 0
        };
        round = st;
        swExit(st.exits, st.titleEl);
        swExit(st.exits, st.areaEl);
        swExit(st.exits, st.noticeEl);
        swExit(st.exits, st.memberEl);
        if (area) area.setAttribute("data-ll-switching", "");
        guardPending = { title: st.oldTitle, peer: st.oldPeer, area };
        guardObserver.observe(document.body, { childList: true, subtree: true, characterData: true });
        guardTimer = setTimeout(clearGuard, SW_MAX + 100);
        raf = requestAnimationFrame(swTick);
    }

    function swCheckTitle(st) {
        if (st.titleDone) return;
        const el = document.querySelector(SW_TITLE);
        if (!el) return;
        const peer = peerKey();
        if (el === st.titleEl && swText(el) === st.oldTitle && (!peer || peer === st.oldPeer)) return;
        st.titleDone = true;
        st.titleChanged = true;
        swDropExit(st.exits, st.titleEl);
        swDropExit(st.exits, el);
        swEnter(el);
    }

    function swCheckNotice(st) {
        if (st.noticeDone) return;
        const el = document.querySelector(SW_NOTICE);
        if (el !== st.noticeEl) {
            st.noticeDone = true;
            swDropExit(st.exits, st.noticeEl);
            st.noticeEl = el;
            st.noticeText = swText(el);
            if (!el) return;
            swDropExit(st.exits, el);
            swEnter(el);
            return;
        }
        if (!el) return;
        const txt = swText(el);
        if (txt === st.noticeText) return;
        st.noticeText = txt;
        st.noticeDone = true;
        swDropExit(st.exits, el);
        swEnter(el);
    }

    function swCheckMembers(st) {
        if (st.membersDone) return;
        const el = document.querySelector(SW_MEMBER);
        if (!el) {
            if (!st.memberEl) { st.membersDone = true; return; }
            st.membersDone = true;
            swDropExit(st.exits, st.memberEl);
            return;
        }
        if (swMemberSig() === st.oldMemberSig) return;
        st.membersDone = true;
        swDropExit(st.exits, st.memberEl);
        swDropExit(st.exits, el);
    }

    function swCheckMessages(st) {
        if (st.messagesDone || !st.titleChanged) return;
        const area = document.querySelector(SW_AREA);
        if (!area) return;
        if (st.oldPeer) {
            const peer = peerKey(area);
            if (!peer || peer === st.oldPeer) return;
        }
        const prevArea = st.areaEl;
        st.areaEl = area;
        const bounds = area.getBoundingClientRect();
        const candidates = Array.from(area.querySelectorAll(".ml-item"))
            .filter(item => !item.closest(".viewport-list__measure"));
        const isVisible = rect => rect.width > 2 && rect.height > 2 &&
            rect.bottom >= bounds.top && rect.top <= bounds.bottom;
        let last = candidates.pop();
        let rect = last?.getBoundingClientRect();
        if (!rect || !isVisible(rect)) {
            last = null;
            for (let i = candidates.length - 1; i >= 0; i--) {
                const item = candidates[i];
                rect = item.getBoundingClientRect();
                if (isVisible(rect)) {
                    last = item;
                    break;
                }
            }
        }
        if (!last) {
            st.stable = 0;
            return;
        }
        const id = String(last.id || "");
        const top = rect.top;
        if (id && id === st.sampleId && Math.abs(top - st.sampleTop) < 0.5) st.stable++;
        else {
            st.stable = 0;
            st.sampleId = id;
            st.sampleTop = top;
        }
        if (st.stable < 2) return;
        st.messagesDone = true;
        (sidePaneMotion || window.__liuliSidePaneMotion)?.messageReady?.();
        swDropExit(st.exits, prevArea);
        swDropExit(st.exits, area);
        swEnter(area);
        motion?.enterMessages?.(swVisibleItems(area));
        swAreaReady();
    }

    function swTimeout(st) {
        try {
            if (!st.titleDone) {
                const el = document.querySelector(SW_TITLE);
                swDropExit(st.exits, st.titleEl);
                swDropExit(st.exits, el);
                swEnter(el);
            }
            if (!st.noticeDone) {
                const el = document.querySelector(SW_NOTICE);
                swDropExit(st.exits, st.noticeEl);
                swDropExit(st.exits, el);
                swEnter(el);
            }
            if (!st.membersDone) {
                swDropExit(st.exits, st.memberEl);
                swDropExit(st.exits, document.querySelector(SW_MEMBER));
            }
            if (!st.messagesDone) {
                (sidePaneMotion || window.__liuliSidePaneMotion)?.messageReady?.();
                const el = document.querySelector(SW_AREA);
                swDropExit(st.exits, st.areaEl);
                swDropExit(st.exits, el);
                swEnter(el);
            }
        } catch (e) {}
        swFinish(st);
    }

    function swTick() {
        raf = 0;
        const st = round;
        if (!st || disposed) return;
        try {
            if (document.hidden || motion?.reduced) {
                swAbort();
                return;
            }
            swCheckTitle(st);
            swCheckNotice(st);
            swCheckMembers(st);
            swCheckMessages(st);
            if (!st.messagesDone) {
                const area = document.querySelector(SW_AREA);
                if (area && !area.hasAttribute("data-ll-switching")) area.setAttribute("data-ll-switching", "");
            }
            if (st.titleDone && st.noticeDone && st.membersDone && st.messagesDone) {
                swFinish(st);
                return;
            }
            if (performance.now() - st.at > SW_MAX) {
                swTimeout(st);
                return;
            }
        } catch (e) {
            swTimeout(st);
            return;
        }
        raf = requestAnimationFrame(swTick);
    }

    function onPointerDown(event) {
        if (!isMainScope() || disposed || motion?.reduced || document.hidden) return;
        const item = event.target?.closest?.(".recent-contact-item");
        if (event.button !== 0 || !item || item.closest(".viewport-list__measure")) return;
        if (item.classList.contains("recent-contact-item--selected")) return;
        if (event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return;
        if (isPinHeaderClick(event, item)) return;
        swStart();
    }

    function onVisibility() {
        if (document.hidden) swAbort();
    }

    const api = {
        peerKey,
        holdArea,
        dispose() {
            if (disposed) return;
            disposed = true;
            swAbort();
            window.removeEventListener("pointerdown", onPointerDown, true);
            document.removeEventListener("visibilitychange", onVisibility);
            window.removeEventListener("hashchange", swAbort);
            if (window.__liuliSwitchMotion === api) delete window.__liuliSwitchMotion;
        }
    };

    window.addEventListener("pointerdown", onPointerDown, { capture: true, passive: true });
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("hashchange", swAbort);
    window.__liuliSwitchMotion = api;
    return api;
}
