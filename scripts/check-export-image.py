"""Check actual InkChapter export pixels; use the old damaged file as a negative control."""
import argparse
from collections import Counter
from pathlib import Path
from PIL import Image, ImageChops


def inspect(path):
    with Image.open(path) as image:
        image.load()
        rgb = image.convert('RGB')
    width, height = rgb.size
    # Ignore solid lines, borders and padding. Duplicate runs of nonblank rows
    # separated by the same distance reveal a repeated capture, even at 3x.
    rows = {}
    distances = Counter()
    for y in range(height):
        row = rgb.crop((0, y, width, y + 1)).convert('L')
        histogram = row.histogram()
        if sum(histogram[:180]) < 8 or len([c for c in histogram if c]) < 12:
            continue
        key = hash(row.tobytes())
        last = rows.get(key)
        if last is not None and y - last > height // 3:
            distances[y - last] += 1
        rows[key] = y
    bounds = ImageChops.difference(rgb, Image.new('RGB', rgb.size, 'white')).getbbox()
    offset, repeated = distances.most_common(1)[0] if distances else (0, 0)
    print(path.name, rgb.size, bounds, 'repeated rows', repeated, 'offset', offset)
    return width, height, bounds, repeated


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('images', type=Path, nargs='+')
    parser.add_argument('--negative', action='store_true')
    parser.add_argument('--width', type=int)
    args = parser.parse_args()
    for path in args.images:
        width, height, bounds, repeated = inspect(path)
        assert bounds and (not args.width or width == args.width)
        broken = bounds[1] < 20 or repeated > 50
        assert broken == args.negative, (path, bounds, repeated)
