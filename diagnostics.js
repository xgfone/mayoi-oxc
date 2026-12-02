// Oxlint spans are UTF-8 byte offsets; Mayoi positions use UTF-16 code units.
function positionAt(text, offset) {
  let bytes = 0;
  let line = 0;
  let character = 0;
  for (const char of text) {
    const code = char.codePointAt(0);
    const size = code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
    if (bytes + size > offset) break;
    bytes += size;
    if (char === "\n") {
      line++;
      character = 0;
    } else {
      character += char.length;
    }
  }
  return { line, character };
}

export function diagnosticsFromJSON(output, text, filename) {
  const report = JSON.parse(output);
  if (!Array.isArray(report.diagnostics))
    throw new Error("Oxlint returned no diagnostics array.");
  const items = [];
  for (const diagnostic of report.diagnostics) {
    if (
      diagnostic.filename !== filename &&
      !filename.endsWith(`/${diagnostic.filename}`)
    )
      continue;
    const span = diagnostic.labels?.find((label) => label.span)?.span;
    if (!span) continue;
    items.push({
      range: {
        start: positionAt(text, span.offset),
        end: positionAt(text, span.offset + span.length),
      },
      severity: diagnostic.severity === "error" ? "error" : "warning",
      message: diagnostic.help
        ? `${diagnostic.message}\n${diagnostic.help}`
        : diagnostic.message,
      code: diagnostic.code,
    });
  }
  return items;
}
