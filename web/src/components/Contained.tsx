import { Component, type ReactNode } from 'react'

/** Renders nothing in place of children that throw while rendering, so one part never costs the sheet. */
export class Contained extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    return this.state.failed ? null : this.props.children
  }
}
