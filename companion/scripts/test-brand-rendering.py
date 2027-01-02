"""macOS offscreen comparison of the production Swift path and shared JS exporter.
Run from repo root: uv run --no-project --with pillow python companion/scripts/test-brand-rendering.py
Does not launch tray or touch user configuration.
"""
from pathlib import Path
import subprocess,tempfile,json,shutil,sys
from PIL import Image
root=Path(__file__).resolve().parents[2]
s=(root/'companion/src/tray/Tray.swift').read_text()
start=s.index('func makeStatusIcon(')
# Capture just the top-level function. Mini types can appear before the menu.
body=s[start:s.index('\n}',start)+2]
mini=(root/'companion/src/tray/MiniActionFan.swift').read_text()
appearance=mini[mini.index('enum MiniAppearance {'):mini.index('\n}',mini.index('enum MiniAppearance {'))+2]
with tempfile.TemporaryDirectory() as temp:
 out=Path(temp)
 swift='import AppKit\nenum CompanionStatus { case running, stopped, unknown }\n'+appearance+'\n'+body+'''
let out = CommandLine.arguments[1]
for (name,status) in [("green",CompanionStatus.running),("red",.stopped),("yellow",.unknown)] {
 for size in [16,18,22,32,36,54] {
  let rep = NSBitmapImageRep(bitmapDataPlanes:nil,pixelsWide:size,pixelsHigh:size,bitsPerSample:8,samplesPerPixel:4,hasAlpha:true,isPlanar:false,colorSpaceName:.deviceRGB,bytesPerRow:0,bitsPerPixel:0)!
  NSGraphicsContext.saveGraphicsState(); NSGraphicsContext.current=NSGraphicsContext(bitmapImageRep:rep)
  makeStatusIcon(status,size:NSSize(width:size,height:size)).draw(in:NSRect(x:0,y:0,width:size,height:size))
  NSGraphicsContext.restoreGraphicsState()
  try rep.representation(using:.png,properties:[:])!.write(to:URL(fileURLWithPath:"\\(out)/swift-\\(name)-\\(size).png"))
 }
}
'''
 (out/'render.swift').write_text(swift)
 subprocess.run(['swift',str(out/'render.swift'),str(out)],check=True)
 module=(root/'scripts/lib/brand-icon.mjs').as_uri()
 code=f'''import {{trayArtwork}} from {json.dumps(module)}
import {{miniArtwork}} from "./src/shared/brand-mark.ts"
import sharp from 'sharp'
for (const color of ['green','red','yellow']) for (const size of [16,18,22,32,36,54]) {{
  await sharp(Buffer.from(trayArtwork(miniArtwork, color))).resize(size, size).png({{compressionLevel:9}})
    .toFile({json.dumps(str(out))}+`/js-${{color}}-${{size}}.png`)
}}'''
 subprocess.run(['node','--input-type=module','-e',code],cwd=root/'chrome-extension',check=True)
 if len(sys.argv)>1:
  shutil.copytree(out,sys.argv[1],dirs_exist_ok=True)
 minimum=1
 for color in ['green','red','yellow']:
  for size in [16,18,22,32,36,54]:
   a=Image.open(out/f'swift-{color}-{size}.png').convert('RGBA');b=Image.open(out/f'js-{color}-{size}.png').convert('RGBA')
   assert a.size==b.size==(size,size)
   am=[alpha>127 for alpha in a.getchannel("A").tobytes()];bm=[alpha>127 for alpha in b.getchannel("A").tobytes()]
   iou=sum(x and y for x,y in zip(am,bm))/sum(x or y for x,y in zip(am,bm));minimum=min(minimum,iou)
   assert iou>=.85,(color,size,iou)
   assert a.getpixel((0,0))[3]==b.getpixel((0,0))[3]==0
   # The center of the forehead must remain violet. A stop ring has a
   # white center; a run dot and an unknown diamond have distinct colors.
   target={"red":(255,255,255), "yellow":(180,116,10), "green":(9,132,86)}[color]
   for im in (a,b):
    fur=im.getpixel((size//2,round(size*0.46)))
    assert fur[2]>fur[0]+35 and fur[3]==255,(color,size,fur)
    center=im.getpixel((int(size*36/46),)*2)
    assert max(abs(x-y) for x,y in zip(center,target))<24 and center[3]>=250,(color,size,center,target)
    if color=="red":
     pixels=(im.getpixel((x,y)) for x in range(size//2,size) for y in range(size//2,size))
     assert any(r>g+100 and r>b+100 and alpha>160 for r,g,b,alpha in pixels),(size,"missing red ring")
   if color=="green":
    badge=(9,132,86,255)
    assert sum(b.getpixel((x,y))==badge for x in range(size) for y in range(size))>=8
    if size==32: assert b.getpixel((25,25))==badge
   if size==32:
    assert (out/f'js-{color}-{size}.png').read_bytes()==(root/f'companion/assets/tray-icon-{color}.png').read_bytes()
 print(f'PASS: Swift/JS 18 combinations, silhouette IoU >= {minimum:.3f}; state color, dimensions, transparency verified.')
