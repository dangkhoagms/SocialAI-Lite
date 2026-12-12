from pathlib import Path
import zipfile
root=Path(__file__).resolve().parent.parent
source=root/'extension'
out=root/'dist/socialai-extension.zip'
out.parent.mkdir(exist_ok=True)
with zipfile.ZipFile(out,'w',zipfile.ZIP_DEFLATED) as z:
 for p in sorted(source.rglob('*')):
  if p.is_file() and p.name!='.DS_Store': z.write(p,Path('socialai-extension')/p.relative_to(source))
print(out)
