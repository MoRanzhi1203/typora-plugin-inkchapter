"""Create a reproducible Typora export fixture and check its PNG registration marks."""
import argparse
from pathlib import Path

from PIL import Image


def color(i):
    return (13, 69 + 6 * i, 217)


def create(path):
    blocks = ['# 跨页排版与图像完整性', '[TOC]']
    for i in range(24):
        name = f'mark-{i:02}.png'
        image = Image.new('RGB', (180, 42), color(i))
        marker = path.parent / name
        if not marker.exists():
            with marker.open('xb') as out:
                image.save(out, format='PNG')
        else:
            with Image.open(marker) as old:
                assert old.size == image.size and old.tobytes() == image.tobytes()
        blocks.extend([f'## 样本 {i:02}', f'![色标 {i:02}]({name})',
                       '检查中文段落、图片、题注和跨页连续性。' * 4])
        if i == 5:
            blocks.append('| 序号 | 检查值 |\n| --- | --- |\n' +
                          '\n'.join(f'| {j} | 数据 {j*j} |' for j in range(64)))
        if i == 12:
            blocks.append('```python\n' + '\n'.join(f'print({j})' for j in range(76)) + '\n```')
        if i % 4 == 0:
            blocks.append('$$\n' + r'\begin{aligned} f(x)&=\sum_{k=0}^{n} a_k x^k\\g(x)&=\frac{1}{1+x^2}\end{aligned}' + '\n$$')
    content = ('\n\n'.join(blocks + ['末尾 END-42']) + '\n').encode()
    if path.exists():
        assert path.read_bytes() == content
    else:
        with path.open('xb') as out:
            out.write(content)


def check(path, width, scale):
    with Image.open(path) as image:
        assert image.width == width * scale and image.height >= 8000 * scale, image.size
        # Sample across the complete page rather than assuming a centered figure.
        marks = {color(i): i for i in range(24)}
        runs = []
        for y in range(image.height):
            ids = {marks[c] for x in range(0, image.width, 60 * scale)
                   if (c := image.getpixel((x, y))[:3]) in marks}
            if not ids:
                continue
            i, = ids
            if runs and runs[-1][0] == i and runs[-1][2] == y:
                runs[-1][2] += 1
            else:
                runs.append([i, y, y + 1])
        print(path.name, image.size, runs)
        assert [r[0] for r in runs] == list(range(24))
        assert all(abs(end - start - 42 * scale) <= 2 * scale for _, start, end in runs)
        assert image.height - runs[-1][-1] > 60 * scale


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('path', type=Path)
    parser.add_argument('--width', type=int)
    parser.add_argument('--scale', type=int, default=1)
    args = parser.parse_args()
    if args.width:
        check(args.path, args.width, args.scale)
    else:
        create(args.path)
