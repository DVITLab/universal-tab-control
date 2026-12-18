// Pointer styles shared by the page overlay and the popup.
globalThis.UTC_CURSORS ??= (() => {
  // A stroke in the fill color rounds every corner; the wider white one behind it is the outline.
  const soft = (d) => (c) => `<g stroke-linejoin="round" stroke-linecap="round"><path d="${d}" fill="#fff" stroke="#fff" stroke-width="6"/><path d="${d}" fill="${c}" stroke="${c}" stroke-width="3"/></g>`;
  // tip: the point in the 24x24 drawing that sits on the click position
  const shapes = {
    arrow: { name: 'Arrow', tip: [3, 3], draw: soft('M4.4 4.4 19.6 9.9 12.6 12.6 9.9 19.6Z') },
    classic: { name: 'Classic', tip: [3.6, 2.4], draw: soft('M5 4v13.2l3.9-3.3 2.3 5.3 1.9-.8-2.3-5.3 5-.5Z') },
    drop: { name: 'Drop', tip: [3, 3], draw: soft('M4.5 4.5h7.2a7.2 7.2 0 1 1-7.2 7.2Z') },
    dot: { name: 'Dot', tip: [12, 12], draw: (c) => `<circle cx="12" cy="12" r="8" fill="${c}" stroke="#fff" stroke-width="2.2"/>` },
    ring: { name: 'Ring', tip: [12, 12], draw: (c) => `<circle cx="12" cy="12" r="8.5" fill="${c}" fill-opacity=".2" stroke="#fff" stroke-width="5.4"/><circle cx="12" cy="12" r="8.5" fill="none" stroke="${c}" stroke-width="3"/><circle cx="12" cy="12" r="2.4" fill="${c}"/>` },
  };
  const colors = { Blue: '#1f6feb', Purple: '#7c3aed', Pink: '#db2777', Red: '#dc2626', Orange: '#ea580c', Green: '#15803d', Graphite: '#27272a' };
  const base = { shape: 'arrow', color: colors.Blue, label: true };
  // Settings can come from the other device, so only known values get through.
  const clean = (v) => ({
    shape: Object.hasOwn(shapes, v?.shape) ? v.shape : base.shape,
    color: Object.values(colors).includes(v?.color) ? v.color : base.color,
    label: v?.label !== false,
  });
  const svg = ({ shape, color }, size = 26) =>
    `<svg width="${size}" height="${size}" viewBox="0 0 24 24" style="display:block;overflow:visible" aria-hidden="true">${shapes[shape].draw(color)}</svg>`;
  // Text color that stays readable on the label
  const ink = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => (parseInt(hex.slice(i, i + 2), 16) / 255) ** 2.2);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.2 ? '#1b1b1d' : '#fff';
  };
  return { shapes, colors, clean, svg, ink };
})();
