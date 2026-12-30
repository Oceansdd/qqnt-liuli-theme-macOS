// 适配自 LilycleHeart/qqnt-liuli-theme @ 46561c9 (MIT)
const preference = typeof matchMedia === "function"
    ? matchMedia("(prefers-reduced-motion: reduce)")
    : { matches: false, addEventListener() {} };
const running = new Map();
const messages = new Set();
const rowEntries = new Set();
const enabled = () => !preference.matches && !document.hidden;

export function isReduced() {
    return !!preference.matches;
}

export function play(element, frames, options) {
    if (!enabled() || !element?.isConnected || typeof element.animate !== "function") return;
    running.get(element)?.cancel();
    const { rowEntry, ...nativeOptions } = options || {};
    const animation = element.animate(frames, { ...nativeOptions, fill: "backwards" });
    running.set(element, animation);
    if (rowEntry) rowEntries.add(element);
    else rowEntries.delete(element);
    const release = () => {
        if (running.get(element) === animation) running.delete(element);
        if (!running.has(element)) rowEntries.delete(element);
    };
    animation.finished.then(() => {
        release();
        animation.cancel();
    }, release);
    return animation;
}

function cancelAll() {
    for (const animation of running.values()) animation.cancel();
    running.clear();
    messages.clear();
    rowEntries.clear();
}

export function cancelEntries(scope) {
    for (const element of rowEntries) {
        if (!scope || element === scope || scope.contains(element)) {
            running.get(element)?.cancel();
            running.delete(element);
            rowEntries.delete(element);
        }
    }
}

preference.addEventListener("change", () => {
    if (preference.matches) cancelAll();
});
if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", () => {
        if (document.hidden) cancelAll();
    });
}

export function enterMessages(items) {
    if (!enabled() || !items?.length) return 0;
    const viewport = document.querySelector(".chat-msg-area");
    if (!viewport) return 0;
    const bounds = viewport.getBoundingClientRect();
    const top = Math.max(0, bounds.top);
    const bottom = Math.min(innerHeight, bounds.bottom);
    if (bottom <= top) return 0;
    const visible = [];
    // 先集中读取候选行几何，再统一启动动画，避免读写交错排版
    for (const item of [...new Set(items)].reverse()) {
        if (!item?.isConnected) continue;
        const rect = item.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0 || rect.bottom <= top || rect.top >= bottom) continue;
        visible.push(item);
        if (visible.length >= 16) break;
    }
    let started = 0;
    const showSkin = document.body?.dataset?.liuliChatStyle !== "tg";
    visible.forEach((item, index) => {
        const mc = item.querySelector(".message-container");
        const personalized = showSkin && !!mc?.querySelector(".msg-content-container.container--personalization");
        const self = !personalized && !!mc && (mc.classList.contains("message-container--self") || !!mc.querySelector(".container--self"));
        if (personalized) item.style.removeProperty("transform-origin");
        else item.style.transformOrigin = self ? "100% 100%" : "0% 100%";
        const frames = personalized
            ? [
                { opacity: 0, transform: "translateY(8px)" },
                { opacity: 1, transform: "none" }
            ]
            : [
                { opacity: 0, transform: "translateY(8px) scale(0.985)" },
                { opacity: 1, transform: "none" }
            ];
        const animation = play(
            item,
            frames,
            {
                duration: 240,
                delay: Math.min(index * 18, 144),
                easing: "cubic-bezier(0.22, 1, 0.36, 1)"
            }
        );
        if (animation) {
            messages.add(animation);
            started += 1;
            const release = () => messages.delete(animation);
            animation.finished.then(release, release);
        }
    });
    return started;
}

export const motion = Object.freeze({
    play,
    enterMessages,
    cancelEntries,
    get reduced() {
        return !!preference.matches;
    }
});

if (typeof window !== "undefined") {
    window.LiuliMotion = motion;
}
