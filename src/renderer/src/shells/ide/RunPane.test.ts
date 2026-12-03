import { describe, expect, it } from 'vitest'
import type { ProjectTask } from '../../../../shared/ipc'
import { pickRunTask } from './RunPane'

const task = (label: string, command = `npm run ${label}`): ProjectTask => ({ id: label, label, command, source: 'package.json' })

describe('pickRunTask', () => {
  it('prefers dev, then start/serve, else the first task', () => {
    expect(pickRunTask([task('build'), task('start'), task('dev')])?.id).toBe('dev')
    expect(pickRunTask([task('build'), task('serve')])?.id).toBe('serve')
    expect(pickRunTask([task('lint'), task('test')])?.id).toBe('lint')
    expect(pickRunTask([])).toBeUndefined()
  })
  it('does not match words that only contain "dev"', () => {
    expect(pickRunTask([task('devtools-check'), task('start')])?.id).toBe('start')
  })
})
