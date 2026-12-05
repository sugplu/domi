import { describe, it, expect } from "vitest";
import { renderMarkdown, inline, safeHref } from "../../public/js/markdown.js";

describe("safe markdown renderer", () => {
  it("renders the basics", () => {
    expect(renderMarkdown("**Hi** _there_ `x`")).toBe("<p><strong>Hi</strong> <em>there</em> <code>x</code></p>");
    expect(renderMarkdown("### Title\n- a\n- b\n\n1. one\n2. two")).toBe("<h3>Title</h3><ul><li>a</li><li>b</li></ul><ol><li>one</li><li>two</li></ol>");
    expect(renderMarkdown("```js\nif (a < b) {}\n```")).toBe('<pre data-lang="js"><code>if (a &lt; b) {}</code></pre>');
    expect(renderMarkdown("> quote")).toBe("<blockquote>quote</blockquote>");
    // Since round 3 the host follows a link whose text isn't its address.
    expect(renderMarkdown("[NWS](https://weather.gov/)")).toBe('<p><a href="https://weather.gov/" target="_blank" rel="noopener noreferrer nofollow">NWS</a> (weather.gov)</p>');
    expect(renderMarkdown("[weather.gov](https://weather.gov/)")).toBe('<p><a href="https://weather.gov/" target="_blank" rel="noopener noreferrer nofollow">weather.gov</a></p>');
  });
  it("leaves snake_case and lone asterisks alone", () => {
    expect(renderMarkdown("my_var_name and 2 * 3 * 4")).toBe("<p>my_var_name and 2 * 3 * 4</p>");
  });
  const EVIL = [
    "<script>alert(1)</script>",
    "<img src=x onerror=alert(1)>",
    '<a href="javascript:alert(1)">x</a>',
    "[click](javascript:alert(1))",
    "[click](JaVaScRiPt:alert(1))",
    "[click](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)",
    "[x](vbscript:msgbox(1))",
    '[x](https://ok.example/" onmouseover="alert(1))',
    "<svg onload=alert(1)>",
    "**<iframe src=//evil>**",
    "```\n</code></pre><script>alert(1)</script>\n```",
    "`<script>`",
    "data:text/html,<script>alert(1)</script>",
    "[a](java\tscript:alert(1))",
    "<div style=\"background:url(javascript:alert(1))\">x</div>",
  ];
  for (const src of EVIL) {
    it(`neutralizes ${JSON.stringify(src).slice(0, 50)}`, () => {
      const html = renderMarkdown(src);
      expect(html).not.toMatch(/<script|<img|<iframe|<svg|<div/i);
      // Inside real tags, only our own attributes appear, and links are http(s) only.
      for (const t of html.match(/<[a-z][^>]*>/gi) || []) {
        const attrs = [...t.matchAll(/\s([a-z-]+)=/gi)].map((m) => m[1].toLowerCase());
        for (const a of attrs) expect(["href", "target", "rel", "data-lang"]).toContain(a);
        const href = t.match(/href="([^"]*)"/);
        if (href) expect(href[1]).toMatch(/^(https?:|mailto:)/);
      }
      // every tag in the output is from the allowed set
      for (const tag of html.match(/<\/?([a-z0-9]+)/gi) || []) {
        expect(["p", "strong", "em", "code", "pre", "a", "ul", "ol", "li", "h3", "h4", "blockquote", "br", "hr", "del"]).toContain(tag.replace(/[</]/g, "").toLowerCase());
      }
    });
  }
  it("only allows http(s) and mailto links", () => {
    expect(safeHref("https://a.b/")).toBe("https://a.b/");
    expect(safeHref("mailto:support@dominares.org")).toBe("mailto:support@dominares.org");
    expect(safeHref("javascript:alert(1)")).toBeNull();
    expect(safeHref("data:text/html,x")).toBeNull();
    expect(safeHref("/relative")).toBeNull();
  });
  it("autolinks bare URLs without trailing punctuation", () => {
    expect(inline("see https://i5.dominares.org/.")).toBe('see <a href="https://i5.dominares.org/" target="_blank" rel="noopener noreferrer nofollow">https://i5.dominares.org/</a>.');
  });
});
