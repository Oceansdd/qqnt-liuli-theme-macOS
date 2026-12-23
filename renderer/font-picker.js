// 每种文字单独限定字符范围，避免中文字体自带的西文抢走数字，或反过来。
// 存本地字体的 PostScript 名，其他窗口和下次启动不必再请求枚举权限。
export const FONT_SET_KEY = "liuli-font-set";
const ranges = {
    latin: "U+0020-007E,U+00A0-024F,U+0300-036F,U+1E00-1EFF,U+2000-206F,U+20AC,U+FB00-FB06",
    zh: "U+2E80-2FFF,U+3000-303F,U+3100-312F,U+31A0-31BF,U+31C0-31EF,U+3400-4DBF,U+4E00-9FFF,U+F900-FAFF,U+FE10-FE1F,U+FE30-FE4F,U+FF01-FF60,U+20000-323AF"
};
const presets = {
    latin: { family: "SF Pro", regular: "SFPro-Regular", bold: "SFPro-Bold" },
    zh: { family: "PingFang SC", regular: "PingFangSC-Regular", bold: "PingFangSC-Semibold" }
};
const names = {
    "PingFang SC": "苹方 · 简", "PingFang TC": "苹方 · 繁", "Songti SC": "宋体 · 简",
    "Kaiti SC": "楷体 · 简", "Heiti SC": "黑体 · 简", "Microsoft YaHei": "微软雅黑",
    "SF Pro": "旧金山", "SF Pro Text": "旧金山 正文", "SF Pro Display": "旧金山 标题"
};
const safeName = s => typeof s === "string" && s.trim() && s.length <= 128 && !/["'\\;{}<>\x00-\x1f]/.test(s);
// 旧版可能把同一粗体同时写进 regular 和 bold，读取时只回退受影响的类别。
const heavyFace = /(?:bold|black|heavy|粗体|粗體|粗黑)(?:MT)?$/i;
function savedFonts() {
    try {
        const raw = localStorage.getItem(FONT_SET_KEY);
        if (raw === null) return null;
        const value = JSON.parse(raw);
        const result = {};
        for (const key of Object.keys(ranges)) {
            const f = value?.[key];
            if (safeName(f?.family) && safeName(f.regular) &&
                f.regular !== f.bold && !heavyFace.test(f.regular)) result[key] = f;
        }
        return result;
    } catch (e) {
        console.warn("[liuli] 读取字体集失败，沿用单字体设置", e);
        return null;
    }
}

// 预览与实用字体使用不同别名。只有选择变化时才更新规则。
function fontStack(fonts, scope) {
    let css = "";
    const stack = [];
    for (const [key, range] of Object.entries(ranges)) {
        const f = fonts[key];
        if (!f) continue;
        const alias = "Liuli-" + scope + "-" + key;
        for (const [weight, ps] of [[400, f.regular], [700, f.bold]]) {
            if (!safeName(ps)) continue;
            css += '@font-face{font-family:"' + alias + '";src:local("' + ps +
                '");font-weight:' + weight + ';unicode-range:' + range + ';}\n';
        }
        stack.push('"' + alias + '"');
    }
    const id = "liuli-font-faces-" + scope;
    let style = document.getElementById(id);
    if (!css) style?.remove();
    else if (style?.textContent !== css) {
        if (!style) {
            style = document.createElement("style");
            style.id = id;
            document.head.appendChild(style);
        }
        style.textContent = css;
    }
    return [...stack, "var(--ll-default-font)"].join(", ");
}

export function llApplyFont() {
    const body = document.body;
    if (!body) return;
    const fonts = savedFonts();
    // 未保存过字体集时，旧单字体仍然排在默认字体之前。
    let legacy = null;
    if (fonts === null) {
        try { legacy = localStorage.getItem("liuli-font"); }
        catch (e) { console.warn("[liuli] 无法读取旧字体设置", e); }
    }
    let stack = fontStack(fonts || {}, "ui");
    if (safeName(legacy)) stack = '"' + legacy + '", ' + stack;
    else if (!fonts?.latin && !fonts?.zh) {
        body.style.removeProperty("--ll-font");
        delete body.dataset.llFont;
        return;
    }
    body.style.setProperty("--ll-font", stack);
    body.dataset.llFont = "1";
}
window.addEventListener("storage", e => {
    if (e.key === FONT_SET_KEY || e.key === "liuli-font" || e.key === null) llApplyFont();
});

// QQ 可能不提供 queryLocalFonts。常用字体按本机实际可用的字面名检测。
const common = [
    presets.latin, presets.zh,
    ...["SF Hello", "SF Pro Text", "SF Pro Display", "SF Pro Rounded", "SF Compact",
        "SF Mono", "PingFang TC", "Songti SC", "Kaiti SC", "MiSans", "Inter",
        "HarmonyOS Sans SC", "Source Han Sans SC", "Noto Sans CJK SC", "LXGW WenKai",
        "Helvetica Neue", "Arial", "Georgia", "Times New Roman", "Verdana", "Menlo",
        "Avenir Next", "Segoe UI", "Microsoft YaHei", "SimSun", "SimHei"].map(family => {
        const stem = family.replaceAll(" ", "");
        return { family, regular: stem + "-Regular", bold: stem + "-Bold" };
    })
];
async function localFace(name) {
    if (!safeName(name)) return false;
    try {
        await new FontFace("LiuliProbe", 'local("' + name + '")').load();
        return true;
    } catch (e) {
        if (e.name === "NetworkError") return false;
        throw e;
    }
}
async function matchFont(face) {
    const { family } = face;
    if (heavyFace.test(family)) return null;
    const regular = await localFace(face.regular) ? face.regular : await localFace(family) ? family : "";
    if (!regular) return null;
    const bold = await localFace(face.bold) ? face.bold : await localFace(family + " Bold") ? family + " Bold" : "";
    return bold ? { family, regular, bold } : { family, regular };
}
// 字体枚举的先后顺序不代表字重。Regular 优先于 Book，Bold 优先于 Semibold。
function groupFaces(list) {
    const families = new Map();
    for (const { family, postscriptName, style = "" } of list) {
        if (!safeName(family) || !safeName(postscriptName)) continue;
        if (!families.has(family)) families.set(family, { family });
        const face = families.get(family);
        if (/italic|oblique|斜体|斜體/i.test(style + " " + postscriptName)) continue;
        const weight = style.trim();
        if (/^(bold|粗体|粗體)$/i.test(weight) || /-Bold(MT)?$/i.test(postscriptName)) {
            face.bold = postscriptName;
        } else if (/^(semi[ -]?bold|demi[ -]?bold|半粗体|半粗體)$/i.test(weight) || /-(Semi|Demi)Bold$/i.test(postscriptName)) {
            face.bold ??= postscriptName;
        } else if (!heavyFace.test(postscriptName)) {
            if (/^(regular|normal|常规|常规体|標準體|標準|标准|标准体)$/i.test(weight) || /-Regular$/i.test(postscriptName)) {
                face.regular = postscriptName;
            } else if (/^(book|roman|w[34])$/i.test(weight) || (!weight && !postscriptName.includes("-"))) {
                face.regular ??= postscriptName;
            }
        }
    }
    return [...families.values()];
}

export function buildFontControls(host, persist) {
    const root = document.createElement("section");
    root.className = "liuli-fonts";
    root.innerHTML = `
        <div class="lf-row"><strong>自定义字体集</strong>
            <button type="button" data-action="mac">macOS 预设</button>
            <button type="button" data-action="reset">重置</button>
            <button type="button" data-action="save" disabled>完成</button>
        </div>
        <div class="lf-tabs" role="group" aria-label="文字类别">
            <button type="button" data-key="latin">拉丁 / 数字<span></span></button>
            <button type="button" data-key="zh">中文<span></span></button>
        </div>
        <div class="lf-preview">Hello 琉璃 123，早安 ☀️</div>
        <div class="lf-row">
            <input type="search" maxlength="128" placeholder="搜索字体或输入字体名" aria-label="搜索字体">
            <button type="button" data-action="clear">清除本类</button>
        </div>
        <div class="lf-list" role="group" aria-label="可用字体"></div>
        <div class="lf-row"><span role="status"></span><button type="button" data-action="more">全部本机字体</button></div>`;
    host.appendChild(root);
    const get = s => root.querySelector(s);
    const action = name => get('[data-action="' + name + '"]');
    const search = get("input"), list = get(".lf-list"), status = get('[role="status"]');
    const save = action("save");
    let active = "latin", dirty = false;
    let draft = savedFonts() || {};
    const faces = new Map();
    const noRegular = new Set();
    const hint = "点「完成」应用到 QQ。";
    // 在设置页按需检查字形与脚本，避免中文字体混入拉丁列表、日韩字体混入中文列表
    const ctx = document.createElement("canvas").getContext("2d");
    const coverage = new Map();
    const nonLatinRegional = /\b(Sangam|Devanagari|Bangla|Gujarati|Gurmukhi|Kannada|Malayalam|Oriya|Sinhala|Tamil|Telugu|Khmer|Lao|Myanmar|Tibetan|Hebrew|Arabic|Ethiopic|Armenian|Georgian|Cherokee)\b/i;
    function hasGlyphs(family, tag, sample, fb1, fb2) {
        const id = tag + "/" + family;
        if (!coverage.has(id)) {
            const metrics = fallback => {
                ctx.font = '42px "' + family + '", ' + fallback;
                const m = ctx.measureText(sample);
                return [m.width, m.actualBoundingBoxLeft, m.actualBoundingBoxRight,
                    m.actualBoundingBoxAscent, m.actualBoundingBoxDescent].join(",");
            };
            coverage.set(id, metrics(fb1) === metrics(fb2));
        }
        return coverage.get(id);
    }
    const hasLatin = family => hasGlyphs(family, "latin", "Hello 123", "monospace", "serif");
    const hasZhBasic = family => hasGlyphs(family, "zh-basic", "琉璃中文", '"PingFang SC", sans-serif', '"Songti SC", serif');
    const hasZhCommon = family => hasGlyphs(family, "zh-common", "琉璃这个们说", '"PingFang SC", sans-serif', '"Songti SC", serif');
    const hasZhTrad = family => hasGlyphs(family, "zh-trad", "琉璃這個們說", '"PingFang TC", sans-serif', '"Songti TC", serif');
    const hasKana = family => hasGlyphs(family, "kana", "あいうえお", '"Hiragino Sans", sans-serif', '"Hiragino Mincho ProN", serif');
    const hasHangul = family => hasGlyphs(family, "hangul", "한글테스트", '"Apple SD Gothic Neo", sans-serif', '"AppleMyungjo", serif');
    const hasThai = family => hasGlyphs(family, "thai", "ภาษาไทย", '"Thonburi", sans-serif', '"Ayuthaya", monospace');
    const hasDeva = family => hasGlyphs(family, "deva", "हिन्दी", '"Kohinoor Devanagari", sans-serif', '"Devanagari MT", serif');
    function supportsZh(family) {
        return hasZhCommon(family) || (hasZhTrad(family) && !hasKana(family) && !hasHangul(family));
    }
    function isLatinFont(family) {
        return !nonLatinRegional.test(family) && hasLatin(family) &&
            !hasZhBasic(family) && !hasKana(family) && !hasHangul(family) &&
            !hasThai(family) && !hasDeva(family);
    }
    function supports(family, allowPicked = false) {
        if (active === "zh") return supportsZh(family);
        return isLatinFont(family) || (allowPicked && hasLatin(family));
    }
    function select(face) {
        if (face) draft[active] = face;
        else delete draft[active];
        dirty = true;
        render();
    }
    function showList() {
        const query = search.value.trim().toLowerCase();
        const rows = [];
        const picked = draft[active]?.family;
        const preferred = active === "zh" ? ["PingFang SC", "Songti SC", "Kaiti SC", "Microsoft YaHei"] :
            ["SF Pro", "Segoe UI", "SF Hello", "SF Pro Text", "SF Pro Display", "SF Pro Rounded"];
        const order = new Set([picked, ...preferred, ...faces.keys()]);
        for (const family of order) {
            const face = faces.get(family);
            if (!face) continue;
            const title = names[family] ? family + " · " + names[family] : family;
            if (!title.toLowerCase().includes(query) || !supports(family, family === picked)) continue;
            const button = document.createElement("button");
            button.type = "button";
            button.textContent = title;
            button.title = title;
            button.setAttribute("aria-pressed", String(family === picked));
            button.onclick = () => select(face);
            rows.push(button);
        }
        list.replaceChildren(...rows);
        if (!rows.length) list.textContent = query ? "按回车尝试本机字体全名" :
            faces.size ? "没有匹配字体，可输入字体全名。" : "正在读取字体…";
        list.scrollTop = 0;
    }
    function render() {
        for (const tab of root.querySelectorAll("[data-key]")) {
            const key = tab.dataset.key;
            tab.setAttribute("aria-pressed", String(active === key));
            tab.querySelector("span").textContent = draft[key]?.family || "默认";
        }
        const preview = get(".lf-preview");
        const stack = fontStack(draft, "preview");
        const legacy = !dirty && savedFonts() === null && document.body.dataset.llFont;
        preview.style.setProperty("font-family", legacy ? "var(--ll-font)" : stack, "important");
        action("clear").disabled = !draft[active];
        save.disabled = !dirty;
        status.textContent = dirty ? "仅预览，点「完成」保存。" : legacy ? "当前沿用旧版单字体。" : hint;
        showList();
    }
    root.querySelectorAll("[data-key]").forEach(tab => tab.onclick = () => {
        active = tab.dataset.key;
        search.value = "";
        render();
    });
    action("clear").onclick = () => select(null);
    action("reset").onclick = () => { draft = {}; dirty = true; search.value = ""; render(); };
    action("mac").onclick = () => {
        if (!faces.has("SF Pro") || !faces.has("PingFang SC")) {
            status.textContent = "未检测到 SF Pro 或苹方，请从列表选择。";
            return;
        }
        draft = { ...presets };
        dirty = true;
        search.value = "";
        render();
    };
    search.oninput = showList;
    search.onkeydown = async e => {
        if (e.key !== "Enter" || e.isComposing) return;
        e.preventDefault();
        const family = search.value.trim();
        const key = active;
        if (noRegular.has(family.toLowerCase())) {
            status.textContent = "该字体没有可用的常规体。";
            return;
        }
        const match = [...faces.values()].find(f => f.family.toLowerCase() === family.toLowerCase());
        const face = match || await matchFont({ family, regular: family.replaceAll(" ", "") + "-Regular" });
        if (active !== key || family !== search.value.trim() || noRegular.has(family.toLowerCase())) return;
        if (!face) { status.textContent = "未找到该字体，请检查名称或从列表选择。"; return; }
        if (!(active === "zh" ? supportsZh(face.family) : hasLatin(face.family))) { status.textContent = "该字体缺少本类文字，请换一个字体。"; return; }
        faces.set(face.family, face);
        select(face);
    };
    save.onclick = async () => {
        const previous = localStorage.getItem(FONT_SET_KEY);
        const next = JSON.stringify(draft);
        root.inert = true;
        try {
            const result = await persist(FONT_SET_KEY, next);
            if (!result?.ok) {
                if (previous === null) localStorage.removeItem(FONT_SET_KEY);
                else localStorage.setItem(FONT_SET_KEY, previous);
                llApplyFont();
                status.textContent = "保存失败，已保留原设置。";
                return;
            }
            dirty = false;
            llApplyFont();
            render();
            status.textContent = "已保存";
        } finally { root.inert = false; }
    };
    const more = action("more");
    more.hidden = !window.queryLocalFonts;
    more.onclick = async () => {
        more.disabled = true;
        try {
            const all = groupFaces(await window.queryLocalFonts());
            if (!all.length) { status.textContent = "未读取到字体，请使用常用列表或输入全名。"; return; }
            // 不让常用字体探测或手动搜索把仅有粗体的家族重新加入列表。
            for (const face of all.sort((a,b) => a.family.localeCompare(b.family, "zh"))) {
                if (face.regular) faces.set(face.family, face);
                else {
                    faces.delete(face.family);
                    noRegular.add(face.family.toLowerCase());
                }
            }
            more.hidden = true;
            showList();
            status.textContent = "已读取 " + (all.length - noRegular.size) + " 个含常规体的字体家族";
        } catch (e) {
            status.textContent = "QQ 未开放字体列表，可搜索常用字体或输入全名。";
            console.warn("[liuli] 无法枚举本机字体", e);
        } finally { more.disabled = false; }
    };
    for (const face of Object.values(draft)) faces.set(face.family, face);
    render();
    action("mac").disabled = true;
    Promise.all(common.map(matchFont)).then(found => {
        for (const f of found) if (f && !faces.has(f.family) && !noRegular.has(f.family.toLowerCase())) faces.set(f.family, f);
        showList();
    }).catch(e => {
        console.warn("[liuli] 常用字体检测失败", e);
        status.textContent = "常用字体检测失败，请输入字体全名。";
    }).finally(() => { action("mac").disabled = false; });
}
