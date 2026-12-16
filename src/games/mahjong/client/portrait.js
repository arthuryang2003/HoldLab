const species = {
  bear: ['#e4ac79', '#72423b', '#fff0cb', '#365a69'],
  shark: ['#8ad8df', '#356487', '#e9fcfa', '#a6545f'],
  lion: ['#ffda89', '#ab6633', '#fff2d0', '#4b667f'],
  shiba: ['#f6b66f', '#ac6150', '#fff2d4', '#885764'],
  fox: ['#ffb16b', '#a44831', '#ffebd0', '#426974'],
  rabbit: ['#eadbef', '#92688b', '#fff4fa', '#5b588b']
};

export function createPortrait(id) {
  const [light, shade, cream, robe] = species[id] ?? species.bear;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 192;
  const ctx = canvas.getContext('2d');
  const gradient = (top, bottom, end = 192) => {
    const fill = ctx.createLinearGradient(0, 0, 0, end);
    fill.addColorStop(0, top);
    fill.addColorStop(1, bottom);
    return fill;
  };
  const path = (shape, fill, stroke, width = 2) => {
    ctx.fillStyle = fill;
    const outline = new Path2D(shape);
    ctx.fill(outline);
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = width;
      ctx.stroke(outline);
    }
  };
  const oval = (x, y, rx, ry, fill, angle = 0) => {
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.ellipse(x, y, rx, ry, angle, 0, Math.PI * 2);
    ctx.fill();
  };

  ctx.fillStyle = gradient('#243e5a', '#101c35');
  ctx.fillRect(0, 0, 192, 192);
  oval(96, 89, 73, 73, gradient('#f8db97', '#977053'));
  oval(96, 89, 70, 70, gradient('#8c765d', '#3c3d4e'));
  for (let i = 0; i < 7; i++) {
    const x = 18 + i * 26;
    path(`M${x} 133q7 -10 12 0q-6 7 -12 0Z`, '#f1c47f55');
  }
  path('M23 192Q28 140 96 141Q164 140 169 192Z', gradient(robe, '#171f34'), '#191a29', 4);
  path('M56 148L95 176L135 148L128 171L95 189L63 171Z', '#d3a673', '#f0d1a1');
  const fur = gradient(light, shade, 215);
  if (id === 'shark') {
    path('M57 70Q58 38 89 15Q87 42 106 63Z', fur, shade, 3);
  } else if (id === 'fox' || id === 'shiba') {
    path('M37 100L39 32Q66 35 81 71M112 71Q126 35 153 32L155 100Z', fur, shade, 3);
    path('M47 73L47 43Q62 48 71 67ZM121 67Q130 48 145 43L145 74Z', gradient('#fdd3b2', shade));
  } else if (id === 'rabbit') {
    for (const [x, angle] of [[70, -.18], [118, .20]]) {
      oval(x, 54, 17, 39, shade, angle);
      oval(x, 52, 15, 37, fur, angle);
      oval(x, 48, 8, 28, '#e5a6b8', angle);
    }
  } else {
    if (id === 'lion') {
      for (let i = 0; i < 11; i++) {
        const angle = i * Math.PI * 2 / 11;
        oval(96 + Math.cos(angle) * 45, 106 + Math.sin(angle) * 39, 26, 22, gradient('#e7944c', shade), angle);
      }
    }
    for (const x of [47, 145]) {
      oval(x, 69, 22, 21, fur);
      oval(x, 70, 13, 12, gradient('#efad99', shade));
    }
  }

  const cheeks = id === 'fox' || id === 'shiba';
  const head = cheeks
    ? 'M96 58Q141 56 151 106L162 126Q145 151 96 154Q47 151 30 126L41 106Q51 56 96 58Z'
    : 'M96 56Q148 54 156 103Q163 154 96 156Q30 154 36 103Q45 54 96 56Z';
  path(head, fur, shade, 2);
  path('M53 118Q62 89 96 110Q130 89 139 118Q133 145 96 147Q59 145 53 118Z', cream);
  for (const x of [71, 121]) {
    oval(x, 103, 9, 13, '#262137', x === 71 ? -.10 : .10);
    oval(x - 2, 99, 3.3, 4, '#fff7e7');
    oval(x + 3, 109, 2, 2, '#b47c63');
    oval(x < 96 ? x - 14 : x + 14, 119, 10, 5, '#e7837955');
  }
  path('M88 115Q96 111 104 115Q103 121 96 124Q89 121 88 115Z', '#493042');
  path('M85 128Q91 133 96 127Q101 133 107 128Q102 137 96 130Q90 137 85 128Z', '#684455');
  if (id === 'shark') path('M90 130L94 130L92 135ZM98 130L102 130L100 135Z', '#fff8e9');
  path('M8 8H35L31 10H13L10 13V31L8 35ZM184 184H157L161 182H179L182 179V161L184 157Z', '#ebc58b');
  return canvas;
}
