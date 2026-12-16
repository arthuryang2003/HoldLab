// The table is built at a fixed world scale so the grain stays aligned as the camera resizes.
export function createFelt(T) {
  const root = new T.Group();
  const canvas = document.createElement('canvas');
  canvas.width = 2048;
  canvas.height = 1434;
  const c = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  const light = c.createRadialGradient(w * .43, h * .42, 30, w * .5, h * .53, w * .57);
  light.addColorStop(0, '#284b69');
  light.addColorStop(.42, '#1c3a59');
  light.addColorStop(.75, '#142945');
  light.addColorStop(1, '#101b34');
  c.fillStyle = light;
  c.fillRect(0, 0, w, h);

  // Deterministic fiber grain baked into the texture.
  const image = c.getImageData(0, 0, w, h);
  let seed = 719;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
      const fiber = (seed >>> 28) * .53 - 4 + ((x + y * 2) % 5 === 0 ? 2 : 0);
      const i = (y * w + x) * 4;
      for (let channel = 0; channel < 3; channel++) image.data[i + channel] += fiber;
    }
  }
  c.putImageData(image, 0, 0);

  const px = x => (x / 20 + .5) * w;
  const py = z => (z / 14 + .5) * h;
  function engravedPath(points, stroke, width, lift = 0) {
    c.beginPath();
    points.forEach(([x, z], index) => c[index ? 'lineTo' : 'moveTo'](px(x), py(z) + lift));
    c.strokeStyle = stroke;
    c.lineWidth = width;
    c.stroke();
  }
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const corner = d => [[sx * (2.65 + d), sz * (3.16 + d)],
      [sx * (3.65 + d), sz * (3.16 + d)], [sx * (4.14 + d), sz * (2.67 + d)],
      [sx * (4.14 + d), sz * (1.63 + d)]];
    engravedPath(corner(0), '#091627a0', 3, 1.4);
    engravedPath(corner(0), '#b891585c', 1.7);
    engravedPath(corner(.095), '#a7825140', 1.3);
    for (let index = 0; index < 4; index++) {
      const offset = index * .173;
      const zigzag = [[sx * (3.43 + offset), sz * 2.98], [sx * (3.65 + offset), sz * 2.76],
        [sx * (3.65 + offset), sz * 2.58], [sx * (3.79 + offset), sz * 2.44]];
      engravedPath(zigzag, '#83aeb323', 1.35);
    }
  }
  for (const sx of [-1, 1]) {
    engravedPath([[sx * 4.30, -6.95], [sx * 4.30, 6.95]], '#080e1dbd', 7);
    engravedPath([[sx * 4.26, -6.95], [sx * 4.26, 6.95]], '#98724c74', 2);
  }
  // Inlaid seams along the corners of the playing field.
  for (const x of [-1,1]) for (const z of [-1,1]) {
    const seam = [[.75*x,.75*z],[2.24*x,1.93*z],[2.51*x,1.93*z]];
    engravedPath(seam, '#101f3799', 2.8);
    engravedPath(seam, '#85b2ce33', 1.5, 2);
    engravedPath([[2.24*x,1.93*z],[2.24*x,2.11*z]], '#b5ccda40', 1.3);
    engravedPath([[2.34*x,2.03*z],[2.43*x,2.12*z],[2.52*x,2.03*z],[2.43*x,1.94*z],[2.34*x,2.03*z]], '#debc7550', 1.8);
  }
  const map = new T.CanvasTexture(canvas);
  map.colorSpace = T.SRGBColorSpace;
  map.anisotropy = 8;
  const felt = new T.Mesh(new T.PlaneGeometry(20, 14), new T.MeshBasicMaterial({ map, toneMapped: false }));
  felt.rotation.x = -Math.PI / 2;
  felt.position.y = 1.030;
  root.add(felt);

  const woods = ['#201d25', '#362a2c', '#473535', '#6c5140', '#9b744d'];
  const layers = [
    [.74, .23, 4.88, .897],
    [.60, .08, 4.75, .974],
    [.39, .014, 4.67, 1.020],
    [.026, .017, 4.46, 1.021],
    [.010, .010, 4.42, 1.023]
  ];
  for (let i = 0; i < layers.length; i++) {
    const [width, height, x, y] = layers[i];
    const geometry = new T.BoxGeometry(width, height, 14);
    const material = new T.MeshBasicMaterial({ color: woods[i], toneMapped: false });
    for (const side of [-1, 1]) {
      const strip = new T.Mesh(geometry, material);
      strip.position.set(side * x, y, 0);
      root.add(strip);
    }
  }
  return { root, close() {
    const geometries = new Set();
    const materials = new Set();
    root.traverse(node => {
      if (node.geometry) geometries.add(node.geometry);
      if (node.material) materials.add(node.material);
    });
    root.removeFromParent();
    root.clear();
    for (const geometry of geometries) geometry.dispose();
    for (const material of materials) material.dispose();
    map.dispose();
  }};
}
