import { useState } from 'react'
import type { Choice, Question } from '../../../shared/native'
import { isPhone } from '../lib/platform'
import { answerQuestion } from '../lib/store'

/** Shown under a reply that can't go on until the person allows something or answers. */
export function QuestionCard({ messageId, question }: { messageId: string; question: Question }) {
  const [sent, setSent] = useState(false)
  const reply = (value: unknown): void => {
    setSent(true)
    void answerQuestion(messageId, question, value).finally(() => setSent(false))
  }
  if (question.kind === 'choose') return <Choose questions={question.questions} sent={sent} reply={reply} />
  if (question.kind === 'type') return <Type question={question} sent={sent} reply={reply} />
  return (
    <div className="ask" role="group" aria-label={question.title}>
      <b>{question.title}</b>
      {question.detail && <pre>{question.detail}</pre>}
      <div className="actions">
        <button className="button" disabled={sent} onClick={() => reply(null)}>Don't allow</button>
        <button className="button primary" disabled={sent} onClick={() => reply(true)}>Allow</button>
      </div>
    </div>
  )
}

function Type({ question, sent, reply }: { question: Extract<Question, { kind: 'type' }>; sent: boolean; reply(value: unknown): void }) {
  const [text, setText] = useState(question.value)
  return (
    <form className="ask" onSubmit={(e) => { e.preventDefault(); reply(text) }}>
      <b>{question.title}</b>
      {question.detail && <p>{question.detail}</p>}
      <input autoFocus={!isPhone} type={question.secret ? 'password' : 'text'} aria-label={question.title} value={text} placeholder={question.placeholder} onChange={(e) => setText(e.target.value)} />
      <div className="actions">
        <button type="button" className="button" disabled={sent} onClick={() => reply(null)}>Cancel</button>
        <button className="button primary" disabled={sent}>Send</button>
      </div>
    </form>
  )
}

function Choose({ questions, sent, reply }: { questions: Choice[]; sent: boolean; reply(value: unknown): void }) {
  /** Per question: the number of an option, or the person's own words. */
  const [answers, setAnswers] = useState<Record<string, number | string>>({})
  const set = (id: string, value: number | string): void => setAnswers({ ...answers, [id]: value })
  const complete = questions.every(({ id }) => typeof answers[id] === 'number' || !!(answers[id] as string | undefined)?.trim())
  const submit = (): void => reply(Object.fromEntries(questions.map(({ id, options }) => {
    const answer = answers[id]!
    return [id, typeof answer === 'number' ? { type: 'option', option_index: answer, ...options[answer] } : { type: 'other', text: answer.trim() }]
  })))
  return (
    <form className="ask" onSubmit={(e) => { e.preventDefault(); if (complete) submit() }}>
      {questions.map(({ id, text, options, other }) => (
        <fieldset key={id}>
          <legend>{text}</legend>
          {options.map((option, i) => (
            <label key={i}>
              <input type="radio" name={id} checked={answers[id] === i} onChange={() => set(id, i)} />
              <span><b>{option.label}</b> {option.description}</span>
            </label>
          ))}
          {other && <input type="text" aria-label="Another answer" placeholder="Another answer"
            value={typeof answers[id] === 'string' ? answers[id] : ''} onChange={(e) => set(id, e.target.value)} />}
        </fieldset>
      ))}
      <div className="actions">
        <button type="button" className="button" disabled={sent} onClick={() => reply(null)}>Skip</button>
        <button className="button primary" disabled={sent || !complete}>Answer</button>
      </div>
    </form>
  )
}
