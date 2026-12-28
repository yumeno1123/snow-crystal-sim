import { STAMP_SVG_SHAPES } from './stamps.js?v=20261228-34';

const SVG_NS = 'http://www.w3.org/2000/svg';

function createSvgEl(doc, tag, attrs) {
  const el = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  return el;
}

function hexPolygonPoints(cx, cy, r) {
  const pts = [];
  for (let i = 0; i < 6; i++) {
    const rad = ((i * 60 - 90) * Math.PI) / 180;
    pts.push(`${(cx + r * Math.cos(rad)).toFixed(2)},${(cy + r * Math.sin(rad)).toFixed(2)}`);
  }
  return pts.join(' ');
}

function appendStampBranches(doc, svg, cx, cy, rad, cos, sin, shape) {
  if (!Array.isArray(shape.branchAt)) return;
  const bLen = shape.branchLen || 4;
  for (const d of shape.branchAt) {
    const bx = cx + d * cos;
    const by = cy + d * sin;
    for (const dir of [-1, 1]) {
      const bRad = rad + (dir * Math.PI) / 3;
      svg.appendChild(
        createSvgEl(doc, 'line', {
          x1: bx.toFixed(2),
          y1: by.toFixed(2),
          x2: (bx + bLen * Math.cos(bRad)).toFixed(2),
          y2: (by + bLen * Math.sin(bRad)).toFixed(2),
          stroke: 'currentColor',
          'stroke-width': 1.2,
          'stroke-linecap': 'round',
        })
      );
    }
  }
}

function appendStampSpokes(doc, svg, shape, cx, cy, strokeW) {
  const spokeLen = shape.tipHex ? 12.2 : 14.2;
  for (let i = 0; i < 6; i++) {
    const rad = ((i * 60 - 90) * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    svg.appendChild(
      createSvgEl(doc, 'line', {
        x1: cx,
        y1: cy,
        x2: (cx + spokeLen * cos).toFixed(2),
        y2: (cy + spokeLen * sin).toFixed(2),
        stroke: 'currentColor',
        'stroke-width': strokeW,
        'stroke-linecap': 'round',
      })
    );

    appendStampBranches(doc, svg, cx, cy, rad, cos, sin, shape);

    if (shape.tipHex) {
      svg.appendChild(
        createSvgEl(doc, 'polygon', {
          points: hexPolygonPoints(cx + 12.6 * cos, cy + 12.6 * sin, 2.5),
          fill: 'currentColor',
          'fill-opacity': 0.22,
          stroke: 'currentColor',
          'stroke-width': 1.1,
        })
      );
    }

    if (shape.tipDiamond) {
      svg.appendChild(
        createSvgEl(doc, 'circle', {
          cx: (cx + 11.4 * cos).toFixed(2),
          cy: (cy + 11.4 * sin).toFixed(2),
          r: 1.3,
          fill: 'currentColor',
        })
      );
    }
  }
}

export function createStampIconSvg(stampId, doc = document) {
  const shape = STAMP_SVG_SHAPES[stampId] || STAMP_SVG_SHAPES.dendrite;
  const cx = 18;
  const cy = 18;
  const svg = createSvgEl(doc, 'svg', {
    viewBox: '0 0 36 36',
    class: 'stamp-icon',
    'aria-hidden': 'true',
  });
  const strokeW = shape.thin ? 1.25 : 1.55;

  if (shape.orbit) {
    svg.appendChild(
      createSvgEl(doc, 'circle', {
        cx,
        cy,
        r: 14.4,
        fill: 'none',
        stroke: 'currentColor',
        'stroke-width': 1.1,
        'stroke-dasharray': '2.4 2.6',
        opacity: 0.72,
      })
    );
  }

  for (const rKey of ['hexR', 'innerHexR', 'coreHexR']) {
    const r = shape[rKey];
    if (r > 0) {
      svg.appendChild(
        createSvgEl(doc, 'polygon', {
          points: hexPolygonPoints(cx, cy, r),
          fill: rKey === 'coreHexR' ? 'currentColor' : 'none',
          'fill-opacity': rKey === 'coreHexR' ? 0.2 : 0,
          stroke: 'currentColor',
          'stroke-width': rKey === 'innerHexR' ? 1.15 : 1.4,
          'stroke-linejoin': 'round',
        })
      );
    }
  }

  if (shape.spokes) {
    appendStampSpokes(doc, svg, shape, cx, cy, strokeW);
  }

  if (shape.dotR) {
    svg.appendChild(
      createSvgEl(doc, 'circle', {
        cx,
        cy,
        r: shape.dotR,
        fill: 'currentColor',
      })
    );
  }

  return svg;
}
