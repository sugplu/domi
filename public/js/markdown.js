// A small, safe Markdown renderer for Domi's answers. Everything is escaped first; the only
// HTML that comes out is the fixed set of tags this file writes. Links must be http(s) or mailto.

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ESC[c]);
}

export function safeHref(url) {
  const u = String(url).trim();
  if (/[\u0000-\u001f\s]/.test(u)) return null;
  try {
    const p = new URL(u);
    if (p.protocol === "https:" || p.protocol === "http:" || p.protocol === "mailto:") return p.href;
  } catch { /* not a URL */ }
  return null;
}

/**
 * Where a link really goes, shown after its text when the text doesn't already say so: the host
 * ("Read more (example.com)"), or the address of a mail link. The host is the URL parser's own, so
 * look-alike letters show as "xn--..." punycode. "" when the text is the address or the host.
 */
export function linkPlace(href, text) {
  let u;
  try {
    u = new URL(href);
  } catch {
    return "";
  }
  const place = u.protocol === "mailto:" ? decodeURIComponent(u.pathname) : u.hostname;
  if (!place) return "";
  const p = place.toLowerCase().replace(/^www\./, "");
  const t = String(text).trim().toLowerCase().replace(/^(?:https?:\/\/|mailto:)/, "").replace(/^www\./, "");
  return t === p || t.startsWith(`${p}/`) || t.startsWith(`${p}?`) || t.startsWith(`${p}#`) ? "" : place;
}

const HOLD = "\u0001";

/** Inline Markdown: `code`, [text](url), bare links, **bold**, *italic*, _italic_, ~~strike~~. */
export function inline(src) {
  const held = [];
  const hold = (html) => `${HOLD}${held.push(html) - 1}${HOLD}`;
  let s = String(src).replace(/[\u0000\u0001]/g, "");
  s = s.replace(/`([^`\n]+)`/g, (_, code) => hold(`<code>${escapeHtml(code)}</code>`));
  s = s.replace(/\[([^\]\n]{1,300})\]\(([^)\s]{1,2000})\)/g, (m, text, url) => {
    const href = safeHref(url);
    if (!href) return hold(escapeHtml(text));
    const place = linkPlace(href, text);
    return hold(`<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer nofollow">${emphasis(escapeHtml(text))}</a>${place ? ` (${escapeHtml(place)})` : ""}`);
  });
  s = s.replace(/\bhttps?:\/\/[^\s<>()"']+[^\s<>()"'.,;:!?]/g, (url) => {
    const href = safeHref(url);
    return href ? hold(`<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer nofollow">${escapeHtml(url)}</a>`) : url;
  });
  s = emphasis(escapeHtml(s));
  return s.replace(new RegExp(`${HOLD}(\\d+)${HOLD}`, "g"), (_, i) => held[Number(i)] ?? "");
}

function emphasis(s) {
  return s
    .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, "<strong>$1</strong>")
    .replace(/__(?=\S)([\s\S]*?\S)__/g, "<strong>$1</strong>")
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, "<del>$1</del>")
    .replace(/(^|[^\w*])\*(?=\S)([^*\n]*?\S)\*(?!\w)/g, "$1<em>$2</em>")
    .replace(/(^|[^\w])_(?=\S)([^_\n]*?\S)_(?!\w)/g, "$1<em>$2</em>");
}

const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?\s*$/;
const tableCells = (line) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());

/** Block Markdown: paragraphs, ### headings, - and 1. lists, > quotes, ``` code, tables, ---. */
export function renderMarkdown(src) {
  const lines = String(src ?? "").replace(/\r\n?/g, "\n").split("\n");
  const out = [];
  let para = [];
  let list = null; // { type: "ul"|"ol", items: [] }
  const flushPara = () => {
    if (para.length) out.push(`<p>${para.map(inline).join("<br>")}</p>`);
    para = [];
  };
  const flushList = () => {
    if (list) out.push(`<${list.type}>${list.items.map((i) => `<li>${inline(i)}</li>`).join("")}</${list.type}>`);
    list = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const fence = line.match(/^\s*```\s*([\w+-]{0,20})\s*$/);
    if (fence) {
      flushPara(); flushList();
      const code = [];
      i++;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) code.push(lines[i++]);
      const lang = fence[1] ? ` data-lang="${escapeHtml(fence[1])}"` : "";
      // A block whose fence never closed ran to the end of the answer: it may have been cut off (the canvas says so).
      const cut = i >= lines.length ? ' data-cut="1"' : "";
      out.push(`<pre${lang}><code${cut}>${escapeHtml(code.join("\n"))}</code></pre>`);
      continue;
    }
    if (/^\s*$/.test(line)) { flushPara(); flushList(); continue; }
    const h = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (h) {
      flushPara(); flushList();
      const level = h[1].length <= 3 ? 3 : 4;
      out.push(`<h${level}>${inline(h[2])}</h${level}>`);
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flushPara(); flushList(); out.push("<hr>"); continue; }
    const q = line.match(/^\s*>\s?(.*)$/);
    if (q) {
      flushPara(); flushList();
      const quote = [q[1]];
      while (i + 1 < lines.length && /^\s*>/.test(lines[i + 1])) quote.push(lines[++i].replace(/^\s*>\s?/, ""));
      out.push(`<blockquote>${quote.map(inline).join("<br>")}</blockquote>`);
      continue;
    }
    // A table: a row of | cells |, then | --- | --- |, then rows. At most 8 columns and 200 rows are drawn.
    if (line.includes("|") && i + 1 < lines.length && TABLE_RULE.test(lines[i + 1])) {
      const head = tableCells(line);
      if (head.length >= 2 && head.length === tableCells(lines[i + 1]).length) {
        flushPara(); flushList();
        const rows = [];
        i++;
        while (i + 1 < lines.length && lines[i + 1].includes("|") && !/^\s*$/.test(lines[i + 1])) rows.push(tableCells(lines[++i]));
        const n = Math.min(head.length, 8);
        const tr = (cells, tag) => `<tr>${Array.from({ length: n }, (_, k) => `<${tag}>${inline(cells[k] ?? "")}</${tag}>`).join("")}</tr>`;
        out.push(`<div class="tbl" tabindex="0" role="region" aria-label="Table"><table><thead>${tr(head, "th")}</thead><tbody>${rows.slice(0, 200).map((r) => tr(r, "td")).join("")}</tbody></table></div>`);
        continue;
      }
    }
    const ul = line.match(/^\s*[-*+•]\s+(.*)$/);
    const ol = line.match(/^\s*\d{1,3}[.)]\s+(.*)$/);
    if (ul || ol) {
      flushPara();
      const type = ul ? "ul" : "ol";
      if (!list || list.type !== type) { flushList(); list = { type, items: [] }; }
      list.items.push((ul || ol)[1]);
      continue;
    }
    if (list && /^\s{2,}\S/.test(line)) { list.items[list.items.length - 1] += " " + line.trim(); continue; }
    flushList();
    para.push(line.trim());
  }
  flushPara(); flushList();
  return out.join("");
}
