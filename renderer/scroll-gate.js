// 共用原先 600 ms 的滚动窗口。头像 rAF 不进队列，只合并需要重扫的工作。
const quietMs = 600;
const pending = new Set();
let timer = 0;

export function noteScroll() {
    window.__llScrollT = performance.now();
}

function remaining() {
    const last = window.__llScrollT;
    return last == null ? 0 : quietMs - (performance.now() - last);
}

export function isScrolling() {
    return remaining() > 0;
}

function flush() {
    timer = 0;
    const delay = remaining();
    if (delay > 0 && pending.size) {
        timer = setTimeout(flush, Math.ceil(delay));
        return;
    }
    const jobs = [...pending];
    pending.clear();
    for (const run of jobs) run();
}

export function deferDuringScroll(run) {
    const delay = remaining();
    if (delay <= 0) {
        pending.delete(run);
        return false;
    }
    pending.add(run);
    if (!timer) timer = setTimeout(flush, Math.ceil(delay));
    return true;
}
