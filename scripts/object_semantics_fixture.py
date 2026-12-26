"""Synthetic Typora compatibility matrix. This is not a production syntax proposal.

Run with no arguments for a paired control/candidate document, or A..G for
an individual document with the candidate at both file boundaries. Save stdout
as UTF-8 next to sample.svg (write the --svg output as bytes).
"""
import argparse
import sys


MARKERS = {
    'control': '',
    'A': '<span data-ic="table"></span>',
    'B': '<span hidden data-ic="table"></span>',
    'C': '<span style="display:none" data-ic="table"></span>',
    'D': '<!-- ic:table -->',
    'E': '[](inkchapter:table)',
    'F': '<a id="ic-table-results"></a>',
    'G': '表 1 实验结果',
}
SVG = '''<svg xmlns="http://www.w3.org/2000/svg" width="960" height="305" viewBox="0 0 960 305">
<title>合成数据</title><rect width="960" height="305" fill="#f3f3f3"/>
<path d="M80 35V255H890" fill="none" stroke="#555" stroke-width="4"/>
<path d="M100 215L295 165L515 185L730 85L865 55" fill="none" stroke="#202020" stroke-width="6"/>
<circle cx="730" cy="85" r="9" fill="#202020"/></svg>
'''
IMAGE = '![实验图](sample.svg)'
TABLE = '| 项目 | 数值 |\n| --- | --- |\n| 合成 | 7 |'
CODE = '```python\nprint(7)\n```'
MATH = '$$\nx^2 + y^2 = 1\n$$'


def cases(marker):
    return {
        'paragraph-end': '段末对照' + marker,
        'paragraph-start': marker + '段首对照',
        'standalone': '\n\n'.join(filter(None, ('前段', marker, '后段'))),
        'image-end': IMAGE + marker,
        'image-start': marker + IMAGE,
        'table-caption': '表 1 样本' + marker + '\n\n' + TABLE,
        'table-before': marker + '\n\n' + TABLE,
        'table-after': TABLE + '\n\n' + marker,
        'code-caption': '代码 1 计算' + marker + '\n\n' + CODE,
        'code-before': marker + '\n\n' + CODE,
        'code-after': CODE + '\n\n' + marker,
        'math-before': marker + '\n\n' + MATH,
        'math-after': MATH + '\n\n' + marker,
        'list': '- 样本' + marker + '\n- 对照',
        'quote': '> 样本' + marker,
        'between': IMAGE + '\n\n' + marker + '\n\n' + TABLE + '\n\n' + CODE + '\n\n' + MATH,
    }


def document(variants):
    blocks = ['# IC-SYNTHETIC', '保存对照']
    if len(variants) == 1:
        blocks.insert(0, MARKERS[variants[0]])
    for case in cases(''):
        for key in variants:
            marker = MARKERS[key]
            # Reusing the same anchor would itself introduce an invalid document.
            if key == 'F':
                marker = marker.replace('results', 'results-' + case)
            blocks += ['## ' + key + ' ' + case, cases(marker)[case].strip('\n')]
    blocks += ['## links', '[表 1](#ic-table-results-table-caption) 和 [原生内部链接](#links)', '结束对照']
    if len(variants) == 1:
        blocks.append(MARKERS[variants[0]].replace('results', 'results-end'))
    return '\n\n'.join(text for text in blocks if text) + '\n'


def stress_document():
    """One shared source for editing, reopening and comparing the four exports."""
    blocks = ['# IC-SYNTHETIC']
    chapters = [('1', '1. 观测条件'), ('2', '2. 重复观测'), ('A', '附录 A 补充数据')]
    for idx, (key, heading) in enumerate(chapters):
        target = chapters[(idx + 1) % len(chapters)][0]
        blocks.append('## ' + heading)
        for i in range(10):
            blocks.append(f'记录 {key}.{i:02d}：参见[图 {target}-1](#fig-{target.lower()} "ic:ref")、'
                          f'[表 {target}-1](#tab-{target.lower()} "ic:ref")、'
                          f'[代码 {target}-1](#lst-{target.lower()} "ic:ref")、'
                          f'[({target}-1)](#eq-{target.lower()} "ic:eqref")。')
        title = f'测点 {key} 的合成信号、噪声与拟合结果（α & β）'
        if idx == 1:
            title += '：比较多组观测值在不同采样间隔下的变化，并记录离群值与跨章节复用同一图片时的定位结果。'
        blocks += ['![合成折线](sample.svg)', f'[图 {key}-1 {title}](#fig-{key.lower()} "ic:figure")',
                   f'[表 {key}-1 {title}](#tab-{key.lower()} "ic:table")',
                   '| 样本 | 数值 |\n| --- | --- |\n' + '\n'.join(
                       f'| T{key}-{i:03d} | {i * i} |' for i in range(84 if idx == 0 else 3)),
                   f'[代码 {key}-1 {title}](#lst-{key.lower()} "ic:code")',
                   '~~~js\n' + '\n'.join(f'const v{key}_{i:03d} = {i} ** 2;'
                                        for i in range(124 if idx == 1 else 3)) + '\n~~~',
                   r'$$' + '\n' + r'\hat{\mu} = \frac{1}{n}\sum_{i=1}^{n}\left(x_i-\int_0^1 t^2\,dt\right)' + '\n$$',
                   f'[拟合模型 {key}](#eq-{key.lower()} "ic:equation")']
    return '\n\n'.join(blocks + ['结束对照。']) + '\n'


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('variant', nargs='?', choices=MARKERS)
    parser.add_argument('--stress', action='store_true', help='emit the multi-chapter linked object fixture')
    parser.add_argument('--svg', action='store_true', help='emit the static synthetic image instead')
    args = parser.parse_args()
    if args.stress and (args.variant or args.svg):
        parser.error('--stress is a standalone document')
    selected = [args.variant] if args.variant else list(MARKERS)
    text = SVG if args.svg else stress_document() if args.stress else document(selected)
    sys.stdout.buffer.write(text.encode('utf-8'))
