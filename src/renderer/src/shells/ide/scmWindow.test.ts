import { expect, test } from 'vitest'
import { scmRows, scmWindow } from './scmWindow'

test('a large change list mounts only the viewport and nearby rows', () => {
  expect(scmWindow(6029, 0, 480)).toEqual([0, 30])
  expect(scmWindow(6029, 24000, 480)).toEqual([990, 1030])
  expect(scmWindow(6029, 6009 * 24, 480)).toEqual([5999, 6029])
  expect(scmWindow(6029, -1200, 480)).toEqual([0, 0])
  expect(scmWindow(8, 24000, 480)).toEqual([0, 8])
})

test('tree headings occupy rows without changing the original stage list', () => {
  const files = ['b/z', 'a/x', 'a/y'].map(path => ({ path, work: '?', index: '?' }))
  expect(scmRows(files, true)).toEqual(['a', files[1], files[2], 'b', files[0]])
  expect(scmRows(files, false)).toBe(files)
  expect(files[0].path).toBe('b/z')
})
