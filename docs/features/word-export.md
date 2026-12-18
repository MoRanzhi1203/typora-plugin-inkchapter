# Word：交付可编辑文稿

适合共同修订、修改公式和后续套用 Word 样式。保存原稿，核对图表题注、[公式开关](formula-numbering.md)和 [TOC]。用“墨章：文档排版”选择正式导出样式，再用文件 → 导出 → Word (.docx) 选择新目标。另有“墨章：导出带编号的 Word (.docx)”命令，会生成编号副本。安装并配置 Pandoc；插件命令也可用 PANDOC_PATH 指向其可执行文件。

- 专业样式按[统一模板](document-formatting.md)设置正文和 Heading：默认仿宋/Times New Roman 小四。Word 使用文档节的纸张和页边距计算可用宽度；缺省宽度计算按 Letter、左右各 1.25 英寸回退。PNG/PDF 面板不设置 DOCX 纸张。需要 A4 时在 Word 布局中检查并重新分页。
- 打开导航窗格核对标题顺序和已有编号，目录与正文比较；必要时在副本中更新域再检查页码。标题文本编号不等于可任意重排的 Word 多级列表。目录一级粗体，一二级 12 pt，较深层级 10.5 pt。
- 原生可编辑数学对象为 OMML。启用公式编号时，检查公式旁 SEQ eq 域及缓存值，不能把编号直接敲进公式。示例：双击第二个公式验证可编辑，显示域代码确认编号与公式分开。
- 图、表、代码题注使用 Image Caption、Table Caption、Code Caption 样式；有语义样式不等于每条都是 SEQ 域。表格支持网格、三线等样式以及重复表头。折叠代码应含最后一行，复杂 HTML 表、跨页大图要逐页看。

缺图先检查原文件、相对目录、图库授权与远程可读性。若未出现保存对话框，先确认 Pandoc 路径和宿主焦点，核对目标是否已经存在再重试。不同字体与 Word 版本可能重新分页。

开发定位：word 可选消费编号和题注事实；word-layout、word-typography、word-captions、word-equation-fields 转换样式和域。验证看 word 相关测试、解包的 document.xml 与 Word 实开结果。
