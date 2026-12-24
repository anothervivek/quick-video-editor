// MCP tool registry. Each tool: a name, a description written for the AI
// assistant (it only knows what we tell it), a JSON Schema for its input and
// a handler that runs against the real editor functions. The server lists
// these (sent over the bridge) and forwards calls here. Add a tool by calling
// defineTools([...]) in a tools-*.ts module imported by ./index.ts.

import { editor } from '../editor';
import { beforeRisky } from '../versions/versions';

export type JsonSchema = { [k: string]: unknown };
export type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };
export interface ToolResult { content: Content[]; isError?: boolean }

export interface ToolCtx {
  /** Who is calling ("Claude", "Claude Code", ...). */
  client: string;
  /** Report progress 0..1 with a short message (sent as MCP progress notifications). */
  progress(p: number, message?: string): void;
  signal: AbortSignal;
  dirs: { exports: string; media: string };
}

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  input: JsonSchema;
  /** Read-only tools don't touch the project (no undo step, no "editing" chip). */
  readOnly?: boolean;
  destructive?: boolean;
  /** Not listed to clients (helpers the server calls). */
  hidden?: boolean;
  /** Short label for the "assistant is editing" chip. */
  label?: (args: Args) => string;
  run(args: Args, ctx: ToolCtx): Promise<ToolResult | string | object> | ToolResult | string | object;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Args = Record<string, any>;

const tools = new Map<string, ToolDef>();

export function defineTools(list: ToolDef[]) {
  for (const t of list) tools.set(t.name, t);
}

export const getTool = (name: string) => tools.get(name);
export const allTools = () => [...tools.values()];

export function manifest() {
  return allTools().filter((t) => !t.hidden).map((t) => ({
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: t.input,
    // Only what differs from the MCP defaults (readOnly false, destructive true, openWorld true).
    annotations: t.readOnly ? { readOnlyHint: true, openWorldHint: false } : { destructiveHint: !!t.destructive, openWorldHint: false },
  }));
}

// ---------------------------------------------------------------- schema helpers

export const num = (description: string, o: { min?: number; max?: number } = {}): JsonSchema =>
  ({ type: 'number', description, ...(o.min !== undefined ? { minimum: o.min } : {}), ...(o.max !== undefined ? { maximum: o.max } : {}) });
export const int = (description: string, o: { min?: number; max?: number } = {}): JsonSchema => ({ ...num(description, o), type: 'integer' });
export const str = (description: string, values?: readonly string[]): JsonSchema => ({ type: 'string', description, ...(values ? { enum: [...values] } : {}) });
export const bool = (description: string): JsonSchema => ({ type: 'boolean', description });
export const arr = (items: JsonSchema, description: string, o: { min?: number; max?: number } = {}): JsonSchema =>
  ({ type: 'array', items, description, ...(o.min !== undefined ? { minItems: o.min } : {}), ...(o.max !== undefined ? { maxItems: o.max } : {}) });
export const obj = (properties: Record<string, JsonSchema>, required: string[] = [], description?: string, extra = false): JsonSchema =>
  ({ type: 'object', properties, ...(required.length ? { required } : {}), ...(description ? { description } : {}), additionalProperties: extra });
export const ids = (description = 'Clip ids (describe_timeline)') => arr({ type: 'string' }, description, { min: 1 });

// ---------------------------------------------------------------- validation

/** A small JSON Schema check (types, enums, ranges, required) with messages the assistant can act on. */
function check(v: unknown, s: JsonSchema, at: string, errs: string[]) {
  if (v === undefined || v === null) return;
  const type = s.type as string | undefined;
  const fail = (m: string) => errs.push(`${at || 'input'} ${m}`);
  if (type === 'number' || type === 'integer') {
    if (typeof v !== 'number' || !Number.isFinite(v)) return fail('must be a number');
    if (type === 'integer' && !Number.isInteger(v)) return fail('must be a whole number');
    if (typeof s.minimum === 'number' && v < s.minimum) fail(`must be ≥ ${s.minimum}`);
    if (typeof s.maximum === 'number' && v > s.maximum) fail(`must be ≤ ${s.maximum}`);
  } else if (type === 'string') {
    if (typeof v !== 'string') return fail('must be a string');
    if (Array.isArray(s.enum) && !s.enum.includes(v)) fail(`must be one of ${s.enum.join(', ')}`);
  } else if (type === 'boolean') {
    if (typeof v !== 'boolean') fail('must be true or false');
  } else if (type === 'array') {
    if (!Array.isArray(v)) return fail('must be an array');
    if (typeof s.minItems === 'number' && v.length < s.minItems) fail(`needs at least ${s.minItems} item(s)`);
    if (typeof s.maxItems === 'number' && v.length > s.maxItems) fail(`takes at most ${s.maxItems} items`);
    if (s.items) v.forEach((x, i) => check(x, s.items as JsonSchema, `${at}[${i}]`, errs));
  } else if (type === 'object') {
    if (typeof v !== 'object' || Array.isArray(v)) return fail('must be an object');
    const props = (s.properties ?? {}) as Record<string, JsonSchema>;
    for (const r of (s.required as string[] | undefined) ?? []) if ((v as Args)[r] === undefined) errs.push(`${at ? at + '.' : ''}${r} is required`);
    for (const [k, x] of Object.entries(v as Args)) {
      if (props[k]) check(x, props[k], at ? `${at}.${k}` : k, errs);
      else if (s.additionalProperties === false) errs.push(`${at ? at + '.' : ''}${k} is not a known field (known: ${Object.keys(props).join(', ') || 'none'})`);
    }
  }
}

export function validate(args: unknown, schema: JsonSchema): string[] {
  const errs: string[] = [];
  check(args ?? {}, schema, '', errs);
  return errs;
}

// ---------------------------------------------------------------- results

export class ToolError extends Error {}
export const fail = (msg: string): never => { throw new ToolError(msg); };

export const text = (t: string): ToolResult => ({ content: [{ type: 'text', text: t }] });
/** A summary line plus compact JSON the assistant can parse. */
export const reply = (summary: string, data?: unknown): ToolResult =>
  text(data === undefined ? summary : `${summary}\n${JSON.stringify(data)}`);

function normalize(r: ToolResult | string | object): ToolResult {
  if (typeof r === 'string') return text(r);
  if (r && Array.isArray((r as ToolResult).content)) return r as ToolResult;
  return text(JSON.stringify(r));
}

// ---------------------------------------------------------------- undo

/**
 * Run fn so everything it changes is one undo step: steps it pushed after the
 * first are dropped from history (the state before the call is kept).
 */
export async function asOneStep<T>(fn: () => Promise<T>, label?: string): Promise<T> {
  const s0 = editor.get();
  const before = { project: s0.project, params: s0.params };
  try {
    return await fn();
  } finally {
    const s = editor.get();
    let i = -1;
    for (let k = s.past.length - 1; k >= 0; k--) if (s.past[k].project === before.project && s.past[k].params === before.params) { i = k; break; }
    if (i >= 0) {
      // The History panel names the step after the tool call ("Claude: Remove silences").
      const past = s.past.slice(0, i + 1);
      if (label) past[i] = { ...past[i], label };
      if (past.length !== s.past.length || label) editor.set({ past });
    }
  }
}

/** Clips on locked tracks can't be edited (same rule as the timeline). */
function lockedClips(args: Args): string[] {
  const p = editor.get().project;
  const ids = [args.clip_id, ...(Array.isArray(args.clip_ids) ? args.clip_ids : [])].filter((x) => typeof x === 'string');
  return ids.filter((id) => {
    const c = p.clips.find((x) => x.id === id);
    return !!c && !!p.tracks.find((t) => t.id === c.track)?.locked;
  });
}

/** Run a tool by name: validate, keep edits as one undo step, turn errors into tool errors. */
export async function runTool(name: string, args: Args, ctx: ToolCtx): Promise<ToolResult> {
  const t = tools.get(name);
  if (!t) return { isError: true, content: [{ type: 'text', text: `Unknown tool ${name}. Call tools/list for the current tools.` }] };
  const errs = validate(args, t.input);
  if (errs.length) return { isError: true, content: [{ type: 'text', text: `Invalid arguments for ${name}: ${errs.join('; ')}` }] };
  try {
    if (!t.readOnly) {
      const locked = lockedClips(args ?? {});
      if (locked.length) fail(`${locked.join(', ')} ${locked.length > 1 ? 'are' : 'is'} on a locked track. Unlock it first (set_track with locked: false).`);
    }
    const label = `${ctx.client}: ${t.label?.(args ?? {}) ?? t.title}`;
    // A safety copy in Versions before an assistant deletes or replaces things (at most one per 10 s).
    if (t.destructive && editor.get().project.clips.length) beforeRisky(`Before ${label}`, 'assistant').catch(() => {});
    const r = t.readOnly ? await t.run(args ?? {}, ctx) : await asOneStep(async () => t.run(args ?? {}, ctx), label);
    return normalize(r);
  } catch (err) {
    return { isError: true, content: [{ type: 'text', text: (err as Error).message || String(err) }] };
  }
}
