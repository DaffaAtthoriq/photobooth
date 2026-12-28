/**
 * Zero-dependency PDF 1.4 generator that embeds one or more baseline JPEGs
 * directly via /DCTDecode at crisp 300 DPI physical dimensions.
 */
export function buildMultiPagePdfFromJpegs(pages, dpi = 300) {
  const enc = new TextEncoder();
  const chunks = [];
  const offsets = [0]; // object 0
  let byteLength = 0;

  const pushBytes = (u8) => {
    chunks.push(u8);
    byteLength += u8.length;
  };
  const pushStr = (s) => pushBytes(enc.encode(s));

  pushStr("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");

  // Obj 1: Catalog
  offsets.push(byteLength);
  pushStr("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");

  // Each page uses 3 objects starting at object 3: Page (3+3i), Image (4+3i), Content (5+3i)
  const kidRefs = pages.map((_, i) => `${3 + i * 3} 0 R`).join(" ");

  // Obj 2: Pages
  offsets.push(byteLength);
  pushStr(`2 0 obj\n<< /Type /Pages /Kids [${kidRefs}] /Count ${pages.length} >>\nendobj\n`);

  pages.forEach((page, i) => {
    const pageObj = 3 + i * 3;
    const imgObj = pageObj + 1;
    const contentObj = pageObj + 2;
    const pageW = ((page.width / dpi) * 72).toFixed(2);
    const pageH = ((page.height / dpi) * 72).toFixed(2);

    // Page object
    offsets.push(byteLength);
    pushStr(
      `${pageObj} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] ` +
        `/Resources << /XObject << /Im0 ${imgObj} 0 R >> >> /Contents ${contentObj} 0 R >>\nendobj\n`
    );

    // Image XObject
    offsets.push(byteLength);
    pushStr(
      `${imgObj} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.bytes.length} >>\nstream\n`
    );
    pushBytes(page.bytes);
    pushStr("\nendstream\nendobj\n");

    // Content stream
    const contentStream = `q\n${pageW} 0 0 ${pageH} 0 0 cm\n/Im0 Do\nQ\n`;
    const contentBytes = enc.encode(contentStream);
    offsets.push(byteLength);
    pushStr(`${contentObj} 0 obj\n<< /Length ${contentBytes.length} >>\nstream\n`);
    pushBytes(contentBytes);
    pushStr("endstream\nendobj\n");
  });

  const xrefOffset = byteLength;
  pushStr(`xref\n0 ${offsets.length}\n`);
  pushStr("0000000000 65535 f \n");
  for (let i = 1; i < offsets.length; i++) {
    pushStr(`${String(offsets[i]).padStart(10, "0")} 00000 n \n`);
  }

  pushStr(
    `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  );

  const out = new Uint8Array(byteLength);
  let cursor = 0;
  for (const c of chunks) {
    out.set(c, cursor);
    cursor += c.length;
  }
  return new Blob([out], { type: "application/pdf" });
}

export function buildPdfFromJpeg(jpegBytes, imgWidth, imgHeight, dpi = 300) {
  return buildMultiPagePdfFromJpegs([{ bytes: jpegBytes, width: imgWidth, height: imgHeight }], dpi);
}
