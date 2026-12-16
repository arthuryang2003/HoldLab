// The club already owns the room, table, renderer, and render loop. This
// adapter only connects the interactive hand overlay to that existing table.
export function makeImmersiveScene(mount, { clubScene } = {}) {
  mount.dataset.renderer = 'club';
  return {
    highlight(code) { clubScene?.highlightMahjong?.(code); },
    presentation() { return clubScene?.getClubPresentation?.() ?? null; },
    close() {
      clubScene?.highlightMahjong?.(null);
      delete mount.dataset.renderer;
    }
  };
}
