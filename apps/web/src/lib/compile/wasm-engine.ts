// Browser-side TeX compilation. The engine bytes are never vendored: the SDK
// module is loaded lazily and its runtime (WASM, bundles, TeX Live packages) is
// resolved from the CDN picked in Task 1.
//
// Attribution: @siglum/engine 0.2.2 — MIT, Copyright 2026 Siglum Project —
// built on BusyTeX / TeX Live 2026 and served from https://packages.siglum.org.

import type { Diagnostic, ProjectStats } from "@spektrum/shared/compile";

export const ENGINE_ASSET_ORIGIN = "https://packages.siglum.org";
export const ENGINE_VERSION = "0.2.2";
export const ENGINE_ATTRIBUTION =
  "@siglum/engine 0.2.2 (MIT, © 2026 Siglum Project) — BusyTeX / TeX Live 2026 runtime from https://packages.siglum.org";

export type CompileInput = {
  files: Record<string, string | Uint8Array>;
  mainFile: string;
};

export type CompileOutcome = {
  pdf: Uint8Array;
  log: string;
  synctex: Uint8Array | null;
  diagnostics: Diagnostic[];
  stats: ProjectStats | null;
  durationMs: number;
  ok: boolean;
};

export type WasmEngineLike = {
  load(): Promise<void>;
  write(path: string, bytes: Uint8Array): Promise<void>;
  run(mainFile: string): Promise<CompileOutcome>;
};

const utf8 = new TextEncoder();
const decoder = new TextDecoder();

// One load per engine instance. A rejected load is evicted so a later call can
// retry instead of caching a broken engine forever.
const loadPromises = new WeakMap<WasmEngineLike, Promise<void>>();

export function loadEngineOnce(engine: WasmEngineLike): Promise<void> {
  const existing = loadPromises.get(engine);
  if (existing) return existing;
  const pending = engine.load().catch((error: unknown) => {
    loadPromises.delete(engine);
    throw error;
  });
  loadPromises.set(engine, pending);
  return pending;
}

async function runWithEngine(
  engine: WasmEngineLike,
  input: CompileInput,
): Promise<CompileOutcome> {
  await loadEngineOnce(engine);
  for (const [path, contents] of Object.entries(input.files)) {
    await engine.write(
      path,
      typeof contents === "string" ? utf8.encode(contents) : contents,
    );
  }
  return engine.run(input.mainFile);
}

/**
 * Write the project into the engine's in-memory filesystem and compile it.
 * The engine is injectable so callers (and tests) can supply their own instance.
 * By default the worker path is tried first; if the worker cannot be built or
 * its protocol fails (e.g. no nested dedicated workers in Safari), retry once
 * through the direct main-thread adapter.
 */
export async function compileInBrowser(
  input: CompileInput,
  engine?: WasmEngineLike,
): Promise<CompileOutcome> {
  if (engine) return runWithEngine(engine, input);
  try {
    return await runWithEngine(createWorkerEngine(), input);
  } catch (error) {
    // Only worker construction / protocol failures justify a main-thread
    // retry. Retrying every error would double unrelated work and hide it.
    if (!(error instanceof WorkerCompileError)) throw error;
    return runWithEngine(createWasmEngine(), input);
  }
}

/** Marks failures of the worker boundary itself (not of the compile logic). */
class WorkerCompileError extends Error {
  constructor(error: unknown) {
    super(error instanceof Error ? error.message : String(error));
    this.name = "WorkerCompileError";
  }
}

/** Turn a TeX log into the compact diagnostics the rest of the app consumes. */
export function parseDiagnostics(
  log: string,
  error?: string,
  failed = false,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  // Engine font-map warnings are emitted once per font. Left raw they flood
  // the Logs panel and push real warnings out of the 200-entry cap, so exact
  // duplicate lines are folded into one summary diagnostic.
  const repeats = new Map<string, { count: number; diagnostic: Diagnostic }>();
  for (const raw of log.split("\n")) {
    const line = raw.trimEnd();
    if (!line) continue;
    const located = /^(\S+?):(\d+):\s*(.*)$/.exec(line);
    const message = located?.[3] ?? line;
    const severity: Diagnostic["severity"] = /^(!|.*\berror\b)/i.test(line)
      ? "error"
      : /(warning|overfull|underfull)/i.test(line)
        ? "warning"
        : "info";
    if (severity === "info" && !located) continue;
    const key = `${severity}|${line}`;
    const seen = repeats.get(key);
    if (seen) {
      seen.count += 1;
      continue;
    }
    const diagnostic: Diagnostic = { severity, message, raw: line };
    if (located?.[1] !== undefined) diagnostic.file = located[1];
    if (located?.[2] !== undefined) diagnostic.line = Number(located[2]) - 1;
    repeats.set(key, { count: 1, diagnostic });
    diagnostics.push(diagnostic);
    if (diagnostics.length >= 200) break;
  }
  for (const { count, diagnostic } of repeats.values()) {
    if (count > 1) {
      diagnostic.message += ` (repeated ${count} times)`;
    }
  }
  if (failed || error) {
    if (!diagnostics.some((d) => d.severity === "error")) {
      const message = error ?? "compilation failed";
      diagnostics.unshift({ severity: "error", message, raw: message });
    }
  }
  return diagnostics;
}

/**
 * The SDK returns compile metrics, not the spec's `ProjectStats` (§9.1).
 * Typed honestly here so nobody mistakes `compileTimeMs` for `words`.
 */
type SiglumStats = {
  compileTimeMs?: number;
  bundlesUsed?: string[];
  wasmHeapBytes?: number;
  memory?: { wasmHeapBytes?: number };
};

type SiglumResult = {
  success: boolean;
  pdf?: Uint8Array;
  log?: string;
  syncTexData?: string | null;
  stats?: SiglumStats | null;
  exitCode?: number;
  error?: string;
};

type SiglumCompilerLike = {
  init(): Promise<void>;
  preloadBundles?(names: string[]): Promise<{ loaded: string[]; failed: string[] }>;
  compile(
    source: string,
    options: {
      mainFile: string;
      additionalFiles: Record<string, string | Uint8Array>;
    },
  ): Promise<SiglumResult>;
};

/**
 * TS1 (text companion) Type1 fonts ship in the deferred `cm-super` bundle.
 * Documents that use siunitx, textcomp, `\thinspace` or T1 fontenc need it;
 * without it pdfTeX falls back to a 600-dpi bitmap font the WASM engine
 * cannot rasterise and the compile dies at the PDF font-embedding step.
 */
const TS1_FONT_BUNDLE = "cm-super";
const MISSING_FONT_RE = /Font [A-Za-z0-9]+(?: at \d+)? not found/;

function needsTs1Fonts(source: string): boolean {
  return /\\usepackage(?:\[[^\]]*\])?\{siunitx\}|\\thinspace|textcomp|\\usepackage\[[^\]]*T1[^\]]*\]\{fontenc\}/.test(
    source,
  );
}

/** Shared mapping: the SDK result can be non-zero even when a PDF exists. */
function toOutcome(result: SiglumResult, started: number): CompileOutcome {
  const ok = result.success === true && (result.exitCode ?? 0) === 0;
  return {
    pdf: result.pdf ?? new Uint8Array(0),
    log: result.log ?? "",
    synctex: result.syncTexData ? utf8.encode(result.syncTexData) : null,
    diagnostics: parseDiagnostics(result.log ?? "", result.error, !ok),
    // SDK metrics are not ProjectStats; mapping them here would invent numbers
    // for words/figures that the TeX engine never produced.
    stats: null,
    durationMs: Date.now() - started,
    ok,
  };
}

export type WasmEngineOptions = {
  /** Runtime asset origin; defaults to the EnginePick CDN from Task 1. */
  assetOrigin?: string;
};

/**
 * Direct adapter: lazily imports the pinned SDK, resolves its matching runtime
 * from the external CDN, then maps compile results to CompileOutcome. Used as
 * the main-thread engine and as the fallback when a worker is unavailable.
 */
export function createWasmEngine(options: WasmEngineOptions = {}): WasmEngineLike {
  const assetOrigin = options.assetOrigin ?? ENGINE_ASSET_ORIGIN;
  const files = new Map<string, Uint8Array>();
  let sdk: typeof import("@siglum/engine") | null = null;
  let runtime: Record<string, unknown> | null = null;
  let compiler: SiglumCompilerLike | null = null;

  const makeCompiler = (withTs1: boolean) => {
    const base = { ...(runtime as object) };
    compiler = new sdk!.SiglumCompiler(
      withTs1 ? { ...base, eagerBundles: { pdflatex: [TS1_FONT_BUNDLE] } } : base,
    );
    return compiler;
  };

  return {
    async load() {
      sdk = await import("@siglum/engine");
      runtime = (await sdk.resolveRuntime({ baseUrl: assetOrigin })) as unknown as Record<
        string,
        unknown
      >;
      // The compiler is constructed on first run, once the source is known:
      // TS1 documents need the deferred cm-super bundle mounted eagerly.
      compiler = null;
    },
    async write(path, bytes) {
      files.set(path, bytes);
    },
    async run(mainFile) {
      if (!sdk || !runtime) throw new Error("WASM engine is not loaded");
      const main = files.get(mainFile);
      if (!main) throw new Error(`main file was not written: ${mainFile}`);
      const additionalFiles: Record<string, string | Uint8Array> = {};
      for (const [path, bytes] of files) {
        if (path !== mainFile) additionalFiles[path] = bytes;
      }
      const started = Date.now();
      try {
        const source = decoder.decode(main);
        const needsTs1 = needsTs1Fonts(source);
        if (!compiler) {
          makeCompiler(needsTs1);
          await compiler!.init();
        }
        // Omit `engine`: "auto" is not a supported SDK value and suppresses
        // the SDK's own detectEngine(source) call.
        const compile = () =>
          compiler!.compile(source, { mainFile, additionalFiles });
        let result = await compile();
        // A missing TS1 Type1 font is only fatal on the first attempt; rebuild
        // the compiler with cm-super mounted eagerly and retry once.
        if (!result.success && !needsTs1 && MISSING_FONT_RE.test(result.log ?? "")) {
          makeCompiler(true);
          await compiler!.init();
          result = await compile();
        }
        return toOutcome(result, started);
      } finally {
        files.clear();
      }
    },
  };
}

type WorkerReply =
  | { ok: true; outcome?: CompileOutcome }
  | { ok: false; error: string };

/**
 * Worker-backed implementation of the same engine boundary. The worker entry
 * imports the installed SDK itself, so no runtime module URL is needed here.
 */
export function createWorkerEngine(options: WasmEngineOptions = {}): WasmEngineLike {
  const assetOrigin = options.assetOrigin ?? ENGINE_ASSET_ORIGIN;
  let worker: Worker | null = null;
  let nextId = 0;
  const pending = new Map<
    number,
    { resolve: (value: WorkerReply) => void; reject: (error: Error) => void }
  >();

  function terminateWorker(): void {
    if (!worker) return;
    const current = worker;
    worker = null;
    const error = new WorkerCompileError("WASM worker terminated");
    for (const entry of pending.values()) entry.reject(error);
    pending.clear();
    current.terminate();
  }

  function call(type: string, payload: Record<string, unknown>): Promise<WorkerReply> {
    if (!worker) {
      return Promise.reject(new WorkerCompileError("WASM worker is not loaded"));
    }
    const id = ++nextId;
    return new Promise<WorkerReply>((resolve, reject) => {
      pending.set(id, {
        resolve,
        reject: (error) => reject(new WorkerCompileError(error)),
      });
      try {
        worker?.postMessage({ id, type, ...payload });
      } catch (error) {
        pending.delete(id);
        reject(new WorkerCompileError(error));
      }
    });
  }

  async function start(): Promise<void> {
    if (worker) return;
    let created: Worker;
    try {
      // `new Worker(new URL(...))` is bundled by Turbopack (as in the Monaco
      // environment) instead of fetching engine bytes at runtime.
      created = new Worker(new URL("./wasm-worker.ts", import.meta.url), {
        type: "module",
      });
    } catch (error) {
      throw new WorkerCompileError(error);
    }
    worker = created;
    created.onmessage = (event: MessageEvent<{ id: number } & WorkerReply>) => {
      const entry = pending.get(event.data.id);
      if (!entry) return;
      pending.delete(event.data.id);
      if (event.data.ok) entry.resolve(event.data);
      else entry.reject(new Error(event.data.error));
    };
    created.onerror = (event: ErrorEvent) => {
      const error = new WorkerCompileError(
        new Error(event.message || "WASM worker failed"),
      );
      for (const entry of pending.values()) entry.reject(error);
      pending.clear();
      terminateWorker();
    };
    try {
      await call("load", { assetOrigin });
    } catch (error) {
      terminateWorker();
      throw error;
    }
  }

  return {
    load: start,
    async write(path, bytes) {
      if (!worker) await start();
      await call("write", { path, bytes });
    },
    async run(mainFile) {
      if (!worker) await start();
      try {
        const reply = await call("run", { mainFile });
        if (!reply.ok) throw new Error(reply.error);
        // A malformed reply is our bug, not a worker failure: do not retry.
        if (!reply.outcome) throw new Error("WASM worker returned no outcome");
        return reply.outcome;
      } finally {
        // Each compile owns a worker holding ~30 MB of WASM; never leak it.
        terminateWorker();
      }
    },
  };
}
