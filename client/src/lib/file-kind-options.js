import { FILE_KINDS, kindsSentence } from '../../../src/domain/file-types.js';

/*
 * The kinds of file a teacher can take, as the choices in one box
 * (components/PickMenu.jsx) - each with a line saying what it covers -
 * and what that box says for those ticked.
 */

const COVERS = {
  pdf: '.pdf',
  word: '.docx, .doc',
  powerpoint: '.pptx, .ppt',
  excel: '.xlsx, .xls',
  pictures: 'Photos and screenshots: .jpg, .png, .heic',
  text: 'Notes and code: .txt, .py, .java, .csv…',
  zip: 'A folder of files, zipped'
};

export const FILE_KIND_OPTIONS = FILE_KINDS.map((kind) => ({ value: kind.id, title: kind.label, description: COVERS[kind.id] }));

/** "PDF and pictures", or "All file types" with every one ticked. */
export function kindsSummary(kinds) {
  if (kinds.length >= FILE_KINDS.length) return 'All file types';
  const sentence = kindsSentence(kinds);
  return sentence ? sentence[0].toUpperCase() + sentence.slice(1) : 'None chosen';
}
