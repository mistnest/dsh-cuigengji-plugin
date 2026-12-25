import {imageGalleryKey} from './image-types.ts';
import type {BookReads, Row} from '../operations/record-reader.ts';

type ImageReads = Pick<BookReads, 'memoryIndex' | 'board' | 'imageIndex' | 'imageGallery'>;

export async function loadCardImages(action: string, args: Row, read: ImageReads) {
  await read.memoryIndex();
  await read.board();
  await read.imageIndex();
  if (action !== 'image.list' && ['memory', 'planning'].includes(args.kind) && typeof args.nodeId === 'string') {
    await read.imageGallery(imageGalleryKey(args.kind, args.nodeId));
  }
}

export async function loadCanvasImages(action: string, args: Row, read: Pick<ImageReads, 'imageIndex' | 'imageGallery'>, agent = false) {
  const placing = agent && (
    (action === 'graph.create' && args.position === undefined) ||
    (['graph.continue','planning.continue'].includes(action) && args.value?.position === undefined) ||
    (action === 'planning.apply' && Array.isArray(args.operations) &&
      args.operations.some(op => (op?.op ?? op?.action) === 'node.create' && op.value?.position === undefined))
  );
  if (placing || ['planning.layout', 'planning.layout.get', 'graph.arrange', 'graph.layout.get'].includes(action)) {
    await read.imageIndex();
  }
  if (action === 'graph.duplicate') {
    await read.imageIndex();
    for (const member of Array.isArray(args.members) ? args.members : []) {
      if (typeof member?.id === 'string') await read.imageGallery(imageGalleryKey('memory', member.id));
    }
  }
  if (action === 'planning.apply' && Array.isArray(args.imageCopies)) {
    await read.imageIndex();
    for (const copy of args.imageCopies) {
      if (typeof copy?.sourceId === 'string') await read.imageGallery(imageGalleryKey('planning', copy.sourceId));
    }
  }
}
