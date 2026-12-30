/*
 * BlackBaron Hold'em — poker hand engine.
 *
 * Original implementation. Works in the browser (exposes window.BBEngine)
 * and in Node (module.exports).
 *
 * Card shape: { r: 2..14, s: 's' | 'h' | 'd' | 'c' }
 *   r is the rank (11 = Jack, 12 = Queen, 13 = King, 14 = Ace),
 *   s is the suit (spades, hearts, diamonds, clubs).
 *
 * Hand categories, weakest to strongest:
 *   0 High Card, 1 Pair, 2 Two Pair, 3 Three of a Kind, 4 Straight,
 *   5 Flush, 6 Full House, 7 Four of a Kind, 8 Straight Flush
 * A royal flush is the ace-high straight flush (category 8, its own name).
 */
(function (root, factory) {
  'use strict';
  var api = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.BBEngine = api;
  }
})(typeof window !== 'undefined' ? window : null, function () {
  'use strict';

  var SUITS = ['s', 'h', 'd', 'c'];
  var SUIT_SYMBOLS = { s: '♠', h: '♥', d: '♦', c: '♣' };
  var RANK_LABELS = {
    11: 'J', 12: 'Q', 13: 'K', 14: 'A'
  };
  var CATEGORY_NAMES = [
    'High Card',
    'Pair',
    'Two Pair',
    'Three of a Kind',
    'Straight',
    'Flush',
    'Full House',
    'Four of a Kind',
    'Straight Flush'
  ];

  // Tiebreakers are up to five ranks, each below 15, so packing them in
  // base 15 under the category yields a single comparable score:
  // a higher score always means a stronger hand, equal scores tie.
  var TIEBREAK_BASE = 15;
  var CATEGORY_WEIGHT = Math.pow(TIEBREAK_BASE, 5);

  function isValidCard(card) {
    return !!card &&
      Number.isInteger(card.r) && card.r >= 2 && card.r <= 14 &&
      SUITS.indexOf(card.s) !== -1;
  }

  function assertValidCards(cards, label) {
    if (!Array.isArray(cards)) {
      throw new TypeError(label + ' must be an array of cards');
    }
    var seen = {};
    for (var i = 0; i < cards.length; i++) {
      if (!isValidCard(cards[i])) {
        throw new TypeError(
          label + ' contains an invalid card at index ' + i +
          ': ' + JSON.stringify(cards[i])
        );
      }
      var key = cards[i].r + cards[i].s;
      if (seen[key]) {
        throw new TypeError(label + ' contains a duplicate card: ' + cardLabel(cards[i]));
      }
      seen[key] = true;
    }
  }

  function createDeck() {
    var deck = [];
    for (var si = 0; si < SUITS.length; si++) {
      for (var r = 2; r <= 14; r++) {
        deck.push({ r: r, s: SUITS[si] });
      }
    }
    return deck;
  }

  // Fisher-Yates shuffle, in place. rng() must return a number in [0, 1).
  function shuffle(deck, rng) {
    if (!Array.isArray(deck)) {
      throw new TypeError('shuffle expects an array');
    }
    var random = typeof rng === 'function' ? rng : Math.random;
    for (var i = deck.length - 1; i > 0; i--) {
      var j = Math.floor(random() * (i + 1));
      if (j < 0) j = 0;
      if (j > i) j = i;
      var tmp = deck[i];
      deck[i] = deck[j];
      deck[j] = tmp;
    }
    return deck;
  }

  function cardLabel(card) {
    if (!isValidCard(card)) {
      throw new TypeError('cardLabel expects a valid card, got: ' + JSON.stringify(card));
    }
    var rank = RANK_LABELS[card.r] || String(card.r);
    return rank + SUIT_SYMBOLS[card.s];
  }

  function packScore(category, tiebreakers) {
    var score = category * CATEGORY_WEIGHT;
    for (var i = 0; i < tiebreakers.length && i < 5; i++) {
      score += tiebreakers[i] * Math.pow(TIEBREAK_BASE, 4 - i);
    }
    return score;
  }

  // Evaluate exactly five cards.
  function evaluateFive(cards) {
    var ranks = cards.map(function (c) { return c.r; })
      .sort(function (a, b) { return b - a; });
    var isFlush = cards.every(function (c) { return c.s === cards[0].s; });

    // Group equal ranks, strongest group first: larger count wins,
    // then higher rank. The group ranks in this order are exactly the
    // tiebreaker sequence for every made-hand category (e.g. pair rank
    // then kickers descending; trip rank then pair rank for a full house).
    var counts = {};
    ranks.forEach(function (r) { counts[r] = (counts[r] || 0) + 1; });
    var groups = Object.keys(counts).map(function (r) {
      return { rank: Number(r), count: counts[r] };
    }).sort(function (a, b) {
      return (b.count - a.count) || (b.rank - a.rank);
    });
    var groupRanks = groups.map(function (g) { return g.rank; });

    // A straight needs five distinct ranks in sequence. The wheel
    // (A-2-3-4-5) is five-high, so the ace plays low there.
    var straightHigh = 0;
    if (groups.length === 5) {
      if (ranks[0] - ranks[4] === 4) {
        straightHigh = ranks[0];
      } else if (ranks[0] === 14 && ranks[1] === 5 && ranks[4] === 2) {
        straightHigh = 5;
      }
    }

    var category;
    var tiebreakers;
    if (straightHigh && isFlush) {
      category = 8;
      tiebreakers = [straightHigh];
    } else if (groups[0].count === 4) {
      category = 7;
      tiebreakers = groupRanks;
    } else if (groups[0].count === 3 && groups[1].count === 2) {
      category = 6;
      tiebreakers = groupRanks;
    } else if (isFlush) {
      category = 5;
      tiebreakers = ranks;
    } else if (straightHigh) {
      category = 4;
      tiebreakers = [straightHigh];
    } else if (groups[0].count === 3) {
      category = 3;
      tiebreakers = groupRanks;
    } else if (groups[0].count === 2 && groups[1].count === 2) {
      category = 2;
      tiebreakers = groupRanks;
    } else if (groups[0].count === 2) {
      category = 1;
      tiebreakers = groupRanks;
    } else {
      category = 0;
      tiebreakers = ranks;
    }

    var name = (category === 8 && straightHigh === 14)
      ? 'Royal Flush'
      : CATEGORY_NAMES[category];

    return {
      score: packScore(category, tiebreakers),
      name: name,
      category: category
    };
  }

  /*
   * Evaluate the best five-card hand contained in 5, 6 or 7 cards.
   * Checking every five-card subset (at most 21) keeps the wheel,
   * kickers and "two trips make a full house" cases correct by
   * construction. Returns { score, name, category }; higher score wins.
   */
  function evaluate(cards) {
    assertValidCards(cards, 'evaluate(cards)');
    if (cards.length < 5 || cards.length > 7) {
      throw new RangeError(
        'evaluate expects 5 to 7 cards, got ' + cards.length
      );
    }
    if (cards.length === 5) {
      return evaluateFive(cards);
    }
    var best = null;
    var n = cards.length;
    for (var a = 0; a < n - 4; a++) {
      for (var b = a + 1; b < n - 3; b++) {
        for (var c = b + 1; c < n - 2; c++) {
          for (var d = c + 1; d < n - 1; d++) {
            for (var e = d + 1; e < n; e++) {
              var result = evaluateFive(
                [cards[a], cards[b], cards[c], cards[d], cards[e]]
              );
              if (!best || result.score > best.score) {
                best = result;
              }
            }
          }
        }
      }
    }
    return best;
  }

  function bestHandName(cards) {
    return evaluate(cards).name;
  }

  /*
   * Compare two 5-to-7-card hands.
   * Returns 1 if a wins, -1 if b wins, 0 for a tie (split pot).
   */
  function compareHands(a, b) {
    var scoreA = evaluate(a).score;
    var scoreB = evaluate(b).score;
    if (scoreA > scoreB) return 1;
    if (scoreA < scoreB) return -1;
    return 0;
  }

  /*
   * Monte Carlo equity for a two-card hole hand against `opponents`
   * random hands, given a board of 0, 3, 4 or 5 cards.
   * Returns the expected share of the pot, 0..1: a sole win counts 1,
   * a k-way tie for best counts 1/k, a loss counts 0.
   */
  function equityMonteCarlo(hole, board, opponents, iters, rng) {
    var oppCount = opponents === undefined ? 1 : opponents;
    var iterations = iters === undefined ? 400 : iters;
    var random = typeof rng === 'function' ? rng : Math.random;

    assertValidCards(hole, 'equityMonteCarlo(hole)');
    assertValidCards(board, 'equityMonteCarlo(board)');
    if (hole.length !== 2) {
      throw new RangeError('equityMonteCarlo expects exactly 2 hole cards, got ' + hole.length);
    }
    if ([0, 3, 4, 5].indexOf(board.length) === -1) {
      throw new RangeError('equityMonteCarlo expects a board of 0, 3, 4 or 5 cards, got ' + board.length);
    }
    assertValidCards(hole.concat(board), 'equityMonteCarlo(hole + board)');
    if (!Number.isInteger(oppCount) || oppCount < 1) {
      throw new RangeError('equityMonteCarlo expects opponents >= 1, got ' + oppCount);
    }
    if (!Number.isInteger(iterations) || iterations < 1) {
      throw new RangeError('equityMonteCarlo expects iters >= 1, got ' + iterations);
    }

    var known = {};
    hole.concat(board).forEach(function (c) { known[c.r + c.s] = true; });
    var remaining = createDeck().filter(function (c) {
      return !known[c.r + c.s];
    });

    var boardNeeded = 5 - board.length;
    var cardsNeeded = boardNeeded + oppCount * 2;
    if (cardsNeeded > remaining.length) {
      throw new RangeError(
        'not enough cards left for ' + oppCount + ' opponents'
      );
    }

    var totalShare = 0;
    for (var iter = 0; iter < iterations; iter++) {
      // Partial Fisher-Yates: sample only the cards this trial needs.
      var pool = remaining.slice();
      for (var i = 0; i < cardsNeeded; i++) {
        var j = i + Math.floor(random() * (pool.length - i));
        if (j >= pool.length) j = pool.length - 1;
        var tmp = pool[i];
        pool[i] = pool[j];
        pool[j] = tmp;
      }
      var fullBoard = board.concat(pool.slice(0, boardNeeded));
      var heroScore = evaluate(hole.concat(fullBoard)).score;

      var bestOpponentScore = -1;
      var tiedOpponents = 0;
      for (var o = 0; o < oppCount; o++) {
        var oppHole = pool.slice(
          boardNeeded + o * 2,
          boardNeeded + o * 2 + 2
        );
        var oppScore = evaluate(oppHole.concat(fullBoard)).score;
        if (oppScore > bestOpponentScore) {
          bestOpponentScore = oppScore;
          tiedOpponents = 1;
        } else if (oppScore === bestOpponentScore) {
          tiedOpponents++;
        }
      }

      if (heroScore > bestOpponentScore) {
        totalShare += 1;
      } else if (heroScore === bestOpponentScore) {
        totalShare += 1 / (tiedOpponents + 1);
      }
    }
    return totalShare / iterations;
  }

  return {
    createDeck: createDeck,
    shuffle: shuffle,
    evaluate: evaluate,
    bestHandName: bestHandName,
    compareHands: compareHands,
    cardLabel: cardLabel,
    equityMonteCarlo: equityMonteCarlo
  };
});
