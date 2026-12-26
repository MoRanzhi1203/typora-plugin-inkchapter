import { academic, typography, type Typography } from './document-typography'
import type { PropertyChanges } from './document-properties'
import { layoutDefaults, type Layout } from './layout-options'
import type { NumberingPreset } from './numbering-preset-formatter'

// Store resolved fields, never a machine-local template identifier.
export const documentPresets = [
  { id:'general', label:'通用文档', type:{indent:0,line:1.35}, numbering:'global', page:{margin:20} },
  { id:'default', label:'中文学术文档', type:{}, numbering:'chapter-dash', page:{margin:25} },
  { id:'english', prefixes:['Figure','Table','Listing'], label:'英文学术论文', type:{indent:0,line:2,tableStyle:'three-line'}, numbering:'global', page:{paper:'Letter',margin:25} },
  { id:'model', label:'数学建模论文', type:{tableStyle:'three-line',cellLine:1.25}, numbering:'chapter-dot', page:{margin:25} },
  { id:'lab', label:'实验报告', type:{indent:0,tableMode:'full'}, numbering:'chapter-dash', page:{margin:20} },
  { id:'technical', label:'技术文档', type:{indent:0,line:1.25,latin:'Arial',tableStyle:'three-line'}, numbering:'section-dot', page:{margin:18} },
] satisfies { id:string; label:string; prefixes?:[string,string,string]; type:Partial<Typography>; numbering:NumberingPreset; page:Partial<Layout> }[]

export function presetProperties(item: typeof documentPresets[number]):PropertyChanges {
  const numbering = {preset:item.numbering,scope:null}
  const [figure,table,code] = item.prefixes ?? ['图','表','代码']
  return {
    typography:typography(academic,item.type), export:{ ...layoutDefaults,...item.page },
    figure:{ ...numbering,prefix:figure }, table:{ ...numbering,prefix:table },
    code:{ ...numbering,prefix:code }, formula:{ ...numbering },
  }
}
