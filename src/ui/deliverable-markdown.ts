import MarkdownIt from 'markdown-it'

const markdown = new MarkdownIt({ html: false, linkify: false }).disable(['image', 'link', 'autolink', 'reference'])

export function renderDeliverableMarkdown(text: string) {
  return markdown.render(text)
}
