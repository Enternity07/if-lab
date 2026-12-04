"""Build small OFL webfont subsets for the shipped UI. Requires fonttools + brotli."""
from pathlib import Path
from fontTools import subset
from fontTools.ttLib import TTFont

root = Path(__file__).resolve().parents[1]
output = root / 'dist' / 'fonts'
output.mkdir(exist_ok=True)
corpus = ''.join(p.read_text(encoding='utf-8-sig') for p in (root / 'dist').glob('*') if p.suffix in ('.html', '.mjs', '.css'))
characters = set(corpus) | set(chr(n) for n in range(32, 127))
sources = [
    ('Source Han Serif SC Heavy (TrueType).ttf', 'If Lab Editorial', 'editorial.woff2'),
    ('Noto Sans SC (TrueType).otf', 'If Lab Text', 'text-regular.woff2'),
    ('Noto Sans SC Bold (TrueType).otf', 'If Lab Text Bold', 'text-bold.woff2'),
]
credits = ['OFL font subsets for If Lab. Renamed derivatives, generated for this UI.\n']
for filename, family, target in sources:
    source = Path('C:/Windows/Fonts') / filename
    font = TTFont(source)
    copyright_text = font['name'].getDebugName(0) or ''
    credits.append(f'{target}\nOriginal file: {filename}\n{copyright_text}\n')
    options = subset.Options()
    options.name_IDs = ['*']
    options.name_legacy = True
    options.name_languages = ['*']
    options.layout_features = ['*']
    sub = subset.Subsetter(options=options)
    sub.populate(text=''.join(sorted(characters)))
    sub.subset(font)
    for record in font['name'].names:
        if record.nameID in (1, 4, 6, 16, 3):
            value = family.replace(' ', '') if record.nameID == 6 else family
            record.string = value.encode(record.getEncoding())
    font.flavor = 'woff2'
    font.save(output / target)
    print(target, (output / target).stat().st_size, 'bytes')
(output / 'CREDITS.txt').write_text('\n'.join(credits), encoding='utf-8')
