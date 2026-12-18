import { useMemo } from 'react'
import { readme, openrpc } from '../lib/docs-content.generated'
import { Docs } from '../components/Docs'
import { Footer } from '../components/Footer'
import { OpenRpcReference } from '../components/OpenRpcReference'
import { SideToc } from '../components/SideToc'
import { createMarkdown, docSections } from '../lib/markdown'

const START = '<!-- GENERATED:OPENRPC:START -->'
const END = '<!-- GENERATED:OPENRPC:END -->'

// Strip HTML comments (e.g. the GENERATED:OPENRPC anchor markers) so html:false
// markdown-it doesn't print them as literal text.
const stripComments = (s: string) => s.replace(/<!--[\s\S]*?-->/g, '')

/**
 * Ported from `pages/DocsPortal.svelte`.
 *
 * Renders the SDK README markdown with the same shiki instance as <Code> (so prose code
 * fences are highlighted), splits around the generated OpenRPC block to render the structured
 * <OpenRpcReference> instead of flat markdown tables, and gives every heading a stable slug id.
 */
export function DocsPortal() {
  const { beforeHtml, afterHtml, hasBlock, sections } = useMemo(() => {
    const md = createMarkdown()
    const startIdx = readme.indexOf(START)
    const endIdx = readme.indexOf(END)
    const hasBlock = startIdx >= 0 && endIdx > startIdx
    const beforeHtml = md.render(stripComments(hasBlock ? readme.slice(0, startIdx) : readme))
    const afterHtml = hasBlock ? md.render(stripComments(readme.slice(endIdx + END.length))) : ''

    const sections = [
      ...docSections(hasBlock ? readme.slice(0, startIdx) : readme),
      ...(hasBlock
        ? [
            { id: 'json-rpc-methods', label: 'JSON-RPC methods' },
            { id: 'schemas', label: 'Schemas' },
          ]
        : []),
      ...docSections(hasBlock ? readme.slice(endIdx + END.length) : ''),
    ]
    return { beforeHtml, afterHtml, hasBlock, sections }
  }, [])

  return (
    <>
      <SideToc sections={sections} />

      <div className="mx-auto max-w-3xl px-4 py-12">
        <div className="flex items-center justify-between text-sm">
          <a href="#/" className="text-indigo-600 dark:text-indigo-400 hover:underline">
            ← Back to home
          </a>
          <a
            href="https://github.com/valve-tech/msgboard"
            target="_blank"
            rel="noopener noreferrer"
            className="text-gray-500 dark:text-gray-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:underline">
            Source ↗
          </a>
        </div>
        <a
          href="#/docs/mcp"
          className="mt-6 flex items-center justify-between rounded-xl border border-slate-200 px-5 py-4 text-slate-800 transition hover:border-indigo-400 dark:border-gray-700 dark:text-gray-200 dark:hover:border-indigo-400">
          <span>
            <strong>Use the board from an agent.</strong> Load the MCP server, and ask in plain words.
          </span>
          <span aria-hidden="true">→</span>
        </a>
        <article
          className="docs-prose mt-6 text-slate-800 dark:text-gray-200"
          dangerouslySetInnerHTML={{ __html: beforeHtml }}
        />
        {hasBlock && (
          <>
            <div className="mt-8">
              <OpenRpcReference openrpc={openrpc} />
            </div>
            <article
              className="docs-prose mt-8 text-slate-800 dark:text-gray-200"
              dangerouslySetInnerHTML={{ __html: afterHtml }}
            />
          </>
        )}
      </div>

      <section className="border-t border-gray-200 dark:border-gray-700">
        <Docs />
      </section>

      <Footer />
    </>
  )
}
