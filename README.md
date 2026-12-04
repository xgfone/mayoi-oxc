# Oxc for Mayoi

Format with your project's Oxfmt and check code with Oxlint. Requires **Mayoi 0.23.3 or later**.

## Setup

1. Install the tools in your frontend project (recommended), or use tools already installed on PATH:

   ```sh
   npm install --save-dev oxfmt oxlint
   ```

2. From this plugin directory, load it into Mayoi:

   ```sh
   mayoi plugin dev .
   ```

3. Open your frontend project root in Mayoi. Keep `.oxfmtrc.json` and `.oxlintrc.json` there,
   or use the tools' other supported project configuration files.

4. Merge this into the project's `.mayoi/settings.json`:

```json
{
  "formatOnSave": {
    "*": true
  },
  "formatters": {
    "json": "oxc.format",
    "jsonc": "oxc.format",
    "json5": "oxc.format",
    "javascript": "oxc.format",
    "typescript": "oxc.format",
    "react": "oxc.format",
    "css": "oxc.format",
    "scss": "oxc.format",
    "less": "oxc.format",
    "html": "oxc.format",
    "angular2": "oxc.format",
    "vue": "oxc.format",
    "graphql": "oxc.format",
    "yaml": "oxc.format",
    "markdown": "oxc.format",
    "mdx": "oxc.format",
    "handlebars": "oxc.format",
    "mjml": "oxc.format",
    "toml": "oxc.format"
  }
}
```

Use **Selection → Format Document** or save manually to format. Mayoi's Auto Save
does not trigger formatting. Choose `oxc.format` explicitly when other formatter
plugins are installed.

## Supported files

| Feature    | Languages                                                                  |
| ---------- | -------------------------------------------------------------------------- |
| Formatting | JavaScript/JSX, TypeScript/TSX, JSON/JSONC/JSON5                           |
| Formatting | CSS, SCSS, Less, HTML, Angular templates, Vue                              |
| Formatting | GraphQL, YAML, TOML, Markdown, MDX, Handlebars, MJML                       |
| Linting    | JavaScript/JSX, TypeScript/TSX, and scripts in Vue, Svelte and Astro files |

Common aliases such as `.pcss`, `.gql`, `.webmanifest`, `.babelrc`
and extensionless `README` files are recognized too.

Oxlint checks named, saved files when opened or saved. Results appear as underlines
and in **Show Problems**. Editing clears old results until the next save.
Template linting and automatic fixes are not enabled.

## Settings

Project configuration is used with both project-local and global executables.
Leave extra arguments empty to let the tool discover the project’s supported
configuration files. Explicit arguments follow the tool’s own precedence rules.

Each tool prefers the document's project `node_modules/.bin` version, then
the matching command on Mayoi’s PATH. To set defaults, merge settings into
your **Mayoi user `settings.json`**:

```json
{
  "plugins": {
    "oxc": {
      "oxfmtPath": "",
      "oxfmtArgs": [],
      "oxlintPath": "",
      "oxlintArgs": [],
      "lintEnabled": true
    }
  }
}
```

To override these options for one project, put the same `plugins.oxc` object
in that project's `.mayoi/settings.json`. Project options override user
settings; arrays replace the user arguments.

For example, when both formatter plugins are installed, choose `oxc.format`
in this project's `formatters` and enable its lint checks:

```json
{
  "plugins": {
    "oxc": {
      "lintEnabled": true
    }
  }
}
```

In a project using `prettier.format`, set `plugins.oxc.lintEnabled` to `false`.
Choosing a formatter does not change linting. Saving `.mayoi/settings.json`
in Mayoi refreshes that project's lint checks; edits made outside Mayoi apply
when a source file is next opened or saved.

Keep `.mayoi/settings.json` at the intended project root. Without it, the
nearest `package.json` determines the project, or the repository root if there
is no package. Standalone files use their own directory.

Leave `oxfmtPath` and `oxlintPath` empty or omit them for automatic selection.
An explicit path or command name takes priority and pins that tool. Paths may
be absolute or project-relative. Local execution errors are reported without
switching to another version. Omit `oxfmtArgs` to use Oxfmt's configuration
discovery. The plugin uses tools you have installed and does not install them
for you.

If a command fails, check the configured path and **Show Plugin Log**.

## Development

Run `npm test` with Node.js; no test dependencies need installing.
Set `MAYOI_OXFMT` and `MAYOI_OXLINT` to installed CLI paths to include real-tool tests.

[Oxfmt documentation](https://oxc.rs/docs/guide/usage/formatter) · [Oxlint documentation](https://oxc.rs/docs/guide/usage/linter)
