import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  createDeck,
  shuffle,
  evaluate,
  bestHandName,
  compareHands,
  cardLabel,
  equityMonteCarlo,
} = require('../js/engine.js');

// Shorthand: hand('As Kd Tc 9h 2c') -> [{r:14,s:'s'}, ...]
const RANK_CHARS = { T: 10, J: 11, Q: 12, K: 13, A: 14 };
function hand(text) {
  return text.trim().split(/\s+/).map((token) => {
    const rankChar = token.slice(0, -1);
    const suit = token.slice(-1);
    const r = RANK_CHARS[rankChar] ?? Number(rankChar);
    return { r, s: suit };
  });
}

// Small deterministic PRNG so shuffle/equity tests never flake.
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('createDeck makes 52 unique cards, shuffle preserves the deck', () => {
  const deck = createDeck();
  assert.equal(deck.length, 52);
  assert.equal(new Set(deck.map((c) => `${c.r}${c.s}`)).size, 52);
  for (const card of deck) {
    assert.ok(card.r >= 2 && card.r <= 14);
    assert.ok(['s', 'h', 'd', 'c'].includes(card.s));
  }

  const shuffled = shuffle(createDeck(), mulberry32(42));
  assert.equal(shuffled.length, 52);
  assert.deepEqual(
    shuffled.map((c) => `${c.r}${c.s}`).sort(),
    deck.map((c) => `${c.r}${c.s}`).sort(),
  );
  // Same seed, same order.
  assert.deepEqual(shuffle(createDeck(), mulberry32(42)), shuffled);
});

test('cardLabel renders rank and suit symbol', () => {
  assert.equal(cardLabel({ r: 14, s: 's' }), 'A♠');
  assert.equal(cardLabel({ r: 13, s: 'h' }), 'K♥');
  assert.equal(cardLabel({ r: 10, s: 'd' }), '10♦');
  assert.equal(cardLabel({ r: 2, s: 'c' }), '2♣');
});

test('royal flush is category 8 and beats a king-high straight flush', () => {
  const royal = evaluate(hand('As Ks Qs Js Ts 2c 3d'));
  assert.equal(royal.category, 8);
  assert.equal(royal.name, 'Royal Flush');
  assert.equal(bestHandName(hand('As Ks Qs Js Ts')), 'Royal Flush');

  assert.equal(
    compareHands(hand('As Ks Qs Js Ts'), hand('Kh Qh Jh Th 9h')),
    1,
  );
  // ...and beats four aces.
  assert.equal(
    compareHands(hand('As Ks Qs Js Ts'), hand('Ac Ad Ah As Kc')),
    1,
  );
});

test('straight flush is ranked by its high card', () => {
  const nineHigh = evaluate(hand('9h 8h 7h 6h 5h'));
  assert.equal(nineHigh.category, 8);
  assert.equal(nineHigh.name, 'Straight Flush');
  assert.equal(
    compareHands(hand('9h 8h 7h 6h 5h'), hand('8s 7s 6s 5s 4s')),
    1,
  );
});

test('wheel A-2-3-4-5 is a five-high straight', () => {
  const wheel = evaluate(hand('As 2d 3c 4h 5s'));
  assert.equal(wheel.category, 4);
  assert.equal(wheel.name, 'Straight');

  // Loses to a six-high straight, beats three of a kind.
  assert.equal(compareHands(hand('As 2d 3c 4h 5s'), hand('6c 5d 4h 3s 2c')), -1);
  assert.equal(compareHands(hand('As 2d 3c 4h 5s'), hand('Ac Ad Ah Ks Qc')), 1);

  // Found inside seven cards even with a pair of aces present.
  const sevenCardWheel = evaluate(hand('As Ad 2c 3h 4s 5d Kc'));
  assert.equal(sevenCardWheel.category, 4);
  assert.equal(sevenCardWheel.score, wheel.score);

  // Steel wheel: straight flush, still five-high.
  const steelWheel = evaluate(hand('Ah 2h 3h 4h 5h'));
  assert.equal(steelWheel.category, 8);
  assert.equal(steelWheel.name, 'Straight Flush');
  assert.equal(compareHands(hand('Ah 2h 3h 4h 5h'), hand('6s 5s 4s 3s 2s')), -1);
});

test('full house tiebreak: trip rank first, then pair rank', () => {
  assert.equal(evaluate(hand('As Ad Ah 2c 2d')).category, 6);
  assert.equal(evaluate(hand('As Ad Ah 2c 2d')).name, 'Full House');

  // Aces full of twos beats kings full of aces: trips decide.
  assert.equal(
    compareHands(hand('As Ad Ah 2c 2d'), hand('Ks Kd Kh Ac As')),
    1,
  );
  // Same trips: the pair decides.
  assert.equal(
    compareHands(hand('As Ad Ah Kc Kd'), hand('Ac Ad Ah Qc Qd')),
    1,
  );
  // Two trips in seven cards: higher trip is the trips, lower is the pair.
  const twoTrips = evaluate(hand('As Ad Ah Ks Kd Kh 2c'));
  assert.equal(twoTrips.category, 6);
  assert.equal(twoTrips.score, evaluate(hand('As Ad Ah Ks Kd')).score);
});

test('flush is ranked by descending cards', () => {
  const aceFlush = evaluate(hand('As Qs 9s 5s 3s'));
  assert.equal(aceFlush.category, 5);
  assert.equal(aceFlush.name, 'Flush');

  assert.equal(compareHands(hand('As Qs 9s 5s 3s'), hand('Kh Qh 9h 5h 3h')), 1);
  // Same ace, second card decides.
  assert.equal(compareHands(hand('As Qs 9s 5s 3s'), hand('Ad Jd 9d 5d 3d')), 1);
  // A flush beats a straight but loses to a full house.
  assert.equal(compareHands(hand('As Qs 9s 5s 3s'), hand('9c 8d 7h 6s 5c')), 1);
  assert.equal(compareHands(hand('As Qs 9s 5s 3s'), hand('2s 2d 2h 3c 3d')), -1);
  // Best five of seven suited cards are used.
  assert.equal(
    evaluate(hand('As Qs 9s 5s 3s 2s Kd')).score,
    aceFlush.score,
  );
});

test('kickers decide pairs, two pair, quads and high card', () => {
  // Pair of aces, king kicker over queen kicker.
  assert.equal(compareHands(hand('As Ad Kc 9h 5s'), hand('Ac Ah Qd 9s 5c')), 1);
  // Two pair: higher top pair, then second pair, then kicker.
  assert.equal(compareHands(hand('As Ad Kc Kh 5s'), hand('Ac Ah Qd Qs Kc')), 1);
  assert.equal(compareHands(hand('As Ad Kc Kh Qs'), hand('Ac Ah Kd Ks Js')), 1);
  // Four of a kind: quad rank, then kicker.
  assert.equal(compareHands(hand('9s 9d 9h 9c As'), hand('9s 9d 9h 9c Ks')), 1);
  assert.equal(compareHands(hand('Ts Td Th Tc 2s'), hand('9s 9d 9h 9c As')), 1);
  // High card runs down the ranks.
  assert.equal(compareHands(hand('As Qd 9c 5h 3s'), hand('Ad Jc 9h 5s 3c')), 1);
  assert.equal(evaluate(hand('As Qd 9c 5h 3s')).category, 0);
});

test('categories order weakest to strongest', () => {
  const weakestToStrongest = [
    'As Qd 9c 5h 3s', // high card
    'As Ad Kc 9h 5s', // pair
    'As Ad Kc Kh 5s', // two pair
    'As Ad Ah Kc 5s', // three of a kind
    '9s 8d 7c 6h 5s', // straight
    'As Qs 9s 5s 3s', // flush
    'As Ad Ah Kc Kd', // full house
    'As Ad Ah Ac Ks', // four of a kind
    '9s 8s 7s 6s 5s', // straight flush
  ].map((text) => evaluate(hand(text)));

  weakestToStrongest.forEach((result, category) => {
    assert.equal(result.category, category);
    if (category > 0) {
      assert.ok(result.score > weakestToStrongest[category - 1].score);
    }
  });
});

test('identical strength in different suits splits the pot', () => {
  assert.equal(compareHands(hand('As Ad Kc 9h 5s'), hand('Ac Ah Kd 9s 5c')), 0);
  assert.equal(compareHands(hand('As Ks Qs Js Ts'), hand('Ah Kh Qh Jh Th')), 0);

  // The board plays: both players' hole cards are irrelevant.
  const board = hand('As Ks Qs Js Ts');
  assert.equal(
    compareHands([...hand('2c 3d'), ...board], [...hand('4h 5c'), ...board]),
    0,
  );
  // A straight on the board splits against unpaired hole cards.
  const straightBoard = hand('9s 8d 7c 6h 5s');
  assert.equal(
    compareHands([...hand('2c 2d'), ...straightBoard], [...hand('Ac Kd'), ...straightBoard]),
    0,
  );
});

test('evaluate accepts 5, 6 and 7 cards and rejects bad input', () => {
  assert.equal(evaluate(hand('As Ad Kc 9h 5s')).name, 'Pair');
  assert.equal(evaluate(hand('As Ad Kc 9h 5s 3c')).name, 'Pair');
  assert.equal(evaluate(hand('As Ad Kc 9h 5s 3c 2d')).name, 'Pair');
  assert.throws(() => evaluate(hand('As Ad Kc 9h')), RangeError);
  assert.throws(() => evaluate(hand('As Ad Kc 9h 5s 3c 2d 7h')), RangeError);
  assert.throws(() => evaluate(hand('As As Kc 9h 5s')), TypeError);
  assert.throws(() => evaluate([{ r: 15, s: 's' }, ...hand('Ad Kc 9h 5s')]), TypeError);
});

test('equityMonteCarlo: made royal always wins, royal board always splits', () => {
  // Hero holds the royal flush; no opponent hand can tie it.
  assert.equal(
    equityMonteCarlo(hand('As Ks'), hand('Qs Js Ts 2c 3d'), 1, 200, mulberry32(7)),
    1,
  );
  // Royal flush on the board: everyone plays the board, half the pot each.
  assert.equal(
    equityMonteCarlo(hand('2c 3d'), hand('As Ks Qs Js Ts'), 1, 200, mulberry32(7)),
    0.5,
  );
  // Against three opponents the same board gives a quarter share.
  assert.equal(
    equityMonteCarlo(hand('2c 3d'), hand('As Ks Qs Js Ts'), 3, 200, mulberry32(7)),
    0.25,
  );
});

test('equityMonteCarlo: pocket aces are a strong favourite heads-up', () => {
  const equity = equityMonteCarlo(hand('As Ad'), [], 1, 2000, mulberry32(1234));
  assert.ok(equity > 0.75 && equity < 0.92, `aces equity ${equity}`);
  // More opponents, less equity.
  const multiway = equityMonteCarlo(hand('As Ad'), [], 5, 2000, mulberry32(1234));
  assert.ok(multiway < equity, `multiway ${multiway} vs heads-up ${equity}`);
  assert.ok(multiway >= 0 && multiway <= 1);
});

test('equityMonteCarlo rejects impossible spots', () => {
  assert.throws(() => equityMonteCarlo(hand('As'), [], 1, 10), RangeError);
  assert.throws(() => equityMonteCarlo(hand('As Ad'), hand('Ks Qs'), 1, 10), RangeError);
  assert.throws(() => equityMonteCarlo(hand('As Ad'), hand('As Qs Js'), 1, 10), TypeError);
  assert.throws(() => equityMonteCarlo(hand('As Ad'), [], 0, 10), RangeError);
});
