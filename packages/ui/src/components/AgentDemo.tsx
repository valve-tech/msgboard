import { useState } from 'react'
import { Icon } from '@iconify/react'

type Note = {
  id: string
  category: string
  text: string
  tilt: string
  /** pinned by the visitor's own agent */
  yours?: boolean
  /** has left the board, so only the archive still holds it */
  archived?: boolean
}

type Scene = {
  id: string
  tab: string
  icon: string
  ask: string
  tool: string
  detail: string
  answer: string
  /** ids of the notes on the board */
  pinned: string[]
  /** id of the note the agent touches */
  touched: string
}

/** In the order they reach the board, so it fills from the top. */
const notes: Note[] = [
  { id: 'meetup', category: 'denver-devs', text: 'Meetup on Thursday, 6pm. Who is in?', tilt: '-rotate-2' },
  { id: 'lobby', category: 'lobby', text: 'gm from a node in Lisbon', tilt: 'rotate-1' },
  { id: 'gas', category: 'gasmoneyplease', text: 'New here. Can someone send gas?', tilt: '-rotate-1' },
  { id: 'moved', category: 'denver-devs', text: 'Moved to 7pm, same place.', tilt: 'rotate-2', yours: true },
  { id: 'reply', category: 'denver-devs', text: '7pm works. Bringing two friends.', tilt: '-rotate-1' },
  { id: 'photos', category: 'denver-devs', text: 'Photos from the last meetup are up.', tilt: 'rotate-1', archived: true },
]

const scenes: Scene[] = [
  {
    id: 'read',
    tab: 'Read',
    icon: 'mdi:eye-outline',
    ask: 'What is new in denver-devs?',
    tool: 'read_board',
    detail: 'reads the live board',
    answer: 'One new post: a meetup on Thursday at 6pm. They want to know who is coming.',
    pinned: ['meetup', 'lobby', 'gas'],
    touched: 'meetup',
  },
  {
    id: 'post',
    tab: 'Post',
    icon: 'mdi:pin-outline',
    ask: 'Tell them it moved to 7pm.',
    tool: 'post_message',
    detail: 'your computer does the work, about 20 seconds',
    answer: 'Posted. Everyone can see it now. It used no wallet and no gas.',
    pinned: ['meetup', 'lobby', 'gas', 'moved'],
    touched: 'moved',
  },
  {
    id: 'listen',
    tab: 'Listen',
    icon: 'mdi:bell-outline',
    ask: 'Let me know if someone answers.',
    tool: 'read_listener',
    detail: 'waits for the next message, once you turn listeners on',
    answer: 'You have an answer: 7pm works, and they are bringing two friends.',
    pinned: ['meetup', 'lobby', 'gas', 'moved', 'reply'],
    touched: 'reply',
  },
  {
    id: 'search',
    tab: 'Search',
    icon: 'mdi:magnify',
    ask: 'Did anyone share photos this week?',
    tool: 'search_archive',
    detail: 'looks up messages that left the board',
    answer: 'Yes, in denver-devs. That message has left the board, but the archive has it.',
    pinned: ['meetup', 'lobby', 'gas', 'moved', 'reply', 'photos'],
    touched: 'photos',
  },
]

/** The delays let the eye follow the order: you ask, the agent acts, the board changes, it answers. */
const enter = 'motion-safe:animate-[agent-enter_0.35s_ease-out_both]'
const pin = 'motion-safe:animate-[agent-pin_0.45s_ease-out_0.9s_both]'

/** Shows what an agent can do with the board: a conversation beside the board that it changes. */
export function AgentDemo() {
  const [selected, setSelected] = useState(0)
  const scene = scenes[selected]!

  return (
    <div className="w-full overflow-hidden rounded-2xl border border-slate-200 bg-white text-left shadow-sm dark:border-gray-700 dark:bg-gray-900">
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 p-3 dark:border-gray-700">
        <div role="group" aria-label="Ask the agent to" className="flex flex-wrap gap-2">
          {scenes.map(({ id, tab, icon }, index) => (
            <button
              key={id}
              type="button"
              aria-pressed={index === selected}
              onClick={() => setSelected(index)}
              className={`inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-sm font-medium transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 ${
                index === selected
                  ? 'bg-indigo-600 text-white'
                  : 'text-slate-600 ring-1 ring-slate-300 hover:text-slate-900 dark:text-gray-300 dark:ring-gray-600 dark:hover:text-white'
              }`}>
              <Icon icon={icon} className="size-4" />
              {tab}
            </button>
          ))}
        </div>
        <span className="ml-auto text-xs text-slate-500 dark:text-gray-400">Example</span>
      </div>

      <div className="grid md:grid-cols-2">
        <div className="flex flex-col p-5">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-gray-100">Your agent</h3>
          <div key={scene.id} aria-live="polite" className="mt-4 flex min-h-60 flex-col gap-4">
            <p className={`max-w-[85%] self-end rounded-2xl rounded-br-sm bg-indigo-600 px-4 py-2 text-white ${enter}`}>
              {scene.ask}
            </p>
            <div className={`flex items-start gap-2.5 [animation-delay:0.45s] ${enter}`}>
              <Icon icon="mdi:wrench-outline" className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <p className="text-sm text-slate-600 dark:text-gray-300">
                <code className="font-mono font-semibold text-slate-900 dark:text-gray-100">{scene.tool}</code>
                <br />
                {scene.detail}
              </p>
            </div>
            <p
              className={`max-w-[85%] self-start rounded-2xl rounded-bl-sm bg-slate-100 px-4 py-2 text-slate-800 [animation-delay:1.4s] dark:bg-gray-800 dark:text-gray-100 ${enter}`}>
              {scene.answer}
            </p>
          </div>
        </div>

        <div
          className="relative border-t border-slate-200 p-5 md:border-l md:border-t-0 dark:border-gray-700"
          style={{ backgroundImage: 'url(/cork-board.webp)' }}>
          <div className="pointer-events-none absolute inset-0 hidden bg-black/45 dark:block" />
          <h3 className="relative inline-block rounded bg-white/85 px-2 py-0.5 text-sm font-semibold text-slate-900">
            The board
          </h3>
          <ul className="relative mt-4 grid grid-cols-2 gap-x-4 gap-y-5">
            {notes.map((note) => {
              const touched = note.id === scene.touched
              const isNew = touched && scene.id !== 'read'
              return (
                <li
                  // A new key replays the pin when the visitor picks the scene again.
                  key={touched ? `${note.id}-${scene.id}` : note.id}
                  className={`${scene.pinned.includes(note.id) ? '' : 'invisible'} ${isNew ? pin : ''}`}>
                  <div
                    className={`relative h-full min-h-24 rounded-sm px-3 pb-3 pt-4 shadow-md ${note.tilt} ${
                      note.yours ? 'bg-amber-100' : 'bg-white'
                    } ${note.archived ? 'border-2 border-dashed border-slate-400' : ''} ${
                      touched ? 'outline-3 outline-offset-2 outline-indigo-600 dark:outline-indigo-400' : ''
                    }`}>
                    <span
                      aria-hidden="true"
                      className={`absolute left-1/2 top-1 size-2.5 -translate-x-1/2 rounded-full shadow ${
                        note.archived ? 'bg-slate-400' : 'bg-red-600'
                      }`}
                    />
                    <p className="break-words font-mono text-[11px] text-slate-600">{note.category}</p>
                    <p className="mt-1 text-sm leading-snug text-slate-900">{note.text}</p>
                    {(note.yours || note.archived) && (
                      <p className="mt-1.5 text-[11px] font-semibold text-slate-700">
                        {note.yours ? 'From your agent' : 'From the archive'}
                      </p>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        </div>
      </div>
    </div>
  )
}
