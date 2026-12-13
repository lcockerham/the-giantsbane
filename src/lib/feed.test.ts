import { XMLParser } from 'fast-xml-parser';
import { getRssString } from '@astrojs/rss';
import { markdownToHtml } from 'satteri';
import { describe, expect, it } from 'vitest';
import {
  absolutizeHtml,
  absolutizeMarkdown,
  sourceMarkdownElement,
  stripLeadingTitle,
} from './feed';

const BASE = new URL('https://thegiantsbane.com/posts/a-post/');

const resolveImage = async (path: string) =>
  path.startsWith('../../assets/') ? '/_astro/map.abc123.webp' : undefined;

describe('absolutizeHtml', () => {
  it('resolves src and href, and leaves absolute URLs and text alone', () => {
    expect(
      absolutizeHtml(
        '<a href="/posts/b">b</a> <a href="#top">top</a> <a href="https://x.com/">x</a> <a href="mailto:a@b.c">m</a> href="/text"',
        BASE,
      ),
    ).toBe(
      '<a href="https://thegiantsbane.com/posts/b">b</a> <a href="https://thegiantsbane.com/posts/a-post/#top">top</a> <a href="https://x.com/">x</a> <a href="mailto:a@b.c">m</a> href="/text"',
    );
  });

  it('finds the src after alt text that contains ">"', () => {
    expect(absolutizeHtml('<img alt="a > b" src="/i.webp">', BASE)).toBe(
      '<img alt="a > b" src="https://thegiantsbane.com/i.webp">',
    );
  });
});

describe('absolutizeMarkdown', () => {
  it('points images at their built files and links at the site', async () => {
    expect(
      await absolutizeMarkdown(
        '😀 ![Map](../../assets/posts/a/map.png "The map") and [b](/posts/b).',
        BASE,
        resolveImage,
      ),
    ).toBe(
      '😀 ![Map](https://thegiantsbane.com/_astro/map.abc123.webp "The map") and [b](https://thegiantsbane.com/posts/b).',
    );
  });

  it('handles an image inside a link, reference links and raw HTML', async () => {
    expect(
      await absolutizeMarkdown(
        '[![Map](../../assets/map.png)](/posts/b)\n\n[c][ref] <a href="/d">d</a>\n\n[ref]: /posts/c\n',
        BASE,
        resolveImage,
      ),
    ).toBe(
      '[![Map](https://thegiantsbane.com/_astro/map.abc123.webp)](https://thegiantsbane.com/posts/b)\n\n[c][ref] <a href="https://thegiantsbane.com/d">d</a>\n\n[ref]: https://thegiantsbane.com/posts/c\n',
    );
  });

  it.each([
    // The parser decodes these, so node.url isn't what the source says.
    ['[a](/s?a=1&amp;b=2)', '[a](https://thegiantsbane.com/s?a=1\\&b=2)'],
    ['[a](/s?a=1&b=2)', '[a](https://thegiantsbane.com/s?a=1&b=2)'],
    ['[a](/s?q=&amp;copy;)', '[a](https://thegiantsbane.com/s?q=\\&copy;)'],
    ['[a](/b\\)c "t")', '[a](https://thegiantsbane.com/b\\)c "t")'],
    ['[a](/b&rpar;c)', '[a](https://thegiantsbane.com/b\\)c)'],
    ['[a](/b\\_c)', '[a](https://thegiantsbane.com/b_c)'],
    ['[a](/b_(c))', '[a](https://thegiantsbane.com/b_(c))'],
    [
      "[a](</b c> 'see ](/d)')",
      "[a](<https://thegiantsbane.com/b%20c> 'see ](/d)')",
    ],
    ['![a [b](/d)](/d)', '![a [b](/d)](https://thegiantsbane.com/d)'],
    ['> [a](\n> /b&amp;c)', '> [a](\n> https://thegiantsbane.com/b\\&c)'],
    [
      '[a][r]\n\n[r]: /b&amp;c "t"',
      '[a][r]\n\n[r]: https://thegiantsbane.com/b\\&c "t"',
    ],
    [
      '| a |\n|---|\n| [b](/c\\|d&amp;e) |',
      '| a |\n|---|\n| [b](https://thegiantsbane.com/c\\|d\\&e) |',
    ],
  ])('resolves the URL in %j as the parser reads it', async (source, want) => {
    expect(await absolutizeMarkdown(source, BASE, resolveImage)).toBe(want);
  });

  it('leaves URLs in code, and absolute URLs, as written', async () => {
    const markdown =
      '`[a](/a)` [x](https://x.com) <https://y.com>\n\n```md\n![b](../../assets/b.png)\n```\n';
    expect(await absolutizeMarkdown(markdown, BASE, resolveImage)).toBe(
      markdown,
    );
  });
});

describe('stripLeadingTitle', () => {
  it('drops a first line that repeats the title, as text or a heading', () => {
    expect(stripLeadingTitle('\n My Post\n\nBody', 'My Post')).toBe('Body');
    expect(stripLeadingTitle('# My post\n\nBody', 'My Post')).toBe('Body');
  });

  it('keeps any other first line', () => {
    expect(stripLeadingTitle('My Post is here\n\nBody', 'My Post')).toBe(
      'My Post is here\n\nBody',
    );
  });
});

describe('the feed XML', () => {
  it('carries a table, a code block, & and < through intact', async () => {
    const markdown =
      '| D&D | CR |\n|---|---|\n| Murnk & Nathk | < 5 |\n\n```html\n<b>1 &lt; 2 && "x"</b> ]]>\n```\n\nAT&amp;T, 5 < 6.';
    const { html } = markdownToHtml(markdown);

    const xml = await getRssString({
      title: 'Feed',
      description: 'Feed',
      site: BASE.origin,
      xmlns: { source: 'https://source.scripting.com/' },
      items: [
        {
          title: 'Post',
          content: html,
          customData: sourceMarkdownElement(markdown),
        },
      ],
    });
    const { item } = new XMLParser({ trimValues: false }).parse(xml).rss
      .channel;

    expect(item['content:encoded']).toBe(html);
    expect(item['source:markdown']).toBe(markdown);
  });
});
