import { describe, expect, it } from 'vitest';
import { PDFDict, PDFDocument, PDFName, degrees } from 'pdf-lib';
import { reorderPdf } from '~/lib/pdfTools';
import { movePage, removePage } from '~/lib/pageOrder';
import { makeImagePdf } from '../helpers/pdfFixtures';

/** Three pages told apart by width (100, 200, 300 pt); page 2 rotated 90°. */
async function threePagePdf(): Promise<File> {
  const doc = await PDFDocument.create();
  for (const w of [100, 200, 300]) doc.addPage([w, 400]);
  doc.getPage(1).setRotation(degrees(90));
  return new File([(await doc.save()) as BlobPart], 'three.pdf', { type: 'application/pdf' });
}

async function widths(blob: Blob): Promise<number[]> {
  const doc = await PDFDocument.load(new Uint8Array(await blob.arrayBuffer()));
  return doc.getPages().map((p) => p.getWidth());
}

describe('reorderPdf', () => {
  it('writes pages in the requested order', async () => {
    const out = await reorderPdf(await threePagePdf(), [2, 0, 1]);
    expect(await widths(out)).toEqual([300, 100, 200]);
  });

  it('keeps each page’s own rotation', async () => {
    const out = await reorderPdf(await threePagePdf(), [1, 0, 2]);
    const doc = await PDFDocument.load(new Uint8Array(await out.arrayBuffer()));
    expect(doc.getPage(0).getRotation().angle).toBe(90);
    expect(doc.getPage(1).getRotation().angle).toBe(0);
  });

  it('drops pages left out of the order', async () => {
    const out = await reorderPdf(await threePagePdf(), [2, 0]);
    expect(await widths(out)).toEqual([300, 100]);
  });

  it('really removes a deleted page’s content from the file (privacy)', async () => {
    // Page 3 carries an embedded photo; after deleting it, its bytes must be gone.
    const doc = await PDFDocument.create();
    doc.addPage([100, 400]);
    doc.addPage([200, 400]);
    const img = await PDFDocument.load(await makeImagePdf(1));
    const [imgPage] = await doc.copyPages(img, [0]);
    doc.addPage(imgPage);
    const bytes = await doc.save();
    const input = new File([bytes as BlobPart], 'with-photo.pdf', { type: 'application/pdf' });

    const out = await reorderPdf(input, [0, 1]);
    expect(out.size).toBeLessThan(bytes.byteLength - 10_000);
  });

  it('does not drag a deleted page back in through a link pointing at it (privacy)', async () => {
    const doc = await PDFDocument.create();
    const [p1, , p3] = [doc.addPage([100, 400]), doc.addPage([200, 400]), doc.addPage([300, 400])];
    const ctx = doc.context;
    // Two links on page 1 that jump to page 3: a direct /Dest and a GoTo action.
    const destLink = ctx.obj({
      Type: 'Annot',
      Subtype: 'Link',
      Rect: [0, 0, 50, 50],
      Dest: [p3.ref, PDFName.of('Fit')],
    });
    const actionLink = ctx.obj({
      Type: 'Annot',
      Subtype: 'Link',
      Rect: [0, 60, 50, 110],
      A: { S: 'GoTo', D: [p3.ref, PDFName.of('Fit')] },
    });
    p1.node.set(PDFName.of('Annots'), ctx.obj([ctx.register(destLink), ctx.register(actionLink)]));
    const input = new File([(await doc.save()) as BlobPart], 'links.pdf', { type: 'application/pdf' });

    const out = await reorderPdf(input, [0, 1]);
    const res = await PDFDocument.load(new Uint8Array(await out.arrayBuffer()));
    const pageObjects = res.context
      .enumerateIndirectObjects()
      .filter(([, o]) => o instanceof PDFDict && o.get(PDFName.of('Type')) === PDFName.of('Page'));
    expect(pageObjects).toHaveLength(2);
    expect(await widths(out)).toEqual([100, 200]);
  });

  it('rejects an empty order, out-of-range and duplicate indices', async () => {
    const f = await threePagePdf();
    await expect(reorderPdf(f, [])).rejects.toThrow();
    await expect(reorderPdf(f, [0, 3])).rejects.toThrow();
    await expect(reorderPdf(f, [0, 0])).rejects.toThrow();
  });
});

describe('movePage / removePage', () => {
  it('moves an item to a new position', () => {
    expect(movePage([0, 1, 2, 3], 0, 2)).toEqual([1, 2, 0, 3]);
    expect(movePage([0, 1, 2, 3], 3, 0)).toEqual([3, 0, 1, 2]);
  });
  it('ignores out-of-range moves', () => {
    expect(movePage([0, 1, 2], 0, 5)).toEqual([0, 1, 2]);
    expect(movePage([0, 1, 2], -1, 1)).toEqual([0, 1, 2]);
  });
  it('removes the item at a position but never the last one', () => {
    expect(removePage([4, 5, 6], 1)).toEqual([4, 6]);
    expect(removePage([4], 0)).toEqual([4]);
  });
});
