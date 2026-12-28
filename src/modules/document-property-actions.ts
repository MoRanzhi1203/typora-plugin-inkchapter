import { createHash } from 'crypto'
import { CapabilityError } from '../core/capability-registry'
import type { Binding } from '../core/capability-registry'
import { object } from '../core/contract-schema'
import type { Field } from '../core/contract-schema'
import { frozenProperties, portableFields, propertyDefaults } from '../heading-numbering/document-properties'
import type { PropertyChanges, PropertyGroup } from '../heading-numbering/document-properties'
import type { DocumentPropertiesSession } from './document-properties-session'

// The document grant never confers gallery, global layout or legacy-store authority.
const groups = ['heading','checks','figure','table','code','formula'] as const
const group = { type:'string', maxLength:12, enum:groups } as const
const fields:Record<string,Field> = {}
for (const key of groups) for (const [name,value] of Object.entries(propertyDefaults[key])) {
  fields[name] = typeof value === 'boolean' ? { type:'boolean' } : typeof value === 'number'
    ? { type:'integer', minimum:1, maximum:99999 } : { type:'string', maxLength:64 }
}
const position = { type:'integer', minimum:0, maximum:524288 } as const
const part = { type:'string', maxLength:4096 } as const
const patch = object({start:position,end:position,before:part,after:part})
const common = { schemaVersion:1, target:'document', rollback:'none' } as const

export function documentPropertyActions(session:DocumentPropertiesSession,
  layers:()=>Partial<Record<PropertyGroup,unknown>>|undefined):Binding[] {
  const ready = () => !session.composing && !!layers()
  return [{
    contract:{ ...common, id:'document.properties-read', title:'读取文档规则属性',
      description:'查看本文指定组的显式属性和按当前配置固化后的值，JSON 对象不含其他文档头字段。',
      inputSchema:object({group}), outputSchema:object({group,managed:{type:'boolean'},values:part,effective:part}),
      permissions:['document.inspect'], effect:'read', editOwnership:'none', idempotency:'read-only', preview:false },
    ready, execute(input) {
      const key = input.group as typeof groups[number]
      const {data} = session.capture()
      if (data.problem) throw new CapabilityError('PROTECTED_SOURCE')
      const effective = layers()
      if (!effective) throw new CapabilityError('CAPABILITY_UNAVAILABLE')
      return { group:key,managed:!!data.managed,values:JSON.stringify(data.values[key] ?? {}),
        effective:JSON.stringify(frozenProperties(portableFields({[key]:effective[key]}),data.values)[key]) }
    },
  },{
    contract:{ ...common, id:'document.properties', title:'修改文档规则属性',
      description:'set 设置指定组的标量属性，freeze 固化该组，inherit 恢复该组继承。仅修改当前缓冲区。',
      inputSchema:object({group,action:{type:'string',enum:['set','freeze','inherit'],maxLength:8},values:object(fields,[])},['group','action']),
      outputSchema:object({summary:{type:'string',maxLength:80},patches:{type:'array',items:patch,maxItems:1}}),
      permissions:['document.write','document.properties'],effect:'buffer-write',editOwnership:'document-exclusive',
      idempotency:'none',preview:true,rollback:'undo' },
    ready, execute(input,source) {
      if (!source?.stage) throw new CapabilityError('PERMISSION_DENIED')
      const edit = session.capture(), key = input.group as typeof groups[number]
      if (edit.data.problem) throw new CapabilityError('PROTECTED_SOURCE')
      const values = input.values as Record<string,unknown>|undefined
      if (input.action === 'set' ? !values || !Object.keys(values).length ||
          Object.keys(values).some(k=>!Object.hasOwn(propertyDefaults[key],k)) : !!values)
        throw new CapabilityError('INVALID_REQUEST')
      const effective = input.action === 'freeze' ? layers() : undefined
      if (input.action === 'freeze' && !effective) throw new CapabilityError('CAPABILITY_UNAVAILABLE')
      let changes:PropertyChanges, next:string
      try {
        changes = { [key]:effective ? frozenProperties(portableFields({[key]:effective[key]}),edit.data.values)[key] : values ?? null }
        next = edit.preview(changes)
      } catch { throw new CapabilityError('INVALID_REQUEST') }
      const original = source.markdown
      if (!edit.matches(original)) throw new CapabilityError('STALE_PLAN')
      let start = 0, tail = 0
      while (start < original.length && original[start] === next[start]) start++
      while (tail < Math.min(original.length,next.length)-start && original[original.length-tail-1] === next[next.length-tail-1]) tail++
      const end = original.length-tail, before = original.slice(start,end), after = next.slice(start,next.length-tail)
      if (before.length > part.maxLength || after.length > part.maxLength) throw new CapabilityError('LIMIT_EXCEEDED')
      source.stage({ proof:createHash('sha256').update(JSON.stringify([original,next])).digest('hex'),
        current:()=>edit.matches(original),verified:text=>text === next && session.capture().matches(next),
        properties:{next,apply:write=>edit.apply(changes,planned=>{
          if (planned !== next) throw new CapabilityError('STALE_PLAN')
          write()
        })} })
      return {summary:'修改文档规则属性 · '+key,patches:original === next ? [] : [{start,end,before,after}]}
    },
  }]
}
