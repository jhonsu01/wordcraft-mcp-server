import { ChildProcessWithoutNullStreams, execFile, spawn } from 'child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { createInterface } from 'readline';
import { COMMAND_TIMEOUT_SEC, resolveInstall } from './config.js';
import { moveFile } from './paths.js';

/** Commands and engine tools whose path is a file they write (the others read theirs). */
const WRITES = /save|export|finish|write|print/i;
/** Parameter keys that name a file. */
const PATH_KEY = /^(path|file|data|template|source|target|output|out)(_?path)?$/i;

function isAbsoluteAny(p: string): boolean {
  return path.isAbsolute(p) || /^[A-Za-z]:[\\/]/.test(p);
}

/** A WordCraft tool call the engine rejected (unknown command, bad parameters, file problems...). */
export class WordCraftToolError extends Error {
  constructor(
    public readonly tool: string,
    message: string,
  ) {
    super(`${tool}: ${message}`);
    this.name = 'WordCraftToolError';
  }
}

let running = 0;
/** Engine sessions still open (index.ts waits for them before exiting). */
export function pendingRuns(): number {
  return running;
}

export function requireCli(): string {
  const install = resolveInstall();
  if (!install.cli) {
    throw new Error(
      `wordcraft-cli not found (looked in ${install.searched.slice(0, 6).join(', ')} and PATH). Install WordCraft ` +
        '(https://github.com/storytold/wordcraft/releases; on macOS also the wordcraft-cli zip) or set WORDCRAFT_DIR / WORDCRAFT_CLI.',
    );
  }
  return install.cli;
}

export interface ContentItem {
  type: string;
  text?: string;
  data?: string;
  mimeType?: string;
}

export interface ToolOutput {
  /** The tool's JSON result (structuredContent, or the parsed text). */
  value: any;
  content: ContentItem[];
}

interface RpcResponse {
  result?: { content?: ContentItem[]; structuredContent?: Record<string, any>; isError?: boolean };
  error?: { message: string };
}

interface Pending {
  resolve: (v: RpcResponse) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * One WordCraft engine: `wordcraft-cli mcp` over stdio with in-memory documents (or, with `connect`, the running
 * app through `--connect 127.0.0.1:PORT`). Opened files and placed images are only read; nothing is saved unless a tool writes
 * a new file. Calls are sent one at a time. The session's temporary folder (its working directory) is removed when it
 * closes.
 */
export class WordCraftSession {
  private proc: ChildProcessWithoutNullStreams;
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private stderr = '';
  private closed = false;
  readonly workDir: string;
  private queue: Promise<unknown> = Promise.resolve();

  private staged = new Map<string, string>();
  /** Raw engine commands (run_wordcraft_commands): writes onto existing files need `overwrite`, folders are not inputs.
   *  The other tools check their own targets before they save. */
  guard = false;
  /** Whether a raw save or export may replace a file that already exists (the tool's `overwrite`). */
  overwrite = false;
  /** Files this session wrote: later saves in the same job may replace them. */
  private created = new Set<string>();
  private written = new Map<string, string>();
  private stageCount = 0;

  private constructor(cli: string, connect?: string, author?: string) {
    this.workDir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'wcmcp-')));
    // WordCraft 0.20+ requires both roots and confines the agent's reads and writes to them. The session's own
    // folder is both: inputs are copied in and outputs written there, then moved to where the user asked (stage()).
    // --author names who tracked changes and comments are by (headless engine only; the app uses its own user)
    const roots = ['--automation-read-root', this.workDir, '--automation-write-root', this.workDir];
    const args = connect ? ['mcp', ...roots, '--connect', connect] : ['mcp', ...roots, ...(author ? ['--author', author] : [])];
    this.proc = spawn(cli, args, { cwd: this.workDir, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    running++;
    this.proc.stderr.setEncoding('utf-8');
    this.proc.stderr.on('data', (d: string) => {
      this.stderr = (this.stderr + d).slice(-4000);
    });
    createInterface({ input: this.proc.stdout }).on('line', (line) => this.onLine(line));
    this.proc.on('error', (e) => this.failAll(e));
    this.proc.on('exit', (code) => this.failAll(new Error(`WordCraft engine exited (code ${code}). ${this.stderr.trim()}`.trim())));
  }

  static async open(connect?: string, author?: string): Promise<WordCraftSession> {
    const s = new WordCraftSession(requireCli(), connect, author);
    try {
      await s.rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'wordcraft-mcp-server', version: '1' } });
      s.send({ jsonrpc: '2.0', method: 'notifications/initialized' });
    } catch (e) {
      s.close();
      if (connect && /--connect is refused/.test(String((e as Error).message))) {
        throw new Error(
          'This WordCraft version (0.20 or later) does not let agents drive the open app yet: it turned off --connect until the app ' +
            'confines its control channel (storytold/wordcraft#3695). Run the same steps without live=true (headless) and open the ' +
            'result in WordCraft with open_in_wordcraft.',
        );
      }
      throw e;
    }
    return s;
  }

  private send(msg: unknown): void {
    this.proc.stdin.write(JSON.stringify(msg) + '\n');
  }

  private onLine(line: string): void {
    let msg: { id?: number } & RpcResponse;
    try {
      msg = JSON.parse(line);
    } catch {
      return;
    }
    if (typeof msg.id !== 'number') return;
    const p = this.pending.get(msg.id);
    if (!p) return;
    this.pending.delete(msg.id);
    clearTimeout(p.timer);
    p.resolve(msg);
  }

  private failAll(e: Error): void {
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(e);
    }
    this.pending.clear();
    this.finish();
  }

  private finish(): void {
    if (this.closed) return;
    this.closed = true;
    running--;
    try {
      rmSync(this.workDir, { recursive: true, force: true });
    } catch {
      // still locked: the OS temp cleanup takes it later
    }
  }

  private rpc(method: string, params: unknown, timeoutSec = COMMAND_TIMEOUT_SEC): Promise<RpcResponse> {
    const run = () =>
      new Promise<RpcResponse>((resolve, reject) => {
        if (this.closed) return reject(new Error('WordCraft engine is closed.'));
        const id = this.nextId++;
        const timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`WordCraft engine timed out after ${timeoutSec} s (${method}).`));
        }, timeoutSec * 1000);
        this.pending.set(id, { resolve, reject, timer });
        this.send({ jsonrpc: '2.0', id, method, params });
      });
    const next = this.queue.then(run, run);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private inside(p: string): boolean {
    const rel = path.relative(this.workDir, path.resolve(p));
    return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
  }

  /**
   * Map the absolute file paths in a call's parameters into the session folder (the engine's only root): a file read
   * is copied in once; a file written goes to its own staging folder and is moved to the requested path (with any
   * sibling files the engine wrote beside it) when the call succeeds.
   */
  private stage(name: string, params: Record<string, unknown>): { params: Record<string, unknown>; moves: [string, string][] } {
    const moves: [string, string][] = [];
    const writes = WRITES.test(name);
    const out: Record<string, unknown> = { ...params };
    for (const [k, v] of Object.entries(params)) {
      if (typeof v !== 'string' || !PATH_KEY.test(k) || !isAbsoluteAny(v) || this.inside(v)) continue;
      const real = path.resolve(v);
      if (this.guard && writes && existsSync(real) && !this.overwrite && !this.created.has(real)) throw new Error(`${v} already exists. Pass overwrite: true to replace it.`);
      const isWrite = writes || !existsSync(real);
      if (isWrite) {
        const dir = path.join(this.workDir, 'out', String(++this.stageCount));
        mkdirSync(dir, { recursive: true });
        const tmp = path.join(dir, path.basename(real));
        moves.push([tmp, real]);
        out[k] = tmp.replace(/\\/g, '/');
      } else {
        if (this.guard && statSync(real).isDirectory()) throw new Error(`${v} is a folder; engine commands take files.`);
        let copy = this.staged.get(real);
        if (!copy) {
          const dir = path.join(this.workDir, 'in', String(++this.stageCount));
          mkdirSync(dir, { recursive: true });
          copy = path.join(dir, path.basename(real));
          cpSync(real, copy, { recursive: statSync(real).isDirectory() });
          this.staged.set(real, copy);
        }
        out[k] = copy.replace(/\\/g, '/');
      }
    }
    return { params: out, moves };
  }

  private commit(moves: [string, string][]): void {
    for (const [tmp, dst] of moves) {
      const dir = path.dirname(tmp);
      if (!existsSync(dir)) continue;
      mkdirSync(path.dirname(dst), { recursive: true });
      for (const entry of readdirSync(dir)) {
        const from = path.join(dir, entry);
        const to = entry === path.basename(tmp) ? dst : path.join(path.dirname(dst), entry);
        // the requested file replaces (callers checked overwrite); extra files never replace anything
        if (to !== dst && existsSync(to)) continue;
        if (statSync(from).isDirectory()) {
          cpSync(from, to, { recursive: true });
          rmSync(from, { recursive: true, force: true });
        } else moveFile(from, to);
      }
      this.created.add(dst);
      this.written.set(tmp.replace(/\\/g, '/'), dst);
      // a later read of this path must see the new file, not an older copy
      this.staged.delete(dst);
    }
  }

  private discard(moves: [string, string][]): void {
    for (const [tmp] of moves) rmSync(path.dirname(tmp), { recursive: true, force: true });
  }

  /** Call one of the engine's MCP tools (execute, new_document, inspect_document, render_page...). */
  async call(tool: string, args: Record<string, unknown> = {}): Promise<ToolOutput> {
    // execute's file paths are inside params; the engine tools (open_document, save_document...) take them directly
    const inner = tool === 'execute' && args.params && typeof args.params === 'object';
    const st = inner
      ? this.stage(String(args.command ?? ''), args.params as Record<string, unknown>)
      : this.stage(tool, args);
    const sent = inner ? { ...args, params: st.params } : st.params;
    let out: ToolOutput;
    try {
      out = await this.callRaw(tool, sent);
    } catch (e) {
      this.discard(st.moves);
      throw e;
    }
    this.commit(st.moves);
    return { ...out, value: this.unstage(out.value) };
  }

  /** Paths in a result as the user gave them, not as staged in the session folder. */
  private unstage(v: unknown): any {
    if (typeof v === 'string') {
      if (!v.includes(path.basename(this.workDir))) return v;
      const norm = v.replace(/\\/g, '/');
      const w = this.written.get(norm);
      if (w) return w;
      for (const [real, copy] of this.staged) if (norm === copy.replace(/\\/g, '/')) return real;
      const m = /[\\/](?:out|in)[\\/]\d+[\\/](.+)$/.exec(v);
      return m ? m[1] : v;
    }
    if (Array.isArray(v)) return v.map((x) => this.unstage(x));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, this.unstage(x)]));
    return v;
  }

  private async callRaw(tool: string, args: Record<string, unknown>): Promise<ToolOutput> {
    const r = await this.rpc('tools/call', { name: tool, arguments: args });
    if (r.error) throw new WordCraftToolError(tool, r.error.message);
    const result = r.result ?? {};
    const content = result.content ?? [];
    const text = content
      .filter((c) => c.type === 'text')
      .map((c) => c.text ?? '')
      .join('\n')
      .trim();
    if (result.isError) throw new WordCraftToolError(tool, text || 'failed');
    let value: any = result.structuredContent;
    if (value === undefined && text) {
      try {
        value = JSON.parse(text);
      } catch {
        value = { text };
      }
    }
    return { value: value ?? null, content };
  }

  /** The JSON result only. */
  async json<T = any>(tool: string, args: Record<string, unknown> = {}): Promise<T> {
    return (await this.call(tool, args)).value as T;
  }

  /** Run one engine command (see list_commands) and return its JSON result. */
  async cmd<T = any>(id: string, params: Record<string, unknown> = {}): Promise<T> {
    try {
      return await this.json<T>('execute', { command: id, params });
    } catch (e) {
      if (e instanceof WordCraftToolError) throw new WordCraftToolError(id, e.message.replace(/^execute: /, ''));
      throw e;
    }
  }

  close(): void {
    if (this.closed) return;
    try {
      this.proc.stdin.end();
    } catch {
      // already gone
    }
    const p = this.proc;
    setTimeout(() => {
      if (p.exitCode === null) p.kill();
    }, 2000).unref();
    this.finish();
  }
}

/** Open a session, run fn, always close. */
export async function withSession<T>(
  fn: (s: WordCraftSession) => Promise<T>,
  connect?: string,
  author?: string,
): Promise<T> {
  const s = await WordCraftSession.open(connect, author);
  try {
    return await fn(s);
  } finally {
    s.close();
  }
}

/** One-shot CLI call (--version, commands, controls): stdout as text. */
export function runCli(args: string[], timeoutSec = 120): Promise<string> {
  const cli = requireCli();
  return new Promise((resolve, reject) => {
    const cwd = mkdtempSync(path.join(os.tmpdir(), 'wcmcp-'));
    execFile(
      cli,
      args,
      { cwd, windowsHide: true, timeout: timeoutSec * 1000, maxBuffer: 64 * 1024 * 1024, encoding: 'utf-8' },
      (err, stdout, stderr) => {
        try {
          rmSync(cwd, { recursive: true, force: true });
        } catch {
          // ignore
        }
        if (err) reject(new Error(`wordcraft-cli ${args[0]}: ${(stderr || stdout || err.message).toString().trim()}`));
        else resolve(stdout);
      },
    );
  });
}
