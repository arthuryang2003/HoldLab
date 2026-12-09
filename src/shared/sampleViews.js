(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./protocol'));
  } else {
    root.HoldLabSamples = factory(root.HoldLabProtocol);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (protocol) {
  'use strict';

  /**
   * Cross-module acceptance example (AGENTS.md), as seen by seat 1.
   * Blinds 10/20, stacks 2000. Seat 0 = button/SB, raised to 40.
   * Seat 1 = BB, streetBet 20, pot 60 (40 + 20), currentBet 40.
   * Raise range 60..2000. Choosing 80 previews "加注到 80，再投入 60";
   * the client submits { actionType: 'raise', targetStreetBet: 80 }.
   *
   * SeatView field contract:
   * - pot: all chips committed this hand, including current street bets.
   * - seats[i].holeCards: own cards, or revealed at showdown; otherwise null
   *   (hasCards tells whether a hidden hand exists).
   * - legalActions: null unless actingSeat === viewerSeat.
   * - settlement: null until hand_over; then { winners, pots, reason, showdown }.
   */
  const SAMPLE_RAISE_80_VIEW = {
    roomId: 'demo-room-01',
    roomCode: 'DEMO88',
    inviteAddress: '127.0.0.1:37890',
    config: { smallBlind: 10, bigBlind: 20, startingStack: 2000, maxSeats: 2 },
    handId: 1,
    phase: 'preflop',
    buttonSeat: 0,
    actingSeat: 1,
    pot: 60,
    currentBet: 40,
    minRaiseIncrement: 20,
    board: [],
    viewerSeat: 1,
    seats: [
      {
        seatIndex: 0,
        nickname: '房主',
        isHost: true,
        connected: true,
        stack: 1960,
        streetBet: 40,
        totalCommitted: 40,
        folded: false,
        allIn: false,
        isButton: true,
        hasCards: true,
        holeCards: null,
        lastAction: '加注到 40'
      },
      {
        seatIndex: 1,
        nickname: '好友',
        isHost: false,
        connected: true,
        stack: 1980,
        streetBet: 20,
        totalCommitted: 20,
        folded: false,
        allIn: false,
        isButton: false,
        hasCards: true,
        holeCards: ['8s', '7s'],
        lastAction: '大盲 20'
      }
    ],
    legalActions: {
      canFold: true,
      canCheck: false,
      canCall: true,
      callAmount: 20,
      canBet: false,
      canRaise: true,
      minTargetStreetBet: 60,
      maxTargetStreetBet: 2000,
      myStreetBet: 20,
      myStack: 1980,
      potOdds: protocol.computePotOdds(60, 20)
    },
    settlement: null,
    actionLog: [
      { seq: 1, handId: 1, street: 'preflop', seatIndex: 0, text: '房主 小盲 10' },
      { seq: 2, handId: 1, street: 'preflop', seatIndex: 1, text: '好友 大盲 20' },
      { seq: 3, handId: 1, street: 'preflop', seatIndex: 0, text: '房主 加注到 40（再投入 30）' }
    ]
  };

  return { SAMPLE_RAISE_80_VIEW };
});
