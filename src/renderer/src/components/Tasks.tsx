import { Ban, Check, ChevronRight, Circle, ListTodo, LoaderCircle } from 'lucide-react'
import { useEffect, useState } from 'react'
import { unfinished, type Task } from '../../../shared/native'
import type { OpenChat } from '../lib/store'

const LOOKS = {
  pending: { icon: <Circle size={14} aria-hidden />, label: 'To do' },
  in_progress: { icon: <LoaderCircle className="spin" size={14} aria-hidden />, label: 'Doing now' },
  completed: { icon: <Check size={14} aria-hidden />, label: 'Done' },
  cancelled: { icon: <Ban size={14} aria-hidden />, label: 'Cancelled' }
}

/** What the model is working through, for as long as it does. A list that was left unfinished stays out of sight until the next reply, as on the web page. */
export function Tasks({ chat }: { chat: OpenChat }) {
  return chat.streaming && chat.tasks && unfinished(chat.tasks) ? <List tasks={chat.tasks} /> : null
}

function List({ tasks }: { tasks: Task[] }) {
  const [open, setOpen] = useState(() => localStorage.getItem('tasks') !== 'folded')
  useEffect(() => localStorage.setItem('tasks', open ? 'open' : 'folded'), [open])
  const done = tasks.filter(({ status }) => status === 'completed').length
  const now = tasks.find(({ status }) => status === 'in_progress')
  return (
    <section className="tasks" aria-label="Tasks">
      <button aria-expanded={open} onClick={() => setOpen(!open)}>
        <ListTodo size={16} aria-hidden /> <b>{done} of {tasks.length} tasks done</b>
        <span>{!open && now?.text}</span>
        <ChevronRight size={14} className={open ? 'turned' : ''} aria-hidden />
      </button>
      {open && <ol>
        {tasks.map(({ text, status }, i) => <li key={i} className={status} title={LOOKS[status].label} aria-label={`${text}, ${LOOKS[status].label}`}>
          {LOOKS[status].icon}<span>{text}</span>
        </li>)}
      </ol>}
    </section>
  )
}
