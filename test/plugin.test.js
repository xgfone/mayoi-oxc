import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  readFile,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { diagnosticsFromJSON } from "../diagnostics.js";
import { documentFor, loadPlugin, rootFor } from "./host.js";

const root = rootFor(import.meta.url);

function report(text, word = "unused") {
  return JSON.stringify({
    diagnostics: [
      {
        filename: "src/file with spaces.ts",
        message: "Unused variable",
        help: "Remove it",
        code: "eslint(no-unused-vars)",
        severity: "warning",
        labels: [
          {
            span: {
              offset: Buffer.byteLength(text.slice(0, text.indexOf(word))),
              length: Buffer.byteLength(word),
            },
          },
        ],
      },
    ],
  });
}

test("Oxfmt receives buffer text, project cwd and separate literal arguments", async () => {
  const host = await loadPlugin(root);
  host.values.oxfmtArgs = ["--config", "config with spaces.json"];
  const document = documentFor();
  assert.equal(
    await host.formatters.get("oxc.format")(document),
    "formatted\n",
  );
  assert.deepEqual(JSON.parse(JSON.stringify(host.calls[0])), [
    "./node_modules/.bin/oxfmt",
    ["--config", "config with spaces.json", "--stdin-filepath", document.path],
    { cwd: "/project", input: await document.text(), timeout: 10000 },
  ]);
  assert.equal(host.manifest.contributes.languageServers, undefined);
});

test("failed Oxfmt output is rejected and untitled files do not run a command", async () => {
  const host = await loadPlugin(root, {
    run: async () => ({
      code: 2,
      stdout: "partial output",
      stderr: "invalid source",
    }),
  });
  await assert.rejects(
    host.formatters.get("oxc.format")(documentFor()),
    /invalid source/,
  );
  await assert.rejects(
    host.formatters.get("oxc.format")(documentFor("")),
    /Save the document/,
  );
  assert.equal(host.calls.length, 1);
});

test("SSH command arguments use the host's file path", async () => {
  const host = await loadPlugin(root, {
    workspace: { root: async () => "/ssh:work/project" },
  });
  await host.formatters.get("oxc.format")(
    documentFor("/ssh:work/project/a.ts"),
  );
  assert.equal(host.calls[0][1].at(-1), "/project/a.ts");
  assert.equal(host.calls[0][2].cwd, "/ssh:work/project");
});

test("Oxlint byte offsets become UTF-16 positions across emoji and CRLF", () => {
  const text = 'const emoji = "😀"; const unused = 1;\r\ndebugger;\r\n';
  const items = diagnosticsFromJSON(
    report(text),
    text,
    "/project/src/file with spaces.ts",
  );
  assert.deepEqual(items[0].range, {
    start: { line: 0, character: text.indexOf("unused") },
    end: { line: 0, character: text.indexOf("unused") + 6 },
  });
  const second = JSON.parse(report(text));
  second.diagnostics[0].labels[0].span = {
    offset: Buffer.byteLength(text.slice(0, text.indexOf("debugger"))),
    length: 9,
  };
  assert.deepEqual(
    diagnosticsFromJSON(
      JSON.stringify(second),
      text,
      "/project/src/file with spaces.ts",
    )[0].range,
    { start: { line: 1, character: 0 }, end: { line: 1, character: 9 } },
  );
  assert.match(items[0].message, /Remove it/);
  assert.throws(
    () => diagnosticsFromJSON("{}", text, "x.ts"),
    /diagnostics array/,
  );
});

test("Oxlint publishes failures, clears old results and skips unsupported file types", async () => {
  const document = documentFor(undefined, "const unused=1;\n");
  const host = await loadPlugin(root, {
    run: async () => ({
      code: 1,
      stdout: report(await document.text()),
      stderr: "",
    }),
  });
  host.documents.set(1, document);
  await host.emit("editor.open", { document });
  assert.equal(
    host.diagnostics.get(document.path)[0].code,
    "eslint(no-unused-vars)",
  );
  assert.deepEqual(JSON.parse(JSON.stringify(host.calls[0][1])), [
    "--format",
    "json",
    document.path,
  ]);
  document.isDirty = true;
  await host.emit("editor.change", { document });
  assert.equal(host.diagnostics.size, 0);
  document.isDirty = false;
  await host.emit("editor.didSave", { document });
  await host.emit("editor.close", { path: document.path, ref: document.ref });
  assert.equal(host.diagnostics.size, 0);
  await host.emit("editor.open", {
    document: documentFor("/project/a.md", "hello", "markdown"),
  });
  await host.emit("editor.open", {
    document: documentFor("/project/a.jsb", "debugger;", "javascript"),
  });
  assert.equal(host.calls.length, 2);
});

test("out-of-order, edited and disabled lint results never publish", async () => {
  const pending = [];
  const document = documentFor(undefined, "const unused=1;\n");
  const host = await loadPlugin(root, {
    run: () => new Promise((resolve) => pending.push(resolve)),
  });
  host.documents.set(1, document);
  const result = { code: 1, stdout: report(await document.text()), stderr: "" };
  const first = host.emit("editor.open", { document });
  while (pending.length < 1) await new Promise(setImmediate);
  const second = host.emit("editor.didSave", { document });
  while (pending.length < 2) await new Promise(setImmediate);
  pending[1]({ code: 0, stdout: '{"diagnostics":[]}', stderr: "" });
  await second;
  pending[0](result);
  await first;
  assert.deepEqual(host.diagnostics.get(document.path), []);
  const third = host.emit("editor.didSave", { document });
  while (pending.length < 3) await new Promise(setImmediate);
  document.version++;
  pending[2](result);
  await third;
  assert.deepEqual(host.diagnostics.get(document.path), []);
  const fourth = host.emit("editor.didSave", { document });
  while (pending.length < 4) await new Promise(setImmediate);
  host.values.lintEnabled = false;
  await host.changeSettings();
  pending[3](result);
  await fourth;
  assert.equal(host.diagnostics.size, 0);
});

test("Oxlint execution/JSON errors clear diagnostics and reach the plugin log", async () => {
  const document = documentFor();
  const host = await loadPlugin(root, {
    run: async () => ({ code: 2, stdout: "broken", stderr: "invalid config" }),
  });
  host.documents.set(1, document);
  host.diagnostics.set(document.path, [{ message: "old" }]);
  await host.emit("editor.didSave", { document });
  assert.equal(host.diagnostics.size, 0);
  assert.equal(host.errors.length, 1);
});

test(
  "real project-local Oxfmt and Oxlint honor configs and file positions",
  { skip: !process.env.MAYOI_OXFMT || !process.env.MAYOI_OXLINT },
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "mayoi-oxc-test-"));
    await mkdir(join(directory, "node_modules/.bin"), { recursive: true });
    await writeFile(join(directory, "package.json"), "{}");
    await symlink(
      process.env.MAYOI_OXFMT,
      join(directory, "node_modules/.bin/oxfmt"),
    );
    await symlink(
      process.env.MAYOI_OXLINT,
      join(directory, "node_modules/.bin/oxlint"),
    );
    await writeFile(
      join(directory, ".oxfmtrc.json"),
      '{"semi":false,"singleQuote":true}',
    );
    await writeFile(
      join(directory, ".oxlintrc.json"),
      '{"rules":{"no-debugger":"error","no-unused-vars":"warn"}}',
    );
    const execute = async (command, args, options) =>
      new Promise((resolve, reject) => {
        const child = execFile(
          command,
          args,
          { cwd: options.cwd, timeout: options.timeout },
          (error, stdout, stderr) => {
            if (error && typeof error.code !== "number") return reject(error);
            resolve({ code: error?.code ?? 0, stdout, stderr });
          },
        );
        child.stdin.end(options.input);
      });
    const host = await loadPlugin(root, {
      run: execute,
      workspace: {
        stat: async (filename) => {
          try {
            return { isDir: (await stat(filename)).isDirectory() };
          } catch (error) {
            if (error.code === "ENOENT") return null;
            throw error;
          }
        },
        readFile: (filename) => readFile(filename, "utf8"),
      },
    });
    const cases = {
      "a.js": ["javascript", 'export const value="hello";'],
      "a.mjs": ["javascript", 'export const value="hello";'],
      "a.cjs": ["javascript", 'const value="hello";'],
      "a.ts": ["typescript", "export const value:number=1;"],
      "a.mts": ["typescript", "export const value:number=1;"],
      "a.cts": ["typescript", "export const value:number=1;"],
      "a.tsx": ["typescript", 'export const View=()=> <div title="hello"/>;'],
      "a.jsx": ["react", "export const View=()=> <div/>;"],
      "a.json": ["json", '{"a":1,"b":2}'],
      "a.jsonc": ["jsonc", '// comment\n{"a":1,"b":2}'],
      "a.json5": ["json5", "{hello:'world'}"],
      "a.css": ["css", "a{color:red}"],
      "a.pcss": ["css", "a{color:red}"],
      "a.postcss": ["css", "a{color:red}"],
      "a.wxss": ["css", "a{color:red}"],
      "a.scss": ["scss", "$color:red;a{color:$color}"],
      "a.less": ["less", "@color:red;a{color:@color}"],
      "a.html": ["html", "<div><span>Hello</span></div>"],
      "a.component.html": ["html", '<div *ngIf="value">{{value}}</div>'],
      "a.vue": [
        "vue",
        "<template><div>Hello</div></template><script>export default{}</script>",
      ],
      "a.graphql": ["graphql", "query Example{user{id name}}"],
      "a.gql": ["graphql", "query Example{user{id name}}"],
      "a.yaml": ["yaml", "items: [a,b]"],
      "a.md": ["markdown", "# Title\n\n-   item\n"],
      "a.mdx": ["mdx", "# Hello\n\n<Component x={1}/>\n"],
      "a.hbs": ["handlebars", "<div>{{ name }}</div>"],
      "a.mjml": [
        "mjml",
        "<mjml><mj-body><mj-section><mj-column><mj-text>Hello</mj-text></mj-column></mj-section></mj-body></mjml>",
      ],
      ".babelrc": ["json", '{"a":1,"b":2}'],
      README: ["markdown", "# Hello\n\n-   item\n"],
      "a.toml": ["toml", "value={a=1,b=2}"],
    };
    for (const [name, [language, source]] of Object.entries(cases)) {
      assert.ok(
        host.manifest.contributes.formatters[0].languages.includes(language),
        name,
      );
      const filename = join(directory, name);
      await writeFile(filename, "on disk\n");
      const formatted = await host.formatters.get("oxc.format")(
        documentFor(filename, source, language),
      );
      assert.notEqual(formatted, source, name);
      assert.equal(await readFile(filename, "utf8"), "on disk\n");
      assert.equal(
        await host.formatters.get("oxc.format")(
          documentFor(filename, formatted, language),
        ),
        formatted,
        name,
      );
      if (name === "a.js")
        assert.equal(formatted, "export const value = 'hello'\n");
    }
    const text = 'const emoji = "😀"; const unused = 1;\ndebugger;\n';
    const filename = join(directory, "unicode example.ts");
    await writeFile(filename, text);
    const document = documentFor(filename, text);
    host.documents.set(1, document);
    await host.emit("editor.didSave", { document });
    const items = host.diagnostics.get(filename);
    assert.equal(items.length, 3, host.errors.join("\n"));
    assert.equal(
      items.find((item) => item.message.includes("'unused'")).range.start
        .character,
      text.indexOf("unused"),
    );
    assert.ok(items.some((item) => item.severity === "error"));
    const components = {
      "component.vue": [
        "vue",
        "<template><div>😀</div></template>\n<script>debugger;</script>",
      ],
      "component.svelte": [
        "svelte",
        "<div>😀</div>\n<script>debugger;</script>",
      ],
      "component.astro": [
        "astro",
        '---\nconst emoji="😀"; debugger;\n---\n<div/>',
      ],
    };
    for (const [name, [language, source]] of Object.entries(components)) {
      const path = join(directory, name);
      await writeFile(path, source);
      const component = documentFor(path, source, language);
      host.documents.set(1, component);
      await host.emit("editor.didSave", { document: component });
      const diagnostic = host.diagnostics
        .get(path)
        ?.find((item) => item.code === "eslint(no-debugger)");
      assert.ok(diagnostic, `${name}: ${host.errors.join("\n")}`);
      const before = source.slice(0, source.indexOf("debugger"));
      assert.deepEqual(
        diagnostic.range.start,
        {
          line: before.split("\n").length - 1,
          character: before.split("\n").at(-1).length,
        },
        name,
      );
    }
  },
);

test("tool discovery prefers the project, then PATH, with explicit overrides", async (t) => {
  for (const tool of ["oxfmt", "oxlint"]) {
    await t.test(tool, async () => {
      let installed = { isDir: false };
      const lookedUp = [];
      const host = await loadPlugin(root, {
        workspace: {
          stat: async (filename) => {
            if (filename.endsWith(`/node_modules/.bin/${tool}`)) {
              lookedUp.push(filename);
              return installed;
            }
            return filename === "/project/package.json"
              ? { isDir: false }
              : null;
          },
        },
        run: async () => ({
          code: 0,
          stdout: tool === "oxlint" ? '{"diagnostics":[]}' : "formatted\n",
          stderr: "",
        }),
      });
      const document = documentFor();
      host.documents.set(1, document);
      const invoke = () =>
        tool === "oxfmt"
          ? host.formatters.get("oxc.format")(document)
          : host.emit("editor.didSave", { document });
      await invoke();
      assert.equal(host.calls.at(-1)[0], `./node_modules/.bin/${tool}`);
      assert.equal(lookedUp.at(-1), `/project/node_modules/.bin/${tool}`);

      installed = null;
      await invoke();
      assert.equal(host.calls.at(-1)[0], tool);

      installed = { isDir: true };
      await invoke();
      assert.equal(host.calls.at(-1)[0], tool);

      installed = { isDir: false };
      host.values[`${tool}Path`] = `/custom/${tool}`;
      const before = lookedUp.length;
      await invoke();
      assert.equal(host.calls.at(-1)[0], `/custom/${tool}`);
      assert.equal(lookedUp.length, before);

      host.values[`${tool}Path`] = "";
      installed = null;
      document.path = "/loose/a.ts";
      await invoke();
      assert.equal(host.calls.at(-1)[0], tool);
      assert.equal(host.calls.at(-1)[2].cwd, "/loose");
      assert.equal(lookedUp.at(-1), `/loose/node_modules/.bin/${tool}`);
      assert.deepEqual(host.errors, []);
    });
  }
});

test("project overrides stay with their documents during concurrent formatting", async () => {
  const host = await loadPlugin(root);
  host.files.clear();
  host.values.oxfmtPath = "/user/oxfmt";
  host.values.oxfmtArgs = ["--user-option"];
  const a = "/projects/first app";
  const b = "/projects/second app";
  host.files.set(
    `${a}/.mayoi/settings.json`,
    JSON.stringify({
      plugins: {
        oxc: {
          oxfmtPath: "./tools/custom formatter",
          oxfmtArgs: ["--config", "a rules.json"],
        },
      },
    }),
  );
  host.files.set(
    `${b}/.mayoi/settings.json`,
    JSON.stringify({
      plugins: { oxc: { oxfmtPath: "", oxfmtArgs: [] } },
    }),
  );
  host.files.set(`${b}/node_modules/.bin/oxfmt`, "");
  const first = documentFor(`${a}/src/a.ts`, "first buffer");
  const second = documentFor(`${b}/src/b.ts`, "second buffer");
  second.ref.windowId = 2;
  await Promise.all(
    [first, second].map((document) =>
      host.formatters.get("oxc.format")(document),
    ),
  );
  const callA = host.calls.find(([, , options]) => options.cwd === a);
  const callB = host.calls.find(([, , options]) => options.cwd === b);
  assert.equal(callA[0], "./tools/custom formatter");
  assert.deepEqual(Array.from(callA[1]), [
    "--config",
    "a rules.json",
    "--stdin-filepath",
    first.path,
  ]);
  assert.equal(callA[2].input, "first buffer");
  assert.equal(callB[0], "./node_modules/.bin/oxfmt");
  assert.deepEqual(Array.from(callB[1]), ["--stdin-filepath", second.path]);
  assert.equal(callB[2].input, "second buffer");
  assert.equal(host.values.oxfmtPath, "/user/oxfmt");
  assert.deepEqual(host.values.oxfmtArgs, ["--user-option"]);

  host.files.set(
    `${a}/.mayoi/settings.json`,
    JSON.stringify({
      plugins: { oxc: { oxfmtArgs: ["--updated"] } },
    }),
  );
  await host.formatters.get("oxc.format")(first);
  assert.equal(host.calls.at(-1)[0], "/user/oxfmt");
  assert.equal(host.calls.at(-1)[1][0], "--updated");
});

test("project lookup honors settings, packages, repositories and path boundaries", async (t) => {
  const cases = [
    {
      name: "workspace settings above a nested package",
      file: "/repo/packages/app/src/a.ts",
      markers: [
        "/repo/.mayoi/settings.json",
        "/repo/packages/app/package.json",
      ],
      cwd: "/repo",
    },
    {
      name: "nearest project settings",
      file: "/repo/app/src/a.ts",
      markers: ["/repo/.mayoi/settings.json", "/repo/app/.mayoi/settings.json"],
      cwd: "/repo/app",
    },
    {
      name: "nearest package without project settings",
      file: "/repo/app/src/a.ts",
      markers: ["/repo/package.json", "/repo/app/package.json", "/repo/.git"],
      cwd: "/repo/app",
    },
    {
      name: "repository boundary excludes parent preferences",
      file: "/repo/src/a.ts",
      markers: ["/repo/.git", "/.mayoi/settings.json"],
      cwd: "/repo",
    },
    {
      name: "standalone file",
      file: "/scratch/src/a.ts",
      markers: [],
      cwd: "/scratch/src",
    },
    { name: "filesystem root", file: "/a.ts", markers: [], cwd: "/" },
    {
      name: "Windows drive",
      file: "C:\\repo\\src\\a.ts",
      markers: ["C:/repo/package.json"],
      cwd: "C:/repo",
    },
    {
      name: "Windows drive root",
      file: "C:\\a.ts",
      markers: [],
      cwd: "C:/",
    },
    {
      name: "UNC share",
      file: "\\\\server\\share\\src\\a.ts",
      markers: [],
      cwd: "//server/share/src",
    },
    {
      name: "SSH host",
      file: "/ssh:other/repo/src/a.ts",
      markers: ["/ssh:other/repo/.mayoi/settings.json"],
      cwd: "/ssh:other/repo",
    },
    {
      name: "WSL distribution",
      file: "/wsl:Ubuntu/repo/src/a.ts",
      markers: ["/wsl:Ubuntu/repo/package.json"],
      cwd: "/wsl:Ubuntu/repo",
    },
  ];
  for (const { name, file, markers, cwd } of cases) {
    await t.test(name, async () => {
      const host = await loadPlugin(root);
      host.files.clear();
      for (const marker of markers) host.files.set(marker, "{}");
      host.files.set(
        "/.mayoi/settings.json",
        JSON.stringify({
          plugins: { oxc: { oxfmtPath: "/unrelated/tool" } },
        }),
      );
      // Only the repository-boundary case should see a parent preference to reject.
      if (!markers.includes("/.mayoi/settings.json"))
        host.files.delete("/.mayoi/settings.json");
      host.values.oxfmtPath = "/user/oxfmt";
      await host.formatters.get("oxc.format")(documentFor(file));
      assert.equal(host.calls[0][0], "/user/oxfmt");
      assert.equal(host.calls[0][2].cwd, cwd);
      assert.equal(
        host.calls[0][1].at(-1),
        file.replace(/^\/(ssh|wsl):[^/]+/, ""),
      );
    });
  }
});

test("invalid project JSON and option types fail before running the formatter", async () => {
  for (const text of [
    "{",
    JSON.stringify({ plugins: { oxc: { oxfmtArgs: "--bad" } } }),
    JSON.stringify({ plugins: { oxc: { oxfmtPath: 1 } } }),
    JSON.stringify({ plugins: { oxc: { oxfmtArgs: [1] } } }),
  ]) {
    const host = await loadPlugin(root);
    host.files.set("/project/.mayoi/settings.json", text);
    await assert.rejects(host.formatters.get("oxc.format")(documentFor()));
    assert.equal(host.calls.length, 0);
  }
});

test("Oxlint honors project overrides in separate windows with the same document ID", async () => {
  const host = await loadPlugin(root, {
    run: async () => ({
      code: 1,
      stdout: report("const unused=1;\n"),
      stderr: "",
    }),
  });
  host.files.clear();
  host.values.lintEnabled = false;
  host.files.set(
    "/projects/prettier/.mayoi/settings.json",
    JSON.stringify({
      plugins: { oxc: { lintEnabled: false } },
    }),
  );
  host.files.set(
    "/projects/oxc/.mayoi/settings.json",
    JSON.stringify({
      plugins: {
        oxc: {
          lintEnabled: true,
          oxlintPath: "./tools/oxlint",
          oxlintArgs: ["--config", "lint rules.json"],
        },
      },
    }),
  );
  const first = documentFor(
    "/projects/prettier/src/file with spaces.ts",
    "const unused=1;\n",
  );
  const second = documentFor(
    "/projects/oxc/src/file with spaces.ts",
    "const unused=1;\n",
  );
  second.ref.windowId = 2;
  host.documents.set("1:1", first);
  host.documents.set("2:1", second);
  await Promise.all(
    [first, second].map((document) => host.emit("editor.open", { document })),
  );
  assert.equal(host.calls.length, 1);
  assert.equal(host.calls[0][0], "./tools/oxlint");
  assert.deepEqual(Array.from(host.calls[0][1]), [
    "--config",
    "lint rules.json",
    "--format",
    "json",
    second.path,
  ]);
  assert.equal(host.calls[0][2].cwd, "/projects/oxc");
  assert.equal(host.diagnostics.has(first.path), false);
  assert.equal(host.diagnostics.get(second.path).length, 1);

  host.files.set("/projects/oxc/.mayoi/settings.json", "{}");
  await host.changeSettings();
  assert.equal(host.calls.length, 1);
  assert.equal(host.diagnostics.size, 0);
  host.values.lintEnabled = true;
  await host.changeSettings();
  assert.equal(host.calls.length, 2);
  assert.equal(host.calls.at(-1)[2].cwd, "/projects/oxc");
  assert.equal(host.diagnostics.has(first.path), false);
});

test("saving project settings invalidates only that project's pending lint and can re-enable it", async () => {
  const pending = [];
  const host = await loadPlugin(root, {
    run: (...args) => new Promise((resolve) => pending.push({ args, resolve })),
  });
  host.files.clear();
  for (const project of ["one", "one-other"]) {
    host.files.set(
      `/projects/${project}/.mayoi/settings.json`,
      JSON.stringify({
        plugins: { oxc: { lintEnabled: true } },
      }),
    );
  }
  const first = documentFor(
    "/projects/one/src/file with spaces.ts",
    "const unused=1;\n",
  );
  const second = documentFor(
    "/projects/one-other/src/file with spaces.ts",
    "const unused=1;\n",
  );
  second.ref.windowId = 2;
  host.documents.set("1:1", first);
  host.documents.set("2:1", second);
  const initial = [first, second].map((document) =>
    host.emit("editor.open", { document }),
  );
  while (pending.length < 2) await new Promise(setImmediate);
  const config = documentFor(
    "/projects/one/.mayoi/settings.json",
    "{}",
    "json",
  );
  host.files.set(
    config.path,
    JSON.stringify({ plugins: { oxc: { lintEnabled: false } } }),
  );
  await host.emit("editor.didSave", { document: config });
  const result = { code: 1, stdout: report(await first.text()), stderr: "" };
  for (const job of pending) job.resolve(result);
  await Promise.all(initial);
  assert.equal(host.diagnostics.has(first.path), false);
  assert.equal(host.diagnostics.get(second.path).length, 1);
  assert.equal(host.calls.length, 2);

  host.files.set(
    config.path,
    JSON.stringify({ plugins: { oxc: { lintEnabled: true } } }),
  );
  const refresh = host.emit("editor.didSave", { document: config });
  while (pending.length < 3) await new Promise(setImmediate);
  assert.equal(pending[2].args[2].cwd, "/projects/one");
  pending[2].resolve(result);
  await refresh;
  assert.equal(host.diagnostics.get(first.path).length, 1);
  assert.equal(host.diagnostics.get(second.path).length, 1);
  assert.deepEqual(host.errors, []);
});

test("valid project overrides replace invalid user defaults", async () => {
  const host = await loadPlugin(root);
  host.values.oxfmtPath = 1;
  host.values.oxfmtArgs = "--invalid";
  host.files.set(
    "/project/.mayoi/settings.json",
    JSON.stringify({
      plugins: { oxc: { oxfmtPath: "project-tool", oxfmtArgs: [] } },
    }),
  );
  await host.formatters.get("oxc.format")(documentFor());
  assert.equal(host.calls[0][0], "project-tool");
  assert.deepEqual(Array.from(host.calls[0][1]), [
    "--stdin-filepath",
    "/project/src/file with spaces.ts",
  ]);
});
