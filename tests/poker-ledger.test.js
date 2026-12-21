'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const protocol = require('../src/shared/protocol');

function mount() {
  function element() {
    return {
      children: [], classList: { toggle() {} }, setAttribute() {}, querySelector: element,
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; }
    };
  }
  const nodes = new Map();
  const getElementById = id => {
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id);
  };
  const window = { HoldLabProtocol: protocol };
  vm.runInNewContext(fs.readFileSync(require.resolve('../src/games/poker/client/ledger'), 'utf8'), {
    window, document: { getElementById, createElement: element }
  });
  return { render: window.HoldLabPokerLedger.render, panel: getElementById('floating-ranks'), list: getElementById('rank-list') };
}

test('walking and seated SNG rankings match, track stacks and never render hole cards', () => {
  const { render, panel, list } = mount();
  const view = {
    config: { sng: { entries: 1 } },
    seats: [{ holeCards: ['Ah', 'Ks'] }, { holeCards: ['Ts', '2d'] }],
    sng: { phase: 'running', rows: [
      { nickname: '出局者', seatIndex: 0, entriesUsed: 1, isSelf: true, out: true, rank: 3, stack: 0 },
      { nickname: '甲', seatIndex: 0, entriesUsed: 1, out: false, stack: 120 },
      { nickname: '乙', seatIndex: 1, entriesUsed: 1, out: false, stack: 80 }
    ] }
  };
  render(view, true, 'poker');
  assert.equal(panel.hidden, false);
  const names = () => list.children.map(row => row.children[1]);
  assert.equal(list.children[2].children[0].textContent, '3');
  assert.equal(names()[2].textContent, '出局者（你）');
  assert.equal(names()[2].children.length, 0, 'do not attach a new occupant’s cards to an eliminated row');
  assert.ok(names().every(name => !name.children.length));
  const walkingRows = JSON.stringify(list.children);
  render(view, false, 'poker');
  assert.equal(JSON.stringify(list.children), walkingRows);
  view.sng.rows[2].stack = 150;
  render(view, true, 'poker');
  assert.equal(names()[0].textContent, '乙');
  render(view, false, 'poker');
  assert.ok(names().every(name => !name.children.length));
  render(view, true, 'pool');
  assert.equal(panel.hidden, true);
});
