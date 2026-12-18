import MarkdownIt from 'markdown-it'
import { highlightToHtml } from './highlighter'
import { slugify } from './section-nav'

/** The renderer for docs pages: code fences use the same shiki instance as <Code>. */
export const createMarkdown = (): MarkdownIt => {
  const md = new MarkdownIt({
    html: false,
    linkify: true,
    breaks: false,
    highlight: (code, lang) => highlightToHtml(code, lang),
  })
  // give every heading a stable id so the side table of contents can scroll to it
  md.renderer.rules.heading_open = (tokens, idx, options, _env, self) => {
    tokens[idx].attrSet('id', slugify(tokens[idx + 1]?.content ?? ''))
    return self.renderToken(tokens, idx, options)
  }
  return md
}

/** The second-level headings, as side table of contents entries. */
export const docSections = (markdown: string): { id: string; label: string }[] =>
  markdown
    .split('\n')
    .filter((line) => line.startsWith('## '))
    .map((line) => line.slice(3).trim())
    .map((label) => ({ id: slugify(label), label }))
