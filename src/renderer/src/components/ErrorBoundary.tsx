import { Component, type ErrorInfo, type ReactNode } from 'react'

/**
 * A render error in one panel (chat, review, right panel) used to take down the whole React tree and leave
 * a black window. This keeps it to that panel and offers to draw it again; at the root it offers a reload.
 */
export class ErrorBoundary extends Component<{ name: string; children: ReactNode; root?: boolean }, { error: Error | null }> {
  state: { error: Error | null } = { error: null }

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[${this.props.name}] render error`, error, info.componentStack)
  }

  render(): ReactNode {
    const { error } = this.state
    if (!error) return this.props.children
    return (
      <div className="error-boundary" role="alert">
        <strong>{this.props.name} stopped working.</strong>
        <code>{error.message || String(error)}</code>
        {this.props.root
          ? <button className="settings-btn settings-btn-primary" onClick={() => window.location.reload()}>Reload window</button>
          : <button className="settings-btn" onClick={() => this.setState({ error: null })}>Try again</button>}
      </div>
    )
  }
}
