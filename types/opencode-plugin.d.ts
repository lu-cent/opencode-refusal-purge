// Minimal ambient declaration for the optional peer dependency used by index.ts.
// The real types live in the host's @opencode/plugin package; this keeps
// `tsc --noEmit` working in a plain checkout without installing the host.
declare module "@opencode/plugin" {
  export interface PluginDefinition {
    id: string
    setup: (ctx: any) => Promise<() => Promise<void>> | (() => Promise<void>)
  }
  export const Plugin: {
    define<T extends PluginDefinition>(definition: T): T
  }
}
