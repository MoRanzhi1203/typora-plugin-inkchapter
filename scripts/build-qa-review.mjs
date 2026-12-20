// Optional local QA installer UI. Keep Windows Desktop out of the normal IPC broker.
import { execFileSync } from 'node:child_process'
import path from 'node:path'
execFileSync('dotnet',['publish','tools/inkchapter-review','-c','Release','-o',path.resolve('artifacts/agent-review')],
  {stdio:'inherit',windowsHide:true})
