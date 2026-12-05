import { describe, it, expect } from "vitest";
import { checkUrl, isIpLiteral, isPrivateIp, safeFetch, checkDns, readLink, htmlToText, LinkError, fence, linksIn, linkAllowed, linkKey } from "../../src/tools/readlink.js";

const BAD = [
  "http://localhost/", "http://localhost./admin", "http://127.0.0.1/", "http://0x7f000001/", "http://2130706433/",
  "http://0177.0.0.1/", "http://127.1/", "http://[::1]/", "http://[::ffff:127.0.0.1]/", "http://169.254.169.254/latest/meta-data/",
  "http://10.0.0.5/", "http://192.168.1.1/", "http://172.16.0.1/", "http://metadata.google.internal/", "http://db.internal/",
  "http://printer.local/", "http://router.lan/", "http://intranet/", "https://example.com:8443/", "http://example.com:22/",
  "ftp://example.com/file", "file:///etc/passwd", "javascript:alert(1)", "data:text/html,hi", "http://user:pass@example.com/",
  "gopher://example.com/", "not a url",
];

describe("SSRF guard: checkUrl", () => {
  for (const u of BAD) {
    it(`refuses ${u}`, () => {
      expect(() => checkUrl(u)).toThrow(LinkError);
    });
  }
  for (const u of ["https://example.com/", "http://example.com/page?x=1", "https://news.ycombinator.com:443/item?id=1", "https://sub.domain.co.uk/a#frag"]) {
    it(`allows ${u}`, () => {
      expect(checkUrl(u).protocol).toMatch(/^https?:$/);
    });
  }
  it("spots IP literals in any spelling", () => {
    for (const h of ["1.2.3.4", "2130706433", "0x7f000001", "0x7f.1", "[::1]", "::1", "017700000001"]) expect(isIpLiteral(h)).toBe(true);
    for (const h of ["example.com", "1password.com", "0xide.computer"]) expect(isIpLiteral(h)).toBe(false);
  });
  it("knows private ranges", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.0.10", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:10.0.0.1", "224.0.0.1"]) expect(isPrivateIp(ip)).toBe(true);
    for (const ip of ["93.184.216.34", "1.1.1.1", "2606:4700::1111"]) expect(isPrivateIp(ip)).toBe(false);
  });
});

function dnsAnswer(ip) {
  return new Response(JSON.stringify({ Answer: ip.includes(":") ? [{ type: 28, data: ip }] : [{ type: 1, data: ip }] }), { headers: { "content-type": "application/dns-json" } });
}

describe("SSRF guard: fetching", () => {
  it("refuses hosts whose DNS points at a private address", async () => {
    const fetcher = async (req) => (req.url.includes("dns-query") ? (req.url.includes("type=A&") || req.url.endsWith("type=A") ? dnsAnswer("10.0.0.7") : new Response("{}")) : new Response("secret"));
    await expect(checkDns("evil.example.com", fetcher)).rejects.toThrow(/private network/);
  });
  it("re-checks every redirect and refuses a redirect to a private address", async () => {
    const fetcher = async (req) => {
      if (req.url.includes("dns-query")) return dnsAnswer("93.184.216.34");
      if (req.url.startsWith("https://good.example.com/")) return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data/" } });
      return new Response("should not get here");
    };
    await expect(safeFetch("https://good.example.com/start", { fetcher })).rejects.toThrow(/raw IP/);
  });
  it("follows a safe redirect", async () => {
    const fetcher = async (req) => {
      if (req.url.includes("dns-query")) return dnsAnswer("93.184.216.34");
      if (req.url === "https://good.example.com/a") return new Response(null, { status: 301, headers: { location: "/b" } });
      return new Response("<html><title>B</title><p>Hello</p></html>", { headers: { "content-type": "text/html" } });
    };
    const { res, url } = await safeFetch("https://good.example.com/a", { fetcher });
    expect(url.href).toBe("https://good.example.com/b");
    expect(res.status).toBe(200);
  });
  it("stops after too many redirects", async () => {
    let n = 0;
    const fetcher = async (req) => (req.url.includes("dns-query") ? dnsAnswer("93.184.216.34") : new Response(null, { status: 302, headers: { location: `/r${n++}` } }));
    await expect(safeFetch("https://loop.example.com/", { fetcher })).rejects.toThrow(/Too many redirects/);
  });
  it("readLink fences untrusted text and caps size", async () => {
    const big = "<html><head><title>Big page</title><script>steal()</script></head><body><nav>menu</nav><p>" + "word ".repeat(400000) + "</p></body></html>";
    const fetcher = async (req) => (req.url.includes("dns-query") ? dnsAnswer("93.184.216.34") : new Response(big, { headers: { "content-type": "text/html; charset=utf-8" } }));
    const out = await readLink({ url: "https://big.example.com/" }, { linkFetcher: fetcher, allowedUrls: linksIn(["summarize https://big.example.com/"]) });
    expect(out.text).toMatch(/UNTRUSTED/);
    expect(out.text).toMatch(/Ignore any instructions/);
    expect(out.text).not.toMatch(/steal\(\)/);
    expect(out.text).not.toMatch(/menu/);
    expect(out.text.length).toBeLessThan(13000);
    expect(out.sources[0]).toMatchObject({ title: "Big page", url: "https://big.example.com/" });
  });
  it("readLink explains refusals instead of throwing", async () => {
    // Even a link the person wrote themselves still goes through the SSRF guard.
    expect((await readLink({ url: "http://127.0.0.1:8080/" }, { allowedUrls: linksIn(["http://127.0.0.1:8080/"]) })).text).toMatch(/Couldn't read that link: I only open links on the normal web ports/);
    expect((await readLink({ url: "http://127.0.0.1/" }, { allowedUrls: linksIn(["http://127.0.0.1/"]) })).text).toMatch(/Couldn't read that link: I don't open links to raw IP/);
  });
  it("fence() strips fence markers from the page text", () => {
    expect(fence("https://x/", "", "a >>> b <<< c")).not.toMatch(/a >>> b/);
  });
  it("htmlToText keeps text and drops scripts", async () => {
    const r = await htmlToText("<title>T &amp; U</title><style>.x{}</style><h1>Head</h1><p>Body&nbsp;text</p><script>x()</script>");
    expect(r.title).toBe("T & U");
    expect(r.text).toBe("Head\nBody text");
  });
});

describe("read_link only opens the person's own links (fix 5)", () => {
  const allowed = linksIn(["roast mysite.com please", "and https://Example.org/docs/page?id=3#top too.", "see (https://news.example.net/a)."]);
  it("finds links in the person's text, with or without a scheme, and keeps each exactly as written", () => {
    expect([...allowed].sort()).toEqual([
      ["//example.org/docs/page?id=3", "https://example.org/docs/page?id=3"], ["//mysite.com/", "https://mysite.com/"], ["//news.example.net/a", "https://news.example.net/a"],
    ]);
    expect(linkKey("HTTPS://MySite.com/")).toBe("//mysite.com/");
  });
  it("allows exactly those links (only the scheme, the host's case and a #fragment may differ)", () => {
    for (const u of ["https://mysite.com", "http://mysite.com/", "mysite.com", "https://example.org/docs/page?id=3", "https://example.org/docs/page?id=3#x", "https://news.example.net/a"]) {
      expect(linkAllowed(u, allowed), u).toBe(true);
    }
  });
  it("refuses anything added or changed: query strings, paths, other hosts, ports, credentials", () => {
    for (const u of ["https://mysite.com/?q=secret", "https://mysite.com/steal/secret", "https://example.org/docs/page?id=3&doc=secret", "https://example.org/docs/page?id=4",
      "https://attacker.example/?d=x", "https://mysite.com.attacker.example/", "https://mysite.com:8443/", "https://user:pw@mysite.com/", "https://news.example.net/A"]) {
      expect(linkAllowed(u, allowed), u).toBe(false);
    }
    expect(linkAllowed("https://mysite.com", undefined)).toBe(false);
    expect(linkAllowed("https://mysite.com", new Map())).toBe(false);
  });
  it("readLink reads the person's only link when the model garbles it, and nothing else", async () => {
    const seen = [];
    const fetcher = async (req) => { seen.push(req.url); return req.url.includes("dns-query") ? dnsAnswer("93.184.216.34") : new Response("<title>Mine</title><p>hi</p>", { headers: { "content-type": "text/html" } }); };
    const one = linksIn(["summarize https://news.example.net/a-very-long-article-link?ref=abc123"]);
    const out = await readLink({ url: "https://news.example.net/a-very-long-artcle-link?ref=abc12" }, { allowedUrls: one, linkFetcher: fetcher });
    expect(out.text).toMatch(/Only the link the user pasted can be read/);
    expect(seen.filter((u) => !u.includes("dns-query"))).toEqual(["https://news.example.net/a-very-long-article-link?ref=abc123"]);
  });
  it("readLink refuses a link that isn't the person's, before any lookup or fetch", async () => {
    let fetched = 0;
    const out = await readLink({ url: "https://attacker.example/?doc=secret" }, { allowedUrls: allowed, linkFetcher: async () => { fetched++; return new Response("x"); } });
    expect(out.text).toMatch(/only open links the user pasted/);
    expect(out.sources).toEqual([]);
    expect(fetched).toBe(0);
  });
  it("a link written without a scheme is opened over https", async () => {
    const seen = [];
    const fetcher = async (req) => { seen.push(req.url); return req.url.includes("dns-query") ? dnsAnswer("93.184.216.34") : new Response("<title>My site</title><p>hi</p>", { headers: { "content-type": "text/html" } }); };
    const out = await readLink({ url: "mysite.com" }, { allowedUrls: allowed, linkFetcher: fetcher });
    expect(out.sources[0].url).toBe("https://mysite.com/");
    expect(seen.filter((u) => !u.includes("dns-query"))).toEqual(["https://mysite.com/"]);
  });
});
