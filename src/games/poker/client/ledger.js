(function(){
  'use strict';
  const byId=id=>document.getElementById(id);
  const createEl=(tag,cls,text)=>{const el=document.createElement(tag);el.className=cls;el.textContent=text;return el;};
  function renderLedger(view,walking,game) {
    byId('floating-ranks').hidden = !view || game !== 'poker' || (walking && !view.sng && !view.seats?.some(Boolean));
    byId('rank-grip').querySelector('strong').textContent=view?.sng?'比赛排名':'买入与盈亏';
    byId('floating-ranks').setAttribute('aria-label',view?.sng?'比赛排名':'买入与盈亏');
    byId('rank-list').classList.toggle('cash-ledger',!view?.sng);
    if (view?.sng) {
      const ordered = [...view.sng.rows].sort((a, b) => Number(a.out) - Number(b.out) ||
        ((a.rank ?? Infinity) - (b.rank ?? Infinity)) || b.stack - a.stack || a.seatIndex - b.seatIndex);
      const rows = ordered.map((entry, index) => {
        const row = createEl('li', 'ledger-row sng-ranking-row');
        row.classList.toggle('is-self', entry.isSelf);
        row.classList.toggle('is-out', entry.out);
        const rank = entry.rank ?? index + 1;
        row.append(
          createEl('span', 'sng-rank', String(rank)),
          createEl('strong', 'ledger-name', entry.nickname + (entry.isSelf ? '（你）' : '')),
          createEl('span', 'ledger-buy-in', `买入 ${entry.entriesUsed} / ${view.config.sng.entries}`),
          createEl('span', 'ledger-stack', entry.rank === 1 && view.sng.phase === 'finished' ? '冠军'
            : entry.out ? '已出局' : `筹码 ${entry.stack}`)
        );
        return row;
      });
      byId('rank-list').replaceChildren(...rows);
      return;
    }
    const rows = (view?.seats || []).filter(seat => seat && !Number.isInteger(seat.movedToSeat)).map((seat) => {
      const count = (seat.rebuyCount || 0) + 1;
      const total = seat.totalBuyIn ?? view.config?.startingStack ?? seat.stack;
      const profit = seat.netProfit ?? seat.stack - total;
      const profitClass = profit > 0 ? 'pos' : profit < 0 ? 'neg' : 'zero';
      const row = createEl('li', 'ledger-row');
      row.append(
        createEl('strong', 'ledger-name', seat.nickname || `座位 ${seat.seatIndex + 1}`),
        createEl('span', 'ledger-buy-in', `买入 ${total}（×${count}）`),
        createEl('span', 'ledger-stack', `筹码 ${seat.stack}`),
        createEl('span', `ledger-profit ${profitClass}`, profit > 0 ? `+${profit}` : String(profit))
      );
      return row;
    });
    byId('rank-list').replaceChildren(...rows);
  }

  window.HoldLabPokerLedger={render:renderLedger};
})();
