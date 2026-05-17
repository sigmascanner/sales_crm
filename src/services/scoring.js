'use strict';

function computeScore({ credits, stockScoring, stockBacktest, etf, portfolio, broker, daysSinceLastActivity }) {
  const creditExhaustionScore = credits.total > 0
    ? Math.round(25 * (1 - credits.remaining / credits.total)) : 0;

  const c30s = stockScoring.count30d;
  const stockScoringScore = c30s === 0 ? 0 : c30s < 3 ? 5 : c30s < 10 ? 10 : 15;

  const c30b = stockBacktest.count30d;
  const stockBacktestScore = c30b === 0 ? 0 : c30b < 3 ? 5 : c30b < 10 ? 10 : 15;

  const etfTotal = etf.scoringCount30d + etf.backtestCount30d;
  const etfActivityScore = etfTotal === 0 ? 0 : etfTotal < 3 ? 4 : etfTotal < 10 ? 7 : 10;

  const pc = portfolio.count;
  const portfolioScore = pc === 0 ? 0 : pc === 1 ? 8 : pc === 2 ? 12 : 15;

  const brokerScore = broker.linked ? 5 : 0;

  const days = daysSinceLastActivity;
  const recencyScore = (days === null || days === undefined)
    ? 0 : Math.round(15 * Math.exp(-days / 30));

  const total = Math.min(100,
    creditExhaustionScore + stockScoringScore + stockBacktestScore +
    etfActivityScore + portfolioScore + brokerScore + recencyScore
  );

  return {
    scoreBreakdown: { creditExhaustionScore, stockScoringScore, stockBacktestScore, etfActivityScore, portfolioScore, brokerScore, recencyScore },
    leadScore: total,
    tier: total >= 70 ? 'Hot' : total >= 40 ? 'Warm' : total >= 15 ? 'Cold' : 'Dormant',
  };
}

function computeFlags({ credits, broker, portfolio, etf, stockScoring, stockBacktest, daysSinceSignup }) {
  const flags = [];

  if (credits.total > 0 && (credits.remaining === 0 || credits.remaining / credits.total < 0.1))
    flags.push('CREDIT_EXHAUSTED');

  if (broker.linked && portfolio.count === 0)
    flags.push('STUCK_AT_BROKER');

  const active30d = [
    stockScoring.count30d > 0,
    stockBacktest.count30d > 0,
    etf.scoringCount30d > 0,
    etf.backtestCount30d > 0,
    portfolio.count > 0,
    broker.linked,
  ].filter(Boolean).length;

  if (active30d >= 4) flags.push('POWER_EXPLORER');

  if (daysSinceSignup <= 14 && active30d >= 3) flags.push('NEW_AND_ACTIVE');

  if (credits.daysUntilEnd !== null && credits.daysUntilEnd <= 7 && credits.daysUntilEnd > 0)
    flags.push('PLAN_ENDING');

  return flags;
}

module.exports = { computeScore, computeFlags };
