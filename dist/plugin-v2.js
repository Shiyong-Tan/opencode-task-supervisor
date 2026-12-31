import { waitMode } from "./wait-mode.js";
import { acquireNativeRuntime } from "./native-runtime.js";
import { tool } from '@opencode-ai/plugin/tool';
import { realpath } from 'node:fs/promises';
import { clock, bounded } from "./clock.js";
import { processTools, processGuidance } from "./process-tools.js";
import { supportsProcessTracking, untrackedProcessGuidance } from "./platform-capabilities.js";
import { prepareNormalPlugin } from "./normal-plugin.js";
import legacyPlugin from "./plugin.js";
// OpenCode may dispose/recreate a location within the same service process.
// Keep the authenticated bootstrap private; never restore it to tool environments.
let serviceBootstrap;
const record = (value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value))
        throw new Error('Invalid native Supervisor input');
    return value;
};
const taskId = (value) => { if (typeof value.taskId !== 'string' || !value.taskId)
    throw new Error('Task ID required'); return value.taskId; };
const waitMs = (value) => { const ms = value.waitMs ?? 60000; if (typeof ms !== 'number' || ms < 1000 || ms > 120000)
    throw new Error('Invalid wait duration'); return ms; };
/** Native V2 plugin object. The old package's tool subpath is only its Zod schema helper;
 * no V1 loader, SDK client, event hook or permission context is used here. */
export default {
    id: 'opencode-task-supervisor',
    // Recent 1.x package loaders also select ./server, but call server(), not setup().
    server: legacyPlugin,
    async setup(context) {
        const directory = await realpath(context.location.directory), options = context.options;
        if (options.readonlyLab || options.managedLab)
            throw new Error('V2 normal plugin cannot enable laboratory mode');
        const bootstrap = process.env.OPENCODE_GUI_SUPERVISOR_BINDING ?? serviceBootstrap;
        delete process.env.OPENCODE_GUI_SUPERVISOR_BINDING;
        if (!bootstrap || Buffer.byteLength(bootstrap) > 16384)
            throw new Error('Native Supervisor requires the GUI service launch binding');
        // This untrusted hint is used only with the ordinary server credentials; prepareNormalPlugin
        // authenticates all launch fields before any bridge is created.
        const origin = record(record(JSON.parse(bootstrap)).binding).serviceOrigin;
        if (typeof origin !== 'string' || !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(origin))
            throw new Error('Invalid native Supervisor service origin');
        const authorization = process.env.OPENCODE_SERVER_PASSWORD ? 'Basic ' + Buffer.from(`${process.env.OPENCODE_SERVER_USERNAME ?? 'opencode'}:${process.env.OPENCODE_SERVER_PASSWORD}`).toString('base64') : '';
        let disposed = false;
        const normal = await prepareNormalPlugin(options.normalGui, directory, origin, authorization, { ...process.env, OPENCODE_GUI_SUPERVISOR_BINDING: bootstrap });
        serviceBootstrap = bootstrap;
        const runtime = await acquireNativeRuntime(normal, directory, origin, authorization, context.app.version);
        const { api, supervisor, native, tracked, todos } = runtime;
        // Probe behavior rather than pinning a release. No native dispatch replacement
        // is installed on old hosts lacking the complete monitoring/inbox surface.
        let nativeMode = false;
        let releaseNative;
        if (typeof context.tool.hook === 'function' && typeof context.session?.synthetic === 'function' && context.event) {
            try {
                releaseNative = await native.enable({ synthetic: input => context.session.synthetic(input), inbox: { cancel: input => native.api.cancelInbox(input.sessionID, input.inboxID) } });
                nativeMode = true;
            }
            catch (error) {
                console.error(JSON.stringify({ source: 'OpenCodeTaskSupervisor', kind: 'native-supervision-unavailable', error: String(error) }));
            }
        }
        const taskSchema = { taskId: { type: 'string', minLength: 1 } };
        const modeSchema = { type: 'string', enum: ['until_attention', 'checkpoint'], default: 'until_attention' };
        const schema = (properties, required = ['taskId']) => ({ type: 'object', properties, required, additionalProperties: false });
        const definitions = [];
        const add = (name, description, input, execute) => definitions.push({ name, description, input, options: { codemode: false }, execute: async (value, ctx) => ({ content: JSON.stringify(await execute(record(value), ctx)) }) });
        if (nativeMode) {
            add('supervisor_native_status', 'Read owned native subagent status, task IDs, original prompt ownership, health and results without sending a child prompt. Healthy monitoring is internal; do not poll this tool. Optional taskId selects one task.', schema({ taskId: { type: 'string', minLength: 1 } }, []), async (input, ctx) => native.status(ctx.sessionID, typeof input.taskId === 'string' ? input.taskId : undefined, ctx.messageID));
            add('supervisor_native_ack', 'Confirm receipt only after inspecting the exact queued alert task. This does NOT resolve the stall or stop recovery monitoring. Choose and execute recovery, then verify progress or stop evidence; unrelated prompts cannot acknowledge this alert.', schema({ alertId: { type: 'string', minLength: 1 }, action: { type: 'string', enum: ['observe', 'cancel_requested', 'blocked'] }, reason: { type: 'string', minLength: 1, maxLength: 1000 } }, ['alertId', 'action', 'reason']), async (input, ctx) => native.acknowledge(ctx.sessionID, String(input.alertId), ctx.messageID, { action: input.action, reason: input.reason }));
        }
        const todoItem = { type: 'object', additionalProperties: false, required: ['id', 'content', 'status', 'priority'], properties: {
                id: { type: 'string', pattern: '^[A-Za-z0-9_-]{1,80}$' }, content: { type: 'string', minLength: 1, maxLength: 500 },
                status: { enum: ['pending', 'in_progress', 'completed'] }, priority: { enum: ['high', 'medium', 'low'] }
            } };
        for (const write of [false, true])
            definitions.push({
                name: write ? 'supervisor_todo_write' : 'supervisor_todo_read',
                description: write ? 'Replace your session todo list using the revision from supervisor_todo_read. Preserve stable item IDs. An empty list explicitly clears it. Updates persist and appear in the GUI.'
                    : 'Read your current session todo list and revision. Use supervisor_todo_write to track multi-step work. Session identity is supplied by OpenCode.',
                input: write ? schema({ expectedRevision: { type: 'integer', minimum: 0 }, items: { type: 'array', maxItems: 64, items: todoItem } }, ['expectedRevision', 'items']) : schema({}, []),
                options: { codemode: false, permission: 'todowrite' },
                execute: async (input, ctx) => {
                    const value = record(input);
                    if (write)
                        await api.ask(ctx, 'todowrite', ['*'], { operation: 'update session todo list' });
                    ctx.signal.throwIfAborted();
                    if (write && !Number.isSafeInteger(value.expectedRevision))
                        throw new Error('Todo revision required');
                    const state = write ? await todos.write(ctx.sessionID, value.expectedRevision, value.items) : await todos.read(ctx.sessionID);
                    return { content: JSON.stringify(state), metadata: { todos: state.items } };
                },
            });
        add('supervisor_register', 'Register one parent-owned task. Does not start a model.', schema({}, []), async (_input, ctx) => supervisor.register(ctx.sessionID));
        add('supervisor_dispatch', 'Dispatch a configured role and keep waiting until completion or a health alert. Default mode until_attention suppresses healthy timed returns; mode checkpoint enables intentional waitMs coordination checkpoints. Continue the SAME task with supervisor_wait; do not finalize merely to wait. Requires explicit dispatch authorization and may incur model fees.', schema({ ...taskSchema, prompt: { type: 'string', minLength: 1, maxLength: 32000 }, agent: { type: 'string', minLength: 1, maxLength: 180 },
            description: { type: 'string', minLength: 1, maxLength: 500 }, mode: modeSchema, waitMs: { type: 'number', minimum: 1000, maximum: 120000 } }, ['taskId', 'prompt', 'agent']), async (input, ctx) => {
            const mode = waitMode(input.mode), duration = waitMs(input);
            if (options.allowDispatch !== true)
                throw new Error('Dispatch disabled');
            const id = taskId(input), existing = supervisor.status(id, ctx.sessionID);
            if (typeof input.agent !== 'string' || typeof input.prompt !== 'string')
                throw new Error('Configured role and prompt required');
            if (existing.phase === 'registered') {
                const selection = await bounded(clock, 5000, signal => api.prepare(ctx.sessionID, ctx.messageID, ctx.agent, input.agent, signal), ctx.signal);
                await api.ask(ctx, 'subagent', [selection.agent], { supervisorTaskId: id });
                ctx.signal.throwIfAborted();
                const task = supervisor.dispatch(id, ctx.sessionID, input.prompt + (tracked ? processGuidance : untrackedProcessGuidance), selection, 'inline', typeof input.description === 'string' ? input.description : undefined);
                await ctx.progress({ title: task.title, taskId: task.taskId, agent: task.agent });
            }
            else if (existing.agent !== input.agent)
                throw new Error('Task agent cannot change after dispatch');
            return supervisor.waitForDecision(id, ctx.sessionID, duration, ctx.signal, mode);
        });
        add('supervisor_status', 'Refresh an owned task. Unknown process state is not proof of termination.', schema(taskSchema), async (input, ctx) => {
            await supervisor.observe(taskId(input), ctx.sessionID);
            return supervisor.status(taskId(input), ctx.sessionID);
        });
        add('supervisor_wait', 'Wait on the SAME task until completion or health alert. Default mode until_attention keeps healthy waits internal without model calls. Use mode checkpoint only for intentional timed coordination; waitMs applies only to that mode. Continue the original work after completion.', schema({ ...taskSchema, mode: modeSchema, waitMs: { type: 'number', minimum: 1000, maximum: 120000 } }), async (input, ctx) => supervisor.waitForDecision(taskId(input), ctx.sessionID, waitMs(input), ctx.signal, waitMode(input.mode)));
        add('supervisor_result', 'Read the owned child result without redispatching.', schema(taskSchema), async (input, ctx) => supervisor.result(taskId(input), ctx.sessionID));
        add('supervisor_cancel', 'Request child interruption. Acknowledgement does not prove tool/process termination; check for overlap before retrying. Independent authorized work can continue.', schema(taskSchema), async (input, ctx) => supervisor.registry.get(taskId(input), ctx.sessionID).native
            ? native.cancel(ctx.sessionID, taskId(input), ctx.signal) : supervisor.cancel(taskId(input), ctx.sessionID, ctx.signal));
        for (const [name, definition] of Object.entries(tracked?.tools ?? {})) {
            const legacy = definition;
            definitions.push({ name, description: legacy.description, input: tool.schema.object(legacy.args), options: { codemode: false }, execute: async (input, ctx) => {
                    const args = record(input);
                    if (name === 'supervisor_run' && !nativeMode && supervisor.registry.all().some(t => t.native && t.childSessionId === ctx.sessionID && t.phase !== 'terminal'))
                        throw Error('Native supervision capabilities unavailable; no managed command was launched');
                    tracked.before({ tool: name, sessionID: ctx.sessionID, callID: ctx.id }, { args });
                    const legacyContext = { sessionID: ctx.sessionID, messageID: ctx.messageID, agent: ctx.agent, directory, worktree: directory, abort: ctx.signal,
                        metadata: value => { void ctx.progress({ ...value.metadata, ...(value.title === undefined ? {} : { title: value.title }) }).catch(() => undefined); },
                        ask: value => api.ask(ctx, value.permission, value.patterns, value.metadata) };
                    const result = await legacy.execute(args, legacyContext);
                    if (nativeMode)
                        await native.executionEvidence(tracked.executions.all());
                    return typeof result === 'string' ? { content: result } : { content: result.output, metadata: result.metadata };
                } });
        }
        let registration;
        try {
            registration = await context.tool.transform(editor => {
                if (nativeMode) {
                    const original = editor.get?.('subagent');
                    if (!original || !editor.update)
                        throw Error('Native subagent transform capability unavailable');
                    editor.update('subagent', tool => {
                        tool.execute = native.wrap(original.execute, tracked ? processGuidance : untrackedProcessGuidance);
                        tool.description += '\nSupervisor automatically tracks this native invocation; no supervisor_register or separate Supervisor dispatch is needed. Keep the native child session ID for followups. Healthy monitoring is internal; use supervisor_native_status only to inspect specific evidence or a queued exception. Native completion notifications own result delivery.';
                    });
                }
                for (const definition of definitions)
                    if (!nativeMode || !['supervisor_register', 'supervisor_dispatch'].includes(definition.name))
                        editor.add(definition);
            });
        }
        catch (error) {
            releaseNative?.();
            await runtime.release();
            throw error;
        }
        const stream = new AbortController();
        const activity = (async () => {
            if (!context.event)
                return;
            while (!disposed) {
                try {
                    api.activityStreamAvailable(true);
                    for await (const raw of context.event.subscribe({ signal: stream.signal })) {
                        const event = record(raw), data = record(event.data);
                        if (nativeMode)
                            await native.event(event);
                        if (supervisor.registry.all().some(task => task.childSessionId === data.sessionID && task.phase !== 'terminal'))
                            api.recordLive(event);
                    }
                }
                catch { /* Fresh history still settles completed runs; a missing live stream is unknown progress. */ }
                if (disposed)
                    return;
                api.activityStreamAvailable(false);
                await clock.sleep(1000, stream.signal).catch(() => undefined);
            }
        })();
        return async () => {
            disposed = true;
            stream.abort();
            releaseNative?.();
            await Promise.allSettled([activity, registration.dispose()]);
            await runtime.release();
        };
    },
};
