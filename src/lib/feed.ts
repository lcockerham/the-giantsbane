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

/**
 * Resolves every link and image URL in `markdown` against the post's own URL,
 * leaving the rest of the source as written. `resolveImage` maps an image path
 * to the URL Astro built for it, or returns undefined if it isn't an asset.
 *
 * It works from the parsed tree, so a URL shown in a code block isn't touched.
 */
export async function absolutizeMarkdown(
  markdown: string,
  base: URL,
  resolveImage: (path: string) => Promise<string | undefined>,
): Promise<string> {
  const edits: { start: number; end: number; text: string }[] = [];

  async function visit(node: MdastNode): Promise<void> {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;

    if (start !== undefined && end !== undefined) {
      if (node.type === 'html') {
        const text = absolutizeHtml(markdown.slice(start, end), base);
        edits.push({ start, end, text });
      } else if (
        (node.type === 'link' ||
          node.type === 'image' ||
          node.type === 'definition') &&
        !URL.canParse(node.url)
      ) {
        // The URL follows the link's text, which can hold an image of its own.
        const textEnd =
          node.type === 'link'
            ? (node.children.at(-1)?.position?.end.offset ?? start)
            : start;
        const opener = node.type === 'definition' ? ']:' : '](';
        const openerAt = markdown.indexOf(opener, textEnd);
        const urlStart = markdown.indexOf(node.url, openerAt + opener.length);
        if (openerAt !== -1 && urlStart !== -1 && urlStart < end) {
          const asset =
            node.type === 'link' ? undefined : await resolveImage(node.url);
          edits.push({
            start: urlStart,
            end: urlStart + node.url.length,
            text: absoluteUrl(asset ?? node.url, base),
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
