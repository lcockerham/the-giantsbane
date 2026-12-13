import rss from '@astrojs/rss';
import { getImage } from 'astro:assets';
import { getCollection, render, type CollectionEntry } from 'astro:content';
import { experimental_AstroContainer as AstroContainer } from 'astro/container';
import type { APIContext, ImageMetadata } from 'astro';
import {
  absolutizeHtml,
  absolutizeMarkdown,
  CLOSING_HTML,
  CLOSING_MARKDOWN,
  FULL_TEXT_ITEMS,
  sourceMarkdownElement,
  stripLeadingTitle,
} from '../lib/feed';
import { postSlug } from '../lib/series';

const postImages = import.meta.glob<{ default: ImageMetadata }>(
  '/src/assets/posts/**/*.{avif,gif,jpeg,jpg,png,webp}',
);

// Returns the same built URL the post's page uses: Astro names the file after
// the image and its transform, and both ask for the default transform.
async function builtImageUrl(post: CollectionEntry<'posts'>, path: string) {
  const { pathname } = new URL(path, `file:///${post.filePath}`);
  const load = postImages[decodeURIComponent(pathname)];
  return load && (await getImage({ src: (await load()).default })).src;
}

async function fullText(
  post: CollectionEntry<'posts'>,
  container: AstroContainer,
  postUrl: URL,
) {
  const { Content } = await render(post);
  const html = absolutizeHtml(
    await container.renderToString(Content),
    postUrl,
  ).trim();
  const markdown = await absolutizeMarkdown(
    stripLeadingTitle(post.body ?? '', post.data.title),
    postUrl,
    (path) => builtImageUrl(post, path),
  );

  return {
    content: `${html}\n${CLOSING_HTML}`,
    customData: sourceMarkdownElement(`${markdown}\n\n${CLOSING_MARKDOWN}`),
  };
}

export async function GET(context: APIContext) {
  const posts = await getCollection('posts', ({ data }) => !data.draft);
  const sorted = posts.sort(
    (a, b) => b.data.date.getTime() - a.data.date.getTime(),
  );
  const container = await AstroContainer.create();

  return rss({
    title: 'The Giantsbane',
    description: "A D&D dungeon master's resource blog by Lucas Cockerham.",
    site: context.site!,
    xmlns: { source: 'https://source.scripting.com/' },
    items: await Promise.all(
      sorted.map(async (post, index) => {
        const link = `/posts/${postSlug(post)}`;
        return {
          title: post.data.title,
          pubDate: post.data.date,
          description: post.data.description,
          link,
          ...(index < FULL_TEXT_ITEMS &&
            (await fullText(
              post,
              container,
              new URL(`${link}/`, context.site),
            ))),
        };
      }),
    ),
  });
}
