// The marks beside Cursor in Buzz: a pointer, white with a dark outline so it
// reads on light and dark themes, alone beside each model, and with a "+"
// badge beside "Cursor (ACP)" in the Harness picker, so it reads as Cursor,
// extended, at 20 px.

/** A pointer arrow with its tip at (x, y), `s` units tall. */
const pointer = (x, y, s) => {
  const p = (dx, dy) => `${(x + dx * s).toFixed(2)} ${(y + dy * s).toFixed(2)}`;
  return `M${p(0, 0)} L${p(0, 1)} L${p(0.25, 0.75)} L${p(0.43, 1.11)} L${p(0.6, 1.03)} L${p(0.42, 0.68)} L${p(0.75, 0.68)} Z`;
};

/** The model mark: the pointer alone. */
export function modelMark() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <path d="${pointer(8, 3.5, 22)}" fill="#FFFFFF" stroke="#18181B" stroke-width="2.4" stroke-linejoin="round"/>
</svg>`;
}

/** The harness mark: the pointer, cut around a "+" badge. */
export function harnessMark() {
  const [bx, by, br] = [25.3, 25.3, 5.9];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">
  <defs>
    <mask id="ch-cut"><rect width="32" height="32" fill="#fff"/><circle cx="${bx}" cy="${by}" r="${br + 1.25}" fill="#000"/></mask>
  </defs>
  <path d="${pointer(5.5, 2.5, 22)}" fill="#FFFFFF" stroke="#18181B" stroke-width="2.4" stroke-linejoin="round" mask="url(#ch-cut)"/>
  <circle cx="${bx}" cy="${by}" r="${br}" fill="#18181B"/>
  <g transform="translate(${bx} ${by})"><path d="M0 -2.85 V2.85 M-2.85 0 H2.85" stroke="#FFFFFF" stroke-width="1.6" stroke-linecap="round"/></g>
</svg>`;
}
