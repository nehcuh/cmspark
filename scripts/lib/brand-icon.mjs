// Same 46-unit artwork and badge coordinates as the standalone Swift Mini.
// The shapes carry the status independently of the red/green distinction.
const badges = {
  green: '<circle cx="36" cy="36" r="8" fill="#098456" stroke="#fff" stroke-width="2.4"/>',
  red: '<circle cx="36" cy="36" r="8" fill="#d33340" stroke="#fff" stroke-width="2.4"/><circle cx="36" cy="36" r="3.6" fill="#fff"/>',
  yellow: '<path d="M36 27L45 36L36 45L27 36Z" fill="#b4740a" stroke="#fff" stroke-width="2.4" stroke-linejoin="round"/>',
}

export function trayArtwork(artwork, scheme) {
  if (scheme === "template") {
    const head = artwork.match(/<path d="([^"]+)"/)?.[1]
    if (!head) throw new Error("Missing Mini outline")
    return `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 46 46"><path d="${head}"/></svg>`
  }
  if (!Object.hasOwn(badges, scheme) || !artwork.endsWith("</svg>")) throw new Error("Unknown Mini icon or state")
  return artwork.replace("</svg>", badges[scheme] + "</svg>")
}

export function encodeICO(images) {
  const header=Buffer.alloc(6+16*images.length);header.writeUInt16LE(1,2);header.writeUInt16LE(images.length,4)
  let offset=header.length
  images.forEach(({size,png},i)=>{const p=6+i*16;header[p]=size===256?0:size;header[p+1]=header[p];header.writeUInt16LE(1,p+4);header.writeUInt16LE(32,p+6);header.writeUInt32LE(png.length,p+8);header.writeUInt32LE(offset,p+12);offset+=png.length})
  return Buffer.concat([header,...images.map(i=>i.png)])
}
