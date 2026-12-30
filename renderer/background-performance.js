// 失焦/隐藏降载模块（基于 MIT 许可上游 SnowLora background-performance.js 适配为 ES Module）
// 显式由 renderer/index.js 在 shouldSkipTheme() 之后调用，避免污染 about:blank 与屏幕共享辅助窗
const STYLE_ID = "liuli-background-performance-style";
const BATCH_MS = 80;
const MAX_FRAME_PIXELS = 1048576;
const IMAGE_SCOPE = ".chat-msg-area,.recent-contact,.expression-panel";
const FRAME_PROPERTIES = [
    "display", "position", "top", "right", "bottom", "left", "inset", "box-sizing",
    "width", "height", "min-width", "max-width", "min-height", "max-height",
    "margin", "padding", "border", "border-radius", "box-shadow", "vertical-align",
    "align-self", "justify-self", "flex", "grid-area", "object-fit", "object-position",
    "opacity", "transform", "transform-origin", "filter", "clip-path",
    "overflow", "z-index", "float", "clear", "background"
];

function animatedSource(value) {
    return /(?:\.(?:gif|apng)(?:$|[?#/])|^data:image\/(?:gif|apng)[;,]|[/?_-](?:animated|dynamic)[/_-])/i.test(value || "");
}

function isStaticFrameNode(node) {
    return node?.nodeType === 1 && node.matches?.("[data-liuli-static-frame]");
}

export function installBackgroundPerformance(readMessageRecord) {
    window.__liuliBackgroundPerformance?.dispose();
    const frozen = new Map();
    const pausedVideos = new Map();
    const pausedDecorations = new Set();
    const userVideos = new WeakSet();
    const classification = new WeakMap();
    const pending = new Set();
    const pendingAnimations = new Map();
    let focused = document.hasFocus();
    let suspended = false;
    let work = 0;
    let disposed = false;

    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = "[data-liuli-static-frame]{pointer-events:none!important;user-select:none!important}";
    document.head.appendChild(style);

    function lookupRecord(image) {
        if (typeof readMessageRecord === "function") {
            const record = readMessageRecord(image);
            if (record) return record;
        }
        return window.LiuliQQ?.messageRecord?.(image) || null;
    }

    function isAnimatedImage(image) {
        if (!image.closest(IMAGE_SCOPE)) return false;
        const source = image.currentSrc || image.src;
        const old = classification.get(image);
        if (old && old.source === source) return old.animated;
        let canCache = true;
        // QQ 原生表情容器可能把 APNG 挂成普通 .png 地址，直接按装饰动图处理
        // 普通静态 .pic-element 仅在原生消息记录明确标记为动图时才冻结
        let animated = animatedSource(source) || animatedSource(image.dataset.path) ||
            !!image.closest('.market-face-element,.face-element,[data-is-animated="true"],[data-animated="true"]');
        if (!animated && image.closest(".pic-element")) {
            const message = image.closest(".message");
            const pictures = [...(message?.querySelectorAll(".pic-element") || [])];
            const index = pictures.indexOf(image.closest(".pic-element"));
            const elements = lookupRecord(image)?.elements;
            const record = Array.isArray(elements) ? elements.filter(el => el.picElement)[index]?.picElement : null;
            canCache = !!record;
            animated = !!record && (record.isGif === true || record.isAnimated === true ||
                animatedSource(record.fileName) || animatedSource(record.originImageUrl) || animatedSource(record.sourcePath));
        }
        if (canCache) classification.set(image, { source, animated });
        return animated;
    }

    function prepareFrame(image) {
        if (frozen.has(image) || !image.isConnected || !image.complete || !image.naturalWidth || !isAnimatedImage(image)) return;
        const appearance = getComputedStyle(image);
        if (appearance.display === "none" || appearance.visibility === "hidden") return;
        const rect = image.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const canvas = document.createElement("canvas");
        canvas.className = "liuli-static-frame";
        canvas.setAttribute("data-liuli-static-frame", "");
        canvas.setAttribute("aria-hidden", "true");
        // 按显示尺寸采样并限制单帧不超过 1MP，防止大图挂起时显存暴涨
        const scale = Math.min(
            1,
            Math.min(devicePixelRatio || 1, 2) *
                Math.max(rect.width / image.naturalWidth, rect.height / image.naturalHeight),
            Math.sqrt(MAX_FRAME_PIXELS / (image.naturalWidth * image.naturalHeight))
        );
        canvas.width = Math.max(1, Math.floor(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.floor(image.naturalHeight * scale));
        for (const property of FRAME_PROPERTIES) {
            canvas.style.setProperty(property, appearance.getPropertyValue(property));
        }
        canvas.style.setProperty("pointer-events", "none", "important");
        canvas.style.setProperty("animation", "none", "important");
        canvas.style.setProperty("transition", "none", "important");
        try {
            canvas.getContext("2d").drawImage(image, 0, 0, canvas.width, canvas.height);
        } catch (e) {
            return;
        }
        return {
            image,
            canvas,
            display: image.style.getPropertyValue("display"),
            priority: image.style.getPropertyPriority("display")
        };
    }

    function thawImage(image) {
        const state = frozen.get(image);
        if (!state) return;
        frozen.delete(image);
        state.canvas.remove();
        if (state.display) image.style.setProperty("display", state.display, state.priority);
        else image.style.removeProperty("display");
    }

    function automaticVideo(video) {
        if (window.LiuliVideoWallpaper?.ownsVideo?.(video)) return false;
        return video.id === "liuli-video-wallpaper" ||
            (video.muted && !userVideos.has(video) && (video.autoplay || video.loop || video.dataset.autoplay === "true"));
    }

    function pauseVideo(video) {
        if (!video.isConnected || video.paused || !automaticVideo(video)) return;
        if (!pausedVideos.has(video)) {
            pausedVideos.set(video, { source: video.currentSrc || video.src, stream: video.srcObject });
        }
        video.pause();
    }

    function pauseDecorations(animations) {
        // 仅暂停无限循环装饰动画，允许有限时长入场与切换动画自然播完
        for (const animation of animations) {
            if (animation.playState === "running" && animation.effect?.getTiming().iterations === Infinity) {
                animation.pause();
                pausedDecorations.add(animation);
            }
        }
    }

    function flush() {
        work = 0;
        if (!suspended || disposed) return;
        for (const image of [...frozen.keys()]) if (!image.isConnected) thawImage(image);
        for (const video of [...pausedVideos.keys()]) if (!video.isConnected) pausedVideos.delete(video);
        for (const animation of [...pausedDecorations]) if (!animation.effect?.target?.isConnected) pausedDecorations.delete(animation);
        // 读写分离：先收集动画与绘制静态帧，再统一写入 DOM，避免强制同步排版循环
        const animations = [];
        for (const [target, includePseudo] of pendingAnimations) {
            if (target.isConnected) {
                animations.push(...(target.getAnimations?.({ subtree: includePseudo }) || [])
                    .filter(animation => animation.effect?.target === target));
            }
        }
        pendingAnimations.clear();
        const frames = [];
        const videos = [];
        for (const media of pending) {
            if (media instanceof HTMLImageElement) {
                const frame = prepareFrame(media);
                if (frame) frames.push(frame);
            } else {
                videos.push(media);
            }
        }
        pending.clear();
        pauseDecorations(animations);
        for (const video of videos) pauseVideo(video);
        for (const state of frames) {
            if (state.image.isConnected) {
                frozen.set(state.image, state);
                state.image.before(state.canvas);
                state.image.style.setProperty("display", "none", "important");
            }
        }
    }

    function schedule() {
        if (!work) work = setTimeout(flush, BATCH_MS);
    }

    function queue(scope) {
        if (!suspended || !scope || scope.nodeType !== 1 || isStaticFrameNode(scope)) return;
        if (scope.matches?.("img,video")) pending.add(scope);
        else for (const media of scope.querySelectorAll?.("img,video") || []) pending.add(media);
        if (pending.size) schedule();
    }

    function resume() {
        for (const animation of pausedDecorations) {
            if (animation.playState === "paused" && animation.effect?.target?.isConnected) animation.play();
        }
        pausedDecorations.clear();
        for (const image of [...frozen.keys()]) thawImage(image);
        for (const [video, state] of pausedVideos) {
            if (video.isConnected && video.paused && automaticVideo(video) && video.srcObject === state.stream &&
                (video.currentSrc || video.src) === state.source) {
                video.play().catch(() => {});
            }
        }
        pausedVideos.clear();
    }

    function observeMutations() {
        observer.observe(document.body, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ["src", "srcset", "data-path"]
        });
    }

    function sync() {
        const next = document.hidden || !focused;
        if (next === suspended || disposed) return;
        suspended = next;
        document.body.toggleAttribute("data-liuli-background-idle", suspended);
        window.LiuliVideoWallpaper?.syncPlayback?.();
        if (suspended) {
            observeMutations();
            // 仅在前后台切换边界扫描一次存量动画，后续新增动画由 animationstart 增量接管
            pauseDecorations(document.body.getAnimations?.({ subtree: true }) || []);
            queue(document.body);
        } else {
            observer.disconnect();
            clearTimeout(work);
            work = 0;
            pending.clear();
            pendingAnimations.clear();
            resume();
        }
    }

    const onBlur = () => { focused = false; sync(); };
    const onFocus = () => { focused = true; sync(); };
    const onVisibility = () => {
        if (!document.hidden) focused = document.hasFocus();
        sync();
    };
    const onLoad = event => {
        if (event.target instanceof HTMLImageElement) queue(event.target);
    };
    const onPlay = event => {
        if (suspended && event.target instanceof HTMLVideoElement) pauseVideo(event.target);
    };
    const onAnimationStart = event => {
        if (!suspended || !event.target?.getAnimations) return;
        pendingAnimations.set(event.target, pendingAnimations.get(event.target) || !!event.pseudoElement);
        schedule();
    };
    const onPointer = event => {
        const video = event.target.closest?.("video") || event.target.closest?.(".video-element")?.querySelector("video");
        if (video && video.id !== "liuli-video-wallpaper") {
            userVideos.add(video);
            pausedVideos.delete(video);
        }
    };
    const onResize = () => {
        if (!suspended) return;
        // 失焦窗尺寸变化时重新按新显示尺寸生成静态帧
        for (const image of [...frozen.keys()]) {
            thawImage(image);
            queue(image);
        }
    };
    const observer = new MutationObserver(records => {
        if (!suspended) return;
        for (const record of records) {
            if (record.type === "attributes") {
                classification.delete(record.target);
                if (frozen.has(record.target)) thawImage(record.target);
                queue(record.target);
            } else {
                for (const node of record.addedNodes) queue(node);
                if (record.removedNodes.length && (frozen.size || pausedVideos.size || pausedDecorations.size)) {
                    const realRemoved = [...record.removedNodes].some(node => !isStaticFrameNode(node));
                    if (realRemoved) schedule();
                }
            }
        }
    });

    window.addEventListener("blur", onBlur);
    window.addEventListener("focus", onFocus);
    window.addEventListener("resize", onResize);
    document.addEventListener("visibilitychange", onVisibility);
    document.addEventListener("load", onLoad, true);
    document.addEventListener("play", onPlay, true);
    document.addEventListener("animationstart", onAnimationStart, true);
    document.addEventListener("pointerdown", onPointer, true);

    window.__liuliBackgroundPerformance = {
        get suspended() { return suspended; },
        get frozenImages() { return frozen.size; },
        get pausedVideos() { return pausedVideos.size; },
        refresh() {
            sync();
            if (suspended) {
                pauseDecorations(document.body.getAnimations?.({ subtree: true }) || []);
                queue(document.body);
            }
        },
        dispose() {
            disposed = true;
            observer.disconnect();
            clearTimeout(work);
            work = 0;
            pending.clear();
            pendingAnimations.clear();
            window.removeEventListener("blur", onBlur);
            window.removeEventListener("focus", onFocus);
            window.removeEventListener("resize", onResize);
            document.removeEventListener("visibilitychange", onVisibility);
            document.removeEventListener("load", onLoad, true);
            document.removeEventListener("play", onPlay, true);
            document.removeEventListener("animationstart", onAnimationStart, true);
            document.removeEventListener("pointerdown", onPointer, true);
            suspended = false;
            resume();
            document.body.removeAttribute("data-liuli-background-idle");
            window.LiuliVideoWallpaper?.syncPlayback?.();
            style.remove();
            delete window.__liuliBackgroundPerformance;
        }
    };
    sync();
}
