import { useMemo } from 'react'
import { AgentDemo } from '../components/AgentDemo'
import { Footer } from '../components/Footer'
import { SideToc } from '../components/SideToc'
import { mcpReadme } from '../lib/docs-content.generated'
import { createMarkdown, docSections } from '../lib/markdown'

/** The MCP server's README, with the example of an agent at work after its introduction. */
export function McpDocs() {
  const { intro, body, sections } = useMemo(() => {
    const md = createMarkdown()
    const split = mcpReadme.indexOf('\n## ')
    return {
      intro: md.render(mcpReadme.slice(0, split)),
      body: md.render(mcpReadme.slice(split)),
      sections: docSections(mcpReadme),
    }
  }, [])
  const prose = 'docs-prose text-slate-800 dark:text-gray-200'

  return (
    <>
      <SideToc sections={sections} />
      <div className="mx-auto max-w-4xl px-4 py-12">
        <div className="flex items-center justify-between text-sm">
          <a href="#/docs" className="text-indigo-600 dark:text-indigo-400 hover:underline">
            ← Back to docs
          </a>
          <a
            href="https://www.npmjs.com/package/@msgboard/mcp"
            target="_blank"
            rel="noopener noreferrer"
            className="text-gray-500 dark:text-gray-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:underline">
            npm ↗
          </a>
        </div>
        <article className={`${prose} mb-6 mt-6`} dangerouslySetInnerHTML={{ __html: intro }} />
        <AgentDemo />
        <article className={prose} dangerouslySetInnerHTML={{ __html: body }} />
      </div>
      <Footer />
    </>
  )
}
