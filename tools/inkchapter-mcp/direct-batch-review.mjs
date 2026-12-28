import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { identity } from '../../src/agent-bridge/local-target.ts'
import { reviewResponse } from '../inkchapter-broker/review-result.mjs'

export function reviewDirectBatch(cards) {
  const base = path.join(process.env.LOCALAPPDATA, 'InkChapter')
  const ui = path.join(base, 'AgentBridge', 'InkChapterReview.exe')
  identity(ui, false, base)
  return reviewResponse(spawnSync(ui, [], {
    input: JSON.stringify(cards), encoding: 'utf8', windowsHide: false,
    timeout: 300000, maxBuffer: 4096, stdio: ['pipe', 'pipe', 'ignore'],
  }), JSON.parse)
}
