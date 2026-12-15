import type { NativeEditor, NativeSessionPort } from './native-supervision.ts';
interface Registration {
    dispose(): Promise<void>;
}
interface NativeContext {
    app: {
        version: string;
    };
    location: {
        directory: string;
    };
    options: Record<string, unknown>;
    tool: {
        transform(callback: (editor: NativeEditor) => void): Promise<Registration>;
        hook?: unknown;
    };
    session?: Pick<NativeSessionPort, 'synthetic'>;
    event?: {
        subscribe(options: {
            signal: AbortSignal;
        }): AsyncIterable<unknown>;
    };
}
/** Native V2 plugin object. The old package's tool subpath is only its Zod schema helper;
 * no V1 loader, SDK client, event hook or permission context is used here. */
declare const _default: {
    id: string;
    server: import("@opencode-ai/plugin").Plugin;
    setup(context: NativeContext): Promise<() => Promise<void>>;
};
export default _default;
