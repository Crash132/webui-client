import { Component, type ReactNode } from 'react'

interface Props {
  /** Shown instead of a part that can't be drawn. */
  fallback: ReactNode
  /** Tries again once any of these is different. */
  resetOn?: unknown[]
  children: ReactNode
}
interface State { failed: boolean; tried?: unknown[] }

/** Keeps one part that can't be drawn from taking the whole window with it. */
export class Boundary extends Component<Props, State> {
  override state: State = { failed: false }

  static getDerivedStateFromError(): Partial<State> { return { failed: true } }

  static getDerivedStateFromProps({ resetOn }: Props, { tried }: State): Partial<State> {
    return { tried: resetOn, ...(resetOn?.some((value, i) => value !== tried?.[i]) ? { failed: false } : {}) }
  }

  override render(): ReactNode { return this.state.failed ? this.props.fallback : this.props.children }
}
