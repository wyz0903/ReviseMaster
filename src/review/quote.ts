import type { Anchor } from "../../contracts/workspace.ts";

export function isPdfText(anchor: Anchor): boolean {
  return anchor.kind === "text" && !!anchor.page;
}

// PDF.js exposes the page's visual lines. Reflow only their display copy so
// source matching and stored annotations keep the exact selected text.
export function reviewQuote(anchor: Anchor): string {
  const { quote } = anchor;
  if (!isPdfText(anchor)) return quote;

  const lines = quote
    .split(/[\r\n\u2028\u2029]+/u)
    .map((line) => line.trim())
    .filter(Boolean);
  // A printed hyphen may be a TeX line break or part of a compound word.
  // Only join a split word when the mapped source supports that spelling.
  const source = /[-‐][ \t]*[\r\n\u2028\u2029]/u.test(quote)
    ? anchor.candidates
        ?.map((c) => c.quote)
        .join("\n")
        .replaceAll("‐", "-")
    : undefined;
  const words = source && new Set(source.match(/\p{Script=Latin}+/gu));
  return lines
    .map((line, i) => {
      const next = lines[i + 1];
      if (!next) return line;
      if (line.endsWith("\u00ad")) return line.slice(0, -1);
      if (source && words && /[-‐]$/u.test(line)) {
        const left = line.match(/(\p{Script=Latin}+)[-‐]$/u)?.[1];
        const right = next.match(/^\p{Script=Latin}+/u)?.[0];
        if (
          left &&
          right &&
          words.has(left + right) &&
          !source.includes(left + "-" + right)
        )
          return line.slice(0, -1);
      }
      if (
        /[-‐‑–—([{\p{Script=Han}、。！？；：，（）《》“”]$/u.test(line) ||
        /^[-‐‑–—.,:;!?%)\]}\p{Script=Han}、。！？；：，（）《》“”]/u.test(next)
      )
        return line;
      return line + " ";
    })
    .join("");
}
