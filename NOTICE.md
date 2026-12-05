# Notices

Domi is the source of https://domi.dominares.org, published so that anyone can check what it does with
what people type, and run their own copy.

Copyright (C) 2026 Dominares.

This program is free software: you can redistribute it and/or modify it under the terms of the GNU Affero
General Public License as published by the Free Software Foundation, either version 3 of the License, or (at
your option) any later version.

This program is distributed in the hope that it will be useful, but WITHOUT ANY WARRANTY; without even the
implied warranty of MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the GNU Affero General Public
License for more details. The full text is in [LICENSE](LICENSE).

## If you run a changed copy for other people

Section 13 of the AGPL: the people who use your copy over the network must be offered its source code, as
you run it. The simplest way is a "Source" link on your pages to your own public copy of this repository, at
the commit you deployed.

## Names and pictures that are not licensed

"Domi", "Domi Study" and "Dominares", and the Domi logo and app icons (`public/icons/`, `public/favicon.ico`,
`public/favicon.svg`, `public/og.png`), name and mark the original service. As section 7(e) of the AGPL
allows, no rights under trademark law are given for them. A copy you run for other people needs its own name
and its own icons, and must not say that it is Domi or that Dominares made or runs it. "Based on the Domi
source code" is fine.

## Parts that keep their own licence

| What | Where | Licence | Its text |
|---|---|---|---|
| Inter and Inter Tight fonts | `public/fonts/*.woff2` | SIL Open Font License 1.1 | `public/fonts/OFL-Inter.txt`, `public/fonts/OFL-InterTight.txt` (keep them next to the fonts) |
| Look-alike character data from Unicode's `confusables.txt` (version 18.0.0) | `src/lookalikes.js` (written by `scripts/lookalikes.mjs`) | Unicode License v3 | [`LICENSES/Unicode-3.0.txt`](LICENSES/Unicode-3.0.txt) |
| A list of 637 ordinary words that the misspelling repair must leave alone | `src/fuzzy-exclusions.js` (written by `scripts/fuzzy-exclusions.mjs` from a word-frequency list and spelling dictionaries) | part of this project | - |
| Captured feeds and pages, used only as test input | `test/fixtures/` | they belong to their publishers (below); the AGPL does not cover them | - |

### The test fixtures

- **News feeds** (`bbc-top.xml`, `bbc-world.xml`, `espn.xml`, `kpbs.xml`, `npr-top.xml`, `techcrunch.xml`,
  `verge.xml`): copies of public RSS feeds, kept so the feed reader can be tested without the internet. Their
  text belongs to the BBC, ESPN, KPBS, NPR, TechCrunch and The Verge.
- **Wikipedia** (`wiki-*.json`, `wiki-current-raw.txt`): text from Wikipedia by its contributors, under
  CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/).
- **Hacker News** (`hn-front.json`, `hn-search.json`): public replies of the Hacker News and Algolia APIs,
  with the posters' public user names.
- **US National Weather Service** (`nws-*.json`): works of the US government.
- **Caltrans and the California Highway Patrol** (`caltrans-*.html`, `chp-sa.xml`, `quickmap-cc*.kml`):
  public road data. In `chp-sa.xml` every dispatch note and the one person's name were replaced with marker
  text before the file was saved.
- **Coinbase** (`coinbase-btc.json`): one public price reply.
- `old-pages/`: earlier builds of Domi's own pages. `cat.jpg` (a cartoon made with an image model) and
  `report.pdf`: test inputs made for this project.
