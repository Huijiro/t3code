import type { Line, StyleInput, Styles } from "tui";

// Trailing punctuation usually ends the sentence, not the URL.
const URL = /https?:\/\/[^\s<>()`"'\]]*[^\s<>()`"'\].,;:!?]/g;
const PATH = /(?<![\w/.~-])\/(?:[\w.@+-]+\/)+[\w.@+-]*\w/g;

/** Absolute paths cut to their last two parts, for one-line step summaries. */
export const shortPaths = (text: string) =>
  text.replace(PATH, (path) => {
    const parts = path.split("/").filter(Boolean);
    return parts.length > 2 ? `…/${parts.slice(-2).join("/")}` : path;
  });

/** Bare URLs in Markdown become autolinks, so the renderer links them; code stays as written. */
export function autolinkMarkdown(markdown: string): string {
  if (!markdown.includes("http")) return markdown;
  let fenced = false;
  return markdown
    .split("\n")
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) {
        fenced = !fenced;
        return line;
      }
      if (fenced) return line;
      // Odd pieces sit between backticks: inline code.
      return line
        .split("`")
        .map((piece, index) =>
          index % 2 === 1
            ? piece
            : piece.replace(URL, (url, at: number) =>
                /(\]\(|<)$/.test(piece.slice(0, at)) ? url : `<${url}>`,
              ),
        )
        .join("`");
    })
    .join("\n");
}

/** Plain text as spans, its URLs and absolute paths clickable where the terminal supports OSC 8. */
export function linkedLine(text: string, style: StyleInput, styles: Styles): Line {
  const found: Array<{ at: number; text: string; link: string }> = [];
  for (const match of text.matchAll(URL)) {
    found.push({ at: match.index, text: match[0], link: match[0] });
  }
  for (const match of text.matchAll(PATH)) {
    if (found.some((link) => match.index >= link.at && match.index < link.at + link.text.length))
      continue;
    found.push({ at: match.index, text: match[0], link: `file://${encodeURI(match[0])}` });
  }
  if (found.length === 0) return [{ text, style: styles.style(style) }];
  found.sort((a, b) => a.at - b.at);
  const line: Line = [];
  let from = 0;
  for (const link of found) {
    if (link.at > from) line.push({ text: text.slice(from, link.at), style: styles.style(style) });
    line.push({
      text: link.text,
      style: styles.style({ ...style, underline: true, link: link.link }),
    });
    from = link.at + link.text.length;
  }
  if (from < text.length) line.push({ text: text.slice(from), style: styles.style(style) });
  return line;
}
