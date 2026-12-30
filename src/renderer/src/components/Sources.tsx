import { ChevronRight } from 'lucide-react'
import { useState } from 'react'
import type { Page, Section } from '../../../shared/sources'

/** This many are shown directly; more than that are behind a button. */
const FEW = 3

export function Sources({ sections, onShow }: { sections: Section[]; onShow: (page: Page) => void }) {
  const [open, setOpen] = useState(false)
  const pages = sections.flatMap((section) => section.groups.flatMap((group) => group.pages))
  const row = (page: Page, grouped = false) => (
    <button key={page.address ?? page.numbers[0]} className="source-row" title={page.address ?? page.name} onClick={() => onShow(page)}>
      <span className="numbers">{page.numbers.map((number) => <b key={number}>{number}</b>)}</span>
      <span className="name">{page.name}</span>
      {!page.clear && !grouped && <span className="site">· {page.site}</span>}
    </button>
  )
  if (!pages.length) return null
  if (pages.length <= FEW) return <div className="sources few">{pages.map((page) => row(page))}</div>
  return (
    <div className="sources">
      <button className="sources-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        {pages.length} sources <ChevronRight size={14} className={open ? 'turned' : ''} />
      </button>
      {open && <div className="source-list" role="group" aria-label="Sources">
        {sections.map((section, i) => <section key={i}>
          {section.heading && <h3>{section.heading}</h3>}
          {section.groups.map((group, j) => <div key={j}>
            {group.heading && <h4>{group.heading}</h4>}
            {group.pages.map((page) => row(page, group.heading === page.site))}
          </div>)}
        </section>)}
      </div>}
    </div>
  )
}
