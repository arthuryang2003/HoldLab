import { tileArt, tileName } from './mahjongTable3d.js';

export const yaku = `立直|1|0|门清听牌后宣告，支付 1,000 点供托，之后原则上摸切。
一发|1|0|立直后到自己下一次摸牌为止和牌，期间无人鸣牌或杠。
门前清自摸和|1|0|保持门清并自摸和牌。暗杠保留门清。
断幺九|1|1|整手没有幺九牌和字牌。副露时需开启食断。|m234 p456 s678 m567 p22
平和|1|0|四组顺子、雀头不是役牌，且两面听。|m123 m456 p234 s67 s8 p22
一杯口|1|0|同一花色的相同顺子有两组。|m123 m123 p345 s456 z11
场风|1|1|与当前场风相同的风牌组成刻子或杠。|z111
自风|1|1|与自己座风相同的风牌组成刻子或杠。与场风相同时合计两番。|z222
三元牌|1|1|白、发、中各自的刻子或杠分别计一番。|z555 z666 z777
海底摸月|1|1|摸到牌墙最后一张可摸的牌并自摸。
河底捞鱼|1|1|荣和牌局中的最后一张弃牌。
岭上开花|1|1|杠后摸岭上牌并自摸和牌。
抢杠|1|1|荣和他人加杠的那张牌。
双立直|2|0|在第一巡自己的首次弃牌宣告立直，且此前无人鸣牌或杠。
三色同顺|2|1|万、筒、索各有一组数字相同的顺子。|m123 p123 s123 m456 z11
一气通贯|2|1|同一花色组成 123、456、789 三组顺子。|m123 m456 m789 p234 z22
混全带幺九|2|1|每组面子和雀头均含幺九牌或字牌，且同时有字牌和顺子。|m123 p789 z111 s999 z55
七对子|2|0|七组不同对子。同一牌的四张不能拆成两对。|m1133 p2255 s4477 z11
对对和|2|2|四组刻子或杠，加一对雀头。|m222 p555 s888 z777 z11
三暗刻|2|2|有三个暗刻或暗杠。荣和补成的刻子按明刻计算。|m333 p666 s999 z777 z11
三杠子|2|2|完成三个明杠或暗杠。|m1111 p4444 s7777 z555 z11
三色同刻|2|2|万、筒、索各有一组数字相同的刻子或杠。|m555 p555 s555 z111 z77
混老头|2|2|整手由幺九牌及字牌组成。|m111 p999 s111 z777 z11
小三元|2|2|两种三元牌为刻子或杠，第三种为雀头。|z555 z666 z77 m123 p456
混一色|3|2|整手只用一种数牌花色及字牌。|m123 m456 m789 z777 z11
纯全带幺九|3|2|每组面子和雀头均含幺九牌，没有字牌，且至少有一组顺子。|m123 p789 s123 m999 p11
二杯口|3|0|有两对相同顺子，每对可用不同花色。|m123 m123 p456 p456 z11
清一色|6|5|整手只用一种数牌花色。|m111 m234 m456 m789 m99
国士无双|役满|0|十三种幺九牌和字牌各一张，其中一种再有一张。|m19 p19 s19 z11234567
国士无双十三面|双倍役满|0|和牌前十三种幺九牌和字牌各一张，任一重复都可和。|m19 p19 s19 z1234567
四暗刻|役满|0|有四个暗刻或暗杠。双碰听时需要自摸。|m111 p444 s777 z555 z11
四暗刻单骑|双倍役满|0|已经有四个暗刻或暗杠，只等一张牌配成雀头，自摸或荣和均可。|m111 p444 s777 z555 z1
大三元|役满|役满|白、发、中都组成刻子或杠。|z555 z666 z777 m123 z11
小四喜|役满|役满|三种风牌组成刻子或杠，第四种风牌为雀头。|z111 z222 z333 z44 m123
大四喜|双倍役满|双倍役满|东南西北四种风牌都组成刻子或杠。|z111 z222 z333 z444 m22
字一色|役满|役满|整手均为字牌。|z111 z333 z555 z777 z22
绿一色|役满|役满|只用二、三、四、六、八索及发。|s234 s222 s666 s888 z66
清老头|役满|役满|整手均为数牌的一或九。|m111 p999 s111 s999 m99
四杠子|役满|役满|同一玩家完成四个明杠或暗杠，再配成雀头。|m1111 p3333 s5555 z7777 z11
九莲宝灯|役满|0|门清，同色数牌 1112345678999 加同色任一张。|m11123455678999
纯正九莲宝灯|双倍役满|0|和牌前已经是同色 1112345678999，九种同色数牌皆可和。|m1112345678999
天和|役满|0|庄家用配牌自摸和牌。
地和|役满|0|闲家首次摸牌即自摸和牌，且此前无人鸣牌或杠。`.split('\n').map(line => {
  const [name, closed, open, description, example = ''] = line.split('|');
  return { name, closed, open, description, example };
});

const groups = ['全部', '1 番', '2 番', '3 番以上', '役满'];
const groupFor = ({ closed }) => ({'1': '1 番', '2': '2 番', '3': '3 番以上', '6': '3 番以上'})[closed] || '役满';
const value = count => /^[0-9]+$/.test(count) ? count + ' 番' : count;
const eligibility = ({ name, closed, open }, config) => {
  if (open === '0' || (name === '断幺九' && config.open === false)) return '限门清';
  if (name === '断幺九') return '食断开启时可副露';
  return closed === open ? '副露同番' : '副露 ' + value(open);
};

function element(tag, className, content) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (content) el.textContent = content;
  return el;
}

function exampleTiles(pattern) {
  const row = element('div', 'yaku-tiles');
  row.setAttribute('aria-label', '组成示例');
  for (const part of pattern.split(' ')) {
    const group = element('span', 'yaku-meld');
    for (const rank of part.slice(1)) {
      const code = part[0] + rank;
      const art = tileArt(code);
      const tile = element('canvas', 'yaku-tile');
      tile.width = art.width;
      tile.height = art.height;
      tile.title = tileName(code);
      tile.setAttribute('role', 'img');
      tile.setAttribute('aria-label', tile.title);
      tile.getContext('2d').drawImage(art, 0, 0);
      group.append(tile);
    }
    row.append(group);
  }
  return row;
}

export function createYakuGuide(root) {
  const panel = element('dialog', 'yaku-guide');
  panel.setAttribute('aria-labelledby', 'mj-yaku-title');
  const header = element('header', 'yaku-heading');
  const title = element('h2', '', '日本麻将 · 役种一览');
  title.id = 'mj-yaku-title';
  const close = element('button', 'yaku-close', '关闭');
  close.autofocus = true;
  close.onclick = () => panel.close();
  header.append(title, close);
  const tools = element('div', 'yaku-tools');
  const filters = element('div', 'yaku-filters');
  filters.setAttribute('aria-label', '按番数筛选');
  const search = element('input');
  search.type = 'search';
  search.placeholder = '搜索役名或条件';
  search.setAttribute('aria-label', search.placeholder);
  tools.append(filters, search);
  const summary = element('p', 'yaku-summary', '和牌至少需要一役。宝牌、赤宝牌和里宝牌只增加番数，不能单独满足和牌条件。');
  const content = element('section', 'yaku-content');
  content.setAttribute('aria-label', '役种');
  panel.append(header, tools, summary, content);
  root.append(panel);

  let config = {};
  let selected = groups[0];
  const cards = new Map();

  function getCard(entry) {
    if (cards.has(entry)) return cards.get(entry);
    const article = element('article', 'yaku-card');
    const heading = element('div', 'yaku-card-heading');
    heading.append(element('h3', '', entry.name), element('strong', '', value(entry.closed)));
    const condition = element('span', 'yaku-condition');
    article.append(heading, condition, element('p', '', entry.description));
    if (entry.example) article.append(exampleTiles(entry.example));
    const card = {article, condition};
    cards.set(entry, card);
    return card;
  }

  const buttons = groups.map(group => {
    const button = element('button', '', group);
    button.onclick = () => { selected = group; render(); };
    return button;
  });
  filters.append(...buttons);

  function render() {
    buttons.forEach((button, index) => button.setAttribute('aria-pressed', String(groups[index] === selected)));
    const query = search.value.trim();
    const entries = yaku.filter(entry => {
      return (selected === '全部' || groupFor(entry) === selected)
        && [entry.name, entry.description, eligibility(entry, config)].some(text => text.includes(query));
    });
    const sections = new Map();
    for (const entry of entries) {
      const group = groupFor(entry);
      if (!sections.has(group)) {
        const section = element('section', 'yaku-group');
        const grid = element('div', 'yaku-grid');
        section.append(element('h3', 'yaku-group-title', group), grid);
        sections.set(group, {section, grid});
      }
      const { article, condition } = getCard(entry);
      condition.textContent = eligibility(entry, config);
      sections.get(group).grid.append(article);
    }
    content.replaceChildren(...Array.from(sections.values(), ({section}) => section));
    if (!entries.length) content.append(element('p', 'yaku-empty', '没有符合条件的役种'));
    content.scrollTop = 0;
  }

  search.addEventListener('input', render);

  return {
    open(nextConfig) {
      if (panel.open) return;
      config = nextConfig || {};
      search.value = '';
      selected = groups[0];
      render();
      panel.showModal();
    },
    close() { if (panel.open) panel.close(); },
    dispose() { if (panel.open) panel.close(); panel.remove(); }
  };
}
