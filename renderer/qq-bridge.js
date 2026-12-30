// 适配自 LilycleHeart/qqnt-liuli-theme @ 46561c9 (MIT)
// 仅保留只读的 Vue 组件树读取能力，兼容开启 __VUE__ 与关闭调试器时的 _vnode 树
const messageCache = new WeakMap();
const sequenceOwners = new WeakMap();
const sequenceCaches = new WeakMap();

function visitComponents(element, visit) {
    for (let root = element; root; root = root.parentElement) {
        const direct = root.__VUE__;
        if (Array.isArray(direct)) {
            for (const component of direct) {
                if (component && !component.isUnmounted && visit(component)) return;
            }
        }
        if (!root._vnode) continue;
        const stack = [root._vnode];
        const seen = new Set();
        while (stack.length) {
            const vnode = stack.pop();
            if (!vnode || typeof vnode !== "object" || seen.has(vnode)) continue;
            seen.add(vnode);
            const component = vnode.component;
            if (component && !component.isUnmounted) {
                if (visit(component)) return;
                stack.push(component.subTree);
            }
            if (Array.isArray(vnode.children)) stack.push(...vnode.children);
            if (Array.isArray(vnode.dynamicChildren)) stack.push(...vnode.dynamicChildren);
            stack.push(vnode.suspense?.activeBranch);
        }
    }
}

function peerKeyOf(record) {
    const peer = record && (record.peerUid || record.peerUin);
    return peer && record.chatType != null ? String(record.chatType) + ":" + String(peer) : "";
}

function senderKeyOf(record) {
    return record ? String(record.senderUid || record.senderUin || "") : "";
}

const UNGROUPABLE_RECORD = Object.freeze({ groupable: false, timText: false });

// 统一 DOM 内与虚拟窗口边缘外的消息分组语义，只读不改原记录
export function classifyMessageRecord(record) {
    if (!record || typeof record !== "object") return UNGROUPABLE_RECORD;
    const type = Number(record.msgType);
    if (type === 5 || Number(record.recallTime) > 0) return UNGROUPABLE_RECORD;
    if (!Array.isArray(record.elements) || !record.elements.length) return UNGROUPABLE_RECORD;
    let hasPayload = false;
    let hasTimTextPayload = false;
    let allowTimText = type === 2 || type === 9;
    for (const el of record.elements) {
        if (!el || typeof el !== "object" || el.grayTipElement || el.unknownElement) return UNGROUPABLE_RECORD;
        switch (Number(el.elementType)) {
            case 1:
                if (typeof el.textElement?.content !== "string") return UNGROUPABLE_RECORD;
                if (el.textElement.content.trim().length > 0) {
                    hasPayload = true;
                    hasTimTextPayload = true;
                }
                break;
            case 2:
                if (!el.picElement || typeof el.picElement !== "object") return UNGROUPABLE_RECORD;
                hasPayload = true;
                allowTimText = false;
                break;
            case 3:
                if (!el.fileElement || typeof el.fileElement !== "object") return UNGROUPABLE_RECORD;
                hasPayload = true;
                allowTimText = false;
                break;
            case 4:
                if (!el.pttElement || typeof el.pttElement !== "object") return UNGROUPABLE_RECORD;
                hasPayload = true;
                allowTimText = false;
                break;
            case 5:
                if (!el.videoElement || typeof el.videoElement !== "object") return UNGROUPABLE_RECORD;
                hasPayload = true;
                allowTimText = false;
                break;
            case 6:
                if (!el.faceElement || typeof el.faceElement !== "object") return UNGROUPABLE_RECORD;
                hasPayload = true;
                if (Number(el.faceElement.faceType) === 3 || el.faceElement.packId) allowTimText = false;
                else hasTimTextPayload = true;
                break;
            case 7:
                if (!el.replyElement || typeof el.replyElement !== "object") return UNGROUPABLE_RECORD;
                break;
            case 10:
                if (!el.arkElement || typeof el.arkElement !== "object") return UNGROUPABLE_RECORD;
                hasPayload = true;
                allowTimText = false;
                break;
            case 11:
                if (!el.marketFaceElement || typeof el.marketFaceElement !== "object") return UNGROUPABLE_RECORD;
                hasPayload = true;
                allowTimText = false;
                break;
            case 14:
                if (!el.markdownElement || typeof el.markdownElement !== "object") return UNGROUPABLE_RECORD;
                hasPayload = true;
                allowTimText = false;
                break;
            case 16:
                if (!el.multiForwardMsgElement || typeof el.multiForwardMsgElement !== "object") return UNGROUPABLE_RECORD;
                hasPayload = true;
                allowTimText = false;
                break;
            default:
                return UNGROUPABLE_RECORD;
        }
    }
    if (!hasPayload) return UNGROUPABLE_RECORD;
    return { groupable: true, timText: allowTimText && hasTimTextPayload };
}

// TIM 连续气泡形状：文字与行内表情为 "text"，仅含图片的消息为 "pic"，其余不参与连续圆角
export function timShapeOfRecord(record) {
    const cls = classifyMessageRecord(record);
    if (cls.timText) return "text";
    if (!cls.groupable || Number(record.msgType) !== 2) return null;
    return record.elements.every(el => Number(el.elementType) === 2) ? "pic" : null;
}

// 只读读取 QQ 虚拟列表 exposed.msgs 全量已加载序列，不调用宿主方法、不改动 height/pos 缓存
export function readLoadedMessageSequence(element) {
    try {
        const area = element?.closest?.(".chat-msg-area");
        const list = area?.querySelector?.(".chat-msg-area__vlist");
        if (!list) return null;
        const arrayOf = component => {
            const value = component?.exposed?.msgs;
            return Array.isArray(value) ? value : Array.isArray(value?.value) ? value.value : null;
        };
        const suitable = component => !component?.isUnmounted &&
            component?.props?.dataKey === "msgId" &&
            component.vnode?.el === list &&
            arrayOf(component) !== null;
        let owner = sequenceOwners.get(list);
        if (!suitable(owner)) {
            owner = null;
            visitComponents(list, component => {
                if (!suitable(component)) return false;
                owner = component;
                return true;
            });
            if (!owner) return null;
            sequenceOwners.set(list, owner);
        }
        const source = arrayOf(owner);
        const cached = sequenceCaches.get(list);
        if (cached && cached.owner === owner && cached.source === source &&
            cached.length === source.length && cached.first === source[0] && cached.last === source[source.length - 1]) {
            return cached.sequence;
        }
        const entries = source.map(item => {
            const id = item?.msgId == null ? String(item?.id || "") : String(item.msgId);
            const record = item?.data;
            // 异常或占位记录保留在原位作为阻断屏障，禁止过滤跳过导致跨未知行误合并
            return { id, record: id && record && String(record.msgId) === id ? record : null };
        });
        const indices = new Map();
        for (let i = 0; i < entries.length; i++) {
            const id = entries[i].id;
            if (id) indices.set(id, indices.has(id) ? -1 : i);
        }
        const sequence = {
            entries,
            byId(id) {
                const index = id ? indices.get(String(id)) : null;
                return index != null && index >= 0 ? entries[index].record : null;
            },
            neighbors(record) {
                const id = record?.msgId == null ? "" : String(record.msgId);
                const index = indices.get(id);
                if (index == null || index < 0) return null;
                const current = entries[index].record;
                if (!current || (current !== record && (
                    !peerKeyOf(record) ||
                    peerKeyOf(current) !== peerKeyOf(record) ||
                    senderKeyOf(current) !== senderKeyOf(record)
                ))) return null;
                return {
                    previous: entries[index - 1]?.record || null,
                    next: entries[index + 1]?.record || null
                };
            }
        };
        sequenceCaches.set(list, {
            owner, source, length: source.length,
            first: source[0], last: source[source.length - 1],
            sequence
        });
        return sequence;
    } catch (e) {
        return null;
    }
}

export function readMessageRecord(el) {
    try {
        const message = el?.closest?.(".message");
        if (!message) return null;
        const rowId = message.closest?.(".ml-item")?.id;
        if (rowId) {
            const fromSequence = readLoadedMessageSequence(message)?.byId?.(rowId);
            if (fromSequence) return fromSequence;
        }
        const inst = message.__VUE__?.[0];
        if (inst?.props?.msgRecord) return inst.props.msgRecord;
        const cached = messageCache.get(message);
        if (cached && !cached.isUnmounted) return cached.props.msgRecord;
        visitComponents(message, component => {
            const record = component.props?.msgRecord;
            const node = component.vnode?.el;
            const owner = node?.nodeType === 1 ? node.closest(".message") : null;
            if (record && owner) messageCache.set(owner, component);
            return record && owner === message;
        });
        return messageCache.get(message)?.props.msgRecord || null;
    } catch (e) {
        return null;
    }
}

export function readContactType(item) {
    try {
        const avatar = item?.querySelector?.(".avatar, .avatar-native");
        if (!avatar) return null;
        // 优先走 LiteLoader 暴露的 __VUE__，关闭调试器时回退 _vnode 树
        const direct = avatar.__VUE__?.[0];
        for (let comp = direct; comp; comp = comp.parent) {
            const props = comp.props;
            const node = comp.vnode?.el;
            if (props?.uid && (props.type === 1 || props.type === 2) &&
                (!node || node.closest?.(".recent-contact-item") === item)) {
                return props.type;
            }
        }
        let type = null;
        visitComponents(avatar, component => {
            const props = component.props;
            const node = component.vnode?.el;
            if (!props?.uid || (props.type !== 1 && props.type !== 2) || node?.nodeType !== 1 ||
                node.closest(".recent-contact-item") !== item ||
                !(node === avatar || node.contains(avatar) || avatar.contains(node))) return false;
            type = props.type;
            return true;
        });
        return type;
    } catch (e) {
        return null;
    }
}
