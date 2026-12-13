#!/usr/bin/env node
// Checks the built RSS feed: `npm run build`, then `npm run check:feed`.
// Exits non-zero if the feed isn't well-formed XML, has full text on the wrong
// items, has a relative URL or a link to a page or image that isn't in dist/,
// or carries text that differs from the post's page or its Markdown source.

import { existsSync, readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import { fileURLToPath } from 'url';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { markdownToMdast } from 'satteri';
import {
  absolutizeHtml,
  CLOSING_HTML,
  CLOSING_MARKDOWN,
  FULL_TEXT_ITEMS,
  rewriteMarkdownUrls,
} from '../src/lib/feed.ts';

const DIST_DIR = fileURLToPath(new URL('../dist/', import.meta.url));
const POSTS_DIR = fileURLToPath(
  new URL('../src/content/posts/', import.meta.url),
);
const SITE_HOST = 'thegiantsbane.com';
const SOURCE_NS = 'https://source.scripting.com/';

const FRONTMATTER_RE = /^---\n[\s\S]*?\n---\n/;
const HTML_URL_RE = /<[^>]*?\s(?:src|href|srcset|poster)=["']([^"']*)["']/gi;
const ILLEGAL_XML_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f￾￿]/;

let errors = 0;

function check(ok, where, msg) {
  if (ok) return;
  console.error(`ERROR  ${where}: ${msg}`);
  errors++;
}

function markdownUrls(node) {
  const own =
    node.type === 'html'
      ? htmlUrls(node.value)
      : ['link', 'image', 'definition'].includes(node.type)
        ? [node.url]
        : [];
  return [...own, ...(node.children ?? []).flatMap(markdownUrls)];
}

function htmlUrls(html) {
  return [...html.matchAll(HTML_URL_RE)].map((match) =>
    match[1].replaceAll('&amp;', '&'),
  );
}

// The feed may change only where relative links point, so blank those, and the
// site URLs they become, before comparing the feed's Markdown to its source.
function withoutSiteUrls(markdown) {
  const isSiteUrl = (url) =>
    !URL.canParse(url) || new URL(url).host === SITE_HOST;
  return rewriteMarkdownUrls(
    markdown,
    async (url) => (isSiteUrl(url) ? '' : undefined),
    (html) =>
      html.replace(
        /(\s(?:src|href)=)(["'])(.*?)\2/gi,
        (attr, name, quote, url) =>
          isSiteUrl(url) ? `${name}${quote}${quote}` : attr,
      ),
  );
}

function checkUrls(urls, where) {
  for (const url of urls) {
    if (!URL.canParse(url)) {
      check(false, where, `relative URL "${url}"`);
      continue;
    }
    const { protocol, host, pathname } = new URL(url);
    if (host !== SITE_HOST) continue;
    const file = join(DIST_DIR, decodeURIComponent(pathname));
    const built = /\.\w+$/.test(file) ? file : join(file, 'index.html');
    check(protocol === 'https:', where, `"${url}" isn't https`);
    check(existsSync(built), where, `"${url}" isn't in dist/`);
  }
}

const xml = readFileSync(join(DIST_DIR, 'rss.xml'), 'utf8');
const valid = XMLValidator.validate(xml);
check(valid === true, 'rss.xml', `not valid XML: ${valid.err?.msg}`);
check(!ILLEGAL_XML_RE.test(xml), 'rss.xml', 'has a character XML forbids');

const { rss } = new XMLParser({
  ignoreAttributes: false,
  parseTagValue: false,
  trimValues: false,
  isArray: (name) => name === 'item',
  // The default limits guard against hostile files; a long feed passes them.
  processEntities: {
    enabled: true,
    maxTotalExpansions: Infinity,
    maxExpandedLength: Infinity,
  },
}).parse(xml);
const items = rss.channel.item;

check(rss['@_xmlns:source'] === SOURCE_NS, 'rss.xml', 'no xmlns:source');

const pages = readdirSync(join(DIST_DIR, 'posts'));
check(
  items.length === pages.length,
  'rss.xml',
  `${items.length} items for ${pages.length} posts`,
);

const sources = new Map(
  readdirSync(POSTS_DIR).map((file) => [
    file.replace(/^\d{4}-\d{2}-\d{2}-/, '').replace(/\.md$/, ''),
    join(POSTS_DIR, file),
  ]),
);

for (const [index, item] of items.entries()) {
  const slug = new URL(item.link).pathname.split('/')[2];
  const html = item['content:encoded'];
  const markdown = item['source:markdown'];

  if (index >= FULL_TEXT_ITEMS) {
    check(!html && !markdown, slug, 'has full text but is past the limit');
    continue;
  }
  if (!html || !markdown) {
    check(false, slug, 'is missing its full text');
    continue;
  }

  checkUrls(htmlUrls(html), `${slug} (HTML)`);
  checkUrls(markdownUrls(markdownToMdast(markdown)), `${slug} (Markdown)`);

  check(html.endsWith(CLOSING_HTML), slug, 'HTML has no closing line');
  check(
    markdown.endsWith(CLOSING_MARKDOWN),
    slug,
    'Markdown has no closing line',
  );

  const page = readFileSync(
    join(DIST_DIR, 'posts', slug, 'index.html'),
    'utf8',
  );
  check(
    absolutizeHtml(page, new URL(item.link)).includes(
      html.slice(0, -CLOSING_HTML.length).trim(),
    ),
    slug,
    "HTML differs from the post's page",
  );
  check(!page.includes(CLOSING_HTML), slug, 'closing line is on the site');

  const source = await withoutSiteUrls(
    readFileSync(sources.get(slug), 'utf8')
      .replaceAll('\r\n', '\n')
      .replace(FRONTMATTER_RE, '')
      .trim(),
  );
  const body = await withoutSiteUrls(
    markdown.slice(0, -CLOSING_MARKDOWN.length).trim(),
  );
  const dropped = source.slice(0, source.length - body.length);
  check(
    source.endsWith(body) &&
      ['', item.title.toLowerCase()].includes(
        dropped
          .replace(/^#+\s+/, '')
          .trim()
          .toLowerCase(),
      ),
    slug,
    "Markdown differs from the post's source",
  );
}

if (errors > 0) {
  console.error(`\n${errors} error(s) in dist/rss.xml.`);
  process.exit(1);
}

const full = Math.min(FULL_TEXT_ITEMS, items.length);
console.log(
  `Feed check passed: ${items.length} items, ${full} with full text, ${Buffer.byteLength(xml)} bytes.`,
);
