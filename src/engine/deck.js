'use strict';

const crypto = require('crypto');

const RANKS = '23456789TJQKA';
const SUITS = 'shdc';

/** Returns a fresh ordered 52-card deck, e.g. ['2s','2h',...,'Ac']. */
function createDeck() {
  const deck = [];
  for (const r of RANKS) {
    for (const s of SUITS) deck.push(r + s);
  }
  return deck;
}

/** In-place Fisher–Yates shuffle using crypto.randomInt. Returns the array. */
function shuffle(cards) {
  for (let i = cards.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    const tmp = cards[i];
    cards[i] = cards[j];
    cards[j] = tmp;
  }
  return cards;
}

function createShuffledDeck() {
  return shuffle(createDeck());
}

/**
 * Test helper: builds a full 52-card deck whose first cards are `topCards`
 * (in order), followed by the remaining cards in canonical order.
 */
function stackedDeck(topCards) {
  const seen = new Set();
  for (const c of topCards) {
    if (!isValidCard(c)) throw new Error(`无效牌面: ${c}`);
    if (seen.has(c)) throw new Error(`重复牌: ${c}`);
    seen.add(c);
  }
  return topCards.concat(createDeck().filter((c) => !seen.has(c)));
}

function isValidCard(card) {
  return typeof card === 'string' && card.length === 2 && RANKS.includes(card[0]) && SUITS.includes(card[1]);
}

module.exports = { RANKS, SUITS, createDeck, shuffle, createShuffledDeck, stackedDeck, isValidCard };
