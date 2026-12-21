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


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('variant', nargs='?', choices=MARKERS)
    parser.add_argument('--svg', action='store_true', help='emit the static synthetic image instead')
    args = parser.parse_args()
    selected = [args.variant] if args.variant else list(MARKERS)
    sys.stdout.buffer.write((SVG if args.svg else document(selected)).encode('utf-8'))
