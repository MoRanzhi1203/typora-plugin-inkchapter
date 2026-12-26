import { createHash } from 'crypto'
import { dirname,relative } from 'path'
import { buildLineSpans } from '../document-utilities/document-markdown-literal-exclusion-v1'
import { preservesLiterals,type SourceLease } from '../infrastructure/document-source-transaction'
import { isPathInside,boundedImageReferences } from './image-asset-model'
import { applyReferenceDestination,encodeImageFilePath,relativeMarkdownImagePath } from './image-reference-rewrite'
import { inlineDocumentIssue,insertImageTokens,paragraphEnd } from './image-source-insertion'

export interface ImagePlacementSelection { target:string; line?:number; name?:string; occurrence?:number }
/** Pure preview: no directory access, host mutation or network requests. */
export function imagePlacementCandidate(lease:SourceLease,selection:ImagePlacementSelection,file:string,uri:string) {
  const { markdown,key } = lease, { line,name,occurrence,target } = selection
  const destination = target === 'inline' ? uri : target === 'absolute' ? encodeImageFilePath(file) : relativeMarkdownImagePath(key,file)
  if (target === 'relative' && (!isPathInside(dirname(key),file) || /^file:/i.test(destination))) return 'PERMISSION_DENIED' as const
  const refs = boundedImageReferences(lease)
  if (!refs) return 'LIMIT_EXCEEDED' as const
  let next:string, start:number
  if (occurrence !== undefined) {
    const ref = refs[occurrence]
    if (!ref) return 'STALE_PLAN' as const
    const result = applyReferenceDestination(markdown,ref,destination)
    if (!result) return 'PROTECTED_SOURCE' as const
    if (result.kind === 'ALREADY_LINKED') return 'INVALID_REQUEST' as const
    next = result.markdown; start = ref.tokenStart
  } else {
    if (line === undefined || name === undefined || /[\x00-\x1f\x7f\[\]\\<>&*_~$\x60\u202a-\u202e\u2066-\u2069]/.test(name)) return 'INVALID_REQUEST' as const
    const offset = line ? paragraphEnd(markdown,buildLineSpans(markdown),line-1) : markdown.length
    if (offset === null) return 'PROTECTED_SOURCE' as const
    const result = insertImageTokens(markdown,offset,['!['+name+']('+destination+')'])
    next = result.markdown; start = result.start
  }
  if (target === 'inline' && inlineDocumentIssue(next,[start])) return 'LIMIT_EXCEEDED' as const
  if (!preservesLiterals(markdown,next)) return 'PROTECTED_SOURCE' as const
  const after = boundedImageReferences({ ...lease,markdown:next })
  if (!after) return 'LIMIT_EXCEEDED' as const
  const index = after.findIndex(ref=>ref.tokenStart === start), ref = after[index]
  if (!ref || ref.rawDestination !== destination || (target !== 'inline' && (!ref.resolved.fsPath || relative(file,ref.resolved.fsPath) !== '')) ||
    (occurrence !== undefined && index !== occurrence) || after.length !== refs.length + Number(occurrence === undefined)) return 'PROTECTED_SOURCE' as const
  const remaining = after.filter((_,i)=>i !== index)
  if (refs.filter((_,i)=>i !== occurrence).some((old,i)=>old.rawDestination !== remaining[i].rawDestination ||
    old.syntax !== remaining[i].syntax || old.altText !== remaining[i].altText)) return 'PROTECTED_SOURCE' as const
  return { next,resolved:ref.resolved.fsPath,hash:createHash('sha256').update(next).digest('hex'),line:ref.startLine }
}
