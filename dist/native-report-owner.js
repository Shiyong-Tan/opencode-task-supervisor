/** Resolve sequential reuse using signed calls and native report boundaries.
 * Never substitute the current user or choose the newest historical root. */
export async function nativeReportOwner(api, parent, reportId, child, owners, signal) {
    const records = [], seen = new Set(), missing = new Set(owners.map(t => t.assistantId));
    let cursor, found = false;
    for (let page = 0; page < 4096; page++) {
        const batch = await api.messagePage(parent, cursor, signal);
        for (const record of batch.data) {
            if (typeof record.id !== 'string' || seen.has(record.id))
                throw Error('Native report transcript continuity unavailable');
            seen.add(record.id);
            if (seen.size > 4096)
                throw Error('Native report transcript bound exceeded');
            if (record.id === reportId)
                found = true;
            if (!found) {
                missing.delete(record.id);
                continue;
            }
            records.push(record);
            missing.delete(record.id);
        }
        if (found && !missing.size)
            break;
        if (!batch.next || batch.next === cursor)
            throw Error('Native report dispatch history incomplete');
        cursor = batch.next;
    }
    if (!found || missing.size)
        throw Error('Native report dispatch history incomplete');
    const pending = new Map();
    for (const record of records.reverse()) {
        if (record.type === 'assistant')
            for (const invocation of owners.filter(t => t.assistantId === record.id)) {
                const content = Array.isArray(record.content) ? record.content : [];
                const tool = content.find(t => t?.type === 'tool' && t.id === invocation.callId && t.name === 'subagent');
                if (tool?.state?.metadata?.sessionID !== child || invocation.submission === 'prepared')
                    throw Error('Native report dispatch evidence unavailable');
                pending.set(invocation.taskId, invocation);
            }
        const meta = record.metadata;
        if (record.type !== 'synthetic' || meta?.source !== 'subagent' || meta.childID !== child)
            continue;
        if (!['completed', 'failed', 'cancelled', 'succeeded', 'interrupted'].includes(String(meta.state)))
            continue;
        const roots = new Set([...pending.values()].map(t => t.rootId));
        if (record.id === reportId) {
            if (roots.size !== 1)
                throw Error('Native report has overlapping or missing dispatch ownership');
            return [...roots][0];
        }
        if (roots.size > 1)
            throw Error('Native report has overlapping dispatch ownership');
        pending.clear();
    }
    throw Error('Native terminal report unavailable');
}
