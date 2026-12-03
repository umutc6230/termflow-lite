import { expect, it } from 'vitest'
import { parseNumstat } from './scm'

it('parses git diff --numstat and skips binary rows', () => {
  const map = parseNumstat('12\t3\tsrc/a.ts\r\n-\t-\timg.png\n0\t5\tdir/with\ttab.md\n')
  expect(map.get('src/a.ts')).toEqual({ added: 12, deleted: 3 })
  expect(map.has('img.png')).toBe(false)
  expect(map.get('dir/with\ttab.md')).toEqual({ added: 0, deleted: 5 })
})
