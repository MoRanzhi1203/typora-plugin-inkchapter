import { createHash, randomBytes } from 'crypto'
import * as path from 'path'
import { CapabilityError, type Binding } from '../core/capability-registry'
import { object } from '../core/contract-schema'
import type { CaptionProjection } from '../heading-numbering/caption-projection'
import { CaptionRegistry, resolveCaptionAnchor, type CaptionRecord } from '../heading-numbering/caption-system'
import { captionSnapshot } from '../heading-numbering/caption-store'
import type { ObjectNumberPersistenceService } from '../heading-numbering/object-number-persistence-service'

export interface CaptionFrame {
  key: string; vault: string; file: string; adapter: CaptionProjection; records: CaptionRecord[]
  publish(next: CaptionRecord[], root: HTMLElement, id: string): void
}
export type CaptionHost = (markdown: string) => CaptionFrame | undefined
const stale = (): never => { throw new CapabilityError('STALE_PLAN') }
const name = { type:'string',maxLength:256 } as const
const line = { type:'integer', minimum:1, maximum:524288 } as const
const unsafe = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u
const signature = (rows: CaptionRecord[]) => JSON.stringify(rows.map(r => [r.captionId,r.documentKey,r.type,r.title]))
export function captionNameAction(kind: 'table' | 'code', service: () => ObjectNumberPersistenceService | undefined,
  host?: CaptionHost): Binding {
  const label = kind === 'table' ? '表名' : '代码名'
  return {
    contract:{ id:kind + '.caption',title:'设置或清除' + label,description:'用同类 facts 的 ordinal 和 line 定位，title 留空清除；或只传缺名诊断 diagnosticId 和非空 title。仅更改本稿题注文件，不修改源码已有题注。',
      schemaVersion:1, inputSchema:object({ ordinal:{ type:'integer',minimum:0,maximum:524287 },line,title:name,
        diagnosticId:{ type:'string',minLength:32,maxLength:32 } },['title']),
      outputSchema:object({ summary:{ type:'string',maxLength:80 },patches:{ type:'array',maxItems:0,items:object() },line,before:name,after:name }),
      permissions:['document.write','caption.names'],target:'document',effect:'resource-write',editOwnership:'document-exclusive',
      idempotency:'none',preview:true,rollback:'inverse' },
    ready:() => !!service() && !!host,
    execute(input,source) {
      const owner = service(), title = input.title as string
      if (!owner || !host || !source) throw new CapabilityError('CAPABILITY_UNAVAILABLE')
      if (unsafe.test(title) || title !== title.trim()) throw new CapabilityError('INVALID_REQUEST')
      const missing = input.diagnosticId !== undefined
      if (missing ? !title || input.ordinal !== undefined || input.line !== undefined : input.ordinal === undefined || input.line === undefined)
        throw new CapabilityError('INVALID_REQUEST')
      const ordinal = missing ? source.missingName?.(String(input.diagnosticId),kind,title) : Number(input.ordinal)
      if (ordinal === undefined) throw new CapabilityError('CAPABILITY_UNAVAILABLE')
      const { markdown } = source
      const scan = () => {
        const frame = host(markdown)
        if (!frame || service() !== owner) return stale()
        const { key,vault,file,adapter,records } = frame
        const objects = owner.planCurrent()?.objects.filter(o => o.kind === kind)
        const object = objects?.[ordinal]
        if (!objects || !object || object.captionLine != null || (missing ? !!object.detectedTitle : object.startLine !== input.line)) return stale()
        adapter.invalidateCollectTargetsCache()
        const targets = adapter.collectTargets().filter(t => t.type === kind), target = targets[ordinal]
        if (!target?.root.isConnected || target.ordinal !== ordinal || targets.length !== objects.length) return stale()
        const descriptors = adapter.toDescriptors(targets), anchor = adapter.computeAnchorForTarget(target,targets)
        const match = resolveCaptionAnchor(anchor,descriptors)
        if (match.decision !== 'STRONG' || match.index !== ordinal) return stale()
        const snapshot = captionSnapshot(path.resolve(vault),file,key)
        if (signature(records) !== signature(snapshot.records)) return stale()
        const find = (rows: CaptionRecord[]) => {
          let found: CaptionRecord | undefined
          for (const record of rows) {
            if (record.type !== kind) continue
            const at = resolveCaptionAnchor(record.targetAnchor,descriptors)
            if (at.decision !== 'STRONG') return stale()
            if (at.index !== ordinal) continue
            if (found) return stale()
            found = record
          }
          return found
        }
        const existing = find(snapshot.records)
        if (existing?.captionId !== find(records)?.captionId) return stale()
        const before = existing?.title ?? ''
        if (before.length > 256 || unsafe.test(before)) throw new CapabilityError('LIMIT_EXCEEDED')
        const change = { kind,ordinal,line:object.startLine,before,after:title }
        const proof = createHash('sha256').update(JSON.stringify([key,vault,file,anchor,snapshot.version,existing?.captionId,change])).digest('hex')
        return { frame,snapshot,existing,change,proof,anchor,root:target.root }
      }
      const { frame,snapshot,existing,change,proof,anchor,root } = scan()
      if (missing && change.before) return stale()
      const current = () => {
        try { const fresh = scan(); return fresh.root === root && fresh.frame.adapter === frame.adapter && fresh.proof === proof }
        catch { return false }
      }
      source.stage?.({ proof,current,caption:change,verified(next,connected) {
        if (next !== markdown || !current() || change.before === title) return false
        const registry = new CaptionRegistry()
        for (const record of snapshot.records) registry.create({ ...record, now:record.createdAt })
        const id = existing?.captionId ?? randomBytes(16).toString('hex')
        if (!title) registry.delete(id)
        else if (existing) { registry.update(id,title); registry.retarget(id,anchor) }
        else registry.create({ captionId:id,documentKey:frame.key,type:kind,title,targetAnchor:anchor })
        const updated = registry.getById(id)
        const rows = snapshot.records.filter(r => r.captionId !== id || updated).map(r => r.captionId === id ? { ...r,...updated } : r)
        if (!existing && updated) rows.push(updated)
        snapshot.commit(rows,() => { if (!current() || !connected?.()) stale() })
        frame.publish(rows,root,id)
        const actual = scan()
        return actual.root === root && actual.change.before === title && actual.existing?.captionId === updated?.captionId &&
          JSON.stringify(actual.snapshot.records) === JSON.stringify(rows)
      } })
      return { summary:(title ? '设置' : '清除') + label,patches:[],line:change.line,before:change.before,after:title }
    },
  }
}
