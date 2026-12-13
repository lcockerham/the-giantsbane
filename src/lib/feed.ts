import { markdownToMdast, type MdastNode } from 'satteri';

// How many of the newest posts carry their full text in the feed. Older items
// keep only the summary, so the file stays a reasonable size.
export const FULL_TEXT_ITEMS = 20;

// Closes every full-text item, in the feed only.
const EMAIL_URL = 'https://buttondown.com/lcockerham';
const TITLES_URL = 'https://thegiantsbane.com/';
export const CLOSING_HTML = `<p><a href="${EMAIL_URL}">Get new posts by email</a>, or see <a href="${TITLES_URL}">my DM's Guild titles</a>.</p>`;
export const CLOSING_MARKDOWN = `[Get new posts by email](${EMAIL_URL}), or see [my DM's Guild titles](${TITLES_URL}).`;

// An opening tag, allowing for `>` inside a quoted attribute such as alt text.
const TAG_RE = /<[a-z](?:"[^"]*"|'[^']*'|[^'">])*>/gi;
const URL_ATTR_RE = /(\s(?:src|href)=)(["'])(.*?)\2/gi;

function absoluteUrl(url: string, base: URL): string {
  return URL.canParse(url) ? url : new URL(url, base).href;
}

/** Resolves every `src` and `href` in `html` against the post's own URL. */
export function absolutizeHtml(html: string, base: URL): string {
  return html.replace(TAG_RE, (tag) =>
    tag.replace(
      URL_ATTR_RE,
      (_, attr, quote, url) =>
        `${attr}${quote}${absoluteUrl(url, base)}${quote}`,
    ),
  );
}

// Where a link's URL sits in its Markdown source: `<...>` or bare, then for an
// inline link an optional title and the closing `)`. A line break inside a
// blockquote is followed by `>`.
const SPACE = String.raw`(?:[ \t\r]|\n[ \t>]*)`;
const DESTINATION = String.raw`(?<url><(?:\\.|[^\\<>\n])*>|(?:\\.|[^\\\s])*?)`;
const TITLE = String.raw`(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^()\\])*\))`;
const INLINE_RE = new RegExp(
  String.raw`\]\(${SPACE}*${DESTINATION}(?:${SPACE}+${TITLE})?${SPACE}*\)$`,
  'dsy',
);
const DEFINITION_RE = new RegExp(
  String.raw`\]:${SPACE}*${DESTINATION}(?=\s|$)`,
  'dsy',
);

/** The URL the parser reads from `destination`, with its escapes decoded. */
function decodeDestination(destination: string): string | undefined {
  const [paragraph] = markdownToMdast(`[x](${destination})`).children;
  if (paragraph?.type !== 'paragraph' || paragraph.children.length !== 1) {
    return undefined;
  }
  const [link] = paragraph.children;
  return link.type === 'link' ? link.url : undefined;
}

/**
 * Finds the URL of a link, image or definition in its source. The parser gives
 * only the decoded URL, so each place one could be is decoded and compared.
 */
function findDestination(
  source: string,
  from: number,
  node: { type: string; url: string },
): { start: number; end: number } | undefined {
  const re = node.type === 'definition' ? DEFINITION_RE : INLINE_RE;
  for (
    let at = source.indexOf(']', from);
    at !== -1;
    at = source.indexOf(']', at + 1)
  ) {
    re.lastIndex = at;
    const match = re.exec(source);
    const destination = match?.groups?.url;
    if (destination === undefined) continue;
    if (decodeDestination(destination) !== node.url) continue;
    const [start, end] = match!.indices!.groups!.url;
    // Keep any angle brackets.
    return destination.startsWith('<')
      ? { start: start + 1, end: end - 1 }
      : { start, end };
  }
  return undefined;
}

/**
 * Replaces link, image and definition URLs in `markdown`, leaving the rest of
 * the source as written. `rewriteUrl` gets the decoded URL and returns the new
 * one, or undefined to keep it. `rewriteHtml` gets each piece of raw HTML.
 *
 * It works from the parsed tree, so a URL shown in a code block isn't touched.
 */
export async function rewriteMarkdownUrls(
  markdown: string,
  rewriteUrl: (
    url: string,
    type: 'link' | 'image' | 'definition',
  ) => Promise<string | undefined>,
  rewriteHtml: (html: string) => string,
): Promise<string> {
  const edits: { start: number; end: number; text: string }[] = [];

  async function visit(node: MdastNode): Promise<void> {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;

    if (start !== undefined && end !== undefined) {
      const source = markdown.slice(start, end);
      if (node.type === 'html') {
        edits.push({ start, end, text: rewriteHtml(source) });
      } else if (
        node.type === 'link' ||
        node.type === 'image' ||
        node.type === 'definition'
      ) {
        const url = await rewriteUrl(node.url, node.type);
        // The URL follows the link's text, which can hold an image of its own.
        const textEnd =
          node.type === 'link'
            ? (node.children.at(-1)?.position?.end.offset ?? start)
            : start;
        const found =
          url === undefined
            ? undefined
            : findDestination(source, textEnd - start, node);
        if (url !== undefined && found) {
          const written = source.slice(found.start, found.end);
          edits.push({
            start: start + found.start,
            end: start + found.end,
            // A URL that needed escapes before still needs them.
            text: written === node.url ? url : url.replace(/[\\()&|]/g, '\\$&'),
          });
        }
      }
    }

    if ('children' in node) {
      for (const child of node.children) await visit(child);
    }
  }

  await visit(markdownToMdast(markdown));

  // Last edit first, so earlier offsets stay valid.
  return edits
    .sort((a, b) => b.start - a.start)
    .reduce(
      (text, edit) =>
        text.slice(0, edit.start) + edit.text + text.slice(edit.end),
      markdown,
    );
}

/**
 * Resolves every link and image URL in `markdown` against the post's own URL.
 * `resolveImage` maps an image path to the URL Astro built for it, or returns
 * undefined if it isn't an asset.
 */
export async function absolutizeMarkdown(
  markdown: string,
  base: URL,
  resolveImage: (path: string) => Promise<string | undefined>,
): Promise<string> {
  return rewriteMarkdownUrls(
    markdown,
    async (url, type) => {
      if (URL.canParse(url)) return undefined;
      const asset = type === 'link' ? undefined : await resolveImage(url);
      return absoluteUrl(asset ?? url, base);
    },
    (html) => absolutizeHtml(html, base),
  );
}

/** Drops a first line that only repeats the post's title. */
export function stripLeadingTitle(markdown: string, title: string): string {
  const body = markdown.trim();
  const [firstLine] = body.split('\n', 1);
  const text = firstLine.replace(/^#+\s+/, '').trim();
  return text.toLowerCase() === title.trim().toLowerCase()
    ? body.slice(firstLine.length).trim()
    : body;
}

/** The `<source:markdown>` element, for @astrojs/rss's `customData`. */
export function sourceMarkdownElement(markdown: string): string {
  const cdata = markdown.replaceAll(']]>', ']]]]><![CDATA[>');
  return `<source:markdown><![CDATA[${cdata}]]></source:markdown>`;
}
