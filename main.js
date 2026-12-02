import { events, languages, log, process, settings, workspace } from "mayoi";
import { diagnosticsFromJSON } from "./diagnostics.js";

const checks = new Map();
const lintExtensions = new Set([
  ".js",
  ".mjs",
  ".cjs",
  ".jsx",
  ".ts",
  ".mts",
  ".cts",
  ".tsx",
  ".vue",
  ".svelte",
  ".astro",
]);

async function commandFor(name, configured, cwd) {
  if (configured) return configured;
  if (cwd) {
    const local = await workspace.stat(
      `${cwd.replace(/\/$/, "")}/node_modules/.bin/${name}`,
    );
    if (local && !local.isDir) return `./node_modules/.bin/${name}`;
  }
  return name;
}

languages.registerFormatter("oxc.format", async (document) => {
  if (!document.path)
    throw new Error("Save the document before formatting with Oxfmt.");
  const filename = document.path.replace(/^\/(ssh|wsl):[^/]+/, "");
  const cwd = await workspace.root();
  const command = await commandFor("oxfmt", settings.get("oxfmtPath"), cwd);
  const result = await process.run(
    command,
    [...settings.get("oxfmtArgs"), "--stdin-filepath", filename],
    {
      cwd,
      input: await document.text(),
      timeout: 10000,
    },
  );
  if (result.code !== 0) {
    throw new Error(
      result.stderr.trim() || `Oxfmt exited with code ${result.code}.`,
    );
  }
  return result.stdout;
});

async function clearDocument({ path, ref }) {
  const key = `${ref.windowId}:${ref.documentId}`;
  const previous = checks.get(key);
  checks.delete(key);
  if (previous?.path && previous.path !== path) {
    await languages.clearDiagnostics(previous.path);
  }
  if (path) await languages.clearDiagnostics(path);
}

async function lintDocument(document) {
  if (!settings.get("lintEnabled") || !document.path || document.isDirty)
    return;
  const extension = document.path
    .slice(document.path.lastIndexOf("."))
    .toLowerCase();
  if (!lintExtensions.has(extension)) return;
  const key = `${document.ref.windowId}:${document.ref.documentId}`;
  const check = { path: document.path };
  checks.set(key, check);
  try {
    const snapshot = await document.snapshot();
    const filename = snapshot.path.replace(/^\/(ssh|wsl):[^/]+/, "");
    const cwd = await workspace.root();
    const command = await commandFor("oxlint", settings.get("oxlintPath"), cwd);
    const result = await process.run(
      command,
      [...settings.get("oxlintArgs"), "--format", "json", filename],
      { cwd, timeout: 10000 },
    );
    const failure =
      result.stderr.trim() || `Oxlint exited with code ${result.code}.`;
    if (result.code !== 0 && result.code !== 1) throw new Error(failure);
    const items = diagnosticsFromJSON(result.stdout, snapshot.text, filename);
    if (result.code === 1 && items.length === 0) throw new Error(failure);
    const current = await workspace.document(snapshot.ref);
    if (checks.get(key) !== check || !current || current.isDirty) return;
    if (current.version !== snapshot.version || current.path !== snapshot.path)
      return;
    await languages.setDiagnostics(snapshot.path, items, { source: "oxlint" });
  } catch (error) {
    if (checks.get(key) !== check) return;
    await languages.clearDiagnostics(document.path);
    log.error(`Oxlint: ${error.message || error}`);
  }
}

for (const event of ["editor.open", "editor.didSave"]) {
  events.on(event, ({ document }) => lintDocument(document));
}
events.on("editor.change", ({ document }) => {
  if (document.isDirty) return clearDocument(document);
});
events.on("editor.close", clearDocument);
events.on("editor.metadata", async ({ document }) => {
  await clearDocument(document);
  await lintDocument(document);
});
settings.onChange(async () => {
  checks.clear();
  await languages.clearDiagnostics();
  for (const document of await workspace.documents())
    await lintDocument(document);
});
