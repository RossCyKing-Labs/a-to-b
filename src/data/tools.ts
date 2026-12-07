/**
 * The tool set, in one place: the header dropdown, footer, homepage grid and
 * the "Related tools" block on each tool page all read from here.
 */
export interface Tool {
  label: string;
  href: string;
  /** Short line for menus. */
  blurb: string;
  /** Longer line for the homepage grid. */
  pitch: string;
  group: 'pdf' | 'image';
}

export const TOOLS: readonly Tool[] = [
  { label: 'Compress PDF', href: '/compress-pdf', blurb: 'Shrink a PDF to fit a limit', pitch: 'Get a PDF under 100 KB, 1 MB or any limit.', group: 'pdf' },
  { label: 'Compress image', href: '/compress-image', blurb: 'Smaller photos, same look', pitch: 'Shrink photos, or fit them under 200 KB.', group: 'image' },
  { label: 'Convert image', href: '/image', blurb: 'HEIC · JPG · PNG · WebP', pitch: 'iPhone HEIC to JPG, plus JPG, PNG and WebP.', group: 'image' },
  { label: 'Merge PDFs', href: '/merge-pdf', blurb: 'Several files → one', pitch: 'Combine several PDFs into one.', group: 'pdf' },
  { label: 'Reorder pages', href: '/reorder-pdf', blurb: 'Rearrange or remove pages', pitch: 'Put pages in order, or remove some.', group: 'pdf' },
  { label: 'Split PDF', href: '/split-pdf', blurb: 'Pull out the pages you need', pitch: 'Pull out the pages you need.', group: 'pdf' },
  { label: 'JPG → PDF', href: '/jpg-to-pdf', blurb: 'Photos into one document', pitch: 'Turn photos into one document.', group: 'pdf' },
  { label: 'PDF → JPG', href: '/pdf-to-jpg', blurb: 'Every page as an image', pitch: 'Save every page as an image.', group: 'pdf' },
  { label: 'Rotate PDF', href: '/rotate-pdf', blurb: 'Fix sideways scans', pitch: 'Fix sideways scans.', group: 'pdf' },
];

/** Up to `n` other tools for a page: same group first, then the rest. */
export function relatedTools(href: string, n = 4): Tool[] {
  const self = TOOLS.find((t) => t.href === href);
  const others = TOOLS.filter((t) => t.href !== href);
  if (!self) return others.slice(0, n);
  const same = others.filter((t) => t.group === self.group);
  const rest = others.filter((t) => t.group !== self.group);
  return [...same, ...rest].slice(0, n);
}
