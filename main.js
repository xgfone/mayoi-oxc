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

function parentDirectory(path) {
  const root =
    path.match(
      /^(?:\/(?:ssh|wsl):[^/]+)?(?:[A-Za-z]:\/|\/\/[^/]+\/[^/]+\/|\/)/,
    )?.[0] ?? "/";
  return path.slice(0, Math.max(path.lastIndexOf("/"), root.length));
}

function pluginSettings(project = {}) {
  const values = {
    oxfmtPath: settings.get("oxfmtPath"),
    oxfmtArgs: settings.get("oxfmtArgs"),
    oxlintPath: settings.get("oxlintPath"),
    oxlintArgs: settings.get("oxlintArgs"),
    lintEnabled: settings.get("lintEnabled"),
  };
  for (const key of Object.keys(values)) {
    const value = project[key];
    if (value === undefined) continue;
    const valid = key.endsWith("Args")
      ? Array.isArray(value) && value.every((arg) => typeof arg === "string")
      : typeof value === (key === "lintEnabled" ? "boolean" : "string");
    if (!valid)
      throw new Error(`Invalid plugins.oxc.${key} in .mayoi/settings.json.`);
    values[key] = value;
  }
  return values;
}

async function projectFor(path) {
  const directory = parentDirectory(path.replace(/\\/g, "/"));
  let packageRoot = "";
  for (let cwd = directory; ; cwd = parentDirectory(cwd)) {
    const base = cwd.replace(/\/$/, "");
    const config = `${base}/.mayoi/settings.json`;
    if ((await workspace.stat(config))?.isDir === false) {
      const project = JSON.parse(await workspace.readFile(config));
      return { cwd, ...pluginSettings(project?.plugins?.oxc ?? {}) };
    }
    if (
      !packageRoot &&
      (await workspace.stat(`${base}/package.json`))?.isDir === false
    )
      packageRoot = cwd;
    // Stay inside this repository when searching for project preferences.
    if (await workspace.stat(`${base}/.git`))
      return { cwd: packageRoot || cwd, ...pluginSettings() };
    if (parentDirectory(cwd) === cwd)
      return { cwd: packageRoot || directory, ...pluginSettings() };
  }
}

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
  const project = await projectFor(document.path);
  const { cwd } = project;
  const command = await commandFor("oxfmt", project.oxfmtPath, cwd);
  const result = await process.run(
    command,
    [...project.oxfmtArgs, "--stdin-filepath", filename],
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

async function runLint(snapshot, project) {
  const filename = snapshot.path.replace(/^\/(ssh|wsl):[^/]+/, "");
  const command = await commandFor("oxlint", project.oxlintPath, project.cwd);
  const result = await process.run(
    command,
    [...project.oxlintArgs, "--format", "json", filename],
    { cwd: project.cwd, timeout: 10000 },
  );
  const failure =
    result.stderr.trim() || `Oxlint exited with code ${result.code}.`;
  if (result.code !== 0 && result.code !== 1) throw new Error(failure);
  const items = diagnosticsFromJSON(result.stdout, snapshot.text, filename);
  if (result.code === 1 && items.length === 0) throw new Error(failure);
  return items;
}

async function lintDocument(document) {
  if (!document.path || document.isDirty) return;
  const extension = document.path
    .slice(document.path.lastIndexOf("."))
    .toLowerCase();
  if (!lintExtensions.has(extension)) return;
  const key = `${document.ref.windowId}:${document.ref.documentId}`;
  const check = { path: document.path, ref: document.ref };
  checks.set(key, check);
  try {
    const snapshot = await document.snapshot();
    const project = await projectFor(snapshot.path);
    if (checks.get(key) !== check) return;
    if (!project.lintEnabled) {
      await languages.clearDiagnostics(snapshot.path);
      return;
    }
    const items = await runLint(snapshot, project);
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

async function recheckDocuments(prefix = "") {
  const affected = [...checks.entries()].filter(([, check]) =>
    check.path.replace(/\\/g, "/").startsWith(prefix),
  );
  for (const [key] of affected) checks.delete(key);
  for (const [, check] of affected) {
    await languages.clearDiagnostics(check.path);
    const document = await workspace.document(check.ref);
    if (document) await lintDocument(document);
  }
}

events.on("editor.open", ({ document }) => lintDocument(document));
events.on("editor.didSave", ({ document }) => {
  const path = document.path.replace(/\\/g, "/");
  const config = ".mayoi/settings.json";
  return path.endsWith("/" + config)
    ? recheckDocuments(path.slice(0, -config.length))
    : lintDocument(document);
});
events.on("editor.change", ({ document }) => {
  if (document.isDirty) return clearDocument(document);
});
events.on("editor.close", clearDocument);
events.on("editor.metadata", async ({ document }) => {
  await clearDocument(document);
  await lintDocument(document);
});
settings.onChange(() => recheckDocuments());
