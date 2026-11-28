import type { FileKind } from './transferState';

const SVG_NS = 'http://www.w3.org/2000/svg';

export type UiIconName =
  | 'send'
  | 'receive'
  | 'qr'
  | 'download'
  | 'history'
  | 'settings'
  | 'back'
  | 'copy'
  | 'plus'
  | 'trash'
  | 'close'
  | 'check'
  | 'shield'
  | 'wifi'
  | 'help'
  | 'home'
  | FileKind;

function makeSvgBase(size = 20): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  return svg;
}

function appendPath(svg: SVGSVGElement, d: string): void {
  const p = document.createElementNS(SVG_NS, 'path');
  p.setAttribute('d', d);
  svg.appendChild(p);
}

function appendRect(svg: SVGSVGElement, x: number, y: number, w: number, h: number, rx = 2): void {
  const r = document.createElementNS(SVG_NS, 'rect');
  r.setAttribute('x', String(x));
  r.setAttribute('y', String(y));
  r.setAttribute('width', String(w));
  r.setAttribute('height', String(h));
  r.setAttribute('rx', String(rx));
  svg.appendChild(r);
}

export function createUiIcon(name: UiIconName, size = 20): SVGSVGElement {
  const svg = makeSvgBase(size);
  switch (name) {
    case 'home':
      appendPath(svg, 'M3 10.5L12 3l9 7.5');
      appendPath(svg, 'M5 9.5V20h5v-5h4v5h5V9.5');
      break;
    case 'send':
      appendPath(svg, 'M22 2L11 13');
      appendPath(svg, 'M22 2l-7 20-4-9-9-4 20-7z');
      break;
    case 'receive':
      appendPath(svg, 'M12 3v12');
      appendPath(svg, 'M7 10l5 5 5-5');
      appendPath(svg, 'M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2');
      break;
    case 'qr':
      appendRect(svg, 3, 3, 7, 7, 1.5);
      appendRect(svg, 14, 3, 7, 7, 1.5);
      appendRect(svg, 3, 14, 7, 7, 1.5);
      appendPath(svg, 'M14 14h3v3h-3zM17 17h4v4h-4zM14 21h2');
      break;
    case 'download':
      appendPath(svg, 'M12 4v11');
      appendPath(svg, 'M8 11l4 4 4-4');
      appendPath(svg, 'M5 19h14');
      break;
    case 'history':
      appendPath(svg, 'M3 12a9 9 0 1 0 3-6.7L3 8');
      appendPath(svg, 'M3 3v5h5');
      appendPath(svg, 'M12 7v5l3 2');
      break;
    case 'settings':
      appendPath(svg, 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z');
      appendPath(
        svg,
        'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z'
      );
      break;
    case 'back':
      appendPath(svg, 'M19 12H5');
      appendPath(svg, 'M12 19l-7-7 7-7');
      break;
    case 'copy':
      appendRect(svg, 9, 9, 12, 12, 2);
      appendPath(svg, 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1');
      break;
    case 'plus':
      appendPath(svg, 'M12 5v14M5 12h14');
      break;
    case 'trash':
      appendPath(svg, 'M3 6h18');
      appendPath(svg, 'M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2');
      appendPath(svg, 'M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6');
      break;
    case 'close':
      appendPath(svg, 'M18 6L6 18M6 6l12 12');
      break;
    case 'check':
      appendPath(svg, 'M20 6L9 17l-5-5');
      break;
    case 'shield':
      appendPath(svg, 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z');
      appendPath(svg, 'M9 12l2 2 4-4');
      break;
    case 'wifi':
      appendPath(svg, 'M5 12.55a11 11 0 0 1 14 0');
      appendPath(svg, 'M8.53 16.11a6 6 0 0 1 6.95 0');
      appendPath(svg, 'M12 20h.01');
      break;
    case 'help':
      appendPath(svg, 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20z');
      appendPath(svg, 'M9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3');
      appendPath(svg, 'M12 17h.01');
      break;
    case 'image':
      appendRect(svg, 3, 3, 18, 18, 2);
      appendPath(svg, 'M8.5 10a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z');
      appendPath(svg, 'M21 15l-5-5L5 21');
      break;
    case 'video':
      appendRect(svg, 2, 5, 14, 14, 2);
      appendPath(svg, 'M16 10l6-3v10l-6-3z');
      break;
    case 'audio':
      appendPath(svg, 'M9 18V5l12-2v13');
      appendPath(svg, 'M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6z');
      appendPath(svg, 'M18 19a3 3 0 1 0 0-6 3 3 0 0 0 0 6z');
      break;
    case 'pdf':
    case 'doc':
      appendPath(svg, 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z');
      appendPath(svg, 'M14 2v6h6');
      appendPath(svg, 'M8 13h8M8 17h5');
      break;
    case 'archive':
      appendRect(svg, 3, 4, 18, 16, 2);
      appendPath(svg, 'M12 4v16M9 8h2M13 11h2M9 14h2');
      break;
    case 'code':
      appendPath(svg, 'M16 18l6-6-6-6M8 6l-6 6 6 6');
      break;
    case 'file':
    default:
      appendPath(svg, 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z');
      appendPath(svg, 'M14 2v6h6');
      break;
  }
  return svg;
}
