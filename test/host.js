import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

export async function loadPlugin(root, overrides = {}) {
  const manifest = JSON.parse(
    await readFile(resolve(root, "plugin.json"), "utf8"),
  );
  const values = Object.fromEntries(
    Object.entries(manifest.contributes.settings).map(([key, value]) => [
      key,
      value.default,
    ]),
  );
  const formatters = new Map();
  const handlers = new Map();
  const documents = new Map();
  const diagnostics = new Map();
  const errors = [];
  const calls = [];
  let settingsChanged;
  const api = {
    languages: {
      registerFormatter: (id, callback) => formatters.set(id, callback),
      setDiagnostics: async (path, items) =>
        diagnostics.set(path, JSON.parse(JSON.stringify(items))),
      clearDiagnostics: async (path) =>
        path === undefined ? diagnostics.clear() : diagnostics.delete(path),
    },
    events: { on: (name, callback) => handlers.set(name, callback) },
    settings: {
      get: (key) => values[key],
      onChange: (callback) => {
        settingsChanged = callback;
      },
    },
    workspace: {
      root: async () => "/project",
      stat: async () => ({ isDir: false }),
      document: async (ref) => documents.get(ref.documentId) ?? null,
      documents: async () => [...documents.values()],
      ...overrides.workspace,
    },
    process: {
      run: async (...args) => {
        calls.push(args);
        return overrides.run
          ? overrides.run(...args)
          : { code: 0, stdout: "formatted\n", stderr: "" };
      },
    },
    log: { error: (message) => errors.push(message) },
  };
  const context = vm.createContext({ console });
  const modules = new Map();
  const mayoi = new vm.SyntheticModule(
    Object.keys(api),
    function () {
      for (const [name, value] of Object.entries(api))
        this.setExport(name, value);
    },
    { context, identifier: "mayoi" },
  );
  async function moduleAt(filename) {
    if (modules.has(filename)) return modules.get(filename);
    const module = new vm.SourceTextModule(await readFile(filename, "utf8"), {
      context,
      identifier: filename,
    });
    modules.set(filename, module);
    await module.link(async (specifier, referencing) =>
      specifier === "mayoi"
        ? mayoi
        : moduleAt(resolve(dirname(referencing.identifier), specifier)),
    );
    return module;
  }
  await (await moduleAt(resolve(root, manifest.main))).evaluate();
  return {
    manifest,
    values,
    formatters,
    documents,
    diagnostics,
    errors,
    calls,
    emit: async (name, payload) => handlers.get(name)?.(payload),
    changeSettings: async () => settingsChanged?.(),
  };
}

export function documentFor(
  path = "/project/src/file with spaces.ts",
  text = "const value=1\n",
  language = "typescript",
) {
  const document = {
    path,
    language,
    version: 1,
    isDirty: false,
    ref: { windowId: 1, documentId: 1 },
    text: async () => text,
    snapshot: async () => ({
      path: document.path,
      ref: document.ref,
      version: document.version,
      text,
    }),
  };
  return document;
}

export const rootFor = (url) => resolve(dirname(fileURLToPath(url)), "..");
