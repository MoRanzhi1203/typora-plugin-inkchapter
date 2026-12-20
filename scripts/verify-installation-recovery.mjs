import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { link, readFile, realpath, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { inspectPackage, installSelection, recoverInstallation, recoveryStatus } from './module-installation.mjs'
import { finishRecovery } from './library-installation.mjs'
import { manage } from './module-manager.mjs'

// A separate OS process is killed while it still owns the lock. No exception or finally runs there.
if (process.send && process.argv[2] === '--interrupt') {
  const [request] = await once(process, 'message')
  const { config, phase, token } = request
  const isolated = async () => {
    const root = process.env[process.platform === 'win32' ? 'LOCALAPPDATA' : 'HOME']
    assert.match(path.basename(root), /^ic-verify-/)
    assert.equal(await realpath(config), path.join(root, '.typora'))
  }
  await isolated()
  const checkpoint = async point => {
    if (point !== phase) return
    process.send(point)
    await once(process, 'disconnect')
    process.exit(2)
  }
  if (token) await recoverInstallation(config, token, isolated, checkpoint)
  else await installSelection({ ...request, checkpoint })
  throw Error('Missed requested interruption')
}

async function interrupt(request) {
  const child = fork(new URL(import.meta.url), ['--interrupt'], { windowsHide: true })
  const exited = once(child, 'exit')
  const deadline = setTimeout(() => child.kill('SIGKILL'), 15000)
  try {
    const message = once(child, 'message')
    child.send(request)
    const [phase] = await Promise.race([message, exited])
    assert.equal(phase, request.phase)
    await assert.rejects(recoveryStatus(request.config), /另一次安装/)
  } finally {
    clearTimeout(deadline)
    if (child.exitCode === null && !child.signalCode) child.kill('SIGKILL')
    await exited
  }
}

export async function verifyRecovery(config, core, nav, isolated) {
  const target = path.join(config, 'plugins', 'ranzhi.inkchapter')
  const request = { config, source: nav.folder, digest: nav.digest }
  const doc = path.join(path.dirname(config), 'Review.md')
  await writeFile(doc, '# Preserved', { flag: 'wx' })
  await interrupt({ ...request, phase: 'UNCONFIRMED' })
  const initial = await recoveryStatus(config)
  assert.equal(initial.previous, null)
  await recoverInstallation(config, initial.token, isolated)
  await assert.rejects(stat(target), { code: 'ENOENT' })
  await installSelection({ config, source: core.folder, digest: core.digest })
  for (const phase of ['STAGED', 'PREVIOUS_MOVED', 'UNCONFIRMED']) {
    await interrupt({ ...request, previous: core.digest, phase })
    const { recovery } = await manage({ action: 'open', config })
    assert.equal(recovery.phase, phase)
    assert.equal(recovery.previous, core.digest)
    await assert.rejects(installSelection(request), /未完成/)
    await assert.rejects(recoverInstallation(config, initial.token, isolated), /失效/)
    await assert.rejects(recoverInstallation(config, recovery.token, () => { throw Error('in use') }), /in use/)
    if (phase === 'UNCONFIRMED') {
      const main = path.join(target, 'main.js'), original = await readFile(main)
      await writeFile(main, 'changed')
      await assert.rejects(recoverInstallation(config, recovery.token, isolated), /资源摘要/)
      assert.equal(await readFile(main, 'utf8'), 'changed')
      await writeFile(main, original)
      await interrupt({ config, token: recovery.token, phase: 'WITHDRAWN' })
      assert.equal((await recoveryStatus(config)).phase, 'REVERTING')
    }
    if (phase==='PREVIOUS_MOVED') {
      const scope={config,allow:()=>{throw Error('PERMISSION_DENIED')}}
      const resume=()=>finishRecovery(scope,core.digest,nav.digest,recovery.token,()=>isolated(config))
      await assert.rejects(resume(),/PERMISSION_DENIED/)
      scope.allow=(previous,destination,digest)=>assert.deepEqual([previous,destination,digest],[core.digest,'rollback',core.digest])
      await assert.rejects(finishRecovery(scope,core.digest,core.digest,recovery.token,isolated),/RECOVERY_REQUIRED/)
      await resume()
    } else await recoverInstallation(config, recovery.token, isolated)
    await assert.rejects(recoverInstallation(config, recovery.token, isolated), /失效/)
    await inspectPackage(target, core.digest)
    assert.equal(await recoveryStatus(config), null)
    assert.equal(await readFile(doc, 'utf8'), '# Preserved')
  }
  const alias = path.join(config, 'alias.js')
  await link(path.join(target, 'main.js'), alias)
  await assert.rejects(inspectPackage(target, core.digest), /链接/)
  await unlink(alias)
  await inspectPackage(target, core.digest)
  return { target }
}
